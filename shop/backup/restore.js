import { isDeepStrictEqual, promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { fillIn } from '../earlier.js';
import { COLLECTIONS, recordsIn } from '../records.js';
import { done, refuse } from '../result.js';
import { record } from '../services/history.js';
import {
  ADDED_LATER,
  checksumOf,
  FORMAT,
  KINDS,
  readAll,
  totalsOf,
  VERSION,
} from './file.js';

export const MOST_SENT = 4 * 1024 * 1024;
const MOST_UNPACKED = 32 * 1024 * 1024;

const no = (message) => refuse('invalid', `${message} Nothing was restored.`);
const isObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Which fields are times, by the shape of each kind. In the file they are text. */
const isTime = ({ bsonType }) => [bsonType].flat().includes('date');
const TIMES = Object.fromEntries(
  Object.entries(COLLECTIONS).map(([kind, { fields }]) => [
    kind,
    Object.keys(fields).filter((name) => isTime(fields[name])),
  ])
);
const toStored = (kind, record) => {
  const stored = { ...record };
  for (const name of TIMES[kind] ?? []) {
    if (typeof stored[name] === 'string') stored[name] = new Date(stored[name]);
  }
  return stored;
};

/** The backup in what was sent, or why it can't be used. */
export async function openFile(packed) {
  let file;
  try {
    const text = await promisify(gunzip)(packed, {
      maxOutputLength: MOST_UNPACKED,
    });
    file = JSON.parse(text.toString('utf8'));
  } catch {
    return no("This file can't be read as a backup.");
  }
  if (!isObject(file) || file.format !== FORMAT) {
    return no("This file isn't a backup of the shop.");
  }
  if (file.version !== VERSION) {
    return no('This backup was made by another version of the shop.');
  }
  const { records } = file;
  // Older files don't have what was added later. Everything else in them is complete.
  const kinds = KINDS.filter(
    (kind) =>
      !ADDED_LATER.includes(kind) ||
      (isObject(records) && Object.hasOwn(records, kind))
  );
  const complete =
    isObject(records) &&
    isDeepStrictEqual(Object.keys(records).sort(), [...kinds].sort()) &&
    kinds.every(
      (kind) => Array.isArray(records[kind]) && records[kind].every(isObject)
    ) &&
    records.settings.length === 1 &&
    records.counters.every(
      ({ _id, last, ...more }) =>
        Object.hasOwn(COLLECTIONS, _id) &&
        Number.isSafeInteger(last) &&
        last > 0 &&
        Object.keys(more).length === 0
    );
  if (
    !complete ||
    checksumOf(records) !== file.checksum ||
    !isDeepStrictEqual(totalsOf(records), file.totals)
  ) {
    return no('This backup was changed or damaged after it was made.');
  }
  return done({ ...file, records: { events: [], expenses: [], ...records } });
}

/** Settings always exist, and changing one leaves an entry in the history, so they don't count. */
export async function isEmpty(db, session) {
  for (const kind of Object.keys(COLLECTIONS)) {
    if (kind === 'settings' || kind === 'events') continue;
    if (await db.collection(kind).findOne({}, { session })) return false;
  }
  return true;
}

const REFUSED_BY_DATABASE = [121, 11000]; // wrong shape, used twice

/** Runs inside one save, so a refusal leaves the shop as it was. */
export async function restoreInto(db, session, { records, totals, madeAt }) {
  if (!(await isEmpty(db, session))) {
    return refuse(
      'not_allowed',
      'The shop already has records, so nothing was restored. A backup can only go into an empty shop.'
    );
  }
  try {
    await db.collection('settings').deleteMany({}, { session });
    await db.collection('events').deleteMany({}, { session });
    for (const kind of Object.keys(COLLECTIONS)) {
      if (records[kind].length === 0) continue;
      await db.collection(kind).insertMany(
        records[kind].map((record) => toStored(kind, record)),
        { session }
      );
    }
  } catch (error) {
    if (!REFUSED_BY_DATABASE.includes(error?.code)) throw error;
    return no("This backup has records the shop can't accept.");
  }
  // Numbers already used here stay used, and no record may have a number above its counter.
  for (const kind of Object.keys(COLLECTIONS)) {
    if (kind === 'settings') continue;
    const last = Math.max(
      records.counters.find((c) => c._id === kind)?.last ?? 0,
      records[kind].at(-1)?._id ?? 0
    );
    if (last === 0) continue;
    await db
      .collection('counters')
      .updateOne({ _id: kind }, { $max: { last } }, { session, upsert: true });
  }
  // Compare with what is really stored now.
  const stored = await readAll(db, session);
  const same =
    checksumOf(stored) === checksumOf(records) &&
    isDeepStrictEqual(totalsOf(stored), totals);
  if (!same) return no("The restored records didn't match the backup.");
  await fillIn(db, session);
  await record(recordsIn(db, session), {
    action: 'backup.restored',
    areas: ['settings'],
  });
  return done({ madeAt, totals });
}
