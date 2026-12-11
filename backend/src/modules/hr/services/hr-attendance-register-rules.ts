import type { SelectQueryBuilder } from 'typeorm';
import { HrAttendance } from '../entities/hr-attendance.entity';
import { HrShift } from '../entities/hr-shift.entity';

/** Keep the recorded shift for historical attendance. Use the dated roster when it was omitted. */
export function joinAttendanceRegisterShift(qb: SelectQueryBuilder<HrAttendance>): void {
  qb.leftJoin(HrShift, 's', 's.companyId = a.companyId AND s.id = COALESCE(a.shiftId, (' +
    'SELECT r.shift_id FROM hr_shift_roster r ' +
    "WHERE r.company_id = a.companyId AND r.employee_id = a.employeeId AND r.roster_date = a.attendanceDate " +
    "AND r.is_active = true AND r.assignment_status = 'ASSIGNED' " +
    'ORDER BY r.updated_at DESC, r.id DESC LIMIT 1))');
}

// Use the register's UTC clock basis. A dated timestamp also covers overnight shifts.
export const attendanceDelayMinutesSql =
  '(EXTRACT(EPOCH FROM ((a.checkIn AT TIME ZONE \'UTC\') - (a.attendanceDate + s."start_time"))) / 60)';

export function attendanceIsLateSql(companyGraceMinutes: number): string {
  const fallback = Math.max(0, Math.floor(Number(companyGraceMinutes) || 0));
  // Some schemas only have the company setting. A missing row key is SQL NULL.
  const shiftGrace = "to_jsonb(s)->>'grace_minutes'";
  return "a.status = 'PRESENT' AND a.checkIn IS NOT NULL AND s.startTime IS NOT NULL AND " +
    attendanceDelayMinutesSql + ' > COALESCE(CASE WHEN (' + shiftGrace +
    ") ~ '^[0-9]{1,4}$' THEN (" + shiftGrace + ')::int END, ' + fallback + ')';
}
