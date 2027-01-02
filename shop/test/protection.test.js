import assert from 'node:assert/strict';
import { COLLECTIONS } from '../records.js';
import { expect, each } from './expect.js';
import {
  addExpense,
  cancelPrint,
  data,
  getPrint,
  logPrint,
  recordPayment,
  sampleOrder,
  temporaryDb,
} from './support.js';

const t = temporaryDb();
const TODAY = '2026-12-27';
const PROTECTED = [
  'prints',
  'payments',
  'expenses',
  'stock_movements',
  'supply_movements',
];

async function withRecords() {
  const s = await sampleOrder(t.db);
  const print = data(await logPrint(t.db, s.finished, TODAY)).id;
  const payment = data(
    await recordPayment(
      t.db,
      {
        requestKey: 'pay',
        orderId: s.order,
        kind: 'received',
        amount: 100,
        paidOn: TODAY,
        method: null,
      },
      TODAY
    )
  ).id;
  const spent = { spentOn: TODAY, kind: 'tools', amount: 100, note: null };
  data(await addExpense(t.db, spent, TODAY));
  return { ...s, print, payment };
}
const everything = async () =>
  Object.fromEntries(
    await Promise.all(PROTECTED.map(async (name) => [name, await t.all(name)]))
  );
const attempt = (work) => t.db.read(work);

describe('prints, payments, expenses and stock history (FR-013)', () => {
  it('can only be added to; prints, payments and expenses can also be cancelled', () => {
    expect(PROTECTED.map((name) => COLLECTIONS[name].can)).toEqual([
      ['cancel'],
      ['cancel'],
      ['cancel'],
      [],
      [],
    ]);
  });
  it('offers no other way in than these functions', async () => {
    const offered = await attempt(async (records) => ({
      names: Object.keys(records),
      frozen: Object.isFrozen(records),
    }));
    expect(offered).toEqual({
      names: ['get', 'find', 'sums', 'insert', 'update', 'remove', 'cancel'],
      frozen: true,
    });
  });
  each(PROTECTED)('refuses to change, delete or replace', async (name) => {
    await withRecords();
    const before = await everything();
    const [{ _id: id, ...fields }] = before[name];
    for (const change of [
      (r) => r.update(name, id, { createdAt: new Date() }),
      (r) => r.update(name, id, { cancelledAt: null, cancelReason: null }),
      (r) => r.remove(name, id),
      (r) => r.insert(name, { ...fields, _id: id }),
      (r) => r.insert(name, { ...fields, id }),
      (r) => r.insert(name, { ...fields, kind: 'opening' }),
    ]) {
      // An opening is only refused for movements; the others don't have that kind.
      await assert.rejects(attempt(change));
    }
    expect(await everything()).toEqual(before);
  });
  it('refuses to cancel movements, and cancels a print only once', async () => {
    const { print } = await withRecords();
    for (const name of ['stock_movements', 'supply_movements']) {
      await assert.rejects(attempt((r) => r.cancel(name, 1, 'x')));
    }
    data(await cancelPrint(t.db, print, { reason: 'first' }));
    const before = await getPrint(t.db, print);
    await assert.rejects(attempt((r) => r.cancel('prints', print, 'second')));
    expect(await getPrint(t.db, print)).toEqual(before);
  });
});

describe('the database itself', () => {
  const add = (name, changes) => async () => {
    const [record] = await t.all(name);
    const next = { ...record, _id: 999, ...changes };
    return t.raw.collection(name).insertOne(next);
  };
  each([
    ['spools', { price: 1.5 }],
    ['spools', { price: -1 }],
    ['spools', { netWeight: '100' }],
    ['spools', { unknown: 1 }],
    ['stock_movements', { kind: 'correction', change: 0, reason: 'x' }],
    ['stock_movements', { kind: 'correction', change: 5, reason: null }],
    ['stock_movements', { change: 5 }], // a second opening
    ['supply_movements', { kind: 'used', change: 5, reason: 'x' }],
    [
      'supply_movements',
      { kind: 'purchase', change: 5, packs: 2, packSize: 3, packPrice: 1 },
    ],
    ['quotes', { quantity: 0 }],
    ['quotes', { finalPrice: 0.5 }],
    ['quotes', { status: 'lost' }],
    ['orders', { stage: 'todo' }], // a second order for the quote
    ['prints', { requestKey: 'new', totalCost: 1 }],
    ['prints', { requestKey: 'new', cancelledAt: new Date() }],
    ['prints', {}], // the same form twice
    ['payments', { requestKey: 'new', amount: 0 }],
    ['expenses', { amount: 0 }],
    ['expenses', { kind: 'rent' }],
    ['expenses', { cancelReason: 'x' }],
    ['expenses', { spentOn: 'today' }],
  ])('refuses a wrong record in', async (name, changes) => {
    await withRecords();
    await assert.rejects(add(name, changes), {
      name: 'MongoServerError',
    });
  });
  it('accepts a right one, so the refusals above mean something', async () => {
    await withRecords();
    await add('spools', {})();
    await add('prints', { requestKey: 'new' })();
    await add('payments', { requestKey: 'new' })();
    await add('expenses', {})();
    await add('stock_movements', { kind: 'correction', reason: 'x' })();
  });
});
