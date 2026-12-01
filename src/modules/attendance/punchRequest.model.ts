import mongoose, { Schema } from 'mongoose';

export const PUNCH_REQUEST_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type PunchRequestStatus = (typeof PUNCH_REQUEST_STATUSES)[number];

export interface IPunchRequest {
  empCode: string;
  empName: string;
  punchType: 'IN' | 'OUT';
  requestedAt: Date;          // the instant the employee pressed the button: this is the punch time once approved
  businessDate: string;
  siteId?: string;
  latitude?: number;
  longitude?: number;
  accuracy?: number;
  geofenceResult: 'INSIDE' | 'OVERRIDDEN' | 'NOT_ENFORCED';
  userAgent?: string;
  requestedBy: string;        // user id
  status: PunchRequestStatus;
  reviewedBy?: string;
  reviewedAt?: Date;
  reviewComment?: string;
}

// Collection: punch_requests. An employee's check-in / check-out waits here until an administrator approves it;
// only then is the real punch written to attendance_records.
const PunchRequestSchema = new Schema<IPunchRequest>(
  {
    empCode: { type: String, required: true, index: true, trim: true, uppercase: true, immutable: true },
    empName: { type: String, required: true, trim: true },
    punchType: { type: String, required: true, enum: ['IN', 'OUT'], immutable: true },
    requestedAt: { type: Date, required: true, immutable: true },
    businessDate: { type: String, required: true, index: true, immutable: true },
    siteId: { type: String },
    latitude: { type: Number },
    longitude: { type: Number },
    accuracy: { type: Number },
    geofenceResult: { type: String, enum: ['INSIDE', 'OVERRIDDEN', 'NOT_ENFORCED'], default: 'NOT_ENFORCED' },
    userAgent: { type: String },
    requestedBy: { type: String, required: true },
    status: { type: String, required: true, enum: PUNCH_REQUEST_STATUSES, default: 'PENDING', index: true },
    reviewedBy: { type: String },
    reviewedAt: { type: Date },
    reviewComment: { type: String },
  },
  { timestamps: true, collection: 'punch_requests' }
);

PunchRequestSchema.index({ empCode: 1, status: 1 });

export const PunchRequestModel = mongoose.model<IPunchRequest>('PunchRequest', PunchRequestSchema);
