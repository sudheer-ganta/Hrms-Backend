import mongoose, { Schema, Document } from 'mongoose';

export interface IPayslipActivation {
  employeeCode: string;
  month: string; // YYYY-MM
  activatedBy: string;
  activatedAt: Date;
}
export interface PayslipActivationDocument extends IPayslipActivation, Document {}

/** One row per employee-month whose payslip HR has released to the employee. No row = the employee cannot see that month. */
const PayslipActivationSchema = new Schema<PayslipActivationDocument>(
  {
    employeeCode: { type: String, required: true },
    month: { type: String, required: true },
    activatedBy: { type: String, required: true },
    activatedAt: { type: Date, required: true, default: Date.now },
  },
  { collection: 'payslip_activations' }
);
PayslipActivationSchema.index({ employeeCode: 1, month: 1 }, { unique: true });

export const PayslipActivationModel =
  (mongoose.models.PayslipActivation as mongoose.Model<PayslipActivationDocument>) ||
  mongoose.model<PayslipActivationDocument>('PayslipActivation', PayslipActivationSchema);
