import { expect, each } from '../expect.js';
import {
  costOfOne,
  divideHalfUp,
  formatAmount,
  formatDuration,
  formatGrams,
  formatMoney,
  formatPercent,
  formatSignedAmount,
  formatSignedGrams,
  parseAmount,
  plainNumber,
  parseDuration,
  parseGrams,
  parseKilowatts,
  parseMoney,
  parsePercent,
  parseWhole,
} from '../../domain/units.js';

const value = (r) => (r.ok ? r.value : 'refused');

describe('reading what the owner types', () => {
  each([
    ['800', 80_000],
    ['17.5', 1_750],
    ['0.01', 1],
    ['1,234.56', 123_456],
    [' 6 ', 600],
    ['.5', 50],
    ['0', 0],
    ['10.', 1_000],
  ])('money %s', (text, expected) =>
    expect(value(parseMoney(text))).toBe(expected)
  );

  each([
    '',
    'abc',
    '-1',
    '1.234',
    '1e3',
    '₱5',
    '1,23',
    '1 000',
    'NaN',
    'Infinity',
    '--1',
    '.',
  ])('refuses money %j', (text) => expect(parseMoney(text).ok).toBe(false));

  it("keeps the slicer's exact grams", () => {
    expect(value(parseGrams('238.06'))).toBe(23_806);
    expect(value(parseGrams('1,000'))).toBe(100_000);
  });
  it('reads percent and kilowatts', () => {
    expect(value(parsePercent('12.5'))).toBe(1_250);
    expect(value(parseKilowatts('0.13'))).toBe(130);
    expect(parseKilowatts('0.1234').ok).toBe(false);
  });
  it('reads whole numbers only', () => {
    expect(value(parseWhole('3'))).toBe(3);
    expect(parseWhole('1.5').ok).toBe(false);
  });
  it('says what is wrong', () => {
    expect(parseMoney('-5')).toEqual({
      ok: false,
      message: "Can't be below zero",
    });
    expect(parseMoney('abc')).toEqual({ ok: false, message: 'Enter a number' });
    expect(parseMoney('1.234')).toEqual({
      ok: false,
      message: 'Use at most 2 decimal places',
    });
  });
  it('refuses numbers too large to store exactly', () => {
    expect(parseMoney('99999999999999999999').ok).toBe(false);
  });
  it('reads hours and minutes', () => {
    expect(value(parseDuration('6', '44'))).toBe(404);
    expect(value(parseDuration('30', ''))).toBe(1_800);
    expect(value(parseDuration('', ''))).toBe(0);
    expect(value(parseDuration('', '59'))).toBe(59);
    expect(parseDuration('1', '60')).toEqual({
      ok: false,
      message: 'Minutes go from 0 to 59',
    });
    expect(parseDuration('x', '1').ok).toBe(false);
  });
});

describe('showing values', () => {
  it("shows money with the shop's symbol", () => {
    expect(formatMoney(55_000, '₱')).toBe('₱550.00');
    expect(formatMoney(123_456_789, '$')).toBe('$1,234,567.89');
    expect(formatMoney(-5, '₱')).toBe('−₱0.05');
    expect(formatMoney(0, '₱')).toBe('₱0.00');
  });
  it('shows weights without needless zeros', () => {
    expect(formatGrams(23_806)).toBe('238.06 g');
    expect(formatGrams(18_000)).toBe('180 g');
    expect(formatGrams(100_050)).toBe('1,000.5 g');
    expect(formatSignedGrams(-7_000)).toBe('−70 g');
    expect(formatSignedGrams(64_000)).toBe('+640 g');
  });
  it('shows time and percent', () => {
    expect(formatDuration(404)).toBe('6 h 44 min');
    expect(formatDuration(1_800)).toBe('30 h');
    expect(formatDuration(5)).toBe('5 min');
    expect(formatDuration(0)).toBe('0 min');
    expect(formatPercent(1_250)).toBe('12.5%');
  });
  it('fills form fields with text that reads back the same', () => {
    expect(plainNumber(23_806, 2)).toBe('238.06');
    expect(plainNumber(130, 3)).toBe('0.13');
    expect(value(parseMoney(plainNumber(123_450, 2)))).toBe(123_450);
  });
});

describe('half-up division', () => {
  each([
    [5n, 2n, 3n],
    [4n, 3n, 1n],
    [1n, 2n, 1n],
    [49n, 100n, 0n],
    [50n, 100n, 1n],
    [0n, 7n, 0n],
  ])('%s / %s = %s', (a, b, expected) =>
    expect(divideHalfUp(a, b)).toBe(expected)
  );
  it('refuses values it was not made for', () => {
    expect(() => divideHalfUp(1n, 0n)).toThrow();
    expect(() => divideHalfUp(-1n, 2n)).toThrow();
  });
});

describe('pieces and meters', () => {
  it('reads whole pieces and hundredths of a meter', () => {
    expect(value(parseAmount('100', 'piece'))).toBe(10_000);
    expect(value(parseAmount('0.3', 'meter'))).toBe(30);
    expect(value(parseAmount('0.05', 'meter'))).toBe(5);
    expect(parseAmount('1.5', 'piece')).toEqual({
      ok: false,
      message: 'Use a whole number',
    });
    expect(parseAmount('0.055', 'meter').ok).toBe(false);
    expect(parseAmount('-1', 'piece').ok).toBe(false);
  });
  it('refuses piece counts too large to store exactly', () =>
    expect(parseAmount('9007199254740991', 'piece').ok).toBe(false));
  it('shows them', () => {
    expect(formatAmount(100, 'piece')).toBe('1 pc');
    expect(formatAmount(126_400, 'piece')).toBe('1,264 pcs');
    expect(formatAmount(0, 'piece')).toBe('0 pcs');
    expect(formatAmount(30, 'meter')).toBe('0.3 m');
    expect(formatSignedAmount(-1_000, 'piece')).toBe('−10 pcs');
    expect(formatSignedAmount(20_000, 'piece')).toBe('+200 pcs');
  });
  it('works out the cost of one', () => {
    expect(costOfOne(15_000, 10_000)).toBe(150);
    expect(costOfOne(10_000, 30_000)).toBe(33);
    expect(costOfOne(10_000, 2_500)).toBe(400);
  });
});
