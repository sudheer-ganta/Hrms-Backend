import mongoose from 'mongoose';
import { AttendanceModel } from './attendance.model.js';
import { emailService } from '../payroll/email.service.js';
import { PunchRequestModel, PunchRequestStatus } from './punchRequest.model.js';
import { attendanceDayService } from './attendanceDay.service.js';
import { employeeMasterService } from '../employees/employeeMaster.service.js';
import { policyService, isOvernightShift } from '../settings/policy.service.js';
import { siteService, matchSiteByGeo } from '../sites/site.service.js';
import { payrollRunService } from '../payroll/payrollRun.service.js';
import { ApiError } from '../../utils/apiError.js';
import { requireDb } from '../../config/db.js';
import { normalizeEmpCode } from '../../utils/empCode.js';
import { addDays, businessDateFromInstant, istTimeFromInstant, istTimeWithSecondsFromInstant } from '../../utils/istTime.js';
import { createRawPunchHash } from '../../utils/hashUtils.js';
import { requireObject, optionalNumber, optionalString } from '../../utils/validate.js';
import type { UserRole } from '../auth/auth.types.js';

const MIN_GAP_SECONDS = 60;      // double-tap protection
const MAX_ACCURACY_M = 300;      // GPS fix worse than this is rejected when geofencing is enforced
const OPEN_SESSION_MAX_HOURS = 20;

export type PunchType = 'IN' | 'OUT' | 'AUTO';

export interface PunchStatusDTO {
  empCode: string;
  businessDate: string;
  serverTimeIst: string;
  checkedIn: boolean;
  checkedOut: boolean;
  nextAction: 'IN' | 'OUT';
  firstIn: string | null;
  lastOut: string | null;
  workMinutes: number;
  status: string | null;
  statusLabel: string;
  inProgress: boolean;
  geofence: { mode: 'ENFORCE' | 'OFF'; configured: boolean };
  /** A check-in / check-out the employee sent that is still waiting for an administrator. */
  pendingPunch: { id: string; punchType: 'IN' | 'OUT'; requestedAt: string; requestedTime: string } | null;
}

export interface PunchResultDTO extends PunchStatusDTO {
  action: 'CHECKED_IN' | 'CHECKED_OUT';
  siteId: string | null;
  geofenceResult: 'INSIDE' | 'OVERRIDDEN' | 'NOT_ENFORCED';
  message: string;
}

/** What an employee gets back after pressing the button: nothing is punched yet. */
export interface PunchRequestResultDTO extends PunchStatusDTO {
  action: 'REQUESTED';
  pending: true;
  message: string;
}

export interface PunchRequestDTO {
  id: string; empCode: string; empName: string; punchType: 'IN' | 'OUT'; businessDate: string;
  requestedAt: string; requestedTime: string; status: PunchRequestStatus;
  geofenceResult: string; accuracy: number | null;
  reviewedBy: string | null; reviewedAt: string | null; reviewComment: string | null;
}

class PunchService {
  private async geofenceInfo() {
    const sites = await siteService.getSites();
    return { sites, configured: sites.some((s) => s.active && !!s.geo) };
  }

  /** Raw ESS/device punches for the business date, oldest first. */
  private async punchesOn(empCode: string, businessDate: string) {
    return AttendanceModel.find({ employeeCode: empCode, entryDate: businessDate }).sort({ punchDateTime: 1 }).lean();
  }

  /**
   * Which business date does a punch (or a status lookup) at `now` belong to?
   * Normally the IST calendar date. For an OVERNIGHT shift an OUT after midnight belongs to the
   * business date of the still-open IN from the evening before; a fresh IN starts a new session.
   */
  private async businessDateFor(empCode: string, now: Date, mode: 'STATUS' | PunchType = 'STATUS'): Promise<string> {
    const today = businessDateFromInstant(now);
    if (!isOvernightShift(policyService.getSettings().shift)) return today;
    if ((await this.punchesOn(empCode, today)).length > 0) return today;
    const prev = addDays(today, -1);
    const prevPunches = await this.punchesOn(empCode, prev);
    const last = prevPunches[prevPunches.length - 1] as any;
    if (!last) return today;
    const ageH = (now.getTime() - new Date(last.punchDateTime).getTime()) / 3_600_000;
    if (ageH < 0 || ageH > OPEN_SESSION_MAX_HOURS) return today;
    const open = last.machineFlag === 'IN';
    if (mode === 'IN') return today; // a new IN is always a new session
    if (open) return prev; // OUT / AUTO / status continue the open session
    // session already closed: only an explicit OUT shortly after (a later checkout), or a status lookup, stays on it
    if (mode === 'OUT' && ageH <= 4) return prev;
    if (mode === 'STATUS' && ageH <= 12) return prev;
    return today;
  }

