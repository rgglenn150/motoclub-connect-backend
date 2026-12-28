import { expect } from '../expect.js';
import {
  checkCorrection,
  checkDetails,
  checkOpening,
  findShortages,
  findSupplyShortages,
  gramsLeft,
  isLow,
} from '../../domain/stock.js';

describe('grams left', () => {
  it('is the sum of the movements', () =>
    expect(gramsLeft([64_000, -7_000, 500])).toBe(57_500));
  it('is low only below the level', () => {
    expect(isLow(19_999, 20_000)).toBe(true);
    expect(isLow(20_000, 20_000)).toBe(false);
  });
});

describe('opening weight', () => {
  it('is above zero and at most the net weight', () => {
    expect(checkOpening(64_000, 100_000)).toBeNull();
    expect(checkOpening(100_000, 100_000)).toBeNull();
    expect(checkOpening(0, 100_000)).toMatch(/more than 0/);
    expect(checkOpening(100_001, 100_000)).toMatch(/1,000 g/);
  });
});

describe('corrections', () => {
  it('records the difference (US3 AC3)', () =>
    expect(
      checkCorrection({ newLeft: 43_000, left: 50_000, netWeight: 100_000 })
    ).toEqual({ ok: true, change: -7_000 }));
  it('refuses below zero, above the net weight, and no change', () => {
    for (const newLeft of [-1, 100_001, 50_000])
      expect(
        checkCorrection({ newLeft, left: 50_000, netWeight: 100_000 }).ok
      ).toBe(false);
  });
  it('allows an empty spool', () =>
    expect(checkCorrection({ newLeft: 0, left: 5, netWeight: 10 }).ok).toBe(
      true
    ));
});

it('net weight cannot go below grams left', () => {
  expect(checkDetails(50_000, 50_000)).toBeNull();
  expect(checkDetails(49_999, 50_000)).toMatch(/500 g/);
});

describe('shortages', () => {
  const left = new Map([
    [1, 18_000],
    [2, 100_000],
  ]);
  it('says how much is missing (US3 AC2)', () =>
    expect(
      findShortages([{ spoolId: 1, gramsPerPiece: 23_806 }], 1, left)
    ).toEqual([{ spoolId: 1, needed: 23_806, left: 18_000, short: 5_806 }]));
  it('adds up the same spool picked twice', () =>
    expect(
      findShortages(
        [
          { spoolId: 1, gramsPerPiece: 10_000 },
          { spoolId: 1, gramsPerPiece: 9_000 },
        ],
        1,
        left
      )[0]?.short
    ).toBe(1_000));
  it('counts every piece', () =>
    expect(
      findShortages([{ spoolId: 2, gramsPerPiece: 40_000 }], 3, left)[0]?.short
    ).toBe(20_000));
  it('is quiet when there is exactly enough', () =>
    expect(
      findShortages([{ spoolId: 1, gramsPerPiece: 18_000 }], 1, left)
    ).toEqual([]));
});

it('finds missing supplies the same way, adding up one picked twice', () => {
  const left = new Map([
    [7, 800],
    [8, 100],
  ]);
  expect(
    findSupplyShortages(
      [
        { supplyId: 7, amountPerPiece: 100 },
        { supplyId: 8, amountPerPiece: 10 },
      ],
      10,
      left
    )
  ).toEqual([{ supplyId: 7, needed: 1_000, left: 800, short: 200 }]);
  expect(
    findSupplyShortages(
      [
        { supplyId: 7, amountPerPiece: 100 },
        { supplyId: 7, amountPerPiece: 100 },
      ],
      5,
      left
    )[0]?.short
  ).toBe(200);
});
