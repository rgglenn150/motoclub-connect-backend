import { expect } from 'chai';
import fs from 'fs';
import os from 'os';
import path from 'path';
import mongoose from 'mongoose';
import { ensureConnection } from './setup.js';
import User from '../models/UserModel.js';
import Club from '../models/ClubModel.js';
import Member from '../models/MemberModel.js';
import Event from '../models/EventModel.js';
import { migrateStatsData } from '../utils/migrateStatsData.js';

// Spec 011 FR-003: the one-off data fix, membership step. It works on the
// whole test database, so assertions look only at this suite's fixtures.
describe('Stats data fix: memberships (spec 011)', () => {
  const tag = new mongoose.Types.ObjectId().toString().slice(-8);
  let rider;
  let club;
  let validMember;
  let orphan;
  let noUser;
  let backupDir;
  const lines = [];
  const log = (line) => lines.push(String(line));

  const ids = (docs) => docs.map((d) => String(d._id));

  before(async () => {
    await ensureConnection();
    rider = await User.create({
      email: `rider-${tag}@migrate011.test`,
      username: `rider-${tag}`,
      password: 'x',
    });
    club = await Club.create({
      clubName: `club-${tag}`,
      description: 'spec 011',
      createdBy: rider._id,
      geolocation: { latitude: 10.72, longitude: 122.56 },
    });
    validMember = await Member.create({ user: rider._id, club: club._id });
    orphan = await Member.create({
      user: rider._id,
      club: new mongoose.Types.ObjectId(),
    });
    // A legacy seed doc with no user: bypass validation like the real one did.
    const res = await Member.collection.insertOne({
      club: club._id,
      name: 'Club Admin',
      roles: ['member'],
    });
    noUser = { _id: res.insertedId };
    backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate011-'));
  });

  after(async () => {
    await Member.deleteMany({
      _id: { $in: [validMember._id, orphan._id, noUser._id] },
    });
    await Club.deleteOne({ _id: club._id });
    await User.deleteOne({ _id: rider._id });
    fs.rmSync(backupDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    lines.length = 0;
  });

  it('dry run reports orphaned and user-less memberships and changes nothing', async () => {
    const result = await migrateStatsData({ apply: false, backupDir, log });
    const reported = ids(result.memberships);
    expect(reported).to.include(String(orphan._id));
    expect(reported).to.include(String(noUser._id));
    expect(reported).not.to.include(String(validMember._id));
    expect(result.applied).to.equal(false);
    expect(result.backupFile).to.equal(null);
    expect(
      await Member.countDocuments({ _id: { $in: [orphan._id, noUser._id] } })
    ).to.equal(2);
    expect(lines.join('\n')).to.include(String(orphan._id));
    expect(fs.readdirSync(backupDir)).to.have.length(0);
  });

  it('--user prints the rider stats as they will read after the fix', async () => {
    const result = await migrateStatsData({
      apply: false,
      backupDir,
      log,
      userId: rider._id,
    });
    expect(result.userStats.clubs).to.equal(1);
    expect(lines.join('\n')).to.match(/clubs:\s*1/i);
  });

  it('stops before deleting when the backup cannot be written', async () => {
    let error;
    try {
      await migrateStatsData({
        apply: true,
        backupDir: path.join(backupDir, 'missing', 'dir'),
        log,
      });
    } catch (err) {
      error = err;
    }
    expect(error).to.be.an('error');
    expect(
      await Member.countDocuments({ _id: { $in: [orphan._id, noUser._id] } })
    ).to.equal(2);
  });

  it('--apply backs up then deletes exactly those memberships', async () => {
    const result = await migrateStatsData({ apply: true, backupDir, log });
    expect(result.applied).to.equal(true);
    expect(result.backupFile).to.be.a('string');
    const backup = JSON.parse(fs.readFileSync(result.backupFile, 'utf8'));
    expect(ids(backup.memberships)).to.include.members([
      String(orphan._id),
      String(noUser._id),
    ]);
    expect(
      await Member.countDocuments({ _id: { $in: [orphan._id, noUser._id] } })
    ).to.equal(0);
    expect(await Member.countDocuments({ _id: validMember._id })).to.equal(1);
  });

  it('a second --apply finds nothing', async () => {
    const result = await migrateStatsData({ apply: true, backupDir, log });
    expect(result.memberships).to.have.length(0);
  });
});

// Spec 011 FR-005: the event step adds each creator to their own event.
describe('Stats data fix: event creators (spec 011)', () => {
  const tag = new mongoose.Types.ObjectId().toString().slice(-8);
  const HOUR = 3600 * 1000;
  let creator;
  let guest;
  let missing;
  let fine;
  let backupDir;
  const log = () => {};

  before(async () => {
    await ensureConnection();
    [creator, guest] = await Promise.all(
      ['creator', 'guest'].map((n) =>
        User.create({
          email: `${n}-${tag}@migrate011.test`,
          username: `${n}-${tag}`,
          password: 'x',
        })
      )
    );
    const base = {
      description: 'spec 011',
      scope: 'club',
      club: new mongoose.Types.ObjectId(),
      eventType: 'ride',
      createdBy: creator._id,
      startTime: new Date(Date.now() - 30 * HOUR),
      endTime: new Date(Date.now() - 26 * HOUR),
    };
    // As old club events are: creator not attending, count out of step.
    missing = await Event.create({
      ...base,
      name: `missing-${tag}`,
      attendees: [guest._id],
      attendeeCount: 0,
    });
    fine = await Event.create({
      ...base,
      name: `fine-${tag}`,
      attendees: [creator._id],
      attendeeCount: 1,
    });
    backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate011-'));
  });

  after(async () => {
    await Event.deleteMany({ _id: { $in: [missing._id, fine._id] } });
    await User.deleteMany({ _id: { $in: [creator._id, guest._id] } });
    fs.rmSync(backupDir, { recursive: true, force: true });
  });

  it('dry run lists events whose creator is not attending and changes nothing', async () => {
    const result = await migrateStatsData({ apply: false, backupDir, log });
    const listed = result.events.map((e) => String(e._id));
    expect(listed).to.include(String(missing._id));
    expect(listed).not.to.include(String(fine._id));
    const ev = await Event.findById(missing._id);
    expect(ev.attendees.map(String)).to.deep.equal([String(guest._id)]);
  });

  it('--user previews rides as they will read after the fix', async () => {
    const result = await migrateStatsData({
      apply: false,
      backupDir,
      log,
      userId: creator._id,
    });
    expect(result.userStats.rides).to.equal(2);
  });

  it('--apply adds the creator once and recomputes the attendee count', async () => {
    await migrateStatsData({ apply: true, backupDir, log });
    const ev = await Event.findById(missing._id);
    expect(ev.attendees.map(String)).to.deep.equal([
      String(guest._id),
      String(creator._id),
    ]);
    expect(ev.attendeeCount).to.equal(2);
    const untouched = await Event.findById(fine._id);
    expect(untouched.attendees).to.have.length(1);
    expect(untouched.attendeeCount).to.equal(1);
  });

  it('a second run finds no events to fix', async () => {
    const result = await migrateStatsData({ apply: true, backupDir, log });
    expect(result.events).to.have.length(0);
  });
});
