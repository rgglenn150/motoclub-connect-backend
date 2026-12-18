import { expect } from 'chai';
import mongoose from 'mongoose';
import { ensureConnection } from './setup.js';
import User from '../models/UserModel.js';
import Announcement from '../models/AnnouncementModel.js';
import AnnouncementComment from '../models/AnnouncementCommentModel.js';
import {
  clampLimit,
  encodeCursor,
  decodeCursor,
  loadFeedPage,
  loadCommentSummaries,
} from '../utils/announcementFeed.js';

// Spec 017 FR-002, FR-003; research R2, R3.
describe('announcementFeed (spec 017)', () => {
  const tag = new mongoose.Types.ObjectId().toString().slice(-8);
  const clubId = new mongoose.Types.ObjectId();
  let author;
  const base = Date.parse('2026-12-01T00:00:00Z');
  const at = (minutes) => new Date(base + minutes * 60000);

  // Raw inserts so createdAt can be set exactly.
  const insert = async (fields) => {
    const doc = {
      _id: new mongoose.Types.ObjectId(),
      club: clubId,
      title: 't',
      content: 'c',
      pinned: false,
      pinnedAt: null,
      editedAt: null,
      createdBy: author._id,
      createdAt: at(0),
      updatedAt: at(0),
      ...fields,
    };
    await Announcement.collection.insertOne(doc);
    return doc;
  };

  before(async () => {
    await ensureConnection();
    author = await User.create({
      username: `feed-${tag}`,
      email: `feed-${tag}@test.local`,
      password: 'Password123!',
    });
  });

  afterEach(async () => {
    await Announcement.deleteMany({ club: clubId });
    await AnnouncementComment.deleteMany({ club: clubId });
  });

  after(async () => {
    await User.deleteOne({ _id: author._id });
  });

  describe('clampLimit', () => {
    it('defaults to 15 and keeps within 1–50', () => {
      expect(clampLimit(undefined)).to.equal(15);
      expect(clampLimit('abc')).to.equal(15);
      expect(clampLimit('0')).to.equal(1);
      expect(clampLimit('7')).to.equal(7);
      expect(clampLimit('500')).to.equal(50);
    });
  });

  describe('cursor', () => {
    it('round-trips createdAt and _id', () => {
      const doc = { _id: new mongoose.Types.ObjectId(), createdAt: at(5) };
      const decoded = decodeCursor(encodeCursor(doc));
      expect(decoded.createdAt.toISOString()).to.equal(at(5).toISOString());
      expect(String(decoded._id)).to.equal(String(doc._id));
    });

    it('rejects anything it did not issue', () => {
      for (const bad of ['', 'abc', 'bm90LWEtY3Vyc29y', Buffer.from('2026-13-99_zzz').toString('base64url')]) {
        expect(decodeCursor(bad), bad).to.equal(null);
      }
    });
  });

  describe('loadFeedPage', () => {
    it('puts every pinned announcement first, newest pin on top, regardless of when it was written', async () => {
      const oldPinnedLast = await insert({ title: 'old', createdAt: at(1), pinned: true, pinnedAt: at(100) });
      const newPinnedFirst = await insert({ title: 'new', createdAt: at(50), pinned: true, pinnedAt: at(60) });
      await insert({ title: 'plain', createdAt: at(70) });

      const page = await loadFeedPage(clubId, { limit: 15 });

      expect(page.pinned.map((a) => a.title)).to.deep.equal(['old', 'new']);
      expect(String(page.pinned[0]._id)).to.equal(String(oldPinnedLast._id));
      expect(String(page.pinned[1]._id)).to.equal(String(newPinnedFirst._id));
      expect(page.announcements.map((a) => a.title)).to.deep.equal(['plain']);
      expect(page.pinned[0].createdBy.username).to.equal(`feed-${tag}`);
    });

    it('pages unpinned announcements newest first with no duplicates or gaps, even when a post arrives mid-scroll', async () => {
      for (let i = 1; i <= 5; i += 1) await insert({ title: `a${i}`, createdAt: at(i) });

      const first = await loadFeedPage(clubId, { limit: 2 });
      expect(first.announcements.map((a) => a.title)).to.deep.equal(['a5', 'a4']);
      expect(first.nextCursor).to.be.a('string');

      await insert({ title: 'new', createdAt: at(99) }); // someone posts while we scroll

      const second = await loadFeedPage(clubId, { before: first.nextCursor, limit: 2 });
      expect(second.pinned).to.deep.equal([]);
      expect(second.announcements.map((a) => a.title)).to.deep.equal(['a3', 'a2']);

      const third = await loadFeedPage(clubId, { before: second.nextCursor, limit: 2 });
      expect(third.announcements.map((a) => a.title)).to.deep.equal(['a1']);
      expect(third.nextCursor).to.equal(null);
    });

    it('breaks createdAt ties by _id so nothing is skipped', async () => {
      for (let i = 1; i <= 4; i += 1) await insert({ title: `t${i}`, createdAt: at(10) });

      const first = await loadFeedPage(clubId, { limit: 3 });
      const second = await loadFeedPage(clubId, { before: first.nextCursor, limit: 3 });
      const seen = [...first.announcements, ...second.announcements].map((a) => a.title).sort();

      expect(seen).to.deep.equal(['t1', 't2', 't3', 't4']);
      expect(second.nextCursor).to.equal(null);
    });

    it('only returns this club', async () => {
      await insert({ title: 'mine' });
      await Announcement.collection.insertOne({
        club: new mongoose.Types.ObjectId(),
        title: 'theirs',
        content: 'c',
        pinned: false,
        createdBy: author._id,
        createdAt: at(1),
      });

      const page = await loadFeedPage(clubId, { limit: 15 });
      expect(page.announcements.map((a) => a.title)).to.deep.equal(['mine']);
      await Announcement.deleteMany({ title: 'theirs' });
    });
  });

  describe('loadCommentSummaries', () => {
    it('counts comments and returns the latest three, oldest first, with commenters', async () => {
      const a = await insert({});
      const b = await insert({});
      const empty = await insert({});
      const comments = [];
      for (let i = 1; i <= 5; i += 1) {
        comments.push({
          announcement: a._id,
          club: clubId,
          user: author._id,
          text: `c${i}`,
          createdAt: at(i),
          updatedAt: at(i),
        });
      }
      comments.push({ announcement: b._id, club: clubId, user: null, text: 'orphan', createdAt: at(1), updatedAt: at(1) });
      await AnnouncementComment.collection.insertMany(comments);

      const summaries = await loadCommentSummaries([a._id, b._id, empty._id]);

      expect(summaries.get(String(a._id)).count).to.equal(5);
      expect(summaries.get(String(a._id)).latest.map((c) => c.text)).to.deep.equal(['c3', 'c4', 'c5']);
      expect(summaries.get(String(a._id)).latest[0].user.username).to.equal(`feed-${tag}`);
      expect(summaries.get(String(b._id)).count).to.equal(1);
      expect(summaries.get(String(b._id)).latest[0].user).to.equal(null);
      expect(summaries.has(String(empty._id))).to.equal(false);
    });

    it('returns an empty map for no announcements', async () => {
      expect((await loadCommentSummaries([])).size).to.equal(0);
    });
  });
});
