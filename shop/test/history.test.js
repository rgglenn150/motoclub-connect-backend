import assert from 'node:assert/strict';
import { SAVES } from '../app.js';
import { KEY_SAVES } from '../by-key.js';
import { COLLECTIONS } from '../records.js';
import { record } from '../services/history.js';
import { expect } from './expect.js';
import { temporaryShop } from './http.js';
import {
  addSpool,
  data,
  sampleOrder,
  sampleQuote,
  sampleSpool,
  sampleSupply,
} from './support.js';

const t = temporaryShop();
const events = () => t.all('events');
const page = async (search = '') =>
  (await t.send('GET', `/history${search}`)).body.data;
const today = async () => (await t.send('GET', '/orders')).body.data.today;

/** Runs a save and gives the entries it added. */
async function added(run) {
  const before = new Set((await events()).map((e) => e._id));
  const { body } = await run();
  return {
    body,
    entries: (await events()).filter((e) => !before.has(e._id)),
  };
}
const row = (id, createdAt, changes = {}) => ({
  _id: id,
  action: 'spool.edited',
  areas: ['filament'],
  records: [{ kind: 'spools', id: 1 }],
  name: 'PLA, Green',
  amount: null,
  day: null,
  reason: null,
  lines: [],
  changes: [],
  earlier: false,
  createdAt,
  ...changes,
});

describe('entries themselves (007 FR-003, FR-009)', () => {
  it('can only be added', async () => {
    expect(COLLECTIONS.events.can).toEqual([]);
    data(await addSpool(t.db, sampleSpool));
    const before = await events();
    const id = before.at(-1)._id;
    for (const change of [
      (r) => r.update('events', id, { name: 'x' }),
      (r) => r.remove('events', id),
      (r) => r.cancel('events', id, 'x'),
    ]) {
      await assert.rejects(t.db.read(change));
    }
    expect(await events()).toEqual(before);
  });
  it('must have the right shape', async () => {
    const add = (changes) =>
      t.raw.collection('events').insertOne(row(900, new Date(), changes));
    for (const wrong of [
      { action: 'spool.exploded' },
      { areas: ['customers'] },
      { areas: [] },
      { lines: [{ kind: 'spools', id: 1 }] },
      { customer: 'Sample' },
      { addedBy: 'someone' },
    ]) {
      await assert.rejects(add(wrong), { name: 'MongoServerError' });
    }
    await add({});
  });
});

