import assert from 'node:assert/strict';
import { expect } from '../expect.js';
import {
  addSpool,
  archiveSpool,
  archiveSupply,
  buySupply,
  cancelPrint,
  correctSpool,
  data,
  editSpool,
  getOrder,
  getPrint,
  getSpool,
  getSupply,
  listPrints,
  logPrint,
  sampleOrder,
  sampleSpool,
  saveSettings,
  temporaryDb,
} from '../support.js';

const t = temporaryDb();
const TODAY = '2026-12-27';
const log = async (input) => data(await logPrint(t.db, input, TODAY)).id;
const read = async (id) => {
  const p = await getPrint(t.db, id);
  if (!p) throw new Error('no print');
  return p;
};
const left = async (s) => [
  (await getSpool(t.db, s.spool))?.gramsLeft,
  (await getSupply(t.db, s.ring))?.amountLeft,
  (await getSupply(t.db, s.keySwitch))?.amountLeft,
];
const counts = () =>
  Promise.all(
    ['prints', 'stock_movements', 'supply_movements'].map(
      async (name) => (await t.all(name)).length
    )
  );
const good = async (id) => (await getOrder(t.db, id))?.good;

describe('the worked example (SC-001)', () => {
  it('deducts and costs both prints', async () => {
    const s = await sampleOrder(t.db);
    const first = await log(s.stopped);
    expect(await read(first)).toMatchObject({
      title: 'Clicker keychain',
      filamentCost: 4_000,
      electricityCost: 663,
      wearCost: 1_800,
      suppliesCost: 0,
      totalCost: 6_463,
      wentWrong: 'Came off the plate',
    });
    expect([await left(s), await good(s.order)]).toEqual([
      [45_000, 25_000, 2_000],
      0,
    ]);
    const second = await log(s.finished);
    expect(await read(second)).toMatchObject({
      totalCost: 29_258,
      filaments: [{ grams: 12_000, cost: 9_600 }],
      supplies: [{ cost: 1_500 }, { cost: 12_000 }],
    });
    expect([await left(s), await good(s.order)]).toEqual([
      [33_000, 24_000, 1_000],
      10,
    ]);
    expect((await getSpool(t.db, s.spool))?.history[0]).toMatchObject({
      kind: 'print',
      change: -12_000,
      reason: 'O-0001, Clicker keychain',
      printId: second,
    });
    expect((await getSupply(t.db, s.ring))?.history[0]).toMatchObject({
      kind: 'used',
      change: -1_000,
      reason: 'O-0001, Clicker keychain',
      printId: second,
    });
  });
  it('keeps its cost after every price changes (US2 AC9)', async () => {
    const s = await sampleOrder(t.db);
    const id = await log(s.finished),
      before = await read(id);
    data(
      await saveSettings(t.db, { electricityPerKwh: 9_900, wearPerHour: 9_900 })
    );
    data(
      await editSpool(t.db, s.spool, {
        material: 'PETG',
        color: 'Red',
        brand: null,
        price: 1,
        netWeight: 100_000,
      })
    );
    data(
      await buySupply(t.db, s.ring, {
        packs: 1,
        packSize: 100,
        packPrice: 99_900,
      })
    );
    expect(await read(id)).toEqual(before);
    expect(
      (await read(await log({ ...s.stopped, printMinutes: 60 })))
        .electricityCost
    ).toBe(1_287); // new prints use the new price
  });
});

