import Notification from '../models/NotificationModel.js';
import User from '../models/UserModel.js';
import Member from '../models/MemberModel.js';
import { formatPeso } from './collectionProgress.js';

/**
 * Message templates for different notification types
 */
const messageTemplates = {
  join_request: (senderName, clubName) => `${senderName} wants to join ${clubName}`,
  request_approved: (clubName, approverName) => `Your request to join ${clubName} was approved by ${approverName}`,
  request_rejected: (clubName, rejecterName) => `Your request to join ${clubName} was rejected by ${rejecterName}`,
  new_member: (memberName, clubName) => `${memberName} joined ${clubName}`,
  role_change: (clubName) => `You are now an admin of ${clubName}`,
  remittance_recorded: (amount, collectionName) =>
    `${formatPeso(amount)} from ${collectionName} was remitted to you.`,
  remittance_voided: (amount, collectionName) =>
    `The ${formatPeso(amount)} remittance to you from ${collectionName} was voided.`,
  announcement_posted: (clubName, title) => `${clubName}: ${shortTitle(title)}`,
  announcement_comment: (commenterName, title) => `${commenterName} commented on ${shortTitle(title)}`,
};

// Announcement titles are cut to 80 characters in notifications (spec 017 contract).
const NOTIFICATION_TITLE_MAX = 80;
function shortTitle(title) {
  return title.length > NOTIFICATION_TITLE_MAX ? `${title.slice(0, NOTIFICATION_TITLE_MAX - 1)}…` : title;
}

/**
 * Helper function to get user display name
 */
function getUserDisplayName(user) {
  return user.username || 
         (user.firstName && user.lastName ? 
           `${user.firstName} ${user.lastName}` : 
           'Unknown User');
}

/**
 * Create notification for club join request (notify all admins)
 * @param {Array} clubAdmins - Array of admin user IDs
 * @param {Object} requesterUser - User who made the join request
 * @param {Object} club - Club object
 * @param {String} joinRequestId - ID of the join request
 */
export async function createJoinRequestNotification(clubAdmins, requesterUser, club, joinRequestId) {
  try {
    const senderName = getUserDisplayName(requesterUser);
    const message = messageTemplates.join_request(senderName, club.clubName);

    // Create notifications for all club admins
    const notificationPromises = clubAdmins.map(adminId => 
      Notification.createNotification({
        type: 'join_request',
        recipient: adminId,
        sender: requesterUser._id,
        club: club._id,
        message,
        data: {
          joinRequestId,
          requesterUserId: requesterUser._id,
          requesterName: senderName,
        },
      })
    );

    const notifications = await Promise.all(notificationPromises);
    console.log(`Created ${notifications.length} join request notifications for club ${club.clubName}`);
    
    return notifications;
  } catch (error) {
    console.error('Error creating join request notifications:', error);
    throw new Error(`Failed to create join request notifications: ${error.message}`);
  }
}

/**
 * Create notification for approved join request (notify requester)
 * @param {String} requesterUserId - ID of user who made the request
 * @param {Object} club - Club object
 * @param {Object} approverUser - User who approved the request
 */
export async function createRequestApprovedNotification(requesterUserId, club, approverUser) {
  try {
    const approverName = getUserDisplayName(approverUser);
    const message = messageTemplates.request_approved(club.clubName, approverName);

    const notification = await Notification.createNotification({
      type: 'request_approved',
      recipient: requesterUserId,
      sender: approverUser._id,
      club: club._id,
      message,
      data: {
        approverUserId: approverUser._id,
        approverName,
      },
    });

    console.log(`Created approval notification for user ${requesterUserId} in club ${club.clubName}`);
    return notification;
  } catch (error) {
    console.error('Error creating approval notification:', error);
    throw new Error(`Failed to create approval notification: ${error.message}`);
  }
}

/**
 * Create notification for rejected join request (notify requester)
 * @param {String} requesterUserId - ID of user who made the request
 * @param {Object} club - Club object
 * @param {Object} rejecterUser - User who rejected the request
 */
export async function createRequestRejectedNotification(requesterUserId, club, rejecterUser) {
  try {
    const rejecterName = getUserDisplayName(rejecterUser);
    const message = messageTemplates.request_rejected(club.clubName, rejecterName);

    const notification = await Notification.createNotification({
      type: 'request_rejected',
      recipient: requesterUserId,
      sender: rejecterUser._id,
      club: club._id,
      message,
      data: {
        rejecterUserId: rejecterUser._id,
        rejecterName,
      },
    });

    console.log(`Created rejection notification for user ${requesterUserId} in club ${club.clubName}`);
    return notification;
  } catch (error) {
    console.error('Error creating rejection notification:', error);
    throw new Error(`Failed to create rejection notification: ${error.message}`);
  }
}

/**
 * Create notification for new member joining (notify all existing members except the new member)
 * @param {Array} clubMemberIds - Array of existing member IDs (Member model IDs)
 * @param {Object} newMember - New member object
 * @param {Object} club - Club object
 */
