import { changesOf, ORDER_DETAILS } from '../domain/changes.js';
import { balanceOf, balanceOfKept, canMoveStage } from '../domain/orders.js';
import { done, refuse } from '../result.js';
import { check, orderDetailsSchema, stageSchema } from '../validation.js';
import { orderEntry, record } from './history.js';
import { getQuote } from './quotes.js';
import { by, matcher } from './search.js';

const missing = () => refuse('not_found', 'This order no longer exists.');

/** `empty` means it has no prints or payments, not even cancelled ones, so accepting its quote can still be undone. */
export async function orderOfQuote(records, quoteId) {
  const [order] = await records.find('orders', { quoteId });
  if (!order) return null;
  const inOrder = { orderId: order.id };
  const empty =
    (await records.find('prints', inOrder)).length === 0 &&
    (await records.find('payments', inOrder)).length === 0;
  return { id: order.id, stage: order.stage, empty };
}

const VIEWS = {
  open: { stage: { $in: ['todo', 'ready'] } },
  delivered: { stage: 'delivered' },
  cancelled: { stage: 'cancelled' },
  unpaid: { stage: { $ne: 'cancelled' } },
};
const byDueDate = by(
  (o) => o.dueDate === null,
  (o) => o.dueDate,
  (o) => o.id
);

/** Open orders come nearest due date first; finished ones newest first. */
export async function listOrders(records, { view, search = '' }) {
  const orders = await records.find('orders', VIEWS[view], { _id: -1 });
  const quotes = new Map(
    (
      await records.find('quotes', {
        _id: { $in: orders.map((o) => o.quoteId) },
      })
    ).map((q) => [q.id, q])
  );
  const names = new Map(
    (await records.find('customers')).map((c) => [c.id, c.name])
  );
  const active = { cancelledAt: null };
  const good = await records.sums('prints', 'orderId', '$good', active);
  const kept = await records.sums(
    'payments',
    'orderId',
    {
      $cond: [
        { $eq: ['$kind', 'received'] },
        '$amount',
        { $multiply: ['$amount', -1] },
      ],
    },
    active
  );
  const matches = matcher(search);
  const found = orders
    .map(({ id, stage, dueDate, quoteId }) => {
      const quote = quotes.get(quoteId);
      return {
        id,
        stage,
        dueDate,
        title: quote.title,
        customerName: names.get(quote.customerId),
        quantity: quote.quantity,
        price: quote.finalPrice,
        currencySymbol: quote.currencySymbol,
        good: good.get(id) ?? 0,
        balance: balanceOfKept(quote.finalPrice, kept.get(id) ?? 0),
      };
    })
    .filter((order) => matches(order.customerName, order.title))
    .filter((order) => view !== 'unpaid' || order.balance.balance > 0);
  return view === 'open' || view === 'unpaid' ? found.sort(byDueDate) : found;
}

/** What customers still owe on every order that is not cancelled. */
export const totalOwed = async (records) =>
  (await listOrders(records, { view: 'unpaid' })).reduce(
    (sum, order) => sum + order.balance.balance,
    0
  );

/** Prints and payments are newest first. */
export async function getOrder(records, id) {
  const order = await records.get('orders', id);
  if (!order) return null;
  const quote = await getQuote(records, order.quoteId);
  const prints = await records.find(
    'prints',
    { orderId: id },
    { printedOn: -1, _id: -1 }
  );
  const payments = await records.find(
    'payments',
    { orderId: id },
    { paidOn: -1, _id: -1 }
  );
  return {
    ...order,
    quote,
    prints,
    payments,
    good: prints.reduce((sum, p) => (p.cancelledAt ? sum : sum + p.good), 0),
    balance: balanceOf(quote.finalPrice, payments),
  };
}

/** For quotes accepted before orders existed. Asking twice gives the same order. */
export async function createOrder(records, quoteId) {
  const quote = await records.get('quotes', quoteId);
  if (!quote) return refuse('not_found', 'This quote no longer exists.');
  if (quote.status !== 'accepted') {
    return refuse('not_allowed', 'Only an accepted quote can have an order.');
  }
  const existing = await orderOfQuote(records, quoteId);
  if (existing) return done({ id: existing.id });
  const id = await records.insert('orders', { quoteId });
  await record(records, orderEntry('order.created', id, quote.title));
  return done({ id });
}

async function recordChange(records, action, order, now) {
  const changes = changesOf(order, { ...order, ...now }, ORDER_DETAILS);
  if (changes.length === 0) return;
  const { title } = await records.get('quotes', order.quoteId);
  await record(records, orderEntry(action, order.id, title, { changes }));
}

export async function editOrder(records, id, input) {
  const parsed = check(orderDetailsSchema, input);
  if (!parsed.ok) return parsed;
  const order = await records.get('orders', id);
  if (!order) return missing();
  await records.update('orders', id, parsed.data);
  await recordChange(records, 'order.edited', order, parsed.data);
  return done(null);
}

export async function setOrderStage(records, id, input) {
  const parsed = check(stageSchema, input);
  if (!parsed.ok) return parsed;
  const stage = parsed.data;
  const order = await records.get('orders', id);
  if (!order) return missing();
  if (order.stage === stage) return done(null);
  if (!canMoveStage(order.stage, stage)) {
    return refuse('not_allowed', 'This order is cancelled. Reopen it first.');
  }
  await records.update('orders', id, { stage });
  const action =
    stage === 'cancelled'
      ? 'order.cancelled'
      : order.stage === 'cancelled'
        ? 'order.reopened'
        : 'order.stage';
  await recordChange(records, action, order, { stage });
  return done(null);
}
