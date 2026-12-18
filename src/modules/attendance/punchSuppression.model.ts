import mongoose, { Schema } from 'mongoose';

// Collection: punch_suppressions. When an administrator deletes machine (biometric) punches of one employee-day,
// the vendor would send them again on the next sync. This remembers what was deleted so the sync skips it.
//  - punchHashes: raw machine punches that must not be stored again
//  - inOutSuppressed: the machine's daily in/out summary of that day is ignored
const PunchSuppressionSchema = new Schema(
  {
    employeeCode: { type: String, required: true, trim: true, uppercase: true },
    businessDate: { type: String, required: true },
    punchHashes: { type: [String], default: [] },
    inOutSuppressed: { type: Boolean, default: false },
    deletedBy: { type: String },
  },
  { timestamps: true, collection: 'punch_suppressions' }
);
PunchSuppressionSchema.index({ employeeCode: 1, businessDate: 1 }, { unique: true });

export const PunchSuppressionModel = mongoose.model('PunchSuppression', PunchSuppressionSchema);

/** Suppressions for the given employee-days, keyed `${employeeCode}|${businessDate}`. */
export async function loadSuppressions(keys: { employeeCode: string; businessDate: string }[]): Promise<Map<string, { punchHashes: Set<string>; inOutSuppressed: boolean }>> {
  const out = new Map<string, { punchHashes: Set<string>; inOutSuppressed: boolean }>();
  if (!keys.length) return out;
  const dates = Array.from(new Set(keys.map((k) => k.businessDate)));
  const rows: any[] = await PunchSuppressionModel.find({ businessDate: { $in: dates } }).lean();
  for (const r of rows) out.set(`${r.employeeCode}|${r.businessDate}`, { punchHashes: new Set(r.punchHashes || []), inOutSuppressed: !!r.inOutSuppressed });
  return out;
}
