import { calendarDate } from '../domain/dates.js';
import { checksumOf } from './file.js';
import { isEmpty } from './restore.js';
import { isKey, lock, unlock } from './secret.js';
import { accountFrom, openStorage } from './storage.js';

export const KEPT = 14;
const HOUR = 60 * 60 * 1000;
const LATE = 2 * 24 * HOUR;
/** A version that is only being tried before publishing is gone by then. */
const FIRST_LOOK = 2 * 60 * 1000;
/** After this, a copy that was started and never finished is tried again. */
const GIVEN_UP = 10 * 60 * 1000;

/** What daily copies need, or null when the server isn't set up for them. */
export function dailyFrom(env) {
  const account = accountFrom(env);
  return isKey(env.SHOP_BACKUP_KEY) && account
    ? { key: env.SHOP_BACKUP_KEY, storage: openStorage(account) }
    : null;
}

const newest = (rows) => rows.at(-1) ?? null;

/** For the settings page. Runs with the records, so it can't change anything. */
export async function backupStatus(records, on, now = Date.now()) {
  const rows = await records.find('backups');
  const last = newest(rows.filter((row) => row.madeAt));
  const latest = newest(rows);
  let empty = true;
  // Everything else needs one of these first.
  for (const kind of ['spools', 'supplies', 'customers']) {
    empty &&= (await records.find(kind)).length === 0;
  }
  return {
    on,
    empty,
    lastAt: last?.madeAt ?? null,
    late: last !== null && now - last.madeAt.getTime() > LATE,
    failed: latest !== null && !latest.madeAt && latest.problem !== null,
  };
}

/**
 * Makes today's copy when there is none yet: encrypted, stored, read back and compared.
 * Answers with what it did. An empty shop gets no copy, so a lost database can't push out good ones.
 */
export async function makeDailyCopy(shop, { key, storage }, now = new Date()) {
  const db = await shop.raw();
  const backups = db.collection('backups');
  const { timeZone } = await db.collection('settings').findOne({ _id: 1 });
  const day = calendarDate(now, timeZone);
  if (await backups.findOne({ _id: day, madeAt: { $ne: null } })) {
    return 'already';
  }
  if (await isEmpty(db)) return 'empty';
  try {
    // Two versions may run at once while publishing: only one gets the day.
    await backups.updateOne(
      {
        _id: day,
        madeAt: null,
        $or: [
          { problem: { $ne: null } },
          { startedAt: { $lt: new Date(now - GIVEN_UP) } },
        ],
      },
      { $set: { startedAt: now, problem: null, madeAt: null } },
      { upsert: true }
    );
  } catch (error) {
    if (error?.code === 11000) return 'already';
    throw error;
  }

  try {
    const file = await shop.backup();
    const locked = lock(file, key);
    await storage.save(day, locked);
    const back = unlock(await storage.load(day), key);
    if (checksumOf(back.records) !== file.checksum) {
      throw new Error('The stored copy is not the same');
    }
    await backups.updateOne(
      { _id: day },
      { $set: { madeAt: now, size: locked.length } }
    );
  } catch (error) {
    await backups.updateOne(
      { _id: day },
      { $set: { problem: String(error?.message).slice(0, 200) } }
    );
    throw error;
  }
  await removeOld(storage, backups);
  return 'made';
}

/** Only after a good copy, so days without one never cost an old one. */
async function removeOld(storage, backups) {
  const days = await storage.days();
  for (const day of days.slice(0, -KEPT)) {
    await storage.remove(day);
    await backups.deleteOne({ _id: day });
  }
}

/** Looks once an hour. Nothing here can stop the program or keep it running. */
export function startDaily(shop, setup) {
  const look = () =>
    makeDailyCopy(shop, setup).catch((error) =>
      console.error('3D print shop daily copy:', error?.message)
    );
  setTimeout(look, FIRST_LOOK).unref();
  setInterval(look, HOUR).unref();
}
