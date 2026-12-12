/**
 * Backfill: leave an admin marked straight on the attendance sheet before the "admin leave creates a request"
 * change has no leave request behind it, so the employee's leave balance ignores it.
 * This creates the missing APPLIED leave request for each such day.
 *
 *   npm run backfill:admin-leave            -> preview only: lists who and how many days, saves nothing
 *   npm run backfill:admin-leave -- --write -> saves the requests
 *
 * Attendance and payroll are never touched (the days already show as leave). Safe to re-run: a day that already
 * has its request is skipped. A day that overlaps another active leave/request, or whose id clashes with a
 * different request, is listed as "skipped" and left for a human to look at.
 */
import mongoose from 'mongoose';
import { ENV } from '../config/env.js';
import { AttendanceAdjustmentModel } from '../modules/attendance/attendanceAdjustment.model.js';
import { RequestModel } from '../modules/requests/requests.model.js';
import { LeaveOpeningModel } from '../modules/requests/leaveOpening.model.js';
import { requestsService } from '../modules/requests/requests.service.js';
import { LEAVE_TYPES, LeaveType, ACTIVE_STATUSES } from '../modules/requests/requests.types.js';

const WRITE = process.argv.includes('--write');
const ONLY = process.argv.find((a) => a.startsWith('--emp='))?.slice(6); // limit to one employee code

async function main() {
  await mongoose.connect(ENV.MONGODB_URI);
  const adjs: any[] = await AttendanceAdjustmentModel.find({
    kind: 'LEAVE', status: 'ACTIVE', requestId: { $regex: '^adj_hr_' }, ...(ONLY ? { employeeCode: ONLY } : {}),
  }).sort({ employeeCode: 1, businessDate: 1 }).lean();

  const existing: any[] = await RequestModel.find({ id: { $in: adjs.map((a) => a.requestId) } }).lean();
  const byId = new Map(existing.map((r) => [r.id, r]));

  type Row = { adj: any; leaveType: LeaveType; halfDay: boolean };
  const toCreate: Row[] = [];
  const skipped: { empCode: string; date: string; why: string }[] = [];
  let alreadyDone = 0;

  for (const a of adjs) {
    const have = byId.get(a.requestId);
    if (have) {
      if (have.empCode === a.employeeCode && have.date === a.businessDate) { alreadyDone++; continue; }
      skipped.push({ empCode: a.employeeCode, date: a.businessDate, why: `id ${a.requestId} already belongs to another request` });
      continue;
    }
    const overlap = await RequestModel.findOne({
      empCode: a.employeeCode, requestType: 'LEAVE', status: { $in: ACTIVE_STATUSES },
      date: { $lte: a.businessDate }, $or: [{ endDate: { $gte: a.businessDate } }, { endDate: null, date: a.businessDate }],
    }).lean();
    if (overlap) { skipped.push({ empCode: a.employeeCode, date: a.businessDate, why: `already covered by request ${(overlap as any).id}` }); continue; }

    const paid = a.paid !== false;
    const leaveType: LeaveType = !paid || a.leaveType === 'UNPAID_LEAVE' ? 'UNPAID_LEAVE'
      : (LEAVE_TYPES as readonly string[]).includes(a.leaveType) ? a.leaveType : 'CASUAL_LEAVE';
    toCreate.push({ adj: a, leaveType, halfDay: a.fraction === 0.5 });
  }

  // Per-employee impact on the paid-leave balance (unpaid never draws from it).
  const perEmp = new Map<string, Row[]>();
  for (const r of toCreate) perEmp.set(r.adj.employeeCode, [...(perEmp.get(r.adj.employeeCode) ?? []), r]);

  console.log(`\nAdmin-marked leave days found: ${adjs.length}`);
  console.log(`  already have a request: ${alreadyDone}`);
  console.log(`  to create:              ${toCreate.length}`);
  console.log(`  skipped (check by hand): ${skipped.length}\n`);

  const rows: Record<string, unknown>[] = [];
  for (const [empCode, list] of perEmp) {
    const years = [...new Set(list.map((r) => Number(r.adj.businessDate.slice(0, 4))))];
    for (const y of years) {
      const mine = list.filter((r) => Number(r.adj.businessDate.slice(0, 4)) === y);
      const opening = await LeaveOpeningModel.findOne({ empCode, year: y }).lean();
      const paidDays = mine.filter((r) => r.leaveType !== 'UNPAID_LEAVE');
      const counted = paidDays.filter((r) => !opening || r.adj.businessDate >= opening.fromDate);
      const sum = (l: Row[]) => l.reduce((s, r) => s + (r.halfDay ? 0.5 : 1), 0);
      const before = await requestsService.getLeaveBalance(empCode, y);
      rows.push({
        empCode, year: y, dates: mine.map((r) => r.adj.businessDate + (r.halfDay ? '(½)' : '')).join(', '),
        paidDays: sum(paidDays), deductedFromBalance: sum(counted),
        beforeLeft: before.available, afterLeft: Math.max(0, before.entitled - before.used - sum(counted)),
        note: opening && counted.length < paidDays.length ? `some days are before the opening date ${opening.fromDate}, not deducted` : '',
      });
    }
  }
  if (rows.length) console.table(rows);
  if (skipped.length) { console.log('Skipped:'); console.table(skipped); }

  if (!WRITE) { console.log('\nPreview only. Nothing saved. Add --write to save.'); await mongoose.disconnect(); return; }

  let made = 0;
  for (const r of toCreate) {
    await requestsService.recordAdminLeave({
      requestId: r.adj.requestId, empCode: r.adj.employeeCode, date: r.adj.businessDate, leaveType: r.leaveType,
      halfDay: r.halfDay, reason: r.adj.reason || 'Leave marked by admin', actor: r.adj.approvedBy || 'Admin',
    });
    made++;
  }
  console.log(`\nSaved ${made} leave request(s).`);
  await mongoose.disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
