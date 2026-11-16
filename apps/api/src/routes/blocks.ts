import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { BlockingError, listBlockedUsers, setUserBlock } from '../services/blockService.js';

export function createBlockRoutes(notify: (users: string[], event: 'inbox:changed', payload?: unknown) => void) {
  const router = Router();
  router.use(requireAuth);
  const userId = (req: Request) => (req as Request & { user: { userId: string } }).user.userId;
  router.get('/', async (req, res) => {
    res.set('Cache-Control', 'no-store').json({ blocks: await listBlockedUsers(userId(req)) });
  });
  async function change(req: Request, res: Response, blocked: boolean) {
    const target = z.string().uuid().parse(req.params.userId);
    const state = await setUserBlock(userId(req), target, blocked);
    // A generic refresh does not disclose who blocked whom.
    notify([userId(req), target], 'inbox:changed', { conversationId: state.conversationId, permissionsChanged: true });
    res.set('Cache-Control', 'no-store').json(state);
  }
  router.post('/:userId', (req, res) => change(req, res, true));
  router.delete('/:userId', (req, res) => change(req, res, false));
  router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof z.ZodError) { res.status(400).json({ message: 'Choose a valid user.' }); return; }
    if (error instanceof BlockingError) { res.status(error.status).json({ code: error.code, message: error.message }); return; }
    res.status(500).json({ message: 'Could not update blocking. Please try again.' });
  });
  return router;
}
