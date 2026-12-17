import { HRMSPolicySettings } from '../settings/policy.types.js';
import {
  getShiftStandardHours, isOvernightShift, lateThresholdMinutes, shiftStartMinutes, shiftEndMinutes, overtimeMinutesIn, policyForShift,
} from '../settings/policy.service.js';
import { dayNameOf, hhmmToMinutes, durationMinutes } from '../../utils/istTime.js';
import { AttendanceStatus, mapVendorStatus, STATUS_LABELS } from './attendanceStatus.js';
import { PAYROLL_RULES } from '../payroll/payroll.config.js';

/**
 * THE single authority that decides what a day is. Payroll, the dashboard, the timesheet,
 * the attendance grid, the ESS portal and the employee drawer ALL consume its output.
 * It is a pure function: facts + policy in, verdict out. No database, no clock.
 */

/** UNPAID_OFF = HR cancelled the pay of a weekly off / holiday ('Cancel pay'): that day costs one day of loss of pay. */
export type AdjustmentKind = 'MISSED_PUNCH' | 'LEAVE' | 'WORK_FROM_HOME' | 'ON_DUTY' | 'UNPAID_OFF';

export interface ActiveAdjustment {
  id: string;
  requestId: string;
  kind: AdjustmentKind;
  inTime?: string;   // MISSED_PUNCH
  outTime?: string;  // MISSED_PUNCH
  paid?: boolean;    // LEAVE (default true)
  fraction?: number; // LEAVE: 1 or 0.5
}

/** Facts gathered from raw punches, vendor daily summaries and approved adjustments. */
export interface DayFacts {
  firstIn?: string | null;   // HH:mm IST
  lastOut?: string | null;   // HH:mm IST
  punchCount?: number;
  workMinutes?: number;      // measured (punch span, else vendor)
  vendorStatus?: string | null;
  vendorLateMinutes?: number | null;
  adjustments?: ActiveAdjustment[];
}

export interface ResolveContext {
  policy: HRMSPolicySettings;
  /** Current IST business date; days after it are "future" and have no status. */
  today: string;
  /** The employee's assigned shift (profile.shiftName). Unknown/empty = the default shift. */
  shiftName?: string | null;
  /** Overtime switched on for this employee (the OT tick on their profile). Off = no overtime minutes at all. */
  otEligible?: boolean;
  /** Hours-based full day for this employee's site (minutes). When set, it replaces the shift's full-day threshold and the early-checkout shortcut. */
  fullDayMinutes?: number;
}

export type ResolutionSource = 'POLICY' | 'ADJUSTMENT' | 'VENDOR' | 'PUNCHES' | 'NONE';

export interface ResolvedDay {
  businessDate: string;
  /** null only for future days. */
  status: AttendanceStatus | null;
  statusLabel: string;
  firstIn: string | null;
  lastOut: string | null;
  workMinutes: number;
  /** Minutes payroll credits as worked (single swipe / WFH / OD credit a standard day). */
  creditedWorkMinutes: number;
  overtimeMinutes: number;
  isLate: boolean;
  lateMinutes: number;
  /** Minutes left before the shift end when the employee checked out (0 for overnight shifts / full shifts). */
  earlyCheckoutMinutes: number;
  /** Calendar facts from policy, independent of the verdict. */
  isWeeklyOff: boolean;
  isHoliday: boolean;
  isPaidHoliday: boolean;
  holidayName: string | null;
  /** Days of work recognized on this weekly off / paid holiday (policy.offDayWork.<kind>). 0 unless AUTOMATIC. The kind is the day's status. */
  offDayWorkFraction: number;
  /** A weekly off that was worked right after consecutive absent days: counted as a normal working day, no weekly-off pay. */
  offDayWorkAsNormalDay: boolean;
  /** A weekly off or holiday that is not paid because the person was absent the working day before and after it (see markUnpaidWeeklyOffs). */
  unpaidOffDay: boolean;
  /** Version of the policy this verdict was computed under. */
  policyVersion: number;
  vendorStatus: string | null;
  source: ResolutionSource;
  adjustmentId: string | null;
  requestId: string | null;
  /** Fractional paid leave (0.5 for half-day leave). */
  leaveFraction: number;
  /** Today and only one punch so far: the employee is simply checked in. */
  inProgress: boolean;
  isFuture: boolean;
}

/** Length of the shift in `policy.shift` (credited for a single swipe / WFH / on-duty day). */
export const standardDayMinutes = (policy: HRMSPolicySettings): number =>
  Math.round(getShiftStandardHours(policy.shift) * 60);

export const isHolidayDate = (businessDate: string, policy: HRMSPolicySettings): boolean =>
  policy.holidays.some((h) => h.date === businessDate && h.paid !== false);

