import { Router, Request, Response, NextFunction } from 'express';
import { revisionService, DataRevision } from './revision.service.js';
import { access, AuthRequest } from '../../middleware/auth.middleware.js';
import { authService } from '../auth/auth.service.js';
import { ApiError, handle } from '../../utils/apiError.js';
import { streamTicketService } from './streamTicket.service.js';
import { streamRegistry } from './streamRegistry.js';

const router = Router();

// Version check endpoint: public or authenticated, lightweight in-memory read
router.get('/version', (_req: Request, res: Response) => {
  res.json({ success: true, data: revisionService.getRevision() });
});

type StreamRequest = Request & { streamAccount?: { userId: string; tokenVersion: number } };

/** Heartbeat interval. Every beat also re-checks that the account is still active and on the same session version. */
export const realtimeConfig = { heartbeatMs: 20_000 };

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
  (req as StreamRequest).streamAccount = { userId: issued.userId, tokenVersion: issued.tokenVersion };
  next();
});

// Server-Sent Events stream for real-time invalidation across users & devices
router.get('/stream', requireStreamTicket, (req: Request, res: Response) => {
  const account = (req as StreamRequest).streamAccount!;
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

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unregister();
    revisionService.off('change', onChange);
    try { res.end(); } catch { /* already gone */ }
  };
  // Session revoked (logout, password change, deactivation...) => close at once.
  const unregister = streamRegistry.register(account.userId, close);

  // Heartbeat + re-validation. Fails closed: if the account cannot be confirmed, the stream ends and the client
  // reconnects with a new ticket (or falls back to polling).
  let checking = false;
  const heartbeat = setInterval(async () => {
    if (checking || closed) return;
    checking = true;
    try {
      const state = await authService.getActiveAccountState(account.userId);
      if (!state || state.tokenVersion !== account.tokenVersion) return close();
      if (!closed) res.write(': heartbeat\n\n');
    } catch {
      close();
    } finally {
      checking = false;
    }
  }, realtimeConfig.heartbeatMs);

  req.on('close', close);
});

export default router;