  public async getTodayStatus(empCodeInput: string, now: Date = new Date()): Promise<PunchStatusDTO> {
    requireDb();
    const empCode = normalizeEmpCode(empCodeInput);
    const businessDate = await this.businessDateFor(empCode, now, 'STATUS');
    const punches = await this.punchesOn(empCode, businessDate);
    const { day } = await attendanceDayService.resolveOne(empCode, businessDate);
    const policy = policyService.getSettings();
    const geo = await this.geofenceInfo();
    const count = punches.length;
    const pending: any = await PunchRequestModel.findOne({ empCode, status: 'PENDING' }).sort({ requestedAt: -1 }).lean();
    return {
      pendingPunch: pending
        ? { id: String(pending._id), punchType: pending.punchType, requestedAt: new Date(pending.requestedAt).toISOString(), requestedTime: istTimeFromInstant(new Date(pending.requestedAt)) }
        : null,
      empCode,
      businessDate,
      serverTimeIst: istTimeWithSecondsFromInstant(now),
      checkedIn: count >= 1 || !!day.firstIn,
      checkedOut: !!day.lastOut && day.lastOut !== day.firstIn,
      nextAction: count === 0 ? 'IN' : 'OUT',
      firstIn: day.firstIn,
      lastOut: day.lastOut,
      workMinutes: day.workMinutes,
      status: day.status,
      statusLabel: day.statusLabel || 'Not punched today',
      inProgress: day.inProgress,
      geofence: { mode: policy.ess.geofenceMode, configured: geo.configured },
    };
  }

  public async recordPunch(
    input: unknown,
    actor: { id: string; role: UserRole; empCode?: string; name: string },
    now: Date = new Date() // injectable clock (tests); production always uses the real time
  ): Promise<PunchResultDTO> {
    requireDb();
    const body = requireObject(input);
    // Only SUPER_ADMIN / FOUNDER may punch for someone else or override the location check;
    // every other role (EMPLOYEE, HR) is self-service.
    const isAdmin = actor.role === 'SUPER_ADMIN' || actor.role === 'FOUNDER';
    const empCode = normalizeEmpCode(isAdmin ? body.empCode ?? actor.empCode : actor.empCode);
    if (!empCode) throw ApiError.validation('Employee code is required to record a punch.', [{ field: 'empCode', issue: 'Required' }]);

    const punchType = (body.punchType ?? 'AUTO') as PunchType;
    if (!['IN', 'OUT', 'AUTO'].includes(punchType)) throw ApiError.validation('punchType must be IN, OUT or AUTO.', [{ field: 'punchType', issue: 'Invalid value' }]);
    const lat = optionalNumber(body.latitude, 'latitude', { min: -90, max: 90 });
    const lng = optionalNumber(body.longitude, 'longitude', { min: -180, max: 180 });
    const accuracy = optionalNumber(body.accuracy, 'accuracy', { min: 0, max: 100000 });
    const note = optionalString(body.address ?? body.notes, 'address', 200);
    const override = body.override === true;
    if (override && !isAdmin) throw ApiError.forbidden('Only an administrator can override the location check.');

    const profile = await employeeMasterService.findProfile(empCode);
    if (!profile) throw ApiError.notFound(`Employee ${empCode} not found.`);
    if (profile.status !== 'active') throw ApiError.rule(`Employee ${empCode} is not active.`);

    const businessDate = await this.businessDateFor(empCode, now, punchType);
    await payrollRunService.assertMonthOpen(businessDate.slice(0, 7), 'Recording this punch');

    const { siteId, geofenceResult } = await this.checkGeofence(profile.location || null, lat, lng, accuracy, override);
    const punches = await this.punchesOn(empCode, businessDate);
    const action = this.decideAction(punches, punchType, now);

    await this.insertPunch({
      empCode, name: profile.name, siteId, action, businessDate, now, lat, lng, accuracy, note, geofenceResult,
      punchedBy: { id: actor.id, name: actor.name }, userAgent: String(body.userAgent || '').slice(0, 200) || undefined,
    });
    await attendanceDayService.recompute(empCode, businessDate);

    const status = await this.getTodayStatus(empCode, now);
    const time = istTimeFromInstant(now);
    return {
      ...status,
      action,
      siteId,
      geofenceResult,
      message: action === 'CHECKED_IN' ? `Checked in at ${time} IST.` : `Checked out at ${time} IST. Worked so far: ${Math.floor(status.workMinutes / 60)}h ${status.workMinutes % 60}m.`,
    };
  }

