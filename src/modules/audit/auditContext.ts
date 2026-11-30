import { AsyncLocalStorage } from 'node:async_hooks';

export interface AuditActor { id: string; email: string; name: string; role: string; empCode?: string; /** The sign-in this action belongs to (from login to logout). */ sessionId?: string }

/** Per-request context: who is acting and through which request. Filled by the auth middleware once the user is known. */
export interface AuditContext {
  actor?: AuditActor;
  method: string;
  path: string;
  ip: string;
  /** Number of field-level audit rows already written by this request (so the request-level row is only a fallback). */
  rowsWritten: number;
}

const storage = new AsyncLocalStorage<AuditContext>();

export const runWithAuditContext = <T>(ctx: AuditContext, fn: () => T): T => storage.run(ctx, fn);
export const getAuditContext = (): AuditContext | undefined => storage.getStore();
export const setAuditActor = (actor: AuditActor): void => { const c = storage.getStore(); if (c) c.actor = actor; };
