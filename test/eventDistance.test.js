import { expect } from 'chai';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { app } from '../server.js';
import { ensureConnection } from './setup.js';
import User from '../models/UserModel.js';
import Club from '../models/ClubModel.js';
import Member from '../models/MemberModel.js';
import Event from '../models/EventModel.js';
import { parseDistanceKm } from '../utils/eventDistance.js';

// Spec 011 FR-007, FR-009, FR-010: a ride's optional distance.
const HOUR = 3600 * 1000;
const BAD_VALUE = 'Distance must be a number from 0 to 10000 km with at most one decimal place';

describe('parseDistanceKm (spec 011)', () => {
  it('treats empty values as no distance', () => {
    for (const v of [null, undefined, '']) {
      expect(parseDistanceKm(v)).to.deep.equal({ ok: true, value: null });
    }
  });

  it('accepts 0 to 10000 with at most one decimal place', () => {
    for (const v of [0, 85, 85.5, 10000, 0.1]) {
      expect(parseDistanceKm(v)).to.deep.equal({ ok: true, value: v });
    }
  });

  it('refuses negatives, two decimals, too large, strings and non-finite numbers', () => {
    for (const v of [-1, 12.25, 10000.1, '85', NaN, Infinity, true, {}]) {
      const r = parseDistanceKm(v);
      expect(r.ok, String(v)).to.equal(false);
      expect(r.message).to.equal(BAD_VALUE);
    }
  });
});

