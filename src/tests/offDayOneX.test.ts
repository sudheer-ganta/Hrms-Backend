import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeEmployeePayroll } from '../modules/payroll/payroll.service.js';
import { DEFAULT_SETTINGS } from '../modules/settings/policy.service.js';
import { resolveDay, DayFacts } from '../modules/attendance/attendanceResolver.js';
import { daysInMonth } from '../utils/istTime.js';
import { EmployeeProfile } from '../modules/employees/employeeMaster.types.js';

// Sunday / holiday work: 1x on the ColorMyles office site, the normal 2x on other sites.
const policy = { ...DEFAULT_SETTINGS, offDayWork: { weeklyOff: { recognition: 'AUTOMATIC' as const }, paidHoliday: { recognition: 'AUTOMATIC' as const } }, holidays: [{ id: 'h', date: '2026-11-10', name: 'Fest', type: 'NATIONAL' as const, paid: true }] };
const worked: DayFacts = { firstIn: '09:00', lastOut: '17:30', workMinutes: 510, punchCount: 2 };
const SUN = '2026-11-08';
const pay = (location: string) => {
  const profile = { empCode: '26', name: 'T', otEligible: true, status: 'active', location, monthlyCtc: 30000, basicSalary: 13500, da: 2826, hra: 4725, specialAllowance: 4129, otherAllowance: 1620 } as unknown as EmployeeProfile;
  const days = daysInMonth('2026-11').map((d) => resolveDay(d, d === SUN || d === '2026-11-10' || (d >= '2026-11-02' && d <= '2026-11-07') ? worked : undefined, { policy, today: '2026-12-09' }));
  return computeEmployeePayroll({ profile, month: '2026-11', days, policy, adjustment: { otHours: 0 } });
};

describe('Sunday / holiday work rate by site', () => {
  test('office (ColorMyles) is paid 1x, another site 2x', () => {
    const office = pay('office');
    const budigere = pay('budigere');
    assert.ok(office.weeklyOffWorkEarnings > 0 && office.holidayWorkEarnings > 0);
    assert.ok(Math.abs(budigere.weeklyOffWorkEarnings - 2 * office.weeklyOffWorkEarnings) < 0.02);
    assert.ok(Math.abs(budigere.holidayWorkEarnings - 2 * office.holidayWorkEarnings) < 0.02);
  });
});

describe('no weekday OT on the ColorMyles office site', () => {
  test('office people get no weekday OT from punches even with OT on; other sites keep it', () => {
    const shift = { ...DEFAULT_SETTINGS.shift, otWindows: [{ start: '17:30', end: '19:30' }] };
    const pol = { ...DEFAULT_SETTINGS, shift, overtime: { ...DEFAULT_SETTINGS.overtime, enabled: true } };
    const late: DayFacts = { firstIn: '09:00', lastOut: '19:30', workMinutes: 630, punchCount: 2 };
    // attendanceDay.service passes otEligible=false for the office site (noWeekdayOtSites)
    assert.equal(resolveDay('2026-11-03', late, { policy: pol, today: '2026-12-09', otEligible: false }).overtimeMinutes, 0);
    assert.ok(resolveDay('2026-11-03', late, { policy: pol, today: '2026-12-09', otEligible: true }).overtimeMinutes > 0);
  });
});

import { markUnpaidWeeklyOffs } from '../modules/attendance/attendanceResolver.js';
describe('a whole absent week takes its Sunday (and holiday) with it (ColorMyles office)', () => {
  const pol = { ...DEFAULT_SETTINGS, holidays: [{ id: 'h', date: '2026-11-10', name: 'Diwali', type: 'NATIONAL' as const, paid: true }] };
  const run = (facts: Record<string, DayFacts | undefined>) => markUnpaidWeeklyOffs(daysInMonth('2026-11').map((d) => resolveDay(d, facts[d], { policy: pol, today: '2026-12-09' })));
  const flagged = (days: ReturnType<typeof run>) => days.filter((d) => d.unpaidOffDay).map((d) => d.businessDate);
  const work = (from: number, to: number) => Object.fromEntries(daysInMonth('2026-11').filter((d) => +d.slice(8) >= from && +d.slice(8) <= to).map((d) => [d, worked]));

  test('absent Mon 9 - Sat 14 (holiday Tue 10): Sunday 15 and the holiday are unpaid; Sunday 8 is paid', () => {
    const days = run({ ...work(2, 7), ...work(16, 30) });
    assert.deepEqual(flagged(days), ['2026-11-10', '2026-11-15']);
  });
  test('only Saturday and Monday absent around a Sunday: the Sunday is paid', () => {
    const days = run({ ...work(2, 6), ...work(10, 30) }); // absent Sat 7 and Mon 9 only (Tue 10 is the holiday)
    assert.deepEqual(flagged(days), []);
  });
  test('a worked day in the week, or paid leave, keeps the Sunday paid', () => {
    assert.deepEqual(flagged(run({ ...work(2, 6), ...work(12, 12), ...work(16, 30) })), []);
  });
});

describe('ColorMyles office: 7 hours is a full day, less is a half day', () => {
  const f = (firstIn: string, lastOut: string, workMinutes: number): DayFacts => ({ firstIn, lastOut, workMinutes, punchCount: 2 });
  const st = (facts: DayFacts, fullDayMinutes?: number) => resolveDay('2026-11-04', facts, { policy: DEFAULT_SETTINGS, today: '2026-12-09', fullDayMinutes }).status;
  test('4h09 leaving 17:47: Present under the shift rule, half day with the 7 hour rule', () => {
    assert.equal(st(f('13:51', '17:47', 249)), 'PRESENT');
    assert.equal(st(f('13:51', '17:47', 249), 420), 'HALF_DAY');
  });
  test('7h is a full day, 6h59 a half day, under 3h is absent', () => {
    assert.equal(st(f('09:00', '16:00', 420), 420), 'PRESENT');
    assert.equal(st(f('09:00', '15:59', 419), 420), 'HALF_DAY');
    assert.equal(st(f('09:00', '11:30', 150), 420), 'ABSENT');
  });
});
