import Event from '../models/EventModel.js';
import { eventTimeFilter } from './eventTimeFilter.js';

/**
 * Upcoming event counts for a page of clubs (spec 021), using the same rule as
 * the club Events tab (spec 010). Private events count too (spec 021 D3); only
 * the number is returned.
 *
 * @param {Array} clubIds - the page's club ids
 * @param {Date} [now]
 * @returns {Promise<Map<string, number>>} club id → count; clubs with none are absent
 */
export async function upcomingEventCounts(clubIds, now = new Date()) {
  if (!clubIds.length) return new Map();

  const rows = await Event.aggregate([
    { $match: { $and: [{ club: { $in: clubIds } }, eventTimeFilter('upcoming', now).match] } },
    { $group: { _id: '$club', count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), row.count]));
}
