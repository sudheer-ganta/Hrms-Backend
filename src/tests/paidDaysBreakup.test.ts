import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paidDaysBreakup } from '../modules/payroll/paidDaysBreakup.js';

const base: any = {
  monthDays: 30, payableDays: 28, lopDays: 2, weeklyOffs: 4, holidays: 1, leaveDays: 2,
  weeklyOffWorkDays: 0, holidayWorkDays: 0, weeklyOffWorkEarnings: 0, holidayWorkEarnings: 0,
};

test('paid days include Sundays and holidays and the lines foot to the total', () => {
  const b = paidDaysBreakup(base);
  assert.equal(b.paidDays, 28);
  assert.equal(b.workedDays + b.weeklyOffDays + b.holidayDays + b.paidLeaveDays, b.paidDays);
  assert.equal(b.workedDays, 21);
  assert.equal(b.offDayWork.length, 0);
});

test('work on Sunday / holiday is broken out with days and amount', () => {
  const b = paidDaysBreakup({ ...base, weeklyOffWorkDays: 2, weeklyOffWorkEarnings: 1500, holidayWorkDays: 1, holidayWorkEarnings: 900, weeklyOffNormalDays: 1, weeklyOffNormalEarnings: 400 });
  assert.deepEqual(b.offDayWork.map((r) => [r.code, r.days, r.amount]), [['WEEKLY_OFF_WORK', 2, 1500], ['WEEKLY_OFF_NORMAL', 1, 400], ['HOLIDAY_WORK', 1, 900]]);
});

test('extra pay lists weekday overtime and Sunday work with quantity, rate and one total', () => {
  // The October payslip shape: 50.58 h overtime = 7,873.49 and 3 Sundays = 3,735.69.
  const b = paidDaysBreakup({ ...base, totalOtHours: 50.58, otEarnings: 7873.49, otRatePerHour: 155.65, weeklyOffWorkDays: 3, weeklyOffWorkEarnings: 3735.69 });
  assert.deepEqual(b.extraPay.rows.map((r) => [r.code, r.quantity, r.amount]), [['OT', '50.58 hrs', 7873.49], ['WEEKLY_OFF_WORK', '3 day(s)', 3735.69]]);
  assert.equal(b.extraPay.rows[0].rate, '₹155.65 / hr');
  assert.equal(b.extraPay.rows[1].rate, '₹1,245.23 / day');
  assert.equal(b.extraPay.total, 11609.18);
});

test('no overtime and no off-day work means no extra-pay rows', () => {
  const b = paidDaysBreakup({ ...base, totalOtHours: 0, otEarnings: 0 });
  assert.deepEqual(b.extraPay, { rows: [], total: 0 });
});
