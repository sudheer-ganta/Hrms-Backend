process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(48);
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildRequestMail, recipients } from '../modules/requests/requestNotifier.js';
import { AttendanceRegularizationRequest } from '../modules/requests/requests.types.js';

const base: AttendanceRegularizationRequest = {
  id: 'req_1', empCode: '0132', empName: 'Sudheer <b>', requestType: 'LEAVE', date: '2026-12-01', endDate: '2026-12-03',
  days: 3, leaveType: 'CASUAL_LEAVE', reason: 'Family function', status: 'PENDING', createdAt: '2026-11-26T10:00:00.000Z',
};

describe('new-request notification mail', () => {
  test('goes to ds@lifekrafts.com by default', () => {
    delete process.env.REQUEST_NOTIFY_EMAIL;
    assert.deepEqual(recipients(), ['ds@lifekrafts.com']);
  });
  test('leave mail names the person, dates, type and days, and escapes HTML', () => {
    const m = buildRequestMail(base);
    assert.match(m.subject, /Leave request: Sudheer <b> \(0132\), 2026-12-01 to 2026-12-03/);
    assert.ok(m.html.includes('Sudheer &lt;b&gt;'));
    assert.ok(m.html.includes('Casual leave') && m.html.includes('Family function'));
  });
  test('missed-punch mail shows in and out times', () => {
    const m = buildRequestMail({ ...base, requestType: 'MISSED_PUNCH', endDate: undefined, date: '2026-11-25', inTime: '09:00', outTime: '18:00', leaveType: undefined, days: undefined });
    assert.match(m.subject, /Missed punch/);
    assert.ok(m.html.includes('09:00') && m.html.includes('18:00'));
  });
});

import { buildDecisionMail } from '../modules/requests/requestNotifier.js';
describe('decision mail to the employee', () => {
  test('approved and rejected wording, HR note included', () => {
    const a = buildDecisionMail({ ...base, status: 'APPLIED' });
    assert.match(a.subject, /was approved/);
    const r = buildDecisionMail({ ...base, status: 'REJECTED', reviewComment: 'Team is short <that week>' });
    assert.match(r.subject, /was rejected/);
    assert.ok(r.html.includes('Team is short &lt;that week&gt;'));
    const v = buildDecisionMail({ ...base, status: 'REVOKED', revokeReason: 'Plan changed' });
    assert.match(v.subject, /cancelled by HR/);
  });
});