export const isWeeklyOffDate = (businessDate: string, policy: HRMSPolicySettings): boolean =>
  policy.weeklyOffDays.includes(dayNameOf(businessDate));

/** Classifies hours worked against policy thresholds. */
export const classifyWork = (
  workMinutes: number,
  lastOut: string | null | undefined,
  policy: HRMSPolicySettings
): 'PRESENT' | 'HALF_DAY' | 'ABSENT' => {
  const { fullDayThresholdMinutes: full, halfDayThresholdMinutes: half, minCheckoutForFullDay } = policy.shift;
  const outMin = hhmmToMinutes(lastOut);
  const minOut = hhmmToMinutes(minCheckoutForFullDay);
  const meetsCheckout = !isOvernightShift(policy.shift) && minOut !== null && outMin !== null && outMin >= minOut && workMinutes >= half;
  if (workMinutes >= full || meetsCheckout) return 'PRESENT';
  if (workMinutes >= half) return 'HALF_DAY';
  return 'ABSENT';
};

export function resolveDay(businessDate: string, facts: DayFacts | undefined, ctx: ResolveContext): ResolvedDay {
  const { today } = ctx;
  const shiftPolicy = policyForShift(ctx.policy, ctx.shiftName);
  const policy = ctx.fullDayMinutes
    ? { ...shiftPolicy, shift: { ...shiftPolicy.shift, fullDayThresholdMinutes: ctx.fullDayMinutes, minCheckoutForFullDay: '' } }
    : shiftPolicy;
  const f = facts || {};
  const standard = standardDayMinutes(policy);
  const holiday = policy.holidays.find((h) => h.date === businessDate);

  const base: ResolvedDay = {
    businessDate,
    status: null,
    statusLabel: '',
    firstIn: f.firstIn || null,
    lastOut: f.lastOut || null,
    workMinutes: 0,
    creditedWorkMinutes: 0,
    overtimeMinutes: 0,
    isLate: false,
    lateMinutes: 0,
    earlyCheckoutMinutes: 0,
    isWeeklyOff: isWeeklyOffDate(businessDate, policy),
    isHoliday: !!holiday,
    isPaidHoliday: !!holiday && holiday.paid !== false,
    holidayName: holiday?.name ?? null,
    offDayWorkFraction: 0,
    offDayWorkAsNormalDay: false,
    unpaidOffDay: false,
    policyVersion: policy.version,
    vendorStatus: f.vendorStatus || null,
    source: 'NONE',
    adjustmentId: null,
    requestId: null,
    leaveFraction: 0,
    inProgress: false,
    isFuture: false,
  };
  const done = (patch: Partial<ResolvedDay>): ResolvedDay => {
    const r = { ...base, ...patch };
    r.statusLabel = r.status ? STATUS_LABELS[r.status] : '';
    return r;
  };

  // 0. Future days have no verdict.
  if (businessDate > today) return done({ isFuture: true });

  const hasIn = !!f.firstIn;
  const hasOut = !!f.lastOut && f.lastOut !== f.firstIn;
  const measured = f.workMinutes && f.workMinutes > 0 ? f.workMinutes : hasIn && hasOut ? durationMinutes(f.firstIn, f.lastOut) : 0;

  // 1. Approved adjustments (regularization / leave / WFH / on-duty) override measured and calendar data.
  const adj = (f.adjustments || [])[0];
  // UNPAID_OFF is not a work/leave adjustment: it only flags an off day as unpaid, handled with the off days below.
  if (adj && adj.kind !== 'UNPAID_OFF') {
    const common = { adjustmentId: adj.id, requestId: adj.requestId, source: 'ADJUSTMENT' as const };
    if (adj.kind === 'LEAVE') {
      const fraction = adj.fraction === 0.5 ? 0.5 : 1;
      const paid = adj.paid !== false;
      if (fraction === 0.5 && paid) {
        return done({ ...common, status: 'HALF_DAY', leaveFraction: 0.5, workMinutes: measured, creditedWorkMinutes: measured });
      }
      return done({ ...common, status: paid ? 'LEAVE_PAID' : 'LEAVE_UNPAID', leaveFraction: fraction });
    }
    if (adj.kind === 'MISSED_PUNCH') {
      const inT = adj.inTime || f.firstIn || policy.shift.startTime;
      const outT = adj.outTime || f.lastOut || policy.shift.endTime;
      const w = durationMinutes(inT, outT);
      return done({ ...common, status: 'PRESENT', firstIn: inT, lastOut: outT, workMinutes: w, creditedWorkMinutes: w });
    }
    // WFH / On Duty: HR may enter the check-in and check-out; they then replace the punches.
    const hasTimes = !!adj.inTime && !!adj.outTime;
    const manualMinutes = hasTimes ? durationMinutes(adj.inTime!, adj.outTime!) : 0;
    const w = manualMinutes > 0 ? manualMinutes : measured > 0 ? measured : standard;
    const onOffDay = isHolidayDate(businessDate, policy) || isWeeklyOffDate(businessDate, policy);
    const offDayVerdict = onOffDay ? classifyWork(w, hasTimes ? adj.outTime : f.lastOut, policy) : 'ABSENT';
    const offDayFraction = offDayVerdict === 'PRESENT' ? 1 : offDayVerdict === 'HALF_DAY' ? 0.5 : 0;
    return done({
      ...common,
      status: adj.kind === 'WORK_FROM_HOME' ? 'WORK_FROM_HOME' : 'ON_DUTY',
      ...(hasTimes ? { firstIn: adj.inTime, lastOut: adj.outTime } : {}),
      workMinutes: w,
      creditedWorkMinutes: w,
      // HR marked work on a weekly off / holiday: it earns the off-day work pay (full or half by the hours worked).
      offDayWorkFraction: offDayFraction,
    });
  }

  // 2. Company off-days win over unadjusted punches. Work done on one is recognized
  //    by policy.offDayWork: AUTOMATIC credits it from punches (or OT calculator).
  const offDay = (status: 'HOLIDAY' | 'WEEKLY_OFF', source: ResolutionSource): ResolvedDay => {
    const rule = status === 'HOLIDAY' ? policy.offDayWork.paidHoliday : policy.offDayWork.weeklyOff;
    const verdict = rule.recognition === 'AUTOMATIC' && measured > 0 ? classifyWork(measured, f.lastOut, policy) : 'ABSENT';
    const offDayWorkFraction = verdict === 'PRESENT' ? 1 : verdict === 'HALF_DAY' ? 0.5 : 0;
    const cancelled = adj?.kind === 'UNPAID_OFF' && offDayWorkFraction === 0;
    const day = done({ status, source: cancelled ? 'ADJUSTMENT' : source, offDayWorkFraction, workMinutes: offDayWorkFraction > 0 ? measured : 0,
      ...(cancelled ? { unpaidOffDay: true, adjustmentId: adj!.id, requestId: adj!.requestId } : {}) });
    if (cancelled) day.statusLabel = status === 'HOLIDAY' ? 'Holiday (unpaid)' : 'Weekly Off (unpaid)';
    return day;
  };
  if (isHolidayDate(businessDate, policy)) return offDay('HOLIDAY', 'POLICY');
  if (isWeeklyOffDate(businessDate, policy)) return offDay('WEEKLY_OFF', 'POLICY');


  // 3. Late / overtime (shared by every worked status below).
  const firstInMin = hhmmToMinutes(f.firstIn);
  const lateCut = lateThresholdMinutes(policy.shift);
  const startMin = shiftStartMinutes(policy.shift);
  const policyLate = firstInMin !== null && firstInMin > lateCut;
  const isLate = firstInMin !== null ? policyLate : (f.vendorLateMinutes ?? 0) > 0;
  const lateMinutes = firstInMin !== null ? Math.max(0, firstInMin - startMin) : f.vendorLateMinutes ?? 0;

  const outMin = hhmmToMinutes(f.lastOut);
  // Overtime is ONLY the time between first and last punch that falls inside the employee's shift OT windows.
  // (The device's own OT figure is deliberately not used: it knows nothing about shifts.)
  const overtimeMinutes = policy.overtime.enabled && ctx.otEligible !== false && hasOut && firstInMin !== null && outMin !== null
    ? overtimeMinutesIn(policy.shift, firstInMin, outMin)
    : 0;

  const earlyCheckoutMinutes = hasOut && outMin !== null && !isOvernightShift(policy.shift) ? Math.max(0, shiftEndMinutes(policy.shift) - outMin) : 0;

  const worked = (status: AttendanceStatus, source: ResolutionSource, credited: number, extra: Partial<ResolvedDay> = {}) =>
    done({ status, source, workMinutes: measured, creditedWorkMinutes: credited, overtimeMinutes, isLate, lateMinutes, earlyCheckoutMinutes, ...extra });

  // 4. Vendor verdicts that carry a business meaning: off-days and leave. The device's P and P/2 are NOT such verdicts:
  //    the device knows nothing about this company's shift rules, so it would pay a full day for 37 minutes on the floor.
  //    Whether a day is present, half or absent is decided below from the hours worked and the Settings thresholds.
  const vendor = mapVendorStatus(f.vendorStatus);
  if (vendor === 'WEEKLY_OFF' || vendor === 'HOLIDAY') {
    // The device roster declared an off-day the policy does not know about; honored as before.
    return offDay(vendor, 'VENDOR');
  }
  if (vendor === 'LEAVE_PAID') return done({ status: 'LEAVE_PAID', source: 'VENDOR', leaveFraction: 1 });

  // 5. Derive from punches / vendor times with the policy thresholds.
  if (!hasIn && !hasOut && !(f.punchCount && f.punchCount > 0) && measured === 0) {
    return done({ status: 'ABSENT', source: f.vendorStatus ? 'VENDOR' : 'NONE' });
  }
  const singleSwipe = !(hasIn && hasOut);
  if (singleSwipe && measured === 0) {
    // One swipe only: evidence the employee was at work, so the day is paid (as before) but flagged.
    return worked('MISSED_PUNCH', 'PUNCHES', standard, { inProgress: businessDate === today });
  }
  const verdict = classifyWork(measured, f.lastOut, policy);
  if (verdict === 'ABSENT') return done({ status: 'ABSENT', source: 'PUNCHES', workMinutes: measured });
  return worked(verdict, 'PUNCHES', measured);
}


