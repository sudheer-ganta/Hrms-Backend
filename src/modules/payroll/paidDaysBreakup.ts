import type { EmployeePayrollSummary } from './payroll.types.js';

export interface PaidDaysBreakup {
  totalDays: number;
  /** Days the employee is paid for: worked + paid weekly offs (Sundays) + paid holidays + paid leave. */
  paidDays: number;
  workedDays: number;
  weeklyOffDays: number;
  holidayDays: number;
  paidLeaveDays: number;
  /** Days lost (absent / unpaid leave / half-day shortfall). */
  unpaidDays: number;
  /** Extra pay for working on a weekly off (Sunday) or a paid holiday. Rows with no days are left out. */
  offDayWork: { code: 'WEEKLY_OFF_WORK' | 'WEEKLY_OFF_NORMAL' | 'HOLIDAY_WORK'; label: string; days: number; amount: number }[];
  /**
   * Everything paid on top of the fixed salary for extra work, one row each with what it was paid on and the rate:
   * overtime on working days (hours x hourly rate) and Sunday / holiday work (days x per-day rate), then their sum.
   */
  extraPay: { rows: ExtraPayRow[]; total: number };
}

export interface ExtraPayRow {
  code: 'OT' | 'WEEKLY_OFF_WORK' | 'WEEKLY_OFF_NORMAL' | 'HOLIDAY_WORK';
  label: string;
  /** e.g. "50.58 hrs" or "3 day(s)". */
  quantity: string;
  /** e.g. "₹155.65 / hr" or "₹1,245.23 / day". */
  rate: string;
  amount: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Presentation arithmetic only: every number is already on the payroll summary. "Worked" is the remainder of the paid
 * days, so the breakup always foots to Paid days. (Mirrored in the frontend: src/lib/payslipLayout.ts.)
 */
export const paidDaysBreakup = (s: EmployeePayrollSummary): PaidDaysBreakup => {
  const weeklyOffDays = s.weeklyOffs ?? 0;
  const holidayDays = s.holidays ?? 0;
  const paidLeaveDays = s.leaveDays ?? 0;
  const workedDays = Math.max(0, r2(s.payableDays - weeklyOffDays - holidayDays - paidLeaveDays));
  const rows: PaidDaysBreakup['offDayWork'] = [];
  if ((s.weeklyOffWorkDays ?? 0) > 0) rows.push({ code: 'WEEKLY_OFF_WORK', label: 'Worked on Sunday / weekly off', days: s.weeklyOffWorkDays, amount: s.weeklyOffWorkEarnings ?? 0 });
  if ((s.weeklyOffNormalDays ?? 0) > 0) rows.push({ code: 'WEEKLY_OFF_NORMAL', label: 'Worked on Sunday after an absent day (paid as a normal day)', days: s.weeklyOffNormalDays!, amount: s.weeklyOffNormalEarnings ?? 0 });
  if ((s.holidayWorkDays ?? 0) > 0) rows.push({ code: 'HOLIDAY_WORK', label: 'Worked on a paid holiday', days: s.holidayWorkDays, amount: s.holidayWorkEarnings ?? 0 });
  const inr2 = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const extra: ExtraPayRow[] = [];
  if ((s.otEarnings ?? 0) > 0 && (s.totalOtHours ?? 0) > 0) {
    extra.push({ code: 'OT', label: 'Overtime on working days (after shift hours)', quantity: `${r2(s.totalOtHours)} hrs`, rate: `${inr2(s.otRatePerHour > 0 ? s.otRatePerHour : s.otEarnings / s.totalOtHours)} / hr`, amount: s.otEarnings });
  }
  for (const r of rows) extra.push({ code: r.code, label: r.label, quantity: `${r.days} day(s)`, rate: `${inr2(r.amount / r.days)} / day`, amount: r.amount });
  return {
    totalDays: s.monthDays,
    paidDays: s.payableDays,
    workedDays,
    weeklyOffDays,
    holidayDays,
    paidLeaveDays,
    unpaidDays: r2(s.lopDays),
    offDayWork: rows,
    extraPay: { rows: extra, total: r2(extra.reduce((a, r) => a + r.amount, 0)) },
  };
};
