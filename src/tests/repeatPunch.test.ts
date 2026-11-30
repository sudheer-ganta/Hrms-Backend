process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(48);
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, mongodAvailable, Harness } from './helpers.js';
import { attendanceDayService, dropRepeatPunches } from '../modules/attendance/attendanceDay.service.js';
import { addDays, istToday, instantFromIst } from '../utils/istTime.js';

const SKIP = !mongodAvailable() ? 'no local mongod available (set MONGOMS_SYSTEM_BINARY)' : false;
const at = (hhmm: string) => ({ punchDateTime: instantFromIst('2026-10-07', `${hhmm}:00`) });

describe('a repeat punch within the minimum gap is ignored', () => {
  test('the first punch of a burst is kept, the repeats are dropped', () => {
    const kept = dropRepeatPunches([at('09:00'), at('09:01'), at('18:00')], 10 * 60_000);
    assert.equal(kept.length, 2);
    assert.deepEqual(kept.map((p) => p.punchDateTime.toISOString()), [at('09:00'), at('18:00')].map((p) => p.punchDateTime.toISOString()));
  });
  test('a chain of repeats collapses, measured from the last KEPT punch', () => {
    const kept = dropRepeatPunches([at('09:00'), at('09:04'), at('09:08'), at('09:12')], 10 * 60_000);
    assert.equal(kept.length, 2, '09:00 kept, 09:04 and 09:08 within 10 min of it dropped, 09:12 kept');
  });
  test('a gap of 0 keeps every punch', () => {
    assert.equal(dropRepeatPunches([at('09:00'), at('09:01')], 0).length, 2);
  });
});

describe('checked in, pressed again a minute later by mistake (real app + MongoDB)', { skip: SKIP }, () => {
  let h: Harness;
  const DAY = addDays(istToday(), -3);
  before(async () => { h = await startHarness(); });
  after(async () => { await h?.stop(); });

  const punch = (code: string, time: string) =>
    h.models.AttendanceModel.create({
      sourceId: 'budigere', sourceName: 'Budigere', siteId: 'budigere', employeeCode: code, employeeName: code,
      punchDateTime: instantFromIst(DAY, `${time}:00`), entryDate: DAY, entryTime: `${time}:00`,
      machineId: '1', origin: 'DEVICE', vendorRecordHash: `${code}-${DAY}-${time}`,
    });
  const dayOf = async (code: string) => (await h.call('GET', `/attendance/days?fromDate=${DAY}&toDate=${DAY}&employeeCode=${code}`, { token: h.tokens.founder })).body.data[0];
  const recompute = (code: string) => attendanceDayService.recomputeMany([{ employeeCode: code, businessDate: DAY }]);

  test('the mistake does not end the day: only one real punch so far, flagged as a missed punch, not absent', async () => {
    await punch('E001', '09:00');
    await punch('E001', '09:01');
    await recompute('E001');
    const d = await dayOf('E001');
    assert.equal(d.firstIn, '09:00');
    assert.equal(d.lastOut, null, 'the 09:01 repeat is not a check-out');
    assert.equal(d.status, 'MISSED_PUNCH', 'still paid and flagged, never absent');
  });

  test('the real check-out later ends the day with the full hours', async () => {
    await punch('E001', '17:45');
    await recompute('E001');
    const d = await dayOf('E001');
    assert.equal(d.firstIn, '09:00');
    assert.equal(d.lastOut, '17:45');
    assert.equal(d.status, 'PRESENT');
    assert.equal(d.workMinutes, 525);
  });

  test('with the gap switched off (0) the old behaviour returns: the 09:01 punch counts as the check-out', async () => {
    const t = h.tokens.founder;
    const set = await h.call('PUT', '/settings', { token: t, body: { punches: { minGapMinutes: 0 } } });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    await punch('E002', '09:00');
    await punch('E002', '09:01');
    await recompute('E002');
    const d = await dayOf('E002');
    assert.equal(d.lastOut, '09:01');
  });

  test('the machine day summary with OUT a minute after IN is treated the same way', async () => {
    const t = h.tokens.founder;
    assert.equal((await h.call('PUT', '/settings', { token: t, body: { punches: { minGapMinutes: 10 } } })).status, 200);
    await h.models.InOutModel.create({
      sourceId: 'budigere', sourceName: 'Budigere', employeeCode: 'E002', vendorEmployeeCode: 'E002', employeeName: 'E002', date: DAY,
      inTime: '09:00', outTime: '09:01', workTime: '00:01', workMinutes: 1, overTime: '00:00', breakTime: '00:00', lateIn: '00:00', earlyOut: '00:00',
      status: 'P', remark: '--', syncedAt: new Date(), recordKey: `budigere_E002_${DAY}`,
    });
    await h.models.AttendanceModel.deleteMany({ employeeCode: 'E002' });
    await recompute('E002');
    const d = await dayOf('E002');
    assert.equal(d.firstIn, '09:00');
    assert.equal(d.lastOut, null, 'the summary OUT one minute after IN is not a check-out');
    assert.equal(d.status, 'MISSED_PUNCH');
  });

  test('the setting is validated', async () => {
    const t = h.tokens.founder;
    assert.equal((await h.call('PUT', '/settings', { token: t, body: { punches: { minGapMinutes: -1 } } })).status, 400);
    assert.equal((await h.call('PUT', '/settings', { token: t, body: { punches: { minGapMinutes: 500 } } })).status, 400);
    assert.equal((await h.call('PUT', '/settings', { token: t, body: { punches: { minGapMinutes: 15 } } })).status, 200);
    assert.equal((await h.call('GET', '/settings', { token: t })).body.data.punches.minGapMinutes, 15);
  });
});
