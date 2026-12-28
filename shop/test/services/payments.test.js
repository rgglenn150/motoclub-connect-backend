import { expect } from '../expect.js';
import {
  cancelPayment,
  data,
  getOrder,
  recordPayment,
  sampleOrder,
  setOrderStage,
  temporaryDb,
} from '../support.js';

const t = temporaryDb();
const TODAY = '2026-12-27';
let key = 0;
const pay = async (orderId, amount, changes = {}) =>
  await recordPayment(
    t.db,
    {
      requestKey: `key-${key++}`,
      orderId,
      kind: 'received',
      amount,
      paidOn: TODAY,
      method: null,
      ...changes,
    },
    TODAY
  );
const read = async (id) => await getOrder(t.db, id);

it('follows a down payment and the rest (US3 AC1 to AC4)', async () => {
  const { order } = await sampleOrder(t.db);
  data(await pay(order, 30_000, { method: ' GCash ', paidOn: '2026-12-20' }));
  expect(await read(order)).toMatchObject({
    balance: { balance: 32_000, state: 'partly' },
    payments: [{ method: 'GCash', paidOn: '2026-12-20' }],
  });
  data(await pay(order, 32_000));
  expect((await read(order)).balance).toEqual({
    kept: 62_000,
    balance: 0,
    state: 'paid',
  });
  data(await pay(order, 5_000));
  expect((await read(order)).balance).toMatchObject({
    balance: -5_000,
    state: 'paid',
  });
});
it('records money given back, never more than was kept (US3 AC5)', async () => {
  const { order } = await sampleOrder(t.db);
  data(await pay(order, 30_000));
  data(await setOrderStage(t.db, order, 'cancelled'));
  expect(await pay(order, 30_100, { kind: 'returned' })).toMatchObject({
    fields: { amount: expect.stringContaining('₱300.00') },
  });
  data(await pay(order, 10_000, { kind: 'returned' }));
  expect((await read(order)).balance.kept).toBe(20_000);
});
it('cancels a wrong payment once, with a reason (US3 AC6)', async () => {
  const { order } = await sampleOrder(t.db);
  const id = data(await pay(order, 30_000)).id;
  expect(await cancelPayment(t.db, id, { reason: '' })).toMatchObject({
    fields: { reason: expect.any(String) },
  });
  data(await pay(order, 10_000, { kind: 'returned' }));
  expect(await cancelPayment(t.db, id, { reason: 'typo' })).toMatchObject({
    error: 'not_allowed',
  }); // ₱100 was already given back
  data(await pay(order, 10_000));
  const extra = data(await pay(order, 100)).id;
  data(await cancelPayment(t.db, extra, { reason: 'typo' }));
  expect(await cancelPayment(t.db, extra, { reason: 'typo' })).toMatchObject({
    error: 'not_allowed',
  });
  expect(await read(order)).toMatchObject({
    balance: { kept: 30_000 },
    payments: { length: 4 },
  });
});
it('saves the same form once and refuses wrong entries', async () => {
  const { order } = await sampleOrder(t.db);
  expect(data(await pay(order, 100, { requestKey: 'same' })).id).toBe(
    data(await pay(order, 100, { requestKey: 'same' })).id
  );
  expect(await pay(order, 0)).toMatchObject({
    fields: { amount: expect.any(String) },
  });
  expect(await pay(order, 100, { paidOn: '2026-12-28' })).toMatchObject({
    fields: { paidOn: expect.any(String) },
  });
  expect(await pay(99, 100)).toMatchObject({ error: 'not_found' });
  expect((await read(order)).payments).toHaveLength(1);
});
