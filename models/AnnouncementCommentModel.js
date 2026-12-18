import mongoose from 'mongoose';
const { Schema } = mongoose;

// A member's comment on a club announcement (spec 017, research R1).
// `club` is copied from the announcement so membership checks need no join.
const announcementCommentSchema = new Schema(
  {
    announcement: { type: Schema.Types.ObjectId, ref: 'Announcement', required: true },
    club: { type: Schema.Types.ObjectId, ref: 'Club', required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    text: { type: String, required: true, trim: true, maxlength: 500 },
  },
  { timestamps: true }
);

announcementCommentSchema.index({ announcement: 1, createdAt: 1 });

export default mongoose.model('AnnouncementComment', announcementCommentSchema);
