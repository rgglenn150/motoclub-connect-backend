import { expect } from './expect.js';
import { temporaryShop } from './http.js';
import {
  addSpool,
  addSupply,
  archiveSpool,
  data,
  getPrint,
  getQuote,
  getSpool,
  logPrint,
  sampleOrder,
  sampleQuote,
  sampleSpool,
  sampleSupply,
  saveQuote,
  saveSettings,
  setQuoteStatus,
} from './support.js';

const t = temporaryShop();
let shopKey;
beforeEach(async () => {
  shopKey = (await t.send('POST', '/key')).body.data.key;
});
const ask = async (method, path, body, key) =>
  (await t.byKey(method, path, body, { shopKey, key })).body;
const today = async () => (await ask('GET', '/start')).data.today;

/** 005's worked example: one hook, 37.6 g and 1 h 52 min. */
const hook = (spoolId, changes = {}) => ({
  title: 'Hook',
  notes: null,
  quantity: 1,
  printMinutes: 112,
  designMinutes: 0,
  finishingMinutes: 0,
  packagingPerPiece: 0,
  filaments: [{ spoolId, gramsPerPiece: 3_760 }],
  supplies: [],
  finalPrice: null,
  shownPrice: 10_000,
  ...changes,
});
const spoolOf = async (changes) =>
  data(await addSpool(t.db, { ...sampleSpool, ...changes })).id;

describe('what Claude sees first', () => {
  it('has spools and supplies in use, and open orders without customer, price or notes (D7)', async () => {
    const s = await sampleOrder(t.db, { notes: 'Private note' });
    const old = await spoolOf({ color: 'Old' });
    data(await archiveSpool(t.db, old));
    data(await logPrint(t.db, s.finished, '2026-12-27'));
    const { data: seen } = await ask('GET', '/start');
    expect(seen.spools.map((x) => [x.id, x.gramsLeft])).toEqual([
      [s.spool, 38_000],
    ]);
    expect(seen.supplies).toHaveLength(2);
    expect(seen.orders).toEqual([
      {
        id: s.order,
        title: 'Clicker keychain',
        quantity: 10,
        good: 10,
        perPiece: {
          supplies: [
            { supplyId: s.ring, name: 'Key ring, 25 mm', amount: 100 },
            { supplyId: s.keySwitch, name: 'Switch', amount: 100 },
          ],
        },
      },
    ]);
    const text = JSON.stringify(seen);
    expect(text.includes('Sample Customer')).toBe(false);
    expect(text.includes('Private note')).toBe(false);
  });

  it('leaves out delivered and cancelled orders', async () => {
    const s = await sampleOrder(t.db);
    await t.send('POST', `/orders/${s.order}/stage`, { stage: 'cancelled' });
    expect((await ask('GET', '/start')).data.orders).toEqual([]);
  });
});