  // ------------------------------------------------------------------ approval flow (employees)

  /**
   * An employee's check-in / check-out does not write a punch. It becomes a request that waits for an administrator;
   * the punch is written (at the time the employee pressed the button) only when it is approved.
   */
  public async requestPunch(
    input: unknown,
    actor: { id: string; role: UserRole; empCode?: string; name: string },
    now: Date = new Date()
  ): Promise<PunchRequestResultDTO> {
    requireDb();
    const body = requireObject(input);
    const empCode = normalizeEmpCode(actor.empCode);
    if (!empCode) throw ApiError.validation('Employee code is required to record a punch.', [{ field: 'empCode', issue: 'Required' }]);
    const punchType = (body.punchType ?? 'AUTO') as PunchType;
    if (!['IN', 'OUT', 'AUTO'].includes(punchType)) throw ApiError.validation('punchType must be IN, OUT or AUTO.', [{ field: 'punchType', issue: 'Invalid value' }]);
    const lat = optionalNumber(body.latitude, 'latitude', { min: -90, max: 90 });
    const lng = optionalNumber(body.longitude, 'longitude', { min: -180, max: 180 });
    const accuracy = optionalNumber(body.accuracy, 'accuracy', { min: 0, max: 100000 });
    if (body.override === true) throw ApiError.forbidden('Only an administrator can override the location check.');

    const profile = await employeeMasterService.findProfile(empCode);
    if (!profile) throw ApiError.notFound(`Employee ${empCode} not found.`);
    if (profile.status !== 'active') throw ApiError.rule(`Employee ${empCode} is not active.`);

    const businessDate = await this.businessDateFor(empCode, now, punchType);
    await payrollRunService.assertMonthOpen(businessDate.slice(0, 7), 'Recording this punch');
    if (await PunchRequestModel.exists({ empCode, status: 'PENDING' })) {
      throw ApiError.conflict('Your last check-in / check-out is still waiting for approval. Please wait for the administrator.');
    }

    const { siteId, geofenceResult } = await this.checkGeofence(profile.location || null, lat, lng, accuracy, false);
    const punches = await this.punchesOn(empCode, businessDate);
    const action = this.decideAction(punches, punchType, now);
    const type: 'IN' | 'OUT' = action === 'CHECKED_IN' ? 'IN' : 'OUT';

    await PunchRequestModel.create({
      empCode, empName: profile.name, punchType: type, requestedAt: now, businessDate, siteId: siteId ?? undefined,
      latitude: lat, longitude: lng, accuracy, geofenceResult, requestedBy: actor.id, status: 'PENDING',
      userAgent: String(body.userAgent || '').slice(0, 200) || undefined,
    });

    const status = await this.getTodayStatus(empCode, now);
    return {
      ...status,
      action: 'REQUESTED',
      pending: true,
      message: `Your ${type === 'IN' ? 'check-in' : 'check-out'} at ${istTimeFromInstant(now)} IST was sent to the administrator. It will count once they approve it.`,
    };
  }

  public async listRequests(q: { status?: PunchRequestStatus; empCode?: string; limit?: number } = {}): Promise<PunchRequestDTO[]> {
    requireDb();
    const filter: Record<string, unknown> = {};
    if (q.status) filter.status = q.status;
    if (q.empCode) filter.empCode = q.empCode;
    const rows = await PunchRequestModel.find(filter).sort({ requestedAt: -1 }).limit(Math.min(q.limit ?? 200, 500)).lean();
    return (rows as any[]).map((r) => this.toRequestDTO(r));
  }

  /** Approve: the punch is written now, stamped with the time the employee asked. */
  public async approveRequest(id: string, actor: { name: string }, comment?: string): Promise<PunchRequestDTO> {
    requireDb();
    const req: any = await this.pendingRequest(id);
    const profile = await employeeMasterService.findProfile(req.empCode);
    if (!profile) throw ApiError.notFound(`Employee ${req.empCode} not found.`);
    await payrollRunService.assertMonthOpen(String(req.businessDate).slice(0, 7), 'Approving this punch');

    const at = new Date(req.requestedAt);
    const punches = await this.punchesOn(req.empCode, req.businessDate);
    const action = this.decideAction(punches, req.punchType, at);
    await this.insertPunch({
      empCode: req.empCode, name: profile.name, siteId: req.siteId ?? null, action, businessDate: req.businessDate, now: at,
      lat: req.latitude, lng: req.longitude, accuracy: req.accuracy, note: undefined, geofenceResult: req.geofenceResult,
      punchedBy: { id: req.requestedBy, name: req.empName }, userAgent: req.userAgent, approvedBy: actor.name,
    });
    await attendanceDayService.recompute(req.empCode, req.businessDate);

    req.status = 'APPROVED'; req.reviewedBy = actor.name; req.reviewedAt = new Date(); if (comment) req.reviewComment = comment;
    await req.save();
    const dto = this.toRequestDTO(req.toObject());
    this.notifyDecision(dto);
    return dto;
  }

