import { expect, each } from '../expect.js';
import {
  addExpense,
  addSpool,
  addSupply,
  buySupply,
  cancelExpense,
  data,
  recordUse,
  sampleSpool,
  sampleSupply,
  saveSettings,
  temporaryDb,
} from '../support.js';

const t = temporaryDb();
const TODAY = '2026-12-27';
const tool = {
  spentOn: '2026-12-20',
  kind: 'tools',
  amount: 30_000,
  note: ' Scraper ',
};

describe('expenses (009 FR-005, FR-006, FR-008)', () => {
  it('keeps what was entered, with the currency of that moment', async () => {
    const { id } = data(await addExpense(t.db, tool, TODAY));
    data(await saveSettings(t.db, { currencySymbol: '$' }));
    expect(await t.all('expenses')).toMatchObject([
      {
        _id: id,
        ...tool,
        note: 'Scraper',
        currencySymbol: '₱',
        cancelledAt: null,
        cancelReason: null,
      },
    ]);
  });
  each([
    ['spentOn', '2026-12-28'],
    ['spentOn', '2026-02-30'],
    ['spentOn', null],
    ['kind', 'rent'],
    ['kind', 'constructor'],
    ['amount', 0],
    ['amount', 0.5],
    ['amount', -5],
    ['amount', '5'],
    ['note', 'x'.repeat(201)],
  ])('refuses a wrong', async (field, value) => {
    const answer = await addExpense(t.db, { ...tool, [field]: value }, TODAY);
    expect([answer.error, Object.keys(answer.fields)]).toEqual([
      'invalid',
      [field],
    ]);
    expect(await t.all('expenses')).toEqual([]);
  });
  it('can be cancelled once, with a reason', async () => {
    const { id } = data(await addExpense(t.db, tool, TODAY));
    expect((await cancelExpense(t.db, id, { reason: ' ' })).error).toBe(
      'invalid'
    );
    data(await cancelExpense(t.db, id, { reason: 'Typed it twice' }));
    const again = await cancelExpense(t.db, id, { reason: 'x' });
    expect(again.error).toBe('not_allowed');
    expect((await cancelExpense(t.db, 99, { reason: 'x' })).error).toBe(
      'not_found'
    );
    expect(await t.all('expenses')).toMatchObject([
      { cancelReason: 'Typed it twice' },
    ]);
  });
  it('is in the history under its kind, without its note', async () => {
    const { id } = data(await addExpense(t.db, tool, TODAY));
    data(await cancelExpense(t.db, id, { reason: 'Typed it twice' }));
    const [, added, cancelled] = await t.all('events');
    expect(added).toMatchObject({
      action: 'expense.added',
      areas: ['expenses'],
      name: 'Tools',
      amount: '₱300.00',
      day: '2026-12-20',
      reason: null,
    });
    expect(cancelled).toMatchObject({
      action: 'expense.cancelled',
      reason: 'Typed it twice',
    });
    expect(JSON.stringify([added, cancelled])).not.toContain('Scraper');
  });
});

describe('"I just bought this" (009 FR-007)', () => {
  each([
    [addSpool, sampleSpool, 'spools', 'filament', 'PLA Basic, Green'],
    [addSupply, sampleSupply, 'supplies', 'supplies', 'Key ring, 25 mm'],
  ])('adds both or neither', async (add, sample, records, kind, note) => {
    const before = (await t.all('events')).length;
    const refused = await add(t.db, { ...sample, expense: { amount: 0 } });
    expect(Object.keys(refused.fields)).toEqual(['expense.amount']);
    expect([await t.all(records), await t.all('expenses')]).toEqual([[], []]);
    expect(await t.all('events')).toHaveLength(before);

    data(await add(t.db, sample));
    data(await add(t.db, { ...sample, expense: null }));
    expect(await t.all('expenses')).toEqual([]);

    data(await add(t.db, { ...sample, expense: { amount: 79_900 } }, TODAY));
    expect(await t.all(records)).toHaveLength(3);
    expect(await t.all('expenses')).toMatchObject([
      { kind, note, amount: 79_900, spentOn: TODAY },
    ]);
  });
});

describe('what supplies cost, for the reports', () => {
  it('keeps the currency when bought, and the pack price when used', async () => {
    const { id } = data(await addSupply(t.db, sampleSupply));
    const pack = { packs: 2, packSize: 10_000, packPrice: 16_000 };
    data(await buySupply(t.db, id, pack));
    data(await recordUse(t.db, id, { amount: 300, reason: 'gift' }));
    const [, bought, used] = await t.all('supply_movements');
    expect(bought).toMatchObject({ ...pack, currencySymbol: '₱' });
    expect(used).toMatchObject({
      packs: null,
      packSize: 10_000,
      packPrice: 16_000,
      currencySymbol: '₱',
    });
  });
});
