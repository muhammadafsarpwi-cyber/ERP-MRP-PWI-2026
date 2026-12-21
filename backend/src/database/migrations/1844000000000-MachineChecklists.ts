import { MigrationInterface, QueryRunner } from 'typeorm';
import { dropMachineChecklistSchema, ensureMachineChecklistSchema } from '../../modules/maintenance/services/machine-checklist.schema';

/** Machine Preventive Checklist tables (also verified at start-up by MachineChecklistService). */
export class MachineChecklists1844000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await ensureMachineChecklistSchema(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await dropMachineChecklistSchema(queryRunner);
  }
}
