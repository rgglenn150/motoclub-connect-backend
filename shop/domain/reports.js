import { STAGES } from './changes.js';
import {
  addDays,
  addMonths,
  dayIn,
  daysBetween,
  isMonth,
  monthOf,
  orderNumber,
} from './dates.js';
import { EXPENSE_KINDS, lowersProfit } from './expenses.js';
import { spoolLabel } from './stock.js';
import { divideHalfUp } from './units.js';

/**
 * The reports (Weeboo-3D-App spec 009), worked out from the records and never stored.
 *
 * `shop` holds the records a report needs, with `symbol`, `timeZone`, `today` and, when known,
 * the `first` month. Each amount is a part with its own day, and a total is always the sum of
 * the parts sent with it. An amount in another currency is left out and counted.
 */
const MOST_MONTHS = 12;
const ESTIMATE_DAYS = 30;
const LEAST_DAYS_USED = 3;

const isActive = (record) => record.cancelledAt === null;
const add = (items, amountOf) =>
  items.reduce((total, item) => total + amountOf(item), 0);
const sum = (parts) => add(parts, (part) => part.amount);
/** `amount × part ÷ whole`, halves up. */
const share = (amount, part, whole) =>
  Number(divideHalfUp(BigInt(amount) * BigInt(part), BigInt(whole)));
const indexed = (items) => new Map(items.map((item) => [item.id, item]));
function grouped(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (groups.has(key)) groups.get(key).push(item);
    else groups.set(key, [item]);
  }
  return groups;
}
/** Newest first. */
const byDay = (a, b) =>
  a.day === b.day ? b.id - a.id : a.day < b.day ? 1 : -1;

/** The month asked for, or the current one when that isn't a month or is still to come. */
export const monthToShow = (asked, today) =>
  isMonth(asked) && asked <= monthOf(today) ? asked : monthOf(today);

/* The parts */

const inCurrency = (shop) => (record) =>
  (record.currencySymbol ?? shop.symbol) === shop.symbol;

/** When each order reached the stage it is in now, as the history tells it. */
export function stageDates({ orders, events, timeZone }) {
  const day = dayIn(timeZone);
  const stages = new Map(orders.map((o) => [o.id, STAGES[o.stage]]));
  const last = new Map();
  for (const event of events) {
    const id = event.records.find((r) => r.kind === 'orders')?.id;
    const reached = event.changes.some(
      ({ label, to }) => label === 'Stage' && to === stages.get(id)
    );
    const known = last.get(id);
    if (
      reached &&
      (!known ||
        known.createdAt < event.createdAt ||
        (+known.createdAt === +event.createdAt && known.id < event.id))
    ) {
      last.set(id, event);
    }
  }
  return new Map([...last].map(([id, event]) => [id, day(event.createdAt)]));
}

/** Every order with its quote, its active prints and payments, and when it got to its stage. */
function ordersWithAll(shop) {
  const quotes = indexed(shop.quotes);
  const dates = stageDates(shop);
  const day = dayIn(shop.timeZone);
  const prints = grouped(shop.prints.filter(isActive), (p) => p.orderId);
  const payments = grouped(
    (shop.payments ?? []).filter(isActive),
    (p) => p.orderId
  );
  const counts = inCurrency(shop);
  return shop.orders.map((order) => {
    const quote = quotes.get(order.quoteId);
    const own = prints.get(order.id) ?? [];
    const printCost = add(own, (p) => p.totalCost);
    return {
      id: order.id,
      stage: order.stage,
      date: dates.get(order.id) ?? null,
      since: day(order.createdAt),
      quote,
      label: `${orderNumber(order.id)}, ${quote.title}`,
      payments: payments.get(order.id) ?? [],
      hasPrints: own.length > 0,
      printCost,
      quoted: quote.finalPrice - quote.totalCost,
      real: quote.finalPrice - printCost - quote.packagingCost - quote.timeCost,
      counts: counts(quote) && own.every(counts),
    };
  });
}
const openOrder = (id) => ({ kind: 'orders', id });
const signed = (p) => (p.kind === 'received' ? p.amount : -p.amount);

