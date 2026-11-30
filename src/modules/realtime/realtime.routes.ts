import { Router, Request, Response } from 'express';
import { revisionService, DataRevision } from './revision.service.js';
import { access } from '../../middleware/auth.middleware.js';
import { streamTicketService } from './streamTicket.service.js';
import { authService } from '../auth/auth.service.js';
import { ApiError, handle } from '../../utils/apiError.js';

const router = Router();

// Version check endpoint: public or authenticated, lightweight in-memory read
router.get('/version', (_req: Request, res: Response) => {
  res.json({ success: true, data: revisionService.getRevision() });
});

// A short-lived, single-use ticket for the stream (EventSource cannot send an Authorization header).
router.post('/ticket', ...access.AUTHENTICATED, handle(async (req: any, res: Response) => {
  res.json({ success: true, data: await streamTicketService.issue(req.user.id) });
}));

// Server-Sent Events stream for real-time invalidation across users & devices. Opened with a ticket, never the login token.
router.get('/stream', handle(async (req: Request, res: Response, next: any) => {
  const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
  const userId = ticket ? await streamTicketService.redeem(ticket) : null;
  if (!userId) throw ApiError.unauthenticated('Missing, used or expired stream ticket.');
  const user = await authService.activeUserById(userId);
  if (user.mustChangePassword) throw ApiError.passwordChangeRequired();
  next();
}), (req: Request, res: Response) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  // Immediately send initial version
  const initial = revisionService.getRevision();
  res.write(`event: init\ndata: ${JSON.stringify(initial)}\n\n`);

  const onChange = (rev: DataRevision) => {
    try {
      res.write(`event: change\ndata: ${JSON.stringify(rev)}\n\n`);
    } catch {
      // client connection likely terminated
    }
  };

  revisionService.on('change', onChange);

  // Keep-alive heartbeat every 20 seconds
  const heartbeat = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 20000);

  req.on('close', () => {
    clearInterval(heartbeat);
    revisionService.off('change', onChange);
    res.end();
  });
});

export default router;
