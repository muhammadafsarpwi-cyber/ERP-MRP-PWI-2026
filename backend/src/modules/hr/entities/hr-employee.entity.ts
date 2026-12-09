import { Entity, Column, ManyToOne, JoinColumn } from 'typeorm';
import { BaseEntity } from '../../../common/base.entity';
import { HrDesignation } from './hr-designation.entity';
import { Department } from '../../organization/entities/department.entity';

@Entity('hr_employees')
export class HrEmployee extends BaseEntity {
  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  @Column({ name: 'employee_code', type: 'varchar', length: 50 })
  employeeCode: string;

  @Column({ name: 'first_name', type: 'varchar', length: 100 })
  firstName: string;

  @Column({ name: 'last_name', type: 'varchar', length: 100, nullable: true })
  lastName: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  email: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  phone: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  cnic: string | null;

  @Column({ name: 'date_of_birth', type: 'date', nullable: true })
  dateOfBirth: Date | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  gender: string | null;

  @Column({ type: 'text', nullable: true })
  address: string | null;

  @Column({ name: 'department_id', type: 'uuid', nullable: true })
  departmentId: string | null;

  @ManyToOne(() => Department, { nullable: true })
  @JoinColumn({ name: 'department_id' })
  department: Department | null;

  @Column({ name: 'designation_id', type: 'uuid', nullable: true })
  designationId: string | null;

  @ManyToOne(() => HrDesignation, { nullable: true })
  @JoinColumn({ name: 'designation_id' })
  designation: HrDesignation | null;

  @Column({ name: 'manager_id', type: 'uuid', nullable: true })
  managerId: string | null;

  @ManyToOne(() => HrEmployee, { nullable: true })
  @JoinColumn({ name: 'manager_id' })
  manager: HrEmployee | null;

  @Column({ name: 'employment_type', type: 'varchar', length: 30, default: 'FULL_TIME' })
  employmentType: string;

  @Column({ name: 'join_date', type: 'date', nullable: true })
  joinDate: Date | null;

  @Column({ name: 'termination_date', type: 'date', nullable: true })
  terminationDate: Date | null;

  @Column({ type: 'varchar', length: 20, default: 'ACTIVE' })
  status: string;

  @Column({ name: 'job_title', type: 'varchar', length: 255, nullable: true })
  jobTitle: string | null;

  @Column({ name: 'monthly_salary', type: 'numeric', precision: 19, scale: 4, nullable: true })
  monthlySalary: number | null;

  @Column({ type: 'varchar', length: 3, default: 'PKR' })
  currency: string;

  // ── Compensation & statutory (Phase 2). Read: hr.payroll.view; write: hr.payroll.update.
  /** MONTHLY (salaried), DAILY (daily-wage) or PIECE_RATE. */
  @Column({ name: 'pay_type', type: 'varchar', length: 20, default: 'MONTHLY' })
  payType: string;

  /** PKR. Monthly salary for MONTHLY, day wage for DAILY, rate per piece for PIECE_RATE. */
  @Column({ name: 'base_rate', type: 'numeric', precision: 19, scale: 2, nullable: true })
  baseRate: string | number | null;

  @Column({ name: 'bank_name', type: 'varchar', length: 150, nullable: true })
  bankName: string | null;

  @Column({ name: 'bank_account_no', type: 'varchar', length: 60, nullable: true })
  bankAccountNo: string | null;

  @Column({ name: 'eobi_enabled', type: 'boolean', default: false })
  eobiEnabled: boolean;

  @Column({ name: 'eobi_no', type: 'varchar', length: 40, nullable: true })
  eobiNo: string | null;

  @Column({ name: 'sessi_enabled', type: 'boolean', default: false })
  sessiEnabled: boolean;

  @Column({ name: 'sessi_no', type: 'varchar', length: 40, nullable: true })
  sessiNo: string | null;
}