describe('every save there is', () => {
  /** Address of the save, what it sends, and the action it must leave. The order matters. */
  async function steps() {
    const day = await today();
    const quote = (changes) => sampleQuote(1, changes);
    const print = (requestKey, changes) => ({
      requestKey,
      orderId: 1,
      title: null,
      printedOn: day,
      good: 2,
      failed: 1,
      printMinutes: 60,
      wentWrong: 'Came loose',
      filaments: [{ spoolId: 1, grams: 1_000 }],
      supplies: [{ supplyId: 1, amount: 200 }],
      countIsWrong: false,
      ...changes,
    });
    const payment = (requestKey, kind, amount) => ({
      requestKey,
      orderId: 1,
      kind,
      amount,
      paidOn: day,
      method: null,
    });
    const { gramsLeft: _, ...spool } = sampleSpool;
    const { unit: __, amountLeft: ___, ...supply } = sampleSupply;
    return [
      ['PATCH /settings', 0, { markupBp: 12_000 }, 'settings.changed'],
      ['POST /filament', 0, sampleSpool, 'spool.added'],
      ['PUT /filament/:id', 1, { ...spool, price: 75_000 }, 'spool.edited'],
      [
        'POST /filament/:id/correct',
        1,
        { gramsLeft: 17_000, reason: 'weighed' },
        'spool.corrected',
      ],
      ['POST /filament/:id/archive', 1, {}, 'spool.archived'],
      ['POST /filament/:id/restore', 1, {}, 'spool.restored'],
      ['POST /supplies', 0, sampleSupply, 'supply.added'],
      ['PUT /supplies/:id', 1, { ...supply, name: 'Ring' }, 'supply.edited'],
      [
        'POST /supplies/:id/buy',
        1,
        { packs: 2, packSize: 10_000, packPrice: 16_000 },
        'supply.bought',
      ],
      [
        'POST /supplies/:id/use',
        1,
        { amount: 1_000, reason: 'gift' },
        'supply.used',
      ],
      [
        'POST /supplies/:id/count',
        1,
        { amountLeft: 25_000, reason: 'counted' },
        'supply.counted',
      ],
      ['POST /supplies/:id/archive', 1, {}, 'supply.archived'],
      ['POST /supplies/:id/restore', 1, {}, 'supply.restored'],
      ['POST /quotes', 0, quote(), 'quote.added'],
      ['PUT /quotes/:id', 1, quote({ quantity: 3 }), 'quote.edited'],
      ['POST /quotes/:id/status', 1, { status: 'sent' }, 'quote.sent'],
      ['POST /quotes/:id/status', 1, { status: 'declined' }, 'quote.declined'],
      ['POST /quotes/:id/undo', 1, {}, 'quote.undone'],
      ['POST /quotes/:id/status', 1, { status: 'accepted' }, 'quote.accepted'],
      [
        'PATCH /orders/:id',
        1,
        { dueDate: '2030-01-05', notes: 'Private note' },
        'order.edited',
      ],
      ['POST /orders/:id/stage', 1, { stage: 'ready' }, 'order.stage'],
      ['POST /orders/:id/stage', 1, { stage: 'cancelled' }, 'order.cancelled'],
      ['POST /orders/:id/stage', 1, { stage: 'todo' }, 'order.reopened'],
      ['POST /prints', 0, print('p1'), 'print.logged'],
      ['POST /prints/:id/cancel', 1, { reason: 'mistake' }, 'print.cancelled'],
      [
        'POST /payments',
        0,
        payment('a', 'received', 5_000),
        'payment.received',
      ],
      ['POST /payments', 0, payment('b', 'returned', 500), 'payment.returned'],
      [
        'POST /payments/:id/cancel',
        2,
        { reason: 'mistake' },
        'payment.cancelled',
      ],
      [
        'POST /expenses',
        0,
        { spentOn: day, kind: 'tools', amount: 5_000, note: 'Private note' },
        'expense.added',
      ],
      [
        'POST /expenses/:id/cancel',
        1,
        { reason: 'mistake' },
        'expense.cancelled',
      ],
      ['POST /quotes', 0, quote(), 'quote.added'],
      ['DELETE /quotes/:id', 2, {}, 'quote.deleted'],
    ];
  }
  const askFor = (send, address, id, body, options) => {
    const [method, path] = address.split(' ');
    return send(method, path.replace(':id', id), body, options);
  };

  it('leaves exactly one entry, and one already done or refused leaves none (FR-002, SC-001)', async () => {
    const seen = new Set();
    for (const [address, id, body, action] of await steps()) {
      const key = `${address} ${seen.size} ${action}`;
      const save = () => askFor(t.send, address, id, body, { key });
      const first = await added(save);
      assert.equal(first.body.ok, true, `${address} ${JSON.stringify(first)}`);
      expect([address, first.entries.map((e) => e.action)]).toEqual([
        address,
        [action],
      ]);
      expect([address, (await added(save)).entries]).toEqual([address, []]);
      seen.add(address);
    }
    // An order for a quote accepted before orders existed.
    data((await t.send('POST', '/quotes', sampleQuote(1))).body);
    await t.raw
      .collection('quotes')
      .updateOne({ _id: 3 }, { $set: { status: 'accepted' } });
    const order = () => t.send('POST', '/orders', { quoteId: 3 });
    expect((await added(order)).entries.map((e) => e.action)).toEqual([
      'order.created',
    ]);
    expect((await added(order)).entries).toEqual([]);
    seen.add('POST /orders');
    // A save that is added to the shop later must be added here too.
    expect([...seen].sort()).toEqual(Object.keys(SAVES).sort());

    for (const address of Object.keys(SAVES)) {
      const refused = await added(() => askFor(t.send, address, 99, null));
      expect([address, refused.entries]).toEqual([address, []]);
    }
    await amountsAddUp();
    await nothingPrivate();
  });

  /** SC-002 */
  async function amountsAddUp() {
    const listed = {};
    for (const { kind, id, change } of (await events()).flatMap(
      (e) => e.lines
    )) {
      listed[`${kind} ${id}`] = (listed[`${kind} ${id}`] ?? 0) + change;
    }
    const { spools } = (await t.send('GET', '/filament')).body.data;
    const { supplies } = (await t.send('GET', '/supplies')).body.data;
    expect(listed).toEqual({
      ...Object.fromEntries(spools.map((s) => [`spools ${s.id}`, s.gramsLeft])),
      ...Object.fromEntries(
        supplies.map((s) => [`supplies ${s.id}`, s.amountLeft])
      ),
    });
  }
  /** FR-010 */
  async function nothingPrivate() {
    const text = JSON.stringify(await events());
    expect(text).not.toMatch(/Sample Customer|Private note|shop_|http/);
  }

  it('adds none when nothing changed', async () => {
    const s = await sampleOrder(t.db);
    const { gramsLeft: _, ...spool } = sampleSpool;
    const quote = data(
      (await t.send('POST', '/quotes', sampleQuote(s.spool))).body
    ).id;
    const { customerId } = (await t.all('quotes')).at(-1);
    for (const [address, id, body] of [
      ['PATCH /settings', 0, { markupBp: 10_000 }],
      ['PUT /filament/:id', s.spool, spool],
      ['POST /filament/:id/restore', s.spool, {}],
      ['POST /supplies/:id/restore', s.ring, {}],
      ['POST /orders/:id/stage', s.order, { stage: 'todo' }],
      ['PATCH /orders/:id', s.order, { dueDate: null, notes: null }],
      [
        'PUT /quotes/:id',
        quote,
        sampleQuote(s.spool, { customer: { id: customerId } }),
      ],
    ]) {
      const { body: answer, entries } = await added(() =>
        askFor(t.send, address, id, body)
      );
      expect([address, answer.ok, entries]).toEqual([address, true, []]);
    }
  });

  it('marks what Claude did, also changes and cancellations (FR-011)', async () => {
    const shopKey = data((await t.send('POST', '/key')).body).key;
    const byKey = (method, path, body) =>
      t.byKey(method, path, body, { shopKey });
    await t.send('POST', '/filament', sampleSpool);
    const { rates: _, customer: __, ...quote } = sampleQuote(1);
    const price = async (changes) =>
      data(
        (await byKey('POST', '/quotes/price', { ...quote, ...changes })).body
      ).suggestedPrice;
    const shownPrice = await price({});
    const done = new Map();
    const run = async (address, id, body) => {
      const { body: answer, entries } = await added(() =>
        askFor(byKey, address, id, body)
      );
      assert.equal(answer.ok, true, JSON.stringify(answer));
      done.set(
        address,
        entries.map((e) => [e.action, e.addedBy])
      );
    };
    await run('POST /quotes', 0, { ...quote, shownPrice });
    const [{ updatedAt }] = await t.all('quotes');
    await run('PUT /quotes/:id', 1, {
      ...quote,
      title: 'Other',
      shownPrice,
      seenAt: updatedAt.toISOString(),
    });
    await run('POST /prints', 0, {
      requestKey: 'k',
      orderId: null,
      title: 'Hook',
      printedOn: await today(),
      good: 1,
      failed: 0,
      printMinutes: 10,
      wentWrong: null,
      filaments: [{ spoolId: 1, grams: 100 }],
      supplies: [],
      countIsWrong: false,
    });
    await run('POST /prints/:id/cancel', 1, { reason: 'mistake' });
    expect([...done.keys()].sort()).toEqual(Object.keys(KEY_SAVES).sort());
    expect([...done.values()]).toEqual([
      [['quote.added', 'chat']],
      [['quote.edited', 'chat']],
      [['print.logged', 'chat']],
      [['print.cancelled', 'chat']],
    ]);
    expect((await byKey('GET', '/history')).status).toBe(404);
  });

  it("has one for making and ending Claude's key, without the key (FR-010)", async () => {
    const made = await added(() => t.send('POST', '/key'));
    expect(made.entries.map((e) => e.action)).toEqual(['key.made']);
    const text = JSON.stringify(await events());
    expect(text.includes(made.body.data.key)).toBe(false);
    const end = () => t.send('DELETE', '/key');
    expect((await added(end)).entries.map((e) => e.action)).toEqual([
      'key.ended',
    ]);
    expect((await added(end)).entries).toEqual([]);
  });
});

