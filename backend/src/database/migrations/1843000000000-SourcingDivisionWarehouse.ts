import { MigrationInterface, QueryRunner } from 'typeorm';

// Shared with the RFQ startup guard for installations with pending migrations.
export const SOURCING_DIVISION_WAREHOUSE_SQL = ['request_for_quotations', 'quotations'].map((table) => `
  ALTER TABLE ${table}
    ADD COLUMN IF NOT EXISTS division_id UUID NULL,
    ADD COLUMN IF NOT EXISTS warehouse_id UUID NULL
`);

export class SourcingDivisionWarehouse1843000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of SOURCING_DIVISION_WAREHOUSE_SQL) await queryRunner.query(sql);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['quotations', 'request_for_quotations']) {
      await queryRunner.query(`ALTER TABLE ${table} DROP COLUMN IF EXISTS warehouse_id, DROP COLUMN IF EXISTS division_id`);
    }
  }
}
