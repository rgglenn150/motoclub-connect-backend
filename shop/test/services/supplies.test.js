import { expect } from '../expect.js';
import {
  addSupply,
  archiveSupply,
  buySupply,
  correctSupply,
  data,
  editSupply,
  getSupply,
  listSupplies,
  recordUse,
  restoreSupply,
  sampleSupply,
  temporaryDb,
} from '../support.js';

const t = temporaryDb();
const add = async (changes = {}) =>
  data(await addSupply(t.db, { ...sampleSupply, ...changes })).id;
const read = async (id) => {
  const s = await getSupply(t.db, id);
  if (!s) throw new Error('no supply');
  return s;
};
const names = async (filter = {}) =>
  (await listSupplies(t.db, { archived: false, ...filter })).map((s) => s.name);

describe('adding', () => {
  it('records the first count (US1 AC2, AC3)', async () => {
    expect(await read(await add())).toMatchObject({
      amountLeft: 6_400,
      history: [{ kind: 'opening', change: 6_400 }],
    });
    expect((await read(await add({ amountLeft: null }))).amountLeft).toBe(
      10_000
    );
    expect((await read(await add({ amountLeft: 50_000 }))).amountLeft).toBe(
      50_000
    );
  });
  it('takes any name and group (FR-017)', async () => {
    const tape = await read(
      await add({
        name: 'Double-sided tape',
        group: 'Adhesives',
        unit: 'meter',
        packSize: 1_050,
        amountLeft: 1_005,
        lowLevel: null,
      })
    );
    expect(tape).toMatchObject({
      group: 'Adhesives',
      unit: 'meter',
      amountLeft: 1_005,
    });
    expect(
      (await read(await add({ name: 'Beads', group: ' ' }))).group
    ).toBeNull();
  });
  it('says what is wrong and saves nothing', async () => {
    const bad = await addSupply(t.db, {
      ...sampleSupply,
      name: ' ',
      packPrice: -1,
      packSize: 0,
      buyingLink: 'javascript:alert(1)',
    });
    expect(bad).toMatchObject({
      error: 'invalid',
      fields: {
        name: expect.any(String),
        packPrice: expect.any(String),
        packSize: expect.any(String),
        buyingLink: expect.any(String),
      },
    });
    expect(
      await addSupply(t.db, {
        ...sampleSupply,
        packSize: 150,
        amountLeft: 150,
        lowLevel: 150,
      })
    ).toMatchObject({
      fields: {
        packSize: 'Use a whole number',
        amountLeft: 'Use a whole number',
        lowLevel: 'Use a whole number',
      },
    });
    expect(
      await addSupply(t.db, { ...sampleSupply, amountLeft: 0 })
    ).toMatchObject({ fields: { amountLeft: expect.any(String) } });
    expect([await names(), await t.all('supply_movements')]).toEqual([[], []]);
  });
});

