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

/** Wellbeing's salary statement (WB_SALARY_OCT_2026) has no PF, ESI or professional tax: net pay = gross. */
const OCT = '2026-10';
const full: DayFacts = { firstIn: '09:00', lastOut: '17:30', workMinutes: 510, punchCount: 2 };
const days = daysInMonth(OCT).map((d) => resolveDay(d, full, { policy: DEFAULT_SETTINGS, today: '2026-11-30' }));

const profile = (company?: 'wellbeing'): EmployeeProfile => ({
  empCode: '0431', name: 'Juber Ahmed', otEligible: false, status: 'active', company,
  ...pickSalary(computeSalaryBreakdown({ monthlyCtc: 23000, employerPf: 0, employeePf: 0, employerEsic: 0, employeeEsic: 0, professionalTax: 0, minimumBonus: 0 })!),
});

describe('Wellbeing company has no statutory deductions', () => {
  test('Wellbeing: 23,000 fixed wages, full month -> net 23,000', () => {
    const r = computeEmployeePayroll({ profile: profile('wellbeing'), month: OCT, days, policy: DEFAULT_SETTINGS });
    assert.equal(r.pfDeduction, 0);
    assert.equal(r.esiDeduction, 0);
    assert.equal(r.ptDeduction, 0);
    assert.equal(r.netPayable, 23000);
  });

  test('ColorMyles (no company set) still has PF and PT cut', () => {
    const r = computeEmployeePayroll({ profile: profile(), month: OCT, days, policy: DEFAULT_SETTINGS });
    assert.ok(r.pfDeduction > 0);
    assert.ok(r.netPayable < 23000);
  });
});
