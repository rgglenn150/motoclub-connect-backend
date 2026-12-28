import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import request from 'supertest';
import { createShop } from '../app.js';
import { mountShop } from '../mount.js';
import { expect } from './expect.js';
import { around, OWNER, settled, temporaryShop, tokenFor } from './http.js';

const ask = (app, path = '/me') =>
  request(app)
    .get(`/api/3d-print-shop${path}`)
    .set('Authorization', `Bearer ${tokenFor(OWNER)}`);
const motoclubAnswers = async (app) =>
  expect((await request(app).get('/api/wakeup')).body.message).toBe('awake');

// Silences the expected error messages of this file.
const { error } = console;
before(() => (console.error = () => {}));
after(() => (console.error = error));

describe('motoclub keeps answering (FR-026)', () => {
  const broken = {
    'the shop has no settings': [''],
    'the shop fails to load': [
      'x',
      async () => {
        throw new SyntaxError('broken file');
      },
    ],
    'the shop fails to start': [
      'x',
      async () => ({
        createShop() {
          throw new Error('broken start');
        },
      }),
    ],
    'the database address is wrong': ['not-an-address'],
  };
  for (const [name, args] of Object.entries(broken)) {
    it(`when ${name}`, async () => {
      const app = around(mountShop(...args));
      await settled();
      const { status, body } = await ask(app);
      expect([status, body.error]).toEqual([503, 'unavailable']);
      await motoclubAnswers(app);
    });
  }
  it('when the shop throws', async () => {
    const app = around(
      mountShop('x', async () => ({
        createShop: () => ({
          handler() {
            throw new Error('broken');
          },
        }),
      }))
    );
    await settled();
    expect((await ask(app)).status).toBe(500);
    await motoclubAnswers(app);
  });
  it("when the shop's database can't be reached", async () => {
    let opened;
    const uri = 'mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=300';
    const app = around(
      mountShop(uri, async () => ({
        createShop: (address) => (opened = createShop(address)),
      }))
    );
    await settled();
    const waiting = ask(app).then((answer) => answer);
    await motoclubAnswers(app); // while the shop is still trying
    const { status, body } = await waiting;
    expect([status, body.error]).toEqual([503, 'unavailable']);
    await opened.shop.close();
  });
});

describe('a fault in one request', () => {
  const t = temporaryShop();
  it('answers "failed", saves nothing, and the next request works', async () => {
    const spool = {
      material: 'PLA',
      color: 'Green',
      brand: null,
      price: 1,
      netWeight: 100,
    };
    await t.raw.command({
      collMod: 'stock_movements',
      validator: { spoolId: 0 },
    });
    const { status, body } = await t.send('POST', '/filament', spool);
    expect([status, body.error]).toEqual([500, 'failed']);
    expect(await t.all('spools')).toEqual([]);
    await t.raw.command({ collMod: 'stock_movements', validator: {} });
    expect((await t.send('POST', '/filament', spool)).status).toBe(200);
    await motoclubAnswers(t.app);
  });
});

describe('the two are kept apart (FR-025)', () => {
  const read = (folder) =>
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith('.js'))
      .map((f) => {
        const path = `${f.path ?? f.parentPath}/${f.name}`;
        return [path, readFileSync(path, 'utf8')];
      });
  it('motoclub mentions the shop in server.js only, on its one line', () => {
    const folders = ['controllers', 'middlewares', 'models', 'routes', 'utils'];
    const files = folders.flatMap(read);
    assert.ok(files.length > 20);
    expect(
      files.filter(([, text]) => /shop\/|3d-print-shop/i.test(text))
    ).toEqual([]);
    const server = readFileSync('server.js', 'utf8');
    expect(server.match(/mountShop\(/g)).toHaveLength(1);
  });
  it("the shop uses only motoclub's sign-in check", () => {
    const outside = read('shop')
      .filter(([path]) => !path.startsWith('shop/test'))
      .flatMap(
        ([, text]) =>
          text.match(
            /from '\.\.\/(\.\.\/)?(middlewares|controllers|models|routes|utils)[^']*'/g
          ) ?? []
      );
    expect(outside).toEqual(["from '../middlewares/authMiddleware.js'"]);
  });
});
