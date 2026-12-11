/**
 * One-off data fix for the Me-page stats (spec 011, research R5).
 *
 *   node utils/migrateStatsData.js                  dry run: list what would change
 *   node utils/migrateStatsData.js --user <id>      also preview that rider's stats
 *   node utils/migrateStatsData.js --apply          back up, then change
 *
 * Steps:
 *   1. Remove memberships whose club no longer exists, and memberships with no
 *      user (FR-003).
 *   2. Add each event's creator to its attendees when missing, and recompute
 *      attendeeCount from the attendees (FR-005).
 *
 * Every step is idempotent. --apply writes the full documents it deletes to
 * migrate-stats-backup-<timestamp>.json first and stops if it can't.
 */
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import Club from '../models/ClubModel.js';
import Member from '../models/MemberModel.js';
import Event from '../models/EventModel.js';
import { getStatsForUser } from './userStats.js';

/** Memberships whose club doesn't exist, or that have no user. */
export async function findBrokenMemberships() {
  return Member.aggregate([
    {
      $lookup: {
        from: Club.collection.name,
        localField: 'club',
        foreignField: '_id',
        as: 'clubDoc',
      },
    },
    { $match: { $or: [{ clubDoc: { $size: 0 } }, { user: null }] } },
    { $project: { clubDoc: 0 } },
  ]);
}

/** Events whose creator isn't among the attendees. */
export async function findEventsMissingCreator() {
  return Event.find(
    {
      $expr: { $not: { $in: ['$createdBy', { $ifNull: ['$attendees', []] }] } },
    },
    { name: 1, createdBy: 1, attendeeCount: 1 }
  ).lean();
}

async function addCreatorsToEvents(events) {
  let changed = 0;
  for (const e of events) {
    // Filtered on "creator still missing", so a rerun can't add them twice.
    const res = await Event.updateOne(
      { _id: e._id, attendees: { $ne: e.createdBy } },
      [
        {
          $set: {
            attendees: {
              $concatArrays: [{ $ifNull: ['$attendees', []] }, ['$createdBy']],
            },
          },
        },
        { $set: { attendeeCount: { $size: '$attendees' } } },
      ]
    );
    changed += res.modifiedCount;
  }
  return changed;
}

function writeBackup(backupDir, data) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(backupDir, `migrate-stats-backup-${stamp}.json`);
  // Throws if the directory is missing or not writable: nothing is deleted then.
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { flag: 'wx' });
  return file;
}

/**
 * @param {object} options
 * @param {boolean} [options.apply=false]  change data; otherwise only report
 * @param {string} [options.backupDir=process.cwd()]
 * @param {string|import('mongoose').Types.ObjectId} [options.userId]  preview a rider's stats
 * @param {(line: string) => void} [options.log=console.log]
 */
export async function migrateStatsData({
  apply = false,
  backupDir = process.cwd(),
  userId,
  log = console.log,
} = {}) {
  log(
    apply
      ? '== Spec 011 stats data fix: APPLY'
      : '== Spec 011 stats data fix: dry run'
  );

  const memberships = await findBrokenMemberships();
  log(`\n1. Memberships to remove: ${memberships.length}`);
  for (const m of memberships) {
    log(
      `   member ${m._id}  club ${m.club ?? '-'}  user ${m.user ?? '(none)'}`
    );
  }

  let backupFile = null;
  if (apply && memberships.length > 0) {
    backupFile = writeBackup(backupDir, { createdAt: new Date(), memberships });
    log(`\nBackup written: ${backupFile}`);
    const res = await Member.deleteMany({
      _id: { $in: memberships.map((m) => m._id) },
    });
    log(`Removed ${res.deletedCount} memberships`);
  }

  const events = await findEventsMissingCreator();
  log(`\n2. Events whose creator isn't attending: ${events.length}`);
  for (const e of events) {
    log(`   event ${e._id}  "${e.name}"  creator ${e.createdBy}`);
  }
  if (apply && events.length > 0) {
    log(`Fixed ${await addCreatorsToEvents(events)} events`);
  }

  let userStats = null;
  if (userId) {
    // Before --apply the creators aren't attendees yet: count what they created.
    userStats = await getStatsForUser(userId, new Date(), {
      countCreated: !apply,
    });
    log(
      `\nRider ${userId} after the fix: clubs: ${userStats.clubs}, rides: ${userStats.rides}, ` +
        `km: ${userStats.kmRidden ?? '-'}`
    );
  }

  log(
    `\nSummary: ${memberships.length} memberships, ${events.length} events` +
      (apply ? ' changed.' : ' would change. Nothing changed (dry run).')
  );
  return { applied: apply, memberships, events, backupFile, userStats };
}

function parseArgs(argv) {
  const args = { apply: argv.includes('--apply') };
  const i = argv.indexOf('--user');
  if (i !== -1) {
    const id = argv[i + 1];
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      throw new Error('--user needs a valid user id');
    }
    args.userId = new mongoose.Types.ObjectId(id);
  }
  return args;
}

async function main() {
  dotenv.config();
  const uri = process.env.MONGO_URI || process.env.MONGO_LOCAL_URI;
  if (!uri) throw new Error('Set MONGO_URI or MONGO_LOCAL_URI');
  const args = parseArgs(process.argv.slice(2));
  await mongoose.connect(uri);
  try {
    await migrateStatsData(args);
  } finally {
    await mongoose.disconnect();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((err) => {
    console.error('Data fix failed:', err.message);
    process.exit(1);
  });
}
