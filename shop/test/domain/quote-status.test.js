import { expect } from '../expect.js';
import {
  canChangeStatus,
  canDelete,
  isLocked,
  nextStatuses,
  QUOTE_STATUSES,
  statusAfterUndo,
} from '../../domain/quote-status.js';

it('allows exactly these status changes (FR-013)', () => {
  const allowed = QUOTE_STATUSES.flatMap((from) =>
    QUOTE_STATUSES.filter((to) => canChangeStatus(from, to)).map(
      (to) => `${from}>${to}`
    )
  );
  expect(allowed.sort()).toEqual([
    'draft>accepted',
    'draft>declined',
    'draft>sent',
    'sent>accepted',
    'sent>declined',
  ]);
});
it('offers only Accepted and Declined after sending (US4 AC8)', () =>
  expect(nextStatuses('sent')).toEqual(['accepted', 'declined']));
it('locks decided quotes', () =>
  expect(QUOTE_STATUSES.filter(isLocked)).toEqual(['accepted', 'declined']));
it('deletes anything but an accepted quote (003 FR-023)', () =>
  expect(QUOTE_STATUSES.filter(canDelete)).toEqual([
    'draft',
    'sent',
    'declined',
  ]));
it('undoes a decision back to where the quote was (003 FR-022)', () => {
  for (const status of ['accepted', 'declined'])
    expect([
      statusAfterUndo(status, true),
      statusAfterUndo(status, false),
    ]).toEqual(['sent', 'draft']);
  for (const status of ['draft', 'sent'])
    expect(statusAfterUndo(status, true)).toBeNull();
});
