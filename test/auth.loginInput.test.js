import { expect } from 'chai';
import sinon from 'sinon';
import request from 'supertest';
import { app } from '../server.js';
import User from '../models/UserModel.js';

describe('POST /api/auth/login input', () => {
  let findOne;

  beforeEach(() => {
    findOne = sinon.stub(User, 'findOne').resolves(null);
  });

  afterEach(() => sinon.restore());

  const login = (body) => request(app).post('/api/auth/login').send(body);

  const invalid = {
    'an empty body': {},
    'no password': { email: 'rider@example.com' },
    'no email': { password: 'secret' },
    'an email that is not text': { email: { a: 1 }, password: 'secret' },
    'a password that is not text': { email: 'rider@example.com', password: 1 },
  };

  for (const [name, body] of Object.entries(invalid)) {
    it(`answers 400 to ${name}, without a lookup`, async () => {
      const res = await login(body);

      expect(res.status).to.equal(400);
      expect(res.body).to.deep.equal({ message: 'Invalid email or password' });
      expect(findOne.called).to.equal(false);
    });
  }

  it('answers 500 when the lookup fails', async () => {
    findOne.rejects(new Error('database is away'));
    sinon.stub(console, 'error');

    const res = await login({ email: 'rider@example.com', password: 'secret' });

    expect(res.status).to.equal(500);
    expect(res.body).to.deep.equal({ message: 'Server Error' });
  });
});