const paymentParts = (orders) =>
  orders.flatMap((order) =>
    order.payments.map((p) => ({
      id: p.id,
      kind: `payment.${p.kind}`,
      label: order.label,
      amount: signed(p),
      day: p.paidOn,
      open: openOrder(order.id),
      from: `payment ${p.id}`,
      counts: order.counts,
    }))
  );

const expenseLabel = ({ kind, note }) =>
  note ? `${EXPENSE_KINDS[kind].label}, ${note}` : EXPENSE_KINDS[kind].label;
function expenseParts(shop) {
  const counts = inCurrency(shop);
  return shop.expenses.map((e) => ({
    id: e.id,
    kind: 'expense',
    expense: e,
    label: expenseLabel(e),
    amount: e.amount,
    day: e.spentOn,
    open: null,
    from: `expense ${e.id}`,
    counts: counts(e),
  }));
}

/** Supplies bought, or used for something other than a print. */
function supplyParts(shop, kind, amountOf) {
  const supplies = indexed(shop.supplies);
  const day = dayIn(shop.timeZone);
  const counts = inCurrency(shop);
  return shop.movements
    .filter((m) => m.kind === kind && m.printId === null)
    .map((m) => ({
      id: m.id,
      kind: kind === 'purchase' ? 'bought' : 'used',
      label: supplies.get(m.supplyId).name,
      // Uses from before the reports have no price
      priced: m.packPrice !== null,
      amount: m.packPrice === null ? 0 : amountOf(m),
      day: day(m.createdAt),
      open: { kind: 'supplies', id: m.supplyId },
      from: `movement ${m.id}`,
      counts: counts(m),
    }));
}
const boughtParts = (shop) =>
  supplyParts(shop, 'purchase', (m) => m.packs * m.packPrice);
const usedParts = (shop) =>
  supplyParts(shop, 'used', (m) => -share(m.packPrice, -m.change, m.packSize));

function profitParts(shop, orders) {
  const ofOrders = orders
    .filter((o) => o.date !== null)
    .flatMap((order) => {
      const part = {
        id: order.id,
        label: order.label,
        day: order.date,
        open: openOrder(order.id),
        from: `order ${order.id}`,
        counts: order.counts,
      };
      if (order.stage === 'delivered') {
        return { ...part, kind: 'order', amount: order.real, order };
      }
      if (order.stage !== 'cancelled') return [];
      if (order.payments.length === 0 && !order.hasPrints) return [];
      const kept = add(order.payments, signed);
      return { ...part, kind: 'cancelled', amount: kept - order.printCost };
    });
  const counts = inCurrency(shop);
  const withoutOrder = shop.prints
    .filter((p) => isActive(p) && p.orderId === null)
    .map((p) => ({
      id: p.id,
      kind: 'print',
      label: p.title,
      amount: -p.totalCost,
      day: p.printedOn,
      open: { kind: 'prints', id: p.id },
      from: `print ${p.id}`,
      counts: counts(p),
    }));
  const expenses = expenseParts(shop)
    .filter(({ expense }) => isActive(expense) && lowersProfit(expense.kind))
    .map((part) => ({ ...part, amount: -part.amount }));
  return [...ofOrders, ...withoutOrder, ...usedParts(shop), ...expenses];
}

/** What customers still owed on a day. */
const owedParts = (orders, lastDay) =>
  orders
    .filter(
      (o) =>
        o.counts &&
        o.since <= lastDay &&
        (o.stage !== 'cancelled' || (o.date !== null && o.date > lastDay))
    )
    .map((o) => ({
      id: o.id,
      kind: 'owed',
      label: o.label,
      amount:
        o.quote.finalPrice -
        add(
          o.payments.filter((p) => p.paidOn <= lastDay),
          signed
        ),
      day: o.since,
      open: openOrder(o.id),
    }))
    .filter((part) => part.amount > 0);

