import mongoose from 'mongoose';
import Announcement from '../models/AnnouncementModel.js';
import Member from '../models/MemberModel.js';

const { Types } = mongoose;

const isValidId = (id) => Types.ObjectId.isValid(id);

async function getMembership(clubId, userId) {
  return Member.findOne({ club: clubId, user: userId });
}

async function isClubAdmin(clubId, userId) {
  const membership = await Member.findOne({ club: clubId, user: userId, roles: 'admin' });
  return !!membership;
}

async function loadAnnouncementForUser(announcementId, userId) {
  const announcement = await Announcement.findById(announcementId).populate(
    'createdBy',
    'username'
  );
  if (!announcement) return { error: 'not_found' };

  const membership = await getMembership(announcement.club, userId);
  if (!membership) return { error: 'forbidden' };

  return { announcement, isAdmin: membership.roles.includes('admin') };
}

/**
 * GET /api/announcement/club/:clubId
 * Members only. Pinned first (most recently pinned on top), then newest.
 */
export async function getClubAnnouncements(req, res) {
  try {
    const { clubId } = req.params;
    if (!isValidId(clubId)) {
      return res.status(400).json({ message: 'Invalid club id' });
    }

    const membership = await getMembership(clubId, req.user._id);
    if (!membership) {
      return res.status(403).json({ message: 'Only club members can view announcements' });
    }

    const announcements = await Announcement.find({ club: clubId })
      .populate('createdBy', 'username')
      .populate('comments.user', 'username')
      .sort({ pinned: -1, createdAt: -1 });

    return res.status(200).json({ announcements });
  } catch (err) {
    console.error('Error fetching announcements:', err.message);
    return res.status(500).json({ message: 'Server Error', error: err.message });
  }
}

/**
 * POST /api/announcement/create  { club, title, content }
 * Club admins only.
 */
export async function createAnnouncement(req, res) {
  try {
    const { club, title, content } = req.body;
    if (!isValidId(club)) {
      return res.status(400).json({ message: 'Invalid club id' });
    }
    if (!title || !String(title).trim()) {
      return res.status(400).json({ message: 'Title is required' });
    }
    if (!content || !String(content).trim()) {
      return res.status(400).json({ message: 'Content is required' });
    }

    if (!(await isClubAdmin(club, req.user._id))) {
      return res.status(403).json({ message: 'Only club admins can create announcements' });
    }

    const announcement = await Announcement.create({
      club,
      title: String(title).trim(),
      content: String(content).trim(),
      createdBy: req.user._id,
    });

    return res.status(201).json(announcement);
  } catch (err) {
    if (err.name === 'ValidationError') {
      return res.status(400).json({ message: err.message });
    }
    console.error('Error creating announcement:', err.message);
    return res.status(500).json({ message: 'Server Error', error: err.message });
  }
}

/**
 * PUT /api/announcement/:announcementId  { title, content }
 * Club admins only.
 */
export async function updateAnnouncement(req, res) {
  try {
    const { announcementId } = req.params;
    if (!isValidId(announcementId)) {
      return res.status(400).json({ message: 'Invalid announcement id' });
    }

    const { error, announcement, isAdmin } = await loadAnnouncementForUser(
      announcementId,
      req.user._id
    );
    if (error === 'not_found') return res.status(404).json({ message: 'Announcement not found' });
    if (error === 'forbidden') {
      return res.status(403).json({ message: 'Only club members can view announcements' });
    }
    if (!isAdmin) {
      return res.status(403).json({ message: 'Only club admins can edit announcements' });
    }

    const { title, content } = req.body;
    if (title !== undefined) {
      if (!String(title).trim()) return res.status(400).json({ message: 'Title is required' });
      announcement.title = String(title).trim();
    }
    if (content !== undefined) {
      if (!String(content).trim()) return res.status(400).json({ message: 'Content is required' });
      announcement.content = String(content).trim();
    }

    await announcement.save();
    return res.status(200).json(announcement);
  } catch (err) {
    if (err.name === 'ValidationError') {
      return res.status(400).json({ message: err.message });
    }
    console.error('Error updating announcement:', err.message);
    return res.status(500).json({ message: 'Server Error', error: err.message });
  }
}

/**
 * PATCH /api/announcement/:announcementId/pin  { pinned: boolean }
 * Club admins only.
 */