export async function createNewMemberNotification(clubMemberIds, newMember, club) {
  try {
    // Get user IDs from Member records, excluding the new member
    const members = await Member.find({ 
      _id: { $in: clubMemberIds },
      _id: { $ne: newMember._id } // Exclude the new member
    }).populate('club');

    if (members.length === 0) {
      console.log('No existing members to notify for new member join');
      return [];
    }

    // Get User IDs from email addresses (using existing logic pattern)
    const userEmails = members.map(member => member.email);
    const users = await User.find({ email: { $in: userEmails } });
    const userIds = users.map(user => user._id);

    const message = messageTemplates.new_member(newMember.name, club.clubName);

    // Create notifications for all existing members
    const notificationPromises = userIds.map(userId => 
      Notification.createNotification({
        type: 'new_member',
        recipient: userId,
        sender: null, // No specific sender for this type
        club: club._id,
        message,
        data: {
          newMemberName: newMember.name,
          newMemberId: newMember._id,
        },
      })
    );

    const notifications = await Promise.all(notificationPromises);
    console.log(`Created ${notifications.length} new member notifications for club ${club.clubName}`);
    
    return notifications;
  } catch (error) {
    console.error('Error creating new member notifications:', error);
    throw new Error(`Failed to create new member notifications: ${error.message}`);
  }
}

/**
 * Create notification for role change (notify the user whose role changed)
 * @param {String} userId - ID of user whose role changed
 * @param {Object} club - Club object
 * @param {String} newRole - New role assigned
 * @param {Object} changerUser - User who made the role change
 */
export async function createRoleChangeNotification(userId, club, newRole, changerUser) {
  try {
    const message = messageTemplates.role_change(club.clubName);

    const notification = await Notification.createNotification({
      type: 'role_change',
      recipient: userId,
      sender: changerUser._id,
      club: club._id,
      message,
      data: {
        newRole,
        changerUserId: changerUser._id,
        changerName: getUserDisplayName(changerUser),
      },
    });

    console.log(`Created role change notification for user ${userId} in club ${club.clubName}`);
    return notification;
  } catch (error) {
    console.error('Error creating role change notification:', error);
    throw new Error(`Failed to create role change notification: ${error.message}`);
  }
}

/**
 * Tell a member recipient about a remittance to them (spec 009 D8, FR-015).
 * External recipients have no account, so they are never notified.
 * @param {'remittance_recorded'|'remittance_voided'} type
 * @param {Object} remittance - Remittance document (member recipient)
 * @param {Object} collection - Collection document
 * @param {String} senderId - Admin who recorded or voided it
 */
async function createRemittanceNotification(type, remittance, collection, senderId) {
  if (!remittance.recipientUser) return null;
  return Notification.createNotification({
    type,
    recipient: remittance.recipientUser,
    sender: senderId,
    club: remittance.club,
    message: messageTemplates[type](remittance.amount, collection.name),
    data: {
      collectionId: String(collection._id),
      remittanceId: String(remittance._id),
    },
  });
}

export function createRemittanceRecordedNotification(remittance, collection, senderId) {
  return createRemittanceNotification('remittance_recorded', remittance, collection, senderId);
}

export function createRemittanceVoidedNotification(remittance, collection, senderId) {
  return createRemittanceNotification('remittance_voided', remittance, collection, senderId);
}

/**
 * Spec 017: tell every member of the club except the poster about a new
 * announcement. One insertMany, so posting stays quick in a large club (R7).
 * @param {Object} announcement - the saved announcement
 * @param {Object} club - { _id, clubName }
 * @param {String} posterId - the admin who posted it
 */
export async function createAnnouncementPostedNotifications(announcement, club, posterId) {
  const recipients = await Member.find({ club: club._id, user: { $ne: posterId } }).distinct('user');
  if (recipients.length === 0) return [];

  const message = messageTemplates.announcement_posted(club.clubName, announcement.title);
  return Notification.insertMany(
    recipients.map((recipient) => ({
      type: 'announcement_posted',
      recipient,
      sender: posterId,
      club: club._id,
      message,
      data: { announcementId: String(announcement._id) },
    }))
  );
}

/**
 * Spec 017: tell an announcement's author about a comment by someone else.
 * @param {Object} announcement - the announcement (createdBy populated or an id)
 * @param {Object} commenter - the commenting user ({ _id, username, ... })
 * @returns the notification, or null when the author commented, is gone or left the club
 */
export async function createAnnouncementCommentNotification(announcement, commenter) {
  const author = announcement.createdBy;
  const authorId = author && author._id !== undefined ? author._id : author;
  if (!authorId || String(authorId) === String(commenter._id)) return null;
  // An author who has left the club no longer sees its announcements (spec 017 FR-001).
  if (!(await Member.exists({ club: announcement.club, user: authorId }))) return null;

  return Notification.createNotification({
    type: 'announcement_comment',
    recipient: authorId,
    sender: commenter._id,
    club: announcement.club,
    message: messageTemplates.announcement_comment(getUserDisplayName(commenter), announcement.title),
    data: { announcementId: String(announcement._id) },
  });
}

/**
 * Helper function to get all admin user IDs for a club
 * @param {String} clubId - Club ID
 * @returns {Array} Array of admin user IDs
 */
export async function getClubAdmins(clubId) {
  try {
    // Find all admin members of the club
    const adminMembers = await Member.find({ 
      club: clubId, 
      roles: 'admin' 
    });

    if (adminMembers.length === 0) {
      return [];
    }

    // Get user IDs from email addresses (using existing logic pattern)
    const adminEmails = adminMembers.map(member => member.email);
    const adminUsers = await User.find({ email: { $in: adminEmails } });
    
    return adminUsers.map(user => user._id);
  } catch (error) {
    console.error('Error getting club admins:', error);
    throw new Error(`Failed to get club admins: ${error.message}`);
  }
}