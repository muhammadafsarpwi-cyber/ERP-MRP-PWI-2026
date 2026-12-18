import { MigrationInterface, QueryRunner } from 'typeorm';

// Keep erp_sales inaccessible to the reader. This view deliberately stays
// outside the ai_v_* catalog used by the full-page text-to-SQL assistant.
export class QuickAskOrderQuantities1841000000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE VIEW public.quick_ask_order_quantities AS
      SELECT o.company_id, o.division_id, o.order_date, o.order_number,
             c.company_name AS customer, c.customer_code, l.item_id, l.uom_id,
             l.quantity, COALESCE(l.shipped_quantity, 0) AS dispatched,
             CASE WHEN upper(o.status) IN ('DELIVERED', 'CLOSED', 'COMPLETED')
                    OR upper(l.status) IN ('DELIVERED', 'CLOSED', 'COMPLETED')
                  THEN 0 ELSE greatest(l.quantity - COALESCE(l.shipped_quantity, 0), 0)
             END AS pending
        FROM erp_sales.sales_orders o
        JOIN erp_sales.sales_order_items l ON l.sales_order_id = o.id
        JOIN erp_sales.customers c ON c.id = o.customer_id AND c.company_id = o.company_id
       WHERE o.deleted_at IS NULL
         AND upper(o.status) NOT IN ('DRAFT','CANCELLED','CANCELED','VOID','REJECTED')
         AND upper(COALESCE(l.status,'')) NOT IN ('CANCELLED','CANCELED','VOID','REJECTED')
    `);
    await runner.query('REVOKE ALL ON public.quick_ask_order_quantities FROM PUBLIC');
    for (const role of ['anon', 'authenticated', 'erp_ai_reader']) {
      const exists = await runner.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (exists.length) {
        await runner.query(`REVOKE ALL ON public.quick_ask_order_quantities FROM ${role}`);
        if (role === 'erp_ai_reader') {
          await runner.query('GRANT SELECT ON public.quick_ask_order_quantities TO erp_ai_reader');
        }
      }
    }
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP VIEW IF EXISTS public.quick_ask_order_quantities');
  }
}
