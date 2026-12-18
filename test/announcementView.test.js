import { expect } from 'chai';
import mongoose from 'mongoose';
import { serializeAnnouncement, serializeComment, FORMER_MEMBER } from '../utils/announcementView.js';

// Spec 017 FR-012 / research R4: one shape for every announcement response.
describe('announcementView (spec 017)', () => {
  const id = () => new mongoose.Types.ObjectId();
  const admin = { _id: id(), username: 'admin1' };
  const member = { _id: id(), username: 'member1' };
  const other = { _id: id(), username: 'other1' };
  const clubId = id();
  const t = (iso) => new Date(iso);

  const comment = (user, text = 'hi', at = '2026-12-01T10:00:00Z') => ({
    _id: id(),
    announcement: id(),
    club: clubId,
    user,
    text,
    createdAt: t(at),
  });

  const announcement = (extra = {}) => ({
    _id: id(),
    club: clubId,
    title: 'Ride on Sunday',
    content: 'Meet at 6',
    pinned: false,
    pinnedAt: null,
    editedAt: null,
    createdAt: t('2026-12-01T09:00:00Z'),
    updatedAt: t('2026-12-01T09:00:00Z'),
    createdBy: admin,
    ...extra,
  });

  describe('serializeComment', () => {
    it('returns exactly the contract fields', () => {
      const c = comment(member);
      const out = serializeComment(c, { viewerId: member._id, isAdmin: false });
      expect(out).to.deep.equal({
        _id: String(c._id),
        announcement: String(c.announcement),
        user: { _id: String(member._id), username: 'member1' },
        text: 'hi',
        createdAt: '2026-12-01T10:00:00.000Z',
        canDelete: true,
      });
    });

    it('lets the author and club admins delete, nobody else', () => {
      const c = comment(member);
      expect(serializeComment(c, { viewerId: member._id, isAdmin: false }).canDelete).to.equal(true);
      expect(serializeComment(c, { viewerId: admin._id, isAdmin: true }).canDelete).to.equal(true);
      expect(serializeComment(c, { viewerId: other._id, isAdmin: false }).canDelete).to.equal(false);
    });

    it('shows a deleted account as Former member', () => {
      const out = serializeComment(comment(null), { viewerId: other._id, isAdmin: false });
      expect(out.user).to.deep.equal(FORMER_MEMBER);
      expect(out.canDelete).to.equal(false);
    });

    it('falls back to first and last name when there is no username', () => {
      const out = serializeComment(comment({ _id: id(), firstName: 'Juan', lastName: 'Cruz' }), {
        viewerId: other._id,
        isAdmin: false,
      });
      expect(out.user.username).to.equal('Juan Cruz');
    });
  });

  describe('serializeAnnouncement', () => {
    it('returns exactly the contract fields', () => {
      const a = announcement();
      const out = serializeAnnouncement(a, { viewerId: member._id, isAdmin: false });
      expect(out).to.deep.equal({
        _id: String(a._id),
        club: String(clubId),
        title: 'Ride on Sunday',
        content: 'Meet at 6',
        pinned: false,
        pinnedAt: null,
        editedAt: null,
        createdAt: '2026-12-01T09:00:00.000Z',
        createdBy: { _id: String(admin._id), username: 'admin1' },
        commentCount: 0,
        latestComments: [],
        canManage: false,
      });
    });

    it('gives club admins canManage', () => {
      expect(serializeAnnouncement(announcement(), { viewerId: admin._id, isAdmin: true }).canManage).to.equal(true);
    });

    it('formats pinnedAt and editedAt as ISO strings', () => {
      const out = serializeAnnouncement(
        announcement({ pinned: true, pinnedAt: t('2026-12-02T00:00:00Z'), editedAt: t('2026-12-03T00:00:00Z') }),
        { viewerId: member._id, isAdmin: false }
      );
      expect(out.pinnedAt).to.equal('2026-12-02T00:00:00.000Z');
      expect(out.editedAt).to.equal('2026-12-03T00:00:00.000Z');
    });

    it('includes the count and the latest comments in the order given, each serialized for the viewer', () => {
      const first = comment(member, 'first', '2026-12-01T10:00:00Z');
      const second = comment(other, 'second', '2026-12-01T11:00:00Z');
      const out = serializeAnnouncement(announcement(), {
        viewerId: member._id,
        isAdmin: false,
        commentCount: 7,
        latestComments: [first, second],
      });
      expect(out.commentCount).to.equal(7);
      expect(out.latestComments.map((c) => c.text)).to.deep.equal(['first', 'second']);
      expect(out.latestComments.map((c) => c.canDelete)).to.deep.equal([true, false]);
    });

    it('shows a deleted poster as Former member', () => {
      const out = serializeAnnouncement(announcement({ createdBy: null }), { viewerId: member._id, isAdmin: false });
      expect(out.createdBy).to.deep.equal(FORMER_MEMBER);
    });
  });
});
