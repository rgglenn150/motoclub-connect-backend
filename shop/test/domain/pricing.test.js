import { expect } from '../expect.js';
import { looksUnusual, pricePrint, priceQuote } from '../../domain/pricing.js';

const rates = {
  electricityPerKwh: 1_700,
  printerWatts: 130,
  wearPerHour: 600,
  failureBp: 1_000,
  markupBp: 10_000,
  timePerHour: 15_000,
  minimumPrice: 10_000,
  roundingStep: 1_000,
};
const stamp = {
  quantity: 1,
  printMinutes: 404,
  designMinutes: 0,
  finishingMinutes: 0,
  packagingPerPiece: 0,
};
const green = {
  gramsPerPiece: 23_806,
  spoolPrice: 80_000,
  spoolNetWeight: 100_000,
};

describe('the worked example (SC-001)', () => {
  it('matches every line to the centavo', () => {
    expect(priceQuote(stamp, rates, [green])).toEqual({
      filaments: [19_045],
      filament: 19_045,
      electricity: 1_488,
      wear: 4_040,
      failure: 2_457,
      packaging: 0,
      production: 27_030,
      time: 0,
      total: 27_030,
      beforeRounding: 54_060,
      suggested: 55_000,
      minimumUsed: false,
      supplies: [],
      supply: 0, // added in 002
    });
  });
  it('adds 1 hour of design without markup (US1 AC6)', () => {
    const p = priceQuote({ ...stamp, designMinutes: 60 }, rates, [green]);
    expect([p.total, p.suggested]).toEqual([42_030, 70_000]);
  });
  it('covers 3 pieces but only 1 hour of design (US1 AC3)', () => {
    const p = priceQuote({ ...stamp, designMinutes: 60, quantity: 3 }, rates, [
      green,
    ]);
    expect([p.time, p.total, p.suggested]).toEqual([15_000, 96_090, 178_000]);
  });
});

describe('other rules', () => {
  it('prices each filament from its own spool (US1 AC2)', () => {
    const p = priceQuote(stamp, rates, [
      green,
      { gramsPerPiece: 1_000, spoolPrice: 120_000, spoolNetWeight: 50_000 },
    ]);
    expect(p.filaments).toEqual([19_045, 2_400]);
    expect(p.filament).toBe(21_445);
  });
  it('raises a tiny print to the minimum price and says so (US1 AC4)', () => {
    const p = priceQuote({ ...stamp, printMinutes: 10 }, rates, [
      { ...green, gramsPerPiece: 200 },
    ]);
    expect(p.minimumUsed).toBe(true);
    expect(p.suggested).toBe(10_000);
  });
  it('rounds an uneven minimum up to the step', () => {
    const p = priceQuote(
      { ...stamp, printMinutes: 10 },
      { ...rates, minimumPrice: 10_100 },
      [{ ...green, gramsPerPiece: 200 }]
    );
    expect(p.suggested).toBe(11_000);
  });
  it('leaves a price that is already on the step alone, and moves one centavo over it up', () => {
    const free = {
      ...rates,
      electricityPerKwh: 0,
      wearPerHour: 0,
      failureBp: 0,
      markupBp: 0,
      minimumPrice: 0,
    };
    const spool = { gramsPerPiece: 100, spoolPrice: 100, spoolNetWeight: 100 };
    const one = { ...stamp, packagingPerPiece: 900 };
    expect(priceQuote(one, free, [spool]).suggested).toBe(1_000);
    expect(
      priceQuote({ ...one, packagingPerPiece: 901 }, free, [spool]).suggested
    ).toBe(2_000);
  });
  it('counts packaging per piece, with markup but outside the failure allowance', () => {
    const plain = priceQuote({ ...stamp, quantity: 2 }, rates, [green]);
    const packed = priceQuote(
      { ...stamp, quantity: 2, packagingPerPiece: 1_500 },
      rates,
      [green]
    );
    expect(packed.packaging).toBe(3_000);
    expect(packed.failure).toBe(plain.failure);
    expect(packed.beforeRounding - plain.beforeRounding).toBe(6_000);
  });
  it('refuses results too large to store exactly', () => {
    expect(() =>
      priceQuote({ ...stamp, quantity: 10_000 }, rates, [
        { gramsPerPiece: 1e9, spoolPrice: 1e9, spoolNetWeight: 1 },
      ])
    ).toThrow(RangeError);
  });
});

