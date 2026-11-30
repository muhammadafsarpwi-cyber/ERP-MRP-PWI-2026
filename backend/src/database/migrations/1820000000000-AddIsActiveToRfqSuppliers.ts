import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `RfqSupplier` extends `BaseEntity`, which maps `is_active`, but migration
 * 1812 created `rfq_suppliers` without it. `RfqService.onModuleInit` applies
 * the same idempotent change at startup; this migration records it.
 */
export class AddIsActiveToRfqSuppliers1820000000000 implements MigrationInterface {
  name = 'AddIsActiveToRfqSuppliers1820000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE rfq_suppliers ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE rfq_suppliers DROP COLUMN IF EXISTS is_active`);
  }
}
