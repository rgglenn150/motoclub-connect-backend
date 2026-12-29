import request from 'supertest';
import { PAGES, SAVES } from '../app.js';
import { KEY_PAGES, KEY_SAVES } from '../by-key.js';
import { readAll } from '../backup/file.js';
import { expect } from './expect.js';
import { temporaryShop, tokenFor } from './http.js';
import { addSpool, data, sampleSpool } from './support.js';

const t = temporaryShop();
const make = async () => (await t.send('POST', '/key')).body.data.key;
const status = async () => (await t.send('GET', '/settings')).body.data.key;
const start = (key) => t.byKey('GET', '/start', undefined, { shopKey: key });
const everythingStored = async () => {
  const found = [];
  for (const { name } of await t.raw.listCollections().toArray()) {
    found.push(...(await t.all(name)));
  }
  return JSON.stringify(found);
};

describe('the limited key (spec 005)', () => {
  it('starts without one, and is made and shown once (FR-017)', async () => {
    expect(await status()).toBeNull();
    const made = await t.send('POST', '/key');
    expect([made.status, made.headers['cache-control']]).toEqual([
      200,
      'no-store',
    ]);
    expect(made.body.data.key).toMatch(/^shop_[\w-]{43}$/);
    const shown = await status();
    expect(Object.keys(shown)).toEqual(['madeAt', 'lastUsedAt']);
    expect(shown.lastUsedAt).toBeNull();
  });

  it('is never stored or logged in readable form (FR-018)', async () => {
    const said = [];
    const { log, error, warn } = console;
    Object.assign(console, {
      log: (...a) => said.push(a),
      error: (...a) => said.push(a),
      warn: (...a) => said.push(a),
    });
    let key;
    try {
      key = await make();
      await start(key);
      await start(`${key}x`);
      await t.byKey('POST', '/prints', { nonsense: true }, { shopKey: key });
    } finally {
      Object.assign(console, { log, error, warn });
    }
    expect((await everythingStored()).includes(key)).toBe(false);
    expect(JSON.stringify(said).includes(key.slice(5))).toBe(false);
  });

  it('works until it is switched off, and stops at once (SC-005)', async () => {
    const key = await make();
    expect((await start(key)).status).toBe(200);
    expect((await t.send('DELETE', '/key')).body).toEqual({
      ok: true,
      data: null,
    });
    const after = await start(key);
    expect([after.status, after.body.error]).toEqual([401, 'signed_out']);
    expect(await status()).toBeNull();
    // Nothing to switch off is fine too.
    expect((await t.send('DELETE', '/key')).status).toBe(200);
  });

  it('is replaced by a new one, also when two are made at once', async () => {
    const first = await make();
    const second = await make();
    expect((await start(first)).status).toBe(401);
    expect((await start(second)).status).toBe(200);
    const both = await Promise.all([make(), make()]);
    const works = await Promise.all(both.map(async (k) => (await start(k)).ok));
    expect(works.filter(Boolean)).toHaveLength(1);
    expect(await t.all('keys')).toHaveLength(1);
  });

  it('says when it was last used', async () => {
    const key = await make();
    const before = Date.now();
    await start(key);
    const { lastUsedAt } = await status();
    expect(Date.parse(lastUsedAt)).toBeGreaterThanOrEqual(before);
    await start('shop_wrong');
    expect((await status()).lastUsedAt).toBe(lastUsedAt);
  });

  it('is not part of a backup (FR-021)', async () => {
    await make();
    const [{ hash }] = await t.all('keys');
    const records = await readAll(t.raw);
    expect(JSON.stringify(records).includes(hash)).toBe(false);
    expect('keys' in records).toBe(false);
  });
});

describe('what the key opens (FR-015, FR-016, SC-004)', () => {
  const list = (pages, saves) =>
    [
      ...Object.keys(pages).map((path) => ['GET', path]),
      ...Object.keys(saves).map((address) => address.split(' ')),
    ].map(([method, path]) => [method, path.replace(':id', '1')]);

  it('is exactly this', () => {
    expect([...Object.keys(KEY_PAGES), ...Object.keys(KEY_SAVES)]).toEqual([
      '/start',
      '/quotes',
      '/prints',
      'POST /quotes',
      'PUT /quotes/:id',
      'POST /prints',
      'POST /prints/:id/cancel',
    ]);
  });

  it('is nothing the owner uses, whatever way it is sent', async () => {
    const key = await make();
    const mine = [
      ...list(PAGES, SAVES),
      ['GET', '/backup/file'],
      ['POST', '/backup/restore'],
      ['POST', '/key'],
      ['DELETE', '/key'],
    ];
    for (const [method, path] of mine) {
      const { status: code, body } = await t.send(method, path, undefined, {
        token: key,
      });
      expect([method, path, code, body.error]).toEqual([
        method,
        path,
        401,
        'signed_out',
      ]);
    }
    expect(await t.all('keys')).toHaveLength(1);
  });

  it('is only what is listed: everything else does not exist', async () => {
    const key = await make();
    const listed = new Set(list(KEY_PAGES, KEY_SAVES).map(String));
    const others = [
      ...list(PAGES, SAVES),
      ['GET', '/quotes/1'],
      ['GET', '/prints/1'],
      ['DELETE', '/quotes/1'],
      ['GET', '/backup/file'],
      ['POST', '/key'],
      ['DELETE', '/key'],
      ['GET', '/../customers'],
      ['GET', '/%2e%2e/customers'],
    ].filter((address) => !listed.has(String(address)));
    for (const [method, path] of others) {
      const { status: code, body } = await t.byKey(method, path, undefined, {
        shopKey: key,
      });
      expect(body.ok).not.toBe(true);
      expect([401, 404].includes(code)).toBe(true);
    }
  });

  it('is closed to a sign-in and to everything that is not the key', async () => {
    await make();
    const [{ hash }] = await t.all('keys');
    const requests = [...list(KEY_PAGES, KEY_SAVES), ['POST', '/quotes/price']];
    // Under the limit: 8 addresses, and 1 more without any header.
    for (const [method, path] of requests) {
      const { status: code, body } = await t.byKey(method, path, undefined, {
        shopKey: method === 'GET' ? tokenFor('aaaaaaaaaaaaaaaaaaaaaaaa') : hash,
      });
      expect([code, body.error]).toEqual([401, 'signed_out']);
    }
    const none = await request(t.app).get('/api/3d-print-shop/by-key/start');
    expect(none.status).toBe(401);
  });

  it('reads nothing the owner did not list, even with a spool there', async () => {
    data(await addSpool(t.db, sampleSpool));
    const { body } = await start(await make());
    expect(Object.keys(body.data)).toEqual([
      'shopName',
      'currencySymbol',
      'today',
      'defaultPackaging',
      'ratesToCheck',
      'spools',
      'supplies',
      'orders',
    ]);
  });
});
