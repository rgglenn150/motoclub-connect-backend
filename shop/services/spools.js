import {
  checkCorrection,
  checkDetails,
  checkOpening,
} from '../domain/stock.js';
import { done, invalid, refuse } from '../result.js';
import {
  check,
  correctionSchema,
  newSpoolSchema,
  spoolDetailsSchema,
} from '../validation.js';
import { changesOf, SPOOL_DETAILS } from '../domain/changes.js';
import { addBought } from './expenses.js';
import { record, spoolEntry, spoolLine } from './history.js';
import { by, fold } from './search.js';
import { getSettings } from './settings.js';

const missing = () => refuse('not_found', 'This spool no longer exists.');

export async function listSpools(records, { archived }) {
  const spools = await records.find('spools', {
    archivedAt: archived ? { $ne: null } : null,
  });
  const left = await records.sums('stock_movements', 'spoolId', '$change');
  return spools
    .map((spool) => ({ ...spool, gramsLeft: left.get(spool.id) ?? 0 }))
    .sort(
      by(
        (s) => fold(s.material),
        (s) => fold(s.color),
        (s) => s.id
      )
    );
}

/** The history is newest first. */
export async function getSpool(records, id) {
  const spool = await records.get('spools', id);
  if (!spool) return null;
  const history = await records.find(
    'stock_movements',
    { spoolId: id },
    { _id: -1 }
  );
  const gramsLeft = history.reduce((sum, entry) => sum + entry.change, 0);
  return { ...spool, history, gramsLeft };
}

export async function addSpool(records, input, today) {
  const parsed = check(newSpoolSchema, input);
  if (!parsed.ok) return parsed;
  const { gramsLeft: given, expense, ...details } = parsed.data;
  const opening = given ?? details.netWeight;
  const problem = checkOpening(opening, details.netWeight);
  if (problem) return invalid({ gramsLeft: problem });
  const id = await records.insert('spools', details);
  await records.insert('stock_movements', {
    spoolId: id,
    kind: 'opening',
    change: opening,
  });
  const entry = spoolEntry('spool.added', { ...details, id });
  await record(records, {
    ...entry,
    lines: [spoolLine(id, entry.name, opening)],
  });
  await addBought(records, 'filament', entry.name, expense, today);
  return done({ id });
}

export async function editSpool(records, id, input) {
  const parsed = check(spoolDetailsSchema, input);
  if (!parsed.ok) return parsed;
  const spool = await getSpool(records, id);
  if (!spool) return missing();
  const problem = checkDetails(parsed.data.netWeight, spool.gramsLeft);
  if (problem) return invalid({ netWeight: problem });
  await records.update('spools', id, parsed.data);
  const { currencySymbol } = await getSettings(records);
  const changes = changesOf(spool, parsed.data, SPOOL_DETAILS, currencySymbol);
  if (changes.length > 0) {
    const now = { ...parsed.data, id };
    await record(records, spoolEntry('spool.edited', now, { changes }));
  }
  return done(null);
}

export async function correctSpool(records, id, input) {
  const parsed = check(correctionSchema, input);
  if (!parsed.ok) return parsed;
  const spool = await getSpool(records, id);
  if (!spool) return missing();
  const correction = checkCorrection({
    newLeft: parsed.data.gramsLeft,
    left: spool.gramsLeft,
    netWeight: spool.netWeight,
  });
  if (!correction.ok) return invalid({ gramsLeft: correction.message });
  await records.insert('stock_movements', {
    spoolId: id,
    kind: 'correction',
    change: correction.change,
    reason: parsed.data.reason,
  });
  const entry = spoolEntry('spool.corrected', spool);
  await record(records, {
    ...entry,
    reason: parsed.data.reason,
    lines: [spoolLine(id, entry.name, correction.change, true)],
  });
  return done(null);
}

async function setArchived(records, id, archivedAt) {
  const spool = await records.get('spools', id);
  if (!spool) return missing();
  await records.update('spools', id, { archivedAt });
  if (Boolean(spool.archivedAt) !== Boolean(archivedAt)) {
    const action = archivedAt ? 'spool.archived' : 'spool.restored';
    await record(records, spoolEntry(action, spool));
  }
  return done(null);
}

export const archiveSpool = (records, id) =>
  setArchived(records, id, new Date());
export const restoreSpool = (records, id) => setArchived(records, id, null);
