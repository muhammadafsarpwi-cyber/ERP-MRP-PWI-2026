/**
 * Salary privacy for HR responses.
 *
 * Pay, bank and statutory fields on an employee record are visible only to
 * callers holding `hr.payroll.view`. Everyone else (attendance, leave,
 * production lookups, general HR operators) receives the record with these
 * fields removed, and pay-related history entries are hidden.
 */
export const HR_PAYROLL_VIEW_PERMISSION = 'hr.payroll.view';
export const HR_PAYROLL_UPDATE_PERMISSION = 'hr.payroll.update';

/** Employee fields that reveal pay, bank or statutory details. */
export const HR_EMPLOYEE_PAY_FIELDS = [
  'monthlySalary', 'monthly_salary',
  'payType', 'pay_type',
  'baseRate', 'base_rate',
  'bankName', 'bank_name',
  'bankAccountNo', 'bank_account_no',
  'eobiEnabled', 'eobi_enabled', 'eobiNo', 'eobi_no',
  'sessiEnabled', 'sessi_enabled', 'sessiNo', 'sessi_no',
] as const;

/** Employee history change types whose values reveal pay. */
export const HR_PAY_HISTORY_TYPES = new Set([
  'SALARY_CHANGE', 'CURRENCY_CHANGE', 'PAY_TYPE_CHANGE', 'BANK_ACCOUNT_CHANGE', 'ALLOWANCE_CHANGE',
]);

/** Employee-shaped relations that may be nested on a returned record. */
const NESTED_EMPLOYEE_KEYS = ['employee', 'manager'] as const;

/** Drops pay-related entries from an employee history list. */
export function filterPayHistory<T extends { changeType?: string | null }>(rows: T[]): T[] {
  return Array.isArray(rows) ? rows.filter((h) => !HR_PAY_HISTORY_TYPES.has(String(h?.changeType ?? ''))) : rows;
}

/** Removes pay fields from one employee-shaped object (and its nested employees), in place. */
export function stripEmployeePay<T>(record: T): T {
  if (!record || typeof record !== 'object') return record;
  const target = record as Record<string, unknown>;
  for (const field of HR_EMPLOYEE_PAY_FIELDS) {
    if (field in target) delete target[field];
  }
  if (Array.isArray(target.histories)) target.histories = filterPayHistory(target.histories as any[]);
  for (const key of NESTED_EMPLOYEE_KEYS) {
    const nested = target[key];
    if (nested && typeof nested === 'object') stripEmployeePay(nested);
  }
  return record;
}

/** Removes pay fields from every row of a list, in place. */
export function stripEmployeePayRows<T>(rows: T[]): T[] {
  if (Array.isArray(rows)) rows.forEach((row) => stripEmployeePay(row));
  return rows;
}

/** Removes the `pay` block (rate / amounts) from overtime records, in place. */
export function stripOvertimePay<T>(data: T): T {
  if (!data || typeof data !== 'object') return data;
  const target = data as Record<string, unknown>;
  if ('pay' in target) delete target.pay;
  if (Array.isArray(target.records)) (target.records as Array<Record<string, unknown>>).forEach((r) => { if (r) delete r.pay; });
  if (target.summary && typeof target.summary === 'object') {
    delete (target.summary as Record<string, unknown>).totalApprovedAmount;
  }
  return data;
}
