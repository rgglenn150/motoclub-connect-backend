import Announcement from '../models/AnnouncementModel.js';
import AnnouncementComment from '../models/AnnouncementCommentModel.js';
import Member from '../models/MemberModel.js';
import Club from '../models/ClubModel.js';
import { serializeAnnouncement, serializeComment } from '../utils/announcementView.js';
import {
  clampLimit,
  decodeCursor,
  loadFeedPage,
  loadCommentSummaries,
  USER_FIELDS,
} from '../utils/announcementFeed.js';
import {
  createAnnouncementPostedNotifications,
  createAnnouncementCommentNotification,
} from '../utils/notificationService.js';

/**
 * Club announcements (spec 017). Contract: specs/017-club-announcements/contracts/announcements.md
 * Every route is behind authMiddleware. Reading and commenting need membership
 * of that club; posting, editing, pinning and deleting need its admin role.
 * Platform admin gets no shortcut (constitution VI).
 */

const TITLE_MAX = 120;
const CONTENT_MAX = 2000;
const COMMENT_MAX = 500;
const NOT_MEMBER = 'Only club members can see announcements';
const notAdmin = (action) => `Only club admins can ${action} announcements`;

const isValidId = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id);

/** The error message for a text field, or null when it's valid. */
function textError(value, { required, tooLong, max }) {
  if (typeof value !== 'string' || !value.trim()) return required;
  if (value.trim().length > max) return tooLong;
  return null;
}
const TITLE_RULES = { required: 'Title is required', tooLong: `Title must be ${TITLE_MAX} characters or fewer`, max: TITLE_MAX };
const CONTENT_RULES = {
  required: 'Content is required',
  tooLong: `Content must be ${CONTENT_MAX} characters or fewer`,
  max: CONTENT_MAX,
};
const COMMENT_RULES = {
  required: 'Comment text is required',
  tooLong: `Comment must be ${COMMENT_MAX} characters or fewer`,
  max: COMMENT_MAX,
};

function serverError(res, action, err) {
  console.error(`Error ${action}:`, err);
  return res.status(500).json({ message: 'Server Error' });
}

/** Never let a notification failure fail the request (R7). */
async function notifySafely(action, send) {
  try {
    await send();
  } catch (err) {
    console.error(`Error sending ${action} notifications:`, err);
  }
}

async function clubAccess(clubId, userId) {
  const membership = await Member.findOne({ club: clubId, user: userId }, 'roles').lean();
  return { isMember: !!membership, isAdmin: !!membership && membership.roles.includes('admin') };
}

/**
 * Loads :announcementId for the caller, answering 400/404/403 itself.
 * @returns {Promise<null | { announcement, isAdmin, viewer }>}
 */
async function loadForCaller(req, res, adminAction = null) {
  const { announcementId } = req.params;
  if (!isValidId(announcementId)) {
    res.status(400).json({ message: 'Invalid announcement id' });
    return null;
  }
  const announcement = await Announcement.findById(announcementId).populate('createdBy', USER_FIELDS);
  if (!announcement) {
    res.status(404).json({ message: 'Announcement not found' });
    return null;
  }
  const { isMember, isAdmin } = await clubAccess(announcement.club, req.user._id);
  if (!isMember) {
    res.status(403).json({ message: NOT_MEMBER });
    return null;
  }
  if (adminAction && !isAdmin) {
    res.status(403).json({ message: notAdmin(adminAction) });
    return null;
  }
  return { announcement, isAdmin, viewer: { viewerId: req.user._id, isAdmin } };
}

/** One announcement with its comment count and latest comments, for this viewer. */
async function present(announcement, viewer) {
  const summary = (await loadCommentSummaries([announcement._id])).get(String(announcement._id));
  return serializeAnnouncement(announcement, {
    ...viewer,
    commentCount: summary ? summary.count : 0,
    latestComments: summary ? summary.latest : [],
  });
}