describe('supplies (002)', () => {
  const keychain = { ...stamp, quantity: 10, printMinutes: 45 };
  const plastic = {
    gramsPerPiece: 1_200,
    spoolPrice: 80_000,
    spoolNetWeight: 100_000,
  };
  const ring = { amountPerPiece: 100, packPrice: 15_000, packSize: 10_000 };
  const keySwitch = { amountPerPiece: 100, packPrice: 60_000, packSize: 5_000 };
  it('matches the clicker keychain to the centavo (SC-001)', () => {
    expect(priceQuote(keychain, rates, [plastic], [ring, keySwitch])).toEqual({
      filaments: [9_600],
      filament: 9_600,
      electricity: 1_658,
      wear: 4_500,
      failure: 1_576,
      supplies: [1_500, 12_000],
      supply: 13_500,
      packaging: 0,
      production: 30_834,
      time: 0,
      total: 30_834,
      beforeRounding: 61_668,
      suggested: 62_000,
      minimumUsed: false,
    });
  });
  it('prices ribbon by the meter (US2 AC3)', () =>
    expect(
      priceQuote(
        { ...stamp, quantity: 3 },
        rates,
        [green],
        [{ amountPerPiece: 30, packPrice: 10_000, packSize: 2_500 }]
      ).supplies
    ).toEqual([360]));
  it('adds markup but no failure allowance', () => {
    const without = priceQuote(keychain, rates, [plastic]);
    const with_ = priceQuote(keychain, rates, [plastic], [ring]);
    expect(with_.failure).toBe(without.failure);
    expect(with_.beforeRounding - without.beforeRounding).toBe(3_000);
  });
});

describe('random quotes against exact fractions', () => {
  // Independent check: exact fractions, rounded only where the spec says, using different arithmetic from the app.
  const round = (n, d) => {
    const q = n / d;
    return (n % d) * 2n >= d ? q + 1n : q;
  };
  it('agrees 5,000 times', () => {
    let seed = 20261227;
    const pick = (max) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed % (max + 1);
    };
    for (let i = 0; i < 5_000; i++) {
      const input = {
        quantity: 1 + pick(40),
        printMinutes: 1 + pick(6_000),
        designMinutes: pick(600),
        finishingMinutes: pick(300),
        packagingPerPiece: pick(9_999),
      };
      const r = {
        electricityPerKwh: pick(3_000),
        printerWatts: pick(1_500),
        wearPerHour: pick(5_000),
        failureBp: pick(10_000),
        markupBp: pick(40_000),
        timePerHour: pick(80_000),
        minimumPrice: pick(60_000),
        roundingStep: 1 + pick(5_000),
      };
      const spools = Array.from({ length: 1 + pick(3) }, () => ({
        gramsPerPiece: 1 + pick(90_000),
        spoolPrice: pick(300_000),
        spoolNetWeight: 1 + pick(300_000),
      }));
      const q = BigInt(input.quantity),
        m = BigInt(input.printMinutes);
      const f = spools.reduce(
        (sum, s) =>
          sum +
          round(
            BigInt(s.gramsPerPiece) * q * BigInt(s.spoolPrice),
            BigInt(s.spoolNetWeight)
          ),
        0n
      );
      const e = round(
        m * q * BigInt(r.printerWatts) * BigInt(r.electricityPerKwh),
        60000n
      );
      const w = round(m * q * BigInt(r.wearPerHour), 60n);
      const parts = Array.from({ length: pick(3) }, () => ({
        amountPerPiece: 1 + pick(5_000),
        packPrice: pick(200_000),
        packSize: 1 + pick(100_000),
      }));
      const p = parts.reduce(
        (sum, s) =>
          sum +
          round(
            BigInt(s.amountPerPiece) * q * BigInt(s.packPrice),
            BigInt(s.packSize)
          ),
        0n
      );
      const production =
        f +
        e +
        w +
        round((f + e + w) * BigInt(r.failureBp), 10000n) +
        p +
        BigInt(input.packagingPerPiece) * q;
      const time = round(
        BigInt(input.designMinutes + input.finishingMinutes) *
          BigInt(r.timePerHour),
        60n
      );
      let price =
        production + round(production * BigInt(r.markupBp), 10000n) + time;
      if (price < BigInt(r.minimumPrice)) price = BigInt(r.minimumPrice);
      while (price % BigInt(r.roundingStep) !== 0n) price += 1n;
      const got = priceQuote(input, r, spools, parts);
      expect([got.production, got.total, got.suggested]).toEqual([
        Number(production),
        Number(production + time),
        Number(price),
      ]);
    }
  });
});

