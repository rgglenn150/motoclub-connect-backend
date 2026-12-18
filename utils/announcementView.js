// One response shape for every announcement route (spec 017 FR-012, research R4).
// canManage / canDelete are UX hints only: the controller enforces every action.

export const FORMER_MEMBER = Object.freeze({ _id: null, username: 'Former member' });

const iso = (date) => (date ? new Date(date).toISOString() : null);
const idOf = (ref) => (ref && ref._id !== undefined ? ref._id : ref);
const sameId = (a, b) => a != null && b != null && String(a) === String(b);

/** A populated user → { _id, username }; a deleted account (populated as null) → Former member. */
export function serializePerson(user) {
  if (!user) return { ...FORMER_MEMBER };
  const name = user.username || [user.firstName, user.lastName].filter(Boolean).join(' ') || 'Unknown User';
  return { _id: String(user._id), username: name };
}

export function serializeComment(comment, { viewerId, isAdmin }) {
  const authorId = idOf(comment.user);
  return {
    _id: String(comment._id),
    announcement: String(idOf(comment.announcement)),
    user: serializePerson(comment.user),
    text: comment.text,
    createdAt: iso(comment.createdAt),
    canDelete: Boolean(isAdmin) || sameId(authorId, viewerId),
  };
}

export function serializeAnnouncement(
  announcement,
  { viewerId, isAdmin, commentCount = 0, latestComments = [] }
) {
  return {
    _id: String(announcement._id),
    club: String(idOf(announcement.club)),
    title: announcement.title,
    content: announcement.content,
    pinned: Boolean(announcement.pinned),
    pinnedAt: iso(announcement.pinnedAt),
    editedAt: iso(announcement.editedAt),
    createdAt: iso(announcement.createdAt),
    createdBy: serializePerson(announcement.createdBy),
    commentCount,
    latestComments: latestComments.map((c) => serializeComment(c, { viewerId, isAdmin })),
    canManage: Boolean(isAdmin),
  };
}
