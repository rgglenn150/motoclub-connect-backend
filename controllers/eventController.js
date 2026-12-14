import mongoose from 'mongoose';
import Event from '../models/EventModel.js';
import Club from '../models/ClubModel.js';
import Member from '../models/MemberModel.js';
import Notification from '../models/NotificationModel.js';
import { validationResult } from 'express-validator';
import cloudinary from '../utils/cloudinary.js';
import sharp from 'sharp';
import { parseEventFilter, eventTimeFilter } from '../utils/eventTimeFilter.js';
import { parseDistanceKm, DISTANCE_MESSAGE } from '../utils/eventDistance.js';

const NOT_A_RIDE_MESSAGE = 'Only ride events can have a distance';

function getUserDisplayName(user) {
  if (!user) return 'Unknown User';
  return (
    user.username ||
    (user.firstName && user.lastName
      ? `${user.firstName} ${user.lastName}`
      : user.name || 'Unknown User')
  );
}

export async function createEvent(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }

  const {
    name,
    description,
    startTime,
    endTime,
    location,
    geolocation,
    eventType,
    club,
    imageUrl,
    imagePublicId,
    isPrivate,
    scope,
    maxAttendees,
    distanceKm,
  } = req.body;
  console.log('Creating event with data:', req.body);
  try {
    // Spec 012 FR-001/FR-002: a club event needs an existing club, and only
    // an admin of that club may create it. Checked before anything else so a
    // refusal saves nothing (research R2).
    if (scope !== 'global') {
      if (typeof club !== 'string' || !/^[0-9a-fA-F]{24}$/.test(club)) {
        return res.status(400).json({ message: 'A club event needs a valid club' });
      }
      if (!(await Club.exists({ _id: club }))) {
        return res.status(404).json({ message: 'Club not found' });
      }
      if (!(await isAdminOfClub(club, req.user._id))) {
        return res.status(403).json({ message: 'Only club admins can create club events' });
      }
    }

    // Build geolocation object if provided
    const geolocationData = {};
    if (geolocation) {
      if (geolocation.latitude !== undefined) {
        geolocationData.latitude = geolocation.latitude;
      }
      if (geolocation.longitude !== undefined) {
        geolocationData.longitude = geolocation.longitude;
      }
      if (geolocation.placeName !== undefined) {
        geolocationData.placeName = geolocation.placeName;
      }
    }

    const eventScope = scope === 'global' ? 'global' : 'club';

    // Validate maxAttendees if provided
    let normalizedMax = null;
    if (maxAttendees !== undefined && maxAttendees !== null && maxAttendees !== '') {
      const n = parseInt(maxAttendees, 10);
      if (isNaN(n) || n <= 0) {
        return res
          .status(400)
          .json({ message: 'maxAttendees must be a positive integer or null' });
      }
      normalizedMax = n;
    }

    // Optional ride distance (spec 011 FR-007)
    const distance = parseDistanceKm(distanceKm);
    if (!distance.ok) {
      return res.status(400).json({ message: distance.message });
    }
    if (distance.value !== null && eventType !== 'ride') {
      return res.status(400).json({ message: NOT_A_RIDE_MESSAGE });
    }

    const eventDoc = {
      name,
      description,
      startTime,
      endTime,
      location,
      ...(Object.keys(geolocationData).length > 0 && { geolocation: geolocationData }),
      eventType,
      createdBy: req.user._id,
      scope: eventScope,
      ...(imageUrl && { imageUrl }),
      ...(imagePublicId && { imagePublicId }),
      ...(distance.value !== null && { distanceKm: distance.value }),
    };

    if (eventScope === 'global') {
      eventDoc.isPrivate = false;
      eventDoc.attendees = [req.user._id];
      eventDoc.attendeeCount = 1;
      eventDoc.maxAttendees = normalizedMax;
      // ignore club for global events
    } else {
      eventDoc.club = club;
      // The creator attends their own club event too (spec 011 FR-004).
      eventDoc.attendees = [req.user._id];
      eventDoc.attendeeCount = 1;
      if (isPrivate !== undefined) eventDoc.isPrivate = isPrivate;
      if (normalizedMax !== null) eventDoc.maxAttendees = normalizedMax;
    }

    const newEvent = new Event(eventDoc);
    await newEvent.save();
    res.status(201).json(newEvent);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
}

