import { recordsIn } from './records.js';
import {
  boughtEntry,
  complete,
  orderEntry,
  paymentEntry,
  printEntry,
  printLines,
  quoteEntry,
  spoolEntry,
  spoolLine,
  supplyEntry,
  supplyLine,
} from './services/history.js';

/**
 * Activity from before the shop had a history, worked out from the records it still has
 * (Weeboo-3D-App spec 007, data-model.md). What was overwritten or deleted then can't be known.
 */

/** An order made by accepting its quote is this close to it. A save never takes longer. */
const SAME_SAVE = 10_000;
const PUT_BACK = 'Print cancelled: ';

const byId = async (records, kind) =>
  new Map((await records.find(kind)).map((r) => [r.id, r]));

async function earlierEntries(records) {
  const { currencySymbol } = await records.get('settings', 1);
  const [quotes, orders, spools, supplies] = [
    await byId(records, 'quotes'),
    await byId(records, 'orders'),
    await byId(records, 'spools'),
    await byId(records, 'supplies'),
  ];
  const entries = [];
  const add = (createdAt, entry) =>
    entries.push(complete({ ...entry, createdAt, earlier: true }));

  const orderOf = new Map([...orders.values()].map((o) => [o.quoteId, o]));
  for (const quote of quotes.values()) {
    const { status, sentAt, decidedAt, addedBy } = quote;
    add(
      quote.createdAt,
      quoteEntry('quote.added', quote, { ...(addedBy && { addedBy }) })
    );
    if (sentAt) add(sentAt, quoteEntry('quote.sent', quote));
    const order = orderOf.get(quote.id);
    const together =
      order && decidedAt && order.createdAt - decidedAt < SAME_SAVE;
    if (decidedAt && (status === 'accepted' || status === 'declined')) {
      add(
        decidedAt,
        quoteEntry(`quote.${status}`, quote, together && { orderId: order.id })
      );
    }
    if (order && !together) {
      add(order.createdAt, orderEntry('order.created', order.id, quote.title));
    }
  }

  const stock = await records.find('stock_movements');
  const used = await records.find('supply_movements');
  for (const m of stock.filter((one) => !one.printId)) {
    const opening = m.kind === 'opening';
    const spool = spools.get(m.spoolId);
    const entry = spoolEntry(
      opening ? 'spool.added' : 'spool.corrected',
      spool
    );
    const lines = [
      spoolLine(m.spoolId, entry.name, m.change, m.kind === 'correction'),
    ];
    add(m.createdAt, { ...entry, reason: m.reason, lines });
  }
  const SUPPLY = {
    opening: 'supply.added',
    used: 'supply.used',
    correction: 'supply.counted',
  };
  for (const m of used.filter((one) => !one.printId)) {
    const supply = supplies.get(m.supplyId);
    const corrected = m.kind === 'correction';
    add(
      m.createdAt,
      m.kind === 'purchase'
        ? boughtEntry(supply, m, currencySymbol)
        : supplyEntry(SUPPLY[m.kind], supply, {
            reason: m.reason,
            lines: [supplyLine(m.supplyId, supply, m.change, corrected)],
          })
    );
  }
  for (const spool of spools.values()) {
    if (spool.archivedAt) {
      add(spool.archivedAt, spoolEntry('spool.archived', spool));
    }
  }
  for (const supply of supplies.values()) {
    if (supply.archivedAt) {
      add(supply.archivedAt, supplyEntry('supply.archived', supply));
    }
  }

  for (const print of await records.find('prints')) {
    const wasPutBack = (m) =>
      m.kind === 'correction' && m.reason.startsWith(PUT_BACK);
    const lines = (putBack) => {
      const mine = (movements, idField) =>
        movements
          .filter((m) => m.printId === print.id && wasPutBack(m) === putBack)
          .map((m) => ({
            id: m[idField],
            change: m.change,
            corrected: m.kind === 'correction' && !putBack,
          }));
      return printLines(print, {
        spools: mine(stock, 'spoolId'),
        supplies: mine(used, 'supplyId'),
      });
    };
    const { addedBy } = print;
    add(
      print.createdAt,
      printEntry('print.logged', print, {
        reason: print.wentWrong,
        lines: lines(false),
        ...(addedBy && { addedBy }),
      })
    );
    if (print.cancelledAt) {
      add(
        print.cancelledAt,
        printEntry('print.cancelled', print, {
          reason: print.cancelReason,
          lines: lines(true),
        })
      );
    }
  }

  for (const payment of await records.find('payments')) {
    const quote = quotes.get(orders.get(payment.orderId).quoteId);
    add(
      payment.createdAt,
      paymentEntry(`payment.${payment.kind}`, payment, quote)
    );
    if (payment.cancelledAt) {
      add(
        payment.cancelledAt,
        paymentEntry('payment.cancelled', payment, quote, {
          reason: payment.cancelReason,
        })
      );
    }
  }
  return entries.sort((a, b) => a.createdAt - b.createdAt);
}

const BEGAN = 'history.began';

/** Inside a transaction. Does nothing when the shop already has its history. */
export async function fillIn(db, session) {
  const events = db.collection('events');
  if (await events.findOne({ action: BEGAN }, { session })) return;
  const entries = [
    ...(await earlierEntries(recordsIn(db, session))),
    complete({ action: BEGAN, areas: ['settings'], createdAt: new Date() }),
  ];
  const { last } = await db
    .collection('counters')
    .findOneAndUpdate(
      { _id: 'events' },
      { $inc: { last: entries.length } },
      { session, upsert: true, returnDocument: 'after' }
    );
  const first = last - entries.length + 1;
  await events.insertMany(
    entries.map((entry, i) => ({ _id: first + i, ...entry })),
    { session }
  );
}

/** At every start of the shop. Two versions at once take turns, like two saves. */
export async function startHistory(db) {
  if (await db.collection('events').findOne({ action: BEGAN })) return;
  await db.client.withSession((session) =>
    session.withTransaction(
      async () => {
        await db
          .collection('turn')
          .updateOne({ _id: 1 }, { $inc: { number: 1 } }, { session });
        await fillIn(db, session);
      },
      { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }
    )
  );
}
