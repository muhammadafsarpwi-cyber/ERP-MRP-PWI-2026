import { MigrationInterface, QueryRunner } from 'typeorm';
import { dropCuttingPackingSchema, ensureCuttingPackingSchema } from '../../modules/production/services/cutting-packing.schema';

/** CCD Cutting & Packing table (also verified at start-up by CuttingPackingService). */
export class CcdCuttingPacking1845000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await ensureCuttingPackingSchema(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await dropCuttingPackingSchema(queryRunner);
  }
}
