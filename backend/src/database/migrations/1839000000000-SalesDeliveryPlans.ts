import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sales Delivery Plans: customer multi-drop delivery schedules shown on the
 * Sales & Marketing Dashboard calendar.
 *
 * plan (customer, division, month) → drops (1st, 2nd... delivery date) →
 * items (quantity in GRS or M, cartons / coils, weight KG).
 * Additive and idempotent: three new tables, no existing row is changed.
 * SalesDeliveryPlanService also runs this SQL on start-up.
 */
export const SALES_DELIVERY_PLANS_SQL = `
  CREATE SCHEMA IF NOT EXISTS erp_sales;

  CREATE TABLE IF NOT EXISTS erp_sales.sales_delivery_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL,
    customer_id UUID NOT NULL,
    division_id UUID NULL,
    division_code VARCHAR(10) NOT NULL,
    title VARCHAR(200) NOT NULL,
    plan_month DATE NOT NULL,
    sales_order_id UUID NULL,
    notes TEXT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PLANNED',
    created_by UUID NULL,
    updated_by UUID NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    deleted_at TIMESTAMP WITH TIME ZONE NULL,
    deleted_by UUID NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sales_delivery_plans_company_month
    ON erp_sales.sales_delivery_plans(company_id, plan_month);
  CREATE INDEX IF NOT EXISTS idx_sales_delivery_plans_customer
    ON erp_sales.sales_delivery_plans(customer_id);

  CREATE TABLE IF NOT EXISTS erp_sales.sales_delivery_plan_drops (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id UUID NOT NULL REFERENCES erp_sales.sales_delivery_plans(id) ON DELETE CASCADE,
    drop_no INTEGER NOT NULL,
    delivery_date DATE NOT NULL,
    notes VARCHAR(500) NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_sales_delivery_plan_drops_plan
    ON erp_sales.sales_delivery_plan_drops(plan_id);
  CREATE INDEX IF NOT EXISTS idx_sales_delivery_plan_drops_date
    ON erp_sales.sales_delivery_plan_drops(delivery_date);

  CREATE TABLE IF NOT EXISTS erp_sales.sales_delivery_plan_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id UUID NOT NULL REFERENCES erp_sales.sales_delivery_plans(id) ON DELETE CASCADE,
    drop_id UUID NOT NULL REFERENCES erp_sales.sales_delivery_plan_drops(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    item_id UUID NULL,
    item_name VARCHAR(255) NOT NULL,
    quantity NUMERIC(18,3) NOT NULL DEFAULT 0,
    uom VARCHAR(10) NOT NULL,
    pack_size NUMERIC(12,3) NULL,
    pack_count NUMERIC(14,2) NULL,
    pack_count_manual BOOLEAN NOT NULL DEFAULT false,
    weight_kg NUMERIC(16,3) NULL,
    weight_manual BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_sales_delivery_plan_items_drop
    ON erp_sales.sales_delivery_plan_items(drop_id);
`;

export class SalesDeliveryPlans1839000000000 implements MigrationInterface {
  name = 'SalesDeliveryPlans1839000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(SALES_DELIVERY_PLANS_SQL);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS erp_sales.sales_delivery_plan_items;
      DROP TABLE IF EXISTS erp_sales.sales_delivery_plan_drops;
      DROP TABLE IF EXISTS erp_sales.sales_delivery_plans;
    `);
  }
}