/* Around every report */

/** Earliest month among these days. */
const firstOf = (days) =>
  days.length === 0 ? null : monthOf(days.reduce((a, b) => (a < b ? a : b)));

/** `days` is used when the shop's first month wasn't given with its records. */
function monthsOf(shop, month, days) {
  const first = shop.first ?? firstOf(days) ?? monthOf(shop.today);
  const shown = [month];
  while (shown.length < MOST_MONTHS && shown[0] > first) {
    shown.unshift(addMonths(shown[0], -1));
  }
  return {
    shown,
    about: {
      month,
      current: month === monthOf(shop.today),
      first,
      today: shop.today,
      currencySymbol: shop.symbol,
    },
  };
}
/** How many records between these months were left out because of their currency. */
const leftOut = (parts, shown) =>
  new Set(
    parts
      .filter((p) => !p.counts && shown.includes(monthOf(p.day)))
      .map((p) => p.from)
  ).size;
const within = (parts, month) =>
  parts.filter((p) => p.counts && monthOf(p.day) === month);

const toSend = ({ kind, label, amount, day, open }) => ({
  kind,
  label,
  amount,
  day,
  open,
});
const explained = (parts) => ({
  total: sum(parts),
  parts: [...parts].sort(byDay).map(toSend),
});

/* The reports */

export function overviewReport(shop, month) {
  const orders = ordersWithAll(shop);
  const money = {
    in: paymentParts(orders),
    out: [
      ...expenseParts(shop).filter(({ expense }) => isActive(expense)),
      ...boughtParts(shop),
    ],
    profit: profitParts(shop, orders),
  };
  const all = Object.values(money).flat();
  const { shown, about } = monthsOf(
    shop,
    month,
    all.map((p) => p.day)
  );
  const totals = (of) =>
    Object.fromEntries(
      Object.entries(money).map(([name, parts]) => [
        name,
        sum(within(parts, of)),
      ])
    );
  const owedAfter = (of) =>
    owedParts(orders, addDays(`${addMonths(of, 1)}-01`, -1));
  const delivered = within(money.profit, month).filter((p) => p.order);
  const previous = addMonths(month, -1);
  return {
    ...about,
    // Delivered orders that are in no month are not in the parts either
    otherCurrency: leftOut(
      [
        ...all,
        ...orders
          .filter((o) => o.date === null && o.stage !== 'delivered')
          .map((o) => ({ ...o, day: o.since, from: `order ${o.id}` })),
      ],
      shown
    ),
    trend: shown.map((of) => ({ month: of, ...totals(of) })),
    ...Object.fromEntries(
      Object.entries(money).map(([name, parts]) => [
        name,
        explained(within(parts, month)),
      ])
    ),
    owed: explained(owedAfter(month)),
    before:
      previous < about.first
        ? null
        : { ...totals(previous), owed: sum(owedAfter(previous)) },
    timePay: add(delivered, (p) => p.order.quote.timeCost),
    ordersWithoutPrints: delivered.filter((p) => !p.order.hasPrints).length,
    usesWithoutPrice: within(money.profit, month).filter(
      (p) => p.priced === false
    ).length,
    deliveredWithoutDate: withoutDate(orders),
  };
}
const withoutDate = (orders) =>
  orders
    .filter((o) => o.stage === 'delivered' && o.date === null)
    .map(({ id, label }) => ({ id, label }));

