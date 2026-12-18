import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, mongodAvailable, Harness } from './helpers.js';
import { addDays, instantFromIst, istToday } from '../utils/istTime.js';

const SKIP = !mongodAvailable() ? 'no local mongod available (set MONGOMS_SYSTEM_BINARY)' : false;

describe('employee punches wait for administrator approval; admin can delete web punches', { skip: SKIP }, () => {
  let h: Harness;
  before(async () => { h = await startHarness(); });
  after(async () => { await h?.stop(); });

  const ok = (r: { status: number; body: any }, status = 200) => assert.equal(r.status, status, JSON.stringify(r.body));
  const employee = { id: 'emp1', role: 'EMPLOYEE' as const, empCode: 'E001', name: 'Asha One' };
  const adminUser = { name: 'Root Admin' };

  test('an employee check-in only creates a request; approving it writes the punch at the requested time', async () => {
    ok(await h.call('PUT', '/settings', { token: h.tokens.founder, body: { weeklyOffDays: [], shift: { startTime: '09:00', endTime: '17:30', minCheckoutForFullDay: '16:00' }, ess: { geofenceMode: 'OFF' } } }));
    const { punchService } = await import('../modules/attendance/punch.service.js');
    const day = addDays(istToday(), -12);

    const r = await punchService.requestPunch({ punchType: 'IN' }, employee, instantFromIst(day, '09:05:00'));
    assert.equal(r.pending, true);
    assert.equal(r.checkedIn, false, 'nothing is punched until an administrator approves');
    assert.equal(r.pendingPunch?.punchType, 'IN');
    assert.equal(await h.models.AttendanceModel.countDocuments({ employeeCode: 'E001', entryDate: day }), 0);

    await assert.rejects(punchService.requestPunch({ punchType: 'IN' }, employee, instantFromIst(day, '09:10:00')), /waiting for approval/);

    const [req] = await punchService.listRequests({ status: 'PENDING', empCode: 'E001' });
    const done = await punchService.approveRequest(req.id, adminUser);
    assert.equal(done.status, 'APPROVED');
    const p: any = await h.models.AttendanceModel.findOne({ employeeCode: 'E001', entryDate: day }).lean();
    assert.equal(p.entryTime, '09:05:00', 'stamped with the time the employee pressed the button');
    assert.equal(p.meta.approvedBy, 'Root Admin');
    await assert.rejects(punchService.approveRequest(req.id, adminUser), /already approved/);

    // check-out goes through the same approval
    const out = await punchService.requestPunch({ punchType: 'OUT' }, employee, instantFromIst(day, '17:35:00'));
    assert.equal(out.pendingPunch?.punchType, 'OUT');
    const [outReq] = await punchService.listRequests({ status: 'PENDING', empCode: 'E001' });
    await punchService.approveRequest(outReq.id, adminUser);
    assert.equal(await h.models.AttendanceModel.countDocuments({ employeeCode: 'E001', entryDate: day }), 2);
  });

  test('a rejected request writes nothing and frees the employee to try again', async () => {
    const { punchService } = await import('../modules/attendance/punch.service.js');
    const day = addDays(istToday(), -11);
    await punchService.requestPunch({ punchType: 'IN' }, employee, instantFromIst(day, '09:00:00'));
    const [req] = await punchService.listRequests({ status: 'PENDING', empCode: 'E001' });
    const rej = await punchService.rejectRequest(req.id, adminUser, 'Not at work');
    assert.equal(rej.status, 'REJECTED');
    assert.equal(await h.models.AttendanceModel.countDocuments({ employeeCode: 'E001', entryDate: day }), 0);
    const again = await punchService.requestPunch({ punchType: 'IN' }, employee, instantFromIst(day, '09:30:00'));
    assert.equal(again.pending, true);
    const [r2] = await punchService.listRequests({ status: 'PENDING', empCode: 'E001' });
    await punchService.rejectRequest(r2.id, adminUser);
  });

  test('over HTTP: an employee punch is a request; a founder punch is direct', async () => {
    const res = await h.call('POST', '/attendance/punch', { token: h.tokens.employee1, body: { punchType: 'IN' } });
    ok(res);
    assert.equal(res.body.data.pending, true);
    const list = await h.call('GET', '/attendance/punch-requests?status=PENDING', { token: h.tokens.founder });
    ok(list);
    assert.ok(list.body.data.length >= 1);
    const denied = await h.call('GET', '/attendance/punch-requests', { token: h.tokens.employee1 });
    assert.equal(denied.status, 403);
  });

  test('admin deletes web punches: only the check-out, or the whole day', async () => {
    const { punchService } = await import('../modules/attendance/punch.service.js');
    const day = addDays(istToday(), -12); // E001 has a web IN and OUT from the first test
    assert.equal((await punchService.resetPunches('E001', day, 'OUT')).deleted, 1);
    assert.equal(await h.models.AttendanceModel.countDocuments({ employeeCode: 'E001', entryDate: day }), 1);
    assert.equal((await punchService.resetPunches('E001', day, 'ALL')).deleted, 1);
    assert.equal(await h.models.AttendanceModel.countDocuments({ employeeCode: 'E001', entryDate: day }), 0);
    await assert.rejects(punchService.resetPunches('E001', day, 'ALL'), /no check-in or check-out/);
  });

  test('admin deletes machine punches too, and a re-sync cannot bring them back', async () => {
    const { punchService } = await import('../modules/attendance/punch.service.js');
    const { PunchSuppressionModel } = await import('../modules/attendance/punchSuppression.model.js');
    const day = addDays(istToday(), -13);
    const mk = (t: string, hash: string) => ({ sourceId: 'office', sourceName: 'Office', employeeCode: 'E001', employeeName: 'E', punchDateTime: new Date(`${day}T${t}:00+05:30`), entryDate: day, entryTime: `${t}:00`, machineId: '1', origin: 'DEVICE', vendorRecordHash: hash });
    await h.models.AttendanceModel.insertMany([mk('08:48', 'h-del-1'), mk('09:01', 'h-del-2')]);
    assert.equal((await punchService.resetPunches('E001', day, 'OUT')).deleted, 1);
    assert.equal(await h.models.AttendanceModel.countDocuments({ employeeCode: 'E001', entryDate: day }), 1);
    assert.equal((await punchService.resetPunches('E001', day, 'ALL')).deleted, 1);
    assert.equal(await h.models.AttendanceModel.countDocuments({ employeeCode: 'E001', entryDate: day }), 0);
    const sup: any = await PunchSuppressionModel.findOne({ employeeCode: 'E001', businessDate: day }).lean();
    assert.deepEqual([...sup.punchHashes].sort(), ['h-del-1', 'h-del-2']);
  });
});
