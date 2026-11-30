import { emailService } from '../payroll/email.service.js';
import { AttendanceRegularizationRequest } from './requests.types.js';
import { employeeMasterService } from '../employees/employeeMaster.service.js';

/** Who is told when someone submits a request. Override with REQUEST_NOTIFY_EMAIL (comma-separated for several). */
const DEFAULT_RECIPIENT = 'ds@lifekrafts.com';
const APP_URL = (process.env.PUBLIC_APP_URL || 'https://hrms-frontend-dun-chi.vercel.app').replace(/\/+$/, '');

const esc = (v: unknown): string =>
  String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const TYPE_LABEL: Record<string, string> = {
  LEAVE: 'Leave', MISSED_PUNCH: 'Missed punch (in / out)', WORK_FROM_HOME: 'Work from home', ON_DUTY: 'On duty',
};
const pretty = (s?: string) => (s ? s.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : '');

export const recipients = (): string[] =>
  (process.env.REQUEST_NOTIFY_EMAIL || DEFAULT_RECIPIENT).split(',').map((s) => s.trim()).filter(Boolean);

export function buildRequestMail(r: AttendanceRegularizationRequest): { subject: string; html: string } {
  const label = TYPE_LABEL[r.requestType] ?? r.requestType;
  const when = r.endDate && r.endDate !== r.date ? `${r.date} to ${r.endDate}` : r.date;
  const row = (k: string, v?: unknown) => (v === undefined || v === '' ? '' :
    `<tr><td style="padding:4px 12px 4px 0;color:#475569">${esc(k)}</td><td style="padding:4px 0;font-weight:bold">${esc(v)}</td></tr>`);
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head>
<body style="font-family:Arial,sans-serif;background:#f8fafc;margin:0;padding:24px;color:#0f172a">
<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #cbd5e1;padding:20px;font-size:14px">
  <h2 style="margin:0 0 4px">New ${esc(label)} request</h2>
  <p style="margin:0 0 14px;color:#475569">${esc(r.empName)} (${esc(r.empCode)}) is waiting for your approval.</p>
  <table style="border-collapse:collapse">
    ${row('Request', label)}${row('Date', when)}${row('Leave type', pretty(r.leaveType))}${row('Days', r.days)}
    ${r.halfDay ? row('Half day', 'Yes') : ''}${row('In time', r.inTime)}${row('Out time', r.outTime)}${row('Reason', r.reason)}
  </table>
  <p style="margin:18px 0 0"><a href="${esc(APP_URL)}/" style="background:#0e7490;color:#fff;padding:9px 16px;text-decoration:none;border-radius:6px">Open HRMS to approve or reject</a></p>
</div></body></html>`;
  return { subject: `${label} request: ${r.empName} (${r.empCode}), ${when}`, html };
}

/** Fire-and-forget: a mail problem must never fail or delay the request itself. */
export function notifyNewRequest(r: AttendanceRegularizationRequest): void {
  const { subject, html } = buildRequestMail(r);
  for (const to of recipients()) {
    emailService.sendMail(to, subject, html).catch((e) => console.error(`[requests] notification to ${to} failed: ${e?.message ?? e}`));
  }
}

const DECISION: Record<string, { word: string; colour: string }> = {
  APPLIED: { word: 'approved', colour: '#047857' }, APPROVED: { word: 'approved', colour: '#047857' },
  REJECTED: { word: 'rejected', colour: '#b91c1c' }, REVOKED: { word: 'cancelled by HR', colour: '#b45309' },
};

export function buildDecisionMail(r: AttendanceRegularizationRequest): { subject: string; html: string } {
  const label = TYPE_LABEL[r.requestType] ?? r.requestType;
  const when = r.endDate && r.endDate !== r.date ? `${r.date} to ${r.endDate}` : r.date;
  const d = DECISION[r.status] ?? { word: r.status.toLowerCase(), colour: '#334155' };
  const note = r.status === 'REVOKED' ? r.revokeReason : r.reviewComment;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head>
<body style="font-family:Arial,sans-serif;background:#f8fafc;margin:0;padding:24px;color:#0f172a">
<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #cbd5e1;padding:20px;font-size:14px">
  <h2 style="margin:0 0 6px">Your ${esc(label.toLowerCase())} request was <span style="color:${d.colour}">${esc(d.word)}</span></h2>
  <p style="margin:0 0 14px;color:#475569">Hi ${esc(r.empName)}, here is the decision on your request for ${esc(when)}.</p>
  ${note ? `<p style="margin:0;padding:10px;background:#f1f5f9;border-radius:6px"><strong>Note from HR:</strong> ${esc(note)}</p>` : ''}
</div></body></html>`;
  return { subject: `Your ${label.toLowerCase()} request for ${when} was ${d.word}`, html };
}

/** Tells the employee the outcome, if their profile has an email. Never throws. */
export function notifyDecision(r: AttendanceRegularizationRequest): void {
  (async () => {
    const profile = await employeeMasterService.findProfile(r.empCode);
    if (!profile?.email) { console.log(`[requests] no email on profile ${r.empCode}; decision mail skipped`); return; }
    const { subject, html } = buildDecisionMail(r);
    await emailService.sendMail(profile.email, subject, html);
  })().catch((e) => console.error(`[requests] decision mail for ${r.empCode} failed: ${e?.message ?? e}`));
}