  public async rejectRequest(id: string, actor: { name: string }, comment?: string): Promise<PunchRequestDTO> {
    requireDb();
    const req: any = await this.pendingRequest(id);
    req.status = 'REJECTED'; req.reviewedBy = actor.name; req.reviewedAt = new Date(); if (comment) req.reviewComment = comment;
    await req.save();
    const dto = this.toRequestDTO(req.toObject());
    this.notifyDecision(dto);
    return dto;
  }

  /** Tells the employee the outcome by email (if their profile has one). Fire-and-forget: a mail problem never fails the decision. */
  private notifyDecision(r: PunchRequestDTO): void {
    (async () => {
      const profile = await employeeMasterService.findProfile(r.empCode);
      if (!profile?.email) { console.log(`[punch] no email on profile ${r.empCode}; decision mail skipped`); return; }
      const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const what = r.punchType === 'IN' ? 'check-in' : 'check-out';
      const approved = r.status === 'APPROVED';
      const word = approved ? 'approved' : 'rejected';
      const colour = approved ? '#047857' : '#b91c1c';
      const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head>
<body style="font-family:Arial,sans-serif;background:#f8fafc;margin:0;padding:24px;color:#0f172a">
<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #cbd5e1;padding:20px;font-size:14px">
  <h2 style="margin:0 0 6px">Your ${what} was <span style="color:${colour}">${word}</span></h2>
  <p style="margin:0 0 14px;color:#475569">Hi ${esc(r.empName)}, your ${what} at <strong>${esc(r.requestedTime)}</strong> on ${esc(r.businessDate)} was ${word}${r.reviewedBy ? ` by ${esc(r.reviewedBy)}` : ''}.${approved ? ' It now counts in your attendance.' : ' It was not added to your attendance.'}</p>
  ${r.reviewComment ? `<p style="margin:0;padding:10px;background:#f1f5f9;border-radius:6px"><strong>Note:</strong> ${esc(r.reviewComment)}</p>` : ''}
</div></body></html>`;
      await emailService.sendMail(profile.email, `Your ${what} on ${r.businessDate} was ${word}`, html);
    })().catch((e) => console.error(`[punch] decision mail for ${r.empCode} failed: ${e?.message ?? e}`));
  }

  /**
   * Administrator reset: removes the web (ESS) check-in / check-out of one employee-day.
   * scope OUT = only the check-out(s); ALL = the check-in and the check-out (the whole day starts again).
   * Biometric machine punches are never deleted here (the next machine update would bring them back).
   */
  public async resetPunches(empCodeInput: string, businessDate: string, scope: 'OUT' | 'ALL'): Promise<{ deleted: number }> {
    requireDb();
    const empCode = normalizeEmpCode(empCodeInput);
    const filter: Record<string, unknown> = { employeeCode: empCode, entryDate: businessDate, origin: 'ESS_WEB' };
    if (scope === 'OUT') filter.machineFlag = 'OUT';
    const count = await AttendanceModel.countDocuments(filter);
    if (!count) throw ApiError.conflict(scope === 'OUT' ? 'There is no web check-out on that day to delete.' : 'There is no web check-in or check-out on that day to delete. Machine (biometric) punches cannot be deleted here.');
    const res = await AttendanceModel.deleteMany(filter);
    await attendanceDayService.recompute(empCode, businessDate);
    return { deleted: res.deletedCount ?? count };
  }

  // ------------------------------------------------------------------ shared steps

  private async pendingRequest(id: string) {
    if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Punch request not found.');
    const req = await PunchRequestModel.findById(id);
    if (!req) throw ApiError.notFound('Punch request not found.');
    if (req.status !== 'PENDING') throw ApiError.conflict(`This request was already ${req.status.toLowerCase()}.`);
    return req;
  }

  private toRequestDTO(r: any): PunchRequestDTO {
    const at = new Date(r.requestedAt);
    return {
      id: String(r._id), empCode: r.empCode, empName: r.empName, punchType: r.punchType, businessDate: r.businessDate,
      requestedAt: at.toISOString(), requestedTime: istTimeWithSecondsFromInstant(at), status: r.status,
      geofenceResult: r.geofenceResult, accuracy: r.accuracy ?? null,
      reviewedBy: r.reviewedBy ?? null, reviewedAt: r.reviewedAt ? new Date(r.reviewedAt).toISOString() : null, reviewComment: r.reviewComment ?? null,
    };
  }

  /** The location rule: a real rule, with an explicit admin override. */
  private async checkGeofence(profileSite: string | null, lat: number | undefined, lng: number | undefined, accuracy: number | undefined, override: boolean) {
    const policy = policyService.getSettings();
    const geo = await this.geofenceInfo();
    let siteId: string | null = profileSite;
    let geofenceResult: PunchResultDTO['geofenceResult'] = 'NOT_ENFORCED';
    if (policy.ess.geofenceMode === 'ENFORCE' && geo.configured) {
      if (lat === undefined || lng === undefined) {
        if (!override) throw ApiError.rule('Your location is required to punch. Please allow location access and try again.');
        geofenceResult = 'OVERRIDDEN';
      } else {
        if (accuracy !== undefined && accuracy > MAX_ACCURACY_M && !override) {
          throw ApiError.rule(`Location accuracy is too low (±${Math.round(accuracy)}m). Move to an open area and try again.`);
        }
        const match = matchSiteByGeo(geo.sites, lat, lng);
        if (match) { siteId = match.site.siteId; geofenceResult = 'INSIDE'; }
        else if (override) geofenceResult = 'OVERRIDDEN';
        else throw ApiError.rule('You are outside the allowed punch locations. Move to your office/unit, or ask an administrator.');
      }
    }
    return { siteId, geofenceResult };
  }

  /** IN or OUT from the day's raw punches (double-tap protected). */
  private decideAction(punches: any[], punchType: PunchType, now: Date): 'CHECKED_IN' | 'CHECKED_OUT' {
    const last = punches[punches.length - 1] as any;
    if (last && (now.getTime() - new Date(last.punchDateTime).getTime()) / 1000 < MIN_GAP_SECONDS) {
      throw ApiError.conflict(`A punch was just recorded at ${istTimeFromInstant(new Date(last.punchDateTime))}. Please wait a minute.`);
    }
    if (punchType === 'IN') {
      if (punches.length) throw ApiError.conflict(`Already checked in at ${istTimeFromInstant(new Date((punches[0] as any).punchDateTime))}.`);
      return 'CHECKED_IN';
    }
    if (punchType === 'OUT') {
      if (!punches.length) throw ApiError.conflict('You have not checked in today.');
      return 'CHECKED_OUT';
    }
    return punches.length ? 'CHECKED_OUT' : 'CHECKED_IN';
  }

  private async insertPunch(p: {
    empCode: string; name: string; siteId: string | null; action: 'CHECKED_IN' | 'CHECKED_OUT'; businessDate: string; now: Date;
    lat?: number; lng?: number; accuracy?: number; note?: string; geofenceResult: string; punchedBy: { id: string; name: string }; userAgent?: string; approvedBy?: string;
  }): Promise<void> {
    const entryDate = businessDateFromInstant(p.now);
    const entryTime = istTimeWithSecondsFromInstant(p.now);
    const sourceId = (p.siteId || 'unassigned').toLowerCase();
    const hash = createRawPunchHash({ origin: 'ESS_WEB', sourceId, employeeCode: p.empCode, entryDate, entryTime, machineId: `ESS:${p.action}` });

    // Raw punches are immutable facts: insert-only, idempotent on the hash.
    await AttendanceModel.updateOne(
      { vendorRecordHash: hash },
      {
        $setOnInsert: {
          sourceId, sourceName: 'ESS Web', siteId: p.siteId || undefined, employeeCode: p.empCode, vendorEmployeeCode: p.empCode,
          employeeName: p.name, punchDateTime: p.now, entryDate: p.businessDate, entryTime, machineId: 'ESS',
          machineFlag: p.action === 'CHECKED_IN' ? 'IN' : 'OUT', origin: 'ESS_WEB',
          latitude: p.lat, longitude: p.lng, accuracy: p.accuracy, syncedAt: p.now, vendorRecordHash: hash,
          meta: { note: p.note, geofence: p.geofenceResult, punchedBy: p.punchedBy.id, punchedByName: p.punchedBy.name, approvedBy: p.approvedBy, userAgent: p.userAgent },
        },
      },
      { upsert: true }
    );
  }
}

export const punchService = new PunchService();
