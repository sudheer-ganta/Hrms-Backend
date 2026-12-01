import { Router } from 'express';
import { attendanceController as AttendanceController } from './attendance.controller.js';
import { access, requireOtp } from '../../middleware/auth.middleware.js';

const router = Router();

// EMPLOYEE_SELF: employees see only their own attendance; admins see everyone.
router.get('/days', ...access.EMPLOYEE_SELF, AttendanceController.getDays);
router.get('/calendar', ...access.EMPLOYEE_SELF, AttendanceController.getCalendar);
router.get('/punch/today', ...access.EMPLOYEE_SELF, AttendanceController.getTodayPunchStatus);
router.post('/punch', ...access.EMPLOYEE_SELF, AttendanceController.recordPunch);

// HR_OR_ABOVE: timesheet, raw swipes, stats, recompute, manual day adjustments
router.get('/punch-requests', ...access.HR_OR_ABOVE, AttendanceController.listPunchRequests);
router.post('/punch-requests/:id/approve', ...access.HR_OR_ABOVE, requireOtp, AttendanceController.approvePunchRequest);
router.post('/punch-requests/:id/reject', ...access.HR_OR_ABOVE, requireOtp, AttendanceController.rejectPunchRequest);
router.post('/punches/reset', ...access.HR_OR_ABOVE, requireOtp, AttendanceController.resetPunches);
router.get('/raw-swipes', ...access.HR_OR_ABOVE, AttendanceController.getRawPunches);
router.get('/timesheet', ...access.HR_OR_ABOVE, AttendanceController.getTimesheet);
router.get('/stats', ...access.HR_OR_ABOVE, AttendanceController.getDashboardStats);
router.get('/stats/employees', ...access.HR_OR_ABOVE, AttendanceController.getDashboardEmployees);
router.post('/recompute', ...access.HR_OR_ABOVE, AttendanceController.recompute);
router.get('/adjustments', ...access.HR_OR_ABOVE, AttendanceController.listAdjustments);
router.post('/adjust', ...access.HR_OR_ABOVE, requireOtp, AttendanceController.adjustDay);
router.post('/adjust/revoke', ...access.HR_OR_ABOVE, requireOtp, AttendanceController.revokeAdjustment);
router.post('/adjust/:id/revoke', ...access.HR_OR_ABOVE, requireOtp, AttendanceController.revokeAdjustment);

export default router;

