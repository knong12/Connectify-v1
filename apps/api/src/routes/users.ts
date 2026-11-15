import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { getUserProfileById } from '../services/userService.js';
import { shapeUserProfile } from './userProfileShape.js';
import type { AuthenticatedUser } from '../types/auth.js';

const router = Router();

router.get('/:userId', requireAuth, async (req, res) => {
  const viewerId = (req as typeof req & { user?: AuthenticatedUser }).user?.userId;
  if (!viewerId) {
    res.status(401).json({ message: 'Not authenticated.' });
    return;
  }
  const rawUserId = req.params.userId;
  const targetUserId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;

  if (!targetUserId) {
    res.status(400).json({ message: 'A target user id is required.' });
    return;
  }

  const user = await getUserProfileById(targetUserId);

  if (!user) {
    res.status(404).json({ message: 'User not found.' });
    return;
  }

  res.set('Cache-Control', 'no-store').json({
    user: shapeUserProfile(user),
    viewer: {
      userId: viewerId,
      isFollowing: user.followers.some((entry) => entry.followerId === viewerId)
    }
  });
});

export default router;
