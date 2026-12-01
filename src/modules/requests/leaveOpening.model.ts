import mongoose, { Schema } from 'mongoose';

/**
 * Leave balance an employee had when the single yearly "Leave" pool started (imported from the leave sheet).
 * `balance` is what was left before `fromDate`; only leave taken on or after `fromDate` is deducted from it.
 */
export interface LeaveOpening {
  empCode: string;
  year: number;
  balance: number;
  fromDate: string; // YYYY-MM-DD
}

const LeaveOpeningSchema = new Schema<LeaveOpening>(
  {
    empCode: { type: String, required: true, trim: true, uppercase: true },
    year: { type: Number, required: true },
    balance: { type: Number, required: true, min: 0 },
    fromDate: { type: String, required: true },
  },
  { timestamps: false, collection: 'leave_openings' }
);
LeaveOpeningSchema.index({ empCode: 1, year: 1 }, { unique: true });

export const LeaveOpeningModel = mongoose.model<LeaveOpening>('LeaveOpening', LeaveOpeningSchema);