export async function setPinned(req, res) {
  try {
    const { announcementId } = req.params;
    if (!isValidId(announcementId)) {
      return res.status(400).json({ message: 'Invalid announcement id' });
    }

    const { pinned } = req.body;
    if (typeof pinned !== 'boolean') {
      return res.status(400).json({ message: 'pinned must be a boolean' });
    }

    const { error, announcement, isAdmin } = await loadAnnouncementForUser(
      announcementId,
      req.user._id
    );
    if (error === 'not_found') return res.status(404).json({ message: 'Announcement not found' });
    if (error === 'forbidden') {
      return res.status(403).json({ message: 'Only club members can view announcements' });
    }
    if (!isAdmin) {
      return res.status(403).json({ message: 'Only club admins can pin announcements' });
    }

    announcement.pinned = pinned;
    announcement.pinnedAt = pinned ? new Date() : null;
    await announcement.save();

    return res.status(200).json(announcement);
  } catch (err) {
    console.error('Error pinning announcement:', err.message);
    return res.status(500).json({ message: 'Server Error', error: err.message });
  }
}

/**
 * DELETE /api/announcement/:announcementId
 * Club admins only.
 */
export async function deleteAnnouncement(req, res) {
  try {
    const { announcementId } = req.params;
    if (!isValidId(announcementId)) {
      return res.status(400).json({ message: 'Invalid announcement id' });
    }

    const { error, announcement, isAdmin } = await loadAnnouncementForUser(
      announcementId,
      req.user._id
    );
    if (error === 'not_found') return res.status(404).json({ message: 'Announcement not found' });
    if (error === 'forbidden') {
      return res.status(403).json({ message: 'Only club members can view announcements' });
    }
    if (!isAdmin) {
      return res.status(403).json({ message: 'Only club admins can delete announcements' });
    }

    await announcement.deleteOne();
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('Error deleting announcement:', err.message);
    return res.status(500).json({ message: 'Server Error', error: err.message });
  }
}

/**
 * POST /api/announcement/:announcementId/comments  { text }
 * Club members only (any role).
 */
export async function addComment(req, res) {
  try {
    const { announcementId } = req.params;
    if (!isValidId(announcementId)) {
      return res.status(400).json({ message: 'Invalid announcement id' });
    }

    const { text } = req.body;
    if (!text || !String(text).trim()) {
      return res.status(400).json({ message: 'Comment text is required' });
    }

    const { error, announcement } = await loadAnnouncementForUser(announcementId, req.user._id);
    if (error === 'not_found') return res.status(404).json({ message: 'Announcement not found' });
    if (error === 'forbidden') {
      return res.status(403).json({ message: 'Only club members can comment' });
    }

    announcement.comments.push({ user: req.user._id, text: String(text).trim() });
    await announcement.save();

    // Re-populate the new comment's user for the response
    await announcement.populate('comments.user', 'username');
    return res.status(201).json(announcement);
  } catch (err) {
    if (err.name === 'ValidationError') {
      return res.status(400).json({ message: err.message });
    }
    console.error('Error adding comment:', err.message);
    return res.status(500).json({ message: 'Server Error', error: err.message });
  }
}

/**
 * DELETE /api/announcement/:announcementId/comments/:commentId
 * Comment author or club admins.
 */
export async function deleteComment(req, res) {
  try {
    const { announcementId, commentId } = req.params;
    if (!isValidId(announcementId) || !isValidId(commentId)) {
      return res.status(400).json({ message: 'Invalid id' });
    }

    const { error, announcement, isAdmin } = await loadAnnouncementForUser(
      announcementId,
      req.user._id
    );
    if (error === 'not_found') return res.status(404).json({ message: 'Announcement not found' });
    if (error === 'forbidden') {
      return res.status(403).json({ message: 'Only club members can view announcements' });
    }

    const comment = announcement.comments.id(commentId);
    if (!comment) return res.status(404).json({ message: 'Comment not found' });

    const isAuthor = comment.user.toString() === req.user._id.toString();
    if (!isAuthor && !isAdmin) {
      return res.status(403).json({ message: 'Only the comment author or club admins can delete a comment' });
    }

    comment.deleteOne();
    await announcement.save();
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('Error deleting comment:', err.message);
    return res.status(500).json({ message: 'Server Error', error: err.message });
  }
}
