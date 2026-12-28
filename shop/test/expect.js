import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

/** The few checks the shop's own tests use, written the same way, so those tests could be carried over unchanged. */
const matcher = (matches) => ({ matches });
const isMatcher = (value) => typeof value?.matches === 'function';

function contains(actual, wanted) {
  if (isMatcher(wanted)) return wanted.matches(actual);
  if (wanted === null || typeof wanted !== 'object' || wanted instanceof Date) {
    return isDeepStrictEqual(actual, wanted);
  }
  if (actual === null || typeof actual !== 'object') return false;
  if (Array.isArray(wanted) && actual.length !== wanted.length) return false;
  return Object.keys(wanted).every((key) => contains(actual[key], wanted[key]));
}

const checks = {
  toBe: (actual, wanted) => Object.is(actual, wanted),
  toEqual: (actual, wanted) => isDeepStrictEqual(actual, wanted),
  toMatchObject: contains,
  toHaveLength: (actual, length) => actual.length === length,
  toMatch: (actual, pattern) => pattern.test(actual),
  toContain: (actual, item) => actual.includes(item),
  toBeNull: (actual) => actual === null,
  toBeGreaterThanOrEqual: (actual, least) => actual >= least,
  toThrow(actual) {
    try {
      actual();
      return false;
    } catch {
      return true;
    }
  },
};

export function expect(actual) {
  const build = (expected) =>
    Object.fromEntries(
      Object.entries(checks).map(([name, check]) => [
        name,
        (wanted) => {
          if (check(actual, wanted) === expected) return;
          assert.fail(
            new assert.AssertionError({
              actual,
              expected: wanted,
              operator: `${expected ? '' : 'not '}${name}`,
            })
          );
        },
      ])
    );
  return { ...build(true), not: build(false) };
}
expect.any = (type) =>
  matcher((value) =>
    type === String ? typeof value === 'string' : value instanceof type
  );
expect.stringContaining = (part) =>
  matcher((value) => typeof value === 'string' && value.includes(part));

/** One test per row. */
export const each = (rows) => (name, run) =>
  rows.forEach((row) => {
    const values = Array.isArray(row) ? row : [row];
    it(`${name} ${JSON.stringify(row, (_, v) => (typeof v === 'bigint' ? `${v}n` : v))}`, () =>
      run(...values));
  });
