import { openDatabase } from '../db.js';
import { startHistory } from '../earlier.js';
import { expect } from './expect.js';
import {
  archiveSpool,
  archiveSupply,
  buySupply,
  cancelPayment,
  cancelPrint,
  correctSpool,
  correctSupply,
  data,
  getSpool,
  getSupply,
  logPrint,
  recordPayment,
  recordUse,
  sampleOrder,
  sampleQuote,
  saveQuote,
  setQuoteStatus,
  temporaryDb,
  TEST_URI,
} from './support.js';

const t = temporaryDb();
const TODAY = '2026-12-27';

/** A shop as it was before there was a history. */
async function olderShop() {
  const s = await sampleOrder(t.db);
  data(await correctSpool(t.db, s.spool, { gramsLeft: 40_000, reason: 'w' }));
  data(
    await buySupply(t.db, s.ring, {
      packs: 1,
      packSize: 10_000,
      packPrice: 16_000,
    })
  );
  data(await recordUse(t.db, s.ring, { amount: 500, reason: 'gift' }));
  data(await correctSupply(t.db, s.ring, { amountLeft: 30_000, reason: 'c' }));
  data(await logPrint(t.db, s.finished, TODAY, { addedBy: 'chat' }));
  const wrong = { ...s.stopped, countIsWrong: true };
  wrong.filaments = [{ spoolId: s.spool, grams: 35_000 }];
  const stopped = data(await logPrint(t.db, wrong, TODAY)).id;
  data(await cancelPrint(t.db, stopped, { reason: 'mistake' }));
  const payment = data(
    await recordPayment(
      t.db,
      {
        requestKey: 'pay',
        orderId: s.order,
        kind: 'received',
        amount: 5_000,
        paidOn: TODAY,
        method: null,
      },
      TODAY
    )
  ).id;
  data(await cancelPayment(t.db, payment, { reason: 'typo' }));
  const other = data(await saveQuote(t.db, sampleQuote(s.spool))).id;
  data(await setQuoteStatus(t.db, other, 'sent'));
  data(await setQuoteStatus(t.db, other, 'declined'));
  data(await archiveSpool(t.db, s.spool));
  data(await archiveSupply(t.db, s.keySwitch));
  const live = await t.all('events');
  await t.raw.collection('events').deleteMany({});
  return { ...s, live };
}
const sums = (entries) => {
  const found = {};
  for (const { kind, id, change } of entries.flatMap((e) => e.lines)) {
    found[`${kind} ${id}`] = (found[`${kind} ${id}`] ?? 0) + change;
  }
  return found;
};

describe('earlier activity (007 FR-012)', () => {
  it('is filled in with the same facts and times it would have had', async () => {
    const { live, ...s } = await olderShop();
    await startHistory(t.raw);
    const filled = await t.all('events');
    const began = filled.at(-1);
    expect([began.action, began.earlier]).toEqual(['history.began', false]);
    const rest = filled.slice(0, -1);
    expect(rest.every((e) => e.earlier)).toBe(true);
    const facts = (entries) =>
      entries
        .filter((e) => e.action !== 'history.began')
        .map((e) => ({
          action: e.action,
          areas: e.areas,
          records: e.records,
          name: e.name,
          amount: e.amount,
          day: e.day,
          reason: e.reason,
          lines: e.lines,
          addedBy: e.addedBy ?? null,
        }))
        .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    expect(facts(rest)).toEqual(facts(live));
    // The same moment as the record itself, give or take the save it was part of.
    const times = (entries) =>
      entries
        .filter((e) => e.action === 'print.cancelled')
        .map((e) => e.createdAt.getTime());
    expect(Math.abs(times(rest)[0] - times(live)[0]) < 1_000).toBe(true);
    const sorted = [...rest].sort((a, b) => a.createdAt - b.createdAt);
    expect(rest.map((e) => e._id)).toEqual(sorted.map((e) => e._id));
    const list = sums(filled);
    expect(list[`spools ${s.spool}`]).toBe(
      (await getSpool(t.db, s.spool)).gramsLeft
    );
    for (const id of [s.ring, s.keySwitch]) {
      expect(list[`supplies ${id}`]).toBe(
        (await getSupply(t.db, id)).amountLeft
      );
    }
  });

  it('happens once, also with two versions starting at once', async () => {
    await olderShop();
    const [a, b] = [1, 2].map(() => openDatabase(TEST_URI, { name: t.name }));
    await Promise.all([a.connect(), b.connect()]);
    const once = await t.all('events');
    expect(once.filter((e) => e.action === 'history.began')).toHaveLength(1);
    await a.close();
    await b.close();
    await startHistory(t.raw);
    expect(await t.all('events')).toEqual(once);
  });

  it('only notes the start in an empty shop', async () => {
    await t.raw.collection('events').deleteMany({});
    await startHistory(t.raw);
    expect((await t.all('events')).map((e) => e.action)).toEqual([
      'history.began',
    ]);
  });

  it('gives an order made later than its quote was accepted its own entry', async () => {
    const s = await sampleOrder(t.db);
    await t.raw
      .collection('quotes')
      .updateOne({ _id: s.quote }, { $set: { decidedAt: new Date(0) } });
    await t.raw.collection('events').deleteMany({});
    await startHistory(t.raw);
    const actions = (await t.all('events')).map((e) => e.action);
    expect(actions.filter((a) => a === 'order.created')).toHaveLength(1);
    const accepted = (await t.all('events')).find(
      (e) => e.action === 'quote.accepted'
    );
    expect(accepted.areas).toEqual(['quotes']);
  });
});
