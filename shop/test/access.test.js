import request from 'supertest';
import { PAGES, SAVES } from '../app.js';
import { expect } from './expect.js';
import { OWNER, temporaryShop, tokenFor } from './http.js';

const t = temporaryShop();
const MEMBER = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const requests = [
  ...Object.keys(PAGES).map((path) => ['GET', path]),
  ...Object.keys(SAVES).map((address) => address.split(' ')),
  ['GET', '/backup/file'],
  ['POST', '/backup/restore'],
  ['POST', '/key'],
  ['DELETE', '/key'],
  ['GET', '/nothing-here'],
].map(([method, path]) => [method, path.replace(':id', '1')]);
const answers = async (options) => {
  const found = new Set();
  for (const [method, path] of requests) {
    const { status, body } = await t.send(method, path, undefined, options);
    found.add(`${status} ${body.error} ${JSON.stringify(body)}`);
  }
  return [...found];
};
const unchanged = async () => [await t.all('spools'), await t.all('requests')];

it('covers every request there is', () => expect(requests.length).toBe(44));

it('refuses every request without a sign-in (FR-002)', async () => {
  for (const [method, path] of requests) {
    const { status, body } = await request(t.app)[method.toLowerCase()](
      `/api/3d-print-shop${path}`
    );
    expect([status, body.error]).toEqual([401, 'signed_out']);
  }
  const expired = tokenFor(OWNER).slice(0, -3) + 'abc';
  for (const token of ['', 'nonsense', expired, tokenFor(OWNER, 'other')]) {
    const found = await answers({ token });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('401 signed_out');
  }
  expect(await unchanged()).toEqual([[], []]);
});

it('refuses real accounts that are not on the list, whatever their club role (FR-004)', async () => {
  // Club roles are not part of the token, and the shop never looks for them.
  for (const account of [MEMBER, { $ne: null }, null, 1]) {
    const found = await answers({ token: tokenFor(account) });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('403 no_access');
    expect(found[0]).not.toContain('My 3D Print Shop');
  }
  expect(await unchanged()).toEqual([[], []]);
});

it('lets the listed account in, and stops at once when it is removed (FR-003)', async () => {
  const first = await t.send('GET', '/me');
  expect([first.status, first.body, first.headers['cache-control']]).toEqual([
    200,
    { ok: true, data: { shopName: 'My 3D Print Shop' } },
    'no-store',
  ]);
  await t.db.access.remove(OWNER);
  expect((await t.send('GET', '/me')).status).toBe(403);
});

it('has no request that changes the list', () => {
  expect(requests.filter(([, path]) => path.includes('access'))).toEqual([]);
});
