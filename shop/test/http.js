import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createShop } from '../app.js';
import { mountShop } from '../mount.js';
import { TEST_URI, temporaryDb } from './support.js';

process.env.JWT_SECRET ??= 'test-only-secret';
export const tokenFor = (accountId, secret = process.env.JWT_SECRET) =>
  jwt.sign({ _id: accountId }, secret, { expiresIn: '1h' });
export const OWNER = 'aaaaaaaaaaaaaaaaaaaaaaaa';

/** Motoclub stands around the shop, the way server.js does it. */
export function around(shop) {
  const app = express();
  app.use(express.json());
  app.use('/api/3d-print-shop', shop);
  app.get('/api/wakeup', (req, res) => res.json({ message: 'awake' }));
  return app;
}
export const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

/** The shop answering real requests, with one account on its list. Wrong keys are only counted when asked. */
export function temporaryShop({ keyLimit = false } = {}) {
  const t = temporaryDb();
  let opened;
  before(async () => {
    const shop = mountShop(TEST_URI, async () => ({
      createShop(uri) {
        opened = createShop(uri, {
          name: t.name,
          ...(!keyLimit && { wrongKeys: Infinity }),
        });
        return opened;
      },
    }));
    // One server for all requests: with a new port for each, some never arrived.
    t.app = createServer(around(shop));
    await new Promise((done) => t.app.listen(0, '127.0.0.1', done));
    await settled();
    // Its history is started now, not in the middle of the first test.
    await opened.shop.connect();
  });
  beforeEach(() => t.db.access.add(OWNER, 'Owner'));
  after(async () => {
    t.app.close();
    await opened.shop.close();
  });

  t.send = (method, path, body, { token = tokenFor(OWNER), key } = {}) => {
    const sent = request(t.app)
      [method.toLowerCase()](`/api/3d-print-shop${path}`)
      .set('Authorization', `Bearer ${token}`);
    if (method !== 'GET' && key !== null) {
      sent.set('Idempotency-Key', key ?? randomUUID());
    }
    return body === undefined ? sent : sent.send(body);
  };
  /** The same, the way the tool on the owner's Mac asks. */
  t.byKey = (method, path, body, { shopKey, key } = {}) =>
    t.send(method, `/by-key${path}`, body, { token: shopKey, key });
  return t;
}
