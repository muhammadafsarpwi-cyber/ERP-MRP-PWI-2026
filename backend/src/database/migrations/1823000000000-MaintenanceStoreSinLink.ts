import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  dropMaintenanceStoreLinkSchema,
  ensureMaintenanceStoreLinkSchema,
} from '../../modules/maintenance/services/maintenance-store-link.schema';

/**
 * Maintenance Phase 1 (C1-C3): job card spare parts linked to Store Issue
 * Notes, technician labour cost, job card cancel details and the machine
 * MAINTENANCE status hold flag. MaintenanceJobCardService.onModuleInit applies
 * the same idempotent change at start-up; this migration records it.
 */
export class MaintenanceStoreSinLink1823000000000 implements MigrationInterface {
  name = 'MaintenanceStoreSinLink1823000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await ensureMaintenanceStoreLinkSchema(queryRunner);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await dropMaintenanceStoreLinkSchema(queryRunner);
  }
}