describe('what is recorded', () => {
  it('deducts each spool by its own amount (US2 AC6), and one picked twice only once', async () => {
    const s = await sampleOrder(t.db);
    const other = data(
      await addSpool(t.db, { ...sampleSpool, color: 'Orange' })
    ).id;
    await log({
      ...s.finished,
      filaments: [
        { spoolId: s.spool, grams: 7_000 },
        { spoolId: other, grams: 3_000 },
        { spoolId: s.spool, grams: 2_000 },
      ],
    });
    expect([
      (await getSpool(t.db, s.spool))?.gramsLeft,
      (await getSpool(t.db, other))?.gramsLeft,
    ]).toEqual([41_000, 15_000]);
    expect((await getSpool(t.db, s.spool))?.history).toHaveLength(2);
  });
  it('logs a print without an order (US4 AC1)', async () => {
    const s = await sampleOrder(t.db);
    const id = await log({ ...s.stopped, orderId: null, title: 'Test cube' });
    expect(await read(id)).toMatchObject({
      orderId: null,
      title: 'Test cube',
      totalCost: 6_463,
    });
    expect((await getSpool(t.db, s.spool))?.history[0]?.reason).toBe(
      'Test cube'
    );
    expect(
      await logPrint(
        t.db,
        { ...s.stopped, requestKey: 'x', orderId: null, title: ' ' },
        TODAY
      )
    ).toMatchObject({ fields: { title: expect.any(String) } });
  });
  it('still takes a supply that was archived, but not an archived spool', async () => {
    const s = await sampleOrder(t.db);
    data(await archiveSupply(t.db, s.ring));
    await log(s.finished);
    data(await archiveSpool(t.db, s.spool));
    expect(await logPrint(t.db, s.stopped, TODAY)).toMatchObject({
      fields: { 'filaments.0.spoolId': expect.any(String) },
    });
  });
  it('saves the same form once', async () => {
    const s = await sampleOrder(t.db);
    expect(await log(s.finished)).toBe(await log(s.finished));
    expect(await left(s)).toEqual([38_000, 24_000, 1_000]);
  });
  it('refuses wrong entries and records nothing', async () => {
    const s = await sampleOrder(t.db),
      before = await counts();
    const wrong = [
      [{ good: 0, failed: 0 }, 'good'],
      [{ good: -1 }, 'good'],
      [{ printMinutes: 0 }, 'printMinutes'],
      [{ printedOn: '2026-12-28' }, 'printedOn'],
      [{ printedOn: '2026-02-30' }, 'printedOn'],
      [{ filaments: [] }, 'filaments'],
      [{ filaments: [{ spoolId: s.spool, grams: 0 }] }, 'filaments.0.grams'],
      [{ filaments: [{ spoolId: 99, grams: 1 }] }, 'filaments.0.spoolId'],
      [
        {
          filaments: [
            { spoolId: s.spool, grams: 60_000 },
            { spoolId: s.spool, grams: 60_000 },
          ],
        },
        'filaments.1.grams',
      ],
      [{ supplies: [{ supplyId: s.ring, amount: 150 }] }, 'supplies.0.amount'],
    ];
    for (const [changes, field] of wrong)
      expect(
        await logPrint(
          t.db,
          { ...s.finished, ...changes, countIsWrong: true },
          TODAY
        )
      ).toMatchObject({
        error: 'invalid',
        fields: { [field]: expect.any(String) },
      });
    expect(
      await logPrint(t.db, { ...s.finished, orderId: 99 }, TODAY)
    ).toMatchObject({ error: 'not_found' });
    expect(await counts()).toEqual(before);
  });
  it('records all of it or none of it (FR-008)', async () => {
    const s = await sampleOrder(t.db),
      before = await counts();
    // Refuses the very last record of the print.
    await t.raw.command({
      collMod: 'supply_movements',
      validator: { supplyId: { $ne: s.keySwitch } },
    });
    await assert.rejects(logPrint(t.db, s.finished, TODAY));
    expect([await counts(), await left(s)]).toEqual([
      before,
      [50_000, 25_000, 2_000],
    ]);
  });
});

