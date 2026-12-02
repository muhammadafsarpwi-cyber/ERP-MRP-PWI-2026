/**
 * H2 schema for machine tool runs per position / slot.
 *
 *   material_issue_lines.machine_id / slot_label  - relational machine + slot on SIN lines
 *   component_changes.slot_label / run_number / store_issue_line_id
 *   uq_component_changes_single_active_slot       - at most ONE open run per
 *       company + machine + component + slot (replaces the per-component index)
 *
 * Idempotent: used by migration 1822000000000 and at application start-up
 * (ToolLifecycleService.onModuleInit), matching the repository convention.
 */
export const TOOL_RUN_SLOT_SCHEMA_SQL: string[] = [
  `ALTER TABLE material_issue_lines
     ADD COLUMN IF NOT EXISTS machine_id UUID NULL,
     ADD COLUMN IF NOT EXISTS slot_label VARCHAR(60) NULL`,
  `CREATE INDEX IF NOT EXISTS idx_material_issue_lines_machine ON material_issue_lines (machine_id)`,
  `ALTER TABLE component_changes
     ADD COLUMN IF NOT EXISTS slot_label VARCHAR(60) NULL,
     ADD COLUMN IF NOT EXISTS run_number INT NULL,
     ADD COLUMN IF NOT EXISTS store_issue_line_id UUID NULL`,
  `DROP INDEX IF EXISTS uq_component_changes_single_active`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_component_changes_single_active_slot
     ON component_changes (company_id, machine_id, component_id, (UPPER(COALESCE(slot_label, ''))))
     WHERE closed_at IS NULL AND is_active = true`,
  `CREATE INDEX IF NOT EXISTS idx_component_changes_run_lookup
     ON component_changes (company_id, machine_id, component_id, (UPPER(COALESCE(slot_label, ''))), run_number)`,
  // Number existing runs 1, 2, 3... per machine + component + slot in mounting order.
  `WITH numbered AS (
     SELECT id, ROW_NUMBER() OVER (
              PARTITION BY company_id, machine_id, component_id, UPPER(COALESCE(slot_label, ''))
              ORDER BY change_date, changed_at, created_at) AS rn
       FROM component_changes
      WHERE is_active = true
   )
   UPDATE component_changes cc
      SET run_number = numbered.rn
     FROM numbered
    WHERE numbered.id = cc.id AND cc.run_number IS NULL`,
];

export async function ensureToolRunSlotSchema(runner: { query: (sql: string) => Promise<any> }): Promise<void> {
  for (const sql of TOOL_RUN_SLOT_SCHEMA_SQL) {
    await runner.query(sql);
  }
}
