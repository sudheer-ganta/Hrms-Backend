/**
 * One professional layout for every system email (requests, approvals, punches).
 * Table-based with inline styles so it renders the same in Gmail, Outlook and phones.
 */
export const esc = (v: unknown): string =>
  String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const APP_URL = (process.env.PUBLIC_APP_URL || 'https://hrms-frontend-dun-chi.vercel.app').replace(/\/+$/, '');

export type MailTone = 'pending' | 'success' | 'danger' | 'warning' | 'neutral';
const TONES: Record<MailTone, { fg: string; bg: string; border: string }> = {
  pending: { fg: '#92400e', bg: '#fef3c7', border: '#fcd34d' },
  success: { fg: '#065f46', bg: '#d1fae5', border: '#6ee7b7' },
  danger: { fg: '#991b1b', bg: '#fee2e2', border: '#fca5a5' },
  warning: { fg: '#9a3412', bg: '#ffedd5', border: '#fdba74' },
  neutral: { fg: '#334155', bg: '#e2e8f0', border: '#cbd5e1' },
};

export interface MailContent {
  /** Hidden preview text shown by mail apps next to the subject. */
  preheader: string;
  title: string;
  /** Short coloured label, e.g. "Awaiting approval", "Approved". */
  badge: string;
  tone: MailTone;
  /** Sentence(s) under the title. HTML: escape any employee-supplied text with esc() yourself. */
  intro: string;
  details: Array<[string, unknown]>;
  /** Optional highlighted note (reason, reviewer comment). */
  note?: { label: string; text: string };
  cta?: { label: string; href: string };
}

export function renderMail(c: MailContent): string {
  const t = TONES[c.tone];
  const rows = c.details
    .filter(([, v]) => v !== undefined && v !== null && String(v) !== '')
    .map(([k, v]) => `<tr><td style="padding:9px 0;width:38%;color:#64748b;font-size:13px;border-bottom:1px solid #eef2f7;vertical-align:top">${esc(k)}</td><td style="padding:9px 0;color:#0f172a;font-size:14px;font-weight:600;border-bottom:1px solid #eef2f7;vertical-align:top">${esc(v)}</td></tr>`)
    .join('');
  const note = c.note
    ? `<div style="margin:18px 0 0;padding:12px 14px;background:#f8fafc;border-left:3px solid #1184b0;border-radius:4px;font-size:13px;color:#334155"><div style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#64748b;margin-bottom:4px">${esc(c.note.label)}</div>${esc(c.note.text)}</div>`
    : '';
  const cta = c.cta
    ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:22px 0 4px"><tr><td style="background:#0e7490;border-radius:6px"><a href="${esc(c.cta.href)}" style="display:inline-block;padding:11px 22px;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none">${esc(c.cta.label)}</a></td></tr></table>`
    : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(c.title)}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Arial,Helvetica,sans-serif;color:#0f172a">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(c.preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9;padding:28px 12px"><tr><td align="center">
  <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #dbe3ec;border-radius:10px;overflow:hidden">
    <tr><td style="background:#011638;padding:18px 28px">
      <div style="color:#ffffff;font-size:17px;font-weight:700;letter-spacing:.02em">ColorMyles HRMS</div>
      <div style="color:#7dd3fc;font-size:12px;margin-top:2px">Human Resources &middot; Attendance &amp; Payroll</div>
    </td></tr>
    <tr><td style="padding:28px">
      <span style="display:inline-block;padding:4px 12px;border-radius:999px;background:${t.bg};color:${t.fg};border:1px solid ${t.border};font-size:12px;font-weight:700">${esc(c.badge)}</span>
      <h1 style="margin:14px 0 8px;font-size:20px;line-height:1.3;color:#0f172a">${esc(c.title)}</h1>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#475569">${c.intro}</p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-top:1px solid #eef2f7">${rows}</table>
      ${note}${cta}
    </td></tr>
    <tr><td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:16px 28px;font-size:12px;line-height:1.6;color:#64748b">
      This is an automated message from ColorMyles HRMS. Please do not reply to this email. For any question, contact your HR team.<br>
      &copy; ${new Date().getFullYear()} ColorMyles &middot; Confidential: intended only for the recipient.
    </td></tr>
  </table>
</td></tr></table></body></html>`;
}
