import { gzipSync } from 'node:zlib';
import { checksumOf, makeFile, totalsOf } from '../backup/file.js';
import { isEmpty } from '../backup/restore.js';
import { startHistory } from '../earlier.js';
import { prepare } from '../records.js';
import { expect } from './expect.js';
import { temporaryShop } from './http.js';
import {
  addExpense,
  addSpool,
  cancelPayment,
  cancelPrint,
  data,
  deleteQuote,
  logPrint,
  recordPayment,
  sampleOrder,
  sampleQuote,
  sampleSpool,
  saveQuote,
  saveSettings,
} from './support.js';

const t = temporaryShop();
const TODAY = '2026-12-27';
const KINDS = [
  'settings',
  'customers',
  'spools',
  'stock_movements',
  'supplies',
  'supply_movements',
  'quotes',
  'orders',
  'prints',
  'payments',
  'expenses',
];

/** Every kind of record, with a cancelled print and payment, and a deleted quote. */
async function fill() {
  const s = await sampleOrder(t.db);
  data(await logPrint(t.db, s.finished, TODAY));
  const stopped = data(await logPrint(t.db, s.stopped, TODAY)).id;
  data(await cancelPrint(t.db, stopped, { reason: 'mistake' }));
  const pay = (requestKey, kind, amount) =>
    recordPayment(
      t.db,
      {
        requestKey,
        orderId: s.order,
        kind,
        amount,
        paidOn: TODAY,
        method: null,
      },
      TODAY
    );
  data(await pay('a', 'received', 50_000));
  data(await pay('b', 'returned', 1_000));
  const wrong = data(await pay('c', 'received', 700)).id;
  data(await cancelPayment(t.db, wrong, { reason: 'mistake' }));
  const extra = data(await saveQuote(t.db, sampleQuote(s.spool))).id;
  data(await deleteQuote(t.db, extra));
  const spent = { spentOn: TODAY, kind: 'tools', amount: 4_500, note: null };
  data(await addExpense(t.db, spent, TODAY));
  data(await saveSettings(t.db, { shopName: 'Sample Shop' }));
  return { ...s, extra };
}
const everything = async () =>
  Object.fromEntries(
    await Promise.all(
      [...KINDS, 'counters'].map(async (kind) => [
        kind,
        // A restore adds its own entry to the history, which is compared on its own below.
        (await t.all(kind))
          .filter(({ _id }) => _id !== 'events')
          .sort((a, b) => (a._id < b._id ? -1 : 1)),
      ])
    )
  );
async function empty() {
  for (const kind of [...KINDS, 'events', 'counters', 'requests']) {
    await t.raw.collection(kind).deleteMany({});
  }
  await prepare(t.raw);
  await startHistory(t.raw);
}
const download = async () => (await t.send('GET', '/backup/file')).body.data;
const upload = (file, options) =>
  t
    .send('POST', '/backup/restore', undefined, options)
    .set('Content-Type', 'application/gzip')
    .send(Buffer.isBuffer(file) ? file : gzipSync(JSON.stringify(file)));
/** The same file from before some kinds of records existed: expenses (009), history (007). */
const older = (file, missing = ['events', 'expenses']) => {
  const records = structuredClone(file.records);
  for (const kind of missing) delete records[kind];
  records.counters = records.counters.filter((c) => !missing.includes(c._id));
  return { ...file, records, checksum: checksumOf(records) };
};
/** The same file as if the shop had made it with these records. */
const remade = (file, change) => {
  const records = structuredClone(file.records);
  change(records);
  return makeFile(records);
};

describe('the backup file (FR-018)', () => {
  it('has every record, and nothing that belongs to the server', async () => {
    const s = await fill();
    const file = await download();
    expect(Object.keys(file.records)).toEqual([...KINDS, 'events', 'counters']);
    expect(file.records.prints).toHaveLength(2);
    expect(JSON.stringify(file)).not.toContain('aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(file.totals).toEqual({
      counts: {
        settings: 1,
        customers: 2,
        spools: 1,
        stock_movements: 4,
        supplies: 2,
        supply_movements: 4,
        quotes: 1,
        orders: 1,
        prints: 2,
        payments: 3,
      },
      quotePrices: 62_000,
      received: 50_000,
      returned: 1_000,
      cancelledPayments: 700,
      printCosts:
        file.records.prints[0].totalCost + file.records.prints[1].totalCost,
      gramsLeft: { [s.spool]: 38_000 },
      suppliesLeft: { [s.ring]: 24_000, [s.keySwitch]: 1_000 },
    });
  });
  it('shows no names or links in its totals (FR-017)', async () => {
    await fill();
    const { totals } = await download();
    expect(JSON.stringify(totals)).not.toMatch(/Sample|http|Clicker/);
  });
  it('has a different checksum when anything is different', async () => {
    await fill();
    const { records, checksum } = await download();
    records.spools[0].color = 'Red';
    expect(checksumOf(records) === checksum).toBe(false);
  });
});

