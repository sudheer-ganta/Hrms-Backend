import mongoose, { Schema } from 'mongoose';
import { auditService } from './audit.service.js';
import { getAuditContext } from './auditContext.js';

/** Collections that are never audited (the trail itself, and one-time codes). */
const SKIP_COLLECTIONS = new Set(['audit_logs', 'otp_challenges', 'login_challenges', 'stream_tickets', 'scheduler_leases']);
/** A bulk update/delete touching more rows than this is summarised, not diffed row by row. */
const MAX_DIFFED_ROWS = 50;

const active = (): boolean => !!getAuditContext()?.actor;

/**
 * Global Mongoose plugin: while a signed-in person's request is running, every create / update / delete made through
 * Mongoose is written to the audit trail with the old and the new value of each changed field.
 * It MUST be registered before the models are compiled (app.ts imports this file first).
 */
export function auditPlugin(schema: Schema): void {
  const collection = String((schema as any).options?.collection ?? '');
  if (SKIP_COLLECTIONS.has(collection)) return;
  const entityOf = (ctx: any): string => collection || String(ctx?.constructor?.collection?.name ?? ctx?.model?.collection?.name ?? 'unknown');

  // ---- document API: doc.save() / doc.deleteOne() ----
  schema.pre('save', async function () {
    if (!active()) return;
    const self: any = this;
    self.$locals.auditWasNew = self.isNew;
    if (!self.isNew) self.$locals.auditBefore = await self.constructor.findById(self._id).lean().catch(() => null);
  });
  schema.post('save', async function (doc: any) {
    if (!active()) return;
    await auditService.recordChange(entityOf(doc), doc.$locals?.auditWasNew ? null : doc.$locals?.auditBefore ?? null, doc.toObject());
  });
  schema.pre('deleteOne', { document: true, query: false }, async function () {
    if (active()) (this as any).$locals.auditBefore = (this as any).toObject();
  });
  schema.post('deleteOne', { document: true, query: false }, async function (doc: any) {
    if (active()) await auditService.recordChange(entityOf(doc), doc.$locals?.auditBefore ?? doc.toObject(), null);
  });

  // ---- query API: findOneAndUpdate / updateOne / updateMany / replaceOne ----
  const updateOps = ['findOneAndUpdate', 'updateOne', 'updateMany', 'replaceOne', 'findOneAndReplace'] as const;
  for (const op of updateOps) {
    schema.pre(op as any, async function (this: any) {
      if (!active()) return;
      const many = op === 'updateMany';
      this._auditBefore = await this.model.find(this.getFilter()).limit(many ? MAX_DIFFED_ROWS + 1 : 1).lean().catch(() => []);
    });
    schema.post(op as any, async function (this: any) {
      const before: any[] = this._auditBefore;
      if (!active() || !before?.length) return;
      if (before.length > MAX_DIFFED_ROWS) {
        await auditService.record({ action: 'UPDATE', entity: entityOf(this), summary: `Bulk update of more than ${MAX_DIFFED_ROWS} records` });
        return;
      }
      const after: any[] = await this.model.find({ _id: { $in: before.map((b) => b._id) } }).lean().catch(() => []);
      const byId = new Map(after.map((a) => [String(a._id), a]));
      for (const b of before) await auditService.recordChange(entityOf(this), b, byId.get(String(b._id)) ?? null);
    });
  }

  // ---- query API: deleteOne / deleteMany / findOneAndDelete ----
  for (const op of ['deleteOne', 'deleteMany', 'findOneAndDelete'] as const) {
    schema.pre(op as any, { document: false, query: true } as any, async function (this: any) {
      if (!active()) return;
      this._auditBefore = await this.model.find(this.getFilter()).limit(op === 'deleteMany' ? MAX_DIFFED_ROWS + 1 : 1).lean().catch(() => []);
    });
    schema.post(op as any, { document: false, query: true } as any, async function (this: any) {
      const before: any[] = this._auditBefore;
      if (!active() || !before?.length) return;
      if (before.length > MAX_DIFFED_ROWS) {
        await auditService.record({ action: 'DELETE', entity: entityOf(this), summary: `Bulk delete of more than ${MAX_DIFFED_ROWS} records` });
        return;
      }
      for (const b of before) await auditService.recordChange(entityOf(this), b, null);
    });
  }
}

mongoose.plugin(auditPlugin);
