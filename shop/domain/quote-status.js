export const QUOTE_STATUSES = ['draft', 'sent', 'accepted', 'declined'];

const NEXT = {
  draft: ['sent', 'accepted', 'declined'],
  sent: ['accepted', 'declined'],
  accepted: [],
  declined: [],
};

export const nextStatuses = (from) => NEXT[from];
export const canChangeStatus = (from, to) => NEXT[from].includes(to);
/** A decided quote can be read and copied, but not edited until the decision is undone. */
export const isLocked = (status) => NEXT[status].length === 0;
/** An accepted quote has an order, so it is undone first. */
export const canDelete = (status) => status !== 'accepted';

/** Where a decided quote goes when the decision was a mistake. Null when there is nothing to undo. */
export const statusAfterUndo = (status, wasSent) =>
  isLocked(status) ? (wasSent ? 'sent' : 'draft') : null;
