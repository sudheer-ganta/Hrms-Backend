import mongoose, { Schema } from 'mongoose';

/**
 * Self-service profile data an employee keeps about themselves (kept apart from the payroll employee record).
 * Today: the profile picture. Later fields (extra contacts, preferences...) are added here.
 */
export interface EmployeeExtras {
  empCode: string;
  /** Small square picture as a data URL (jpeg / png / webp), already shrunk by the app. */
  photo?: string;
  /** Id of a built-in character picked instead of a photo (the app knows the artwork). */
  avatar?: string;
  updatedBy?: string;
}

const EmployeeExtrasSchema = new Schema<EmployeeExtras>(
  {
    empCode: { type: String, required: true, unique: true, trim: true, uppercase: true, immutable: true },
    photo: { type: String },
    avatar: { type: String },
    updatedBy: { type: String },
  },
  { timestamps: true, collection: 'employee_extras' }
);

export const EmployeeExtrasModel = mongoose.model<EmployeeExtras>('EmployeeExtras', EmployeeExtrasSchema);
