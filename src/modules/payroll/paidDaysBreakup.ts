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
  return {
    totalDays: s.monthDays,
    paidDays: s.payableDays,
    workedDays,
    weeklyOffDays,
    holidayDays,
    paidLeaveDays,
    unpaidDays: r2(s.lopDays),
    offDayWork: rows,
  };
};