describe('what an entry tells', () => {
  it('lists what a print used, and what its cancellation put back (FR-006)', async () => {
    const s = await sampleOrder(t.db);
    const print = { ...s.finished, printedOn: await today(), failed: 2 };
    const { id } = data((await t.send('POST', '/prints', print)).body);
    await t.send('POST', `/prints/${id}/cancel`, { reason: 'wrong order' });
    const [cancelled, logged] = (await page()).entries;
    expect(logged).toMatchObject({
      action: 'print.logged',
      areas: ['prints', 'filament', 'supplies', 'orders'],
      open: { kind: 'prints', id },
      name: 'O-0001, Clicker keychain',
      amount: '10 good, 2 failed',
      day: print.printedOn,
      lines: [
        {
          kind: 'spools',
          id: s.spool,
          name: 'PLA Basic, Green',
          unit: 'gram',
          change: -12_000,
          corrected: false,
        },
        { id: s.ring, name: 'Key ring, 25 mm', unit: 'piece', change: -1_000 },
        { id: s.keySwitch, name: 'Switch', change: -1_000 },
      ],
      earlier: false,
      addedBy: null,
    });
    expect(cancelled).toMatchObject({
      action: 'print.cancelled',
      reason: 'wrong order',
      lines: [{ change: 12_000 }, { change: 1_000 }, { change: 1_000 }],
    });
  });

  it('shows a corrected count and the use apart, so they add up', async () => {
    const s = await sampleOrder(t.db);
    data(
      (
        await t.send('POST', '/prints', {
          ...s.stopped,
          printedOn: await today(),
          filaments: [{ spoolId: s.spool, grams: 60_000 }],
          countIsWrong: true,
        })
      ).body
    );
    const [entry] = (await page()).entries;
    expect(entry.lines).toMatchObject([
      { change: 10_000, corrected: true },
      { change: -60_000, corrected: false },
    ]);
    expect(entry).toMatchObject({
      amount: '0 good, 10 failed',
      reason: 'Came off the plate',
    });
  });

  it('opens a record only while it exists (FR-007)', async () => {
    const s = await sampleOrder(t.db);
    const accepted = (await page()).entries[0];
    expect(accepted).toMatchObject({
      action: 'quote.accepted',
      areas: ['quotes', 'orders'],
      open: { kind: 'orders', id: s.order },
      name: 'Q-0001, Clicker keychain',
      amount: '₱620.00',
    });
    await t.send('POST', `/quotes/${s.quote}/undo`);
    expect((await page()).entries[1].open).toEqual({
      kind: 'quotes',
      id: s.quote,
    });
    await t.send('DELETE', `/quotes/${s.quote}`);
    const left = (await page('?area=quotes')).entries;
    expect(left.map((e) => [e.action, e.open, e.name])).toEqual(
      ['quote.deleted', 'quote.undone', 'quote.accepted', 'quote.added'].map(
        (action) => [action, null, 'Q-0001, Clicker keychain']
      )
    );
  });

  it('shows what a purchase cost and the new price', async () => {
    await t.send('POST', '/supplies', sampleSupply);
    await t.send('POST', '/supplies/1/buy', {
      packs: 2,
      packSize: 10_000,
      packPrice: 16_000,
    });
    expect((await page()).entries[0]).toMatchObject({
      action: 'supply.bought',
      amount: '₱320.00',
      lines: [{ change: 20_000, unit: 'piece' }],
      changes: [{ label: 'Pack price', from: '₱150.00', to: '₱160.00' }],
    });
  });
});

