import mongoose, { Schema } from 'mongoose';
import { randomUUID } from 'crypto';
import { syncService } from './sync.service.js';
import { policyService } from '../settings/policy.service.js';
import { ENV } from '../../config/env.js';
import { isDbConnected } from '../../config/db.js';
import { addDays, daysInMonth, istToday } from '../../utils/istTime.js';
import { AttendanceModel } from '../attendance/attendance.model.js';
import { getAllSources } from '../../config/env.js';
import { revisionService } from '../realtime/revision.service.js';
import { isHolidayDate, isWeeklyOffDate } from '../attendance/attendanceResolver.js';
import type { HRMSPolicySettings } from '../settings/policy.types.js';
import { isDue, nextDue, describeWindows, SyncWindow } from './syncSchedule.js';

export interface SchedulerStatus {
  isRunning: boolean;
  enabled: boolean;
  intervalMinutes: number;
  /** The time windows in use (empty = plain spacing mode), and the same in plain words. */
  windows: SyncWindow[];
  scheduleText: string[];
  lastRunAt: string | null;
  nextRunAt: string | null;
  totalRuns: number;
  lastRunResult: any;
  errorCount: number;
  /** Whether THIS instance currently holds the cluster-wide scheduler lease. */
  holdsLease: boolean;
  instanceEnabled: boolean;
}

// Cluster-wide lease: only the instance holding it runs the cycle, so scaling the API to
// several instances never produces concurrent syncs.
const LeaseModel =
  mongoose.models.SchedulerLease ||
  mongoose.model('SchedulerLease', new Schema({ _id: String, owner: String, leaseUntil: Date, lastCycleAt: Date, lastBackfillAt: Date }, { collection: 'scheduler_leases' }));

const BACKFILL_EVERY_MS = 6 * 60 * 60_000;
const BACKFILL_PREVIOUS_MONTH_DAYS = 7;

/**
 * Gap-filling windows: the current month up to today, plus (during the first week) the whole previous month, so a
 * missed run or a fresh install heals without anyone re-syncing. Each window stays inside one calendar month,
 * which keeps it within the vendor API's 31-day limit. Closed months are skipped by the sync itself.
 */
export function backfillRanges(today: string): { fromDate: string; toDate: string }[] {
  const monthStart = `${today.slice(0, 7)}-01`;
  const ranges = [{ fromDate: monthStart, toDate: today }];
  if (Number(today.slice(8, 10)) <= BACKFILL_PREVIOUS_MONTH_DAYS) {
    const prevEnd = addDays(monthStart, -1);
    ranges.unshift({ fromDate: `${prevEnd.slice(0, 7)}-01`, toDate: prevEnd });
  }
  return ranges;
}

/** Consecutive dates (YYYY-MM-DD, ascending, one month) folded into from/to ranges. */
export function gapRanges(dates: string[]): { fromDate: string; toDate: string }[] {
  const out: { fromDate: string; toDate: string }[] = [];
  for (const d of dates) {
    const last = out[out.length - 1];
    if (last && addDays(last.toDate, 1) === d) last.toDate = d;
    else out.push({ fromDate: d, toDate: d });
  }
  return out;
}

/**
 * The days that still need fetching: days of the backfill months (see backfillRanges) before yesterday on which at
 * least one machine has no punches stored. Days we already hold are shown from our own database and never fetched
 * again. A day with nothing at the machine (Sunday, holiday) is asked for once; `checked` remembers it so it is not
 * asked again. Yesterday and today are always refreshed by the regular cycle, so they are not listed here.
 */
export async function missingDayRanges(today: string, checked: Set<string>, policy?: HRMSPolicySettings): Promise<{ fromDate: string; toDate: string }[]> {
  const siteIds = getAllSources().map((x) => x.siteId.toLowerCase());
  const lastDay = addDays(today, -2);
  const ranges: { fromDate: string; toDate: string }[] = [];
  for (const window of backfillRanges(today)) {
    const month = window.fromDate.slice(0, 7);
    const upTo = window.toDate < lastDay ? window.toDate : lastDay;
    // Sundays and holidays have no punches by design: they are not gaps (a day someone does work is fetched on the day and the day after).
    const days = daysInMonth(month).filter((d) => d >= window.fromDate && d <= upTo && !checked.has(d) && !(policy && (isWeeklyOffDate(d, policy) || isHolidayDate(d, policy))));
    if (!days.length) continue;
    const rows: { _id: { d: string; s: string } }[] = await AttendanceModel.aggregate([
      { $match: { entryDate: { $gte: days[0], $lte: days[days.length - 1] } } },
      { $group: { _id: { d: '$entryDate', s: { $ifNull: ['$siteId', '$sourceId'] } } } },
    ]);
    const have = new Set(rows.map((r) => `${r._id.d}|${String(r._id.s).toLowerCase()}`));
    const missing = days.filter((d) => siteIds.some((site) => !have.has(`${d}|${site}`)));
    ranges.push(...gapRanges(missing));
  }
  return ranges;
}

