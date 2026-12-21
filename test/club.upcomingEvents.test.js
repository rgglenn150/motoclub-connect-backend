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

// Spec 021: GET /api/club and /api/club/my return each club's upcoming event
// count. Times are hours relative to when the suite seeds.
const HOUR = 3600 * 1000;

describe('Upcoming event counts on club lists (spec 021)', () => {
  const tag = new mongoose.Types.ObjectId().toString().slice(-8);
  let admin;
  let member;
  let token;
  const clubs = {};

  const list = (query) => request(app).get(`/api/club?search=${tag}&${query || ''}`);
  const myList = (query) =>
    request(app)
      .get(`/api/club/my?search=${tag}&${query || ''}`)
      .set('Authorization', `Bearer ${token}`);
  const counts = (res) =>
    Object.fromEntries(res.body.clubs.map((c) => [c.clubName.replace(`-${tag}`, ''), c.upcomingEventCount]));

  before(async () => {
    await ensureConnection();
    [admin, member] = await Promise.all(
      ['admin', 'member'].map((name) =>
        User.create({ email: `${name}-${tag}@clubs021.test`, username: `${name}-${tag}`, password: 'x' })
      )
    );
    token = jwt.sign({ _id: member._id.toString() }, process.env.JWT_SECRET);

    // Default sort is most members first: active (2), other (1), quiet (0)
    const club = (name, members) =>
      Club.create({
        clubName: `${name}-${tag}`,
        description: 'spec 021',
        createdBy: admin._id,
        members,
        geolocation: { latitude: 10.72, longitude: 122.56 },
      });
    clubs.active = await club('active', [admin._id, member._id]);
    clubs.other = await club('other', [admin._id]);
    clubs.quiet = await club('quiet', []);
    await Member.create([
      { user: admin._id, club: clubs.active._id, roles: ['member', 'admin'] },
      { user: member._id, club: clubs.active._id, roles: ['member'] },
      { user: admin._id, club: clubs.other._id, roles: ['member', 'admin'] },
      { user: member._id, club: clubs.quiet._id, roles: ['member'] },
    ]);

    const now = Date.now();
    const at = (h) => new Date(now + h * HOUR);
    const event = (clubDoc, name, times, extra = {}) => ({
      name: `${name}-${tag}`,
      description: 'spec 021',
      club: clubDoc._id,
      createdBy: admin._id,
      ...times,
      ...extra,
    });
    await Event.insertMany([
      event(clubs.active, 'publicNextWeek', { startTime: at(7 * 24) }, { isPrivate: false }),
      event(clubs.active, 'privateNextMonth', { startTime: at(30 * 24) }, { isPrivate: true }),
      event(clubs.active, 'inProgress', { startTime: at(-1), endTime: at(1) }),
      event(clubs.active, 'pastRide', { startTime: at(-30), endTime: at(-26) }),
      event(clubs.active, 'startedNoEnd', { startTime: at(-0.1) }),
      event(clubs.active, 'badEnd', { startTime: at(-3), endTime: at(-5) }),
      event(clubs.other, 'otherRide', { startTime: at(5) }),
    ]);
    // A global event belongs to no club
    await Event.create({
      name: `global-${tag}`,
      description: 'spec 021',
      scope: 'global',
      createdBy: admin._id,
      startTime: at(10),
      isPrivate: false,
    });
  });

  after(async () => {
    const clubIds = Object.values(clubs).map((c) => c._id);
    await Promise.all([
      Event.deleteMany({ name: new RegExp(`-${tag}$`) }),
      Member.deleteMany({ club: { $in: clubIds } }),
      Club.deleteMany({ _id: { $in: clubIds } }),
      User.deleteMany({ _id: { $in: [admin._id, member._id] } }),
    ]);
  });

  describe('All Clubs', () => {
    it('counts upcoming events, Private and in-progress ones included', async () => {
      const res = await list();
      expect(res.status).to.equal(200);
      expect(counts(res)).to.deep.equal({ active: 3, other: 1, quiet: 0 });
    });

    it('keeps the real member counts and the default order', async () => {
      const res = await list();
      expect(res.body.clubs.map((c) => [c.clubName.replace(`-${tag}`, ''), c.memberCount])).to.deep.equal([
        ['active', 2],
        ['other', 1],
        ['quiet', 0],
      ]);
    });

    it('counts correctly on later pages and with other sorts', async () => {
      const page2 = await list('limit=1&page=2');
      expect(counts(page2)).to.deep.equal({ other: 1 });

      const byName = await list('sort=name');
      expect(byName.body.clubs.map((c) => c.upcomingEventCount)).to.deep.equal([3, 1, 0]);
    });

    it('returns only the number, with no event details', async () => {
      const res = await list();
      const active = res.body.clubs.find((c) => c.clubName === `active-${tag}`);
      expect(active).to.not.have.any.keys('events', 'upcomingEvents');
      expect(JSON.stringify(res.body)).to.not.include(`privateNextMonth-${tag}`);
    });
  });

  describe('My Clubs', () => {
    it('counts the same way for the clubs the rider belongs to', async () => {
      const res = await myList();
      expect(res.status).to.equal(200);
      expect(counts(res)).to.deep.equal({ active: 3, quiet: 0 });
    });
  });
});
