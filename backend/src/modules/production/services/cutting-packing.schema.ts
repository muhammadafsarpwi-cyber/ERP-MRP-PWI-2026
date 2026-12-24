/**
 * CCD Cutting & Packing (cut-to-length) table. Creates only its own table and indexes.
 *
 * Idempotent: CuttingPackingService.onModuleInit applies it at start-up and
 * migration 1845000000000 records it.
 */
type Runner = { query: (sql: string, params?: any[]) => Promise<any> };

export const CUTTING_PACKING_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS ccd_cutting_packing_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL,
    entry_number VARCHAR(30) NOT NULL,
    division_id UUID NOT NULL REFERENCES divisions(id),
    section_id UUID NOT NULL REFERENCES sections(id),
    department_id UUID NOT NULL REFERENCES departments(id),
    entry_date DATE NOT NULL,
    shift_id UUID NOT NULL REFERENCES shifts(id),
    machine_id UUID REFERENCES machines(id),
    station_no VARCHAR(50) NOT NULL,
    operator_name VARCHAR(255) NOT NULL,
    warehouse_id UUID NOT NULL REFERENCES warehouses(id),
    input_item_id UUID NOT NULL REFERENCES items(id),
    input_uom_id UUID NOT NULL REFERENCES uoms(id),
    input_metres NUMERIC(19,4) NOT NULL CHECK (input_metres > 0),
    output_item_id UUID NOT NULL REFERENCES items(id),
    output_uom_id UUID NOT NULL REFERENCES uoms(id),
    cut_length_mm NUMERIC(12,3) NOT NULL CHECK (cut_length_mm > 0),
    output_pcs NUMERIC(19,4) NOT NULL CHECK (output_pcs > 0),
    target_pcs NUMERIC(19,4) NOT NULL DEFAULT 0,
    net_metres NUMERIC(19,4) NOT NULL,
    weight_per_metre NUMERIC(15,6) NOT NULL CHECK (weight_per_metre > 0),
    net_weight_kg NUMERIC(19,4) NOT NULL,
    scrap_metres NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (scrap_metres >= 0),
    scrap_weight_kg NUMERIC(19,4) NOT NULL DEFAULT 0,
    running_hours NUMERIC(6,2) NOT NULL DEFAULT 0,
    overtime_hours NUMERIC(6,2) NOT NULL DEFAULT 0,
    remarks TEXT,
    production_entry_id UUID REFERENCES production_entries(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID,
    updated_by UUID,
    is_active BOOLEAN NOT NULL DEFAULT true,
    deleted_at TIMESTAMPTZ,
    deleted_by UUID
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_ccd_cutting_packing_number
    ON ccd_cutting_packing_entries (company_id, entry_number)`,
  `CREATE INDEX IF NOT EXISTS idx_ccd_cutting_packing_date
    ON ccd_cutting_packing_entries (company_id, entry_date)`,
  `CREATE INDEX IF NOT EXISTS idx_ccd_cutting_packing_daily
    ON ccd_cutting_packing_entries (production_entry_id)`,
  // No foreign keys: Sales replaces the lines of an order when it is edited (with the same ids), which a key would refuse.
  `ALTER TABLE ccd_cutting_packing_entries
    ADD COLUMN IF NOT EXISTS customer_id UUID,
    ADD COLUMN IF NOT EXISTS sales_order_id UUID,
    ADD COLUMN IF NOT EXISTS sales_order_item_id UUID`,
  `CREATE INDEX IF NOT EXISTS idx_ccd_cutting_packing_order_item
    ON ccd_cutting_packing_entries (sales_order_item_id) WHERE sales_order_item_id IS NOT NULL`,
];

export async function ensureCuttingPackingSchema(runner: Runner): Promise<void> {
  for (const sql of CUTTING_PACKING_SCHEMA_SQL) await runner.query(sql);
}

export async function dropCuttingPackingSchema(runner: Runner): Promise<void> {
  await runner.query('DROP TABLE IF EXISTS ccd_cutting_packing_entries');
}