export class SyncScheduler {
  private timer: NodeJS.Timeout | null = null;
  private active = false;
  private cycleRunning = false;
  private lastRunAt: string | null = null;
  private nextRunAt: string | null = null;
  private totalRuns = 0;
  private errorCount = 0;
  private lastRunResult: any = null;
  private lastBackfillAt = 0;
  /** Days already asked for once with nothing missing afterwards (off days): not asked again until restart. */
  private checkedDays = new Set<string>();
  private holdsLease = false;
  private readonly instanceId = randomUUID();

  public init(): void {
    if (!ENV.SCHEDULER_ENABLED) {
      console.log('[SyncScheduler] Disabled on this instance (SCHEDULER_ENABLED=false).');
      return;
    }
    const s = policyService.getSettings().scheduler;
    if (s.enabled) this.start(s.intervalMinutes);
  }

  public start(intervalMinutes: number = 5): void {
    this.stop(false);
    if (!ENV.SCHEDULER_ENABLED) return;
    const ms = Math.max(1, intervalMinutes) * 60_000;
    this.active = true;
    if (this.windows().length) {
      this.scheduleTick(10_000);
      console.log(`[SyncScheduler] Started on a time schedule: ${describeWindows(this.windows()).join('; ')}.`);
    } else {
      this.schedule(ms, 10_000);
      console.log(`[SyncScheduler] Started: every ${intervalMinutes} minute(s).`);
    }
  }

  private windows(): SyncWindow[] {
    return policyService.getSettings().scheduler.windows ?? [];
  }

  /**
   * Time-window mode: wake once a minute (a cheap local check, no machine call) and start an update only when
   * the schedule says one is due. Windows are read fresh each minute, so edits in Settings apply without a restart.
   */
  private scheduleTick(firstDelayMs?: number): void {
    if (!this.active) return;
    const now = Date.now();
    const delay = firstDelayMs ?? 60_000 - (now % 60_000) + 1_000; // just after the next minute starts
    this.timer = setTimeout(async () => {
      try {
        const windows = this.windows();
        if (windows.length) {
          const last = await this.lastCycleAt();
          if (isDue(new Date(), last, windows)) await this.executeCycle();
        } else {
          // Windows were cleared in Settings: continue in plain spacing mode.
          this.start(policyService.getSettings().scheduler.intervalMinutes);
          return;
        }
      } catch (e: any) { console.error('[SyncScheduler] cycle error:', e?.message); }
      this.refreshNextRun();
      this.scheduleTick();
    }, delay);
    this.timer.unref?.();
    this.refreshNextRun();
  }

  /** When the previous update started: the shared record when the database has one (so instances agree), else this instance's memory. */
  private async lastCycleAt(): Promise<Date | null> {
    let shared: Date | null = null;
    if (isDbConnected()) {
      try { shared = ((await LeaseModel.findById('sync').lean()) as any)?.lastCycleAt ?? null; } catch { /* use memory */ }
    }
    const mine = this.lastRunAt ? new Date(this.lastRunAt) : null;
    if (shared && mine) return shared > mine ? shared : mine;
    return shared ?? mine;
  }

  private refreshNextRun(): void {
    const windows = this.windows();
    if (!this.active || !windows.length) return;
    const next = nextDue(new Date(), this.lastRunAt ? new Date(this.lastRunAt) : null, windows);
    this.nextRunAt = next ? next.toISOString() : null;
  }

