import { PayslipActivationModel } from './payslipActivation.model.js';
import { requireDb } from '../../config/db.js';
import { normalizeEmpCode } from '../../utils/empCode.js';

/**
 * HR releases a month's payslip to one employee ("Activate payslip"). Employees can open only released months plus the
 * current month (their earnings so far); every other month stays hidden from them. HR / admins are never limited.
 */
class PayslipActivationService {
  public async activeMonths(empCode: string): Promise<string[]> {
    requireDb();
    const rows = await PayslipActivationModel.find({ employeeCode: normalizeEmpCode(empCode) }).select('month').lean();
    return rows.map((r: any) => r.month).sort().reverse();
  }

  public async isActive(empCode: string, month: string): Promise<boolean> {
    requireDb();
    return !!(await PayslipActivationModel.exists({ employeeCode: normalizeEmpCode(empCode), month }));
  }

  public async activate(empCode: string, month: string, by: string): Promise<void> {
    requireDb();
    const employeeCode = normalizeEmpCode(empCode);
    await PayslipActivationModel.updateOne(
      { employeeCode, month },
      { $setOnInsert: { employeeCode, month, activatedBy: by, activatedAt: new Date() } },
      { upsert: true }
    );
  }

  public async deactivate(empCode: string, month: string): Promise<void> {
    requireDb();
    await PayslipActivationModel.deleteOne({ employeeCode: normalizeEmpCode(empCode), month });
  }
}

export const payslipActivationService = new PayslipActivationService();
