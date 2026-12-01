import { emailService } from '../payroll/email.service.js';
import { AttendanceRegularizationRequest } from './requests.types.js';
import { employeeMasterService } from '../employees/employeeMaster.service.js';
import { APP_URL, esc, renderMail, MailTone } from '../notifications/mailLayout.js';

/** Who is told when someone submits a request. Override with REQUEST_NOTIFY_EMAIL (comma-separated for several). */
const DEFAULT_RECIPIENT = 'ds@lifekrafts.com';

const TYPE_LABEL: Record<string, string> = {
  LEAVE: 'Leave', MISSED_PUNCH: 'Missed punch (in / out)', WORK_FROM_HOME: 'Work from home', ON_DUTY: 'On duty',
};
const pretty = (s?: string) => (s ? s.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : '');
const whenOf = (r: AttendanceRegularizationRequest) => (r.endDate && r.endDate !== r.date ? `${r.date} to ${r.endDate}` : r.date);

export const recipients = (): string[] =>
  (process.env.REQUEST_NOTIFY_EMAIL || DEFAULT_RECIPIENT).split(',').map((s) => s.trim()).filter(Boolean);

/** Fire-and-forget to the approvers (ds@lifekrafts.com by default). A mail problem never fails the action itself. */
export function sendToApprovers(subject: string, html: string): void {
  for (const to of recipients()) {
    emailService.sendMail(to, subject, html).catch((e) => console.error(`[mail] notification to ${to} failed: ${e?.message ?? e}`));
  }
}

/** Fire-and-forget to an employee's profile email, if they have one. */
export function sendToEmployee(empCode: string, subject: string, html: string): void {
  (async () => {
    const profile = await employeeMasterService.findProfile(empCode);
    if (!profile?.email) { console.log(`[mail] no email on profile ${empCode}; "${subject}" skipped`); return; }
    await emailService.sendMail(profile.email, subject, html);
  })().catch((e) => console.error(`[mail] mail to ${empCode} failed: ${e?.message ?? e}`));
}

const requestDetails = (r: AttendanceRegularizationRequest): Array<[string, unknown]> => [
  ['Employee', `${r.empName} (${r.empCode})`],
  ['Request type', TYPE_LABEL[r.requestType] ?? r.requestType],
  ['Date', whenOf(r)],
  ['Leave type', pretty(r.leaveType)],
  ['Days', r.days],
  ['Half day', r.halfDay ? 'Yes' : ''],
  ['In time', r.inTime],
  ['Out time', r.outTime],
];

/** To the approver: "someone sent a request". */
export function buildRequestMail(r: AttendanceRegularizationRequest): { subject: string; html: string } {
  const label = TYPE_LABEL[r.requestType] ?? r.requestType;
  const when = whenOf(r);
  const submitted = r.createdAt ? `${new Date(r.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST` : '';
  const html = renderMail({
    preheader: `${r.empName} (${r.empCode}) is waiting for your approval: ${label}, ${when}.`,
    title: `New ${label.toLowerCase()} request`,
    badge: 'Awaiting your approval',
    tone: 'pending',
    intro: `<strong>${esc(r.empName)}</strong> (${esc(r.empCode)}) has submitted a request that needs your decision.`,
    details: [...requestDetails(r), ['Submitted', submitted]],
    note: { label: 'Reason given', text: r.reason },
    cta: { label: 'Review in HRMS', href: `${APP_URL}/` },
  });
  return { subject: `${label} request: ${r.empName} (${r.empCode}), ${when}`, html };
}

/** Fire-and-forget: a mail problem must never fail or delay the request itself. */
export function notifyNewRequest(r: AttendanceRegularizationRequest): void {
  const { subject, html } = buildRequestMail(r);
  sendToApprovers(subject, html);
}

const DECISION: Record<string, { word: string; tone: MailTone; badge: string }> = {
  APPLIED: { word: 'approved', tone: 'success', badge: 'Approved' }, APPROVED: { word: 'approved', tone: 'success', badge: 'Approved' },
  REJECTED: { word: 'rejected', tone: 'danger', badge: 'Rejected' }, REVOKED: { word: 'cancelled by HR', tone: 'warning', badge: 'Cancelled by HR' },
};

/** To the employee: the outcome of their request. */
export function buildDecisionMail(r: AttendanceRegularizationRequest): { subject: string; html: string } {
  const label = TYPE_LABEL[r.requestType] ?? r.requestType;
  const when = whenOf(r);
  const d = DECISION[r.status] ?? { word: r.status.toLowerCase(), tone: 'neutral' as MailTone, badge: pretty(r.status) };
  const note = r.status === 'REVOKED' ? r.revokeReason : r.reviewComment;
  const ok = d.tone === 'success';
  const html = renderMail({
    preheader: `Your ${label.toLowerCase()} request for ${when} was ${d.word}.`,
    title: `Your ${label.toLowerCase()} request was ${d.word}`,
    badge: d.badge,
    tone: d.tone,
    intro: `Hi ${esc(r.empName)}, here is the decision on your request.${ok ? ' It has been recorded in your attendance.' : ''}`,
    details: [...requestDetails(r).filter(([k]) => k !== 'Employee'), ['Decision', pretty(d.word)], ['Decided by', r.reviewedBy || r.revokedBy]],
    note: note ? { label: 'Note from HR', text: note } : undefined,
    cta: { label: 'Open my portal', href: `${APP_URL}/portal` },
  });
  return { subject: `Your ${label.toLowerCase()} request for ${when} was ${d.word}`, html };
}

/** Tells the employee the outcome, if their profile has an email. Never throws. */
export function notifyDecision(r: AttendanceRegularizationRequest): void {
  const { subject, html } = buildDecisionMail(r);
  sendToEmployee(r.empCode, subject, html);
}

/** To the approver: the employee withdrew a request that was waiting. */
export function notifyCancelled(r: AttendanceRegularizationRequest): void {
  const label = TYPE_LABEL[r.requestType] ?? r.requestType;
  const when = whenOf(r);
  const html = renderMail({
    preheader: `${r.empName} withdrew a ${label.toLowerCase()} request for ${when}.`,
    title: `${label} request withdrawn`,
    badge: 'Withdrawn',
    tone: 'neutral',
    intro: `<strong>${esc(r.empName)}</strong> (${esc(r.empCode)}) withdrew this request. No action is needed.`,
    details: requestDetails(r),
  });
  sendToApprovers(`${label} request withdrawn: ${r.empName} (${r.empCode}), ${when}`, html);
}
