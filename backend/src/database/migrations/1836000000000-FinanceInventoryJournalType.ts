import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Finance Phase 1 (C1): allow journal_type 'INVENTORY'.
 *
 * Store Issue Notes, Material Returns and Opening Stock post their GL journals
 * as JournalType.INVENTORY, but the check constraint from 1818 did not list it,
 * so every valued store posting failed. Additive: the constraint only widens.
 */
export const FINANCE_INVENTORY_JOURNAL_TYPE_SQL = `
  ALTER TABLE public.finance_journals
    DROP CONSTRAINT IF EXISTS finance_journals_journal_type_check;
  ALTER TABLE public.finance_journals
    ADD CONSTRAINT finance_journals_journal_type_check
    CHECK (journal_type IN (
      'GENERAL', 'RECEIPT', 'PAYMENT', 'EXPENSE',
      'SALES_INVOICE', 'PURCHASE_INVOICE', 'CONTRA',
      'SALES_RETURN', 'GRN_ACCRUAL', 'INVENTORY'
    ));
`;

export class FinanceInventoryJournalType1836000000000 implements MigrationInterface {
  name = 'FinanceInventoryJournalType1836000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(FINANCE_INVENTORY_JOURNAL_TYPE_SQL);
  }

  public async down(): Promise<void> {
    // Narrowing the constraint would reject posted INVENTORY journals: never reverted.
  }
}
