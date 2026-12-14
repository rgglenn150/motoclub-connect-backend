import { expect } from 'chai';
import sinon from 'sinon';
import sharp from 'sharp';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { app } from '../server.js';
import { ensureConnection } from './setup.js';
import cloudinary from '../utils/cloudinary.js';
import User from '../models/UserModel.js';
import Club from '../models/ClubModel.js';
import Member from '../models/MemberModel.js';
import Event from '../models/EventModel.js';

// Spec 012: only club admins create and manage club events. Platform admin
// gets no shortcut (constitution VI).
const HOUR = 3600 * 1000;
const NOT_ADMIN_CREATE = 'Only club admins can create club events';

describe('Club events are managed by club admins only (spec 012)', () => {
  const tag = new mongoose.Types.ObjectId().toString().slice(-8);
  const users = {};
  const tokens = {};
  const clubs = {};

  const auth = (who) => ({ Authorization: `Bearer ${tokens[who]}` });
  const as = (who) => ({
    get: (p) => request(app).get(p).set(auth(who)),
    post: (p, body = {}) => request(app).post(p).set(auth(who)).send(body),
    delete: (p) => request(app).delete(p).set(auth(who)),
  });

  // The body the create-event page sends for a club event; both the club
  // page and the Events tab open that page (plan risk F1).
  const clubEventBody = (club, fields = {}) => ({
    name: `event-${tag}`,
    description: 'spec 012',
    startTime: new Date(Date.now() + 48 * HOUR).toISOString(),
    location: 'Iloilo',
    eventType: 'ride',
    isPrivate: false,
    scope: 'club',
    club: String(club),
    ...fields,
  });

  const seedEvent = (fields = {}) =>
    Event.create({
      name: `seeded-${tag}`,
      description: 'spec 012',
      scope: 'club',
      club: clubs.a._id,
      eventType: 'ride',
      createdBy: users.bob._id,
      attendees: [users.bob._id],
      attendeeCount: 1,
      startTime: new Date(Date.now() + 24 * HOUR),
      ...fields,
    });

  const eventCount = () =>
    Event.countDocuments({ createdBy: { $in: Object.values(users).map((u) => u._id) } });

  before(async () => {
    await ensureConnection();
    for (const name of ['alice', 'bob', 'dana', 'olive', 'platformAdmin']) {
      users[name] = await User.create({
        email: `${name}-${tag}@admin012.test`,
        username: `${name}-${tag}`,
        password: 'x',
        ...(name === 'platformAdmin' && { role: 'admin' }),
      });
      tokens[name] = jwt.sign(
        { _id: users[name]._id.toString(), ...(name === 'platformAdmin' && { role: 'admin' }) },
        process.env.JWT_SECRET
      );
    }
    for (const [key, owner] of [
      ['a', users.alice],
      ['b', users.dana],
    ]) {
      clubs[key] = await Club.create({
        clubName: `riders-${key}-${tag}`,
        description: 'spec 012',
        createdBy: owner._id,
        geolocation: { latitude: 10.72, longitude: 122.56 },
      });
    }
    await Member.create([
      { user: users.alice._id, club: clubs.a._id, roles: ['member', 'admin'] },
      { user: users.bob._id, club: clubs.a._id, roles: ['member'] },
      { user: users.dana._id, club: clubs.b._id, roles: ['member', 'admin'] },
    ]);
  });

  after(async () => {
    const ids = Object.values(users).map((u) => u._id);
    await Event.deleteMany({ createdBy: { $in: ids } });
    await Member.deleteMany({ club: { $in: Object.values(clubs).map((c) => c._id) } });
    await Club.deleteMany({ _id: { $in: Object.values(clubs).map((c) => c._id) } });
    await User.deleteMany({ _id: { $in: ids } });
  });

  describe('POST /api/event/create (Story 1)', () => {
    it('lets an admin of the club create a club event', async () => {
      const res = await as('alice').post('/api/event/create', clubEventBody(clubs.a._id));
      expect(res.status).to.equal(201);
      expect(String(res.body.club)).to.equal(String(clubs.a._id));
    });

    for (const [who, label] of [
      ['bob', 'a plain member'],
      ['olive', 'someone outside the club'],
      ['dana', 'an admin of another club'],
      ['platformAdmin', 'a platform admin who is not a club admin'],
    ]) {
      it(`refuses ${label} and saves nothing`, async () => {
        const before = await eventCount();
        const res = await as(who).post('/api/event/create', clubEventBody(clubs.a._id));
        expect(res.status).to.equal(403);
        expect(res.body.message).to.equal(NOT_ADMIN_CREATE);
        expect(await eventCount()).to.equal(before);
      });
    }

    it('refuses a club event with no club', async () => {
      const before = await eventCount();
      const body = clubEventBody(clubs.a._id);
      delete body.club;
      const res = await as('alice').post('/api/event/create', body);
      expect(res.status).to.equal(400);
      expect(res.body.message).to.equal('A club event needs a valid club');
      expect(await eventCount()).to.equal(before);
    });

    it('refuses a club event whose club is not a valid id', async () => {
      const res = await as('alice').post('/api/event/create', clubEventBody('not-an-id-12'));
      expect(res.status).to.equal(400);
      expect(res.body.message).to.equal('A club event needs a valid club');
    });

    it('refuses a club given as anything but a string', async () => {
      const before = await eventCount();
      for (const club of [[String(clubs.a._id)], { $ne: null }, 123]) {
        const res = await as('alice').post('/api/event/create', clubEventBody(clubs.a._id, { club }));
        expect(res.status, JSON.stringify(club)).to.equal(400);
        expect(res.body.message).to.equal('A club event needs a valid club');
      }
      expect(await eventCount()).to.equal(before);
    });

    it('refuses a club event for a club that does not exist', async () => {
      const before = await eventCount();
      const res = await as('alice').post(
        '/api/event/create',
        clubEventBody(new mongoose.Types.ObjectId())
      );
      expect(res.status).to.equal(404);
      expect(res.body.message).to.equal('Club not found');
      expect(await eventCount()).to.equal(before);
    });

    it('treats a request without a scope as a club event', async () => {
      const body = clubEventBody(clubs.a._id);
      delete body.scope;
      const res = await as('bob').post('/api/event/create', body);
      expect(res.status).to.equal(403);
    });

    it('still lets anyone signed in create a global event (FR-003)', async () => {
      const res = await as('olive').post('/api/event/create', {
        ...clubEventBody(clubs.a._id),
        scope: 'global',
      });
      expect(res.status).to.equal(201);
      expect(res.body.scope).to.equal('global');
      expect(res.body.club).to.equal(undefined);
    });
  });

  describe('DELETE /api/event/:eventId and canDelete (Story 3)', () => {
    const NOT_ADMIN_DELETE = 'Only club admins can delete club events';

    it("lets a club admin delete a member's club event", async () => {
      const ev = await seedEvent();
      const res = await as('alice').delete(`/api/event/${ev._id}`);
      expect(res.status).to.equal(200);
      expect(await Event.exists({ _id: ev._id })).to.equal(null);
    });

    for (const [who, label] of [
      ['bob', 'its creator who is not a club admin'],
      ['dana', 'an admin of another club'],
      ['platformAdmin', 'a platform admin who is not a club admin'],
    ]) {
      it(`refuses ${label} and keeps the event`, async () => {
        const ev = await seedEvent();
        const res = await as(who).delete(`/api/event/${ev._id}`);
        expect(res.status).to.equal(403);
        expect(res.body.message).to.equal(NOT_ADMIN_DELETE);
        expect(await Event.exists({ _id: ev._id })).to.not.equal(null);
      });
    }

    it('keeps global events deletable by their creator only', async () => {
      const ev = await seedEvent({ scope: 'global', club: undefined, createdBy: users.olive._id });
      const refused = await as('alice').delete(`/api/event/${ev._id}`);
      expect(refused.status).to.equal(403);
      expect(refused.body.message).to.equal('Only the event creator can delete this event');
      const ok = await as('olive').delete(`/api/event/${ev._id}`);
      expect(ok.status).to.equal(200);
    });

    it('returns canDelete for club admins only on club events', async () => {
      const ev = await seedEvent();
      const expected = { alice: true, bob: false, dana: false, platformAdmin: false };
      for (const [who, can] of Object.entries(expected)) {
        const res = await as(who).get(`/api/event/${ev._id}`);
        expect(res.status, who).to.equal(200);
        expect(res.body.canDelete, who).to.equal(can);
      }
    });

    it('returns canDelete for the creator only on global events', async () => {
      const ev = await seedEvent({ scope: 'global', club: undefined, createdBy: users.olive._id });
      expect((await as('olive').get(`/api/event/${ev._id}`)).body.canDelete).to.equal(true);
      expect((await as('alice').get(`/api/event/${ev._id}`)).body.canDelete).to.equal(false);
    });

    it('returns canDelete false for a club event whose club is gone', async () => {
      const ev = await seedEvent({ club: new mongoose.Types.ObjectId(), createdBy: users.alice._id });
      const res = await as('alice').get(`/api/event/${ev._id}`);
      expect(res.status).to.equal(200);
      expect(res.body.canDelete).to.equal(false);
    });
  });

  describe('POST /api/event/:eventId/image (Story 4)', () => {
    let png;
    let upload;
    let destroy;
    const OLD_URL = 'https://example.test/old.jpg';

    before(async () => {
      png = await sharp({
        create: { width: 4, height: 4, channels: 3, background: '#c00' },
      })
        .png()
        .toBuffer();
    });

    beforeEach(() => {
      upload = sinon.stub(cloudinary.uploader, 'upload').resolves({
        secure_url: 'https://example.test/new.jpg',
        public_id: 'motoclub-connect/events/new',
      });
      destroy = sinon.stub(cloudinary.uploader, 'destroy').resolves({ result: 'ok' });
    });

    afterEach(() => sinon.restore());

    const uploadAs = (who, eventId) =>
      request(app)
        .post(`/api/event/${eventId}/image`)
        .set(auth(who))
        .attach('eventImage', png, { filename: 'p.png', contentType: 'image/png' });

    it("lets a club admin change a club event's picture", async () => {
      const ev = await seedEvent({ imageUrl: OLD_URL, imagePublicId: 'old' });
      const res = await uploadAs('alice', ev._id);
      expect(res.status).to.equal(200);
      expect((await Event.findById(ev._id)).imageUrl).to.equal('https://example.test/new.jpg');
    });

    for (const [who, label] of [
      ['bob', 'its creator who is not a club admin'],
      ['dana', 'an admin of another club'],
      ['platformAdmin', 'a platform admin who is not a club admin'],
    ]) {
      it(`refuses ${label} and keeps the picture`, async () => {
        const ev = await seedEvent({ imageUrl: OLD_URL, imagePublicId: 'old' });
        const res = await uploadAs(who, ev._id);
        expect(res.status).to.equal(403);
        expect(res.body.message).to.equal("Only club admins can change this event's picture");
        expect((await Event.findById(ev._id)).imageUrl).to.equal(OLD_URL);
        expect(upload.called).to.equal(false);
        expect(destroy.called).to.equal(false);
      });
    }

    it("lets only the creator change a global event's picture", async () => {
      const ev = await seedEvent({
        scope: 'global',
        club: undefined,
        createdBy: users.olive._id,
        imageUrl: OLD_URL,
        imagePublicId: 'old',
      });
      const refused = await uploadAs('alice', ev._id);
      expect(refused.status).to.equal(403);
      expect(refused.body.message).to.equal("Only the event creator can change this event's picture");
      expect((await Event.findById(ev._id)).imageUrl).to.equal(OLD_URL);
      expect(upload.called).to.equal(false);

      const ok = await uploadAs('olive', ev._id);
      expect(ok.status).to.equal(200);
    });
  });
});
