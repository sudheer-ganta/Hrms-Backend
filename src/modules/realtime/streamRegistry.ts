/**
 * Open realtime streams, by user. When a session is revoked (logout, "log out everywhere", password change/reset,
 * deactivation, deletion) the matching streams are closed straight away; streams also re-check their account on every
 * heartbeat (see realtime.routes.ts) so any revocation path is caught within one heartbeat even if it does not call
 * closeForUser. No dependencies on purpose: the auth module imports this file.
 */
type Closer = () => void;

const open = new Map<string, Set<Closer>>();

export const streamRegistry = {
  register(userId: string, close: Closer): () => void {
    let set = open.get(userId);
    if (!set) { set = new Set(); open.set(userId, set); }
    set.add(close);
    return () => {
      const s = open.get(userId);
      if (!s) return;
      s.delete(close);
      if (s.size === 0) open.delete(userId);
    };
  },

  closeForUser(userId: string): number {
    const set = open.get(String(userId));
    if (!set) return 0;
    const closers = [...set];
    for (const c of closers) { try { c(); } catch { /* already gone */ } }
    return closers.length;
  },

  count(userId?: string): number {
    if (userId) return open.get(userId)?.size ?? 0;
    let n = 0;
    for (const s of open.values()) n += s.size;
    return n;
  },
};
