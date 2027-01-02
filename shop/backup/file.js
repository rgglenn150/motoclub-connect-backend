import { createHash } from 'node:crypto';
import { COLLECTIONS } from '../records.js';

/**
 * One file with every shop record. The access list, the saved requests, the daily copies and
 * the turn are left out: they belong to this server, not to the shop's records.
 */
export const FORMAT = '3d-print-shop-backup';
export const VERSION = 1;

/** `counters` holds the highest number used, so deleted numbers stay used after a restore. */
export const KINDS = [...Object.keys(COLLECTIONS), 'counters'];

/** Kinds that files from before them don't have: the history (007) and expenses (009). */
export const ADDED_LATER = ['events', 'expenses'];

export async function readAll(db, session) {
  const records = {};
  for (const kind of KINDS) {
    records[kind] = await db
      .collection(kind)
      .find({}, { session, sort: { _id: 1 } })
      .toArray();
  }
  // The same plain text form as in the file, where times are text.
  return JSON.parse(JSON.stringify(records));
}

/** Changes when any record does. Counters are compared on their own (see restore.js). */
export const checksumOf = ({ counters: _, ...records }) =>
  createHash('sha256')
    .update(JSON.stringify(Object.entries(records).sort()))
    .digest('hex');

const add = (items, amount) => items.reduce((sum, i) => sum + amount(i), 0);

/** Numbers only, never a name or a link (FR-017). */
export function totalsOf(records) {
  const { quotes, payments, prints } = records;
  const money = (kind, cancelled) =>
    add(
      payments.filter(
        (p) => p.kind === kind && (p.cancelledAt !== null) === cancelled
      ),
      (p) => p.amount
    );
  const left = (movements, by) => {
    const sums = {};
    for (const m of movements) sums[m[by]] = (sums[m[by]] ?? 0) + m.change;
    return sums;
  };
  return {
    // Without what was added later, so the totals of older files stay the same. The checksum has it.
    counts: Object.fromEntries(
      Object.keys(COLLECTIONS)
        .filter((kind) => !ADDED_LATER.includes(kind))
        .map((kind) => [kind, records[kind].length])
    ),
    quotePrices: add(quotes, (q) => q.finalPrice),
    received: money('received', false),
    returned: money('returned', false),
    cancelledPayments: money('received', true) + money('returned', true),
    printCosts: add(prints, (p) => p.totalCost),
    gramsLeft: left(records.stock_movements, 'spoolId'),
    suppliesLeft: left(records.supply_movements, 'supplyId'),
  };
}

export const makeFile = (records, madeAt = new Date()) => ({
  format: FORMAT,
  version: VERSION,
  madeAt: madeAt.toISOString(),
  totals: totalsOf(records),
  checksum: checksumOf(records),
  records,
});
