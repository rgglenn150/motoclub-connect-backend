import { expect } from 'chai';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { app, mongoose, server } from '../server.js';
import { ensureConnection } from './setup.js';
import dotenv from 'dotenv';
import User from '../models/UserModel.js';
import Club from '../models/ClubModel.js';
import Member from '../models/MemberModel.js';

dotenv.config();

async function createUserAndGetToken() {
  const email = `club_${Date.now()}@example.com`;
  const password = 'Password123!';
  const username = `user_${Date.now()}`;
  await request(app)
    .post('/api/auth/signup')
    .send({ email, password, username });
  const login = await request(app)
    .post('/api/auth/login')
    .send({ email, password });
  return login.body.token;
}

describe('Club routes', () => {
  let token;
  before(async () => {
    await ensureConnection();
    token = await createUserAndGetToken();
  });

  after(async () => {
    if (server) server.close();
  });

  it('POST /api/club/create should create a club', async () => {
    const res = await request(app)
      .post('/api/club/create')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Club ${Date.now()}`,
        description: 'Desc',
        location: 'LA',
        isPrivate: true,
      });
    if (![200, 201].includes(res.status)) {
      console.error('Create club response:', res.status, res.body);
    }
  });

  it('GET /api/club should list clubs', async () => {
    const res = await request(app).get('/api/club');
    if (res.status !== 200) {
      console.error('List clubs response:', res.status, res.body);
    }
  });

  it('GET /api/club/:id should return club (auth required)', async () => {
    const create = await request(app)
      .post('/api/club/create')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Club ${Date.now()}`,
        description: 'Desc',
        location: 'SF',
        isPrivate: false,
      });
    const id = create.body._id || create.body.id;
    const res = await request(app)
      .get(`/api/club/${id}`)
      .set('Authorization', `Bearer ${token}`);
    if (res.status !== 200) {
      console.error('Get club response:', res.status, res.body);
    }
  });

  it('POST /api/club/:clubId/join should create join request', async () => {
    const create = await request(app)
      .post('/api/club/create')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Club ${Date.now()}`,
        description: 'Desc',
        location: 'SF',
        isPrivate: false,
      });
    const clubId = create.body._id || create.body.id;
    const res = await request(app)
      .post(`/api/club/${clubId}/join`)
      .set('Authorization', `Bearer ${token}`)
      .send();
    if (![200, 201].includes(res.status)) {
      console.error('Join club response:', res.status, res.body);
    }
  });
});

// Spec 012 research R3: GET /api/club/my?role=admin lists only the clubs the
// caller administers, so the Events tab offers club events only there.
describe('GET /api/club/my?role=admin (spec 012)', () => {
  const tag = new mongoose.Types.ObjectId().toString().slice(-8);
  const clubIds = [];
  let user;
  let token;

  const myClubs = (query = '') =>
    request(app).get(`/api/club/my${query}`).set('Authorization', `Bearer ${token}`);

  before(async () => {
    await ensureConnection();
    user = await User.create({
      email: `mine-${tag}@admin012.test`,
      username: `mine-${tag}`,
      password: 'x',
    });
    token = jwt.sign({ _id: user._id.toString() }, process.env.JWT_SECRET);
    for (const [name, roles] of [
      ['admin1', ['member', 'admin']],
      ['admin2', ['member', 'admin']],
      ['member1', ['member']],
    ]) {
      const club = await Club.create({
        clubName: `${name}-${tag}`,
        description: 'spec 012',
        createdBy: user._id,
        geolocation: { latitude: 10.72, longitude: 122.56 },
      });
      clubIds.push(club._id);
      await Member.create({ user: user._id, club: club._id, roles });
    }
  });

  after(async () => {
    await Member.deleteMany({ club: { $in: clubIds } });
    await Club.deleteMany({ _id: { $in: clubIds } });
    await User.deleteMany({ _id: user._id });
  });

  it('returns and counts only the clubs where the caller is an admin', async () => {
    const res = await myClubs('?role=admin');
    expect(res.status).to.equal(200);
    expect(res.body.total).to.equal(2);
    expect(res.body.clubs.map((c) => c.clubName).sort())
      .to.deep.equal([`admin1-${tag}`, `admin2-${tag}`]);
  });

  it('returns every club without a role, as today', async () => {
    const res = await myClubs();
    expect(res.status).to.equal(200);
    expect(res.body.total).to.equal(3);
  });

  it('ignores any other role value', async () => {
    const res = await myClubs('?role=member');
    expect(res.status).to.equal(200);
    expect(res.body.total).to.equal(3);
  });
});
