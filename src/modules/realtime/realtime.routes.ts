import { Router, Request, Response, NextFunction } from 'express';
import { revisionService, DataRevision } from './revision.service.js';
import { access, AuthRequest } from '../../middleware/auth.middleware.js';
import { authService } from '../auth/auth.service.js';
import { ApiError, handle } from '../../utils/apiError.js';
import { streamTicketService } from './streamTicket.service.js';

const router = Router();

// Version check endpoint: public or authenticated, lightweight in-memory read
router.get('/version', (_req: Request, res: Response) => {
  res.json({ success: true, data: revisionService.getRevision() });
});

// Step 1: an authenticated client (Authorization header) asks for a short-lived, single-use ticket.
router.post('/ticket', ...access.AUTHENTICATED, handle(async (req: AuthRequest, res: Response) => {
  const state = await authService.getActiveAccountState(req.user!.id);
  if (!state) throw ApiError.unauthenticated('Invalid, expired or revoked token.');
  res.setHeader('Cache-Control', 'no-store');
  res.json({ success: true, data: streamTicketService.issue(state.user.id, state.tokenVersion) });
}));

// Step 2: EventSource cannot send headers, so it presents the ticket. The login JWT is never accepted here.
// The account is re-checked at connect time (still active, not logged out / revoked since the ticket was issued).
const requireStreamTicket = handle(async (req: Request, _res: Response, next: NextFunction) => {
  const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
  const issued = streamTicketService.consume(ticket);
  if (!issued) throw ApiError.unauthenticated('Invalid, expired or already used stream ticket.');
  const state = await authService.getActiveAccountState(issued.userId);
  if (!state || state.tokenVersion !== issued.tokenVersion || state.user.mustChangePassword) {
    throw ApiError.unauthenticated('Invalid, expired or revoked token.');
  }
  next();
});

// Server-Sent Events stream for real-time invalidation across users & devices
router.get('/stream', requireStreamTicket, (req: Request, res: Response) => {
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
