import { createHash, randomBytes } from 'crypto';

/**
 * Short-lived, single-use tickets for the realtime (SSE) stream.
 *
 * Why: the browser's EventSource cannot send an Authorization header, so the stream used to take the login JWT in the
 * URL. URLs end up in proxy / CDN / platform logs and browser history. A ticket is useless once used or after
 * TICKET_TTL_MS, and it only opens the stream. It is never accepted anywhere else, and it is not a login token.
 *
 * Only a SHA-256 hash of the ticket is kept in memory. Tickets live in this process only (a ticket minted on one
 * instance is not valid on another; the client simply asks for a new one when a connection fails).
 */
export const TICKET_TTL_MS = 30_000;
const MAX_PENDING = 10_000;

interface Entry { userId: string; tokenVersion: number; expiresAt: number }

const hash = (ticket: string) => createHash('sha256').update(ticket).digest('hex');

class StreamTicketService {
  private readonly pending = new Map<string, Entry>();

  issue(userId: string, tokenVersion: number, now = Date.now()): { ticket: string; expiresInSeconds: number } {
    this.sweep(now);
    if (this.pending.size >= MAX_PENDING) {
      // Never grow without bound: drop the oldest entries first.
      const oldest = [...this.pending.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt).slice(0, 1000);
      for (const [k] of oldest) this.pending.delete(k);
    }
    const ticket = randomBytes(32).toString('base64url');
    this.pending.set(hash(ticket), { userId, tokenVersion, expiresAt: now + TICKET_TTL_MS });
    return { ticket, expiresInSeconds: TICKET_TTL_MS / 1000 };
  }

  /** Returns who the ticket was issued to and destroys it. Null if unknown, already used or expired. */
  consume(ticket: string, now = Date.now()): { userId: string; tokenVersion: number } | null {
    if (!ticket || ticket.length > 200) return null;
    const key = hash(ticket);
    const entry = this.pending.get(key);
    if (!entry) return null;
    this.pending.delete(key); // single use, even when expired
    return entry.expiresAt >= now ? { userId: entry.userId, tokenVersion: entry.tokenVersion } : null;
  }

  private sweep(now: number) {
    for (const [k, v] of this.pending) if (v.expiresAt < now) this.pending.delete(k);
  }

  get size() { return this.pending.size; }
}

export const streamTicketService = new StreamTicketService();
