import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthDueForAutoClose } from '../modules/payroll/payrollAutoClose.js';

const cfg = { enabled: true, FROM_MONTH: '2026-12', AFTER_HOUR_IST: 6 };
// IST = UTC + 5:30
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);

test('auto-close: nothing before the month has ended', () => {
  assert.equal(monthDueForAutoClose(ist('2026-12-15', '10:00'), cfg), null);
});

test('auto-close: November stays manual (before FROM_MONTH)', () => {
  assert.equal(monthDueForAutoClose(ist('2026-12-02', '10:00'), cfg), null);
});

test('auto-close: waits for the grace hour on the 1st, then closes the month that ended', () => {
  assert.equal(monthDueForAutoClose(ist('2027-01-01', '00:30'), cfg), null);
  assert.equal(monthDueForAutoClose(ist('2027-01-01', '06:00'), cfg), '2026-12');
  assert.equal(monthDueForAutoClose(ist('2027-01-03', '12:00'), cfg), '2026-12');
});

test('auto-close: year rollover and switch-off', () => {
  assert.equal(monthDueForAutoClose(ist('2027-02-01', '07:00'), cfg), '2027-01');
  assert.equal(monthDueForAutoClose(ist('2027-01-03', '12:00'), { ...cfg, enabled: false }), null);
});
