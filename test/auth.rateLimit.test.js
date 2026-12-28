import { expect } from 'chai';
import bcrypt from 'bcrypt';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { app } from '../server.js';
import User from '../models/UserModel.js';
import { createLoginLimits, LOGIN_LIMIT_MESSAGE, loginClientKey } from '../middlewares/rateLimit.js';

// Spec 023, US2: guessing passwords is limited per account and per address.
describe('Sign-in limits', () => {
  const RIDER = 'rider@example.com';
  let clock;

  // Answers like the real route: 200 for "right", 500 for "broken", else 400.
  const tiny = () => {
    const server = express();
    server.set('trust proxy', 1);
    server.use(express.json());
    server.post('/login', ...createLoginLimits(), (req, res) => {
      const status = { right: 200, broken: 500 }[req.body.password] ?? 400;
      res.status(status).json({ message: 'answer' });
    });
    return server;
  };
  const attempt = (server, { email = RIDER, password = 'wrong', from = '198.51.100.1' } = {}) =>
    request(server).post('/login').set('X-Forwarded-For', from).send({ email, password });
  const fail = async (server, times, options = () => ({})) => {
    for (let i = 0; i < times; i += 1) {
      const res = await attempt(server, options(i));
      expect(res.status).to.equal(400);
    }
  };

  afterEach(() => {
    clock?.restore();
    clock = undefined;
    sinon.restore();
  });

  it('refuses the 11th try for one account from anywhere, even with the right password', async () => {
    const server = tiny();
    await fail(server, 10, (i) => ({ from: `198.51.100.${i + 1}` }));

    const res = await attempt(server, { password: 'right', from: '203.0.113.9' });

    expect(res.status).to.equal(429);
    expect(res.body).to.deep.equal({ message: LOGIN_LIMIT_MESSAGE });
  });

  it('counts capitals and spaces in the email as the same account', async () => {
    const server = tiny();
    const spellings = [RIDER, 'Rider@Example.com', ` ${RIDER} `];
    await fail(server, 10, (i) => ({ email: spellings[i % 3], from: `198.51.100.${i + 1}` }));

    expect((await attempt(server, { from: '203.0.113.9' })).status).to.equal(429);
  });

  it('refuses the 11th try from one address for any account', async () => {
    const server = tiny();
    await fail(server, 10, (i) => ({ email: `rider${i}@example.com` }));

    expect((await attempt(server, { email: 'someone@example.com', password: 'right' })).status).to.equal(429);
    expect((await attempt(server, { email: 'someone@example.com', password: 'right', from: '203.0.113.9' })).status).to.equal(200);
  });

  it('does not count successes or server errors', async () => {
    const server = tiny();
    for (let i = 0; i < 12; i += 1) {
      expect((await attempt(server, { password: 'right' })).status).to.equal(200);
      expect((await attempt(server, { password: 'broken' })).status).to.equal(500);
    }
    await fail(server, 10);
    expect((await attempt(server)).status).to.equal(429);
  });

  it('counts tries without a usable email per address only', async () => {
    const server = tiny();
    await fail(server, 10, (i) => ({ email: { a: 1 }, from: `198.51.100.${i + 1}` }));

    expect((await attempt(server, { email: '', from: '203.0.113.9' })).status).to.equal(400);
  });

  it('allows tries again after 15 minutes', async () => {
    clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setInterval', 'clearInterval'] });
    const server = tiny();
    await fail(server, 10);
    expect((await attempt(server)).status).to.equal(429);

    clock.tick(15 * 60 * 1000 + 1000);

    expect((await attempt(server, { password: 'right' })).status).to.equal(200);
  });

  // Spec 024: people signing in on pspipes.net all arrive from that site's server.
  describe('with an address forwarded by the site', () => {
    const SECRET = 'a-secret-of-at-least-32-characters';
    const before = process.env.SITE_PROXY_SECRET;
    beforeEach(() => {
      process.env.SITE_PROXY_SECRET = SECRET;
    });
    afterEach(() => {
      if (before === undefined) delete process.env.SITE_PROXY_SECRET;
      else process.env.SITE_PROXY_SECRET = before;
    });
    const forwarded = (server, visitor, secret, i = 0) => {
      const sent = attempt(server, { email: `rider${i}@example.com`, from: '192.0.2.1' }).set('X-Site-Client-IP', visitor);
      return secret === undefined ? sent : sent.set('X-Site-Proxy-Secret', secret);
    };

    it('limits each visitor on their own', async () => {
      const server = tiny();
      for (let i = 0; i < 10; i += 1) {
        expect((await forwarded(server, '203.0.113.1', SECRET, i)).status).to.equal(400);
      }

      expect((await forwarded(server, '203.0.113.1', SECRET, 10)).status).to.equal(429);
      expect((await forwarded(server, '203.0.113.2', SECRET, 11)).status).to.equal(400);
    });

    for (const [name, secret] of [['no secret', undefined], ['a wrong secret', 'x'.repeat(SECRET.length)]]) {
      it(`ignores a made-up address with ${name}`, async () => {
        const server = tiny();
        for (let i = 0; i < 10; i += 1) {
          expect((await forwarded(server, `203.0.113.${i + 1}`, secret, i)).status).to.equal(400);
        }

        expect((await forwarded(server, '203.0.113.99', secret, 10)).status).to.equal(429);
      });
    }

    it('trusts nothing when the server has no secret, a short one, or no valid address', () => {
      const req = (address, secret) => ({
        ip: '192.0.2.1',
        get: (name) => ({ 'x-site-client-ip': address, 'x-site-proxy-secret': secret })[name],
      });
      expect(loginClientKey(req('203.0.113.1', SECRET), SECRET)).to.equal('203.0.113.1');
      expect(loginClientKey(req('203.0.113.1', ''), '')).to.equal('192.0.2.1');
      expect(loginClientKey(req('203.0.113.1', 'short'), 'short')).to.equal('192.0.2.1');
      expect(loginClientKey(req('anything', SECRET), SECRET)).to.equal('192.0.2.1');
      expect(loginClientKey(req(undefined, SECRET), SECRET)).to.equal('192.0.2.1');
    });
  });

  // The real route: an account that exists and one that doesn't look the same.
  for (const exists of [true, false]) {
    it(`limits the real sign-in the same way when the account ${exists ? 'exists' : "doesn't exist"}`, async () => {
      const email = `${exists ? 'known' : 'unknown'}.limit@example.com`;
      const password = await bcrypt.hash('right-password', 4);
      sinon.stub(User, 'findOne').resolves(exists ? { email, password } : null);
      const from = exists ? '198.51.100.201' : '198.51.100.202';
      const answers = [];
      for (let i = 0; i < 11; i += 1) {
        const res = await request(app).post('/api/auth/login').set('X-Forwarded-For', from).send({ email, password: 'wrong' });
        answers.push([res.status, res.body]);
      }

      expect(answers.slice(0, 10)).to.deep.equal(Array(10).fill([400, { message: 'Invalid email or password' }]));
      expect(answers[10]).to.deep.equal([429, { message: LOGIN_LIMIT_MESSAGE }]);
    });
  }
});
