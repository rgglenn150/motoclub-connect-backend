import { expect } from 'chai';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { app } from '../server.js';
import { ensureConnection } from './setup.js';
import User from '../models/UserModel.js';
import Club from '../models/ClubModel.js';
import Member from '../models/MemberModel.js';
import JoinRequest from '../models/JoinRequest.js';
import Event from '../models/EventModel.js';

const HOUR = 3600 * 1000;

// Spec 011: GET /api/user/me/stats and the club-delete cascade.
describe('Me-page stats (spec 011)', () => {
  const tag = new mongoose.Types.ObjectId().toString().slice(-8);
  const users = {};
  const tokens = {};
  const clubs = [];

  const stats = (who) =>
    request(app)
      .get('/api/user/me/stats')
      .set('Authorization', `Bearer ${tokens[who]}`);

  const makeClub = (name, createdBy) =>
    Club.create({
      clubName: `${name}-${tag}`,
      description: 'spec 011',
      createdBy,
      geolocation: { latitude: 10.72, longitude: 122.56 },
    });

  before(async () => {
    await ensureConnection();
    for (const name of ['rider', 'mixed', 'pending', 'other']) {
      users[name] = await User.create({
        email: `${name}-${tag}@stats011.test`,
        username: `${name}-${tag}`,
        password: 'x',
      });
      tokens[name] = jwt.sign(
        { _id: users[name]._id.toString() },
        process.env.JWT_SECRET
      );
    }
    for (let i = 0; i < 5; i++)
      clubs.push(await makeClub(`club${i}`, users.rider._id));
    await Member.create(
      clubs.map((c) => ({ user: users.rider._id, club: c._id }))
    );
    // Memberships left behind by clubs deleted directly in the database.
    await Member.create([
      { user: users.rider._id, club: new mongoose.Types.ObjectId() },
      { user: users.rider._id, club: new mongoose.Types.ObjectId() },
    ]);

    await Member.create([
      { user: users.mixed._id, club: clubs[0]._id, roles: ['member', 'admin'] },
      { user: users.mixed._id, club: clubs[1]._id },
      { user: users.mixed._id, club: clubs[2]._id },
    ]);
    await JoinRequest.create({
      user: users.pending._id,
      club: clubs[3]._id,
      status: 'pending',
    });
  });

  after(async () => {
    const ids = Object.values(users).map((u) => u._id);
    await Member.deleteMany({ user: { $in: ids } });
    await JoinRequest.deleteMany({ user: { $in: ids } });
    await Club.deleteMany({ clubName: new RegExp(`-${tag}$`) });
    await User.deleteMany({ _id: { $in: ids } });
  });

  describe('Clubs (US1)', () => {
    it('counts only clubs that still exist', async () => {
      const res = await stats('rider');
      expect(res.status).to.equal(200);
      expect(res.body.clubs).to.equal(5);
    });

    it('counts clubs where the rider is admin or member', async () => {
      const res = await stats('mixed');
      expect(res.body.clubs).to.equal(3);
    });

    it('does not count a pending join request', async () => {
      const res = await stats('pending');
      expect(res.body.clubs).to.equal(0);
    });

    it("never counts another rider's memberships", async () => {
      const res = await stats('other');
      expect(res.body.clubs).to.equal(0);
    });

    it('requires a token', async () => {
      const res = await request(app).get('/api/user/me/stats');
      expect(res.status).to.equal(401);
    });
  });

  describe('Rides (US2)', () => {
    let rideRider;
    let token;
    const eventIds = [];

    const at = (h) => new Date(Date.now() + h * HOUR);
    const ride = async (name, times, extra = {}) => {
      const ev = await Event.create({
        name: `${name}-${tag}`,
        description: 'spec 011',
        scope: 'club',
        club: clubs[0]._id,
        eventType: 'ride',
        createdBy: users.rider._id,
        attendees: [users.rider._id, rideRider._id],
        attendeeCount: 2,
        ...times,
        ...extra,
      });
      eventIds.push(ev._id);
      return ev;
    };

    before(async () => {
      rideRider = await User.create({
        email: `ridecount-${tag}@stats011.test`,
        username: `ridecount-${tag}`,
        password: 'x',
      });
      users.rideRider = rideRider;
      token = jwt.sign(
        { _id: rideRider._id.toString() },
        process.env.JWT_SECRET
      );

      await ride('ended', { startTime: at(-30), endTime: at(-26) });
      await ride('startedNoEnd', { startTime: at(-2) });
      await ride(
        'deletedClub',
        { startTime: at(-50), endTime: at(-48) },
        {
          club: new mongoose.Types.ObjectId(),
        }
      );
      await ride('upcoming', { startTime: at(20) });
      await ride('inProgress', { startTime: at(-1), endTime: at(2) });
      await ride(
        'left',
        { startTime: at(-30), endTime: at(-26) },
        {
          attendees: [users.rider._id],
          attendeeCount: 1,
        }
      );
      await ride(
        'meeting',
        { startTime: at(-30), endTime: at(-26) },
        { eventType: 'meeting' }
      );
    });

    after(async () => {
      await Event.deleteMany({ _id: { $in: eventIds } });
    });

    it('counts only ended ride events the rider attends', async () => {
      const res = await request(app)
        .get('/api/user/me/stats')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).to.equal(200);
      // ended, startedNoEnd, deletedClub. Not: upcoming, inProgress, left, meeting.
      expect(res.body.rides).to.equal(3);
    });
  });

  describe('KM Ridden (US4)', () => {
    const eventIds = [];
    const riders = {};

    const at = (h) => new Date(Date.now() + h * HOUR);
    const ride = async (
      who,
      km,
      times = { startTime: at(-30), endTime: at(-26) }
    ) => {
      const ev = await Event.create({
        name: `km-${tag}-${eventIds.length}`,
        description: 'spec 011',
        scope: 'club',
        club: clubs[0]._id,
        eventType: 'ride',
        createdBy: riders[who]._id,
        attendees: [riders[who]._id],
        attendeeCount: 1,
        ...(km !== undefined && { distanceKm: km }),
        ...times,
      });
      eventIds.push(ev._id);
      return ev;
    };
    const statsOf = (who) =>
      request(app)
        .get('/api/user/me/stats')
        .set(
          'Authorization',
          `Bearer ${jwt.sign({ _id: riders[who]._id.toString() }, process.env.JWT_SECRET)}`
        );

    before(async () => {
      for (const name of [
        'sum',
        'none',
        'mixed',
        'zero',
        'decimal',
        'float',
        'upcoming',
        'changed',
      ]) {
        riders[name] = await User.create({
          email: `km-${name}-${tag}@stats011.test`,
          username: `km-${name}-${tag}`,
          password: 'x',
        });
        users[`km-${name}`] = riders[name];
      }
      await ride('sum', 85);
      await ride('sum', 120);
      await ride('none', undefined);
      await ride('mixed', 85);
      await ride('mixed', undefined);
      await ride('zero', 0);
      await ride('zero', 0);
      await ride('decimal', 85.5);
      await ride('decimal', 120);
      await ride('float', 0.1);
      await ride('float', 0.2);
      await ride('upcoming', 50);
      await ride('upcoming', 300, { startTime: at(20) });
    });

    after(async () => {
      await Event.deleteMany({ _id: { $in: eventIds } });
    });

    it('sums the distances of the counted rides', async () => {
      const res = await statsOf('sum');
      expect(res.body).to.include({ rides: 2, kmRidden: 205 });
    });

    it('is null when none of the rides has a distance', async () => {
      const res = await statsOf('none');
      expect(res.body.rides).to.equal(1);
      expect(res.body.kmRidden).to.equal(null);
    });

    it('counts a ride without a distance as a ride with 0 km', async () => {
      const res = await statsOf('mixed');
      expect(res.body).to.include({ rides: 2, kmRidden: 85 });
    });

    it('is 0, not null, when every distance is 0', async () => {
      const res = await statsOf('zero');
      expect(res.body.kmRidden).to.equal(0);
    });

    it('keeps one decimal place', async () => {
      expect((await statsOf('decimal')).body.kmRidden).to.equal(205.5);
      expect((await statsOf('float')).body.kmRidden).to.equal(0.3);
    });

    it('leaves out rides that have not ended', async () => {
      const res = await statsOf('upcoming');
      expect(res.body).to.include({ rides: 1, kmRidden: 50 });
    });

    it('reflects a distance changed after the ride', async () => {
      const ev = await ride('changed', 40);
      expect((await statsOf('changed')).body.kmRidden).to.equal(40);
      await Event.updateOne({ _id: ev._id }, { distanceKm: 60 });
      expect((await statsOf('changed')).body.kmRidden).to.equal(60);
    });
  });

  describe('Club delete cascade (FR-002)', () => {
    let doomedA;
    let doomedB;
    let keeper;

    beforeEach(async () => {
      doomedA = await makeClub(`doomedA${Date.now()}`, users.other._id);
      doomedB = await makeClub(`doomedB${Date.now()}`, users.other._id);
      keeper = await makeClub(`keeper${Date.now()}`, users.other._id);
      await Member.create([
        { user: users.other._id, club: doomedA._id },
        { user: users.pending._id, club: doomedA._id },
        { user: users.other._id, club: doomedB._id },
        { user: users.other._id, club: keeper._id },
      ]);
    });

    afterEach(async () => {
      await Member.deleteMany({
        club: { $in: [doomedA._id, doomedB._id, keeper._id] },
      });
      await Club.deleteMany({
        _id: { $in: [doomedA._id, doomedB._id, keeper._id] },
      });
    });

    it('findOneAndDelete removes the club memberships and no others', async () => {
      await Club.findOneAndDelete({ _id: doomedA._id });
      expect(await Member.countDocuments({ club: doomedA._id })).to.equal(0);
      expect(await Member.countDocuments({ club: keeper._id })).to.equal(1);
      expect(await Member.countDocuments({ club: doomedB._id })).to.equal(1);
    });

    it('document deleteOne removes the club memberships', async () => {
      await doomedB.deleteOne();
      expect(await Member.countDocuments({ club: doomedB._id })).to.equal(0);
      expect(await Member.countDocuments({ club: keeper._id })).to.equal(1);
    });
  });
});
