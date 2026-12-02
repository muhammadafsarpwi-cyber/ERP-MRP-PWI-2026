import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  dropJobCardCloseoutSchema,
  ensureJobCardCloseoutSchema,
} from '../../modules/maintenance/services/maintenance-store-link.schema';

/**
 * Maintenance Phase 1b: pre-close cost confirmation (parts + labour = total)
 * and Administrator reopen details on job cards, plus an index for the
 * one-active-job-card-per-machine check. MaintenanceJobCardService.onModuleInit
 * applies the same idempotent change at start-up; this migration records it.
 */
export class MaintenanceJobCardCloseout1824000000000 implements MigrationInterface {
  name = 'MaintenanceJobCardCloseout1824000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await ensureJobCardCloseoutSchema(queryRunner);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await dropJobCardCloseoutSchema(queryRunner);
  }
}
