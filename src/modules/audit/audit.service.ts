import { AuditLogModel, AuditAction, AuditChange } from './auditLog.model.js';
import { getAuditContext, AuditActor } from './auditContext.js';

/** Never stored in the audit trail, in clear or otherwise. */
const IGNORED_FIELDS = new Set(['_id', '__v', 'updatedAt', 'createdAt', 'passwordHash', 'tokenVersion', 'codeHash']);
const MAX_VALUE_CHARS = 500;

const clip = (v: unknown): unknown => {
  if (v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string') return v.length > MAX_VALUE_CHARS ? `${v.slice(0, MAX_VALUE_CHARS)}…` : v;
  if (typeof v === 'object' && v !== null) { const s = JSON.stringify(v); return s.length > MAX_VALUE_CHARS ? `${s.slice(0, MAX_VALUE_CHARS)}…` : s; }
  return v;
};

const isPlainObject = (v: any): boolean =>
  !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && v._bsontype === undefined && Object.getPrototypeOf(v) === Object.prototype;

/** Flattens a document into dotted paths. Arrays, dates and ObjectIds are leaves (compared by JSON). */
const flatten = (obj: any, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> => {
  if (obj === null || obj === undefined) return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (!prefix && IGNORED_FIELDS.has(k)) continue;
    if (isPlainObject(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Field-level diff between two plain documents (either may be null for create / delete). */
export const diffDocs = (before: any, after: any): AuditChange[] => {
  const a = flatten(before);
  const b = flatten(after);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const changes: AuditChange[] = [];
  for (const k of keys) {
    if (same(a[k], b[k])) continue;
    // A picture is a big blob: record that it was set / changed / removed, never the data itself.
    if (k === 'photo') { changes.push({ field: k, oldValue: before && a[k] ? '(picture)' : null, newValue: after && b[k] ? '(picture)' : null }); continue; }
    changes.push({ field: k, oldValue: before ? clip(a[k]) : undefined, newValue: after ? clip(b[k]) : undefined });
  }
  // The hash itself is never stored, but the fact that a password changed is worth knowing.
  if (before && after && before.passwordHash !== after.passwordHash) changes.push({ field: 'password', oldValue: '(hidden)', newValue: '(changed)' });
  return changes;
};

const labelOf = (doc: any): string | undefined => {
  if (!doc) return undefined;
  // A day-level record (attendance correction) is named by the person and the day.
  if (typeof doc.employeeCode === 'string' && typeof doc.businessDate === 'string') return `${doc.employeeCode} · ${doc.businessDate}${doc.kind ? ` · ${String(doc.kind).replace(/_/g, ' ').toLowerCase()}` : ''}`;
  return [doc.name, doc.empCode, doc.email, doc.month, doc.title].find((v) => typeof v === 'string' && v) as string | undefined;
};

export interface AuditEntryInput {
  action: AuditAction;
  entity?: string;
  entityId?: string;
  entityLabel?: string;
  changes?: AuditChange[];
  summary?: string;
  actor?: AuditActor;
}

export interface AuditListQuery {
  from?: string; to?: string; actor?: string; entity?: string; action?: string; search?: string; session?: string; page?: number; pageSize?: number;
}

class AuditService {
  /** Best-effort: an audit failure must never fail or roll back the business operation. */
  public async record(input: AuditEntryInput): Promise<void> {
    try {
      const ctx = getAuditContext();
      const actor = input.actor ?? ctx?.actor;
      await AuditLogModel.create({
        at: new Date(),
        actorId: actor?.id, actorEmail: actor?.email, actorName: actor?.name, actorRole: actor?.role, sessionId: actor?.sessionId,
        action: input.action, entity: input.entity, entityId: input.entityId, entityLabel: input.entityLabel,
        changes: input.changes ?? [], summary: input.summary,
        method: ctx?.method, path: ctx?.path, ip: ctx?.ip,
      });
      if (ctx && input.entity) ctx.rowsWritten++;
    } catch (err) {
      console.error('[Audit] failed to record entry:', (err as Error)?.message);
    }
  }

  /** Called by the model hooks. Only a signed-in person's changes are recorded (sync, startup and scripts are not). */
  public async recordChange(entity: string, before: any, after: any): Promise<void> {
    const ctx = getAuditContext();
    if (!ctx?.actor) return;
    const doc = after ?? before;
    const changes = diffDocs(before, after);
    const action: AuditAction = !before ? 'CREATE' : !after ? 'DELETE' : 'UPDATE';
    if (action === 'UPDATE' && changes.length === 0) return;
    await this.record({ action, entity, entityId: doc?._id ? String(doc._id) : undefined, entityLabel: labelOf(doc), changes });
  }

  /**
   * One row per sign-in (login to logout): who, when they came in, when they left (or "still in / never signed out"),
   * and how many records they added, changed and deleted in between.
   */
  public async sessions(q: { from?: string; to?: string; actor?: string; page?: number; pageSize?: number }) {
    const match: Record<string, any> = { sessionId: { $nin: [null, ''] } };
    if (q.from || q.to) {
      match.at = {};
      if (q.from) match.at.$gte = new Date(q.from);
      if (q.to) match.at.$lte = new Date(q.to);
    }
    if (q.actor) match.actorId = q.actor;
    const pageSize = Math.min(100, Math.max(1, q.pageSize ?? 30));
    const page = Math.max(1, q.page ?? 1);
    const pipeline: any[] = [
      { $match: match },
      { $sort: { at: 1 } },
      { $group: {
          _id: '$sessionId',
          actorId: { $first: '$actorId' }, actorName: { $first: '$actorName' }, actorEmail: { $first: '$actorEmail' }, actorRole: { $first: '$actorRole' },
          ip: { $first: '$ip' },
          startedAt: { $min: '$at' }, lastActivityAt: { $max: '$at' },
          signedOutAt: { $max: { $cond: [{ $eq: ['$action', 'LOGOUT'] }, '$at', null] } },
          created: { $sum: { $cond: [{ $eq: ['$action', 'CREATE'] }, 1, 0] } },
          updated: { $sum: { $cond: [{ $eq: ['$action', 'UPDATE'] }, 1, 0] } },
          deleted: { $sum: { $cond: [{ $eq: ['$action', 'DELETE'] }, 1, 0] } },
          actions: { $sum: { $cond: [{ $eq: ['$action', 'ACTION'] }, 1, 0] } },
        } },
      { $sort: { startedAt: -1 } },
    ];
    const [rows, totalArr] = await Promise.all([
      AuditLogModel.aggregate([...pipeline, { $skip: (page - 1) * pageSize }, { $limit: pageSize }]),
      AuditLogModel.aggregate([...pipeline, { $count: 'n' }]),
    ]);
    return {
      rows: rows.map(({ _id, ...r }: any) => ({ sessionId: _id, ...r })),
      total: totalArr[0]?.n ?? 0, page, pageSize,
    };
  }

  public async list(q: AuditListQuery) {
    const filter: Record<string, any> = {};
    if (q.from || q.to) {
      filter.at = {};
      if (q.from) filter.at.$gte = new Date(q.from);
      if (q.to) filter.at.$lte = new Date(q.to);
    }
    if (q.actor) filter.actorId = q.actor;
    if (q.entity) filter.entity = q.entity;
    if (q.action) filter.action = q.action;
    if (q.session) filter.sessionId = q.session;
    if (q.search) {
      const rx = new RegExp(q.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ actorName: rx }, { actorEmail: rx }, { entityLabel: rx }, { entity: rx }, { summary: rx }, { 'changes.field': rx }];
    }
    const pageSize = Math.min(200, Math.max(1, q.pageSize ?? 50));
    const page = Math.max(1, q.page ?? 1);
    const [rows, total] = await Promise.all([
      AuditLogModel.find(filter).sort({ at: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean(),
      AuditLogModel.countDocuments(filter),
    ]);
    return { rows: rows.map(({ _id, ...r }: any) => ({ ...r, id: String(_id) })), total, page, pageSize };
  }
}

export const auditService = new AuditService();