describe('Ride distance routes (spec 011)', () => {
  const tag = new mongoose.Types.ObjectId().toString().slice(-8);
  const clubId = new mongoose.Types.ObjectId();
  const users = {};
  const tokens = {};
  const created = [];

  const as = (who) => ({
    get: (p) => request(app).get(p).set('Authorization', `Bearer ${tokens[who]}`),
    post: (p, body) =>
      request(app).post(p).set('Authorization', `Bearer ${tokens[who]}`).send(body),
    patch: (p, body) =>
      request(app).patch(p).set('Authorization', `Bearer ${tokens[who]}`).send(body),
  });

  const seed = async (fields = {}) => {
    const ev = await Event.create({
      name: `ride-${tag}-${created.length}`,
      description: 'spec 011',
      scope: 'club',
      club: clubId,
      eventType: 'ride',
      createdBy: users.member._id,
      attendees: [users.member._id],
      attendeeCount: 1,
      startTime: new Date(Date.now() + 24 * HOUR),
      ...fields,
    });
    created.push(ev._id);
    return ev;
  };

  const createBody = (extra) => ({
    name: `created-${tag}`,
    description: 'spec 011 create',
    startTime: new Date(Date.now() + 48 * HOUR),
    eventType: 'ride',
    club: clubId,
    scope: 'club',
    ...extra,
  });

  before(async () => {
    await ensureConnection();
    for (const name of ['admin', 'member', 'outsider', 'platformAdmin']) {
      const isPlatformAdmin = name === 'platformAdmin';
      users[name] = await User.create({
        email: `${name}-${tag}@distance011.test`,
        username: `${name}-${tag}`,
        password: 'x',
        ...(isPlatformAdmin && { role: 'admin' }),
      });
      tokens[name] = jwt.sign(
        { _id: users[name]._id.toString(), ...(isPlatformAdmin && { role: 'admin' }) },
        process.env.JWT_SECRET
      );
    }
    // Spec 012: club events need an existing club.
    await Club.create({
      _id: clubId,
      clubName: `club-${tag}`,
      description: 'spec 011',
      createdBy: users.admin._id,
      geolocation: { latitude: 10.72, longitude: 122.56 },
    });
    await Member.create([
      { user: users.admin._id, club: clubId, roles: ['member', 'admin'] },
      { user: users.member._id, club: clubId, roles: ['member'] },
    ]);
  });

  after(async () => {
    const ids = Object.values(users).map((u) => u._id);
    await Event.deleteMany({ $or: [{ _id: { $in: created } }, { createdBy: { $in: ids } }] });
    await Member.deleteMany({ club: clubId });
    await Club.deleteMany({ _id: clubId });
    await User.deleteMany({ _id: { $in: ids } });
  });

  describe('POST /api/event/create', () => {
    it('stores a distance on a ride', async () => {
      const res = await as('admin').post('/api/event/create', createBody({ distanceKm: 85.5 }));
      expect(res.status).to.equal(201);
      created.push(res.body._id);
      expect((await Event.findById(res.body._id)).distanceKm).to.equal(85.5);
    });

    it('saves a ride without a distance', async () => {
      const res = await as('admin').post('/api/event/create', createBody({ distanceKm: '' }));
      expect(res.status).to.equal(201);
      created.push(res.body._id);
      expect((await Event.findById(res.body._id)).distanceKm).to.equal(undefined);
    });

    it('refuses a distance on a meeting', async () => {
      const res = await as('admin').post(
        '/api/event/create',
        createBody({ eventType: 'meeting', distanceKm: 5 })
      );
      expect(res.status).to.equal(400);
      expect(res.body.message).to.equal('Only ride events can have a distance');
    });

    it('refuses a bad distance', async () => {
      const res = await as('admin').post('/api/event/create', createBody({ distanceKm: -5 }));
      expect(res.status).to.equal(400);
      expect(res.body.message).to.equal(BAD_VALUE);
    });
  });

  describe('PATCH /api/event/:eventId/distance', () => {
    it('lets an admin of the club set and then clear it', async () => {
      const ev = await seed();
      const set = await as('admin').patch(`/api/event/${ev._id}/distance`, { distanceKm: 120 });
      expect(set.status).to.equal(200);
      expect(set.body).to.deep.equal({ _id: String(ev._id), distanceKm: 120 });

      const clear = await as('admin').patch(`/api/event/${ev._id}/distance`, { distanceKm: null });
      expect(clear.status).to.equal(200);
      expect(clear.body.distanceKm).to.equal(null);
      expect((await Event.findById(ev._id)).distanceKm ?? null).to.equal(null);
    });

    it('works after the ride has ended', async () => {
      const ev = await seed({ startTime: new Date(Date.now() - 30 * HOUR) });
      const res = await as('admin').patch(`/api/event/${ev._id}/distance`, { distanceKm: 42 });
      expect(res.status).to.equal(200);
    });

    it('refuses a member who is not an admin, even the creator', async () => {
      const ev = await seed();
      const res = await as('member').patch(`/api/event/${ev._id}/distance`, { distanceKm: 10 });
      expect(res.status).to.equal(403);
      expect(res.body.message).to.equal("Only club admins can change this ride's distance");
    });

    it('refuses a non-member and a platform admin who is not a club admin', async () => {
      const ev = await seed();
      for (const who of ['outsider', 'platformAdmin']) {
        const res = await as(who).patch(`/api/event/${ev._id}/distance`, { distanceKm: 10 });
        expect(res.status, who).to.equal(403);
      }
    });

    it('lets the creator of a global ride edit it, and no one else', async () => {
      const ev = await seed({ scope: 'global', club: undefined, isPrivate: false });
      const ok = await as('member').patch(`/api/event/${ev._id}/distance`, { distanceKm: 33.3 });
      expect(ok.status).to.equal(200);
      const no = await as('admin').patch(`/api/event/${ev._id}/distance`, { distanceKm: 1 });
      expect(no.status).to.equal(403);
      expect(no.body.message).to.equal("Only the event creator can change this ride's distance");
    });

    it('refuses a non-ride, a bad value and a missing field', async () => {
      const meeting = await seed({ eventType: 'meeting' });
      const r1 = await as('admin').patch(`/api/event/${meeting._id}/distance`, { distanceKm: 5 });
      expect(r1.status).to.equal(400);
      expect(r1.body.message).to.equal('Only ride events can have a distance');

      const ev = await seed();
      const r2 = await as('admin').patch(`/api/event/${ev._id}/distance`, { distanceKm: 12.25 });
      expect(r2.status).to.equal(400);
      expect(r2.body.message).to.equal(BAD_VALUE);
      const r3 = await as('admin').patch(`/api/event/${ev._id}/distance`, {});
      expect(r3.status).to.equal(400);
    });

    it('answers 404 for an unknown event and 400 for an invalid id', async () => {
      const r1 = await as('admin').patch(`/api/event/${new mongoose.Types.ObjectId()}/distance`, {
        distanceKm: 1,
      });
      expect(r1.status).to.equal(404);
      const r2 = await as('admin').patch('/api/event/not-an-id/distance', { distanceKm: 1 });
      expect(r2.status).to.equal(400);
      expect(r2.body.message).to.equal('Invalid event ID format');
    });
  });

  describe('GET /api/event/:eventId', () => {
    it('returns the distance and who may edit it', async () => {
      const ev = await seed({ distanceKm: 85.5 });
      const admin = await as('admin').get(`/api/event/${ev._id}`);
      expect(admin.body.distanceKm).to.equal(85.5);
      expect(admin.body.canEditDistance).to.equal(true);
      for (const who of ['member', 'outsider', 'platformAdmin']) {
        const res = await as(who).get(`/api/event/${ev._id}`);
        expect(res.body.canEditDistance, who).to.equal(false);
      }
      const meeting = await seed({ eventType: 'meeting' });
      const res = await as('admin').get(`/api/event/${meeting._id}`);
      expect(res.body.canEditDistance).to.equal(false);
    });
  });
});
