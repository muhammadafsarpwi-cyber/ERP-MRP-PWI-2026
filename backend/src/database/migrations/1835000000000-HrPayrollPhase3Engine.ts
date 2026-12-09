import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * HR & Payroll — Phase 3 (payroll engine). Additive and idempotent.
 *
 *  - payroll_runs: one run per (company, division, year, month). A UNIQUE
 *    index on (company_id, COALESCE(division_id, nil-uuid), year, month)
 *    makes a second run of the same month impossible (employees without a
 *    division share the nil-uuid "unassigned" slot).
 *  - payroll_lines: one line per employee per run, and an employee can be
 *    paid only once per (company, year, month) across all runs.
 *  - GL accounts (inserted only when missing): 5310 Overtime Wages,
 *    5320 Allowances & Benefits, 2120 Salaries Payable.
 */
export const HR_PHASE3_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS public.payroll_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL,
    division_id uuid,
    run_no varchar(30) NOT NULL,
    year int NOT NULL CHECK (year BETWEEN 2000 AND 2100),
    month int NOT NULL CHECK (month BETWEEN 1 AND 12),
    period_start date NOT NULL,
    period_end date NOT NULL,
    status varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'POSTED')),
    currency varchar(3) NOT NULL DEFAULT 'PKR',
    employee_count int NOT NULL DEFAULT 0,
    total_basic numeric(19, 2) NOT NULL DEFAULT 0,
    total_allowances numeric(19, 2) NOT NULL DEFAULT 0,
    total_overtime numeric(19, 2) NOT NULL DEFAULT 0,
    total_other_earnings numeric(19, 2) NOT NULL DEFAULT 0,
    total_gross numeric(19, 2) NOT NULL DEFAULT 0,
    total_advance_deductions numeric(19, 2) NOT NULL DEFAULT 0,
    total_other_deductions numeric(19, 2) NOT NULL DEFAULT 0,
    total_net numeric(19, 2) NOT NULL DEFAULT 0 CHECK (total_net >= 0),
    remarks text,
    calculated_at timestamptz,
    approved_by uuid,
    approved_at timestamptz,
    posted_by uuid,
    posted_at timestamptz,
    journal_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_by uuid,
    is_active boolean NOT NULL DEFAULT true,
    CONSTRAINT uq_payroll_runs_run_no UNIQUE (company_id, run_no)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_runs_period
    ON public.payroll_runs (company_id, COALESCE(division_id, '00000000-0000-0000-0000-000000000000'::uuid), year, month);

  CREATE TABLE IF NOT EXISTS public.payroll_lines (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id uuid NOT NULL REFERENCES public.payroll_runs(id) ON DELETE CASCADE,
    company_id uuid NOT NULL,
    employee_id uuid NOT NULL REFERENCES public.hr_employees(id) ON DELETE RESTRICT,
    year int NOT NULL,
    month int NOT NULL,
    employee_code varchar(50) NOT NULL,
    employee_name varchar(210) NOT NULL,
    department_name varchar(255),
    designation_name varchar(255),
    pay_type varchar(20) NOT NULL,
    base_rate numeric(19, 2) NOT NULL DEFAULT 0 CHECK (base_rate >= 0),
    working_days numeric(6, 2) NOT NULL DEFAULT 0,
    paid_days numeric(6, 2) NOT NULL DEFAULT 0 CHECK (paid_days >= 0),
    units numeric(19, 2) NOT NULL DEFAULT 0 CHECK (units >= 0),
    basic_pay numeric(19, 2) NOT NULL DEFAULT 0 CHECK (basic_pay >= 0),
    allowances_total numeric(19, 2) NOT NULL DEFAULT 0 CHECK (allowances_total >= 0),
    allowances jsonb NOT NULL DEFAULT '[]'::jsonb,
    overtime_hours numeric(10, 2) NOT NULL DEFAULT 0,
    overtime_amount numeric(19, 2) NOT NULL DEFAULT 0 CHECK (overtime_amount >= 0),
    other_earnings numeric(19, 2) NOT NULL DEFAULT 0 CHECK (other_earnings >= 0),
    gross_pay numeric(19, 2) NOT NULL DEFAULT 0 CHECK (gross_pay >= 0),
    advance_deductions numeric(19, 2) NOT NULL DEFAULT 0 CHECK (advance_deductions >= 0),
    advance_breakdown jsonb NOT NULL DEFAULT '[]'::jsonb,
    other_deductions numeric(19, 2) NOT NULL DEFAULT 0 CHECK (other_deductions >= 0),
    total_deductions numeric(19, 2) NOT NULL DEFAULT 0 CHECK (total_deductions >= 0),
    net_pay numeric(19, 2) NOT NULL DEFAULT 0 CHECK (net_pay >= 0),
    bank_name varchar(150),
    bank_account_no varchar(60),
    notes jsonb NOT NULL DEFAULT '[]'::jsonb,
    remarks varchar(255),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    updated_by uuid,
    is_active boolean NOT NULL DEFAULT true,
    CONSTRAINT uq_payroll_lines_run_employee UNIQUE (run_id, employee_id),
    CONSTRAINT uq_payroll_lines_employee_month UNIQUE (company_id, employee_id, year, month),
    CONSTRAINT chk_payroll_lines_net CHECK (net_pay = gross_pay - total_deductions)
  );
  CREATE INDEX IF NOT EXISTS idx_payroll_lines_run ON public.payroll_lines (run_id);
`;

export const HR_PHASE3_ACCOUNTS_SQL = `
  INSERT INTO public.finance_accounts
    (company_id, account_code, account_name, account_type, normal_balance, group_id,
     currency, is_bank_cash, is_ar, is_ap, status, notes)
  SELECT c.company_id, v.code, v.name, v.type, v.nb,
         (SELECT g.id FROM public.finance_account_groups g
           WHERE g.company_id = c.company_id AND UPPER(g.group_class) = v.type
           ORDER BY g.sort_order NULLS LAST, g.group_code LIMIT 1),
         'PKR', false, false, false, 'ACTIVE', v.note
    FROM (SELECT DISTINCT company_id FROM public.finance_accounts) c
   CROSS JOIN (VALUES
     ('5310', 'Overtime Wages', 'EXPENSE', 'DEBIT', 'Payroll overtime expense.'),
     ('5320', 'Allowances & Benefits', 'EXPENSE', 'DEBIT', 'Payroll allowances expense.'),
     ('2120', 'Salaries Payable', 'LIABILITY', 'CREDIT', 'Net pay owed to employees from posted payroll.')
   ) AS v(code, name, type, nb, note)
   WHERE NOT EXISTS (
     SELECT 1 FROM public.finance_accounts x WHERE x.company_id = c.company_id AND x.account_code = v.code
   )
`;

export class HrPayrollPhase3Engine1835000000000 implements MigrationInterface {
  name = 'HrPayrollPhase3Engine1835000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(HR_PHASE3_SCHEMA_SQL);
    await queryRunner.query(HR_PHASE3_ACCOUNTS_SQL);
  }

  public async down(): Promise<void> {
    // Payroll history and GL accounts are financial records: never dropped.
  }
}
