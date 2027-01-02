import { expect, each } from './expect.js';
import { temporaryShop } from './http.js';
import {
  sampleOrder,
  sampleQuote,
  sampleSpool,
  sampleSupply,
} from './support.js';

const t = temporaryShop();

it('gives a page everything it needs in one answer', async () => {
  const s = await sampleOrder(t.db);
  const page = async (path) => (await t.send('GET', path)).body.data;
  expect(await page(`/orders/${s.order}`)).toMatchObject({
    order: { id: s.order, quote: { customer: { name: 'Sample Customer' } } },
    spools: [{ id: s.spool, gramsLeft: 50_000, archived: false }],
    supplies: { length: 2 },
    today: expect.any(String),
  });
  expect(await page(`/quotes/${s.quote}`)).toMatchObject({
    quote: { status: 'accepted' },
    order: { id: s.order, empty: true },
    form: null,
    shopName: 'My 3D Print Shop',
  });
  expect(await page('/quotes/form')).toMatchObject({
    form: {
      spools: { length: 1 },
      supplies: { length: 2 },
      defaultPackaging: 0,
    },
    ratesToCheck: { length: 5 },
  });
  expect(await page('/orders')).toMatchObject({
    orders: { length: 1 },
    owed: 62_000,
    hasOrders: true,
  });
  expect(await page('/orders?view=delivered')).toMatchObject({
    orders: [],
    hasOrders: true,
  });
  expect(await page('/supplies?low=1')).toMatchObject({
    supplies: { length: 1 },
    inUse: 2,
    groups: ['Keychains'],
  });
  expect(await page('/filament?archived=1')).toMatchObject({ spools: [] });
  expect(await page('/customers?search=samp')).toMatchObject({
    customers: [{ name: 'Sample Customer' }],
  });
});

it('keeps an archived spool and supply in the form of a quote that uses them', async () => {
  const send = async (...args) => (await t.send(...args)).body.data;
  const spool = (await send('POST', '/filament', sampleSpool)).id;
  const supply = (await send('POST', '/supplies', sampleSupply)).id;
  const { id } = await send(
    'POST',
    '/quotes',
    sampleQuote(spool, {
      supplies: [{ supplyId: supply, amountPerPiece: 100 }],
    })
  );
  await send('POST', `/filament/${spool}/archive`);
  await send('POST', `/supplies/${supply}/archive`);
  expect(await send('GET', `/quotes/${id}`)).toMatchObject({
    form: { spools: [{ archived: true }], supplies: [{ archived: true }] },
  });
  expect(await send('GET', '/quotes/form')).toMatchObject({
    form: { spools: [], supplies: [] },
  });
});

describe('saving', () => {
  it('needs a key, and the same key saves once (FR-011)', async () => {
    const none = await t.send('POST', '/filament', sampleSpool, { key: null });
    expect([none.status, none.body.error]).toEqual([400, 'invalid']);
    const answers = [];
    for (let i = 0; i < 2; i++)
      answers.push(
        (await t.send('POST', '/filament', sampleSpool, { key: 'k' })).body
      );
    expect(answers[0]).toEqual(answers[1]);
    expect(await t.all('spools')).toHaveLength(1);
    const other = await t.send(
      'POST',
      '/filament',
      { ...sampleSpool, price: 1 },
      { key: 'k' }
    );
    expect([other.status, other.body.error]).toEqual([409, 'not_allowed']);
    const elsewhere = await t.send('POST', '/filament/1/archive', undefined, {
      key: 'k',
    });
    expect(elsewhere.status).toBe(409);
  });
  it('takes the number of a quote from the address only', async () => {
    const spool = (await t.send('POST', '/filament', sampleSpool)).body.data.id;
    const save = (method, path, body) => t.send(method, path, body);
    await save('POST', '/quotes', sampleQuote(spool));
    const second = await save('POST', '/quotes', sampleQuote(spool, { id: 1 }));
    expect(second.body.data).toEqual({ id: 2 });
    await save(
      'PUT',
      '/quotes/2',
      sampleQuote(spool, { id: 1, title: 'Changed' })
    );
    expect((await t.all('quotes')).map((q) => q.title)).toEqual([
      'Brick stamp',
      'Changed',
    ]);
  });
});

describe('what is wrong with a request', () => {
  each([
    ['GET', '/quotes/99', undefined, 404, 'not_found'],
    ['GET', '/quotes/abc', undefined, 404, 'not_found'],
    ['GET', '/quotes/0', undefined, 404, 'not_found'],
    ['GET', '/nothing', undefined, 404, 'not_found'],
    ['POST', '/filament/abc/archive', undefined, 404, 'not_found'],
    ['POST', '/filament/99/archive', undefined, 404, 'not_found'],
    ['POST', '/filament', undefined, 400, 'invalid'],
    ['POST', '/quotes', [], 400, 'invalid'],
    ['POST', '/orders', {}, 400, 'invalid'],
    ['POST', '/orders', { quoteId: { $ne: null } }, 400, 'invalid'],
    ['POST', '/orders', { quoteId: 99 }, 404, 'not_found'],
    ['PATCH', '/settings', { $set: { shopName: 'x' } }, 400, 'invalid'],
    ['POST', '/quotes/1/status', undefined, 400, 'invalid'],
    ['POST', '/prints', undefined, 400, 'invalid'],
    // There is no way to edit or delete these (FR-013).
    ['DELETE', '/prints/1', undefined, 404, 'not_found'],
    ['PUT', '/prints/1', {}, 404, 'not_found'],
    ['DELETE', '/payments/1', undefined, 404, 'not_found'],
    ['PATCH', '/payments/1', {}, 404, 'not_found'],
    ['DELETE', '/expenses/1', undefined, 404, 'not_found'],
    ['PUT', '/expenses/1', {}, 404, 'not_found'],
    ['POST', '/expenses', undefined, 400, 'invalid'],
    ['POST', '/expenses/99/cancel', { reason: 'x' }, 404, 'not_found'],
  ])('answers', async (method, path, body, status, error) => {
    const found = await t.send(method, path, body);
    expect([found.status, found.body.error]).toEqual([status, error]);
  });
});
