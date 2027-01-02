import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { temporaryShop } from './http.js';

/**
 * The Mac version ran these steps and wrote down its answers (Weeboo-3D-App scripts/make-examples.ts).
 * Every amount, number and message must be the same here. Another file can be named in SHOP_EXAMPLES.
 */
const files = process.env.SHOP_EXAMPLES?.split(',') ?? [
  'shop/test/examples.json',
];

/** Supplies used by hand keep their pack price since the reports (009). The Mac version didn't. */
const isNewer = (got, wanted, key) =>
  ['packSize', 'packPrice'].includes(key) &&
  wanted[key] === null &&
  got.kind === 'used' &&
  got.printId === null;

/** Each place where `got` isn't what the Mac version answered. Pages may hold more here than there. */
function differences(got, wanted, place = 'answer') {
  if (wanted === 'a time') {
    return Number.isNaN(Date.parse(got))
      ? [`${place}: ${got}, not a time`]
      : [];
  }
  if (wanted === null || typeof wanted !== 'object') {
    return got === wanted ? [] : [`${place}: ${got}, the Mac has ${wanted}`];
  }
  if (got === null || typeof got !== 'object') {
    return [`${place}: ${got}, the Mac has more`];
  }
  if (Array.isArray(wanted) && got.length !== wanted.length) {
    return [`${place}: ${got.length} items, the Mac has ${wanted.length}`];
  }
  return Object.keys(wanted)
    .filter((key) => !isNewer(got, wanted, key))
    .flatMap((key) => differences(got[key], wanted[key], `${place}.${key}`));
}

for (const file of files) {
  describe(`the same answers as the Mac version: ${file.split('/').at(-1)}`, () => {
    const t = temporaryShop();
    it('for every step', async function () {
      this.timeout(120_000);
      const steps = JSON.parse(readFileSync(file, 'utf8'));
      assert.ok(steps.length > 50);
      for (const [index, step] of steps.entries()) {
        const { method, path, body, answer, again } = step;
        const options = { key: `step ${index}` };
        const wanted = method === 'GET' ? { ok: true, data: answer } : answer;
        for (let time = 0; time < (again ? 2 : 1); time++) {
          const { body: got } = await t.send(method, path, body, options);
          const found = differences(got, wanted).slice(0, 5);
          if (found.length > 0) {
            assert.fail(
              `step ${index}, ${method} ${path}\n${found.join('\n')}`
            );
          }
        }
      }
    });
  });
}
