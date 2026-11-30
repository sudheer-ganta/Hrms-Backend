process.env.LOGIN_OTP_ENFORCED = 'true';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { startHarness, mongodAvailable, Harness } from './helpers.js';

const SKIP = !mongodAvailable() && 'no local mongod binary (set MONGOMS_SYSTEM_BINARY)';

describe('sign-in: password, then an emailed code (real app + MongoDB)', { skip: SKIP }, () => {
  let h: Harness;
  let sent: { to: string; code: string }[] = [];
  let restoreMail: () => void = () => {};

  before(async () => {
    h = await startHarness();
    const hash = await bcrypt.hash('Test-pass-12345', 4);
    await h.models.UserModel.create({ email: 'otp.user@test.local', passwordHash: hash, name: 'Otp User', role: 'HR', status: 'active' });
    const { emailService } = await import('../modules/payroll/email.service.js');
    const original = emailService.sendMail.bind(emailService);
    (emailService as any).sendMail = async (to: string, _s: string, html: string) => { sent.push({ to, code: /letter-spacing:6px">(\d{6})</.exec(html)?.[1] ?? '' }); return true; };
    restoreMail = () => { (emailService as any).sendMail = original; };
  });
  after(async () => { restoreMail(); await h?.stop(); });

  const password = (pw = 'Test-pass-12345') => h.call('POST', '/auth/login', { body: { identifier: 'otp.user@test.local', password: pw } });
  const wrong = (code: string) => (code === '000000' ? '111111' : '000000');

  test('a right password alone gives no session, only a code request', async () => {
    sent = [];
    const r = await password();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.otpRequired, true);
    assert.equal(r.body.data.token, undefined, 'no token before the code');
    assert.match(r.body.data.sentTo, /^o\*+r@test\.local$/, 'the address is masked');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'otp.user@test.local');
  });

  test('a wrong password sends no code at all', async () => {
    sent = [];
    const r = await password('not-the-password');
    assert.equal(r.status, 401);
    assert.equal(sent.length, 0);
  });

  test('the right code gives the session once; it cannot be reused', async () => {
    sent = [];
    const start = (await password()).body.data;
    const code = sent[0].code;
    const ok = await h.call('POST', '/auth/login/verify', { body: { challengeId: start.challengeId, code } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.data.token);
    assert.equal(ok.body.data.user.email, 'otp.user@test.local');
    const again = await h.call('POST', '/auth/login/verify', { body: { challengeId: start.challengeId, code } });
    assert.equal(again.status, 403);
    assert.equal(again.body.error.code, 'OTP_INVALID');
  });

  test('a wrong code is refused, and five wrong tries kill the sign-in even for the right code', async () => {
    sent = [];
    const start = (await password()).body.data;
    const code = sent[0].code;
    for (let i = 0; i < 5; i++) {
      const r = await h.call('POST', '/auth/login/verify', { body: { challengeId: start.challengeId, code: wrong(code) } });
      assert.equal(r.body.error.code, 'OTP_INVALID');
    }
    const late = await h.call('POST', '/auth/login/verify', { body: { challengeId: start.challengeId, code } });
    assert.equal(late.status, 403, 'the right code no longer works after 5 wrong tries');
  });

  test('a made-up sign-in id is refused', async () => {
    const r = await h.call('POST', '/auth/login/verify', { body: { challengeId: 'f'.repeat(48), code: '123456' } });
    assert.equal(r.status, 403);
  });

  test('another code cannot be asked for within 30 seconds', async () => {
    sent = [];
    const start = (await password()).body.data;
    const r = await h.call('POST', '/auth/login/resend', { body: { challengeId: start.challengeId } });
    assert.equal(r.status, 429);
  });

  test('a deactivated account cannot finish a sign-in that was already started', async () => {
    sent = [];
    const start = (await password()).body.data;
    const code = sent[0].code;
    await h.models.UserModel.updateOne({ email: 'otp.user@test.local' }, { status: 'inactive' });
    const r = await h.call('POST', '/auth/login/verify', { body: { challengeId: start.challengeId, code } });
    assert.notEqual(r.status, 200);
    await h.models.UserModel.updateOne({ email: 'otp.user@test.local' }, { status: 'active' });
  });
});
