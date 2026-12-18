import { Response } from 'express';
import { AuthRequest } from '../../middleware/auth.middleware.js';
import { attendanceService, parseCompany, DASHBOARD_LIST_CATEGORIES, DashboardListCategory } from './attendance.service.js';
import { attendanceDayService } from './attendanceDay.service.js';
import { AttendanceAdjustmentModel } from './attendanceAdjustment.model.js';
import { punchService } from './punch.service.js';
import { PUNCH_REQUEST_STATUSES } from './punchRequest.model.js';
import { auditService } from '../audit/audit.service.js';
import { ATTENDANCE_STATUSES, AttendanceStatus } from './attendanceStatus.js';
import { payrollRunService } from '../payroll/payrollRun.service.js';
import { handle, ApiError } from '../../utils/apiError.js';
import { dateRange, optionalDate, optionalEnum, optionalMonth, optionalTime, pagination, requireDate, requireEnum, requireNonEmptyString, requireObject, safeSort, asString } from '../../utils/validate.js';
import { isValidEmpCode, normalizeEmpCode } from '../../utils/empCode.js';
import { daysInMonth, istMonth, monthsInRange, addDays } from '../../utils/istTime.js';
import { employeeMasterService } from '../employees/employeeMaster.service.js';
import { policyService } from '../settings/policy.service.js';
import { istToday } from '../../utils/istTime.js';
import { AttendanceDayDTO } from './attendanceDay.types.js';
import { requestsService } from '../requests/requests.service.js';
import { LEAVE_TYPES, LeaveType } from '../requests/requests.types.js';


const parseEmp = (v: unknown): string | undefined => {
  if (v === undefined || v === '') return undefined;
  if (!isValidEmpCode(v)) throw ApiError.validation('Invalid employee code.', [{ field: 'employeeCode', issue: 'Invalid' }]);
  return normalizeEmpCode(v);
};

export class AttendanceController {
  /** GET /attendance/raw-swipes: immutable raw punches (admin). */
  public getRawPunches = handle(async (req: AuthRequest, res: Response) => {
    const { from, to } = dateRange(req.query.fromDate, req.query.toDate);
    const { page, limit } = pagination(req.query.page, req.query.limit);
    const origin = optionalEnum(req.query.origin, ['DEVICE', 'ESS_WEB'] as const, 'origin');
    const result = await attendanceService.getRawPunches({
      sourceId: asString(req.query.sourceId), fromDate: from, toDate: to, employeeCode: parseEmp(req.query.employeeCode),
      search: asString(req.query.search)?.slice(0, 80), machineId: asString(req.query.machineId), origin, page, limit,
      sortBy: safeSort(req.query.sortBy, ['punchDateTime', 'entryDate', 'employeeCode'], 'punchDateTime'),
      sortOrder: req.query.sortOrder === 'asc' ? 'asc' : 'desc',
    });
    res.json({ success: true, data: result.data, pagination: result.pagination });
  });

  /** GET /attendance/days: one resolved row per employee per business date. */
  public getDays = handle(async (req: AuthRequest, res: Response) => {
    const { from, to } = dateRange(req.query.fromDate, req.query.toDate);
    const { page, limit } = pagination(req.query.page, req.query.limit);
    const status = optionalEnum<AttendanceStatus>(req.query.status, ATTENDANCE_STATUSES, 'status');
    const rows = await attendanceDayService.listResolved({
      fromDate: from, toDate: to, employeeCode: parseEmp(req.query.employeeCode),
      siteId: asString(req.query.siteId ?? req.query.sourceId), search: asString(req.query.search)?.slice(0, 80),
      company: parseCompany(req.query.company),
    });
    const filtered = status ? rows.filter((r) => r.status === status) : rows;
    // Summary describes exactly the rows that matched the filters (never wider than the caller's scope).
    const summary = attendanceDayService.summarize(filtered);
    const total = filtered.length;
    res.json({
      success: true,
      data: filtered.slice((page - 1) * limit, page * limit),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
      summary,
    });
  });

