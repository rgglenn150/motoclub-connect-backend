import mongoose from 'mongoose';
import Announcement from '../models/AnnouncementModel.js';
import AnnouncementComment from '../models/AnnouncementCommentModel.js';

// Club announcement feed (spec 017 FR-002, FR-003; research R2, R3).
// First page: every pinned announcement (newest pin first) plus the newest
// unpinned page. Later pages: unpinned only, older than an opaque cursor, so
// posts arriving at the top never shift what comes next.

export const DEFAULT_LIMIT = 15;
export const MAX_LIMIT = 50;
export const LATEST_COMMENTS = 3;
export const USER_FIELDS = 'username firstName lastName';

const { Types } = mongoose;

export function clampLimit(value) {
  const n = parseInt(value, 10);
  if (Number.isNaN(n)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, n));
}

/** Cursor = base64url("<createdAt ISO>_<_id>") of the last unpinned item served. */
export function encodeCursor(doc) {
  return Buffer.from(`${new Date(doc.createdAt).toISOString()}_${doc._id}`).toString('base64url');
}

/** The decoded cursor, or null when it isn't one this API issued. */
export function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || !cursor) return null;
  const raw = Buffer.from(cursor, 'base64url').toString('utf8');
  const sep = raw.lastIndexOf('_');
  if (sep < 0) return null;
  const createdAt = new Date(raw.slice(0, sep));
  const id = raw.slice(sep + 1);
  if (Number.isNaN(createdAt.getTime()) || !/^[a-f0-9]{24}$/i.test(id)) return null;
  return { createdAt, _id: new Types.ObjectId(id) };
}

/**
 * @param {ObjectId|string} clubId
 * @param {{ before?: {createdAt: Date, _id: ObjectId} | null, limit: number }} options
 *   `before` is an already-decoded cursor.
 */
export async function loadFeedPage(clubId, { before = null, limit = DEFAULT_LIMIT }) {
  const club = new Types.ObjectId(String(clubId));
  const cursor = typeof before === 'string' ? decodeCursor(before) : before;

  const pinned = cursor
    ? []
    : await Announcement.find({ club, pinned: true })
        .sort({ pinnedAt: -1, _id: -1 })
        .populate('createdBy', USER_FIELDS)
        .lean();

  const olderThanCursor = cursor
    ? {
        $or: [
          { createdAt: { $lt: cursor.createdAt } },
          { createdAt: cursor.createdAt, _id: { $lt: cursor._id } },
        ],
      }
    : {};

  const rows = await Announcement.find({ club, pinned: false, ...olderThanCursor })
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1)
    .populate('createdBy', USER_FIELDS)
    .lean();

  const announcements = rows.slice(0, limit);
  const nextCursor = rows.length > limit ? encodeCursor(announcements[announcements.length - 1]) : null;

  return { pinned, announcements, nextCursor };
}

/**
 * Comment count and latest comments (oldest first, commenters populated) per
 * announcement, in one aggregation. Announcements without comments are absent.
 * @returns {Promise<Map<string, {count: number, latest: object[]}>>}
 */
export async function loadCommentSummaries(announcementIds, latest = LATEST_COMMENTS) {
  const summaries = new Map();
  if (!announcementIds.length) return summaries;

  const ids = announcementIds.map((id) => new Types.ObjectId(String(id)));
  const groups = await AnnouncementComment.aggregate([
    { $match: { announcement: { $in: ids } } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $group: { _id: '$announcement', count: { $sum: 1 }, latest: { $push: '$$ROOT' } } },
    { $project: { count: 1, latest: { $slice: ['$latest', latest] } } },
  ]);

  const allLatest = groups.flatMap((g) => g.latest);
  await AnnouncementComment.populate(allLatest, { path: 'user', select: USER_FIELDS });

  for (const g of groups) {
    summaries.set(String(g._id), { count: g.count, latest: g.latest.reverse() });
  }
  return summaries;
}
