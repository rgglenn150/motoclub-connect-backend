import { EXPENSE_KINDS } from '../domain/expenses.js';
import { orderNumber, quoteNumber } from '../domain/dates.js';
import { spoolLabel } from '../domain/stock.js';
import { formatMoney } from '../domain/units.js';
import { AREAS } from '../records.js';

/**
 * The history of the shop (Weeboo-3D-App spec 007). Every service writes its own entry, with the
 * records of the same save, so an entry and its change are both kept or neither is.
 */
const EMPTY = {
  records: [],
  name: null,
  amount: null,
  day: null,
  reason: null,
  lines: [],
  changes: [],
  earlier: false,
};
export const complete = (entry) => ({ ...EMPTY, ...entry });
export const record = (records, entry) =>
  records.insert('events', complete(entry));

/* The entries. Earlier activity is filled in with the same ones (earlier.js). */

export const spoolLine = (id, name, change, corrected = false) => ({
  kind: 'spools',
  id,
  name,
  unit: 'gram',
  change,
  corrected,
});
export const supplyLine = (id, { name, unit }, change, corrected = false) => ({
  kind: 'supplies',
  id,
  name,
  unit,
  change,
  corrected,
});

export const spoolEntry = (action, spool, more) => ({
  action,
  areas: ['filament'],
  records: [{ kind: 'spools', id: spool.id }],
  name: spoolLabel(spool),
  ...more,
});
export const supplyEntry = (action, supply, more) => ({
  action,
  areas: ['supplies'],
  records: [{ kind: 'supplies', id: supply.id }],
  name: supply.name,
  ...more,
});
export const boughtEntry = (supply, bought, symbol, more) =>
  supplyEntry('supply.bought', supply, {
    amount: formatMoney(bought.packs * bought.packPrice, symbol),
    lines: [supplyLine(supply.id, supply, bought.change)],
    ...more,
  });

/** `orderId` when the order was made or removed together with the decision. */
export const quoteEntry = (
  action,
  quote,
  { orderId = null, ...more } = {}
) => ({
  action,
  areas: orderId === null ? ['quotes'] : ['quotes', 'orders'],
  records: [
    ...(orderId === null ? [] : [{ kind: 'orders', id: orderId }]),
    { kind: 'quotes', id: quote.id },
  ],
  name: `${quoteNumber(quote.id)}, ${quote.title}`,
  amount: formatMoney(quote.finalPrice, quote.currencySymbol),
  ...more,
});
export const orderEntry = (action, orderId, title, more) => ({
  action,
  areas: ['orders'],
  records: [{ kind: 'orders', id: orderId }],
  name: `${orderNumber(orderId)}, ${title}`,
  ...more,
});

export const printEntry = (action, print, more) => ({
  action,
  areas: [
    'prints',
    'filament',
    ...(print.supplies.length > 0 ? ['supplies'] : []),
    ...(print.orderId === null ? [] : ['orders']),
  ],
  records: [{ kind: 'prints', id: print.id }],
  name:
    print.orderId === null
      ? print.title
      : `${orderNumber(print.orderId)}, ${print.title}`,
  amount: `${print.good} good${print.failed > 0 ? `, ${print.failed} failed` : ''}`,
  day: print.printedOn,
  ...more,
});
/** What a print took or got back, with the names it had when it was logged. */
export const printLines = (print, { spools, supplies }) => [
  ...spools.map(({ id, change, corrected }) =>
    spoolLine(
      id,
      print.filaments.find((f) => f.spoolId === id).spoolLabel,
      change,
      corrected
    )
  ),
  ...supplies.map(({ id, change, corrected }) =>
    supplyLine(
      id,
      print.supplies.find((s) => s.supplyId === id),
      change,
      corrected
    )
  ),
];

/** `quote` is the one its order was made from. */
export const paymentEntry = (action, payment, quote, more) =>
  orderEntry(action, payment.orderId, quote.title, {
    areas: ['payments', 'orders'],
    amount: formatMoney(payment.amount, quote.currencySymbol),
    day: payment.paidOn,
    ...more,
  });

/** Its note isn't copied: it may name someone. */
export const expenseEntry = (action, expense, more) => ({
  action,
  areas: ['expenses'],
  name: EXPENSE_KINDS[expense.kind].label,
  amount: formatMoney(expense.amount, expense.currencySymbol),
  day: expense.spentOn,
  ...more,
});

/* Reading */

const PAGE = 50;

/** One page of entries, newest first. `before` is the number of the last entry already seen. */
export async function listHistory(records, { area, before }) {
  const last = before ? await records.get('events', before) : null;
  const found = await records.find(
    'events',
    {
      ...(AREAS.includes(area) && { areas: area }),
      ...(last && {
        $or: [
          { createdAt: { $lt: last.createdAt } },
          { createdAt: last.createdAt, _id: { $lt: last.id } },
        ],
      }),
    },
    { createdAt: -1, _id: -1 },
    PAGE + 1
  );
  const shown = found.slice(0, PAGE);

  const wanted = new Map();
  for (const { kind, id } of shown.flatMap((entry) => entry.records)) {
    wanted.set(kind, (wanted.get(kind) ?? new Set()).add(id));
  }
  const there = new Set();
  for (const [kind, ids] of wanted) {
    const existing = await records.find(kind, { _id: { $in: [...ids] } });
    for (const { id } of existing) there.add(`${kind} ${id}`);
  }
  return {
    entries: shown.map(({ records: about, addedBy = null, ...entry }) => ({
      ...entry,
      open: about.find(({ kind, id }) => there.has(`${kind} ${id}`)) ?? null,
      addedBy,
    })),
    older: found.length > PAGE ? shown.at(-1).id : null,
  };
}
