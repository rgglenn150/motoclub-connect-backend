import { expect } from 'chai';
import sinon from 'sinon';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { app } from '../server.js';
import { ensureConnection } from './setup.js';
import User from '../models/UserModel.js';
import Club from '../models/ClubModel.js';
import Member from '../models/MemberModel.js';
import Notification from '../models/NotificationModel.js';
import Announcement from '../models/AnnouncementModel.js';
import AnnouncementComment from '../models/AnnouncementCommentModel.js';

// Spec 017: club announcements. Members read and comment; club admins post,
// edit, pin and delete; platform admin gets no shortcut (constitution VI).
describe('Club announcements (spec 017)', () => {
  const tag = new mongoose.Types.ObjectId().toString().slice(-8);
  const users = {};
  const tokens = {};
  const clubs = {};
  const BASE = '/api/announcement';

  const ANNOUNCEMENT_KEYS = [
    '_id', 'club', 'title', 'content', 'pinned', 'pinnedAt', 'editedAt', 'createdAt',
    'createdBy', 'commentCount', 'latestComments', 'canManage',
  ].sort();
  const COMMENT_KEYS = ['_id', 'announcement', 'user', 'text', 'createdAt', 'canDelete'].sort();

  const auth = (who) => ({ Authorization: `Bearer ${tokens[who]}` });
  const as = (who) => ({
    get: (p) => request(app).get(p).set(auth(who)),
    post: (p, body = {}) => request(app).post(p).set(auth(who)).send(body),
    put: (p, body = {}) => request(app).put(p).set(auth(who)).send(body),
    patch: (p, body = {}) => request(app).patch(p).set(auth(who)).send(body),
    delete: (p) => request(app).delete(p).set(auth(who)),
  });

  const post = (who = 'alice', fields = {}) =>
    as(who).post(`${BASE}/create`, {
      club: String(clubs.a._id),
      title: `Ride ${tag}`,
      content: 'Meet at the plaza at 6',
      ...fields,
    });

  const seed = async (fields = {}) =>
    Announcement.create({
      club: clubs.a._id,
      title: `seed-${tag}`,
      content: 'seeded',
      createdBy: users.alice._id,
      ...fields,
    });

  const comment = (announcementId, who = 'bob', text = 'I am in') =>
    as(who).post(`${BASE}/${announcementId}/comments`, { text });

  const notifications = (who, type) => Notification.find({ recipient: users[who]._id, type }).lean();

  const expectAnnouncementShape = (a) => {
    expect(Object.keys(a).sort()).to.deep.equal(ANNOUNCEMENT_KEYS);
    expect(Object.keys(a.createdBy).sort()).to.deep.equal(['_id', 'username']);
    a.latestComments.forEach((c) => expect(Object.keys(c).sort()).to.deep.equal(COMMENT_KEYS));
  };

  before(async () => {
    await ensureConnection();
    for (const name of ['alice', 'bob', 'cara', 'dana', 'olive', 'platformAdmin', 'gone']) {
      users[name] = await User.create({
        email: `${name}-${tag}@ann017.test`,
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
        description: 'spec 017',
        createdBy: owner._id,
        geolocation: { latitude: 10.72, longitude: 122.56 },
      });
    }
    await Member.create([
      { user: users.alice._id, club: clubs.a._id, roles: ['member', 'admin'] },
      { user: users.bob._id, club: clubs.a._id, roles: ['member'] },
      { user: users.cara._id, club: clubs.a._id, roles: ['member'] },
      { user: users.gone._id, club: clubs.a._id, roles: ['member'] },
      { user: users.dana._id, club: clubs.b._id, roles: ['member', 'admin'] },
    ]);
  });

  afterEach(async () => {
    sinon.restore();
    const clubIds = Object.values(clubs).map((c) => c._id);
    await Announcement.deleteMany({ club: { $in: clubIds } });
    await AnnouncementComment.deleteMany({ club: { $in: clubIds } });
    await Notification.deleteMany({ club: { $in: clubIds } });
  });

  after(async () => {
    const clubIds = Object.values(clubs).map((c) => c._id);
    await Member.deleteMany({ club: { $in: clubIds } });
    await Club.deleteMany({ _id: { $in: clubIds } });
    await User.deleteMany({ _id: { $in: Object.values(users).map((u) => u._id) } });
  });

  // ---------------------------------------------------------------- Story 1
  describe('Reading (Story 1)', () => {
    it('serves the feed to members only (FR-001, SC-003)', async () => {
      await seed();
      expect((await as('bob').get(`${BASE}/club/${clubs.a._id}`)).status).to.equal(200);
      for (const who of ['olive', 'dana', 'platformAdmin']) {
        const res = await as(who).get(`${BASE}/club/${clubs.a._id}`);
        expect(res.status, who).to.equal(403);
        expect(res.body.message).to.equal('Only club members can see announcements');
      }
    });

    it('requires a token', async () => {
      expect((await request(app).get(`${BASE}/club/${clubs.a._id}`)).status).to.equal(401);
    });

    it('lists all pinned first (newest pin on top), then unpinned newest first (FR-002)', async () => {
      const now = Date.now();
      await seed({ title: 'old-pinned-later', pinned: true, pinnedAt: new Date(now) });
      await seed({ title: 'plain-1' });
      await seed({ title: 'new-pinned-earlier', pinned: true, pinnedAt: new Date(now - 60000) });
      await seed({ title: 'plain-2' });

      const res = await as('bob').get(`${BASE}/club/${clubs.a._id}`);

      expect(res.body.pinned.map((a) => a.title)).to.deep.equal(['old-pinned-later', 'new-pinned-earlier']);
      expect(res.body.announcements.map((a) => a.title)).to.deep.equal(['plain-2', 'plain-1']);
      expect(res.body.nextCursor).to.equal(null);
    });

    it('pages with limit and before, and rejects a bad cursor (FR-003)', async () => {
      for (let i = 1; i <= 3; i += 1) await seed({ title: `p${i}` });

      const first = await as('bob').get(`${BASE}/club/${clubs.a._id}?limit=2`);
      expect(first.body.announcements.map((a) => a.title)).to.deep.equal(['p3', 'p2']);

      const second = await as('bob').get(
        `${BASE}/club/${clubs.a._id}?limit=2&before=${encodeURIComponent(first.body.nextCursor)}`
      );
      expect(second.body.pinned).to.deep.equal([]);
      expect(second.body.announcements.map((a) => a.title)).to.deep.equal(['p1']);
      expect(second.body.nextCursor).to.equal(null);

      const bad = await as('bob').get(`${BASE}/club/${clubs.a._id}?before=nonsense`);
      expect(bad.status).to.equal(400);
      expect(bad.body.message).to.equal('Invalid cursor');
    });

    it('includes the comment count and the latest three comments, oldest first (FR-003)', async () => {
      const a = await seed();
      for (const text of ['c1', 'c2', 'c3', 'c4']) await comment(a._id, 'bob', text);

      const res = await as('bob').get(`${BASE}/club/${clubs.a._id}`);
      const item = res.body.announcements[0];

      expect(item.commentCount).to.equal(4);
      expect(item.latestComments.map((c) => c.text)).to.deep.equal(['c2', 'c3', 'c4']);
      expectAnnouncementShape(item);
    });

    it('marks what the viewer may do (UX hints)', async () => {
      const a = await seed();
      await comment(a._id, 'bob');

      const asBob = (await as('bob').get(`${BASE}/club/${clubs.a._id}`)).body.announcements[0];
      const asCara = (await as('cara').get(`${BASE}/club/${clubs.a._id}`)).body.announcements[0];
      const asAlice = (await as('alice').get(`${BASE}/club/${clubs.a._id}`)).body.announcements[0];

      expect([asBob.canManage, asCara.canManage, asAlice.canManage]).to.deep.equal([false, false, true]);
      expect([
        asBob.latestComments[0].canDelete,
        asCara.latestComments[0].canDelete,
        asAlice.latestComments[0].canDelete,
      ]).to.deep.equal([true, false, true]);
    });

    it('returns one announcement with all its comments, oldest first (FR-004)', async () => {
      const a = await seed();
      for (const text of ['c1', 'c2', 'c3', 'c4', 'c5']) await comment(a._id, 'cara', text);

      const res = await as('bob').get(`${BASE}/${a._id}`);

      expect(res.status).to.equal(200);
      expectAnnouncementShape(res.body.announcement);
      expect(res.body.announcement.commentCount).to.equal(5);
      expect(res.body.announcement.latestComments).to.deep.equal([]);
      expect(res.body.comments.map((c) => c.text)).to.deep.equal(['c1', 'c2', 'c3', 'c4', 'c5']);
      res.body.comments.forEach((c) => expect(Object.keys(c).sort()).to.deep.equal(COMMENT_KEYS));
    });

    it('refuses one announcement to non-members, and answers 404 / 400 for unknown / invalid ids', async () => {
      const a = await seed();
      expect((await as('olive').get(`${BASE}/${a._id}`)).status).to.equal(403);
      expect((await as('platformAdmin').get(`${BASE}/${a._id}`)).status).to.equal(403);
      expect((await as('bob').get(`${BASE}/${new mongoose.Types.ObjectId()}`)).status).to.equal(404);
      expect((await as('bob').get(`${BASE}/not-an-id`)).status).to.equal(400);
      expect((await as('bob').get(`${BASE}/club/not-an-id`)).status).to.equal(400);
    });
  });

  // ---------------------------------------------------------------- Story 2
  describe('Posting and managing (Story 2)', () => {
    it('lets a club admin post, trimmed, in the shared shape (FR-005, FR-006, FR-012)', async () => {
      const res = await post('alice', { title: '  Sunday ride  ', content: '  Bring water  ' });

      expect(res.status).to.equal(201);
      expectAnnouncementShape(res.body.announcement);
      expect(res.body.announcement.title).to.equal('Sunday ride');
      expect(res.body.announcement.content).to.equal('Bring water');
      expect(res.body.announcement.createdBy.username).to.equal(`alice-${tag}`);
      expect(res.body.announcement.canManage).to.equal(true);
    });

    it('refuses posting to members, outsiders, other clubs\' admins and platform admins (SC-003)', async () => {
      for (const who of ['bob', 'olive', 'dana', 'platformAdmin']) {
        const res = await post(who);
        expect(res.status, who).to.equal(403);
      }
      expect((await post('bob')).body.message).to.equal('Only club admins can post announcements');
      expect(await Announcement.countDocuments({ club: clubs.a._id })).to.equal(0);
    });

    it('validates the post before writing (FR-006)', async () => {
      const cases = [
        [{ title: '' }, 'Title is required'],
        [{ title: '   ' }, 'Title is required'],
        [{ title: 'x'.repeat(121) }, 'Title must be 120 characters or fewer'],
        [{ content: '' }, 'Content is required'],
        [{ content: 'x'.repeat(2001) }, 'Content must be 2000 characters or fewer'],
        [{ club: 'nope' }, 'Invalid club id'],
        [{ title: { $gt: '' } }, 'Title is required'],
      ];
      for (const [fields, message] of cases) {
        const res = await post('alice', fields);
        expect(res.status, message).to.equal(400);
        expect(res.body.message).to.equal(message);
      }
      expect((await post('alice', { title: 'x'.repeat(120), content: 'y'.repeat(2000) })).status).to.equal(201);
    });

    it('edits title and content and marks the change; an unchanged save is not an edit (FR-007)', async () => {
      const a = await seed({ title: 'before', content: 'same' });

      const unchanged = await as('alice').put(`${BASE}/${a._id}`, { title: 'before', content: 'same' });
      expect(unchanged.status).to.equal(200);
      expect(unchanged.body.announcement.editedAt).to.equal(null);

      const res = await as('alice').put(`${BASE}/${a._id}`, { title: ' after ' });
      expect(res.status).to.equal(200);
      expectAnnouncementShape(res.body.announcement);
      expect(res.body.announcement.title).to.equal('after');
      expect(res.body.announcement.content).to.equal('same');
      expect(res.body.announcement.editedAt).to.be.a('string');
    });

    it('validates edits and refuses them to non-admins', async () => {
      const a = await seed();
      expect((await as('alice').put(`${BASE}/${a._id}`, {})).body.message).to.equal('Nothing to update');
      expect((await as('alice').put(`${BASE}/${a._id}`, { title: '' })).status).to.equal(400);
      expect((await as('alice').put(`${BASE}/${a._id}`, { content: 'x'.repeat(2001) })).status).to.equal(400);
      const bob = await as('bob').put(`${BASE}/${a._id}`, { title: 'hijack' });
      expect(bob.status).to.equal(403);
      expect(bob.body.message).to.equal('Only club admins can edit announcements');
      expect((await as('olive').put(`${BASE}/${a._id}`, { title: 'hijack' })).status).to.equal(403);
      expect((await as('platformAdmin').put(`${BASE}/${a._id}`, { title: 'hijack' })).status).to.equal(403);
      expect((await Announcement.findById(a._id)).title).to.equal(`seed-${tag}`);
    });

    it('pins (newest pin on top) and unpins, without marking an edit (FR-002)', async () => {
      const first = await seed({ title: 'first' });
      const second = await seed({ title: 'second' });

      const pin1 = await as('alice').patch(`${BASE}/${first._id}/pin`, { pinned: true });
      expect(pin1.status).to.equal(200);
      expectAnnouncementShape(pin1.body.announcement);
      expect(pin1.body.announcement.pinned).to.equal(true);
      expect(pin1.body.announcement.pinnedAt).to.be.a('string');
      expect(pin1.body.announcement.editedAt).to.equal(null);

      await new Promise((r) => setTimeout(r, 5));
      await as('alice').patch(`${BASE}/${second._id}/pin`, { pinned: true });
      let feed = await as('bob').get(`${BASE}/club/${clubs.a._id}`);
      expect(feed.body.pinned.map((a) => a.title)).to.deep.equal(['second', 'first']);

      await new Promise((r) => setTimeout(r, 5));
      await as('alice').patch(`${BASE}/${first._id}/pin`, { pinned: true }); // re-pin moves it up
      feed = await as('bob').get(`${BASE}/club/${clubs.a._id}`);
      expect(feed.body.pinned.map((a) => a.title)).to.deep.equal(['first', 'second']);

      const unpin = await as('alice').patch(`${BASE}/${first._id}/pin`, { pinned: false });
      expect(unpin.body.announcement.pinned).to.equal(false);
      expect(unpin.body.announcement.pinnedAt).to.equal(null);
    });

    it('validates pinning and refuses it to non-admins', async () => {
      const a = await seed();
      expect((await as('alice').patch(`${BASE}/${a._id}/pin`, { pinned: 'yes' })).body.message).to.equal(
        'pinned must be a boolean'
      );
      expect((await as('bob').patch(`${BASE}/${a._id}/pin`, { pinned: true })).status).to.equal(403);
      expect((await as('dana').patch(`${BASE}/${a._id}/pin`, { pinned: true })).status).to.equal(403);
    });

    it('deletes an announcement with its comments; non-admins cannot (FR-008)', async () => {
      const a = await seed();
      await comment(a._id, 'bob');
      await comment(a._id, 'cara');

      expect((await as('bob').delete(`${BASE}/${a._id}`)).status).to.equal(403);
      expect((await as('platformAdmin').delete(`${BASE}/${a._id}`)).status).to.equal(403);

      const res = await as('alice').delete(`${BASE}/${a._id}`);
      expect(res.status).to.equal(200);
      expect(res.body).to.deep.equal({ success: true });
      expect(await AnnouncementComment.countDocuments({ announcement: a._id })).to.equal(0);
      expect((await as('bob').get(`${BASE}/${a._id}`)).status).to.equal(404);
    });
  });

  // ---------------------------------------------------------------- Story 3
  describe('Comments (Story 3)', () => {
    it('lets any member comment, trimmed, and returns the new count (FR-009)', async () => {
      const a = await seed();
      const res = await comment(a._id, 'bob', '  count me in  ');

      expect(res.status).to.equal(201);
      expect(Object.keys(res.body.comment).sort()).to.deep.equal(COMMENT_KEYS);
      expect(res.body.comment.text).to.equal('count me in');
      expect(res.body.comment.user.username).to.equal(`bob-${tag}`);
      expect(res.body.comment.canDelete).to.equal(true);
      expect(res.body.commentCount).to.equal(1);
      expect((await comment(a._id, 'alice', 'admin too')).body.commentCount).to.equal(2);
    });

    it('validates comments and refuses outsiders', async () => {
      const a = await seed();
      expect((await comment(a._id, 'bob', '')).body.message).to.equal('Comment text is required');
      expect((await comment(a._id, 'bob', 'x'.repeat(501))).body.message).to.equal(
        'Comment must be 500 characters or fewer'
      );
      expect((await comment(a._id, 'bob', 'x'.repeat(500))).status).to.equal(201);
      for (const who of ['olive', 'dana', 'platformAdmin']) {
        expect((await comment(a._id, who)).status, who).to.equal(403);
      }
      expect((await comment(new mongoose.Types.ObjectId(), 'bob')).status).to.equal(404);
    });

    it('lets the author or a club admin delete a comment, nobody else (FR-009)', async () => {
      const a = await seed();
      const bobs = (await comment(a._id, 'bob', 'mine')).body.comment;
      const caras = (await comment(a._id, 'cara', 'hers')).body.comment;

      const byOther = await as('cara').delete(`${BASE}/${a._id}/comments/${bobs._id}`);
      expect(byOther.status).to.equal(403);
      expect(byOther.body.message).to.equal('Only the comment author or club admins can delete a comment');
      expect((await as('platformAdmin').delete(`${BASE}/${a._id}/comments/${bobs._id}`)).status).to.equal(403);

      const byAuthor = await as('bob').delete(`${BASE}/${a._id}/comments/${bobs._id}`);
      expect(byAuthor.status).to.equal(200);
      expect(byAuthor.body).to.deep.equal({ success: true, commentCount: 1 });

      const byAdmin = await as('alice').delete(`${BASE}/${a._id}/comments/${caras._id}`);
      expect(byAdmin.body).to.deep.equal({ success: true, commentCount: 0 });
    });

    it('does not delete a comment through another announcement', async () => {
      const a = await seed();
      const b = await seed();
      const c = (await comment(a._id, 'bob')).body.comment;

      expect((await as('alice').delete(`${BASE}/${b._id}/comments/${c._id}`)).status).to.equal(404);
      expect(await AnnouncementComment.countDocuments({ _id: c._id })).to.equal(1);
    });

    it('shows comments of a deleted account as Former member', async () => {
      const a = await seed();
      await comment(a._id, 'gone', 'last words');
      await User.deleteOne({ _id: users.gone._id });

      const res = await as('bob').get(`${BASE}/${a._id}`);
      expect(res.body.comments[0].user).to.deep.equal({ _id: null, username: 'Former member' });
    });
  });

  // ---------------------------------------------------------------- Story 4
  describe('Notifications (Story 4)', () => {
    it('notifies every other member of the club when an announcement is posted (FR-010)', async () => {
      const res = await post('alice', { title: 'Big news' });
      const id = res.body.announcement._id;

      for (const who of ['bob', 'cara']) {
        const [n, ...more] = await notifications(who, 'announcement_posted');
        expect(more, who).to.have.length(0);
        expect(String(n.club)).to.equal(String(clubs.a._id));
        expect(String(n.sender)).to.equal(String(users.alice._id));
        expect(n.data.announcementId).to.equal(id);
        expect(n.message).to.equal(`riders-a-${tag}: Big news`);
      }
      expect(await notifications('alice', 'announcement_posted')).to.have.length(0);
      expect(await notifications('dana', 'announcement_posted')).to.have.length(0);
      expect(await notifications('olive', 'announcement_posted')).to.have.length(0);
    });

    it('cuts a long title in the notification', async () => {
      await post('alice', { title: 'x'.repeat(120) });
      const [n] = await notifications('bob', 'announcement_posted');
      expect(n.message).to.equal(`riders-a-${tag}: ${'x'.repeat(79)}…`);
    });

    it('notifies the author of a comment by someone else, not of their own (FR-010)', async () => {
      const id = (await post('alice', { title: 'Ride' })).body.announcement._id;

      await comment(id, 'bob', 'in');
      const [n, ...more] = await notifications('alice', 'announcement_comment');
      expect(more).to.have.length(0);
      expect(n.data.announcementId).to.equal(id);
      expect(String(n.sender)).to.equal(String(users.bob._id));
      expect(n.message).to.equal(`bob-${tag} commented on Ride`);

      await comment(id, 'alice', 'see you');
      expect(await notifications('alice', 'announcement_comment')).to.have.length(1);
      expect(await notifications('bob', 'announcement_comment')).to.have.length(0);
    });

    it('does not notify an author who has left the club (FR-001 edge case)', async () => {
      const id = (await post('alice', { title: 'Members only' })).body.announcement._id;
      const membership = await Member.findOneAndDelete({ user: users.alice._id, club: clubs.a._id }).lean();
      try {
        expect((await comment(id, 'bob', 'still here')).status).to.equal(201);
        expect(await notifications('alice', 'announcement_comment')).to.have.length(0);
      } finally {
        await Member.create({ user: membership.user, club: membership.club, roles: membership.roles });
      }
    });

    it('does not notify on edit, pin or delete (FR-010)', async () => {
      const a = await seed();
      await as('alice').put(`${BASE}/${a._id}`, { title: 'changed' });
      await as('alice').patch(`${BASE}/${a._id}/pin`, { pinned: true });
      await as('alice').delete(`${BASE}/${a._id}`);
      expect(await Notification.countDocuments({ club: clubs.a._id })).to.equal(0);
    });

    it('still posts and comments when notifications fail', async () => {
      sinon.stub(Notification, 'insertMany').rejects(new Error('notifications down'));
      sinon.stub(Notification, 'createNotification').rejects(new Error('notifications down'));
      sinon.stub(console, 'error');

      const res = await post('alice');
      expect(res.status).to.equal(201);
      expect((await comment(res.body.announcement._id, 'bob')).status).to.equal(201);
    });
  });
});
