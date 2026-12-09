/**
 * Pure payroll / attendance rule helpers (no I/O). All money is PKR rounded
 * to 2 decimals; inputs from numeric columns arrive as strings.
 */
export const HR_PAY_TYPES = ['MONTHLY', 'DAILY', 'PIECE_RATE'] as const;
export type HrPayType = (typeof HR_PAY_TYPES)[number];

export const HR_ADVANCE_TYPES = ['ADVANCE', 'LOAN'] as const;
export const HR_DEDUCTION_STATUSES = ['ACTIVE', 'PAUSED'] as const;

export interface HrPayrollRules {
  lateGraceMinutes: number;
  halfDayMinutes: number;
  absentMinutes: number;
  overtimeMultiplier: number;
  monthlyWorkingDays: number;
  standardDailyHours: number;
  currency: string;
}

/** Defaults used until a company saves its own rules. */
export const DEFAULT_HR_PAYROLL_RULES: HrPayrollRules = {
  lateGraceMinutes: 10,
  halfDayMinutes: 360,
  absentMinutes: 120,
  overtimeMultiplier: 2,
  monthlyWorkingDays: 26,
  standardDailyHours: 8,
  currency: 'PKR',
};

export function round2(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function toNumberOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Hourly basis (PKR) for overtime:
 *  - MONTHLY:    base_rate (or legacy monthly_salary) / working days / daily hours
 *  - DAILY:      base_rate / daily hours (shift hours when known)
 *  - PIECE_RATE: no time basis -> null (overtime amount is not derived)
 */
export function hourlyRateFor(
  employee: { payType?: string | null; baseRate?: unknown; monthlySalary?: unknown },
  rules: HrPayrollRules,
  shiftHours?: number | null,
): number | null {
  const payType = (employee.payType || 'MONTHLY').toUpperCase();
  const dailyHours = shiftHours && shiftHours > 0 ? shiftHours : rules.standardDailyHours;
  if (!dailyHours || dailyHours <= 0) return null;
  if (payType === 'MONTHLY') {
    const monthly = toNumberOrNull(employee.baseRate) ?? toNumberOrNull(employee.monthlySalary);
    if (monthly === null || monthly <= 0 || rules.monthlyWorkingDays <= 0) return null;
    return round2(monthly / rules.monthlyWorkingDays / dailyHours);
  }
  if (payType === 'DAILY') {
    const daily = toNumberOrNull(employee.baseRate);
    if (daily === null || daily <= 0) return null;
    return round2(daily / dailyHours);
  }
  return null;
}

/** hours x hourly rate x multiplier, rounded to 2 decimals (null when no rate). */
export function overtimeAmount(hours: unknown, hourlyRate: number | null, multiplier: number): number | null {
  const h = toNumberOrNull(hours);
  if (hourlyRate === null || h === null || h <= 0) return null;
  return round2(h * hourlyRate * multiplier);
}

/**
 * Rule-based classification of a PRESENT day from worked minutes
 * (check-in to check-out). Returns null when the stored status stands.
 */
export function classifyWorkedDay(
  status: string,
  workedMinutes: number | null,
  rules: Pick<HrPayrollRules, 'halfDayMinutes' | 'absentMinutes'>,
): 'ABSENT' | 'HALF_DAY' | null {
  if (status !== 'PRESENT' || workedMinutes === null) return null;
  if (workedMinutes < rules.absentMinutes) return 'ABSENT';
  if (workedMinutes < rules.halfDayMinutes) return 'HALF_DAY';
  return null;
}
