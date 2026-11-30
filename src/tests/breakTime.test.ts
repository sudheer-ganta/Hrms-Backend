process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(48);
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, mongodAvailable, Harness } from './helpers.js';
import { attendanceDayService, breaksFromPunches, dropRepeatPunches } from '../modules/attendance/attendanceDay.service.js';
import { addDays, istToday, instantFromIst } from '../utils/istTime.js';

const SKIP = !mongodAvailable() ? 'no local mongod available (set MONGOMS_SYSTEM_BINARY)' : false;
const at = (hhmm: string) => ({ punchDateTime: instantFromIst('2026-10-07', `${hhmm}:00`) });

describe('break time from the punches (prayer, lunch)', () => {
  test('in, out, in, out: the gap between the middle two is the break', () => {
    assert.deepEqual(breaksFromPunches([at('09:00'), at('13:10'), at('13:45'), at('18:00')]), [{ outAt: '13:10', inAt: '13:45', minutes: 35 }]);
  });
  test('two breaks in one day are both listed', () => {
    const b = breaksFromPunches([at('09:00'), at('13:10'), at('13:45'), at('15:30'), at('15:50'), at('18:00')]);
    assert.deepEqual(b.map((x) => x.minutes), [35, 20]);
  });
  test('in and out only: no break. A single punch: no break', () => {
    assert.deepEqual(breaksFromPunches([at('09:00'), at('18:00')]), []);
    assert.deepEqual(breaksFromPunches([at('09:00')]), []);
  });
  test('a mistaken repeat punch is dropped first, so it is not mistaken for a break', () => {
    const kept = dropRepeatPunches([at('09:00'), at('09:01'), at('18:00')], 10 * 60_000);
    assert.deepEqual(breaksFromPunches(kept), []);
  });
  test('back from a break and still at work (no final out yet): that break is counted', () => {
    assert.deepEqual(breaksFromPunches([at('09:00'), at('13:10'), at('13:45')]), [{ outAt: '13:10', inAt: '13:45', minutes: 35 }]);
  });
});

describe('break time on the day, through the real app (real app + MongoDB)', { skip: SKIP }, () => {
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

  test('a prayer break is shown, and does NOT change the status or the working hours', async () => {
    for (const t of ['09:00', '13:10', '13:45', '18:00']) await punch('E001', t);
    await attendanceDayService.recomputeMany([{ employeeCode: 'E001', businessDate: DAY }]);
    const d = await dayOf('E001');
    assert.equal(d.breakMinutes, 35);
    assert.deepEqual(d.breaks, [{ outAt: '13:10', inAt: '13:45', minutes: 35 }]);
    assert.equal(d.status, 'PRESENT');
    assert.equal(d.workMinutes, 540, 'first punch to last punch, nothing deducted');
  });

  test('a day with no break carries 0, and the month total adds the days up', async () => {
    for (const t of ['09:00', '17:30']) await punch('E002', t);
    await attendanceDayService.recomputeMany([{ employeeCode: 'E002', businessDate: DAY }]);
    const d = await dayOf('E002');
    assert.equal(d.breakMinutes, 0);
    assert.equal(d.breaks, undefined);
    const sheet = (await h.call('GET', `/attendance/timesheet?fromDate=${DAY}&toDate=${DAY}`, { token: h.tokens.founder })).body.data;
    assert.equal(sheet.find((r: any) => r.employeeCode === 'E001').totals.breakMinutes, 35);
    assert.equal(sheet.find((r: any) => r.employeeCode === 'E002').totals.breakMinutes, 0);
  });
});