export function expensesReport(shop, month) {
  const expenses = expenseParts(shop);
  const bought = boughtParts(shop);
  const active = [
    ...expenses.filter(({ expense }) => isActive(expense)),
    ...bought,
  ];
  const { shown, about } = monthsOf(
    shop,
    month,
    [...expenses, ...bought].map((p) => p.day)
  );
  const counted = within(active, month);
  const kindOf = (part) => part.expense?.kind ?? part.kind;
  return {
    ...about,
    otherCurrency: leftOut(active, shown),
    trend: shown.map((of) => ({ month: of, total: sum(within(active, of)) })),
    total: sum(counted),
    byKind: [...grouped(counted, kindOf)]
      .map(([kind, parts]) => ({ kind, amount: sum(parts) }))
      .sort((a, b) => b.amount - a.amount || (a.kind < b.kind ? -1 : 1)),
    list: within([...expenses, ...bought], month)
      .sort((a, b) => byDay(a, b) || (kindOf(a) < kindOf(b) ? -1 : 1))
      .map((part) => ({
        id: part.id,
        kind: kindOf(part),
        label: part.expense ? part.expense.note : part.label,
        amount: part.amount,
        day: part.day,
        open: part.open,
        cancelledAt: part.expense?.cancelledAt ?? null,
        cancelReason: part.expense?.cancelReason ?? null,
      })),
  };
}

/** What failed in a print. Supplies are added after printing, so they are only lost when nothing was good. */
const failedShare = (print, amount) =>
  share(amount, print.failed, print.good + print.failed);
const failureCost = (print) =>
  failedShare(
    print,
    print.filamentCost + print.electricityCost + print.wearCost
  ) + (print.good === 0 ? print.suppliesCost : 0);

/** Active prints with their day, whatever their currency. Only their costs depend on it. */
function printsIn(shop, month) {
  const counts = inCurrency(shop);
  const prints = shop.prints.filter(isActive).map((p) => ({
    ...p,
    day: p.printedOn,
    from: `print ${p.id}`,
    counts: counts(p),
  }));
  const around = monthsOf(
    shop,
    month,
    prints.map((p) => p.day)
  );
  const of = (wanted) => prints.filter((p) => monthOf(p.day) === wanted);
  return { prints, of, ...around };
}

const pieces = (prints) => {
  const good = add(prints, (p) => p.good);
  const failed = add(prints, (p) => p.failed);
  return {
    good,
    failed,
    failureBp:
      good + failed === 0 ? null : share(10_000, failed, good + failed),
  };
};
/** The same words with other capitals, accents or spaces are the same. */
const sameWords = (text) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('en')
    .trim()
    .replace(/\s+/g, ' ');

export function printsReport(shop, month) {
  const { prints, of, shown, about } = printsIn(shop, month);
  const inMonth = of(month).sort(byDay);
  const cost = (p) => (p.counts ? failureCost(p) : 0);
  const wentWrong = grouped(
    inMonth.filter((p) => p.failed > 0 && p.wentWrong),
    (p) => sameWords(p.wentWrong)
  );
  return {
    ...about,
    otherCurrency: leftOut(prints, shown),
    trend: shown.map((m) => ({ month: m, ...pieces(of(m)) })),
    ...pieces(inMonth),
    minutes: add(inMonth, (p) => p.printMinutes),
    failureCost: add(inMonth, cost),
    wentWrong: [...wentWrong.values()]
      .map((same) => ({
        reason: same[0].wentWrong.trim(),
        times: same.length,
        pieces: add(same, (p) => p.failed),
      }))
      .sort((a, b) => b.pieces - a.pieces || b.times - a.times),
    prints: inMonth.map((p) => ({
      id: p.id,
      title: p.title,
      day: p.day,
      good: p.good,
      failed: p.failed,
      minutes: p.printMinutes,
      failureCost: cost(p),
    })),
  };
}

/** About how many days a spool lasts, or null when it was used too little to tell. */
function estimate(spool, uses, today, day) {
  if (spool.archivedAt !== null) return null;
  const from = addDays(today, 1 - ESTIMATE_DAYS);
  const recent = uses.filter((u) => u.day >= from && u.day <= today);
  if (new Set(recent.map((u) => u.day)).size < LEAST_DAYS_USED) return null;
  const added = day(spool.createdAt);
  // A print can have a date from before its spool was added
  const start = recent.reduce((a, u) => (u.day < a ? u.day : a), added);
  const basedOn = Math.min(daysBetween(start, today) + 1, ESTIMATE_DAYS);
  const grams = add(recent, (u) => u.grams);
  return { days: Math.floor((spool.gramsLeft * basedOn) / grams), basedOn };
}

