import assert from 'node:assert/strict';
import { openDatabase } from '../db.js';
import { addSpool } from '../services/spools.js';
import { recordUse } from '../services/supplies.js';
import { expect } from './expect.js';
import {
  addSupply,
  data,
  getSpool,
  getSupply,
  listSpools,
  logPrint,
  sampleOrder,
  sampleSpool,
  sampleSupply,
  temporaryDb,
  TEST_URI,
} from './support.js';

const t = temporaryDb();
const save = (key, content, input = sampleSpool) =>
  t.db.write({ key, content }, (records) => addSpool(records, input));
const count = async () => (await listSpools(t.db, { archived: false })).length;

it('keeps nothing when a save fails halfway (FR-010)', async () => {
  await assert.rejects(
    t.db.write({ key: 'a', content: '' }, async (records) => {
      data(await addSpool(records, sampleSpool));
      throw new Error('broken');
    })
  );
  expect([await count(), await t.all('stock_movements')]).toEqual([0, []]);
  expect(data(await save('a', '')).id).toBe(1); // the number and the key are free again
});

it('keeps nothing when a save is refused after it changed something', async () => {
  const refused = await t.db.write({ key: 'a', content: '' }, async (r) => {
    data(await addSpool(r, sampleSpool));
    return { ok: false, error: 'not_allowed', message: 'no' };
  });
  expect(refused.ok).toBe(false);
  expect([await count(), await t.all('requests')]).toEqual([0, []]);
});

it('saves the same key once and gives the first answer again (FR-011)', async () => {
  const first = await save('a', 'x');
  expect(await save('a', 'x')).toEqual(first);
  expect(await save('a', 'other')).toMatchObject({ error: 'not_allowed' });
  expect(await count()).toBe(1);
  data(await save('b', 'x'));
  expect(await count()).toBe(2);
});

it('lets a refused form be corrected and sent with the same key', async () => {
  const wrong = await save('a', 'x', { ...sampleSpool, price: -1 });
  expect(wrong).toMatchObject({ error: 'invalid' });
  expect((await save('a', 'y')).ok).toBe(true);
});

it('counts every save made at once, also from two running versions (FR-012)', async () => {
  const other = openDatabase(TEST_URI, { name: t.name });
  try {
    const id = data(await addSupply(t.db, sampleSupply)).id; // 64 left
    const use = (db, key) =>
      db.write({ key, content: '' }, (records) =>
        recordUse(records, id, { amount: 1_000, reason: 'x' })
      );
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => use(i % 2 ? other : t.db, `u${i}`))
    );
    // Only 6 times 10 fit in 64.
    expect(results.filter((r) => r.ok).length).toBe(6);
    expect((await getSupply(t.db, id)).amountLeft).toBe(400);
  } finally {
    await other.close();
  }
});

it('saves the same form once when it is sent twice at the same moment', async () => {
  const results = await Promise.all([save('a', 'x'), save('a', 'x')]);
  expect(results[0]).toEqual(results[1]);
  expect(await count()).toBe(1);
});

it('both count when two prints use the same spool at once (FR-012)', async () => {
  const s = await sampleOrder(t.db); // 500 g
  const print = {
    ...s.stopped,
    filaments: [{ spoolId: s.spool, grams: 30_000 }],
  };
  const results = await Promise.all(
    ['p', 'q'].map((requestKey) =>
      logPrint(t.db, { ...print, requestKey }, '2026-12-27')
    )
  );
  expect(results.map((r) => r.error ?? 'saved').sort()).toEqual([
    'count_too_low',
    'saved',
  ]);
  expect((await getSpool(t.db, s.spool)).gramsLeft).toBe(20_000);
});

it('reads the whole history of a busy spool', async () => {
  const id = data(await save('a', '')).id;
  await t.raw.collection('stock_movements').insertMany(
    Array.from({ length: 2_500 }, (_, i) => ({
      _id: i + 2,
      spoolId: id,
      kind: 'correction',
      change: i % 2 ? 1 : -1,
      reason: 'x',
      printId: null,
      createdAt: new Date(),
    }))
  );
  const spool = await getSpool(t.db, id);
  expect([spool.history.length, spool.gramsLeft]).toEqual([2_501, 18_000]);
});

it('stops waiting after the time limit and stays usable', async () => {
  const quick = openDatabase(TEST_URI, { name: t.name, timeLimit: 300 });
  try {
    const started = Date.now();
    await assert.rejects(
      quick.read(() => new Promise((resolve) => setTimeout(resolve, 900)))
    );
    assert.ok(Date.now() - started < 800);
    expect(
      await quick.read((records) => records.get('settings', 9))
    ).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 700));
  } finally {
    await quick.close();
  }
});

it('stores the picked spool color and refuses a wrong hex', async () => {
  const key = 'color-hex';
  const saved = await t.db.write({ key, content: '' }, (r) =>
    addSpool(r, { ...sampleSpool, colorHex: '#22C55E' })
  );
  expect(data(saved).id).toBeGreaterThanOrEqual(1);
  const [spool] = await t.all('spools');
  expect(spool.colorHex).toBe('#22C55E');
  const wrong = await t.db.write({ key: 'color-hex-2', content: '' }, (r) =>
    addSpool(r, { ...sampleSpool, colorHex: 'green' })
  );
  expect(wrong).toMatchObject({ error: 'invalid' });
  expect(
    (await t.all('spools')).filter((record) => record.colorHex).length
  ).toBe(1);
});

it('can be prepared again and by two versions at once', async () => {
  const name = `${t.name}_new`;
  let raw;
  const both = [0, 1].map(() => openDatabase(TEST_URI, { name }));
  try {
    await Promise.all(both.map((db) => db.connect()));
    raw = await both[0].raw();
    expect((await raw.collection('settings').find().toArray()).length).toBe(1);
  } finally {
    await raw.dropDatabase();
    await Promise.all(both.map((db) => db.close()));
  }
});
