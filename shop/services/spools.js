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
import { by, fold } from './search.js';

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

export async function addSpool(records, input) {
  const parsed = check(newSpoolSchema, input);
  if (!parsed.ok) return parsed;
  const { gramsLeft: given, ...details } = parsed.data;
  const opening = given ?? details.netWeight;
  const problem = checkOpening(opening, details.netWeight);
  if (problem) return invalid({ gramsLeft: problem });
  const id = await records.insert('spools', details);
  await records.insert('stock_movements', {
    spoolId: id,
    kind: 'opening',
    change: opening,
  });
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
  return done(null);
}

const setArchived = async (records, id, archivedAt) =>
  (await records.update('spools', id, { archivedAt })) ? done(null) : missing();

export const archiveSpool = (records, id) =>
  setArchived(records, id, new Date());
export const restoreSpool = (records, id) => setArchived(records, id, null);
