process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(48);
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveDay, ActiveAdjustment } from '../modules/attendance/attendanceResolver.js';
import { DEFAULT_SETTINGS } from '../modules/settings/policy.service.js';

const TODAY = '2026-12-12';
const adj: ActiveAdjustment = { id: 'a1', requestId: 'adj_hr_1', kind: 'UNPAID_OFF' };
const run = (date: string, withAdj: boolean) => resolveDay(date, withAdj ? { adjustments: [adj] } : undefined, { policy: DEFAULT_SETTINGS, today: TODAY });

// HR "Cancel pay" on a weekly off: the Sunday stays a Sunday but costs one day of loss of pay.
describe('Cancel pay on a weekly off', () => {
  test('a Sunday with Cancel pay is an unpaid off day', () => {
    const d = run('2026-11-15', true);
    assert.equal(d.status, 'WEEKLY_OFF');
    assert.equal(d.unpaidOffDay, true);
    assert.equal(d.statusLabel, 'Weekly Off (unpaid)');
    assert.equal(d.adjustmentId, 'a1');
  });
  test('the same Sunday without it stays paid', () => {
    const d = run('2026-11-15', false);
    assert.equal(d.unpaidOffDay, false);
    assert.equal(d.statusLabel, 'Weekly Off');
  });
  test('on an ordinary working day it does nothing (a day that is not an off day cannot be cancelled)', () => {
    const d = run('2026-11-16', true);
    assert.notEqual(d.status, 'WEEKLY_OFF');
    assert.equal(d.unpaidOffDay, false);
  });
});