describe('the list (FR-004, FR-008)', () => {
  const at = (minute) => new Date(Date.UTC(2027, 0, 5, 0, minute));
  const fill = (rows) => t.raw.collection('events').insertMany(rows);

  it('gives 50 at a time, newest first, without gaps or repeats', async () => {
    // Several entries of the same moment, and numbers that don't follow the time.
    const rows = Array.from({ length: 120 }, (_, i) =>
      row(1_000 - i, at(Math.floor(i / 7)))
    );
    await fill(rows);
    const seen = [];
    let before = '';
    for (const size of [50, 50, 21]) {
      const { entries, older } = await page(before && `?before=${before}`);
      expect(entries).toHaveLength(size);
      seen.push(...entries.map((e) => e.id));
      before = older;
    }
    expect(before).toBeNull();
    const wanted = [...(await events())]
      .sort((a, b) => b.createdAt - a.createdAt || b._id - a._id)
      .map((e) => e._id);
    expect(seen).toEqual(wanted);
  });

  it('can show one area, with its own older entries', async () => {
    await fill(
      Array.from({ length: 60 }, (_, i) =>
        row(1_000 + i, at(i), {
          areas: i % 2 ? ['prints', 'filament'] : ['quotes'],
        })
      )
    );
    expect((await page('?area=filament')).entries).toHaveLength(30);
    expect((await page('?area=prints&before=1031')).entries).toHaveLength(15);
    expect((await page('?area=payments')).entries).toEqual([]);
    expect((await page('?area=nonsense')).entries).toHaveLength(50);
    for (const before of ['abc', '-1', '0', '999999']) {
      const { entries } = await page(`?before=${before}`);
      expect(entries[0].id).toBe(1_059);
    }
  });

  it('is as quick as the quotes page with 5,000 entries (SC-003)', async () => {
    const s = await sampleOrder(t.db);
    await fill(
      Array.from({ length: 5_000 }, (_, i) =>
        row(10_000 + i, at(i), { records: [{ kind: 'quotes', id: s.quote }] })
      )
    );
    const quickest = async (path) => {
      const times = [];
      for (let i = 0; i < 8; i++) {
        const start = performance.now();
        await t.send('GET', path);
        times.push(performance.now() - start);
      }
      return Math.min(...times);
    };
    const quotes = await quickest('/quotes');
    const history = await quickest('/history?area=filament');
    // "As quick" for the owner: a difference nobody can see.
    assert.ok(history < quotes + 50, `${history} ms against ${quotes} ms`);
  });

  it('keeps nothing when the save fails afterwards (FR-002)', async () => {
    const before = await events();
    await assert.rejects(
      t.db.write({ key: 'x', content: '' }, async (records) => {
        await record(records, { action: 'key.made', areas: ['settings'] });
        throw new Error('later');
      })
    );
    expect(await events()).toEqual(before);
  });
});
