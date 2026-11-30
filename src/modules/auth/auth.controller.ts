import { Request, Response } from 'express';
import { authService } from './auth.service.js';
import { AuthRequest } from '../../middleware/auth.middleware.js';
import { handle } from '../../utils/apiError.js';
import { requireNonEmptyString, requireObject } from '../../utils/validate.js';
import { randomUUID } from 'node:crypto';
import { auditService } from '../audit/audit.service.js';
import { loginOtpService } from './loginOtp.service.js';

export class AuthController {
  /** POST /api/auth/login */
  public login = handle(async (req: Request, res: Response) => {
    const body = requireObject(req.body);
    const identifier = requireNonEmptyString(body.identifier ?? body.email, 'identifier', 254);
    const password = requireNonEmptyString(body.password, 'password', 128);
    let user;
    try {
      user = await authService.authenticate(identifier, password);
    } catch (err) {
      // Never store the password; the identifier shows who someone tried to be.
      await auditService.record({ action: 'LOGIN_FAILED', summary: `Failed sign-in for "${identifier.slice(0, 80)}"` });
      throw err;
    }
    const who = { id: String(user._id), email: user.email, name: user.name, role: user.role, empCode: user.empCode };

    // Two-step sign-in: the password was right, so email a code. No session exists until the code is entered.
    if (loginOtpService.enforced) {
      const challenge = await loginOtpService.start({ id: who.id, name: who.name, email: who.email });
      await auditService.record({ action: 'OTP_SENT', actor: who, summary: 'Sign-in code emailed' });
      res.json({ success: true, data: { otpRequired: true, ...challenge } });
      return;
    }
    const sid = randomUUID();
    const result = authService.sessionFor(user, sid);
    await auditService.record({ action: 'LOGIN', actor: { ...who, sessionId: sid }, summary: 'Signed in' });
    res.json({ success: true, data: result });
  });

  /** POST /api/auth/login/verify: the emailed code completes a sign-in that the password started. */
  public verifyLoginCode = handle(async (req: Request, res: Response) => {
    const body = requireObject(req.body);
    const challengeId = requireNonEmptyString(body.challengeId, 'challengeId', 128);
    const code = requireNonEmptyString(body.code, 'code', 12).replace(/\s+/g, '');
    let user;
    try {
      const userId = await loginOtpService.verifyAndConsume(challengeId, code);
      user = await authService.activeUserById(userId);
    } catch (err) {
      await auditService.record({ action: 'OTP_FAILED', summary: 'Wrong or expired sign-in code' });
      throw err;
    }
    const sid = randomUUID();
    const result = authService.sessionFor(user, sid);
    await auditService.record({ action: 'LOGIN', actor: { id: result.user.id, email: result.user.email, name: result.user.name, role: result.user.role, empCode: result.user.empCode, sessionId: sid }, summary: 'Signed in with an emailed code' });
    res.json({ success: true, data: result });
  });

  /** POST /api/auth/login/resend: another code for the same sign-in (30 s apart, at most 5). */
  public resendLoginCode = handle(async (req: Request, res: Response) => {
    const body = requireObject(req.body);
    const challengeId = requireNonEmptyString(body.challengeId, 'challengeId', 128);
    const userId = await loginOtpService.ownerOf(challengeId);
    const user = await authService.activeUserById(userId);
    const sent = await loginOtpService.resend(challengeId, { id: String(user._id), name: user.name, email: user.email });
    await auditService.record({ action: 'OTP_SENT', actor: { id: String(user._id), email: user.email, name: user.name, role: user.role, empCode: user.empCode }, summary: 'Sign-in code emailed again' });
    res.json({ success: true, data: { otpRequired: true, challengeId, ...sent } });
  });

  /** GET /api/auth/me: the CURRENT user from the database (not stale token claims). */
  public getMe = handle(async (req: AuthRequest, res: Response) => {
    res.json({ success: true, data: req.user });
  });

  /** POST /api/auth/logout: revokes all sessions of the caller. */
  public logout = handle(async (req: AuthRequest, res: Response) => {
    await authService.revokeSessions(req.user!.id);
    await auditService.record({ action: 'LOGOUT', summary: 'Signed out' });
    res.json({ success: true, data: { loggedOut: true } });
  });

  /** POST /api/auth/change-password */
  public changePassword = handle(async (req: AuthRequest, res: Response) => {
    const body = requireObject(req.body);
    const result = await authService.changePassword(
      req.user!.id,
      requireNonEmptyString(body.currentPassword, 'currentPassword', 128),
      requireNonEmptyString(body.newPassword, 'newPassword', 128)
    );
    res.json({ success: true, data: result });
  });

  /** POST /api/auth/users (Super Admin) */
  public createUser = handle(async (req: AuthRequest, res: Response) => {
    const body = requireObject(req.body);
    const user = await authService.createUser({
      email: requireNonEmptyString(body.email, 'email', 254),
      name: typeof body.name === 'string' ? body.name : undefined,
      password: requireNonEmptyString(body.password, 'password', 128),
      role: body.role as 'SUPER_ADMIN' | 'FOUNDER' | 'HR' | 'EMPLOYEE',
      empCode: typeof body.empCode === 'string' ? body.empCode : undefined,
    });
    res.status(201).json({ success: true, data: user });
  });

  public getAllUsers = handle(async (_req: AuthRequest, res: Response) => {
    res.json({ success: true, data: await authService.getAllUsers() });
  });

  public deleteUser = handle(async (req: AuthRequest, res: Response) => {
    await authService.deleteUser(String(req.params.id), req.user!.id);
    res.json({ success: true, data: { deleted: true } });
  });

  public toggleStatus = handle(async (req: AuthRequest, res: Response) => {
    const updated = await authService.toggleStatus(String(req.params.id), req.user!.id);
    res.json({ success: true, data: updated });
  });

  public resetPassword = handle(async (req: AuthRequest, res: Response) => {
    const body = requireObject(req.body);
    await authService.resetPassword(String(req.params.id), requireNonEmptyString(body.newPassword, 'newPassword', 128));
    res.json({ success: true, data: { reset: true } });
  });
}

export const authController = new AuthController();
