process.env.OTP_ENFORCED = 'true';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { startHarness, mongodAvailable, Harness } from './helpers.js';

const SKIP = !mongodAvailable() && 'no local mongod binary (set MONGOMS_SYSTEM_BINARY)';

describe('audit trail + emailed one-time code (real app + MongoDB)', { skip: SKIP }, () => {
  let h: Harness;
  let hr = '';
  let sentCode = '';
  let restoreMail: () => void = () => {};

  before(async () => {
    h = await startHarness();
    const hash = await bcrypt.hash('Test-pass-12345', 4);
    await h.models.UserModel.create({ email: 'hr@test.local', passwordHash: hash, name: 'The HR', role: 'HR', status: 'active' });
    hr = (await h.call('POST', '/auth/login', { body: { identifier: 'hr@test.local', password: 'Test-pass-12345' } })).body.data.token;
    // Capture the emailed code instead of sending it.
    const { emailService } = await import('../modules/payroll/email.service.js');
    const original = emailService.sendMail.bind(emailService);
    (emailService as any).sendMail = async (_to: string, _subject: string, html: string) => { sentCode = /letter-spacing:6px">(\d{6})</.exec(html)?.[1] ?? ''; return true; };
    restoreMail = () => { (emailService as any).sendMail = original; };
  });
  after(async () => { restoreMail(); await h?.stop(); });

  const edit = (headers?: Record<string, string>, name = 'Asha Renamed') =>
    h.call('PUT', '/employees/E001', { token: hr, body: { name }, headers });
  const sendCode = async () => { const r = await h.call('POST', '/auth/otp/send', { token: hr, body: {} }); assert.equal(r.status, 200, JSON.stringify(r.body)); return sentCode; };

  test('a change without a code is refused with OTP_REQUIRED and nothing changes', async () => {
    const r = await edit();
    assert.equal(r.status, 428);
    assert.equal(r.body.error.code, 'OTP_REQUIRED');
    assert.equal((await h.models.EmployeeModel.findOne({ empCode: 'E001' }).lean()).name, 'Asha One');
  });

  test('a wrong code is refused', async () => {
    await sendCode();
    const r = await edit({ 'X-Otp-Code': sentCode === '000000' ? '111111' : '000000' });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, 'OTP_INVALID');
  });

  test('the right code lets the change through once; it cannot be reused', async () => {
    // (a code was already sent above; the 30s resend guard applies, so reuse that one)
    const code = sentCode;
    const ok = await edit({ 'X-Otp-Code': code });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const again = await edit({ 'X-Otp-Code': code }, 'Asha Third');
    assert.equal(again.status, 403, 'the same code must not work twice');
  });

  test('a second code cannot be requested within 30 seconds', async () => {
    await sendCode();
    const r = await h.call('POST', '/auth/otp/send', { token: hr, body: {} });
    assert.equal(r.status, 429);
  });

  test('the audit trail shows who, what, old value and new value', async () => {
    const rows = await h.models.AuditLogModel.find({ entity: 'employees', action: 'UPDATE' }).lean();
    assert.equal(rows.length, 1);
    const row = rows[0] as any;
    assert.equal(row.actorEmail, 'hr@test.local');
    assert.equal(row.actorRole, 'HR');
    assert.equal(row.entityLabel, 'Asha Renamed');
    const nameChange = row.changes.find((c: any) => c.field === 'name');
    assert.deepEqual([nameChange.oldValue, nameChange.newValue], ['Asha One', 'Asha Renamed']);
  });

  test('sign-ins are recorded, and secrets never appear in the trail', async () => {
    assert.ok(await h.models.AuditLogModel.countDocuments({ action: 'LOGIN', actorEmail: 'hr@test.local' }) >= 1);
    await h.call('POST', '/auth/login', { body: { identifier: 'hr@test.local', password: 'wrong-password-1' } });
    assert.equal(await h.models.AuditLogModel.countDocuments({ action: 'LOGIN_FAILED' }), 1);
    const all = JSON.stringify(await h.models.AuditLogModel.find().lean());
    assert.ok(!all.includes('wrong-password-1'));
    assert.ok(!/\$2[aby]\$/.test(all), 'no password hash in the trail');
  });

  test('only the Super Admin can read the audit report', async () => {
    assert.equal((await h.call('GET', '/audit', { token: hr })).status, 403);
    assert.equal((await h.call('GET', '/audit', { token: h.tokens.founder })).status, 403);
    const r = await h.call('GET', '/audit?entity=employees', { token: h.tokens.superAdmin });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.total, 1);
    assert.equal(r.body.data.rows[0].changes[0].field, 'name');
    assert.equal((await h.call('GET', '/audit/meta', { token: h.tokens.superAdmin })).status, 200);
    // read-only: no write route exists
    assert.equal((await h.call('DELETE', '/audit', { token: h.tokens.superAdmin })).status, 404);
  });
});
