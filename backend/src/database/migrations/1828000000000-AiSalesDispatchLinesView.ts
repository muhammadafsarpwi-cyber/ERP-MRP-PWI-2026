import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * AI assistant — dispatched quantity per customer (top-customer ranking fix).
 *
 * `ai_v_sales_deliveries` is one row per delivery document and carries only a
 * money total (masked for most users), so the AI had no dispatched QUANTITY
 * and ranked "top customers" by ordered volume instead. This view exposes one
 * row per delivery line with the shipped quantity and its unit of measure.
 *
 * Only real dispatches are included: draft, cancelled, void and rejected
 * deliveries are excluded. Quantities are in each item's own UoM (for example
 * GRS for Spoke, M for Control Cable), so rankings must never add different
 * units together. `line_total` keeps a money name so the financial mask hides
 * it from users without `ai.financial.view`.
 */
export class AiSalesDispatchLinesView1828000000000 implements MigrationInterface {
  name = 'AiSalesDispatchLinesView1828000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE OR REPLACE VIEW public.ai_v_sales_dispatch_lines AS
      SELECT sd.company_id,
             COALESCE(so.division_id, w.division_id) AS division_id,
             dv.name               AS division_name,
             sd.delivery_number,
             sd.delivery_date,
             sd.status,
             so.order_number,
             c.customer_code,
             c.company_name        AS customer_name,
             i.item_code,
             i.name                AS item_name,
             u.code                AS uom,
             sdl.quantity          AS dispatched_quantity,
             sdl.line_total
        FROM erp_sales.sales_delivery_lines sdl
        JOIN erp_sales.sales_deliveries sd  ON sd.id = sdl.delivery_id
        LEFT JOIN erp_sales.sales_orders so ON so.id = sd.sales_order_id
        LEFT JOIN erp_sales.customers c     ON c.id = sd.customer_id
        LEFT JOIN public.warehouses w       ON w.id = COALESCE(sdl.warehouse_id, sd.warehouse_id)
        LEFT JOIN public.divisions dv       ON dv.id = COALESCE(so.division_id, w.division_id)
        LEFT JOIN public.items i            ON i.id = sdl.item_id
        LEFT JOIN public.uoms u             ON u.id = sdl.uom_id
       WHERE sd.deleted_at IS NULL
         AND UPPER(COALESCE(sd.status, '')) NOT IN ('DRAFT', 'CANCELLED', 'CANCELED', 'VOID', 'REJECTED')
    `);

    const readerExists = (await queryRunner.query(
      `SELECT 1 FROM pg_roles WHERE rolname = 'erp_ai_reader'`,
    )) as unknown[];
    if (readerExists.length > 0) {
      await queryRunner.query(`GRANT SELECT ON public.ai_v_sales_dispatch_lines TO erp_ai_reader`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP VIEW IF EXISTS public.ai_v_sales_dispatch_lines`);
  }
}
