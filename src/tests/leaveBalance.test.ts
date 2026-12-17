import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, mongodAvailable, Harness } from './helpers.js';

const SKIP = !mongodAvailable() ? 'no local mongod available (set MONGOMS_SYSTEM_BINARY)' : false;

describe('one leave balance: imported opening balance, 12 new days each January, unused days carry over', { skip: SKIP }, () => {
  let h: Harness;
  before(async () => { h = await startHarness(); });
  after(async () => { await h?.stop(); });

  const bal = async (empCode: string, year: number) => {
    const { requestsService } = await import('../modules/requests/requests.service.js');
    return requestsService.getLeaveBalance(empCode, year);
  };
  const leave = (over: Record<string, unknown>) => ({
    id: `req_${Math.random()}`, empCode: 'E001', empName: 'Asha One', requestType: 'LEAVE', leaveType: 'CASUAL_LEAVE',
    reason: 'x', status: 'APPLIED', createdAt: new Date().toISOString(), ...over,
  });

  test('2026 starts from the sheet balance; only leave from 1 Dec is deducted', async () => {
    await h.models.LeaveOpeningModel.create({ empCode: 'E001', year: 2026, balance: 5, fromDate: '2026-12-01' });
    await h.models.RequestModel.create([
      leave({ date: '2026-10-05', days: 1, leaveYear: 2026 }),   // before the sheet date: already in the sheet balance
      leave({ date: '2026-12-10', days: 1.5, leaveYear: 2026 }), // after: deducted
      leave({ date: '2026-12-20', days: 1, leaveYear: 2026, status: 'PENDING' }), // pending: shown, not deducted
      leave({ date: '2026-12-22', days: 1, leaveYear: 2026, leaveType: 'UNPAID_LEAVE' }), // unpaid never uses the pool
    ]);
    const b = await bal('E001', 2026);
    assert.deepEqual([b.carriedOver, b.quota, b.entitled, b.used, b.pending, b.available], [5, 0, 5, 1.5, 1, 3.5]);
  });

  test('2027 gives 12 new days plus the unused 2026 days (3.5)', async () => {
    const b = await bal('E001', 2027);
    assert.deepEqual([b.quota, b.carriedOver, b.entitled, b.used, b.available], [12, 3.5, 15.5, 0, 15.5]);
    await h.models.RequestModel.create(leave({ date: '2027-02-02', days: 2, leaveYear: 2027 }));
    assert.equal((await bal('E001', 2027)).available, 13.5);
    // and 2028 carries what is left of 2027
    assert.equal((await bal('E001', 2028)).carriedOver, 13.5);
  });

  test('admin can set the paid leave left, and unpaid leave is counted separately', async () => {
    const { requestsService } = await import('../modules/requests/requests.service.js');
    const before = await bal('E001', 2026);
    assert.equal(before.unpaid, 1);
    const after = await requestsService.setLeaveAvailable('E001', 2026, 8);
    assert.deepEqual([after.available, after.used], [8, 1.5]);
    assert.equal((await requestsService.setLeaveAvailable('E001', 2026, 0.5)).available, 0.5);
    await assert.rejects(() => requestsService.setLeaveAvailable('E001', 2026, 1.3));
    // put it back so later tests see the original figures
    await requestsService.setLeaveAvailable('E001', 2026, 3.5);
  });

  test('applying for more than the paid leave left: refused, or split into paid + unpaid when opted in', async () => {
    const { requestsService } = await import('../modules/requests/requests.service.js');
    const as = 'E001';
    await h.models.LeaveOpeningModel.create({ empCode: as, year: 2029, balance: 1, fromDate: '2029-01-01' });
    // Tue 6 Feb 2029 to Wed 7 Feb 2029: 2 working days, 1 paid day left
    const input = { empCode: as, requestType: 'LEAVE', leaveType: 'CASUAL_LEAVE', reason: 'trip', date: '2029-02-06', endDate: '2029-02-07' };
    await assert.rejects(() => requestsService.createRequest(input), /Not enough leave balance/);
    const made = await requestsService.createRequest({ ...input, autoUnpaid: true });
    assert.deepEqual(made.autoUnpaid, { paidDays: 1, unpaidDays: 1 });
    const rows = await h.models.RequestModel.find({ empCode: as, leaveYear: 2029 }).sort({ date: 1 }).lean();
    assert.deepEqual(rows.map((r: any) => [r.date, r.leaveType, r.days]), [['2029-02-06', 'CASUAL_LEAVE', 1], ['2029-02-07', 'UNPAID_LEAVE', 1]]);
  });

  test('an employee with no sheet balance has nothing in 2026 but still gets 12 in 2027', async () => {
    const a = await bal('E002', 2026);
    assert.equal(a.available, 0);
    const b = await bal('E002', 2027);
    assert.deepEqual([b.quota, b.carriedOver, b.available], [12, 0, 12]);
  });
});