describe('prints by key', () => {
  const print = async (spoolId, changes = {}) => ({
    requestKey: 'plan-1',
    orderId: null,
    title: 'Hook',
    printedOn: await today(),
    good: 1,
    failed: 0,
    printMinutes: 112,
    wentWrong: null,
    filaments: [{ spoolId, grams: 3_760 }],
    supplies: [],
    countIsWrong: false,
    ...changes,
  });

  it('take the exact grams, and are marked (FR-005, FR-020)', async () => {
    const spool = await spoolOf();
    const { id } = data(await ask('POST', '/prints', await print(spool)));
    expect((await getSpool(t.db, spool)).gramsLeft).toBe(14_240);
    expect((await getPrint(t.db, id)).addedBy).toBe('chat');
  });

  it('give the same stock, cost and history as on screen, also for an order', async () => {
    const s = await sampleOrder(t.db);
    const day = await today();
    const onScreen = { ...s.finished, printedOn: day, good: 4 };
    const first = data(
      (await t.send('POST', '/prints', { ...onScreen, requestKey: 'a' })).body
    );
    const second = data(
      await ask('POST', '/prints', { ...onScreen, requestKey: 'b' })
    );
    const facts = async ({ id }) => {
      const { addedBy, createdAt, requestKey, ...same } = await getPrint(
        t.db,
        id
      );
      expect([Boolean(createdAt), Boolean(requestKey)]).toEqual([true, true]);
      return { mark: addedBy, same: { ...same, id: 0 } };
    };
    const [one, two] = [await facts(first), await facts(second)];
    expect(two.same).toEqual(one.same);
    expect([one.mark, two.mark]).toEqual([undefined, 'chat']);
    const taken = async (kind, { id }) =>
      (await t.all(kind))
        .filter((m) => m.printId === id)
        .map(({ change, reason, kind: what }) => [change, reason, what]);
    for (const kind of ['stock_movements', 'supply_movements']) {
      expect(await taken(kind, second)).toEqual(await taken(kind, first));
    }
    const [order] = (await ask('GET', '/start')).data.orders;
    expect(order.good).toBe(8);
  });

  it('are saved once, however often they are sent (FR-007)', async () => {
    const spool = await spoolOf();
    const body = await print(spool);
    const answers = await Promise.all(
      [1, 2, 3].map(() => ask('POST', '/prints', body, 'plan-1'))
    );
    // Also when the saved answers were cleared after a week.
    await t.raw.collection('requests').deleteMany({});
    answers.push(await ask('POST', '/prints', body, 'plan-1'));
    expect(new Set(answers.map((a) => a.data.id)).size).toBe(1);
    expect(await t.all('prints')).toHaveLength(1);
    expect((await getSpool(t.db, spool)).gramsLeft).toBe(14_240);
  });

  it('need a confirmation when the count is too low (US1 AC8)', async () => {
    const spool = await spoolOf({ gramsLeft: 1_000 });
    const body = await print(spool);
    const refused = await ask('POST', '/prints', body);
    expect(refused.error).toBe('count_too_low');
    expect(refused.message).toContain('27.6 g too low');
    expect(await t.all('prints')).toHaveLength(0);
    data(await ask('POST', '/prints', { ...body, countIsWrong: true }));
    expect((await getSpool(t.db, spool)).gramsLeft).toBe(0);
  });

  it('can be listed and cancelled, but not the ones logged on screen (FR-008)', async () => {
    const spool = await spoolOf();
    const mine = data(await ask('POST', '/prints', await print(spool))).id;
    const other = data(
      await logPrint(t.db, await print(spool, { requestKey: 'screen' }))
    ).id;
    const { prints } = (await ask('GET', '/prints')).data;
    expect(prints.map((p) => [p.id, p.title])).toEqual([[mine, 'Hook']]);
    const reason = { reason: 'wrong spool' };
    const refused = await ask('POST', `/prints/${other}/cancel`, reason);
    const none = await ask('POST', '/prints/99/cancel', reason);
    expect(refused).toEqual(none);
    expect(refused.error).toBe('not_found');
    data(await ask('POST', `/prints/${mine}/cancel`, reason));
    expect((await getSpool(t.db, spool)).gramsLeft).toBe(14_240);
    expect((await getPrint(t.db, other)).cancelledAt).toBeNull();
  });

  it('can not claim another origin', async () => {
    const spool = await spoolOf();
    const body = await print(spool, { addedBy: 'owner' });
    const { id } = data(await ask('POST', '/prints', body));
    expect((await getPrint(t.db, id)).addedBy).toBe('chat');
    const screen = await t.send('POST', '/prints', {
      ...body,
      requestKey: 'screen',
      addedBy: 'chat',
    });
    const saved = await getPrint(t.db, screen.body.data.id);
    expect('addedBy' in saved).toBe(false);
  });
});

