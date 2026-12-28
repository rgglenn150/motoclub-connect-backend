import { costOfOne, formatAmount, formatMoney } from './units.js';

/** These checks return what is wrong, or null when all is well. */
export const checkFirstCount = (left) =>
  left <= 0 ? 'Enter more than 0' : null;
export const checkWhole = (amount, unit) =>
  unit === 'piece' && amount % 100 !== 0 ? 'Use a whole number' : null;

export const purchaseChange = (packs, packSize) => packs * packSize;

export function checkUse({ amount, left, unit }) {
  if (amount <= 0) return { ok: false, message: 'Enter more than 0' };
  if (amount > left)
    return {
      ok: false,
      message: `Only ${formatAmount(left, unit)} ${left === 100 && unit === 'piece' ? 'is' : 'are'} left`,
    };
  return { ok: true, change: -amount };
}

export function checkCount(counted, left) {
  if (counted < 0) return { ok: false, message: "Can't be below zero" };
  if (counted === left)
    return { ok: false, message: 'That is already the recorded amount' };
  return { ok: true, change: counted - left };
}

/** Groups that differ only in capitals are one group, shown as first written. Items without a group come last. */
export function groupSupplies(items) {
  const groups = new Map();
  for (const item of items) {
    const key = item.group?.toLocaleLowerCase('en') ?? '';
    const found = groups.get(key);
    if (found) found.items.push(item);
    else groups.set(key, { group: item.group, items: [item] });
  }
  return [...groups]
    .sort(([a], [b]) =>
      a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'en')
    )
    .map(([, group]) => group);
}

export const costLabel = (supply, currencySymbol) =>
  `${formatMoney(costOfOne(supply.packPrice, supply.packSize), currencySymbol)} ${supply.unit === 'piece' ? 'each' : 'per meter'}`;
