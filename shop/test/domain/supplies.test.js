import { expect } from '../expect.js';
import {
  checkCount,
  checkFirstCount,
  checkUse,
  checkWhole,
  groupSupplies,
  purchaseChange,
} from '../../domain/supplies.js';

it('the first count is above zero and may be more than one pack', () => {
  expect(checkFirstCount(0)).toMatch(/more than 0/);
  expect(checkFirstCount(99_999_900)).toBeNull();
});
it('a purchase adds packs × pack size', () =>
  expect(purchaseChange(2, 10_000)).toBe(20_000));
describe('using', () => {
  it('takes away at most what is left', () => {
    expect(checkUse({ amount: 1_000, left: 26_400, unit: 'piece' })).toEqual({
      ok: true,
      change: -1_000,
    });
    expect(checkUse({ amount: 100, left: 100, unit: 'piece' }).ok).toBe(true);
    expect(checkUse({ amount: 200, left: 100, unit: 'piece' })).toEqual({
      ok: false,
      message: 'Only 1 pc is left',
    });
    expect(checkUse({ amount: 0, left: 100, unit: 'piece' }).ok).toBe(false);
  });
});
describe('correcting', () => {
  it('records the difference, up or down', () => {
    expect(checkCount(25_000, 25_400)).toEqual({ ok: true, change: -400 });
    expect(checkCount(99_000, 100)).toEqual({ ok: true, change: 98_900 });
    expect(checkCount(0, 100)).toEqual({ ok: true, change: -100 });
  });
  it('refuses below zero and no change', () => {
    for (const n of [-1, 100]) expect(checkCount(n, 100).ok).toBe(false);
  });
});
it('pieces are whole, meters need not be', () => {
  expect(checkWhole(150, 'piece')).toBe('Use a whole number');
  expect(checkWhole(200, 'piece')).toBeNull();
  expect(checkWhole(150, 'meter')).toBeNull();
});
it('groups by name whatever the capitals, with ungrouped items last', () => {
  const items = [
    { name: 'Bead', group: null },
    { name: 'Tape', group: 'adhesives' },
    { name: 'Ring', group: 'Keychains' },
    { name: 'Clip', group: 'keychains' },
  ];
  expect(
    groupSupplies(items).map((g) => [g.group, g.items.map((i) => i.name)])
  ).toEqual([
    ['adhesives', ['Tape']],
    ['Keychains', ['Ring', 'Clip']],
    [null, ['Bead']],
  ]);
});