/**
 * Business rule (PAYROLL_RULES.weeklyOffWorkAfterAbsentDays): an employee who was absent for the N days in a row just before
 * a weekly off, and then works that weekly off, is not paid the weekly-off rate. The day keeps what was worked
 * (`offDayWorkFraction`) and is flagged `offDayWorkAsNormalDay`, so payroll pays it as a normal day
 * (PAYROLL_RULES.weeklyOffNormalDayMultiplier) instead of the weekly-off rate.
 *
 * `days` must be consecutive calendar days in order and start at least N days before the first day that matters
 * (callers add that lookback). Only ABSENT days count: leave, holidays, weekly offs and future days break the run.
 * Returns a new array; the input is not modified.
 */
export function applyAbsenceBeforeWeeklyOff(days: ResolvedDay[], requiredAbsentDays: number = PAYROLL_RULES.weeklyOffWorkAfterAbsentDays): ResolvedDay[] {
  if (requiredAbsentDays <= 0) return days;
  return days.map((d, i) => {
    if (!(d.status === 'WEEKLY_OFF' || (d.isWeeklyOff && !d.isHoliday)) || d.offDayWorkFraction <= 0 || i < requiredAbsentDays) return d;
    for (let k = 1; k <= requiredAbsentDays; k++) if (days[i - k].status !== 'ABSENT') return d;
    return { ...d, offDayWorkAsNormalDay: true };
  });
}

