import { expect } from '../expect.js';
import {
  buySupply,
  cancelPrint,
  correctSpool,
  correctSupply,
  data,
  getSpool,
  getSupply,
  logPrint,
  recordUse,
  sampleOrder,
  temporaryDb,
} from '../support.js';

const t = temporaryDb();
it('amounts always equal their history and never go below zero, whatever is recorded (SC-003)', async () => {
  const s = await sampleOrder(t.db);
  let seed = 11;
  const pick = (max) => (seed = (seed * 48_271) % 2_147_483_647) % max;
  // A separate, simple count of what should be left.
  let grams = 50_000,
    rings = 25_000;
  const effect = new Map();
  for (let i = 0; i < 400; i++) {
    const kind = pick(6);
    if (kind <= 2) {
      const g = 1 + pick(20_000),
        r = 100 * pick(60);
      const input = {
        ...s.stopped,
        requestKey: `r${i}`,
        good: 1,
        filaments: [{ spoolId: s.spool, grams: g }],
        supplies: r > 0 ? [{ supplyId: s.ring, amount: r }] : [],
      };
      const enough = g <= grams && r <= rings;
      expect((await logPrint(t.db, input, '2026-12-27')).ok).toBe(enough);
      if (!enough && kind === 2) continue;
      const id = data(
        await logPrint(t.db, { ...input, countIsWrong: true }, '2026-12-27')
      ).id;
      const after = [Math.max(grams - g, 0), Math.max(rings - r, 0)];
      effect.set(id, [grams - after[0], rings - after[1]]);
      [grams, rings] = after;
    } else if (kind === 3 && effect.size > 0) {
      const [id, [g, r]] = [...effect][pick(effect.size)];
      data(await cancelPrint(t.db, id, { reason: 'x' }));
      effect.delete(id);
      grams = Math.min(grams + g, 100_000);
      rings += r;
    } else if (kind === 4) {
      const next = pick(100_000);
      if (
        (
          await correctSpool(t.db, s.spool, {
            gramsLeft: next,
            reason: 'weighed',
          })
        ).ok
      )
        grams = next;
      if ((await recordUse(t.db, s.ring, { amount: 100, reason: 'x' })).ok)
        rings -= 100;
    } else {
      data(
        await buySupply(t.db, s.ring, {
          packs: 1,
          packSize: 1_000,
          packPrice: 1_500,
        })
      );
      rings += 1_000;
      if (
        pick(3) === 0 &&
        (
          await correctSupply(t.db, s.ring, {
            amountLeft: 500,
            reason: 'counted',
          })
        ).ok
      )
        rings = 500;
    }
    const spool = await getSpool(t.db, s.spool),
      ring = await getSupply(t.db, s.ring);
    expect([spool.gramsLeft, ring.amountLeft]).toEqual([grams, rings]);
    for (const history of [spool.history, ring.history]) {
      let running = 0;
      for (const entry of [...history].reverse())
        expect((running += entry.change)).toBeGreaterThanOrEqual(0);
    }
  }
});
