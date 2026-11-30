import { Router } from 'express';
import { authController } from './auth.controller.js';
import { access, requireOtp } from '../../middleware/auth.middleware.js';
import { createRateLimiter } from '../../utils/rateLimit.js';
import { otpService } from './otp.service.js';
import { handle } from '../../utils/apiError.js';
import { normalizeEmpCode } from '../../utils/empCode.js';

const router = Router();

// Brute-force protection: per client IP + identifier, and a looser per-IP ceiling.
const loginPerAccount = createRateLimiter({
  windowMs: 15 * 60_000,
  max: 8,
  key: (req) => `${req.ip}|${String(req.body?.identifier ?? req.body?.email ?? '').trim().toLowerCase() || normalizeEmpCode('')}`,
  message: 'Too many login attempts for this account. Try again in 15 minutes.',
});
const loginPerIp = createRateLimiter({
  windowMs: 15 * 60_000,
  max: 60,
  key: (req) => String(req.ip),
  message: 'Too many login attempts. Try again later.',
});
export const loginLimiters = [loginPerIp, loginPerAccount];

// PUBLIC
router.post('/login', loginPerIp, loginPerAccount, authController.login);
// The emailed code (second step). Limited per client and per sign-in attempt; a challenge also dies after 5 wrong tries.
const codePerChallenge = createRateLimiter({
  windowMs: 15 * 60_000,
  max: 12,
  key: (req) => `${req.ip}|${String(req.body?.challengeId ?? '').slice(0, 64)}`,
  message: 'Too many attempts with this code. Sign in again.',
});
router.post('/login/verify', loginPerIp, codePerChallenge, authController.verifyLoginCode);
router.post('/login/resend', loginPerIp, codePerChallenge, authController.resendLoginCode);

// AUTHENTICATED
// ACCOUNT_SELF: reachable while a first-login password change is still pending.
router.get('/me', ...access.ACCOUNT_SELF, authController.getMe);
router.post('/logout', ...access.ACCOUNT_SELF, authController.logout);
router.post('/change-password', ...access.ACCOUNT_SELF, authController.changePassword);

// Two-step confirmation: email a one-time code to the signed-in user (HR / Founder / Super Admin only).
const otpPerUser = createRateLimiter({ windowMs: 10 * 60_000, max: 10, key: (req) => `otp|${(req as any).user?.id ?? req.ip}`, message: 'Too many confirmation codes requested. Try again later.' });
router.post('/otp/send', ...access.HR_OR_ABOVE, otpPerUser, handle(async (req: any, res: any) => {
  res.json({ success: true, data: await otpService.send(req.user) });
}));

// SUPER_ADMIN_ONLY: user management
router.post('/users', ...access.SUPER_ADMIN_ONLY, requireOtp, authController.createUser);
router.get('/users', ...access.SUPER_ADMIN_ONLY, authController.getAllUsers);
router.delete('/users/:id', ...access.SUPER_ADMIN_ONLY, requireOtp, authController.deleteUser);
router.post('/users/:id/toggle-status', ...access.SUPER_ADMIN_ONLY, requireOtp, authController.toggleStatus);
router.post('/users/:id/reset-password', ...access.SUPER_ADMIN_ONLY, requireOtp, authController.resetPassword);

export default router;
