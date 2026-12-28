import { expect } from '../expect.js';
import {
  calendarDate,
  formatCalendarDate,
  isCalendarDate,
  orderNumber,
} from '../../domain/dates.js';

it("knows the shop's calendar day, not the computer's (003)", () => {
  const evening = new Date('2026-12-26T16:30:00Z'); // half past midnight on the 27th in Manila
  expect(calendarDate(evening, 'Asia/Manila')).toBe('2026-12-27');
  expect(calendarDate(evening, 'UTC')).toBe('2026-12-26');
});
it('shows and checks calendar dates', () => {
  expect(formatCalendarDate('2026-12-07')).toBe('7 Dec 2026');
  expect(
    [
      '2026-02-28',
      '2028-02-29',
      '2026-02-29',
      '2026-13-01',
      '27/12/2026',
      '',
    ].map(isCalendarDate)
  ).toEqual([true, true, false, false, false, false]);
  expect(orderNumber(3)).toBe('O-0003');
});
