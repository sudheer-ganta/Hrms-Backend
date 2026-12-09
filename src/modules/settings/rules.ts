import { HRMSPolicySettings, ShiftConfig } from './policy.types.js';
import { pfPolicy, isOvernightShift, OT_STEP_MINUTES, OT_GRACE_MINUTES } from './policy.service.js';
import { PAYROLL_RULES as R } from '../payroll/payroll.config.js';
import { hhmmToMinutes, minutesToHhmm } from '../../utils/istTime.js';
import { describeWindows } from '../sync/syncSchedule.js';

/**
 * The company rulebook, as plain sentences, built from the values the system really uses (the live policy and the payroll
 * ruleset). It is generated, never typed, so this page cannot drift away from what attendance and payroll do.
 */
export interface RuleItem {
  title: string;
  detail: string;
}
export interface RuleSection {
  id: string;
  title: string;
  /** Where the numbers in this section can be changed ("Settings → Work hours & pay rules"), or null if they are fixed. */
  editableIn: string | null;
  rules: RuleItem[];
}
export interface RulesDocument {
  generatedAt: string;
  policyVersion: number;
  payrollRulesVersion: string;
  sections: RuleSection[];
}

const t12 = (hhmm: string): string => {
  const m = hhmmToMinutes(hhmm);
  if (m === null) return hhmm;
  const h = Math.floor(m / 60) % 24;
  const mm = String(m % 60).padStart(2, '0');
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
};
const dur = (minutes: number): string => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hh = `${h} ${h === 1 ? 'hour' : 'hours'}`;
  const mm = `${m} ${m === 1 ? 'minute' : 'minutes'}`;
  return h && m ? `${hh} ${mm}` : h ? hh : mm;
};
const pct = (n: number): string => `${Number.isInteger(n) ? n : Number(n.toFixed(2))}%`;
const inr = (n: number): string => `₹${n.toLocaleString('en-IN')}`;
const titleCase = (s: string): string => s.charAt(0) + s.slice(1).toLowerCase();
const windows = (s: ShiftConfig): string => (s.otWindows.length ? s.otWindows.map((w) => `${t12(w.start)} to ${t12(w.end)}`).join(' and ') : 'none');

const lateAfter = (s: ShiftConfig): string => {
  const start = hhmmToMinutes(s.startTime) ?? 0;
  return t12(minutesToHhmm((start + s.gracePeriodMinutes) % 1440));
};