  public stop(log = true): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.active = false;
    this.nextRunAt = null;
    if (log) console.log('[SyncScheduler] Paused.');
  }

  /** setTimeout chain (not setInterval): the next cycle is only scheduled after the current one ends. */
  private schedule(intervalMs: number, firstDelayMs = intervalMs): void {
    if (!this.active) return;
    this.nextRunAt = new Date(Date.now() + firstDelayMs).toISOString();
    this.timer = setTimeout(async () => {
      try { await this.executeCycle(); } catch (e: any) { console.error('[SyncScheduler] cycle error:', e?.message); }
      // Time windows were added in Settings: switch to the schedule without a restart.
      if (this.windows().length) { this.start(policyService.getSettings().scheduler.intervalMinutes); return; }
      const current = Math.max(1, policyService.getSettings().scheduler.intervalMinutes) * 60_000;
      this.schedule(current ?? intervalMs);
    }, firstDelayMs);
    this.timer.unref?.();
  }

  public async acquireLease(): Promise<boolean> {
    if (!isDbConnected()) return false;
    const now = new Date();
    const ttl = new Date(now.getTime() + Math.max(2, policyService.getSettings().scheduler.intervalMinutes * 2) * 60_000);
    try {
      const res = await LeaseModel.findOneAndUpdate(
        { _id: 'sync', $or: [{ owner: this.instanceId }, { leaseUntil: { $lt: now } }] },
        { $set: { owner: this.instanceId, leaseUntil: ttl } },
        { upsert: true, new: true }
      );
      return (res as any)?.owner === this.instanceId;
    } catch {
      return false; // duplicate key => another instance holds the lease
    }
  }

  public async triggerNow(): Promise<any> {
    return this.executeCycle(true);
  }

  public getStatus(): SchedulerStatus {
    const s = policyService.getSettings().scheduler;
    return {
      isRunning: this.active,
      enabled: s.enabled,
      intervalMinutes: s.intervalMinutes,
      windows: s.windows ?? [],
      scheduleText: describeWindows(s.windows ?? []),
      lastRunAt: this.lastRunAt,
      nextRunAt: this.nextRunAt,
      totalRuns: this.totalRuns,
      lastRunResult: this.lastRunResult,
      errorCount: this.errorCount,
      holdsLease: this.holdsLease,
      instanceEnabled: ENV.SCHEDULER_ENABLED,
    };
  }

  /** Syncs yesterday + today (late vendor edits, overnight shifts) for both vendor APIs, plus a periodic month-to-date backfill. */
  private async executeCycle(manual = false): Promise<any> {
    if (this.cycleRunning) return { skipped: 'previous cycle still running' };
    this.holdsLease = await this.acquireLease();
    if (!this.holdsLease && !manual) return { skipped: 'another instance holds the scheduler lease' };
    this.cycleRunning = true;
    this.lastRunAt = new Date().toISOString();
    if (this.holdsLease) {
      // Record the start time where every instance can see it, so a second instance never repeats this update.
      try { await LeaseModel.updateOne({ _id: 'sync' }, { $set: { lastCycleAt: new Date(this.lastRunAt) } }); } catch { /* memory copy still applies */ }
    }
    try {
      const today = istToday();
      const opts = { fromDate: addDays(today, -1), toDate: today, triggeredBy: 'SCHEDULED' as const };
      const raw = await syncService.syncAll('RAW', opts);
      const inout = await syncService.syncAll('INOUT', opts);
      // Fill any gap from earlier in the month (first cycle after start, then every few hours).
      let backfill: any;
      // When the last catch-up ran is kept in the database, so a server that sleeps and wakes does not start over each time.
      let lastBackfill = this.lastBackfillAt;
      try {
        const shared = ((await LeaseModel.findById('sync').lean()) as any)?.lastBackfillAt;
        if (shared) lastBackfill = Math.max(lastBackfill, new Date(shared).getTime());
      } catch { /* memory copy still applies */ }
      if (Date.now() - lastBackfill >= BACKFILL_EVERY_MS) {
        const ranges = await missingDayRanges(today, this.checkedDays, policyService.getSettings());
        const results = [];
        for (const range of ranges) {
          const bOpts = { ...range, triggeredBy: 'SCHEDULED' as const };
          results.push(...(await syncService.syncAll('RAW', bOpts)), ...(await syncService.syncAll('INOUT', bOpts)));
        }
        if (results.every((r) => r.success)) {
          this.lastBackfillAt = Date.now();
          try { await LeaseModel.updateOne({ _id: 'sync' }, { $set: { lastBackfillAt: new Date(this.lastBackfillAt) } }); } catch { /* memory copy still applies */ }
          for (const range of ranges) for (let d = range.fromDate; d <= range.toDate; d = addDays(d, 1)) this.checkedDays.add(d);
        }
        backfill = {
          ranges,
          fetched: results.reduce((a, r) => a + r.fetched, 0),
          errors: results.filter((r) => !r.success).map((r) => `${r.sourceId}/${r.syncType}: ${r.error}`),
        };
        raw.push(...results.filter((r) => r.syncType === 'RAW'));
        inout.push(...results.filter((r) => r.syncType === 'INOUT'));
      }
      const ok = [...raw, ...inout].every((r) => r.success);
      this.totalRuns++;
      if (!ok) this.errorCount++;
      this.lastRunResult = {
        timestamp: this.lastRunAt,
        success: ok,
        raw: { fetched: raw.reduce((a, r) => a + r.fetched, 0), inserted: raw.reduce((a, r) => a + r.inserted, 0) },
        inOut: { fetched: inout.reduce((a, r) => a + r.fetched, 0), upserted: inout.reduce((a, r) => a + r.inserted, 0) },
        errors: [...raw, ...inout].filter((r) => !r.success).map((r) => `${r.sourceId}/${r.syncType}: ${r.error}`),
        ...(backfill ? { backfill } : {}),
      };
      const totalChanged = (this.lastRunResult.raw?.inserted || 0) + (this.lastRunResult.inOut?.upserted || 0);
      // Tell open screens to reload only when the sync really stored something new or different; a quiet cycle changes nothing.
      if (totalChanged > 0) {
        revisionService.bump('sync');
      }
      return this.lastRunResult;
    } catch (e: any) {
      this.errorCount++;
      this.lastRunResult = { timestamp: this.lastRunAt, success: false, errors: [e?.message || 'cycle failed'] };
      throw e;
    } finally {
      this.cycleRunning = false;
    }
  }
}

export const syncScheduler = new SyncScheduler();