describe('the "is that right?" check (FR-020)', () => {
  it('asks only over 5 kg or 200 hours for one piece', () => {
    expect(looksUnusual(500_000, 12_000)).toEqual({
      weight: false,
      time: false,
    });
    expect(looksUnusual(500_001, 12_001)).toEqual({ weight: true, time: true });
  });
});

describe('the cost of a print (003)', () => {
  const spool = { spoolPrice: 80_000, spoolNetWeight: 100_000 };
  it('matches both prints of the worked example (SC-001)', () => {
    expect(pricePrint(180, rates, [{ grams: 5_000, ...spool }], [])).toEqual({
      filaments: [4_000],
      filament: 4_000,
      electricity: 663,
      wear: 1_800,
      supplies: [],
      supply: 0,
      total: 6_463,
    });
    expect(
      pricePrint(
        450,
        rates,
        [{ grams: 12_000, ...spool }],
        [
          { amount: 1_000, packPrice: 15_000, packSize: 10_000 },
          { amount: 1_000, packPrice: 60_000, packSize: 5_000 },
        ]
      )
    ).toEqual({
      filaments: [9_600],
      filament: 9_600,
      electricity: 1_658,
      wear: 4_500,
      supplies: [1_500, 12_000],
      supply: 13_500,
      total: 29_258,
    });
  });
  it('matches exact fractions for random prints', () => {
    let seed = 7;
    const pick = (max) => (seed = (seed * 48_271) % 2_147_483_647) % max;
    const round = (n, d) => (n * 2n + d) / (d * 2n);
    for (let i = 0; i < 500; i++) {
      const minutes = 1 + pick(6_000),
        r = {
          ...rates,
          electricityPerKwh: pick(5_000),
          printerWatts: pick(1_000),
          wearPerHour: pick(5_000),
        };
      const f = Array.from({ length: 1 + pick(3) }, () => ({
        grams: 1 + pick(100_000),
        spoolPrice: pick(300_000),
        spoolNetWeight: 1 + pick(200_000),
      }));
      const s = Array.from({ length: pick(3) }, () => ({
        amount: 1 + pick(50_000),
        packPrice: pick(200_000),
        packSize: 1 + pick(100_000),
      }));
      const total =
        f.reduce(
          (sum, x) =>
            sum +
            round(
              BigInt(x.grams) * BigInt(x.spoolPrice),
              BigInt(x.spoolNetWeight)
            ),
          0n
        ) +
        s.reduce(
          (sum, x) =>
            sum +
            round(BigInt(x.amount) * BigInt(x.packPrice), BigInt(x.packSize)),
          0n
        ) +
        round(
          BigInt(minutes) *
            BigInt(r.printerWatts) *
            BigInt(r.electricityPerKwh),
          60000n
        ) +
        round(BigInt(minutes) * BigInt(r.wearPerHour), 60n);
      expect(pricePrint(minutes, r, f, s).total).toBe(Number(total));
    }
  });
});