describe('a count that was too low (US2 AC7, AC10)', () => {
  it('asks first, then corrects it and ends at zero; cancelling restores the earlier amount', async () => {
    const s = await sampleOrder(t.db);
    data(
      await correctSpool(t.db, s.spool, { gramsLeft: 4_000, reason: 'weighed' })
    );
    const before = await counts();
    expect(await logPrint(t.db, s.stopped, TODAY)).toMatchObject({
      error: 'count_too_low',
      message: expect.stringContaining('PLA Basic, Green: 10 g too low'),
    });
    expect(await counts()).toEqual(before);
    const id = await log({ ...s.stopped, countIsWrong: true });
    expect(await getSpool(t.db, s.spool)).toMatchObject({
      gramsLeft: 0,
      history: [
        { kind: 'print', change: -5_000 },
        { kind: 'correction', change: 1_000, printId: id },
        {},
        {},
      ],
    });
    data(await cancelPrint(t.db, id, { reason: 'wrong spool' }));
    expect((await getSpool(t.db, s.spool))?.gramsLeft).toBe(4_000);
  });
  it('covers supplies too', async () => {
    const s = await sampleOrder(t.db);
    expect(
      await logPrint(
        t.db,
        { ...s.finished, supplies: [{ supplyId: s.keySwitch, amount: 2_500 }] },
        TODAY
      )
    ).toMatchObject({
      message: expect.stringContaining('Switch: 5 pcs too low'),
    });
    await log({
      ...s.finished,
      supplies: [{ supplyId: s.keySwitch, amount: 2_500 }],
      countIsWrong: true,
    });
    expect((await getSupply(t.db, s.keySwitch))?.amountLeft).toBe(0);
  });
});

describe('cancelling a print (US2 AC8)', () => {
  it('puts everything back once and no longer counts its pieces', async () => {
    const s = await sampleOrder(t.db);
    const id = await log(s.finished);
    expect(await cancelPrint(t.db, id, { reason: ' ' })).toMatchObject({
      fields: { reason: expect.any(String) },
    });
    expect(
      data(await cancelPrint(t.db, id, { reason: 'typed twice' }))
    ).toEqual({ spoolsAlreadyFull: [] });
    expect([await left(s), await good(s.order)]).toEqual([
      [50_000, 25_000, 2_000],
      0,
    ]);
    expect((await getSpool(t.db, s.spool))?.history[0]).toMatchObject({
      kind: 'correction',
      change: 12_000,
      reason: 'Print cancelled: typed twice',
      printId: id,
    });
    expect(await read(id)).toMatchObject({
      cancelReason: 'typed twice',
      totalCost: 29_258,
    });
    expect(await cancelPrint(t.db, id, { reason: 'again' })).toMatchObject({
      error: 'not_allowed',
    });
    expect(await left(s)).toEqual([50_000, 25_000, 2_000]);
    expect(await cancelPrint(t.db, 99, { reason: 'x' })).toMatchObject({
      error: 'not_found',
    });
  });
  it('never fills a spool above its full weight', async () => {
    const s = await sampleOrder(t.db);
    const id = await log(s.finished);
    data(
      await correctSpool(t.db, s.spool, {
        gramsLeft: 95_000,
        reason: 'weighed',
      })
    );
    expect(data(await cancelPrint(t.db, id, { reason: 'x' }))).toEqual({
      spoolsAlreadyFull: ['PLA Basic, Green'],
    });
    expect((await getSpool(t.db, s.spool))?.gramsLeft).toBe(100_000);
  });
});

it('lists all prints newest first, or only those with failed pieces (US4 AC2, AC3)', async () => {
  const s = await sampleOrder(t.db);
  await log(s.stopped);
  await log(s.finished);
  await log({
    ...s.stopped,
    requestKey: 'early',
    orderId: null,
    title: 'Test cube',
    printedOn: '2026-12-01',
    good: 1,
    failed: 0,
  });
  expect(
    (await listPrints(t.db, { failedOnly: false })).map((p) => [
      p.title,
      p.printedOn,
      p.good,
      p.failed,
      p.grams,
      p.totalCost,
    ])
  ).toEqual([
    ['Clicker keychain', TODAY, 10, 0, 12_000, 29_258],
    ['Clicker keychain', TODAY, 0, 10, 5_000, 6_463],
    ['Test cube', '2026-12-01', 1, 0, 5_000, 6_463],
  ]);
  expect(
    (await listPrints(t.db, { failedOnly: true })).map((p) => p.wentWrong)
  ).toEqual(['Came off the plate']);
});