/**
 * GET /api/announcement/club/:clubId?limit=&before=
 * Members only. First page: all pinned + newest unpinned; later pages: unpinned older than `before`.
 */
export async function getClubAnnouncements(req, res) {
  try {
    const { clubId } = req.params;
    if (!isValidId(clubId)) return res.status(400).json({ message: 'Invalid club id' });

    let before = null;
    if (req.query.before !== undefined) {
      before = decodeCursor(req.query.before);
      if (!before) return res.status(400).json({ message: 'Invalid cursor' });
    }

    const { isMember, isAdmin } = await clubAccess(clubId, req.user._id);
    if (!isMember) return res.status(403).json({ message: NOT_MEMBER });

    const page = await loadFeedPage(clubId, { before, limit: clampLimit(req.query.limit) });
    const summaries = await loadCommentSummaries([...page.pinned, ...page.announcements].map((a) => a._id));
    const viewer = { viewerId: req.user._id, isAdmin };
    const serialize = (a) => {
      const summary = summaries.get(String(a._id));
      return serializeAnnouncement(a, {
        ...viewer,
        commentCount: summary ? summary.count : 0,
        latestComments: summary ? summary.latest : [],
      });
    };

    return res.status(200).json({
      pinned: page.pinned.map(serialize),
      announcements: page.announcements.map(serialize),
      nextCursor: page.nextCursor,
    });
  } catch (err) {
    return serverError(res, 'fetching announcements', err);
  }
}

/**
 * GET /api/announcement/:announcementId
 * Members only. The announcement and all its comments, oldest first.
 */
export async function getAnnouncement(req, res) {
  try {
    const loaded = await loadForCaller(req, res);
    if (!loaded) return undefined;
    const { announcement, viewer } = loaded;

    const comments = await AnnouncementComment.find({ announcement: announcement._id })
      .sort({ createdAt: 1, _id: 1 })
      .populate('user', USER_FIELDS)
      .lean();

    return res.status(200).json({
      announcement: serializeAnnouncement(announcement, { ...viewer, commentCount: comments.length }),
      comments: comments.map((c) => serializeComment(c, viewer)),
    });
  } catch (err) {
    return serverError(res, 'fetching announcement', err);
  }
}

/**
 * POST /api/announcement/create  { club, title, content }
 * Club admins only. Notifies every other member.
 */
export async function createAnnouncement(req, res) {
  try {
    const { club, title, content } = req.body;
    if (!isValidId(club)) return res.status(400).json({ message: 'Invalid club id' });
    const invalid = textError(title, TITLE_RULES) || textError(content, CONTENT_RULES);
    if (invalid) return res.status(400).json({ message: invalid });

    const { isAdmin } = await clubAccess(club, req.user._id);
    if (!isAdmin) return res.status(403).json({ message: notAdmin('post') });

    const announcement = await Announcement.create({
      club,
      title: title.trim(),
      content: content.trim(),
      createdBy: req.user._id,
    });
    await announcement.populate('createdBy', USER_FIELDS);

    await notifySafely('announcement', async () => {
      const clubDoc = await Club.findById(club, 'clubName').lean();
      if (clubDoc) await createAnnouncementPostedNotifications(announcement, clubDoc, req.user._id);
    });

    return res.status(201).json({
      announcement: serializeAnnouncement(announcement, { viewerId: req.user._id, isAdmin }),
    });
  } catch (err) {
    return serverError(res, 'creating announcement', err);
  }
}

/**
 * PUT /api/announcement/:announcementId  { title?, content? }
 * Club admins only. Marks the announcement edited when something changed.
 */
