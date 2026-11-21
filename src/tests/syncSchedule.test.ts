import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { isDue, nextDue, describeWindows, inWindow } from '../modules/sync/syncSchedule.js';
import { instantFromIst } from '../utils/istTime.js';
import { validatePolicyUpdate, mergeWithDefaults, DEFAULT_SYNC_WINDOWS } from '../modules/settings/policy.service.js';

const at = (hhmm: string, date = '2026-11-23') => instantFromIst(date, hhmm);
const W = DEFAULT_SYNC_WINDOWS;

/** Runs the one-minute checks across a whole IST day and returns the times an update would start. */
function simulateDay(date: string, windows = W): string[] {
  const runs: string[] = [];
  let last: Date | null = at('00:00', date); // an update just before midnight: normal state, not a catch-up
  last = new Date(last.getTime() - 60 * 60_000);
  for (let minute = 0; minute < 24 * 60; minute++) {
    const now = new Date(at('00:00', date).getTime() + minute * 60_000);
    if (isDue(now, last, windows)) {
      runs.push(now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }));
      last = now;
    }
  }
  return runs;
}

describe('automatic update schedule (time windows)', () => {
  test('a normal day: 9:00-10:30 every 30 min, quiet until 5:30 PM, then every 30 min to 7 PM, then hourly', () => {
    assert.deepEqual(simulateDay('2026-11-23'), [
      '00:00', '01:00', '02:00', '03:00', '04:00', '05:00', '06:00', '07:00', '08:00',
      '09:00', '09:30', '10:00', '10:30',
      '17:30', '18:00', '18:30', '19:00',
      '20:00', '21:00', '22:00', '23:00',
    ]);
  });

  test('nothing runs between 10:30 and 5:30 PM', () => {
    const runs = simulateDay('2026-11-23');
    assert.ok(!runs.some((t) => t > '10:30' && t < '17:30'));
    // About 21 updates a day instead of 288 (every 5 minutes).
    assert.ok(runs.length < 25);
  });

  test('windows that cross midnight match on both sides of it', () => {
    const night = { from: '19:00', to: '09:00', everyMinutes: 60 };
    for (const t of ['19:00', '23:59', '00:00', '08:59', '09:00']) assert.ok(inWindow(Number(t.slice(0, 2)) * 60 + Number(t.slice(3)), night), t);
    for (const t of ['09:01', '12:00', '18:59']) assert.ok(!inWindow(Number(t.slice(0, 2)) * 60 + Number(t.slice(3)), night), t);
  });

  test('never run before: one update straight away; a server that was off for over 9 hours catches up once, even mid-day', () => {
    assert.equal(isDue(at('13:00'), null, W), true);
    assert.equal(isDue(at('13:00'), new Date(at('13:00').getTime() - 10 * 3600_000), W), true);
    assert.equal(isDue(at('13:00'), new Date(at('13:00').getTime() - 2 * 3600_000), W), false);
  });

  test('next update time is the next window start (or the next slot inside a window)', () => {
    const last = at('10:30');
    assert.equal(nextDue(at('11:00'), last, W)?.getTime(), at('17:30').getTime());
    assert.equal(nextDue(at('17:35'), at('17:30'), W)?.getTime(), at('18:00').getTime());
    assert.equal(nextDue(at('11:00'), last, []), null);
  });

  test('plain-words description', () => {
    assert.deepEqual(describeWindows(W), ['9 AM to 10:30 AM: every 30 minutes', '5:30 PM to 7 PM: every 30 minutes', '7 PM to 9 AM: every hour']);
  });

  test('policy: an older policy without windows gets the opening schedule; saved windows are validated and kept', () => {
    const old = mergeWithDefaults({ scheduler: { enabled: true, intervalMinutes: 5 } } as any);
    assert.deepEqual(old.scheduler.windows, W);
    const cleared = mergeWithDefaults({ scheduler: { enabled: true, intervalMinutes: 5, windows: [] } } as any);
    assert.deepEqual(cleared.scheduler.windows, []);
    const ok = validatePolicyUpdate({ scheduler: { windows: [{ from: '09:00', to: '10:30', everyMinutes: 30 }] } });
    assert.deepEqual((ok as any).scheduler.windows, [{ from: '09:00', to: '10:30', everyMinutes: 30 }]);
    for (const bad of [
      { from: '9am', to: '10:30', everyMinutes: 30 },
      { from: '09:00', to: '09:00', everyMinutes: 30 },
      { from: '09:00', to: '10:30', everyMinutes: 1 },
      { from: '09:00', to: '10:30' },
    ]) assert.throws(() => validatePolicyUpdate({ scheduler: { windows: [bad] } }));
  });
});
