import { isDeepStrictEqual } from 'node:util';
import { formatCalendarDate } from './dates.js';
import {
  formatAmount,
  formatDuration,
  formatGrams,
  formatMoney,
  formatPercent,
  plainNumber,
} from './units.js';

/**
 * What an edit changed, as text for the history (Weeboo-3D-App spec 007, D4).
 * Each detail is its name in the record, its label, and how to show it: null when only the
 * fact that it changed may be told.
 */
const plain = (value) => String(value);
const money = (value, { symbol }) => formatMoney(value, symbol);
const inUnit = (value, { record }) => formatAmount(value, record.unit);
const NOT_SHOWN = null;

export const SPOOL_DETAILS = [
  ['material', 'Material', plain],
  ['color', 'Color', plain],
  ['colorHex', 'Color code', plain],
  ['brand', 'Brand', plain],
  ['price', 'Price', money],
  ['netWeight', 'Net weight', formatGrams],
];

export const SUPPLY_DETAILS = [
  ['name', 'Name', plain],
  ['group', 'Group', plain],
  ['packPrice', 'Pack price', money],
  ['packSize', 'Pack size', inUnit],
  ['lowLevel', 'Low level', inUnit],
  ['buyingLink', 'Buying link', NOT_SHOWN],
];

const RATES = [
  ['electricityPerKwh', 'Electricity per kWh', money],
  ['printerWatts', 'Printer power', (watts) => `${plainNumber(watts, 3)} kW`],
  ['wearPerHour', 'Printer wear per hour', money],
  ['failureBp', 'Failure allowance', formatPercent],
  ['markupBp', 'Markup', formatPercent],
  ['timePerHour', 'Your time per hour', money],
  ['minimumPrice', 'Minimum price', money],
  ['roundingStep', 'Round price up to', money],
];

export const SETTING_DETAILS = [
  ['shopName', 'Shop name', plain],
  ['currencySymbol', 'Currency symbol', plain],
  ...RATES,
  ['packagingPerPiece', 'Packaging per piece', money],
  ['lowStockLevel', 'Low-stock level', formatGrams],
];

export const QUOTE_DETAILS = [
  ['title', 'Title', plain],
  ['customerId', 'Customer', NOT_SHOWN],
  ['quantity', 'Quantity', plain],
  ['printMinutes', 'Print time', formatDuration],
  ['designMinutes', 'Design time', formatDuration],
  ['finishingMinutes', 'Finishing time', formatDuration],
  [
    'filaments',
    'Filament per piece',
    (used) =>
      used
        .map((f) => `${f.spoolLabel} ${formatGrams(f.gramsPerPiece)}`)
        .join('; '),
  ],
  [
    'supplies',
    'Supplies per piece',
    (used) =>
      used
        .map((s) => `${s.name} ${formatAmount(s.amountPerPiece, s.unit)}`)
        .join('; '),
  ],
  ['packagingPerPiece', 'Packaging per piece', money],
  ...RATES,
  ['totalCost', 'Total cost', money],
  ['finalPrice', 'Final price', money],
  ['notes', 'Notes', NOT_SHOWN],
];

/** Also how the reports find the day an order was delivered or cancelled. */
export const STAGES = {
  todo: 'To do',
  ready: 'Ready',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};
export const ORDER_DETAILS = [
  ['stage', 'Stage', (stage) => STAGES[stage]],
  ['dueDate', 'Due date', formatCalendarDate],
  ['notes', 'Notes', NOT_SHOWN],
];

export function changesOf(before, after, details, symbol, symbolAfter) {
  return details.flatMap(([name, label, show]) => {
    const [from, to] = [before[name] ?? null, after[name] ?? null];
    if (isDeepStrictEqual(from, to)) return [];
    if (show === NOT_SHOWN) return { label, from: null, to: null };
    const text = (value, record, sign) =>
      (value === null ? '' : show(value, { record, symbol: sign })) || 'none';
    const shown = {
      label,
      from: text(from, before, symbol),
      to: text(to, after, symbolAfter ?? symbol),
    };
    // Only a copied price inside the quote differs. The total cost tells that.
    return shown.from === shown.to ? [] : shown;
  });
}
