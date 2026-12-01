import { renderMail, esc, APP_URL, MailTone } from '../notifications/mailLayout.js';
import { sendToApprovers, sendToEmployee } from '../requests/requestNotifier.js';

/** The slice of a punch request the mails need (kept structural so this file has no dependency on the service). */
export interface PunchMailInfo {
  empCode: string; empName: string; punchType: 'IN' | 'OUT'; businessDate: string; requestedTime: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED'; reviewedBy?: string | null; reviewComment?: string | null; geofenceResult?: string;
}

const whatOf = (r: PunchMailInfo) => (r.punchType === 'IN' ? 'check-in' : 'check-out');

/** To the approver: an employee pressed check-in / check-out and it waits for a decision. */
export function notifyNewPunchRequest(r: PunchMailInfo): void {
  const what = whatOf(r);
  const html = renderMail({
    preheader: `${r.empName} (${r.empCode}) sent a ${what} at ${r.requestedTime} for approval.`,
    title: `New ${what} request`,
    badge: 'Awaiting your approval',
    tone: 'pending',
    intro: `<strong>${esc(r.empName)}</strong> (${esc(r.empCode)}) sent a ${what} from the portal. It counts in their attendance only after you approve it.`,
    details: [
      ['Employee', `${r.empName} (${r.empCode})`],
      ['Request type', r.punchType === 'IN' ? 'Check-in' : 'Check-out'],
      ['Date', r.businessDate],
      ['Time', `${r.requestedTime} IST`],
      ['Location check', r.geofenceResult === 'INSIDE' ? 'Inside the allowed location' : ''],
    ],
    cta: { label: 'Review in HRMS', href: `${APP_URL}/` },
  });
  sendToApprovers(`${r.punchType === 'IN' ? 'Check-in' : 'Check-out'} request: ${r.empName} (${r.empCode}), ${r.businessDate} ${r.requestedTime}`, html);
}

/** To the employee: approved or rejected. */
export function notifyPunchDecision(r: PunchMailInfo): void {
  const what = whatOf(r);
  const approved = r.status === 'APPROVED';
  const word = approved ? 'approved' : 'rejected';
  const tone: MailTone = approved ? 'success' : 'danger';
  const html = renderMail({
    preheader: `Your ${what} at ${r.requestedTime} on ${r.businessDate} was ${word}.`,
    title: `Your ${what} was ${word}`,
    badge: approved ? 'Approved' : 'Rejected',
    tone,
    intro: `Hi ${esc(r.empName)}, ${approved ? 'your punch has been recorded in your attendance.' : 'your punch was not added to your attendance. If this looks wrong, please speak to HR.'}`,
    details: [
      ['Request type', r.punchType === 'IN' ? 'Check-in' : 'Check-out'],
      ['Date', r.businessDate],
      ['Time', `${r.requestedTime} IST`],
      ['Decision', approved ? 'Approved' : 'Rejected'],
      ['Decided by', r.reviewedBy],
    ],
    note: r.reviewComment ? { label: 'Note from HR', text: r.reviewComment } : undefined,
    cta: { label: 'Open my portal', href: `${APP_URL}/portal` },
  });
  sendToEmployee(r.empCode, `Your ${what} on ${r.businessDate} was ${word}`, html);
}
