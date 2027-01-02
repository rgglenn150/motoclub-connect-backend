import { randomUUID } from 'node:crypto';
import { expect, each } from './expect.js';
import { temporaryShop } from './http.js';
import { data, sampleOrder, sampleSpool, sampleSupply } from './support.js';

const t = temporaryShop();
const REPORTS = ['', '/expenses', '/filament', '/prints', '/orders'];
const send = async (...args) => data((await t.send(...args)).body);
const report = (name, month) =>
  send('GET', `/reports${name}${month ? `?month=${month}` : ''}`);
const today = async () => (await report('')).today;
const lastMonth = (day) => {
  const date = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
  date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
};

describe('reports (009)', () => {
  each(REPORTS)('answers for an empty shop', async (name) => {
    const day = await today();
    const found = await report(name);
    expect(found).toMatchObject({
      month: day.slice(0, 7),
      current: true,
      first: day.slice(0, 7),
      currencySymbol: '₱',
      otherCurrency: 0,
      trend: { length: 1 },
    });
    expect((await report(name, '2999-01')).month).toBe(day.slice(0, 7));
  });

  it('follows a made-up shop through its days (quickstart)', async () => {
    const s = await sampleOrder(t.db);
    const day = await today();
    const before = lastMonth(day);
    const print = (changes) =>
      send('POST', '/prints', {
        ...s.finished,
        requestKey: randomUUID(),
        printedOn: day,
        ...changes,
      });
    const gift = { orderId: null, title: 'Gift', supplies: [] };
    await print({ ...gift, good: 8, failed: 2 });
    await print({ ...gift, printedOn: before });
    const prints = await report('/prints');
    expect(prints).toMatchObject({
      good: 8,
      failed: 2,
      failureBp: 2_000,
      first: before.slice(0, 7),
      trend: { length: 2 },
    });
    expect((await report('/prints', before.slice(0, 7))).prints).toHaveLength(
      1
    );
    const filament = await report('/filament');
    expect([filament.grams, filament.spools[0].grams]).toEqual([
      12_000, 12_000,
    ]);
    expect(filament.spools[0].gramsLeft).toBe(26_000);

    // US2: 300 for a tool, 150 for a pack, 500 received
    const { id: tool } = await send('POST', '/expenses', {
      spentOn: day,
      kind: 'tools',
      amount: 30_000,
      note: null,
    });
    await send('POST', `/supplies/${s.ring}/buy`, {
      packs: 1,
      packSize: 10_000,
      packPrice: 15_000,
    });
    await send('POST', '/payments', {
      requestKey: 'pay',
      orderId: s.order,
      kind: 'received',
      amount: 50_000,
      paidOn: day,
      method: null,
    });
    expect(await report('')).toMatchObject({
      in: { total: 50_000 },
      out: { total: 45_000 },
      owed: { total: 12_000 },
      profit: { parts: { length: 2 } },
    });
    await send('POST', `/expenses/${tool}/cancel`, { reason: 'mistake' });
    expect(await report('/expenses')).toMatchObject({
      total: 15_000,
      list: { length: 2 },
    });

    // US3: the order needed a second print
    await print({});
    await print({ ...s.stopped, requestKey: 'again', printedOn: day });
    const stage = (to) =>
      send('POST', `/orders/${s.order}/stage`, { stage: to });
    await stage('delivered');
    const { quote, prints: own } = (await send('GET', `/orders/${s.order}`))
      .order;
    const [order] = (await report('/orders')).delivered;
    expect(order).toMatchObject({
      id: s.order,
      price: 62_000,
      quoted: 62_000 - quote.totalCost,
      real:
        62_000 -
        own.reduce((sum, p) => sum + p.totalCost, 0) -
        quote.packagingCost -
        quote.timeCost,
      hasPrints: true,
    });
    await stage('ready');
    expect((await report('/orders')).delivered).toEqual([]);
    await stage('delivered');
    expect((await report('/orders')).delivered).toHaveLength(1);
    await stage('cancelled');
    const { profit, owed } = await report('');
    expect(profit.parts.find((p) => p.kind === 'cancelled').amount).toBe(
      50_000 - own.reduce((sum, p) => sum + p.totalCost, 0)
    );
    expect(owed.total).toBe(0);
  });

  it('names no customer, and leaves every record as it was (FR-012)', async () => {
    await sampleOrder(t.db);
    await send('POST', '/orders/1/stage', { stage: 'delivered' });
    const all = async () =>
      JSON.stringify((await send('GET', '/backup/file')).records);
    const before = await all();
    for (const name of REPORTS) {
      const text = JSON.stringify(await report(name));
      expect(text).not.toMatch(/Sample Customer|customer/);
    }
    expect(await all()).toBe(before);
  });

  it('is closed to the limited key (FR-014)', async () => {
    const { key: shopKey } = await send('POST', '/key');
    for (const [method, path] of [
      ...REPORTS.map((name) => ['GET', `/reports${name}`]),
      ['GET', '/expenses'],
      ['POST', '/expenses'],
      ['POST', '/expenses/1/cancel'],
    ]) {
      const byKey = await t.byKey(method, path, undefined, { shopKey });
      expect([path, byKey.status]).toEqual([path, 404]);
      const signedIn = await t.send(method, path, undefined, {
        token: shopKey,
      });
      expect([path, signedIn.status]).toEqual([path, 401]);
    }
  });

  it('opens within 2 seconds with a year of 1,000 prints (SC-004)', async () => {
    const s = await sampleOrder(t.db);
    await send('POST', '/prints', { ...s.finished, printedOn: await today() });
    await send('POST', '/expenses', {
      spentOn: await today(),
      kind: 'other',
      amount: 1,
      note: null,
    });
    await send('POST', `/orders/${s.order}/stage`, { stage: 'delivered' });
    const day = new Date(`${await today()}T00:00:00Z`);
    const copies = async (name, count, change) => {
      const [record] = await t.all(name);
      await t.raw.collection(name).insertMany(
        Array.from({ length: count }, (_, i) => {
          const date = new Date(day);
          date.setUTCDate(date.getUTCDate() - (i % 360));
          const on = date.toISOString().slice(0, 10);
          return { ...record, _id: 1_000 + i, ...change(on, 1_000 + i, date) };
        })
      );
    };
    await copies('quotes', 400, () => ({}));
    await copies('orders', 400, (_, id) => ({ quoteId: id }));
    await copies('prints', 1_000, (printedOn, id) => ({
      printedOn,
      requestKey: `r${id}`,
      orderId: id < 1_400 ? id : null,
    }));
    await copies('expenses', 300, (spentOn) => ({ spentOn }));
    const [moved] = (await t.all('events')).filter(
      (e) => e.action === 'order.stage'
    );
    await t.raw.collection('events').insertMany(
      Array.from({ length: 5_000 }, (_, i) => ({
        ...moved,
        _id: 10_000 + i,
        records: [{ kind: 'orders', id: 1_000 + (i % 400) }],
      }))
    );
    for (const name of REPORTS) {
      const start = performance.now();
      const { trend } = await report(name);
      const took = performance.now() - start;
      expect([name, trend.length >= 12 || name === '/orders']).toEqual([
        name,
        true,
      ]);
      if (took > 2_000) throw new Error(`${name} took ${took} ms`);
    }
  });
});

it('a spool and supply added with their price show as money out', async () => {
  await send('POST', '/filament', {
    ...sampleSpool,
    expense: { amount: 80_000 },
  });
  await send('POST', '/supplies', {
    ...sampleSupply,
    expense: { amount: 15_000 },
  });
  const { out, profit } = await report('');
  expect([out.total, profit.total]).toEqual([95_000, 0]);
});
