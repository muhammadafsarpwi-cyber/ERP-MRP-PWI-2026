import { MigrationInterface, QueryRunner } from 'typeorm';

// Shared with the Store startup guard for installations with pending migrations.
export const STORE_ISSUE_LINE_RETURN_CONDITION_SQL = `
  ALTER TABLE material_issue_lines
    ADD COLUMN IF NOT EXISTS old_item_return_condition VARCHAR(20) NULL,
    ADD COLUMN IF NOT EXISTS old_returned_scrap_qty NUMERIC(15,4) NULL,
    ADD COLUMN IF NOT EXISTS old_returned_holding_qty NUMERIC(15,4) NULL
`;

export class StoreIssueSplitReturns1842000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(STORE_ISSUE_LINE_RETURN_CONDITION_SQL);
  }

  async down(): Promise<void> {
    throw new Error('Split returns cannot be safely reduced to one legacy return condition.');
  }
}