export async function updateAnnouncement(req, res) {
  try {
    const loaded = await loadForCaller(req, res, 'edit');
    if (!loaded) return undefined;
    const { announcement, viewer } = loaded;

    const { title, content } = req.body;
    if (title === undefined && content === undefined) {
      return res.status(400).json({ message: 'Nothing to update' });
    }
    const invalid =
      (title !== undefined && textError(title, TITLE_RULES)) ||
      (content !== undefined && textError(content, CONTENT_RULES));
    if (invalid) return res.status(400).json({ message: invalid });

    let changed = false;
    if (title !== undefined && title.trim() !== announcement.title) {
      announcement.title = title.trim();
      changed = true;
    }
    if (content !== undefined && content.trim() !== announcement.content) {
      announcement.content = content.trim();
      changed = true;
    }
    if (changed) {
      announcement.editedAt = new Date();
      await announcement.save();
    }

    return res.status(200).json({ announcement: await present(announcement, viewer) });
  } catch (err) {
    return serverError(res, 'updating announcement', err);
  }
}

/**
 * PATCH /api/announcement/:announcementId/pin  { pinned: boolean }
 * Club admins only. Pinning again moves it to the top of the pinned group.
 */
export async function setPinned(req, res) {
  try {
    const loaded = await loadForCaller(req, res, 'pin');
    if (!loaded) return undefined;
    const { announcement, viewer } = loaded;

    const { pinned } = req.body;
    if (typeof pinned !== 'boolean') {
      return res.status(400).json({ message: 'pinned must be a boolean' });
    }

    announcement.pinned = pinned;
    announcement.pinnedAt = pinned ? new Date() : null;
    await announcement.save();

    return res.status(200).json({ announcement: await present(announcement, viewer) });
  } catch (err) {
    return serverError(res, 'pinning announcement', err);
  }
}

/**
 * DELETE /api/announcement/:announcementId
 * Club admins only. Deletes its comments too.
 */
export async function deleteAnnouncement(req, res) {
  try {
    const loaded = await loadForCaller(req, res, 'delete');
    if (!loaded) return undefined;
    const { announcement } = loaded;

    await AnnouncementComment.deleteMany({ announcement: announcement._id });
    await announcement.deleteOne();

    return res.status(200).json({ success: true });
  } catch (err) {
    return serverError(res, 'deleting announcement', err);
  }
}

/**
 * POST /api/announcement/:announcementId/comments  { text }
 * Club members. Notifies the announcement's author unless they wrote it.
 */
export async function addComment(req, res) {
  try {
    const loaded = await loadForCaller(req, res);
    if (!loaded) return undefined;
    const { announcement, viewer } = loaded;

    const invalid = textError(req.body.text, COMMENT_RULES);
    if (invalid) return res.status(400).json({ message: invalid });

    const comment = await AnnouncementComment.create({
      announcement: announcement._id,
      club: announcement.club,
      user: req.user._id,
      text: req.body.text.trim(),
    });
    await comment.populate('user', USER_FIELDS);
    const commentCount = await AnnouncementComment.countDocuments({ announcement: announcement._id });

    if (comment.user) {
      await notifySafely('comment', () => createAnnouncementCommentNotification(announcement, comment.user));
    }

    return res.status(201).json({ comment: serializeComment(comment, viewer), commentCount });
  } catch (err) {
    return serverError(res, 'adding comment', err);
  }
}

/**
 * DELETE /api/announcement/:announcementId/comments/:commentId
 * The comment's author or a club admin.
 */
export async function deleteComment(req, res) {
  try {
    if (!isValidId(req.params.commentId)) return res.status(400).json({ message: 'Invalid id' });
    const loaded = await loadForCaller(req, res);
    if (!loaded) return undefined;
    const { announcement, isAdmin } = loaded;

    const comment = await AnnouncementComment.findOne({
      _id: req.params.commentId,
      announcement: announcement._id,
    });
    if (!comment) return res.status(404).json({ message: 'Comment not found' });

    if (!isAdmin && String(comment.user) !== String(req.user._id)) {
      return res.status(403).json({ message: 'Only the comment author or club admins can delete a comment' });
    }

    await comment.deleteOne();
    const commentCount = await AnnouncementComment.countDocuments({ announcement: announcement._id });
    return res.status(200).json({ success: true, commentCount });
  } catch (err) {
    return serverError(res, 'deleting comment', err);
  }
}
