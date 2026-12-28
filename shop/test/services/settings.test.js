import { expect, each } from '../expect.js';
import { data, getSettings, saveSettings, temporaryDb } from '../support.js';

const t = temporaryDb();

it('saves rates and clears their "check this" marks (US2 AC2, AC4)', async () => {
  data(
    await saveSettings(t.db, { electricityPerKwh: 2_000, printerWatts: 150 })
  );
  const s = await getSettings(t.db);
  expect(s).toMatchObject({
    electricityPerKwh: 2_000,
    printerWatts: 150,
    wearPerHour: 600,
  });
  expect(s.ratesToCheck).toEqual([
    'wearPerHour',
    'failureBp',
    'timePerHour',
    'minimumPrice',
  ]);
});
it('clears a mark even when the guess was right', async () => {
  data(
    await saveSettings(t.db, {
      wearPerHour: 600,
      failureBp: 1_000,
      timePerHour: 15_000,
      minimumPrice: 10_000,
      printerWatts: 130,
    })
  );
  expect((await getSettings(t.db)).ratesToCheck).toEqual([]);
});
it("saving the shop's name leaves the marks alone", async () => {
  data(await saveSettings(t.db, { shopName: '  Test Shop ' }));
  expect(await getSettings(t.db)).toMatchObject({
    shopName: 'Test Shop',
    ratesToCheck: { length: 5 },
  });
});
each([
  [{ electricityPerKwh: -1 }, 'electricityPerKwh'],
  [{ wearPerHour: 'abc' }, 'wearPerHour'],
  [{ failureBp: 10_001 }, 'failureBp'],
  [{ roundingStep: 0 }, 'roundingStep'],
  [{ shopName: ' ' }, 'shopName'],
  [{ timePerHour: 1.5 }, 'timePerHour'],
  [{ minimumPrice: null }, 'minimumPrice'],
])('refuses %j and keeps the old values (US2 AC3)', async (bad, field) => {
  const before = await getSettings(t.db);
  const result = await saveSettings(t.db, { markupBp: 5_000, ...bad });
  expect(result).toMatchObject({
    ok: false,
    error: 'invalid',
    fields: { [field]: expect.any(String) },
  });
  expect(await getSettings(t.db)).toEqual(before);
});
it('refuses fields it does not know', async () =>
  expect((await saveSettings(t.db, { ratesToCheck: [] })).ok).toBe(false));
