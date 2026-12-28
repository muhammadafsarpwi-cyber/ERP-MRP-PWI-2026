import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Store priority tier of an item. Every existing item starts as General Store; the
 * reviewed classification script in scripts/data-corrections sets the other tiers.
 *
 * Migrations do not run automatically on the live database, so ItemService also adds
 * this column at start-up when it is missing.
 */
export class ItemPriorityTier1847000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE items
        ADD COLUMN IF NOT EXISTS priority_tier VARCHAR(24) NOT NULL DEFAULT 'GENERAL_STORE'
        CONSTRAINT chk_items_priority_tier
        CHECK (priority_tier IN ('HIGH_CRITICAL', 'MEDIUM_CONSUMABLE', 'GENERAL_STORE'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE items DROP COLUMN IF EXISTS priority_tier');
  }
}
