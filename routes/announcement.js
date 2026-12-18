import express from 'express';
import {
  getClubAnnouncements,
  getAnnouncement,
  createAnnouncement,
  updateAnnouncement,
  setPinned,
  deleteAnnouncement,
  addComment,
  deleteComment,
} from '../controllers/announcementController.js';
import authMiddleware from '../middlewares/authMiddleware.js';

const router = express.Router();

// Spec 017. Every route needs a token; club checks live in the controller.
router.get('/club/:clubId', authMiddleware, getClubAnnouncements);
router.get('/:announcementId', authMiddleware, getAnnouncement);
router.post('/create', authMiddleware, createAnnouncement);
router.put('/:announcementId', authMiddleware, updateAnnouncement);
router.patch('/:announcementId/pin', authMiddleware, setPinned);
router.delete('/:announcementId', authMiddleware, deleteAnnouncement);
router.post('/:announcementId/comments', authMiddleware, addComment);
router.delete('/:announcementId/comments/:commentId', authMiddleware, deleteComment);

export default router;
