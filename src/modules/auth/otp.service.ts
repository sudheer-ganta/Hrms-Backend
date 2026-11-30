import crypto from 'node:crypto';
import mongoose, { Schema } from 'mongoose';
import { ENV } from '../../config/env.js';
import { ApiError } from '../../utils/apiError.js';
import { requireDb } from '../../config/db.js';
import { emailService } from '../payroll/email.service.js';
import { auditService } from '../audit/audit.service.js';
import type { IUser } from './auth.types.js';

const OTP_TTL_MS = 10 * 60_000;
const RESEND_AFTER_MS = 30_000;
const MAX_ATTEMPTS = 5;

interface OtpChallenge { userId: string; codeHash: string; expiresAt: Date; attempts: number; sentAt: Date }

const OtpSchema = new Schema<OtpChallenge>(
  {
    userId: { type: String, required: true, unique: true },
    codeHash: { type: String, required: true },
    // MongoDB removes the document itself once this moment passes.
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
    attempts: { type: Number, default: 0 },
    sentAt: { type: Date, default: () => new Date() },
  },
  { collection: 'otp_challenges', versionKey: false }
);
const OtpModel = mongoose.models.OtpChallenge ?? mongoose.model<OtpChallenge>('OtpChallenge', OtpSchema);

const hashCode = (userId: string, code: string): string =>
  crypto.createHmac('sha256', ENV.JWT_SECRET).update(`${userId}:${code}`).digest('hex');

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Two-step confirmation for create / edit / delete: a 6-digit code emailed to the signed-in user, single use. */
class OtpService {
  public get enforced(): boolean { return ENV.OTP_ENFORCED; }

  public async send(user: IUser): Promise<{ sentTo: string; expiresInSeconds: number }> {
    requireDb();
    const existing: any = await OtpModel.findOne({ userId: user.id }).lean();
    if (existing && Date.now() - new Date(existing.sentAt).getTime() < RESEND_AFTER_MS) {
      throw ApiError.tooMany('A code was sent a moment ago. Please wait 30 seconds before asking for another one.');
    }
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    await OtpModel.findOneAndUpdate(
      { userId: user.id },
      { userId: user.id, codeHash: hashCode(user.id, code), expiresAt: new Date(Date.now() + OTP_TTL_MS), attempts: 0, sentAt: new Date() },
      { upsert: true }
    );
    const html = `<div style="font-family:Arial,sans-serif;font-size:14px"><p>Hello ${escapeHtml(user.name)},</p>` +
      `<p>Your ColorMyles HRMS confirmation code is:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>` +
      `<p>It works once and expires in 10 minutes. If you did not just try to change something in HRMS, tell the Super Admin.</p></div>`;
    const delivered = await emailService.sendMail(user.email, 'Your HRMS confirmation code', html);
    if (!delivered) {
      if (ENV.IS_PRODUCTION) throw ApiError.unavailable('Email is not configured, so the confirmation code could not be sent.');
      console.log(`[OTP] (simulation) code for ${user.email}: ${code}`);
    }
    await auditService.record({ action: 'OTP_SENT', summary: 'Confirmation code emailed' });
    return { sentTo: user.email, expiresInSeconds: OTP_TTL_MS / 1000 };
  }

  /** Checks and burns the code. Throws OTP_INVALID on a wrong, expired or already used code. */
  public async verifyAndConsume(userId: string, code: string): Promise<void> {
    requireDb();
    const invalid = () => new ApiError('OTP_INVALID', 'That confirmation code is wrong or has expired. Ask for a new code.');
    const ch: any = await OtpModel.findOne({ userId });
    if (!ch || ch.expiresAt.getTime() < Date.now() || ch.attempts >= MAX_ATTEMPTS) throw invalid();
    const given = Buffer.from(hashCode(userId, code.trim()));
    const want = Buffer.from(ch.codeHash);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      await OtpModel.updateOne({ userId }, { $inc: { attempts: 1 } });
      await auditService.record({ action: 'OTP_FAILED', summary: 'Wrong confirmation code entered' });
      throw invalid();
    }
    // Atomic burn: two parallel requests cannot both use the same code.
    const burned = await OtpModel.findOneAndDelete({ userId, codeHash: ch.codeHash });
    if (!burned) throw invalid();
  }
}

export const otpService = new OtpService();