export function buildRules(policy: HRMSPolicySettings): RulesDocument {
  const s = policy.shift;
  const pf = pfPolicy(policy);
  const offDays = policy.weeklyOffDays.map(titleCase).join(', ') || 'none';
  const weeklyAuto = policy.offDayWork.weeklyOff.recognition === 'AUTOMATIC';
  const holidayAuto = policy.offDayWork.paidHoliday.recognition === 'AUTOMATIC';
  const paidHolidays = policy.holidays.filter((h) => h.paid !== false).length;
  const days = R.weeklyOffWorkAfterAbsentDays;
  const ceilings = pf.ceilings.map((c) => `${inr(c.ceiling)} from ${c.from === '1900-01-01' ? 'the beginning' : c.from}`).join(', then ');

  const sections: RuleSection[] = [
    {
      id: 'attendance',
      title: 'Attendance: how a day is marked',
      editableIn: 'Settings → Work hours & pay rules',
      rules: [
        { title: 'General shift', detail: `Work time is ${t12(s.startTime)} to ${t12(s.endTime)}${isOvernightShift(s) ? ' (overnight)' : ''}. Everyone follows this unless they are given another shift.` },
        { title: 'Late', detail: `A person is marked Late if the first punch is after ${lateAfter(s)}. That is the start time plus ${s.gracePeriodMinutes} extra minutes.` },
        { title: 'Present (full day)', detail: `Working ${dur(s.fullDayThresholdMinutes)} or more is a full day${s.minCheckoutForFullDay && !isOvernightShift(s) ? `. Leaving at ${t12(s.minCheckoutForFullDay)} or later also counts as a full day, if the half day hours are done` : ''}.` },
        { title: 'Half day', detail: `Working ${dur(s.halfDayThresholdMinutes)} or more, but less than a full day, is a half day.` },
        { title: 'Absent', detail: `Working less than ${dur(s.halfDayThresholdMinutes)}, or not punching at all on a working day, is absent.` },
        { title: 'Only one punch', detail: 'If a person punches only once in a day, the day is paid as a full day but marked "Missed Punch" so someone can check it.' },
        { title: 'The machine does not decide the day', detail: 'Present, half day and absent come from the hours worked, never from the machine\'s own P, P-2 or A marks. The machine\'s weekly off, holiday and paid leave marks are still followed.' },
        { title: 'Approved requests win', detail: 'If a leave, missed punch, work from home or on duty request is approved, it replaces the punches for that day.' },
        { title: 'Before joining and after leaving', detail: 'Days before a person joined, or after their last working day, are not counted. They are not absent, not paid and nothing is cut.' },
        { title: 'Days still to come', detail: 'A day that has not happened yet has no mark.' },
      ],
    },
    {
      id: 'shifts',
      title: 'Other shifts',
      editableIn: 'Settings → Work hours & pay rules',
      rules: policy.shifts.length
        ? policy.shifts.map((x) => ({
            title: x.shiftName,
            detail: `${t12(x.startTime)} to ${t12(x.endTime)}${isOvernightShift(x) ? ' (overnight)' : ''}. Extra minutes to come late: ${x.gracePeriodMinutes}. Full day: ${dur(x.fullDayThresholdMinutes)}. Half day: ${dur(x.halfDayThresholdMinutes)}. Overtime hours: ${windows(x)}.`,
          }))
        : [{ title: 'No other shifts', detail: 'Everyone follows the general shift. To add another shift, go to Settings → Work hours & pay rules, then choose it in the person\'s details.' }],
    },
    {
      id: 'offdays',
      title: 'Off days, holidays and working on them',
      editableIn: 'Settings → Work hours & pay rules (off days) and Settings → Holidays (the list of holidays)',
      rules: [
        { title: 'Weekly off', detail: `${offDays}. These days are paid as part of the monthly salary.` },
        { title: 'Company holidays', detail: `${paidHolidays} paid holiday(s) are saved for the year. A holiday marked unpaid or optional is a normal working day.` },
        { title: 'Working on a weekly off', detail: weeklyAuto
            ? `Counted automatically from the punches: a full day counts 1 day and a half day counts 0.5. Paid at ${R.weeklyOffWorkMultiplier} times the daily pay, on top of the salary (1 time for people on the ColorMyles office site). Only for people who have overtime switched on.`
            : 'You type the days worked on the Overtime Pay screen each month. Paid at the weekly off rate, only for people who have overtime switched on.' },
        { title: 'Working on a paid holiday', detail: holidayAuto
            ? `Counted automatically from the punches (full day 1, half day 0.5) and paid at ${R.holidayWorkMultiplier} times the daily pay (1 time for people on the ColorMyles office site).`
            : `You type the days worked on the Overtime Pay screen each month. Paid at ${R.holidayWorkMultiplier} times the daily pay.` },
        { title: days > 0 ? `Absent ${days === 1 ? 'the day' : `${days} days in a row`} before, then works the weekly off` : 'Absent days before a weekly off', detail: days > 0
            ? `If a person was absent on ${days === 1 ? 'the working day' : `each of the ${days} days`} just before a weekly off and then comes to work on that weekly off, it is paid as a normal working day: ${R.weeklyOffNormalDayMultiplier} times the daily pay, not ${R.weeklyOffWorkMultiplier} times. A leave, a holiday or another weekly off in between stops this (only real absences count). It happens by itself for punched Sundays. You can also type these days on the Overtime Pay screen in the "Sun 1x" box.`
            : 'This rule is switched off.' },
      ],
    },
    {
      id: 'overtime',
      title: 'Overtime',
      editableIn: 'Settings → Work hours & pay rules (shifts and overtime pay) and the overtime switch on each employee',
      rules: [
        { title: 'Who gets overtime', detail: 'Only people who have "Eligible for overtime pay" switched on in their details. Nobody else gets overtime, however late they leave.' },
        { title: 'What counts', detail: policy.overtime.enabled
            ? `Only the time a person stays inside the overtime hours of their shift. General shift overtime hours: ${windows(s)}. Time outside these hours (the shift itself, or a break) is never overtime. A shift with no overtime hours has no overtime. Overtime is counted in blocks of ${OT_STEP_MINUTES} minutes. Being up to ${OT_GRACE_MINUTES} minutes short of a block still counts the full block (leaving at 6:25 PM counts the full hour to 6:30), while a few minutes past the start of an overtime hour (like leaving at 5:43 PM) earn nothing.`
            : 'Overtime is switched off for the whole company.' },
        { title: 'The machine\'s overtime figure', detail: 'Not used. Overtime is always worked out from the punches and the overtime hours above.' },
        { title: 'Overtime pay', detail: `For one hour: (Basic + DA) ÷ ${R.otWageDivisorDays} days ÷ ${policy.overtime.hoursPerDay} hours, then times ${R.defaultOtMultiplier}. If a person has their own multiplier, or you set one for the month, that is used instead of ${R.defaultOtMultiplier}.` },
        { title: 'Changing it by hand', detail: 'On the Overtime Pay screen you can type the overtime hours, the multiplier and the off day work for a month. What you type replaces the automatic figure.' },
      ],
    },
    {
      id: 'leave',
      title: 'Leave and requests',
      editableIn: 'Settings → Work hours & pay rules (leave days per year)',
      rules: [
        { title: 'Leave days per year', detail: `One leave balance for everyone: ${policy.leaves.casualLeave} days added each 1 January. Days not used carry over to the next year.` },
        { title: 'How a request moves', detail: 'Waiting → Approved → Saved in attendance. The manager can say No. The employee can cancel a request that is still waiting. A saved request can be taken back, with a reason.' },
        { title: 'Limits', detail: 'One request can cover at most 31 days and cannot cross into the next year. Leave is refused if the balance is too low (unpaid leave is always allowed). Weekly offs and holidays inside the dates are not counted as leave. Two requests cannot cover the same day.' },
        { title: 'Half-day leave', detail: 'A paid half-day leave costs no pay, because the leave balance covers it. An unpaid half-day leave cuts half a day of pay.' },
        { title: 'Locked months', detail: 'No request can be made or approved for a date in a month that is already locked.' },
      ],
    },
    {
      id: 'pay',
      title: 'Salary and pay cut for absence',
      editableIn: null,
      rules: [
        { title: 'How salary is split', detail: `Basic is ${pct(R.basicShareOfCtc * 100)} of CTC and HRA is ${pct(R.hraShareOfCtc * 100)}. Gross salary = CTC − company PF − company ESIC − professional tax − minimum bonus. Special Allowance is whatever is left after Basic, DA, HRA and Other.` },
        { title: 'Pay for one day', detail: 'Gross salary ÷ the number of days in the month (28 to 31), not 26.' },
        { title: 'Pay cut for absence', detail: `Each absent day and each unpaid leave day cuts one day of pay. Each half day cuts ${R.halfDayLopFraction} day. Weekly offs, paid holidays and paid leave cut nothing.` },
        { title: 'Month still running', detail: 'Pay is counted only for the days that have passed. The rest is shown as "days not yet accrued".' },
        { title: 'Items you type each month', detail: 'Salary advance, other cut, LWF, attendance bonus and increment or refund are typed on the Overtime Pay screen.' },
        { title: 'Pay to bank', detail: 'Earned salary − PF − ESI − professional tax − the cuts you typed + bonus or refund. It is never below zero.' },
      ],
    },
    {
      id: 'statutory',
      title: 'PF, ESI and professional tax',
      editableIn: 'Settings → Work hours & pay rules → PF rules (PF only; ESI and professional tax are fixed)',
      rules: [
        { title: 'Provident Fund (PF)', detail: `${pct(pf.employeeRatePct)} of the PF salary is cut from the employee and the company adds the same. Of the company share, ${pct(pf.epsRatePct)} of the PF salary goes to pension. The company also pays the PF office charge (${pct(pf.adminRatePct)}) and insurance, EDLI (${pct(pf.edliRatePct)}).` },
        { title: 'PF salary', detail: `The earned salary except HRA, up to the limit that applies: ${ceilings}. Overtime and off day or holiday pay are not included. Worked out the way the company statement does it: earned gross rounded to the rupee, less earned HRA, overtime and off day pay, rounded again.` },
        { title: 'Month where the PF limit changes', detail: 'The month is split by days at each limit. The first part is exact. Every later part is rounded up to the next rupee, as the company statement does.' },
        { title: 'ESI', detail: `Applies when the salary without HRA is ${inr(R.esiWageCeiling)} or less a month. Employee pays ${pct(R.esiEmployeeRate * 100)} (rounded up) and the company pays ${pct(R.esiEmployerRate * 100)}. HRA, overtime and off day pay are not included.` },
        { title: 'Professional tax', detail: `${inr(R.ptMonthly)} a month when the earned gross (with overtime and off day pay) is ${inr(R.ptGrossThreshold)} or more. ${R.ptDeductedFromNet ? 'It is cut from the pay.' : 'The company pays it. It is not cut from the pay.'}` },
      ],
    },
    {
      id: 'closing',
      title: 'Locking a salary month',
      editableIn: 'The Pay Salary page in the menu (or Settings → Lock salary)',
      rules: [
        { title: 'When', detail: 'A month can be locked only after it has fully ended.' },
        { title: 'What locking does', detail: 'Keeps a permanent copy of exactly what was paid, with the rules used. Later changes to attendance or settings do not change it.' },
        { title: 'Opening it again', detail: 'Only an admin can, and a reason is needed (at least 5 letters). Every earlier copy is kept. Locking again makes a new copy.' },
        { title: 'What is blocked while locked', detail: 'For that month, nobody can change attendance, make or approve requests, punch from the website, change holidays, change a salary that starts in that month, or type the monthly items. Open the month again first.' },
      ],
    },
    {
      id: 'punching',
      title: 'Website punching and machine updates',
      editableIn: 'Settings → Work hours & pay rules (location check) and Settings → Auto update',
      rules: [
        { title: 'Location check', detail: policy.ess.geofenceMode === 'ENFORCE' ? 'A website punch from outside the office location is refused. Places with no location set are not checked.' : 'Website punches are not checked for location.' },
        { title: 'Double tap', detail: 'A second website punch within 60 seconds of the last one is refused ("please wait a minute").' },
        { title: 'Repeat punch on a machine', detail: policy.punches.minGapMinutes > 0 ? `A machine punch within ${policy.punches.minGapMinutes} minutes of the one before it is treated as pressed by mistake and ignored. Someone who punches in and presses again a minute later is still checked in; the real check-out later in the day ends the day.` : 'Every machine punch counts, even one a minute after the last.' },
        { title: 'Weak GPS', detail: 'When the location check is on, a punch is refused if the phone\'s location is off by more than 300 metres.' },
        {
          title: 'Machine updates',
          detail: !policy.scheduler.enabled
            ? 'Automatic update is off. Use "Update attendance from machines" to collect punches.'
            : policy.scheduler.windows?.length
            ? `Punches are collected from the machines at set times only (${describeWindows(policy.scheduler.windows).join('; ')}). Nothing is collected between the windows, and logging in never triggers a collection.`
            : `Punches are collected from the machines every ${policy.scheduler.intervalMinutes} minute(s) while the server is running.`,
        },
      ],
    },
  ];

  return { generatedAt: new Date().toISOString(), policyVersion: policy.version, payrollRulesVersion: R.version, sections };
}
