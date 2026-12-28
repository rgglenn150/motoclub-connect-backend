import { expect } from '../expect.js';
import {
  addSpool,
  archiveSpool,
  correctSpool,
  data,
  editSpool,
  getSpool,
  listSpools,
  restoreSpool,
  sampleSpool,
  temporaryDb,
} from '../support.js';

const t = temporaryDb();
const add = async (changes = {}) =>
  data(await addSpool(t.db, { ...sampleSpool, ...changes })).id;

describe('adding', () => {
  it('records the opening weight as the first entry (US3 AC6)', async () => {
    const spool = await getSpool(t.db, await add({ gramsLeft: 64_000 }));
    expect(spool).toMatchObject({ gramsLeft: 64_000, netWeight: 100_000 });
    expect(spool?.history.map((h) => [h.kind, h.change])).toEqual([
      ['opening', 64_000],
    ]);
  });
  it('is full when grams left is not given', async () =>
    expect(
      (await getSpool(t.db, await add({ gramsLeft: null })))?.gramsLeft
    ).toBe(100_000));
  it('saves nothing when the opening weight is wrong', async () => {
    for (const gramsLeft of [0, 100_001])
      expect(await addSpool(t.db, { ...sampleSpool, gramsLeft })).toMatchObject(
        { ok: false, fields: { gramsLeft: expect.any(String) } }
      );
    expect(
      await addSpool(t.db, {
        ...sampleSpool,
        material: ' ',
        price: -1,
        netWeight: 0,
      })
    ).toMatchObject({
      fields: {
        material: expect.any(String),
        price: expect.any(String),
        netWeight: expect.any(String),
      },
    });
    expect(await listSpools(t.db, { archived: false })).toEqual([]);
    expect(await t.all('stock_movements')).toEqual([]);
  });
});

describe('correcting', () => {
  it('records the difference with its reason (US3 AC3)', async () => {
    const id = await add({ gramsLeft: 50_000 });
    data(
      await correctSpool(t.db, id, { gramsLeft: 43_000, reason: 'weighed' })
    );
    const spool = await getSpool(t.db, id);
    expect(spool?.gramsLeft).toBe(43_000);
    expect(spool?.history[0]).toMatchObject({
      kind: 'correction',
      change: -7_000,
      reason: 'weighed',
      createdAt: expect.any(Date),
    });
  });
  it('refuses impossible weights and a missing reason', async () => {
    const id = await add();
    for (const bad of [
      { gramsLeft: -1, reason: 'x' },
      { gramsLeft: 100_001, reason: 'x' },
      { gramsLeft: 18_000, reason: 'x' },
      { gramsLeft: 10, reason: ' ' },
    ])
      expect(await correctSpool(t.db, id, bad)).toMatchObject({
        ok: false,
        error: 'invalid',
      });
    expect((await getSpool(t.db, id))?.history).toHaveLength(1);
  });
  it('says when the spool is gone', async () =>
    expect(
      await correctSpool(t.db, 99, { gramsLeft: 1, reason: 'x' })
    ).toMatchObject({ error: 'not_found' }));
});

describe('editing', () => {
  it('changes details but not the history (FR-010)', async () => {
    const id = await add();
    data(
      await editSpool(t.db, id, {
        ...sampleSpool,
        price: 90_000,
        brand: 'Sample Brand',
      })
    );
    expect(await getSpool(t.db, id)).toMatchObject({
      price: 90_000,
      brand: 'Sample Brand',
      gramsLeft: 18_000,
      history: { length: 1 },
    });
  });
  it('keeps the net weight at or above grams left', async () => {
    const id = await add();
    expect(
      await editSpool(t.db, id, { ...sampleSpool, netWeight: 17_999 })
    ).toMatchObject({ fields: { netWeight: expect.any(String) } });
    expect(
      (await editSpool(t.db, id, { ...sampleSpool, netWeight: 18_000 })).ok
    ).toBe(true);
  });
});

it('archives and restores (US3 AC5)', async () => {
  const id = await add();
  data(await archiveSpool(t.db, id));
  expect(await listSpools(t.db, { archived: false })).toEqual([]);
  expect((await listSpools(t.db, { archived: true })).map((s) => s.id)).toEqual(
    [id]
  );
  data(await restoreSpool(t.db, id));
  expect(
    (await listSpools(t.db, { archived: false })).map((s) => s.gramsLeft)
  ).toEqual([18_000]);
  expect(await archiveSpool(t.db, 99)).toMatchObject({ error: 'not_found' });
});
