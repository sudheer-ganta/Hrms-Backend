process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(48);
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeEmployeePayroll } from '../modules/payroll/payroll.service.js';
import { computeSalaryBreakdown } from '../modules/employees/salary.js';
import { pickSalary } from '../modules/employees/salaryRevisions.js';
import { DEFAULT_SETTINGS } from '../modules/settings/policy.service.js';
import { resolveDay, DayFacts } from '../modules/attendance/attendanceResolver.js';
import { daysInMonth } from '../utils/istTime.js';
import { EmployeeProfile } from '../modules/employees/employeeMaster.types.js';

/**
 * The company's OCTOBER 2026 salary statement ("Sample Salary (1).xlsx", sheet OCT_26_Working final, ten rows) plus
 * the October payslip of employee 132 (PDF), pinned column by column. LTA has no field of its own in the HRMS: it is
 * entered as Other Allowance (it counts for PF and ESI exactly like the statement's LTA column). The statement's
 * "Conveyance" column is the Sunday-working pay from sheet OCT_26_others: (Basic + DA) / 26 x 2 x Sunday days.
 */
const MONTH = '2026-10';
const SUNDAYS = ['2026-10-04', '2026-10-11', '2026-10-18', '2026-10-25'];
const policy = DEFAULT_SETTINGS;
const full: DayFacts = { firstIn: '09:00', lastOut: '17:30', workMinutes: 510, punchCount: 2 };
const half: DayFacts = { firstIn: '09:00', lastOut: '13:00', workMinutes: 240, punchCount: 2 };

interface Row {
  code: string; name: string;
  gross: number; basic: number; da: number; hra: number; lta: number; special: number;
  lop: number; sundayDays: number;
  /** Sunday worked right after an absence: the statement pays it at 1x (a normal day), not 2x. Rule 2026.11-1, confirmed by the user. */
  sundayAt1x?: boolean;
  sundayPay: number; earnedGross: number; esiWages: number; pfWages: number; pf: number; esi: number; pt: number; totalDeduction: number; net: number; erPf: number; admin: number; edli: number;
}

// Components exactly as the statement holds them (its HRA / LTA / Special are formulas: 35% / 12% of Basic, remainder).
export const OCTOBER: Row[] = [
  { code: '26', name: 'Akhila A', gross: 26800, basic: 13500, da: 2826, hra: 4725, lta: 1620, special: 4129, lop: 0, sundayDays: 0.5, sundayPay: 627.92, earnedGross: 27428, esiWages: 0, pfWages: 22075, pf: 2649, esi: 0, pt: 200, totalDeduction: 2849, net: 24579, erPf: 2649, admin: 110, edli: 110 },
  { code: '55', name: 'Anjana Tensingh', gross: 26800, basic: 13936, da: 2826, hra: 4877.6, lta: 1672.32, special: 3488.08, lop: 2, sundayDays: 0, sundayPay: 0, earnedGross: 25071, esiWages: 0, pfWages: 20508, pf: 2461, esi: 0, pt: 200, totalDeduction: 2661, net: 22410, erPf: 2461, admin: 103, edli: 103 },
  { code: '61', name: 'Arithoti Mohith Vashist', gross: 28200, basic: 13936, da: 2826, hra: 6968, lta: 0, special: 4470, lop: 2, sundayDays: 0, sundayPay: 0, earnedGross: 26381, esiWages: 0, pfWages: 19863, pf: 2384, esi: 0, pt: 200, totalDeduction: 2584, net: 23797, erPf: 2384, admin: 99, edli: 99 },
  { code: '62', name: 'Kalyani Malakondaiya', gross: 26800, basic: 13362, da: 2826, hra: 4676.7, lta: 1603.44, special: 4331.86, lop: 1, sundayDays: 0, sundayPay: 0, earnedGross: 25935, esiWages: 0, pfWages: 21409, pf: 2569, esi: 0, pt: 200, totalDeduction: 2769, net: 23166, erPf: 2569, admin: 107, edli: 107 },
  { code: '69', name: 'Rukhsana', gross: 18310, basic: 11366, da: 2826, hra: 4118, lta: 0, special: 0, lop: 0, sundayDays: 2, sundayAt1x: true, sundayPay: 1091.69, earnedGross: 19402, esiWages: 14192, pfWages: 14192, pf: 1703, esi: 107, pt: 0, totalDeduction: 1810, net: 17592, erPf: 1703, admin: 71, edli: 71 },
  { code: '110', name: 'Ummadi Sreekanth', gross: 21651, basic: 13362, da: 2826, hra: 0, lta: 1603.44, special: 3859.56, lop: 0, sundayDays: 2.5, sundayAt1x: true, sundayPay: 1556.54, earnedGross: 23208, esiWages: 0, pfWages: 21651, pf: 2598, esi: 0, pt: 0, totalDeduction: 2598, net: 20610, erPf: 2598, admin: 108, edli: 108 },
  { code: '113', name: 'Vijaya', gross: 15770, basic: 10930, da: 2826, hra: 2014, lta: 0, special: 0, lop: 0, sundayDays: 0, sundayPay: 0, earnedGross: 15770, esiWages: 13756, pfWages: 13756, pf: 1651, esi: 104, pt: 0, totalDeduction: 1755, net: 14015, erPf: 1651, admin: 69, edli: 69 },
  { code: '114', name: 'Sushree Sriyanka Rout', gross: 25800, basic: 13362, da: 2826, hra: 4676.7, lta: 1603.44, special: 3331.86, lop: 0.5, sundayDays: 0, sundayPay: 0, earnedGross: 25384, esiWages: 0, pfWages: 20783, pf: 2494, esi: 0, pt: 200, totalDeduction: 2694, net: 22690, erPf: 2494, admin: 104, edli: 104 },
  { code: '117', name: 'Kavadi Swathi', gross: 15770, basic: 11365, da: 2826, hra: 1579, lta: 0, special: 0, lop: 9, sundayDays: 0, sundayPay: 0, earnedGross: 11192, esiWages: 10071.03, pfWages: 10071, pf: 1209, esi: 76, pt: 0, totalDeduction: 1285, net: 9907, erPf: 1209, admin: 50, edli: 50 },
  { code: '118', name: 'Priyadharshini Manoharan', gross: 19800, basic: 11365, da: 2826, hra: 5609, lta: 0, special: 0, lop: 1, sundayDays: 0, sundayPay: 0, earnedGross: 19161, esiWages: 13733.23, pfWages: 13733, pf: 1648, esi: 103, pt: 0, totalDeduction: 1751, net: 17410, erPf: 1648, admin: 69, edli: 69 },
  // PDF payslip, Oct-2026 (no employer-side figures on a payslip: worked out the same way, 0.5% of PF wages).
  { code: '132', name: 'Ganta Mohan Sai Sudheer', gross: 28000, basic: 12174, da: 2826, hra: 6000, lta: 0, special: 7000, lop: 0, sundayDays: 0, sundayPay: 0, earnedGross: 28000, esiWages: 0, pfWages: 22000, pf: 2640, esi: 0, pt: 200, totalDeduction: 2840, net: 25160, erPf: 2640, admin: 110, edli: 110 },
];

