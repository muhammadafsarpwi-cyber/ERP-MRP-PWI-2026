import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The existing unique constraint compares codes exactly, so "PR-2026-0044 " was
 * accepted beside "PR-2026-0044". This index ignores case and outer spaces.
 */
export class UniqueRequisitionCode1846000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_requisitions_company_requisition_code_norm
        ON purchase_requisitions (company_id, UPPER(BTRIM(requisition_code)))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS uq_purchase_requisitions_company_requisition_code_norm');
  }
}
