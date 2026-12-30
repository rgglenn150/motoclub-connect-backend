import { createHash, randomBytes } from 'node:crypto';

/**
 * The limited key that lets Claude in (Weeboo-3D-App spec 005). There is at most one, and only
 * its hash is kept: with 32 random bytes that can't be turned back or guessed.
 */
const ONLY = 'chat';
const SHAPE = /^shop_[\w-]{43}$/;
const MINUTE = 60_000;

const hashOf = (key) => createHash('sha256').update(key).digest('hex');

/** `session` when it is part of a save. */
export const keyStore = (keys, session) => ({
  /** Ends the old key and answers with the new one. Nothing can show it a second time. */
  async make(accountId) {
    const key = `shop_${randomBytes(32).toString('base64url')}`;
    await (
      await keys()
    ).replaceOne(
      { _id: ONLY },
      {
        hash: hashOf(key),
        madeBy: String(accountId),
        madeAt: new Date(),
        lastUsedAt: null,
      },
      { upsert: true, session }
    );
    return key;
  },
  /** True when there was one. */
  end: async () =>
    (await (await keys()).deleteOne({ _id: ONLY }, { session }))
      .deletedCount === 1,
  /** Asked at every request, so a key that was switched off stops at once. */
  async accepts(key) {
    if (typeof key !== 'string' || !SHAPE.test(key)) return false;
    const collection = await keys();
    const mine = { _id: ONLY, hash: hashOf(key) };
    const found = await collection.findOne(mine);
    if (!found) return false;
    const now = Date.now();
    if (!found.lastUsedAt || now - found.lastUsedAt.getTime() > MINUTE) {
      await collection.updateOne(mine, { $set: { lastUsedAt: new Date(now) } });
    }
    return true;
  },
});

/** For the settings page. */
export async function keyStatus(records) {
  const key = await records.get('keys', ONLY);
  return key && { madeAt: key.madeAt, lastUsedAt: key.lastUsedAt };
}
