import { formatGrams } from './units.js';

export const gramsLeft = (changes) =>
  changes.reduce((sum, change) => sum + change, 0);

export const isLow = (left, lowLevel) => left < lowLevel;

/** These checks return what is wrong, or null when all is well. */
export function checkOpening(left, netWeight) {
  if (left <= 0) return 'Enter more than 0 g';
  if (left > netWeight)
    return `Can't be more than the full spool (${formatGrams(netWeight)})`;
  return null;
}

export const checkDetails = (netWeight, left) =>
  netWeight < left
    ? `Can't be less than the ${formatGrams(left)} still on the spool`
    : null;

export function checkCorrection(input) {
  const { newLeft, left, netWeight } = input;
  if (newLeft < 0) return { ok: false, message: "Can't be below zero" };
  if (newLeft > netWeight)
    return {
      ok: false,
      message: `Can't be more than the full spool (${formatGrams(netWeight)})`,
    };
  if (newLeft === left)
    return { ok: false, message: 'That is already the recorded weight' };
  return { ok: true, change: newLeft - left };
}

/** Something picked twice is counted once, with its amounts added together. */
function findMissing(needs, quantity, leftById) {
  const needed = new Map();
  for (const need of needs)
    needed.set(need.id, (needed.get(need.id) ?? 0) + need.perPiece * quantity);
  return [...needed].flatMap(([id, amount]) => {
    const left = leftById.get(id) ?? 0;
    return amount > left
      ? [{ id, needed: amount, left, short: amount - left }]
      : [];
  });
}
export const findShortages = (filaments, quantity, leftBySpool) =>
  findMissing(
    filaments.map((f) => ({ id: f.spoolId, perPiece: f.gramsPerPiece })),
    quantity,
    leftBySpool
  ).map(({ id, ...missing }) => ({ spoolId: id, ...missing }));
export const findSupplyShortages = (supplies, quantity, leftBySupply) =>
  findMissing(
    supplies.map((s) => ({ id: s.supplyId, perPiece: s.amountPerPiece })),
    quantity,
    leftBySupply
  ).map(({ id, ...missing }) => ({ supplyId: id, ...missing }));

export const spoolLabel = (spool) =>
  `${spool.material}, ${spool.color}${spool.brand ? ` (${spool.brand})` : ''}`;
