/**
 * A rider's Me-page stats (spec 011), shared by GET /api/user/me/stats and the
 * one-off data fix (utils/migrateStatsData.js). Never stored: worked out on
 * every request.
 */
import mongoose from 'mongoose';
import Member from '../models/MemberModel.js';
import Event from '../models/EventModel.js';
import Club from '../models/ClubModel.js';
import { eventTimeFilter } from './eventTimeFilter.js';

/**
 * Existing clubs the rider is a member or admin of (FR-001, research R3).
 * Memberships whose club no longer exists don't count, even before the
 * one-off cleanup has removed them.
 */
export async function countClubs(userId) {
  const clubIds = await Member.distinct('club', { user: userId });
  if (clubIds.length === 0) return 0;
  return Club.countDocuments({ _id: { $in: clubIds } });
}

/**
 * Rides and KM Ridden over the same set of ride events: rides the rider
 * attends that have ended (FR-006, spec 010 D2 via eventTimeFilter).
 * @returns {Promise<{ rides: number, kmRidden: number|null }>}
 */
export async function rideStats(
  userId,
  now = new Date(),
  { countCreated = false } = {}
) {
  const { match: ended } = eventTimeFilter('past', now);
  const id = toObjectId(userId);
  // countCreated previews the numbers the data fix will produce, before it has
  // made creators attendees (utils/migrateStatsData.js --user).
  const who = countCreated
    ? { $or: [{ attendees: id }, { createdBy: id }] }
    : { attendees: id };
  const [row] = await Event.aggregate([
    { $match: { eventType: 'ride', ...who } },
    { $match: ended },
    {
      $group: {
        _id: null,
        rides: { $sum: 1 },
        // $sum skips missing and null distances (FR-011, research R2)
        km: { $sum: '$distanceKm' },
        withKm: { $sum: { $cond: [{ $isNumber: '$distanceKm' }, 1, 0] } },
      },
    },
  ]);
  if (!row) return { rides: 0, kmRidden: null };
  // No distances at all shows a dash; distances adding up to 0 show 0 (D5).
  const kmRidden = row.withKm > 0 ? Math.round(row.km * 10) / 10 : null;
  return { rides: row.rides, kmRidden };
}

// Aggregations don't cast like queries do.
function toObjectId(id) {
  return id instanceof mongoose.Types.ObjectId
    ? id
    : new mongoose.Types.ObjectId(String(id));
}

export async function getStatsForUser(userId, now = new Date(), options = {}) {
  const [clubs, ride] = await Promise.all([
    countClubs(userId),
    rideStats(userId, now, options),
  ]);
  return { rides: ride.rides, kmRidden: ride.kmRidden, clubs };
}
