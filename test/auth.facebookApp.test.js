import { expect } from 'chai';
import axios from 'axios';
import request from 'supertest';
import sinon from 'sinon';
import { app } from '../server.js';
import User from '../models/UserModel.js';

// Spec 023, US3: a Facebook token is accepted only when it was made for this app.
describe('Facebook tokens must belong to this app', () => {
  const DEBUG_URL = 'https://graph.facebook.com/debug_token';
  const saved = {};
  let get;
  let logged;

  beforeEach(() => {
    for (const key of ['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET']) saved[key] = process.env[key];
    process.env.FACEBOOK_APP_ID = '111';
    process.env.FACEBOOK_APP_SECRET = 'app-secret';
    get = sinon.stub(axios, 'get');
    get.resolves({ data: { id: 'fb1', email: 'rider@example.com', first_name: 'A', last_name: 'B' } });
    logged = sinon.stub(console, 'error');
    sinon.stub(User, 'findOne').resolves({ _id: '507f1f77bcf86cd799439011', facebookId: 'fb1', toObject: () => ({ facebookId: 'fb1' }) });
    sinon.stub(User, 'facebookSignup').resolves({ _id: '507f1f77bcf86cd799439011', toObject: () => ({ facebookId: 'fb1' }) });
  });

  afterEach(() => {
    sinon.restore();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const facebookSays = (data) => get.withArgs(DEBUG_URL).resolves({ data: { data } });
  const good = { is_valid: true, app_id: '111', user_id: 'fb1' };

  for (const path of ['/api/auth/facebook', '/api/auth/facebook/register']) {
    const send = () => request(app).post(path).send({ accessToken: 'rider-token', username: 'rider' });
    const expectRefused = (res, status = 400) => {
      expect(res.status).to.equal(status);
      expect(res.body).to.not.have.property('token');
      expect(User.findOne.called || User.facebookSignup.called).to.equal(false);
    };

    describe(path, () => {
      it('accepts a token made for this app', async () => {
        facebookSays(good);

        const res = await send();

        expect(res.status).to.equal(200);
        expect(res.body.token).to.be.a('string');
        expect(get.withArgs(DEBUG_URL).firstCall.args[1].params).to.deep.equal({ input_token: 'rider-token', access_token: '111|app-secret' });
      });

      const refused = {
        'made for another app': { ...good, app_id: '222' },
        'that expired': { ...good, is_valid: false },
        'Facebook knows nothing about': undefined,
      };
      for (const [name, answer] of Object.entries(refused)) {
        it(`refuses a token ${name}`, async () => {
          facebookSays(answer);
          const res = await send();
          expectRefused(res);
          expect(res.body.message).to.equal('Invalid Facebook access token');
        });
      }

      it("says so when Facebook can't be reached", async () => {
        get.withArgs(DEBUG_URL).rejects(new Error('ETIMEDOUT'));
        const res = await send();
        expectRefused(res);
        expect(res.body.message).to.equal("Facebook can't be reached right now. Please try again, or sign in with your email.");
      });

      it('refuses everything when the app settings are missing', async () => {
        delete process.env.FACEBOOK_APP_SECRET;
        facebookSays(good);
        const res = await send();
        expectRefused(res);
        expect(res.body.message).to.equal("Facebook sign-in isn't available right now. Please sign in with your email.");
        expect(get.called).to.equal(false);
      });

      it('keeps the token and the app secret out of the logs', async () => {
        const failure = Object.assign(new Error('Request failed'), { config: { params: { access_token: '111|app-secret', input_token: 'rider-token' } } });
        get.withArgs(DEBUG_URL).rejects(failure);
        await send();
        const text = logged.args.flat().map((a) => (a instanceof Error ? `${a.stack} ${JSON.stringify(a)}` : JSON.stringify(a))).join();
        expect(text).to.not.include('app-secret');
        expect(text).to.not.include('rider-token');
      });
    });
  }
});