  /** GET /attendance/calendar?month=YYYY-MM&employeeCode=: every date of the month resolved (incl. offs/absences). */
  public getCalendar = handle(async (req: AuthRequest, res: Response) => {
    const month = optionalMonth(req.query.month) ?? istMonth();
    const code = parseEmp(req.query.employeeCode ?? req.query.empCode);
    if (!code) throw ApiError.validation('employeeCode is required.', [{ field: 'employeeCode', issue: 'Required' }]);
    const dates = daysInMonth(month);
    const out: AttendanceDayDTO[] = await attendanceDayService.calendar(code, dates[0], dates[dates.length - 1]);
    res.json({ success: true, data: { month, employeeCode: code, days: out } });
  });

  /**
   * GET /attendance/adjustments: every manual change to a day's attendance (absent -> on duty, work from home, leave,
   * fixed punch), newest first: who made it, for whom, which day, the reason, and whether it was undone later.
   */
  public listAdjustments = handle(async (req: AuthRequest, res: Response) => {
    const { page, limit } = pagination(req.query.page, req.query.limit);
    const code = parseEmp(req.query.employeeCode);
    const status = optionalEnum(req.query.status, ['ACTIVE', 'REVOKED'] as const, 'status');
    const kind = optionalEnum(req.query.kind, ['WORK_FROM_HOME', 'MISSED_PUNCH', 'LEAVE', 'ON_DUTY', 'UNPAID_OFF'] as const, 'kind');
    const q: Record<string, unknown> = {};
    if (code) q.employeeCode = code;
    if (status) q.status = status;
    if (kind) q.kind = kind;
    const [rows, total, profiles] = await Promise.all([
      AttendanceAdjustmentModel.find(q).sort({ approvedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      AttendanceAdjustmentModel.countDocuments(q),
      employeeMasterService.getAllProfiles(),
    ]);
    const nameOf = new Map(profiles.map((p) => [p.empCode, p.name]));
    res.json({
      success: true,
      data: (rows as any[]).map((a) => ({
        id: String(a._id), employeeCode: a.employeeCode, employeeName: nameOf.get(a.employeeCode) ?? null, businessDate: a.businessDate,
        kind: a.kind, status: a.status, reason: a.reason ?? null, paid: a.paid !== false, fraction: a.fraction ?? 1, leaveType: a.leaveType ?? null,
        inTime: a.inTime ?? null, outTime: a.outTime ?? null,
        approvedBy: a.approvedBy, approvedAt: a.approvedAt,
        revokedBy: a.revokedBy ?? null, revokedAt: a.revokedAt ?? null, revokeReason: a.revokeReason ?? null,
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
    });
  });

  /** GET /attendance/timesheet (admin): one row per employee. */
  public getTimesheet = handle(async (req: AuthRequest, res: Response) => {
    const { from, to } = dateRange(req.query.fromDate, req.query.toDate, 62);
    const today = istToday();
    const result = await attendanceDayService.timesheet({
      fromDate: from ?? to ?? today, toDate: to ?? from ?? today,
      siteId: asString(req.query.siteId ?? req.query.sourceId), search: asString(req.query.search)?.slice(0, 80),
      company: parseCompany(req.query.company),
    });
    res.json({ success: true, data: result });
  });

  public getDashboardStats = handle(async (req: AuthRequest, res: Response) => {
    const date = optionalDate(req.query.date, 'date');
    res.json({ success: true, data: await attendanceService.getDashboardStats(date, asString(req.query.siteId ?? req.query.sourceId), parseCompany(req.query.company)) });
  });

  /** GET /attendance/stats/employees?date&siteId&category=all|present|absent|flags: the people behind a dashboard card. */
  public getDashboardEmployees = handle(async (req: AuthRequest, res: Response) => {
    const date = optionalDate(req.query.date, 'date');
    const category = optionalEnum<DashboardListCategory>(req.query.category, DASHBOARD_LIST_CATEGORIES, 'category') ?? 'all';
    res.json({ success: true, data: await attendanceService.getDashboardEmployees(date, asString(req.query.siteId ?? req.query.sourceId), category, parseCompany(req.query.company)) });
  });

  public getTodayPunchStatus = handle(async (req: AuthRequest, res: Response) => {
    const code = req.user!.role === 'EMPLOYEE' ? req.user!.empCode : parseEmp(req.query.empCode);
    if (!code) throw ApiError.validation('Employee code is required.', [{ field: 'empCode', issue: 'Required' }]);
    res.json({ success: true, data: await punchService.getTodayStatus(code) });
  });

  public recordPunch = handle(async (req: AuthRequest, res: Response) => {
    const u = req.user!;
    const input = { ...requireObject(req.body ?? {}), userAgent: req.headers['user-agent'] };
    const actor = { id: u.id, role: u.role, empCode: u.empCode, name: u.name };
    // Super Admin / Founder punch directly. Everyone else (employees, HR) sends a request that an administrator approves.
    const isAdmin = u.role === 'SUPER_ADMIN' || u.role === 'FOUNDER';
    const result = isAdmin ? await punchService.recordPunch(input, actor) : await punchService.requestPunch(input, actor);
    res.json({ success: true, data: result });
  });

  /** GET /attendance/punch-requests?status=PENDING (admin): check-ins / check-outs waiting for approval. */
  public listPunchRequests = handle(async (req: AuthRequest, res: Response) => {
    const status = optionalEnum(req.query.status, PUNCH_REQUEST_STATUSES, 'status');
    res.json({ success: true, data: await punchService.listRequests({ status, empCode: parseEmp(req.query.employeeCode) }) });
  });

  public approvePunchRequest = handle(async (req: AuthRequest, res: Response) => {
    const body = typeof req.body === 'object' && req.body ? req.body : {};
    const data = await punchService.approveRequest(asString(req.params.id) ?? '', { name: req.user?.name || req.user?.email || 'Admin' }, asString(body.comment)?.slice(0, 300));
    res.json({ success: true, data, message: `${data.empName}'s ${data.punchType === 'IN' ? 'check-in' : 'check-out'} was approved.` });
  });

  public rejectPunchRequest = handle(async (req: AuthRequest, res: Response) => {
    const body = typeof req.body === 'object' && req.body ? req.body : {};
    const data = await punchService.rejectRequest(asString(req.params.id) ?? '', { name: req.user?.name || req.user?.email || 'Admin' }, asString(body.comment)?.slice(0, 300));
    res.json({ success: true, data, message: `${data.empName}'s ${data.punchType === 'IN' ? 'check-in' : 'check-out'} was rejected.` });
  });

  /** POST /attendance/punches/reset: delete the web check-out, or the check-in and check-out, of one employee-day (admin). */
  public resetPunches = handle(async (req: AuthRequest, res: Response) => {
    const body = requireObject(req.body);
    const code = parseEmp(body.employeeCode);
    if (!code) throw ApiError.validation('employeeCode is required.', [{ field: 'employeeCode', issue: 'Required' }]);
    const date = requireDate(body.businessDate, 'businessDate');
    const scope = requireEnum(body.scope, ['OUT', 'ALL'] as const, 'scope');
    const reason = requireNonEmptyString(body.reason, 'reason', 300);
    await payrollRunService.assertDatesOpen([date], 'Deleting punches');
    const result = await punchService.resetPunches(code, date, scope, req.user?.name || req.user?.email);
    await auditService.record({
      action: 'ACTION', entity: 'attendance_records', entityLabel: `${code} ${date}`,
      summary: `Deleted ${scope === 'OUT' ? 'the check-out' : 'the check-in and check-out'} of ${code} on ${date}: ${reason.trim()}`,
    });
    res.json({ success: true, data: result, message: `Deleted ${result.deleted} punch${result.deleted === 1 ? '' : 'es'} for ${date}.` });
  });

  /**
   * POST /attendance/recompute: the ONLY way to re-derive stored attendance days (admin).
   * Reading attendance never writes. Closed payroll months are refused.
   */
  public recompute = handle(async (req: AuthRequest, res: Response) => {
    const body = requireObject(req.body);
    const from = requireDate(body.fromDate, 'fromDate');
    const to = requireDate(body.toDate, 'toDate');
    const { from: f, to: t } = dateRange(from, to, 62);
    await payrollRunService.assertDatesOpen([f!, t!], 'Recomputing attendance');
    const code = parseEmp(body.employeeCode);
    const codes = code ? [code] : (await employeeMasterService.getAllProfiles()).map((p) => p.empCode);
    const keys = [] as { employeeCode: string; businessDate: string }[];
    for (let d = f!; d <= t!; d = addDays(d, 1)) for (const c of codes) keys.push({ employeeCode: c, businessDate: d });
    const n = await attendanceDayService.recomputeMany(keys);
    res.json({ success: true, data: { recomputed: n, months: monthsInRange(f!, t!) } });
  });

  /**
   * POST /attendance/adjust: Direct HR manual adjustment for an employee-day (e.g. ABSENT -> WFH).
   * Fully audited with reason, changedBy, and timestamp.
   */
  public adjustDay = handle(async (req: AuthRequest, res: Response) => {
    const body = requireObject(req.body);
    const code = parseEmp(body.employeeCode);
    if (!code) throw ApiError.validation('employeeCode is required.', [{ field: 'employeeCode', issue: 'Required' }]);
    const date = requireDate(body.businessDate, 'businessDate');
    const kind = requireEnum(body.kind, ['WORK_FROM_HOME', 'MISSED_PUNCH', 'LEAVE', 'ON_DUTY', 'UNPAID_OFF'] as const, 'kind');
    const reason = requireNonEmptyString(body.reason, 'reason', 500);

    await payrollRunService.assertDatesOpen([date], 'Creating attendance adjustment');

    // "Cancel pay": only a weekly off / holiday that nobody worked can be made unpaid.
    if (kind === 'UNPAID_OFF') {
      const cur = (await attendanceDayService.resolveOne(code, date)).day;
      if (!(cur.isWeeklyOff || cur.isHoliday)) throw ApiError.rule('Pay can be cancelled only on a weekly off or a holiday.');
      if (cur.offDayWorkFraction > 0) throw ApiError.rule('The employee worked on this day, so its pay cannot be cancelled.');
    }

    const requestId = `adj_hr_${Date.now()}_${code}`;
    const approvedBy = req.user?.name || req.user?.email || 'HR';
    const approvedAt = new Date();

    // Leave: unpaid if asked, otherwise a paid type (casual by default) that draws from the employee's balance.
    let leaveType: string | undefined = typeof body.leaveType === 'string' ? body.leaveType : undefined;
    let paid = body.paid !== false;
    if (kind === 'LEAVE') {
      leaveType = paid ? (body.leaveType ? requireEnum(body.leaveType, LEAVE_TYPES, 'leaveType') : 'CASUAL_LEAVE') : 'UNPAID_LEAVE';
      if (leaveType === 'UNPAID_LEAVE') paid = false;
    }
    const fraction = body.fraction === 0.5 ? 0.5 : 1;

    // Revoke any existing active adjustment for this employee-day (and the leave request behind it, if admin-made)
    const superseded = await AttendanceAdjustmentModel.find({ employeeCode: code, businessDate: date, status: 'ACTIVE' }).lean();
    await AttendanceAdjustmentModel.updateMany(
      { employeeCode: code, businessDate: date, status: 'ACTIVE' },
      { $set: { status: 'REVOKED', revokedBy: approvedBy, revokedAt: approvedAt, revokeReason: 'Superseded by new adjustment' } }
    );
    await requestsService.voidAdminLeaves(superseded.map((s: any) => String(s.requestId)), approvedBy, 'Superseded by new adjustment');

    // Same rule as when the employee applies: paid leave while they have balance, unpaid once it runs out.
    let leaveNote = '';
    if (kind === 'LEAVE' && paid) {
      const bal = await requestsService.getLeaveBalance(code, Number(date.slice(0, 4)));
      if (bal.available < fraction) {
        leaveType = 'UNPAID_LEAVE';
        paid = false;
        leaveNote = ` No leave balance left (${bal.available} day(s)), so it is unpaid leave.`;
      } else {
        leaveNote = ` Paid leave, ${bal.available - fraction} day(s) left.`;
      }
    }

    if (kind === 'LEAVE') {
      await requestsService.recordAdminLeave({ requestId, empCode: code, date, leaveType: leaveType as LeaveType, halfDay: fraction === 0.5, reason: reason.trim(), actor: approvedBy });
    }

    await AttendanceAdjustmentModel.create({
      employeeCode: code,
      businessDate: date,
      kind,
      requestId,
      inTime: optionalTime(body.inTime, 'inTime'),
      outTime: optionalTime(body.outTime, 'outTime'),
      leaveType,
      paid,
      fraction,
      status: 'ACTIVE',
      reason: reason.trim(),
      approvedBy,
      approvedAt,
    });

    await attendanceDayService.recompute(code, date);
    const resolved = await attendanceDayService.resolveOne(code, date);
    res.json({ success: true, data: resolved.day, message: `Day ${date} adjusted to ${kind}.${leaveNote}` });
  });

  /**
   * POST /attendance/adjust/:id/revoke or POST /attendance/adjust/revoke: Revokes a manual adjustment and restores the automatic resolver result.
   */
  public revokeAdjustment = handle(async (req: AuthRequest, res: Response) => {
    const id = asString(req.params.id);
    const body = typeof req.body === 'object' && req.body ? req.body : {};
    const code = parseEmp(body.employeeCode);
    const date = optionalDate(body.businessDate, 'businessDate');
    const reason = asString(body.reason) || 'Revoked by HR';
    const revokedBy = req.user?.name || req.user?.email || 'HR';
    const revokedAt = new Date();

    if (id && id !== 'revoke') {
      const adj = await AttendanceAdjustmentModel.findById(id);
      if (!adj) throw ApiError.notFound('Adjustment not found.');
      if (adj.status === 'REVOKED') throw ApiError.conflict('Adjustment is already revoked.');

      await payrollRunService.assertDatesOpen([adj.businessDate], 'Revoking attendance adjustment');

      adj.status = 'REVOKED';
      adj.revokedBy = revokedBy;
      adj.revokedAt = revokedAt;
      adj.revokeReason = reason.trim();
      await adj.save();
      await requestsService.voidAdminLeaves([adj.requestId], revokedBy, reason.trim());

      await attendanceDayService.recompute(adj.employeeCode, adj.businessDate);
      const resolved = await attendanceDayService.resolveOne(adj.employeeCode, adj.businessDate);
      return res.json({ success: true, data: resolved.day, message: `Adjustment revoked for ${adj.businessDate}.` });
    }

    if (code && date) {
      await payrollRunService.assertDatesOpen([date], 'Revoking attendance adjustment');
      const active = await AttendanceAdjustmentModel.find({ employeeCode: code, businessDate: date, status: 'ACTIVE' }).lean();
      await AttendanceAdjustmentModel.updateMany(
        { employeeCode: code, businessDate: date, status: 'ACTIVE' },
        { $set: { status: 'REVOKED', revokedBy, revokedAt, revokeReason: reason.trim() } }
      );
      await requestsService.voidAdminLeaves(active.map((s: any) => String(s.requestId)), revokedBy, reason.trim());
      await attendanceDayService.recompute(code, date);
      const resolved = await attendanceDayService.resolveOne(code, date);
      return res.json({ success: true, data: resolved.day, message: `Adjustment revoked for ${date}.` });
    }

    throw ApiError.validation('Either adjustment ID or employeeCode + businessDate is required.', [{ field: 'id', issue: 'Required' }]);
  });
}

export const attendanceController = new AttendanceController();

