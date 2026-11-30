import mongoose, { Schema, Document } from 'mongoose';

export const AUDIT_ACTIONS = ['CREATE', 'UPDATE', 'DELETE', 'LOGIN', 'LOGIN_FAILED', 'LOGOUT', 'ACTION', 'OTP_SENT', 'OTP_FAILED'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditChange { field: string; oldValue?: unknown; newValue?: unknown }

export interface AuditLogDocument extends Document {
  at: Date;
  actorId?: string;
  actorEmail?: string;
  actorName?: string;
  actorRole?: string;
  /** One sign-in, from login to logout: everything a person did in between carries the same id. */
  sessionId?: string;
  action: AuditAction;
  /** Collection the change was made in (e.g. employees, users, payroll_adjustments). */
  entity?: string;
  entityId?: string;
  /** Human label of the record (name / empCode / month) so the report is readable. */
  entityLabel?: string;
  changes: AuditChange[];
  summary?: string;
  method?: string;
  path?: string;
  ip?: string;
}

const ChangeSchema = new Schema<AuditChange>({ field: String, oldValue: Schema.Types.Mixed, newValue: Schema.Types.Mixed }, { _id: false });

const AuditLogSchema = new Schema<AuditLogDocument>(
  {
    at: { type: Date, default: () => new Date(), index: true },
    actorId: { type: String, index: true },
    actorEmail: String,
    actorName: String,
    actorRole: String,
    sessionId: { type: String, index: true },
    action: { type: String, enum: AUDIT_ACTIONS, required: true, index: true },
    entity: { type: String, index: true },
    entityId: String,
    entityLabel: String,
    changes: { type: [ChangeSchema], default: [] },
    summary: String,
    method: String,
    path: String,
    ip: String,
  },
  { collection: 'audit_logs', versionKey: false }
);

export const AuditLogModel = mongoose.model<AuditLogDocument>('AuditLog', AuditLogSchema);
