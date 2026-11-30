import crypto from 'node:crypto';
import mongoose, { Schema } from 'mongoose';
import { ENV } from '../../config/env.js';
import { ApiError } from '../../utils/apiError.js';
import { requireDb } from '../../config/db.js';
import { emailService } from '../payroll/email.service.js';

const CODE_TTL_MS = 5 * 60_000;
const RESEND_AFTER_MS = 30_000;
const MAX_ATTEMPTS = 5;
const MAX_SENDS = 5;

interface LoginChallenge { challengeId: string; userId: string; codeHash: string; expiresAt: Date; attempts: number; sends: number; sentAt: Date }

const ChallengeSchema = new Schema<LoginChallenge>(
  {
    challengeId: { type: String, required: true, unique: true },
    // One open challenge per person: starting a new sign-in replaces the old one.
    userId: { type: String, required: true, unique: true },
    codeHash: { type: String, required: true },
    // MongoDB removes the document itself once this moment passes.
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
    attempts: { type: Number, default: 0 },
    sends: { type: Number, default: 1 },
    sentAt: { type: Date, default: () => new Date() },
  },
  { collection: 'login_challenges', versionKey: false }
);
const ChallengeModel = mongoose.models.LoginChallenge ?? mongoose.model<LoginChallenge>('LoginChallenge', ChallengeSchema);

const hashCode = (challengeId: string, code: string): string =>
  crypto.createHmac('sha256', ENV.JWT_SECRET).update(`login:${challengeId}:${code}`).digest('hex');
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const invalid = () => new ApiError('OTP_INVALID', 'That code is wrong or has expired. Sign in again to get a new code.');

/** "sudheer@lifekrafts.com" -> "s*****r@lifekrafts.com": enough to recognise the inbox, not enough to learn the address. */
export const maskEmail = (email: string): string => {
  const [name, domain] = email.split('@');
  if (!domain) return '***';
  const shown = name.length <= 2 ? name[0] ?? '' : `${name[0]}${'*'.repeat(Math.min(name.length - 2, 6))}${name[name.length - 1]}`;
  return `${shown}@${domain}`;
};

/**
 * Two-step sign-in: after the password is right, a 6-digit code is emailed and the session is only issued once it is
 * entered. Codes are stored hashed, work once, expire in 5 minutes, and a challenge dies after 5 wrong tries.
 */
class LoginOtpService {
  /** Off until SMTP is set up (see env.ts), otherwise nobody could receive a code. */
  public get enforced(): boolean { return ENV.LOGIN_OTP_ENFORCED; }

  private async deliver(user: { name: string; email: string }, code: string): Promise<void> {
    const html = `<div style="font-family:Arial,sans-serif;font-size:14px"><p>Hello ${escapeHtml(user.name)},</p>` +
      `<p>Your ColorMyles HRMS sign-in code is:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>` +
      `<p>It works once and expires in 5 minutes. If you did not just try to sign in, change your password and tell the Super Admin.</p></div>`;
    const delivered = await emailService.sendMail(user.email, 'Your HRMS sign-in code', html);
    if (!delivered) {
      if (ENV.IS_PRODUCTION) throw ApiError.unavailable('Email is not configured, so the sign-in code could not be sent.');
      console.log(`[LOGIN-OTP] (simulation) code for ${user.email}: ${code}`);
    }
  }

  public async start(user: { id: string; name: string; email: string }): Promise<{ challengeId: string; sentTo: string; expiresInSeconds: number }> {
    requireDb();
    const challengeId = crypto.randomBytes(24).toString('hex');
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    await ChallengeModel.findOneAndUpdate(
      { userId: user.id },
      { challengeId, userId: user.id, codeHash: hashCode(challengeId, code), expiresAt: new Date(Date.now() + CODE_TTL_MS), attempts: 0, sends: 1, sentAt: new Date() },
      { upsert: true }
    );
    try {
      await this.deliver(user, code);
    } catch (err) {
      await ChallengeModel.deleteOne({ userId: user.id });
      throw err;
    }
    return { challengeId, sentTo: maskEmail(user.email), expiresInSeconds: CODE_TTL_MS / 1000 };
  }

  public async resend(challengeId: string, user: { id: string; name: string; email: string }): Promise<{ sentTo: string; expiresInSeconds: number }> {
    requireDb();
    const ch: any = await ChallengeModel.findOne({ challengeId });
    if (!ch || ch.userId !== user.id || ch.expiresAt.getTime() < Date.now()) throw invalid();
    if (ch.sends >= MAX_SENDS) throw ApiError.tooMany('Too many codes were requested. Sign in again to start over.');
    if (Date.now() - ch.sentAt.getTime() < RESEND_AFTER_MS) throw ApiError.tooMany('A code was sent a moment ago. Please wait 30 seconds before asking for another one.');
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    await ChallengeModel.updateOne({ challengeId }, { codeHash: hashCode(challengeId, code), expiresAt: new Date(Date.now() + CODE_TTL_MS), attempts: 0, sentAt: new Date(), $inc: { sends: 1 } });
    await this.deliver(user, code);
    return { sentTo: maskEmail(user.email), expiresInSeconds: CODE_TTL_MS / 1000 };
  }

  /** Who the challenge belongs to, without using it up (so a resend can find the person). */
  public async ownerOf(challengeId: string): Promise<string> {
    requireDb();
    const ch: any = await ChallengeModel.findOne({ challengeId }).lean();
    if (!ch || new Date(ch.expiresAt).getTime() < Date.now()) throw invalid();
    return ch.userId;
  }

  /** Checks and burns the code; returns the user id it was for. A wrong, expired or already used code is OTP_INVALID. */
  public async verifyAndConsume(challengeId: string, code: string): Promise<string> {
    requireDb();
    const ch: any = await ChallengeModel.findOne({ challengeId });
    if (!ch || ch.expiresAt.getTime() < Date.now() || ch.attempts >= MAX_ATTEMPTS) throw invalid();
    const given = Buffer.from(hashCode(challengeId, code.trim()));
    const want = Buffer.from(ch.codeHash);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      const updated: any = await ChallengeModel.findOneAndUpdate({ challengeId }, { $inc: { attempts: 1 } }, { new: true });
      if (updated && updated.attempts >= MAX_ATTEMPTS) await ChallengeModel.deleteOne({ challengeId });
      throw invalid();
    }
    // Atomic burn: two parallel requests cannot both use the same code.
    const burned: any = await ChallengeModel.findOneAndDelete({ challengeId, codeHash: ch.codeHash });
    if (!burned) throw invalid();
    return String(burned.userId);
  }
}

export const loginOtpService = new LoginOtpService();
