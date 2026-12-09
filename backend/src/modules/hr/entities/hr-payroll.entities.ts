import { Entity, Column, ManyToOne, JoinColumn } from 'typeorm';
import { BaseEntity } from '../../../common/base.entity';
import { HrEmployee } from './hr-employee.entity';

/**
 * Company-scoped allowance master (House Rent, Conveyance, Medical, ...).
 * Read: hr.payroll.view; write: hr.payroll.update.
 */
@Entity('hr_allowance_types')
export class HrAllowanceType extends BaseEntity {
  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  @Column({ type: 'varchar', length: 30 })
  code: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  /** PKR amount suggested when the allowance is assigned to an employee. */
  @Column({ name: 'default_amount', type: 'numeric', precision: 19, scale: 2, default: 0 })
  defaultAmount: string | number;

  @Column({ name: 'is_taxable', type: 'boolean', default: false })
  isTaxable: boolean;

  @Column({ type: 'varchar', length: 20, default: 'ACTIVE' })
  status: string;
}

/** A monthly allowance (PKR) assigned to one employee. One active row per (employee, type). */
@Entity('hr_employee_allowances')
export class HrEmployeeAllowance extends BaseEntity {
  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId: string;

  @ManyToOne(() => HrEmployee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee: HrEmployee;

  @Column({ name: 'allowance_type_id', type: 'uuid' })
  allowanceTypeId: string;

  @ManyToOne(() => HrAllowanceType, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'allowance_type_id' })
  allowanceType: HrAllowanceType;

  @Column({ type: 'numeric', precision: 19, scale: 2 })
  amount: string | number;

  @Column({ name: 'effective_from', type: 'date', nullable: true })
  effectiveFrom: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  remarks: string | null;
}

/**
 * Attendance and overtime rules for one company.
 *  - late_grace_minutes: check-in up to this many minutes after shift start is not late.
 *  - half_day_minutes:   a PRESENT day with fewer worked minutes counts as a half day.
 *  - absent_minutes:     a PRESENT day with fewer worked minutes counts as absent.
 *  - overtime_multiplier: overtime pay = hours x hourly rate x multiplier (PKR).
 *  - monthly_working_days / standard_daily_hours: hourly basis for salaried and daily staff.
 */
@Entity('hr_payroll_settings')
export class HrPayrollSettings extends BaseEntity {
  @Column({ name: 'company_id', type: 'uuid', unique: true })
  companyId: string;

  @Column({ name: 'late_grace_minutes', type: 'int', default: 10 })
  lateGraceMinutes: number;

  @Column({ name: 'half_day_minutes', type: 'int', default: 360 })
  halfDayMinutes: number;

  @Column({ name: 'absent_minutes', type: 'int', default: 120 })
  absentMinutes: number;

  @Column({ name: 'overtime_multiplier', type: 'numeric', precision: 5, scale: 2, default: 2 })
  overtimeMultiplier: string | number;

  @Column({ name: 'monthly_working_days', type: 'int', default: 26 })
  monthlyWorkingDays: number;

  @Column({ name: 'standard_daily_hours', type: 'numeric', precision: 5, scale: 2, default: 8 })
  standardDailyHours: string | number;

  @Column({ type: 'varchar', length: 3, default: 'PKR' })
  currency: string;
}