export function filamentReport(shop, month) {
  const { prints, of, shown, about } = printsIn(shop, month);
  const usesOf = (some) =>
    some.flatMap((p) =>
      p.filaments.map((f) => ({
        spoolId: f.spoolId,
        day: p.day,
        grams: f.grams,
        cost: p.counts ? f.cost : 0,
        failedGrams: failedShare(p, f.grams),
      }))
    );
  const totals = (uses) => ({
    grams: add(uses, (u) => u.grams),
    cost: add(uses, (u) => u.cost),
    failedGrams: add(uses, (u) => u.failedGrams),
  });
  const ever = grouped(usesOf(prints), (u) => u.spoolId);
  const inMonth = usesOf(of(month));
  const bySpool = grouped(inMonth, (u) => u.spoolId);
  const day = dayIn(shop.timeZone);
  return {
    ...about,
    otherCurrency: leftOut(prints, shown),
    trend: shown.map((m) => {
      const { grams, failedGrams } = totals(usesOf(of(m)));
      return { month: m, grams, failedGrams };
    }),
    ...totals(inMonth),
    spools: shop.spools
      .filter((s) => bySpool.has(s.id) || s.archivedAt === null)
      .map((spool) => {
        const lasts = estimate(
          spool,
          ever.get(spool.id) ?? [],
          shop.today,
          day
        );
        return {
          id: spool.id,
          label: spoolLabel(spool),
          colorHex: spool.colorHex ?? null,
          ...totals(bySpool.get(spool.id) ?? []),
          gramsLeft: spool.gramsLeft,
          daysLeft: lasts?.days ?? null,
          basedOn: lasts?.basedOn ?? null,
        };
      })
      .sort((a, b) => b.grams - a.grams || a.id - b.id),
  };
}

export function ordersReport(shop, month) {
  const day = dayIn(shop.timeZone);
  const orders = ordersWithAll(shop);
  const delivered = orders
    .filter((o) => o.stage === 'delivered' && o.date !== null)
    .map((o) => ({ ...o, day: o.date, from: `order ${o.id}` }));
  const decided = shop.quotes
    .filter((q) => q.decidedAt !== null)
    .map((q) => ({ status: q.status, day: day(q.decidedAt) }));
  const { shown, about } = monthsOf(
    shop,
    month,
    [...delivered, ...decided].map((item) => item.day)
  );
  const inMonth = within(delivered, month).sort(byDay);
  const decidedNow = decided.filter((q) => monthOf(q.day) === month);
  return {
    ...about,
    otherCurrency: leftOut(delivered, shown),
    trend: shown.map((m) => {
      const own = within(delivered, m);
      return {
        month: m,
        quoted: add(own, (o) => o.quoted),
        real: add(own, (o) => o.real),
      };
    }),
    quoted: add(inMonth, (o) => o.quoted),
    real: add(inMonth, (o) => o.real),
    delivered: inMonth.map((o) => ({
      id: o.id,
      title: o.quote.title,
      quantity: o.quote.quantity,
      day: o.day,
      price: o.quote.finalPrice,
      quoted: o.quoted,
      real: o.real,
      hasPrints: o.hasPrints,
    })),
    bestSellers: [...grouped(inMonth, (o) => sameWords(o.quote.title)).values()]
      .map((same) => ({
        title: same[0].quote.title.trim(),
        pieces: add(same, (o) => o.quote.quantity),
        orders: same.length,
      }))
      .sort((a, b) => b.pieces - a.pieces || b.orders - a.orders),
    decided: decidedNow.length,
    accepted: decidedNow.filter((q) => q.status === 'accepted').length,
    deliveredWithoutDate: withoutDate(orders),
  };
}