describe('quotes by key', () => {
  it("calculate the spec's example without saving (FR-009, FR-010)", async () => {
    const spool = await spoolOf();
    const { shownPrice: _, ...asked } = hook(spool);
    const { data: price } = await ask('POST', '/quotes/price', asked);
    expect(price).toMatchObject({
      filamentCost: 3_008,
      electricityCost: 413,
      wearCost: 1_120,
      failureCost: 454,
      totalCost: 4_995,
      beforeRounding: 9_990,
      suggestedPrice: 10_000,
      finalPrice: 10_000,
      minimumUsed: true,
    });
    expect([await t.all('quotes'), await t.all('customers')]).toEqual([[], []]);
    // Only adding the spool was a save.
    expect(await t.all('requests')).toHaveLength(1);
    const wrong = await ask('POST', '/quotes/price', { ...asked, quantity: 0 });
    expect(Object.keys(wrong.fields)).toEqual(['quantity']);
  });

  it('are drafts with the same numbers as on screen, and marked (FR-009, FR-011, FR-020)', async () => {
    const spool = await spoolOf();
    const supply = data(await addSupply(t.db, sampleSupply)).id;
    const changes = {
      quantity: 10,
      printMinutes: 45,
      designMinutes: 30,
      packagingPerPiece: 500,
      filaments: [{ spoolId: spool, gramsPerPiece: 1_240 }],
      supplies: [{ supplyId: supply, amountPerPiece: 100 }],
      finalPrice: 50_000,
    };
    const { shownPrice: _, ...asked } = hook(spool, changes);
    const { suggestedPrice } = (await ask('POST', '/quotes/price', asked)).data;
    const mine = data(
      await ask('POST', '/quotes', {
        ...asked,
        customer: { name: 'Sample Customer' },
        shownPrice: suggestedPrice,
        status: 'accepted',
        addedBy: 'owner',
      })
    ).id;
    const screen = data(
      await saveQuote(t.db, sampleQuote(spool, { ...asked, title: 'Hook' }))
    ).id;
    const facts = async (id) => {
      const quote = await getQuote(t.db, id);
      // On screen, a typed name is always a new customer.
      for (const own of ['id', 'customerId', 'createdAt', 'updatedAt']) {
        delete quote[own];
      }
      delete quote.addedBy;
      return { ...quote, customer: quote.customer.name };
    };
    expect(await facts(mine)).toEqual(await facts(screen));
    expect((await getQuote(t.db, mine)).addedBy).toBe('chat');
    expect('addedBy' in (await getQuote(t.db, screen))).toBe(false);
    expect((await facts(mine)).status).toBe('draft');
    expect(await t.all('orders')).toHaveLength(0);
  });

  it('are refused when the shown price no longer fits', async () => {
    const spool = await spoolOf();
    data(await saveSettings(t.db, { minimumPrice: 20_000 }));
    const refused = await ask('POST', '/quotes', hook(spool));
    expect(refused.error).toBe('not_allowed');
    expect([await t.all('quotes'), await t.all('customers')]).toEqual([[], []]);
    const without = await ask(
      'POST',
      '/quotes',
      hook(spool, { shownPrice: undefined })
    );
    expect(Object.keys(without.fields)).toEqual(['shownPrice']);
  });

  it('can be changed while they are drafts and unchanged since seen (US2 AC4)', async () => {
    const spool = await spoolOf();
    const { id } = data(
      await ask(
        'POST',
        '/quotes',
        hook(spool, { customer: { name: 'Sample Customer' } })
      )
    );
    const seen = (await ask('GET', '/quotes')).data.quotes[0];
    expect([seen.id, seen.title, seen.filaments[0].gramsPerPiece]).toEqual([
      id,
      'Hook',
      3_760,
    ]);
    const change = hook(spool, {
      title: 'Bigger hook',
      seenAt: seen.updatedAt,
    });
    data(await ask('PUT', `/quotes/${id}`, change));
    const now = await getQuote(t.db, id);
    expect([now.title, now.customer.name, now.addedBy]).toEqual([
      'Bigger hook',
      'Sample Customer',
      'chat',
    ]);
    const late = await ask('PUT', `/quotes/${id}`, change);
    expect(late.error).toBe('not_allowed');
    data(await setQuoteStatus(t.db, id, 'sent'));
    const sent = await ask('PUT', `/quotes/${id}`, {
      ...change,
      seenAt: (await getQuote(t.db, id)).updatedAt,
    });
    expect(sent.error).toBe('locked');
    expect((await ask('GET', '/quotes')).data.quotes).toEqual([]);
  });

  it('made on screen can not be seen or changed (FR-011)', async () => {
    const spool = await spoolOf();
    const { id } = data(await saveQuote(t.db, sampleQuote(spool)));
    expect((await ask('GET', '/quotes')).data.quotes).toEqual([]);
    const change = hook(spool, { seenAt: new Date().toISOString() });
    const refused = await ask('PUT', `/quotes/${id}`, change);
    expect(refused).toEqual(await ask('PUT', '/quotes/99', change));
    expect(refused.error).toBe('not_found');
  });

  it('find a customer by name, and never tell one (FR-014, D12)', async () => {
    const spool = await spoolOf();
    data(await saveQuote(t.db, sampleQuote(spool)));
    const add = async (customer) => {
      const answer = await ask('POST', '/quotes', hook(spool, { customer }));
      return answer.ok
        ? (await getQuote(t.db, answer.data.id)).customer
        : answer;
    };
    expect((await add({ name: ' sample CUSTOMER ' })).id).toBe(1);
    expect(await add({ name: 'Sample' })).toMatchObject({
      id: 2,
      name: 'Sample',
    });
    const open = await add(undefined);
    expect(open.name).toBe('To be filled in');
    expect((await add(undefined)).id).toBe(open.id);
    expect((await add({ id: 1 })).error).toBe('invalid');

    const twin = sampleQuote(spool, { customer: { name: 'Sample' } });
    data(await saveQuote(t.db, twin));
    const several = await add({ name: 'Sample' });
    expect(several.error).toBe('not_allowed');

    // The owner filled in the name on screen.
    await t.raw
      .collection('quotes')
      .updateMany({ customerId: open.id }, { $set: { customerId: 1 } });
    const listed = JSON.stringify(await ask('GET', '/quotes'));
    expect(/sample customer|customer/i.test(listed)).toBe(false);
  });
});
