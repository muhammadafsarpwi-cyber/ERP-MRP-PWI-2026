import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * HR & Payroll — Phase 2 (payroll foundations). Additive and idempotent:
 * only ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS / seed rows that
 * do not exist yet. No existing column, row or constraint is changed.
 *
 *  - hr_employees: pay type, base rate (PKR), bank and EOBI / SESSI fields.
 *  - hr_allowance_types: company-scoped allowance master (seeded with
 *    House Rent, Conveyance, Medical, Utilities for companies with employees).
 *  - hr_employee_allowances: allowance assignments per employee.
 *  - hr_payroll_settings: one row per company with attendance and overtime
 *    rules (late grace, half-day / absent thresholds, overtime multiplier).
 *  - hr_overtime: rate snapshot and candidate / approved amounts (PKR).
 *  - hr_advances: ADVANCE vs LOAN, monthly installment, deduction pause state.
 */
export const HR_PHASE2_SCHEMA_SQL = `
  ALTER TABLE public.hr_employees
    ADD COLUMN IF NOT EXISTS pay_type varchar(20) NOT NULL DEFAULT 'MONTHLY',
    ADD COLUMN IF NOT EXISTS base_rate numeric(19, 2),
    ADD COLUMN IF NOT EXISTS bank_name varchar(150),
    ADD COLUMN IF NOT EXISTS bank_account_no varchar(60),
    ADD COLUMN IF NOT EXISTS eobi_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS eobi_no varchar(40),
    ADD COLUMN IF NOT EXISTS sessi_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS sessi_no varchar(40);

  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_hr_employees_pay_type') THEN
      ALTER TABLE public.hr_employees ADD CONSTRAINT chk_hr_employees_pay_type
        CHECK (pay_type IN ('MONTHLY', 'DAILY', 'PIECE_RATE'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_hr_employees_base_rate') THEN
      ALTER TABLE public.hr_employees ADD CONSTRAINT chk_hr_employees_base_rate
        CHECK (base_rate IS NULL OR base_rate >= 0);
    END IF;
  END $$;

  CREATE TABLE IF NOT EXISTS public.hr_allowance_types (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL,
    code varchar(30) NOT NULL,
    name varchar(100) NOT NULL,
    default_amount numeric(19, 2) NOT NULL DEFAULT 0 CHECK (default_amount >= 0),
    is_taxable boolean NOT NULL DEFAULT false,
    status varchar(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_by uuid,
    is_active boolean NOT NULL DEFAULT true,
    CONSTRAINT uq_hr_allowance_types_code UNIQUE (company_id, code)
  );

  CREATE TABLE IF NOT EXISTS public.hr_employee_allowances (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL,
    employee_id uuid NOT NULL REFERENCES public.hr_employees(id) ON DELETE CASCADE,
    allowance_type_id uuid NOT NULL REFERENCES public.hr_allowance_types(id) ON DELETE RESTRICT,
    amount numeric(19, 2) NOT NULL CHECK (amount >= 0),
    effective_from date,
    remarks varchar(255),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_by uuid,
    is_active boolean NOT NULL DEFAULT true
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_employee_allowances_active
    ON public.hr_employee_allowances (employee_id, allowance_type_id) WHERE is_active;
  CREATE INDEX IF NOT EXISTS idx_hr_employee_allowances_employee
    ON public.hr_employee_allowances (company_id, employee_id);

  CREATE TABLE IF NOT EXISTS public.hr_payroll_settings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL UNIQUE,
    late_grace_minutes int NOT NULL DEFAULT 10 CHECK (late_grace_minutes BETWEEN 0 AND 240),
    half_day_minutes int NOT NULL DEFAULT 360 CHECK (half_day_minutes BETWEEN 0 AND 1440),
    absent_minutes int NOT NULL DEFAULT 120 CHECK (absent_minutes BETWEEN 0 AND 1440),
    overtime_multiplier numeric(5, 2) NOT NULL DEFAULT 2.00 CHECK (overtime_multiplier >= 1 AND overtime_multiplier <= 5),
    monthly_working_days int NOT NULL DEFAULT 26 CHECK (monthly_working_days BETWEEN 1 AND 31),
    standard_daily_hours numeric(5, 2) NOT NULL DEFAULT 8.00 CHECK (standard_daily_hours > 0 AND standard_daily_hours <= 24),
    currency varchar(3) NOT NULL DEFAULT 'PKR',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_by uuid,
    is_active boolean NOT NULL DEFAULT true,
    CONSTRAINT chk_hr_payroll_settings_thresholds CHECK (absent_minutes <= half_day_minutes)
  );

  ALTER TABLE public.hr_overtime
    ADD COLUMN IF NOT EXISTS hourly_rate numeric(19, 2),
    ADD COLUMN IF NOT EXISTS overtime_multiplier numeric(5, 2),
    ADD COLUMN IF NOT EXISTS candidate_amount numeric(19, 2),
    ADD COLUMN IF NOT EXISTS approved_amount numeric(19, 2),
    ADD COLUMN IF NOT EXISTS currency varchar(3) NOT NULL DEFAULT 'PKR';

  ALTER TABLE public.hr_advances
    ADD COLUMN IF NOT EXISTS advance_type varchar(10) NOT NULL DEFAULT 'ADVANCE',
    ADD COLUMN IF NOT EXISTS installment_amount numeric(19, 2),
    ADD COLUMN IF NOT EXISTS deduction_status varchar(10) NOT NULL DEFAULT 'ACTIVE',
    ADD COLUMN IF NOT EXISTS deduction_paused_at timestamptz,
    ADD COLUMN IF NOT EXISTS deduction_paused_by uuid,
    ADD COLUMN IF NOT EXISTS deduction_pause_reason varchar(255);

  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_hr_advances_type') THEN
      ALTER TABLE public.hr_advances ADD CONSTRAINT chk_hr_advances_type
        CHECK (advance_type IN ('ADVANCE', 'LOAN'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_hr_advances_deduction_status') THEN
      ALTER TABLE public.hr_advances ADD CONSTRAINT chk_hr_advances_deduction_status
        CHECK (deduction_status IN ('ACTIVE', 'PAUSED'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_hr_advances_installment') THEN
      ALTER TABLE public.hr_advances ADD CONSTRAINT chk_hr_advances_installment
        CHECK (installment_amount IS NULL OR installment_amount > 0);
    END IF;
  END $$;
`;

export const HR_PHASE2_SEED_SQL = `
  INSERT INTO public.hr_allowance_types (company_id, code, name)
  SELECT c.company_id, v.code, v.name
    FROM (SELECT DISTINCT company_id FROM public.hr_employees) c
   CROSS JOIN (VALUES
     ('HOUSE_RENT', 'House Rent'),
     ('CONVEYANCE', 'Conveyance'),
     ('MEDICAL', 'Medical'),
     ('UTILITIES', 'Utilities')
   ) AS v(code, name)
  ON CONFLICT (company_id, code) DO NOTHING;

  INSERT INTO public.hr_payroll_settings (company_id)
  SELECT DISTINCT company_id FROM public.hr_employees
  ON CONFLICT (company_id) DO NOTHING;
`;

export class HrPayrollPhase2Foundations1834000000000 implements MigrationInterface {
  name = 'HrPayrollPhase2Foundations1834000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(HR_PHASE2_SCHEMA_SQL);
    await queryRunner.query(HR_PHASE2_SEED_SQL);
  }

  public async down(): Promise<void> {
    // Additive foundation for payroll data: intentionally not dropped.
  }
}
