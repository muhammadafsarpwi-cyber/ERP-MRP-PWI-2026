import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Store Issue Note: condition of the old part returned on each issue line.
 *
 *   SCRAP   (damaged)  - logged to the scrap pool, never back into usable stock
 *   HOLDING (reusable) - posted as a HOLDING_RETURN stock-in to the source store
 *
 * Additive and idempotent: one nullable column; NULL on existing rows reads as
 * SCRAP, which is exactly how they were posted.
 */
export class StoreIssueLineReturnCondition1840000000000 implements MigrationInterface {
  name = 'StoreIssueLineReturnCondition1840000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE material_issue_lines
        ADD COLUMN IF NOT EXISTS old_item_return_condition VARCHAR(20) NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE material_issue_lines DROP COLUMN IF EXISTS old_item_return_condition`);
  }
}