describe('restoring (FR-020)', () => {
  it('puts everything back, exactly, with the numbers continuing', async () => {
    const s = await fill();
    const before = await everything();
    const file = await download();
    await empty();
    const { status, body } = await upload(file);
    expect([status, body.data?.totals]).toEqual([200, file.totals]);
    expect(await everything()).toEqual(before);
    const next = data(await saveQuote(t.db, sampleQuote(s.spool))).id;
    expect(next).toBe(s.extra + 1);
  });
  it('gives the first answer again for the same key', async () => {
    await fill();
    const file = await download();
    await empty();
    const first = await upload(file, { key: 'once' });
    const again = await upload(file, { key: 'once' });
    expect(again.body).toEqual(first.body);
    expect(await t.all('quotes')).toHaveLength(1);
  });
  it('is refused when the shop has any record', async () => {
    await fill();
    const file = await download();
    await empty();
    data(await addSpool(t.db, sampleSpool));
    const before = await everything();
    const { status, body } = await upload(file);
    expect([status, body.error]).toEqual([409, 'not_allowed']);
    expect(await everything()).toEqual(before);
  });
  it('keeps numbers used, when an emptied shop had higher ones', async () => {
    const s = await fill();
    const file = await download();
    await empty();
    await t.raw.collection('counters').insertOne({ _id: 'quotes', last: 90 });
    expect((await upload(file)).status).toBe(200);
    expect(data(await saveQuote(t.db, sampleQuote(s.spool))).id).toBe(91);
  });
});

describe('a file that is not right leaves the shop empty', () => {
  const refused = async (sent, status = 400) => {
    await empty();
    const before = await everything();
    const answer = await upload(sent);
    expect([answer.status, answer.body.ok]).toEqual([status, false]);
    expect(answer.body.message).toContain('othing was restored');
    expect(await everything()).toEqual(before);
    return answer.body;
  };
  it('one changed number', async () => {
    await fill();
    const file = await download();
    for (const change of [
      (f) => (f.records.quotes[0].finalPrice += 1),
      (f) => (f.records.spools[0].price += 1),
      (f) => (f.totals.received += 1),
      (f) => f.records.payments.pop(),
      (f) => delete f.records.prints,
      (f) => (f.records.quotes[0] = null),
      (f) => (f.records.counters[0]._id = 'constructor'),
      (f) => (f.records.settings = []),
    ]) {
      const wrong = structuredClone(file);
      change(wrong);
      expect((await refused(wrong)).message).toContain('changed or damaged');
    }
  });
  it("records the database can't accept", async () => {
    await fill();
    const file = await download();
    for (const change of [
      (r) => (r.payments[0].amount = 0.5),
      (r) => (r.spools[0].unknown = 1),
      (r) => r.quotes.push(r.quotes[0]),
      (r) => (r.prints[1].requestKey = r.prints[0].requestKey),
    ]) {
      const { message } = await refused(remade(file, change));
      expect(message).toContain("can't accept");
    }
  });
  it('a time that is not a time', async () => {
    await fill();
    await refused(
      remade(await download(), (r) => (r.spools[0].createdAt = 'yesterday'))
    );
  });
  it('something else', async () => {
    const version = { ...makeFile((await download()).records), version: 2 };
    expect((await refused(version)).message).toContain('another version');
    await refused({ format: 'other' });
    await refused(null);
    await refused([]);
    await refused(Buffer.from('not compressed'));
    await refused(gzipSync('{"cut'));
    await refused(gzipSync(Buffer.alloc(40 * 1024 * 1024)));
    await refused(Buffer.alloc(5 * 1024 * 1024), 413);
    await empty();
    const form = await t.send('POST', '/backup/restore', { a: 1 });
    expect([form.status, form.body.error]).toEqual([400, 'invalid']);
  });
  it('a save without a key', async () => {
    const file = await download();
    const { status } = await upload(file, { key: null });
    expect(status).toBe(400);
  });
});