/** Minimum working days in a week (Mon-Sat, holidays left out) that must ALL be absent for the week to count as a full absent week. */
export const FULL_ABSENT_WEEK_MIN_DAYS = 5;

/**
 * Business rule (ColorMyles office): when a person is absent for the WHOLE week (every working day Monday to Saturday,
 * at least FULL_ABSENT_WEEK_MIN_DAYS of them, each ABSENT or unpaid leave), the Sunday that ends that week is unpaid, and so
 * is any paid holiday inside it. One absent Saturday and one absent Monday around a Sunday do not count: the whole week must be
 * absent. An off day that was worked is never flagged. Flagged days are `unpaidOffDay`: payroll takes one day of loss of
 * pay for each. `days` must be consecutive calendar days; callers add 6 days of lookback and a few days of lookahead, and a
 * week that is not fully inside the list is never flagged.
 */
export function markUnpaidWeeklyOffs(days: ResolvedDay[]): ResolvedDay[] {
  const absent = (d: ResolvedDay) => d.status === 'ABSENT' || d.status === 'LEAVE_UNPAID';
  const off = (d: ResolvedDay) => d.status === 'WEEKLY_OFF' || d.status === 'HOLIDAY';
  const dow = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const fullyAbsentWeek = (i: number): boolean => {
    const wd = dow(days[i].businessDate);
    const monday = i - (wd === 0 ? 6 : wd - 1);
    const saturday = monday + 5;
    if (monday < 0 || saturday >= days.length) return false;
    const working = days.slice(monday, saturday + 1).filter((d) => !off(d));
    return working.length >= FULL_ABSENT_WEEK_MIN_DAYS && working.every(absent);
  };
  return days.map((d, i) => {
    if (!off(d) || d.offDayWorkFraction > 0 || !fullyAbsentWeek(i)) return d;
    return { ...d, unpaidOffDay: true, statusLabel: d.status === 'HOLIDAY' ? 'Holiday (unpaid)' : 'Weekly Off (unpaid)' };
  });
}
