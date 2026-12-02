import { MigrationInterface, QueryRunner } from 'typeorm';
import { ensureToolRunSlotSchema } from '../../modules/machine-tooling/services/tool-run-schema';

/**
 * H2: relational machine + position / slot on Store Issue Note lines, and
 * machine tool runs numbered per machine + component + slot (one open run per
 * slot). ToolLifecycleService.onModuleInit applies the same idempotent change
 * at start-up; this migration records it.
 */
export class StoreIssueLineMachineSlotToolRuns1822000000000 implements MigrationInterface {
  name = 'StoreIssueLineMachineSlotToolRuns1822000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await ensureToolRunSlotSchema(queryRunner);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_component_changes_run_lookup`);
    await queryRunner.query(`DROP INDEX IF EXISTS uq_component_changes_single_active_slot`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_component_changes_single_active
         ON component_changes (company_id, machine_id, component_id)
         WHERE closed_at IS NULL AND is_active = true`,
    );
    await queryRunner.query(
      `ALTER TABLE component_changes
         DROP COLUMN IF EXISTS store_issue_line_id,
         DROP COLUMN IF EXISTS run_number,
         DROP COLUMN IF EXISTS slot_label`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS idx_material_issue_lines_machine`);
    await queryRunner.query(
      `ALTER TABLE material_issue_lines DROP COLUMN IF EXISTS slot_label, DROP COLUMN IF EXISTS machine_id`,
    );
  }
}