export async function getAllEvents(req, res) {
  try {
    const events = await Event.find()
      .populate('club', 'clubName')
      .populate('createdBy', 'username');
    res.status(200).json(events);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
}

/**
 * GET /api/event/club/:clubId?filter=upcoming|past|all (spec 010).
 * Upcoming by default; a plain array, no paging. Private events only for
 * members of the club.
 */
export async function getEventsByClub(req, res) {
  try {
    const { clubId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(clubId)) {
      return res.status(400).json({ message: 'Invalid club id' });
    }

    const filter = parseEventFilter(req.query.filter);
    const { match, sort } = eventTimeFilter(filter);

    // Members (any role) see every club event; everyone else only Public ones.
    // `isPrivate: false` also hides events saved before the field existed.
    // Platform admin gets no shortcut (constitution VI).
    const conditions = [{ club: clubId }, match];
    const membership = await Member.exists({ club: clubId, user: req.user._id });
    if (!membership) {
      conditions.push({ isPrivate: false });
    }

    const events = await Event.find({ $and: conditions })
      .populate('createdBy', 'username')
      .sort(sort);
    res.status(200).json(events);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
}

/**
 * Get all events from clubs that the authenticated user is a member of.
 * Requires authentication via authMiddleware.
 * Returns events sorted by startTime (ascending - upcoming events first).
 */
export async function getMyClubEvents(req, res) {
  try {
    // Get authenticated user ID from middleware
    const userId = req.user._id;

    // Parse & clamp pagination params
    let page = parseInt(req.query.page, 10);
    if (isNaN(page) || page < 1) page = 1;

    let limit = parseInt(req.query.limit, 10);
    if (isNaN(limit) || limit < 1) limit = 20;
    if (limit > 50) limit = 50;

    // Parse filter (missing / unknown → upcoming, spec 010)
    const filter = parseEventFilter(req.query.filter);

    // Parse search query
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    // Find all clubs where the user is a member
    const memberships = await Member.find({ user: userId });

    // If user is not a member of any clubs, return empty paginated response
    if (!memberships || memberships.length === 0) {
      return res.status(200).json({
        events: [],
        page,
        limit,
        total: 0,
        hasMore: false,
      });
    }

    // Extract club IDs from memberships
    const clubIds = memberships.map((membership) => membership.club);

    // Club and time filter (upcoming until it ends, spec 010), combined with
    // $and so the time rule's $or can't clash with the search $or (R2)
    const { match, sort: sortOrder } = eventTimeFilter(filter);
    const conditions = [{ club: { $in: clubIds } }, match];

    // Apply search query (escaped to prevent ReDoS / regex injection)
    if (q.length > 0) {
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      conditions.push({
        $or: [{ name: regex }, { description: regex }, { location: regex }],
      });
    }
    const filterQuery = { $and: conditions };

    const skip = (page - 1) * limit;

    // Run count and find in parallel
    const [total, events] = await Promise.all([
      Event.countDocuments(filterQuery),
      Event.find(filterQuery)
        .populate('club', 'clubName')
        .populate('createdBy', 'username')
        .sort(sortOrder)
        .skip(skip)
        .limit(limit),
    ]);

    const hasMore = page * limit < total;

    res.status(200).json({
      events,
      page,
      limit,
      total,
      hasMore,
    });
  } catch (err) {
    console.error('Error fetching my club events:', err.message);
    res.status(500).json({
      message: 'Server Error',
      error: err.message
    });
  }
}

export async function getEventById(req, res) {
  try {
    const event = await Event.findById(req.params.eventId)
      .populate('club', 'clubName')
      .populate('createdBy', 'username name')
      // v1 cap: populate is not capped here, frontend should slice. Consider
      // an aggregation-based slice in v2 if attendee lists grow large.
      .populate('attendees', '_id username name profilePicture');

    if (!event) {
      return res.status(404).json({ message: 'Event not found' });
    }

    const userId = req.user._id;
    const isCreator =
      event.createdBy &&
      (event.createdBy._id
        ? event.createdBy._id.equals(userId)
        : event.createdBy.equals(userId));
    const isJoined = (event.attendees || []).some((a) => {
      const id = a._id || a;
      return id.equals ? id.equals(userId) : String(id) === String(userId);
    });

    // v1 cap: only return first 20 attendees in detail view
    const cappedAttendees = (event.attendees || []).slice(0, 20);

    const obj = event.toObject();
    obj.attendees = cappedAttendees;
    obj.attendeeCount = event.attendeeCount || 0;
    obj.maxAttendees = event.maxAttendees ?? null;
    obj.scope = event.scope || 'club';
    obj.joinPolicy = event.joinPolicy || 'instant';
    obj.isJoined = isJoined;
    obj.isCreator = !!isCreator;
    // Spec 011: whether the viewer may join this club event. Always false for
    // global events.
    // populated() keeps the id even when the club doc is gone.
    const clubId = event.populated('club') ?? event.club?._id ?? event.club;
    obj.isClubMember =
      obj.scope === 'club' && clubId
        ? !!(await Member.exists({ club: clubId, user: userId }))
        : false;
    obj.distanceKm = event.distanceKm ?? null;
    obj.canEditDistance =
      event.eventType === 'ride' &&
      (await eventManageDenial(event, userId, 'distance')) === null;
    // Spec 012 R5: the same rule as DELETE /api/event/:eventId
    obj.canDelete = (await eventManageDenial(event, userId, 'delete')) === null;

    res.status(200).json(obj);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
}

/**
 * GET /api/event/global
 * Paginated feed of public global events.
 */
export async function getGlobalEvents(req, res) {
  try {
    const userId = req.user._id;

    let page = parseInt(req.query.page, 10);
    if (isNaN(page) || page < 1) page = 1;

    let limit = parseInt(req.query.limit, 10);
    if (isNaN(limit) || limit < 1) limit = 20;
    if (limit > 50) limit = 50;

    const filter = parseEventFilter(req.query.filter);

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    // Upcoming until it ends (spec 010); $and keeps search and time apart (R2)
    const { match, sort: sortOrder } = eventTimeFilter(filter);
    const conditions = [{ scope: 'global' }, match];

    if (q.length > 0) {
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      conditions.push({
        $or: [{ name: regex }, { description: regex }, { location: regex }],
      });
    }
    const filterQuery = { $and: conditions };

    const skip = (page - 1) * limit;

    const [total, events] = await Promise.all([
      Event.countDocuments(filterQuery),
      Event.find(filterQuery)
        .populate('createdBy', 'username name')
        .sort(sortOrder)
        .skip(skip)
        .limit(limit),
    ]);

    const shaped = events.map((e) => {
      const isCreator =
        e.createdBy &&
        (e.createdBy._id
          ? e.createdBy._id.equals(userId)
          : e.createdBy.equals(userId));
      const isJoined = (e.attendees || []).some((a) =>
        a.equals ? a.equals(userId) : String(a) === String(userId)
      );
      return {
        _id: e._id,
        name: e.name,
        description: e.description,
        startTime: e.startTime,
        endTime: e.endTime,
        location: e.location,
        imageUrl: e.imageUrl,
        eventType: e.eventType,
        scope: e.scope,
        createdBy: e.createdBy
          ? {
              _id: e.createdBy._id,
              username: e.createdBy.username,
              name: e.createdBy.name,
            }
          : null,
        attendeeCount: e.attendeeCount || 0,
        maxAttendees: e.maxAttendees ?? null,
        isJoined,
        isCreator: !!isCreator,
      };
    });

    const hasMore = page * limit < total;

    res.status(200).json({
      events: shaped,
      page,
      limit,
      total,
      hasMore,
    });
  } catch (err) {
    console.error('Error fetching global events:', err.message);
    res.status(500).json({ message: 'Server Error', error: err.message });
  }
}

/**
 * POST /api/event/:eventId/join
 */
export async function joinEvent(req, res) {
  try {
    const { eventId } = req.params;
    const userId = req.user._id;

    if (!eventId.match(/^[0-9a-fA-F]{24}$/)) {
      return res.status(400).json({ message: 'Invalid event ID format' });
    }

    const event = await Event.findById(eventId);
    if (!event) {
      return res.status(404).json({ message: 'Event not found' });
    }

    // Members (any role) of the club can join its events (spec 011 FR-014).
    // Platform admin gets no shortcut (constitution VI).
    if (event.scope !== 'global') {
      const isMember = await Member.exists({ club: event.club, user: userId });
      if (!isMember) {
        return res
          .status(403)
          .json({ message: 'Only members of this club can join its events' });
      }
    }

    if (event.startTime && new Date(event.startTime) < new Date()) {
      return res.status(400).json({ message: 'Event has already started' });
    }

    if (
      event.maxAttendees != null &&
      event.attendeeCount >= event.maxAttendees
    ) {
      return res.status(400).json({ message: 'Event is full' });
    }

    if (event.createdBy.equals(userId)) {
      return res.status(400).json({ message: 'Already joined' });
    }

    const updated = await Event.findOneAndUpdate(
      { _id: eventId, attendees: { $ne: userId } },
      {
        $addToSet: { attendees: userId },
        $inc: { attendeeCount: 1 },
      },
      { new: true }
    ).populate('createdBy', 'username name');

    if (!updated) {
      return res.status(400).json({ message: 'Already joined' });
    }

    // Notify the event creator (mirroring club join_request pattern)
    try {
      if (!updated.createdBy._id.equals(userId)) {
        const joinerName = getUserDisplayName(req.user);
        await Notification.createNotification({
          type: 'event_join',
          recipient: updated.createdBy._id,
          sender: userId,
          club: null, // global event - no club
          message: `${joinerName} joined your event ${updated.name}`,
          data: {
            eventId: updated._id,
            eventName: updated.name,
            joinerUserId: userId,
            joinerName,
          },
        });
      }
    } catch (notifyErr) {
      console.error('Failed to create event_join notification:', notifyErr.message);
      // Do not fail the join on notification error
    }

    return res.status(200).json({
      _id: updated._id,
      attendeeCount: updated.attendeeCount,
      maxAttendees: updated.maxAttendees ?? null,
      scope: updated.scope,
      isJoined: true,
      isCreator: false,
    });
  } catch (err) {
    console.error('Error joining event:', err.message);
    return res.status(500).json({ message: 'Server Error', error: err.message });
  }
}

/**
 * POST /api/event/:eventId/leave
 */
export async function leaveEvent(req, res) {
  try {
    const { eventId } = req.params;
    const userId = req.user._id;

    if (!eventId.match(/^[0-9a-fA-F]{24}$/)) {
      return res.status(400).json({ message: 'Invalid event ID format' });
    }

    const event = await Event.findById(eventId);
    if (!event) {
      return res.status(404).json({ message: 'Event not found' });
    }

    if (event.createdBy.equals(userId)) {
      return res.status(400).json({
        message:
          'Creators cannot leave their own event; delete it instead',
      });
    }

    const updated = await Event.findOneAndUpdate(
      { _id: eventId, attendees: userId },
      {
        $pull: { attendees: userId },
        $inc: { attendeeCount: -1 },
      },
      { new: true }
    );

    if (!updated) {
      return res.status(400).json({ message: 'Not joined' });
    }

    return res.status(200).json({
      _id: updated._id,
      attendeeCount: updated.attendeeCount,
      maxAttendees: updated.maxAttendees ?? null,
      scope: updated.scope,
      isJoined: false,
      isCreator: false,
    });
  } catch (err) {
    console.error('Error leaving event:', err.message);
    return res.status(500).json({ message: 'Server Error', error: err.message });
  }
}

/**
 * DELETE /api/event/:eventId
 */
export async function deleteEvent(req, res) {
  try {
    const { eventId } = req.params;
    const userId = req.user._id;

    if (!eventId.match(/^[0-9a-fA-F]{24}$/)) {
      return res.status(400).json({ message: 'Invalid event ID format' });
    }

    const event = await Event.findById(eventId);
    if (!event) {
      return res.status(404).json({ message: 'Event not found' });
    }

    // Spec 012 D2: club events by an admin of their club, global events by
    // their creator.
    const denial = await eventManageDenial(event, userId, 'delete');
    if (denial) {
      return res.status(403).json({ message: denial });
    }

    // Best effort delete of any associated cloudinary image
    if (event.imagePublicId) {
      try {
        await cloudinary.uploader.destroy(event.imagePublicId);
      } catch (e) {
        console.warn('Failed to delete event image from cloudinary:', e.message);
      }
    }

    await Event.deleteOne({ _id: eventId });

    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('Error deleting event:', err.message);
    return res.status(500).json({ message: 'Server Error', error: err.message });
  }
}

/** Whether the user is an admin of that club. Platform role is never read (constitution VI). */
async function isAdminOfClub(clubId, userId) {
  if (!clubId || !userId) return false;
  return !!(await Member.exists({ club: clubId, user: userId, roles: 'admin' }));
}

const MANAGE_DENIAL = {
  delete: {
    club: 'Only club admins can delete club events',
    global: 'Only the event creator can delete this event',
  },
  picture: {
    club: "Only club admins can change this event's picture",
    global: "Only the event creator can change this event's picture",
  },
  distance: {
    club: "Only club admins can change this ride's distance",
    global: "Only the event creator can change this ride's distance",
  },
};

/**
 * Why the user may not delete, change the picture of, or change the distance
 * of this event, or null when they may (spec 012 R1, spec 011 FR-009): an
 * admin of the event's club for a club event, the creator for a global one.
 * Works with `club` and `createdBy` populated or not.
 */
async function eventManageDenial(event, userId, action) {
  const messages = MANAGE_DENIAL[action];
  if (event.scope === 'global') {
    const creatorId = event.createdBy?._id ?? event.createdBy;
    return creatorId && creatorId.equals(userId) ? null : messages.global;
  }
  // populated() keeps the id even when the club doc is gone.
  const clubId = event.populated('club') ?? event.club?._id ?? event.club;
  return (await isAdminOfClub(clubId, userId)) ? null : messages.club;
}

/**
 * PATCH /api/event/:eventId/distance  { distanceKm: number | null }
 * The only part of an event that can be edited (spec 011 D4).
 */
export async function updateEventDistance(req, res) {
  try {
    const { eventId } = req.params;
    if (!eventId.match(/^[0-9a-fA-F]{24}$/)) {
      return res.status(400).json({ message: 'Invalid event ID format' });
    }
    if (!req.body || !Object.prototype.hasOwnProperty.call(req.body, 'distanceKm')) {
      return res.status(400).json({ message: DISTANCE_MESSAGE });
    }
    const distance = parseDistanceKm(req.body.distanceKm);
    if (!distance.ok) {
      return res.status(400).json({ message: distance.message });
    }

    const event = await Event.findById(eventId);
    if (!event) {
      return res.status(404).json({ message: 'Event not found' });
    }
    if (event.eventType !== 'ride') {
      return res.status(400).json({ message: NOT_A_RIDE_MESSAGE });
    }
    const denial = await eventManageDenial(event, req.user._id, 'distance');
    if (denial) {
      return res.status(403).json({ message: denial });
    }

    const update =
      distance.value === null
        ? { $unset: { distanceKm: '' } }
        : { $set: { distanceKm: distance.value } };
    await Event.updateOne({ _id: event._id }, update);
    return res.status(200).json({ _id: event._id, distanceKm: distance.value });
  } catch (err) {
    console.error('Error updating event distance:', err.message);
    return res.status(500).json({ message: 'Server Error' });
  }
}

/**
 * Uploads an event image to Cloudinary and stores the resulting URL on the event.
 * Expects a multipart/form-data request with field name 'eventImage'.
 */
export async function uploadEventImage(req, res) {
  try {
    const { eventId } = req.params;

    if (!req.file) {
      return res
        .status(400)
        .json({ message: 'Event image file is required (field name: eventImage)' });
    }

    // Validate eventId format
    if (!eventId.match(/^[0-9a-fA-F]{24}$/)) {
      return res.status(400).json({ message: 'Invalid event ID format' });
    }

    const event = await Event.findById(eventId);
    if (!event) {
      return res.status(404).json({ message: 'Event not found' });
    }

    // Spec 012 D3: checked before the image is processed or the old one
    // removed, so a refusal changes nothing (research R6).
    const denial = await eventManageDenial(event, req.user._id, 'picture');
    if (denial) {
      return res.status(403).json({ message: denial });
    }

    // Process image with sharp - limit to 1024x768, 85% quality JPEG
    const processedImageBuffer = await sharp(req.file.buffer)
      .resize(1024, 768, { 
        fit: 'inside',
        withoutEnlargement: true 
      })
      .jpeg({ quality: 85 })
      .toBuffer();

    // Convert processed buffer to base64 data URI to avoid temp files
    const base64 = `data:image/jpeg;base64,${processedImageBuffer.toString('base64')}`;

    // Delete existing image if it exists
    if (event.imagePublicId) {
      try {
        await cloudinary.uploader.destroy(event.imagePublicId);
      } catch (deleteError) {
        console.warn('Failed to delete existing event image:', deleteError);
        // Continue with upload even if deletion fails
      }
    }

    const uploadResult = await cloudinary.uploader.upload(base64, {
      folder: 'motoclub-connect/events',
      public_id: `event_${eventId}_image`,
      overwrite: true,
      resource_type: 'image',
      transformation: [{ width: 1024, height: 768, crop: 'limit' }],
    });

    event.imageUrl = uploadResult.secure_url;
    event.imagePublicId = uploadResult.public_id;
    await event.save();

    return res.status(200).json({
      message: 'Event image uploaded successfully',
      imageUrl: event.imageUrl,
      publicId: event.imagePublicId,
    });
  } catch (error) {
    console.error('Error uploading event image:', error);
    return res
      .status(500)
      .json({
        message: 'Error uploading event image',
        error: error?.message || error,
      });
  }
}