/** The salary inputs to save for a row, so the HRMS gross equals the statement's fixed gross. */
export function salaryInputsFor(r: Row) {
  const nonHra = r.gross - r.hra;
  const employerPf = Math.round(Math.min(nonHra, 25000) * 0.12);
  const employerEsic = nonHra <= 21000 ? Math.round(nonHra * 0.0325) : 0;
  return {
    monthlyCtc: Math.round((r.gross + employerPf + employerEsic) * 100) / 100,
    basicSalary: r.basic, da: r.da, hra: r.hra, otherAllowance: r.lta, specialAllowance: r.special,
    employerPf, employeePf: employerPf, employerEsic, professionalTax: 0, minimumBonus: 0,
  };
}

const priced = (r: Row) => {
  const breakdown = computeSalaryBreakdown(salaryInputsFor(r))!;
  assert.ok(Math.abs(breakdown.grossSalary - r.gross) < 0.005, `${r.name}: gross ${breakdown.grossSalary} vs ${r.gross}`);
  const profile: EmployeeProfile = { empCode: r.code, name: r.name, otEligible: true, status: 'active', ...pickSalary(breakdown) };
  const working = daysInMonth(MONTH).filter((d) => !SUNDAYS.includes(d));
  const absent = new Set(working.slice(0, Math.floor(r.lop)));
  const halfDay = r.lop % 1 ? working[Math.floor(r.lop)] : undefined;
  const days = daysInMonth(MONTH).map((d) => resolveDay(d, absent.has(d) ? undefined : d === halfDay ? half : full, { policy, today: '2026-11-05' }));
  // HR types the statement's Sunday days in the OT Calculator: 2x days, or 1x days for Sundays worked right after an absence.
  const sunday = r.sundayAt1x ? { weeklyOffWorkDays: 0, weeklyOffNormalDays: r.sundayDays } : { weeklyOffWorkDays: r.sundayDays };
  return computeEmployeePayroll({ profile, month: MONTH, days, policy, adjustment: { otHours: 0, ...sunday } });
};

describe('payroll matches the company statement (October 2026, ten rows + payslip 132)', () => {
  for (const r of OCTOBER) {
    test(`${r.code} ${r.name}`, () => {
      const p = priced(r);
      assert.equal(p.lopDays, r.lop, 'loss-of-pay days');
      const sundayPay = p.weeklyOffWorkEarnings + (p.weeklyOffNormalEarnings ?? 0);
      assert.ok(Math.abs(sundayPay - r.sundayPay) < 0.01, `Sunday pay ${sundayPay} vs ${r.sundayPay}`);
      assert.ok(Math.abs((p.esiWages ?? 0) - r.esiWages) < 0.01, `ESI wages ${p.esiWages} vs ${r.esiWages}`);
      assert.ok(Math.abs((p.pfWages ?? 0) - r.pfWages) < 0.5, `PF wages ${p.pfWages} vs ${r.pfWages}`);
      assert.equal(p.pfDeduction, r.pf, 'employee PF');
      assert.equal(p.esiDeduction, r.esi, 'employee ESI');
      assert.equal(p.ptDeduction, r.pt, 'professional tax');
      const statementDeductions = p.pfDeduction + p.esiDeduction + (p.ptDeductedFromNet ? p.ptDeduction : 0);
      assert.equal(statementDeductions, r.totalDeduction, 'total deduction');
      assert.equal(p.netPayable, r.net, 'net payable');
      assert.equal(p.employerPf, r.erPf, 'employer PF');
      assert.equal(p.employerPfAdmin, r.admin, 'employer admin charge');
      assert.equal(p.employerEdli, r.edli, 'employer EDLI');
    });
  }
});
