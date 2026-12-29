import assert from 'node:assert/strict';
import { dailyFrom, KEPT, makeDailyCopy } from '../backup/daily.js';
import { lock, unlock } from '../backup/secret.js';
import { accountFrom, openStorage } from '../backup/storage.js';
import { expect } from './expect.js';
import { temporaryShop } from './http.js';
import { ACCOUNT, temporaryStorage } from './storage.js';
import { addSpool, data, sampleOrder, sampleSpool } from './support.js';

const t = temporaryShop();
const cloud = temporaryStorage();
const KEY = 'only-for-tests-only-for-tests-only';
const setup = () => ({
  key: KEY,
  storage: openStorage(ACCOUNT, cloud.address),
});
const at = (day, time = '04:00') => new Date(`2027-01-${day}T${time}:00Z`);
const make = (now) => makeDailyCopy(t.db, setup(), now);
const status = async () => (await t.send('GET', '/settings')).body.data.backup;
const copies = () => [...cloud.files.keys()].map((n) => n.slice(22, 32)).sort();

describe('daily copies (FR-019)', () => {
  it('makes one a day, in the day of the shop, that opens to the same file', async () => {
    await sampleOrder(t.db);
    expect(await make(at('05', '15:59'))).toBe('made'); // 23:59 in Manila
    expect(await make(at('05', '15:59'))).toBe('already');
    expect(await make(at('05', '16:00'))).toBe('made'); // the next day there
    expect(copies()).toEqual(['2027-01-05', '2027-01-06']);
    const copy = unlock(await setup().storage.load('2027-01-05'), KEY);
    const now = await t.db.backup();
    expect([copy.checksum, copy.records]).toEqual([now.checksum, now.records]);
  });
  it('stores nothing readable, and needs the right key', async () => {
    await sampleOrder(t.db);
    await make(at('05'));
    const [locked] = cloud.files.values();
    expect(locked.toString('latin1')).not.toContain('Sample');
    const cut = Buffer.from(locked);
    cut[cut.length - 1] ^= 1;
    for (const wrong of [
      () => unlock(locked, `${KEY}x`),
      () => unlock(cut, KEY),
      () => unlock(Buffer.from('x'), KEY),
      () => lock({}, 'short'),
    ]) {
      expect(wrong).toThrow();
    }
  });
  it('keeps the last 14, and leaves other files alone', async () => {
    data(await addSpool(t.db, sampleSpool));
    cloud.files.set('3d-print-shop-backups/2020-01-01-mine.bin', 'x');
    cloud.files.set('club/2020-01-01.bin', 'x');
    const day = (n) => String(n).padStart(2, '0');
    for (let n = 1; n <= 20; n++) await make(at(day(n)));
    const own = copies().filter((name) => name.startsWith('2027'));
    expect(own).toHaveLength(KEPT);
    expect([own[0], own.at(-1)]).toEqual(['2027-01-07', '2027-01-20']);
    expect(cloud.files.size).toBe(KEPT + 2);
    expect(await t.all('backups')).toHaveLength(KEPT);
  });
  it('makes none of an empty shop, and never removes a good one for it', async () => {
    data(await addSpool(t.db, sampleSpool));
    await make(at('01'));
    for (const kind of ['spools', 'stock_movements', 'backups']) {
      await t.raw.collection(kind).deleteMany({});
    }
    expect(await make(at('02'))).toBe('empty');
    expect(copies()).toEqual(['2027-01-01']);
  });
  it('makes only one when two versions run at once', async () => {
    data(await addSpool(t.db, sampleSpool));
    const both = await Promise.all([make(at('05')), make(at('05'))]);
    expect(both.sort()).toEqual(['already', 'made']);
  });
  it('shows a failed one, and tries again', async () => {
    data(await addSpool(t.db, sampleSpool));
    for (const part of ['upload', 'download']) {
      cloud.broken = part;
      await assert.rejects(make(at('05')), /Storage/);
      expect(await status()).toMatchObject({ failed: true, lastAt: null });
    }
    cloud.broken = null;
    expect(await make(at('05'))).toBe('made');
    expect(await status()).toMatchObject({
      failed: false,
      lastAt: '2027-01-05T04:00:00.000Z',
    });
  });
  it('tries again when one was started and never finished', async () => {
    data(await addSpool(t.db, sampleSpool));
    await t.raw.collection('backups').insertOne({
      _id: '2027-01-05',
      startedAt: at('05', '04:00'),
      madeAt: null,
      problem: null,
    });
    expect(await make(at('05', '04:05'))).toBe('already');
    expect(await make(at('05', '04:11'))).toBe('made');
  });
});

describe('what the settings page is told', () => {
  it('nothing yet, then a copy, then a late one', async () => {
    expect(await status()).toEqual({
      on: false,
      empty: true,
      lastAt: null,
      late: false,
      failed: false,
    });
    data(await addSpool(t.db, sampleSpool));
    const hours = (n) => new Date(Date.now() - n * 60 * 60 * 1000);
    await make(hours(49));
    expect(await status()).toMatchObject({ empty: false, late: true });
    await make(hours(0));
    expect(await status()).toMatchObject({ late: false, failed: false });
  });
  it('needs a long enough key and an account', () => {
    const env = {
      CLOUDINARY_CLOUD_NAME: 'a',
      CLOUDINARY_API_KEY: 'b',
      CLOUDINARY_API_SECRET: 'c',
    };
    expect(dailyFrom(env)).toBeNull();
    expect(dailyFrom({ ...env, SHOP_BACKUP_KEY: 'short' })).toBeNull();
    expect(dailyFrom({ SHOP_BACKUP_KEY: KEY })).toBeNull();
    expect(dailyFrom({ ...env, SHOP_BACKUP_KEY: KEY }) === null).toBe(false);
    expect(accountFrom({ CLOUDINARY_URL: 'cloudinary://b:c%2F@a' })).toEqual({
      cloud: 'a',
      key: 'b',
      secret: 'c/',
    });
  });
});
