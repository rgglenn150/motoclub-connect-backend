import mongoose from 'mongoose';
const { Schema } = mongoose;

const commentSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    text: { type: String, required: true, trim: true, maxlength: 500 },
  },
  { timestamps: true }
);

const announcementSchema = new Schema(
  {
    club:      { type: Schema.Types.ObjectId, ref: 'Club', required: true, index: true },
    title:     { type: String, required: true, trim: true, maxlength: 120 },
    content:   { type: String, required: true, trim: true, maxlength: 2000 },
    pinned:    { type: Boolean, default: false },
    pinnedAt:  { type: Date },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    comments:  { type: [commentSchema], default: [] },
  },
  { timestamps: true, suppressReservedKeysWarning: true }
);

// Feed order: pinned first, then newest.
announcementSchema.index({ club: 1, pinned: -1, createdAt: -1 });

export default mongoose.model('Announcement', announcementSchema);