it('adds up an empty shop', async () => {
  const { records } = await download();
  expect(totalsOf(records)).toMatchObject({ quotePrices: 0, gramsLeft: {} });
});

it('keeps the mark of what Claude added, and older files without it still restore (005 FR-021)', async () => {
  const spool = data(await addSpool(t.db, sampleSpool)).id;
  const { key } = (await t.send('POST', '/key')).body.data;
  const body = {
    ...sampleQuote(spool, { customer: null }),
    shownPrice: 55_000,
  };
  delete body.rates;
  const byKey = await t.byKey('POST', '/quotes', body, { shopKey: key });
  if (!byKey.body.ok) throw new Error(JSON.stringify(byKey.body));
  data(await saveQuote(t.db, sampleQuote(spool)));
  const marks = (records) => records.map((quote) => quote.addedBy);
  const file = (await t.send('GET', '/backup/file')).body.data;
  expect(marks(file.records.quotes)).toEqual(['chat', undefined]);
  await empty();
  expect((await upload(file)).body.ok).toBe(true);
  expect(marks(await t.all('quotes'))).toEqual(['chat', undefined]);
});

describe('history in a backup (007 FR-013)', () => {
  const actions = async () => (await t.all('events')).map((e) => e.action);
  it("comes back as it was, plus the restore, and replaces the empty shop's own", async () => {
    await fill();
    const file = await download();
    await empty();
    data(await saveSettings(t.db, { shopName: 'New Mac' }));
    data(await saveSettings(t.db, { shopName: 'Newer Mac' }));
    expect((await upload(file)).status).toBe(200);
    const now = JSON.parse(JSON.stringify(await t.all('events')));
    expect(now.slice(0, -1)).toEqual(file.records.events);
    expect(now.at(-1)).toMatchObject({
      action: 'backup.restored',
      _id: file.records.events.at(-1)._id + 1,
    });
  });
  it('is filled in for a file from before it', async () => {
    await fill();
    const file = older(await download());
    await empty();
    const { status, body } = await upload(file);
    expect([status, body.data?.totals]).toEqual([200, file.totals]);
    const found = await actions();
    expect(found.slice(-2)).toEqual(['history.began', 'backup.restored']);
    expect(found.filter((a) => a === 'print.logged')).toHaveLength(2);
    expect(found.filter((a) => a === 'settings.changed')).toHaveLength(0);
  });
  it('is checked like everything else', async () => {
    await fill();
    const file = await download();
    await empty();
    file.records.events[0].name = 'Something else';
    expect((await upload(file)).status).toBe(400);
    delete file.records.events;
    expect((await upload(file)).status).toBe(400);
  });
  it('alone does not make a shop count as filled', async () => {
    data(await saveSettings(t.db, { shopName: 'Only a name' }));
    const { backup } = (await t.send('GET', '/settings')).body.data;
    expect(backup.empty).toBe(true);
    expect(await isEmpty(t.raw)).toBe(true);
  });
});

describe('expenses in a backup (009 FR-013)', () => {
  it('come back, and a file from before them restores without', async () => {
    await fill();
    const file = await download();
    for (const [sent, expenses] of [
      [file, 1],
      [older(file, ['expenses']), 0],
      [older(file), 0],
    ]) {
      await empty();
      const { status, body } = await upload(sent);
      expect([status, body.data?.totals]).toEqual([200, file.totals]);
      expect(await t.all('expenses')).toHaveLength(expenses);
    }
  });
  it('are checked like everything else, and make a shop count as filled', async () => {
    await fill();
    const file = await download();
    await empty();
    file.records.expenses[0].amount += 1;
    expect((await upload(file)).status).toBe(400);
    delete file.records.expenses;
    expect((await upload(file)).status).toBe(400);
    const spent = { spentOn: TODAY, kind: 'tools', amount: 1, note: null };
    data(await addExpense(t.db, spent, TODAY));
    expect(await isEmpty(t.raw)).toBe(false);
  });
});
