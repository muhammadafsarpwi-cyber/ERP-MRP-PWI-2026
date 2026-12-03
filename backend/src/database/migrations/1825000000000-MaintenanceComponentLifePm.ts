import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  dropComponentLifePmSchema,
  ensureComponentLifePmSchema,
} from '../../modules/maintenance/services/maintenance-store-link.schema';

/**
 * Maintenance Phase 2: usage-based component life alarms (PCS / MTR / KG) and
 * preventive maintenance job cards raised from them. MaintenanceJobCardService
 * .onModuleInit applies the same idempotent change at start-up; this migration
 * records it.
 */
export class MaintenanceComponentLifePm1825000000000 implements MigrationInterface {
  name = 'MaintenanceComponentLifePm1825000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await ensureComponentLifePmSchema(queryRunner);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await dropComponentLifePmSchema(queryRunner);
  }
}
