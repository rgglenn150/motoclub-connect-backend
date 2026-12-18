import mongoose from 'mongoose';
const { Schema } = mongoose;

// Club announcements (spec 017). Comments live in AnnouncementComment
// (research R1), so a feed read never carries every comment.
const announcementSchema = new Schema(
  {
    club: { type: Schema.Types.ObjectId, ref: 'Club', required: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    content: { type: String, required: true, trim: true, maxlength: 2000 },
    pinned: { type: Boolean, default: false },
    // Set when pinned, cleared when unpinned; pinned items sort by it (R6).
    pinnedAt: { type: Date, default: null },
    // Set only when the title or content changes; pinning doesn't count (R5).
    editedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

// Pinned list: newest pin first. Unpinned pages: newest first, _id breaks ties (R2, R6).
announcementSchema.index({ club: 1, pinned: 1, pinnedAt: -1 });
announcementSchema.index({ club: 1, pinned: 1, createdAt: -1, _id: -1 });

export default mongoose.model('Announcement', announcementSchema);
