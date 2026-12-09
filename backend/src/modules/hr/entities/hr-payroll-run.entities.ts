import { Entity, Column } from 'typeorm';
import { BaseEntity } from '../../../common/base.entity';

/**
 * A monthly payroll run for one division (null = employees without a
 * division). Lifecycle: DRAFT -> APPROVED -> POSTED. Lines can change only
 * while DRAFT; POSTED is final and carries the GL journal id.
 */
@Entity('payroll_runs')
export class HrPayrollRun extends BaseEntity {
  @Column({ name: 'company_id', type: 'uuid' }) companyId: string;
  @Column({ name: 'division_id', type: 'uuid', nullable: true }) divisionId: string | null;
  @Column({ name: 'run_no', type: 'varchar', length: 30 }) runNo: string;
  @Column({ type: 'int' }) year: number;
  @Column({ type: 'int' }) month: number;
  @Column({ name: 'period_start', type: 'date' }) periodStart: string;
  @Column({ name: 'period_end', type: 'date' }) periodEnd: string;
  @Column({ type: 'varchar', length: 20, default: 'DRAFT' }) status: string;
  @Column({ type: 'varchar', length: 3, default: 'PKR' }) currency: string;
  @Column({ name: 'employee_count', type: 'int', default: 0 }) employeeCount: number;
  @Column({ name: 'total_basic', type: 'numeric', precision: 19, scale: 2, default: 0 }) totalBasic: string | number;
  @Column({ name: 'total_allowances', type: 'numeric', precision: 19, scale: 2, default: 0 }) totalAllowances: string | number;
  @Column({ name: 'total_overtime', type: 'numeric', precision: 19, scale: 2, default: 0 }) totalOvertime: string | number;
  @Column({ name: 'total_other_earnings', type: 'numeric', precision: 19, scale: 2, default: 0 }) totalOtherEarnings: string | number;
  @Column({ name: 'total_gross', type: 'numeric', precision: 19, scale: 2, default: 0 }) totalGross: string | number;
  @Column({ name: 'total_advance_deductions', type: 'numeric', precision: 19, scale: 2, default: 0 }) totalAdvanceDeductions: string | number;
  @Column({ name: 'total_other_deductions', type: 'numeric', precision: 19, scale: 2, default: 0 }) totalOtherDeductions: string | number;
  @Column({ name: 'total_net', type: 'numeric', precision: 19, scale: 2, default: 0 }) totalNet: string | number;
  @Column({ type: 'text', nullable: true }) remarks: string | null;
  @Column({ name: 'calculated_at', type: 'timestamptz', nullable: true }) calculatedAt: Date | null;
  @Column({ name: 'approved_by', type: 'uuid', nullable: true }) approvedBy: string | null;
  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true }) approvedAt: Date | null;
  @Column({ name: 'posted_by', type: 'uuid', nullable: true }) postedBy: string | null;
  @Column({ name: 'posted_at', type: 'timestamptz', nullable: true }) postedAt: Date | null;
  @Column({ name: 'journal_id', type: 'uuid', nullable: true }) journalId: string | null;
}

export interface PayrollAllowanceItem { allowanceTypeId: string; name: string; amount: number }
export interface PayrollAdvanceItem { advanceId: string; refNo: string; advanceType: string; outstanding: number; installment: number | null; amount: number }

/** One employee's pay for a run. All money is PKR with 2 decimals. */
@Entity('payroll_lines')
export class HrPayrollLine extends BaseEntity {
  @Column({ name: 'run_id', type: 'uuid' }) runId: string;
  @Column({ name: 'company_id', type: 'uuid' }) companyId: string;
  @Column({ name: 'employee_id', type: 'uuid' }) employeeId: string;
  @Column({ type: 'int' }) year: number;
  @Column({ type: 'int' }) month: number;
  @Column({ name: 'employee_code', type: 'varchar', length: 50 }) employeeCode: string;
  @Column({ name: 'employee_name', type: 'varchar', length: 210 }) employeeName: string;
  @Column({ name: 'department_name', type: 'varchar', length: 255, nullable: true }) departmentName: string | null;
  @Column({ name: 'designation_name', type: 'varchar', length: 255, nullable: true }) designationName: string | null;
  @Column({ name: 'pay_type', type: 'varchar', length: 20 }) payType: string;
  @Column({ name: 'base_rate', type: 'numeric', precision: 19, scale: 2, default: 0 }) baseRate: string | number;
  @Column({ name: 'working_days', type: 'numeric', precision: 6, scale: 2, default: 0 }) workingDays: string | number;
  @Column({ name: 'paid_days', type: 'numeric', precision: 6, scale: 2, default: 0 }) paidDays: string | number;
  @Column({ type: 'numeric', precision: 19, scale: 2, default: 0 }) units: string | number;
  @Column({ name: 'basic_pay', type: 'numeric', precision: 19, scale: 2, default: 0 }) basicPay: string | number;
  @Column({ name: 'allowances_total', type: 'numeric', precision: 19, scale: 2, default: 0 }) allowancesTotal: string | number;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) allowances: PayrollAllowanceItem[];
  @Column({ name: 'overtime_hours', type: 'numeric', precision: 10, scale: 2, default: 0 }) overtimeHours: string | number;
  @Column({ name: 'overtime_amount', type: 'numeric', precision: 19, scale: 2, default: 0 }) overtimeAmount: string | number;
  @Column({ name: 'other_earnings', type: 'numeric', precision: 19, scale: 2, default: 0 }) otherEarnings: string | number;
  @Column({ name: 'gross_pay', type: 'numeric', precision: 19, scale: 2, default: 0 }) grossPay: string | number;
  @Column({ name: 'advance_deductions', type: 'numeric', precision: 19, scale: 2, default: 0 }) advanceDeductions: string | number;
  @Column({ name: 'advance_breakdown', type: 'jsonb', default: () => "'[]'::jsonb" }) advanceBreakdown: PayrollAdvanceItem[];
  @Column({ name: 'other_deductions', type: 'numeric', precision: 19, scale: 2, default: 0 }) otherDeductions: string | number;
  @Column({ name: 'total_deductions', type: 'numeric', precision: 19, scale: 2, default: 0 }) totalDeductions: string | number;
  @Column({ name: 'net_pay', type: 'numeric', precision: 19, scale: 2, default: 0 }) netPay: string | number;
  @Column({ name: 'bank_name', type: 'varchar', length: 150, nullable: true }) bankName: string | null;
  @Column({ name: 'bank_account_no', type: 'varchar', length: 60, nullable: true }) bankAccountNo: string | null;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) notes: string[];
  @Column({ type: 'varchar', length: 255, nullable: true }) remarks: string | null;
}
