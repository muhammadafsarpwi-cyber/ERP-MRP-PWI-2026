import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sales Delivery: packing style dispatched on each delivery line.
 *
 * FGR Available deducts a line that names its packing style from the SOC's
 * packing batches of that exact style first; lines without one (all historical
 * deliveries) keep the first-in, first-out fallback. Additive and idempotent:
 * one nullable column, no existing row is changed.
 */
export const SALES_DELIVERY_LINE_PACKING_STYLE_SQL = `
  ALTER TABLE erp_sales.sales_delivery_lines
    ADD COLUMN IF NOT EXISTS packing_style VARCHAR(150) NULL;
`;

export class SalesDeliveryLinePackingStyle1837000000000 implements MigrationInterface {
  name = 'SalesDeliveryLinePackingStyle1837000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(SALES_DELIVERY_LINE_PACKING_STYLE_SQL);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE erp_sales.sales_delivery_lines DROP COLUMN IF EXISTS packing_style`);
  }
}
