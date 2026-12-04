import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Settings Phase 3: `erp_users.ui_preferences` (JSONB) keeps each user's
 * Appearance choice (light / dark / system, Crystal glass, palette, corners)
 * so the theme follows the user across browsers and devices.
 *
 * Company-wide Phase 3 settings (Inventory & Store Options, Edit Lock &
 * Approval Rules, Security & Session Policy) live in `system_settings`
 * (migration 1829) and need no schema change.
 */
export class UserUiPreferences1830000000000 implements MigrationInterface {
  name = 'UserUiPreferences1830000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE public.erp_users ADD COLUMN IF NOT EXISTS ui_preferences jsonb NOT NULL DEFAULT '{}'::jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public.erp_users DROP COLUMN IF EXISTS ui_preferences`);
  }
}
