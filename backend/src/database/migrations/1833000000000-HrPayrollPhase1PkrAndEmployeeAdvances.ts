import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * HR & Payroll — Phase 1 (PKR & accounting integrity). Additive and idempotent.
 *
 * 1. Currency defaults on hr_employees / hr_advances move from USD to PKR.
 * 2. Existing employees still on USD are moved to PKR ONLY when nothing
 *    monetary depends on that currency: no monthly salary recorded and no
 *    advance in any state. Anything else is left untouched for manual review.
 * 3. Every company with a chart of accounts gets the dedicated current-asset
 *    account 1180 "Employee Advances" (never replaces or edits an existing
 *    row), so staff advances no longer post to customer AR 1100.
 */
export const HR_PHASE1_DEFAULTS_SQL = `
  ALTER TABLE public.hr_employees ALTER COLUMN currency SET DEFAULT 'PKR';
  ALTER TABLE public.hr_advances ALTER COLUMN currency SET DEFAULT 'PKR';
`;

export const HR_PHASE1_BACKFILL_SQL = `
  UPDATE public.hr_employees e
     SET currency = 'PKR', updated_at = now()
   WHERE e.currency = 'USD'
     AND e.monthly_salary IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.hr_advances a WHERE a.employee_id = e.id)
`;

export const HR_PHASE1_EMPLOYEE_ADVANCES_ACCOUNT_SQL = `
  INSERT INTO public.finance_accounts
    (company_id, account_code, account_name, account_type, normal_balance, group_id,
     currency, is_bank_cash, is_ar, is_ap, status, notes)
  SELECT c.company_id, '1180', 'Employee Advances', 'ASSET', 'DEBIT',
         (SELECT g.id FROM public.finance_account_groups g
           WHERE g.company_id = c.company_id AND UPPER(g.group_class) = 'ASSET'
           ORDER BY g.sort_order NULLS LAST, g.group_code LIMIT 1),
         'PKR', false, false, false, 'ACTIVE',
         'Staff advances and loans receivable (kept apart from customer AR 1100).'
    FROM (SELECT DISTINCT company_id FROM public.finance_accounts) c
   WHERE NOT EXISTS (
     SELECT 1 FROM public.finance_accounts x
      WHERE x.company_id = c.company_id AND x.account_code = '1180'
   )
`;

export class HrPayrollPhase1PkrAndEmployeeAdvances1833000000000 implements MigrationInterface {
  name = 'HrPayrollPhase1PkrAndEmployeeAdvances1833000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(HR_PHASE1_DEFAULTS_SQL);
    await queryRunner.query(HR_PHASE1_BACKFILL_SQL);
    await queryRunner.query(HR_PHASE1_EMPLOYEE_ADVANCES_ACCOUNT_SQL);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Defaults only. Backfilled currencies and the 1180 account are kept:
    // reverting them could orphan journals or misstate records.
    await queryRunner.query(`
      ALTER TABLE public.hr_employees ALTER COLUMN currency SET DEFAULT 'USD';
      ALTER TABLE public.hr_advances ALTER COLUMN currency SET DEFAULT 'USD';
    `);
  }
}
