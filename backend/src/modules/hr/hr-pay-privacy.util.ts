/**
 * Salary privacy for HR responses.
 *
 * Pay fields on an employee record are visible only to callers holding
 * `hr.payroll.view`. Everyone else (attendance, leave, production lookups,
 * general HR operators) receives the record with these fields removed.
 */
export const HR_PAYROLL_VIEW_PERMISSION = 'hr.payroll.view';
export const HR_PAYROLL_UPDATE_PERMISSION = 'hr.payroll.update';

/** Employee fields that reveal pay. */
export const HR_EMPLOYEE_PAY_FIELDS = ['monthlySalary', 'monthly_salary'] as const;

/** Employee-shaped relations that may be nested on a returned record. */
const NESTED_EMPLOYEE_KEYS = ['employee', 'manager'] as const;

/** Removes pay fields from one employee-shaped object (and its nested employees), in place. */
export function stripEmployeePay<T>(record: T): T {
  if (!record || typeof record !== 'object') return record;
  const target = record as Record<string, unknown>;
  for (const field of HR_EMPLOYEE_PAY_FIELDS) {
    if (field in target) delete target[field];
  }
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
