import { expect } from './expect.js';
import { temporaryShop } from './http.js';

// In a file of its own: the count stays for 15 minutes.
const t = temporaryShop({ keyLimit: true });

it('stops after 10 wrong keys, and right ones never count (FR-019)', async () => {
  const { key } = (await t.send('POST', '/key')).body.data;
  const start = (shopKey) => t.byKey('GET', '/start', undefined, { shopKey });
  for (let i = 0; i < 12; i++) expect((await start(key)).status).toBe(200);
  for (let i = 0; i < 10; i++) {
    expect((await start(`shop_wrong${i}`)).status).toBe(401);
  }
  const { status, body, headers } = await start('shop_wrong');
  expect([status, body.error, headers['cache-control']]).toEqual([
    429,
    'too_many',
    'no-store',
  ]);
  // Signing in on the website is not affected.
  expect((await t.send('GET', '/me')).status).toBe(200);
});
