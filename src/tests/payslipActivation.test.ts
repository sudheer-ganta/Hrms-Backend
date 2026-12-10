import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, mongodAvailable, Harness } from './helpers.js';
import { istToday } from '../utils/istTime.js';

const SKIP = !mongodAvailable() ? 'no local mongod available (set MONGOMS_SYSTEM_BINARY)' : false;

describe('payslip activation (real app, real MongoDB)', { skip: SKIP }, () => {
  let h: Harness;
  const cur = istToday().slice(0, 7);
  const PAST = '2026-08';
  before(async () => { h = await startHarness(); });
  after(async () => { await h?.stop(); });

  test('an employee sees the current month, but not a past month until HR activates it', async () => {
    const own = (month: string) => h.call('GET', `/payroll/employee/E001?month=${month}`, { token: h.tokens.employee1 });
    assert.equal((await own(cur)).status, 200, 'current month (earnings so far) is always visible');
    const hidden = await own(PAST);
    assert.equal(hidden.status, 403);
    assert.match(hidden.body.error.message, /not been released/);

    const act = await h.call('POST', '/payroll/payslip-activation', { token: h.tokens.superAdmin, body: { empCode: 'E001', month: PAST } });
    assert.equal(act.status, 200, JSON.stringify(act.body));
    assert.equal((await own(PAST)).status, 200, 'released month is now visible');
    assert.equal((await own('2026-07')).status, 403, 'other past months stay hidden');
    const list = await h.call('GET', '/payroll/payslip-activation/E001', { token: h.tokens.employee1 });
    assert.deepEqual(list.body.data.months, [PAST]);

    const off = await h.call('POST', '/payroll/payslip-activation', { token: h.tokens.superAdmin, body: { empCode: 'E001', month: PAST, active: false } });
    assert.equal(off.status, 200);
    assert.equal((await own(PAST)).status, 403, 'hidden again');
  });

  test('activation is per employee, and only HR can change it', async () => {
    await h.call('POST', '/payroll/payslip-activation', { token: h.tokens.superAdmin, body: { empCode: 'E001', month: PAST } });
    assert.equal((await h.call('GET', `/payroll/employee/E002?month=${PAST}`, { token: h.tokens.employee2 })).status, 403, 'E002 was not activated');
    assert.equal((await h.call('POST', '/payroll/payslip-activation', { token: h.tokens.employee1, body: { empCode: 'E001', month: PAST } })).status, 403, 'employees cannot activate');
    assert.equal((await h.call('GET', `/payroll/employee/E002?month=${PAST}`, { token: h.tokens.superAdmin })).status, 200, 'admins are never limited');
  });
});
