import { isDbConnected } from '../../config/db.js';
import { istMonth, istTimeFromInstant, istToday } from '../../utils/istTime.js';
import { policyService } from '../settings/policy.service.js';
import { payrollService } from './payroll.service.js';
import { payrollRunService } from './payrollRun.service.js';
import { PayrollRunModel } from './payrollRun.model.js';
import { attendanceCoverage } from './attendanceCoverage.js';

/**
 * Automatic payroll close: once a month has ended, the server freezes it by itself.
 *
 * - First month closed automatically is `FROM_MONTH`; older months stay manual (HR closes them from Pay Run).
 * - It waits until `AFTER_HOUR_IST` on the 1st so the last day's punches have been synced.
 * - It never closes a month that has a run record already: a month HR REOPENED stays open until HR closes it again.
 * - It refuses (and logs) when working days have no attendance at all, exactly like a manual close does.
 * - The snapshot is the same one a manual close would freeze; the closer is recorded as "System (auto-close)".
 */
export const AUTO_CLOSE = { enabled: true, FROM_MONTH: '2026-12', AFTER_HOUR_IST: 6, CHECK_EVERY_MS: 30 * 60 * 1000 } as const;

export const AUTO_CLOSER = 'System (auto-freeze at month end)';

const previousMonth = (month: string): string => {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

/** The month that should be closed right now, or null when it is too early, too old, or switched off. Pure: testable. */
export function monthDueForAutoClose(now: Date, cfg: { enabled: boolean; FROM_MONTH: string; AFTER_HOUR_IST: number } = AUTO_CLOSE): string | null {
  if (!cfg.enabled) return null;
  const month = previousMonth(istMonth(now));
  if (month < cfg.FROM_MONTH) return null;
  const isFirstDay = istToday(now).slice(8, 10) === '01';
  const hour = Number(istTimeFromInstant(now).slice(0, 2));
  if (isFirstDay && hour < cfg.AFTER_HOUR_IST) return null; // grace for the last day's punches
  return month;
}

export async function runAutoClose(now: Date = new Date()): Promise<{ month: string; result: 'closed' | 'skipped'; reason?: string } | null> {
  if (!isDbConnected() || !policyService.isLoaded()) return null;
  const month = monthDueForAutoClose(now);
  if (!month) return null;
  if (await PayrollRunModel.exists({ month })) return null; // already closed, or reopened by HR on purpose
  const cov = await attendanceCoverage(month, policyService.getSettings(), istToday(now));
  if (cov.missingDates.length) {
    return { month, result: 'skipped', reason: `attendance missing for ${cov.missingDates.length} working day(s), e.g. ${cov.missingDates.slice(0, 3).join(', ')}` };
  }
  const snapshot = await payrollService.calculateAllEmployeesPayroll(month, { forceLive: true });
  await payrollRunService.closeMonth(month, snapshot, AUTO_CLOSER);
  return { month, result: 'closed' };
}

class PayrollAutoCloser {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private lastSkip = '';

  public start(): void {
    if (this.timer || !AUTO_CLOSE.enabled) return;
    this.timer = setInterval(() => void this.tick(), AUTO_CLOSE.CHECK_EVERY_MS);
    this.timer.unref();
    setTimeout(() => void this.tick(), 60_000).unref();
  }

  public stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const r = await runAutoClose();
      if (r?.result === 'closed') console.log(`[AutoClose] Payroll for ${r.month} was closed automatically.`);
      else if (r?.result === 'skipped') {
        const msg = `[AutoClose] ${r.month} NOT closed: ${r.reason}. HR must sync attendance and close it from Pay Run.`;
        if (msg !== this.lastSkip) { console.warn(msg); this.lastSkip = msg; }
      }
    } catch (e) {
      // A duplicate close by another server instance throws a conflict/duplicate-key error: harmless.
      console.warn('[AutoClose] check failed:', e instanceof Error ? e.message : e);
    } finally {
      this.busy = false;
    }
  }
}

export const payrollAutoCloser = new PayrollAutoCloser();