describe('buying, using, correcting', () => {
  it('follows US1 AC4 to AC6, and the amount always equals the history (SC-004)', async () => {
    const id = await add();
    data(
      await buySupply(t.db, id, {
        packs: 2,
        packSize: 10_000,
        packPrice: 16_000,
      })
    );
    expect(await read(id)).toMatchObject({
      amountLeft: 26_400,
      packPrice: 16_000,
      packSize: 10_000,
    });
    data(await recordUse(t.db, id, { amount: 1_000, reason: 'test prints' }));
    data(
      await correctSupply(t.db, id, { amountLeft: 25_000, reason: 'counted' })
    );
    const s = await read(id);
    expect(s.amountLeft).toBe(25_000);
    expect(
      s.history.map((h) => [h.kind, h.change, h.reason, h.packPrice])
    ).toEqual([
      ['correction', -400, 'counted', null],
      ['used', -1_000, 'test prints', 16_000],
      ['purchase', 20_000, null, 16_000],
      ['opening', 6_400, null, null],
    ]);
    expect(s.history.reduce((sum, h) => sum + h.change, 0)).toBe(25_000);
    expect((await listSupplies(t.db, { archived: false }))[0]?.amountLeft).toBe(
      25_000
    );
  });
  it('refuses impossible changes and records nothing', async () => {
    const id = await add();
    const results = [
      await recordUse(t.db, id, { amount: 6_500, reason: 'x' }),
      await recordUse(t.db, id, { amount: 0, reason: 'x' }),
      await recordUse(t.db, id, { amount: 150, reason: 'x' }),
      await recordUse(t.db, id, { amount: 100, reason: '' }),
      await correctSupply(t.db, id, { amountLeft: -1, reason: 'x' }),
      await correctSupply(t.db, id, { amountLeft: 6_400, reason: 'x' }),
      await correctSupply(t.db, id, { amountLeft: 50, reason: 'x' }),
      await buySupply(t.db, id, { packs: 0, packSize: 100, packPrice: 1 }),
      await buySupply(t.db, id, { packs: 1, packSize: 150, packPrice: 1 }),
      await buySupply(t.db, id, { packs: 1, packSize: 100, packPrice: -1 }),
    ];
    for (const result of results)
      expect(result).toMatchObject({ ok: false, error: 'invalid' });
    expect(await read(id)).toMatchObject({
      amountLeft: 6_400,
      packPrice: 15_000,
      history: { length: 1 },
    });
    expect(
      await recordUse(t.db, 99, { amount: 100, reason: 'x' })
    ).toMatchObject({ error: 'not_found' });
  });
});

describe('listing', () => {
  it('searches names and groups and lists the low ones (US1 AC7, US3 AC4)', async () => {
    await add();
    await add({ name: 'Magnet 6x2', group: 'Magnets', amountLeft: 2_900 });
    await add({ name: 'Bead', group: null, lowLevel: null, amountLeft: 100 });
    expect(await names()).toEqual(['Bead', 'Key ring, 25 mm', 'Magnet 6x2']);
    expect(await names({ search: 'KEYCH' })).toEqual(['Key ring, 25 mm']);
    expect(await names({ search: '6x2' })).toEqual(['Magnet 6x2']);
    expect(await names({ search: '%' })).toEqual([]);
    expect(await names({ low: true })).toEqual(['Magnet 6x2']);
  });
});

describe('tidying (US3)', () => {
  const details = {
    name: sampleSupply.name,
    group: sampleSupply.group,
    packPrice: sampleSupply.packPrice,
    packSize: sampleSupply.packSize,
    lowLevel: sampleSupply.lowLevel,
    buyingLink: null,
  };
  it('edits details and price without touching the history', async () => {
    const id = await add();
    const { history } = await read(id);
    data(
      await editSupply(t.db, id, {
        ...details,
        name: 'Split ring',
        group: 'Rings',
        packPrice: 12_000,
        lowLevel: null,
        buyingLink: 'https://example.com/ring',
      })
    );
    expect(await read(id)).toMatchObject({
      name: 'Split ring',
      group: 'Rings',
      packPrice: 12_000,
      lowLevel: null,
      buyingLink: 'https://example.com/ring',
      history,
    });
  });
  it('cannot change pieces to meters', async () => {
    const id = await add();
    expect((await editSupply(t.db, id, { ...details, unit: 'meter' })).ok).toBe(
      false
    );
    expect(
      await editSupply(t.db, id, { ...details, packSize: 150 })
    ).toMatchObject({ fields: { packSize: 'Use a whole number' } });
    expect((await read(id)).unit).toBe('piece');
  });
  it('archives and restores', async () => {
    const id = await add();
    data(await archiveSupply(t.db, id));
    expect([await names(), await names({ archived: true })]).toEqual([
      [],
      ['Key ring, 25 mm'],
    ]);
    data(await restoreSupply(t.db, id));
    expect(await names()).toEqual(['Key ring, 25 mm']);
    expect(await archiveSupply(t.db, 99)).toMatchObject({ error: 'not_found' });
  });
});
