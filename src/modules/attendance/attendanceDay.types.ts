import { AttendanceOrigin, AttendanceStatus } from './attendanceStatus.js';
import { EmployeeCompany } from '../employees/employeeMaster.types.js';

/** One employee, one business date, one verdict. The contract every screen consumes. */
export interface AttendanceDayDTO {
  employeeCode: string;
  employeeName: string;
  businessDate: string;
  siteId: string | null;
  siteName: string | null;
  /** The company the employee is paid under (shown beside the location). Absent where it is not needed. */
  company?: EmployeeCompany;
  status: AttendanceStatus | null; // null only for future days
  statusLabel: string;
  firstIn: string | null;          // HH:mm IST
  lastOut: string | null;
  workMinutes: number;
  /** Total minutes out between punches (prayer, lunch...). Shown only: it does not change status or pay. */
  breakMinutes: number;
  /** Each break: when they went out and when they came back. Absent when there were none. */
  breaks?: { outAt: string; inAt: string; minutes: number }[];
  overtimeMinutes: number;
  isLate: boolean;
  lateMinutes: number;
  earlyCheckoutMinutes: number;
  isWeeklyOff: boolean;
  isHoliday: boolean;
  isPaidHoliday: boolean;
  holidayName: string | null;
  offDayWorkFraction: number;
  /** Weekly off worked right after consecutive absent days: counted as a normal day, no weekly-off pay. */
  offDayWorkAsNormalDay: boolean;
  /** Weekly off not paid: absent the working day before and after it (ColorMyles office). */
  unpaidOffDay: boolean;
  policyVersion: number;
  vendorStatus: string | null;
  origins: AttendanceOrigin[];
  sourceIds: string[];
  manualOverride: boolean;
  adjustmentId: string | null;
  requestId: string | null;
  inProgress: boolean;
}

export interface AttendanceSummary {
  totalRecords: number;
  presentCount: number;      // PRESENT + WFH + OD + MISSED_PUNCH
  halfDayCount: number;
  absentCount: number;       // ABSENT + LEAVE_UNPAID
  leaveCount: number;        // LEAVE_PAID
  offCount: number;          // WEEKLY_OFF + HOLIDAY
  missedPunchCount: number;
  totalWorkMinutes: number;
  avgWorkMinutes: number;
  totalOvertimeMinutes: number;
  lateArrivalsCount: number;
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface AttendanceDayListResponse {
  success: true;
  data: AttendanceDayDTO[];
  pagination: Pagination;
  summary: AttendanceSummary;
}

export interface TimesheetEmployee {
  employeeCode: string;
  employeeName: string;
  siteId: string | null;
  siteName: string | null;
  company: EmployeeCompany;
  days: Record<string, AttendanceDayDTO>;
  totals: {
    presentDays: number;
    halfDays: number;
    leaveDays: number;
    absentDays: number;
    offDays: number;
    missedPunchDays: number;
    workMinutes: number;
    /** Sum of the days' break minutes in the range. */
    breakMinutes: number;
    overtimeMinutes: number;
    lateDays: number;
  };
}
