import { expect } from 'chai';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import sinon from 'sinon';
import request from 'supertest';
import { app } from '../server.js';
import User from '../models/UserModel.js';

// Logs are kept by Docker, so they must not carry riders' personal details.
describe('Personal details stay out of the logs', () => {
  const EMAIL = 'private.rider@example.com';
  let hash;
  let logged;

  before(async () => {
    hash = await bcrypt.hash('right-password', 4);
  });

  beforeEach(() => {
    logged = sinon.stub(console, 'log');
  });

  afterEach(() => sinon.restore());

  const logText = () => {
    const text = JSON.stringify(logged.args);
    logged.restore();
    return text;
  };

  for (const password of ['right-password', 'wrong-password']) {
    it(`logs neither the email nor the password hash (${password})`, async () => {
      const user = {
        _id: '507f1f77bcf86cd799439011',
        email: EMAIL,
        password: hash,
      };
      sinon
        .stub(User, 'findOne')
        .resolves({ ...user, toObject: () => ({ ...user }) });

      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: EMAIL, password });

      const text = logText();
      expect(res.status).to.equal(password === 'right-password' ? 200 : 400);
      expect(text).to.not.include(EMAIL);
      expect(text).to.not.include(hash);
    });
  }

  it('does not log what was typed into a new event', async () => {
    const token = jwt.sign(
      { _id: '507f1f77bcf86cd799439011' },
      process.env.JWT_SECRET
    );

    const res = await request(app)
      .post('/api/event/create')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Ride', description: 'meet at my house', club: 'nope' });

    const text = logText();
    expect(res.status).to.equal(400);
    expect(text).to.not.include('meet at my house');
  });

  it('hides the address in an email availability check', async () => {
    await request(app).get(`/api/user/check-email/${EMAIL}`);

    const text = logText();
    expect(text).to.include('/check-email/[hidden]');
    expect(text).to.not.include(EMAIL);
  });
});
