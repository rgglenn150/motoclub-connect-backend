import { expect } from '../expect.js';
import {
  addSpool,
  cancelPrint,
  createOrder,
  data,
  deleteQuote,
  editOrder,
  getOrder,
  getQuote,
  listOrders,
  logPrint,
  orderOfQuote,
  recordPayment,
  sampleOrder,
  sampleQuote,
  sampleSpool,
  saveQuote,
  setOrderStage,
  setQuoteStatus,
  temporaryDb,
  totalOwed,
  undoQuoteDecision,
} from '../support.js';

const t = temporaryDb();
const TODAY = '2026-12-27';
const titles = async (view, search = '') =>
  (await listOrders(t.db, { view, search })).map((o) => o.title);
const read = async (id) => {
  const o = await getOrder(t.db, id);
  if (!o) throw new Error('no order');
  return o;
};
async function accepted(spool, title, dueDate = null, finalPrice = 10_000) {
  const quote = data(
    await saveQuote(t.db, sampleQuote(spool, { title, finalPrice }))
  );
  data(await setQuoteStatus(t.db, quote.id, 'accepted'));
  const id = (await orderOfQuote(t.db, quote.id)).id;
  data(await editOrder(t.db, id, { dueDate, notes: null }));
  return id;
}

describe('accepting (US1 AC1, AC2)', () => {
  it("creates one order with the quote's customer, title, quantity and price", async () => {
    const { order, quote } = await sampleOrder(t.db);
    expect(await read(order)).toMatchObject({
      stage: 'todo',
      dueDate: null,
      good: 0,
      balance: { balance: 62_000, state: 'unpaid' },
      quote: {
        id: quote,
        title: 'Clicker keychain',
        quantity: 10,
        finalPrice: 62_000,
        customer: { name: 'Sample Customer' },
      },
    });
    expect(data(await createOrder(t.db, quote)).id).toBe(order); // pressing again changes nothing
    expect(await t.all('orders')).toHaveLength(1);
  });
  it('creates none for a declined quote, and only accepted quotes can have one', async () => {
    const { id } = data(
      await saveQuote(
        t.db,
        sampleQuote(data(await addSpool(t.db, sampleSpool)).id)
      )
    );
    expect(await createOrder(t.db, id)).toMatchObject({ error: 'not_allowed' });
    data(await setQuoteStatus(t.db, id, 'declined'));
    expect([
      await orderOfQuote(t.db, id),
      (await createOrder(t.db, id)).ok,
      (await createOrder(t.db, 99)).ok,
    ]).toEqual([null, false, false]);
  });
});

describe('undoing a decision (FR-022)', () => {
  it('goes back to draft or sent with the same numbers, and removes the empty order', async () => {
    const { quote } = await sampleOrder(t.db);
    const before = await getQuote(t.db, quote);
    data(await undoQuoteDecision(t.db, quote));
    expect(await getQuote(t.db, quote)).toMatchObject({
      ...before,
      status: 'draft',
      decidedAt: null,
    });
    expect(await orderOfQuote(t.db, quote)).toBeNull();
    data(await setQuoteStatus(t.db, quote, 'sent'));
    data(await setQuoteStatus(t.db, quote, 'declined'));
    data(await undoQuoteDecision(t.db, quote));
    expect((await getQuote(t.db, quote))?.status).toBe('sent');
    expect(await undoQuoteDecision(t.db, quote)).toMatchObject({
      error: 'not_allowed',
    });
    data(await deleteQuote(t.db, quote));
  });
  it('is refused once there is a print or payment, even a cancelled one (US1 AC11)', async () => {
    const { quote, stopped, order } = await sampleOrder(t.db);
    const print = data(await logPrint(t.db, stopped, TODAY)).id;
    data(await cancelPrint(t.db, print, { reason: 'wrong' }));
    expect(await undoQuoteDecision(t.db, quote)).toMatchObject({
      error: 'not_allowed',
    });
    expect((await getQuote(t.db, quote))?.status).toBe('accepted');
    expect(await orderOfQuote(t.db, quote)).toMatchObject({
      id: order,
      empty: false,
    });
  });
});

describe('following an order (US1 AC5 to AC7)', () => {
  it('saves a due date and notes, and refuses an impossible date', async () => {
    const { order } = await sampleOrder(t.db);
    data(
      await editOrder(t.db, order, {
        dueDate: '2027-01-05',
        notes: ' Red ribbon ',
      })
    );
    expect(await read(order)).toMatchObject({
      dueDate: '2027-01-05',
      notes: 'Red ribbon',
    });
    expect(
      await editOrder(t.db, order, { dueDate: '2027-02-30', notes: null })
    ).toMatchObject({ fields: { dueDate: expect.any(String) } });
    expect(
      await editOrder(t.db, 99, { dueDate: null, notes: null })
    ).toMatchObject({ error: 'not_found' });
  });
  it('moves back and forth; a cancelled order takes no prints until reopened', async () => {
    const { order, finished } = await sampleOrder(t.db);
    for (const stage of ['ready', 'delivered', 'todo', 'cancelled'])
      data(await setOrderStage(t.db, order, stage));
    expect(await setOrderStage(t.db, order, 'delivered')).toMatchObject({
      error: 'not_allowed',
    });
    expect(await logPrint(t.db, finished, TODAY)).toMatchObject({
      error: 'not_allowed',
    });
    data(await setOrderStage(t.db, order, 'todo'));
    expect((await logPrint(t.db, finished, TODAY)).ok).toBe(true);
    expect(await setOrderStage(t.db, order, 'lost')).toMatchObject({
      ok: false,
    });
  });
});

describe('listing (US1 AC4, AC8)', () => {
  it('puts the nearest due date first and those without one last', async () => {
    const spool = data(await addSpool(t.db, sampleSpool)).id;
    await accepted(spool, 'none');
    await accepted(spool, 'later', '2027-02-01');
    await accepted(spool, 'soon', '2026-12-28');
    const done = await accepted(spool, 'done'),
      off = await accepted(spool, 'off');
    data(await setOrderStage(t.db, done, 'delivered'));
    data(await setOrderStage(t.db, off, 'cancelled'));
    expect(await titles('open')).toEqual(['soon', 'later', 'none']);
    expect([await titles('delivered'), await titles('cancelled')]).toEqual([
      ['done'],
      ['off'],
    ]);
    expect(await titles('unpaid')).toEqual(['soon', 'later', 'none', 'done']);
    expect(await totalOwed(t.db)).toBe(40_000); // the cancelled one is not owed
    data(
      await recordPayment(
        t.db,
        {
          requestKey: 'p',
          orderId: done,
          kind: 'received',
          amount: 10_500,
          paidOn: TODAY,
          method: null,
        },
        TODAY
      )
    );
    expect(await titles('unpaid')).not.toContain('done');
    expect(await totalOwed(t.db)).toBe(30_000); // an overpayment is not taken off someone else's balance
    expect([
      await titles('open', 'SOO'),
      (await titles('open', 'sample cust')).length,
      await titles('open', '%'),
    ]).toEqual([['soon'], 3, []]);
  });
  it('shows progress and balance', async () => {
    const { finished } = await sampleOrder(t.db);
    data(await logPrint(t.db, finished, TODAY));
    expect((await listOrders(t.db, { view: 'open' }))[0]).toMatchObject({
      good: 10,
      quantity: 10,
      customerName: 'Sample Customer',
      balance: { balance: 62_000 },
    });
  });
});
