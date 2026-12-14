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
import Notification from '../models/NotificationModel.js';

// Spec 011 FR-004 and FR-014: the creator attends their club event, and members
// of the club can join and leave it under the global-event rules.
const HOUR = 3600 * 1000;

describe('Joining club events (spec 011)', () => {
  const tag = new mongoose.Types.ObjectId().toString().slice(-8);
  const clubId = new mongoose.Types.ObjectId();
  const users = {};
  const tokens = {};
  const created = [];

  const as = (who) => ({
    get: (p) => request(app).get(p).set('Authorization', `Bearer ${tokens[who]}`),
    post: (p, body = {}) =>
      request(app).post(p).set('Authorization', `Bearer ${tokens[who]}`).send(body),
  });

  const seedEvent = async (fields = {}) => {
    const doc = await Event.create({
      name: `ride-${tag}-${created.length}`,
      description: 'spec 011',
      scope: 'club',
      club: clubId,
      eventType: 'ride',
      createdBy: users.admin._id,
      attendees: [users.admin._id],
      attendeeCount: 1,
      startTime: new Date(Date.now() + 24 * HOUR),
      ...fields,
    });
    created.push(doc._id);
    return doc;
  };

  before(async () => {
    await ensureConnection();
    for (const name of ['admin', 'member', 'second', 'outsider', 'platformAdmin']) {
      users[name] = await User.create({
        email: `${name}-${tag}@join011.test`,
        username: `${name}-${tag}`,
        password: 'x',
        ...(name === 'platformAdmin' && { role: 'admin' }),
      });
      tokens[name] = jwt.sign(
        { _id: users[name]._id.toString(), ...(name === 'platformAdmin' && { role: 'admin' }) },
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
      { user: users.second._id, club: clubId, roles: ['member'] },
    ]);
  });

  after(async () => {
    const ids = Object.values(users).map((u) => u._id);
    await Event.deleteMany({ $or: [{ _id: { $in: created } }, { createdBy: { $in: ids } }] });
    await Notification.deleteMany({ recipient: { $in: ids } });
    await Member.deleteMany({ club: clubId });
    await Club.deleteMany({ _id: clubId });
    await User.deleteMany({ _id: { $in: ids } });
  });

  it('creating a club event makes the creator an attendee (FR-004)', async () => {
    const res = await as('admin').post('/api/event/create', {
      name: `created-${tag}`,
      description: 'spec 011 create',
      startTime: new Date(Date.now() + 48 * HOUR),
      eventType: 'ride',
      club: clubId,
      scope: 'club',
    });
    expect(res.status).to.equal(201);
    created.push(res.body._id);
    const ev = await Event.findById(res.body._id);
    expect(ev.attendees.map(String)).to.deep.equal([String(users.admin._id)]);
    expect(ev.attendeeCount).to.equal(1);
  });

  it('a member joins and then leaves a club event', async () => {
    const ev = await seedEvent();
    const join = await as('member').post(`/api/event/${ev._id}/join`);
    expect(join.status).to.equal(200);
    expect(join.body).to.include({ isJoined: true, attendeeCount: 2, scope: 'club' });

    const leave = await as('member').post(`/api/event/${ev._id}/leave`);
    expect(leave.status).to.equal(200);
    expect(leave.body).to.include({ isJoined: false, attendeeCount: 1 });
  });

  it('refuses a rider who is not a member of the club', async () => {
    const ev = await seedEvent();
    const res = await as('outsider').post(`/api/event/${ev._id}/join`);
    expect(res.status).to.equal(403);
    expect(res.body.message).to.equal('Only members of this club can join its events');
    const after = await Event.findById(ev._id);
    expect(after.attendeeCount).to.equal(1);
  });

  it('gives a platform admin who is not a member no shortcut', async () => {
    const ev = await seedEvent();
    const res = await as('platformAdmin').post(`/api/event/${ev._id}/join`);
    expect(res.status).to.equal(403);
  });

  it('refuses joining a club event that has started', async () => {
    const ev = await seedEvent({ startTime: new Date(Date.now() - HOUR) });
    const res = await as('member').post(`/api/event/${ev._id}/join`);
    expect(res.status).to.equal(400);
    expect(res.body.message).to.equal('Event has already started');
  });

  it('refuses joining a full club event', async () => {
    const ev = await seedEvent({ maxAttendees: 2 });
    expect((await as('member').post(`/api/event/${ev._id}/join`)).status).to.equal(200);
    const res = await as('second').post(`/api/event/${ev._id}/join`);
    expect(res.status).to.equal(400);
    expect(res.body.message).to.equal('Event is full');
  });

  it('the creator can neither join nor leave their own club event', async () => {
    const ev = await seedEvent();
    const join = await as('admin').post(`/api/event/${ev._id}/join`);
    expect(join.status).to.equal(400);
    expect(join.body.message).to.equal('Already joined');
    const leave = await as('admin').post(`/api/event/${ev._id}/leave`);
    expect(leave.status).to.equal(400);
  });

  it('notifies the creator with no club on the notification (F3)', async () => {
    const ev = await seedEvent();
    await as('second').post(`/api/event/${ev._id}/join`);
    const n = await Notification.findOne({
      recipient: users.admin._id,
      type: 'event_join',
      'data.eventId': ev._id,
    });
    expect(n).to.not.equal(null);
    expect(n.club ?? null).to.equal(null);
  });

  it('event detail tells the viewer whether they are a club member', async () => {
    const ev = await seedEvent();
    const member = await as('member').get(`/api/event/${ev._id}`);
    expect(member.body.isClubMember).to.equal(true);
    const outsider = await as('outsider').get(`/api/event/${ev._id}`);
    expect(outsider.body.isClubMember).to.equal(false);

    const global = await Event.create({
      name: `global-${tag}`,
      description: 'spec 011',
      scope: 'global',
      isPrivate: false,
      eventType: 'ride',
      createdBy: users.admin._id,
      attendees: [users.admin._id],
      attendeeCount: 1,
      startTime: new Date(Date.now() + 24 * HOUR),
    });
    created.push(global._id);
    const globalRes = await as('member').get(`/api/event/${global._id}`);
    expect(globalRes.body.isClubMember).to.equal(false);
  });
});
