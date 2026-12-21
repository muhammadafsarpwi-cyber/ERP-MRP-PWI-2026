/**
 * Machine Preventive Checklist tables. Creates only its own four tables and indexes;
 * it never alters job card, PM or machine rows.
 *
 * Idempotent: MachineChecklistService.onModuleInit applies it at start-up and
 * migration 1844000000000 records it.
 */
type Runner = { query: (sql: string, params?: any[]) => Promise<any> };

const AUDIT = `
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID,
  updated_by UUID,
  is_active BOOLEAN NOT NULL DEFAULT true`;
const SOFT_DELETE = `,
  deleted_at TIMESTAMPTZ,
  deleted_by UUID`;

export const MACHINE_CHECKLIST_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS machine_checklist_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL,
    machine_id UUID NOT NULL REFERENCES machines(id),
    division_id UUID,
    title VARCHAR(255) NOT NULL DEFAULT 'Preventive Checklist',
    notes TEXT,${AUDIT}${SOFT_DELETE}
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_machine_checklist_templates_machine
    ON machine_checklist_templates (machine_id) WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_machine_checklist_templates_company ON machine_checklist_templates (company_id)`,
  `CREATE TABLE IF NOT EXISTS machine_checklist_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id UUID NOT NULL REFERENCES machine_checklist_templates(id) ON DELETE CASCADE,
    machine_id UUID NOT NULL REFERENCES machines(id),
    sequence_no INTEGER NOT NULL DEFAULT 1,
    check_point_title VARCHAR(255) NOT NULL,
    inspection_method_or_standard TEXT,
    frequency VARCHAR(10) NOT NULL CHECK (frequency IN ('DAILY', 'WEEKLY', 'MONTHLY')),
    is_critical BOOLEAN NOT NULL DEFAULT false,${AUDIT}${SOFT_DELETE}
  )`,
  `CREATE INDEX IF NOT EXISTS idx_machine_checklist_items_machine
    ON machine_checklist_items (machine_id, frequency, sequence_no)`,
  `CREATE TABLE IF NOT EXISTS machine_checklist_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL,
    machine_id UUID NOT NULL REFERENCES machines(id),
    division_id UUID,
    template_id UUID REFERENCES machine_checklist_templates(id) ON DELETE SET NULL,
    inspection_date DATE NOT NULL,
    frequency VARCHAR(10) NOT NULL CHECK (frequency IN ('DAILY', 'WEEKLY', 'MONTHLY')),
    shift VARCHAR(20) NOT NULL DEFAULT 'GENERAL',
    inspected_by_name VARCHAR(120) NOT NULL,
    overall_status VARCHAR(12) NOT NULL CHECK (overall_status IN ('PASS', 'ATTENTION', 'FAIL')),
    remarks TEXT,
    ok_count INTEGER NOT NULL DEFAULT 0,
    attention_count INTEGER NOT NULL DEFAULT 0,
    fail_count INTEGER NOT NULL DEFAULT 0,
    job_card_id UUID,${AUDIT}${SOFT_DELETE}
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_machine_checklist_logs_run
    ON machine_checklist_logs (machine_id, inspection_date, frequency, shift) WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_machine_checklist_logs_division_date ON machine_checklist_logs (division_id, inspection_date)`,
  `CREATE INDEX IF NOT EXISTS idx_machine_checklist_logs_machine_date ON machine_checklist_logs (machine_id, inspection_date)`,
  `CREATE TABLE IF NOT EXISTS machine_checklist_log_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    log_id UUID NOT NULL REFERENCES machine_checklist_logs(id) ON DELETE CASCADE,
    item_id UUID REFERENCES machine_checklist_items(id) ON DELETE SET NULL,
    sequence_no INTEGER NOT NULL DEFAULT 1,
    check_point_title VARCHAR(255) NOT NULL,
    inspection_method_or_standard TEXT,
    is_critical BOOLEAN NOT NULL DEFAULT false,
    status VARCHAR(12) NOT NULL CHECK (status IN ('OK', 'ATTENTION', 'FAIL')),
    reading_or_note VARCHAR(500),${AUDIT}
  )`,
  `CREATE INDEX IF NOT EXISTS idx_machine_checklist_log_items_log ON machine_checklist_log_items (log_id)`,
];

export async function ensureMachineChecklistSchema(runner: Runner): Promise<void> {
  for (const sql of MACHINE_CHECKLIST_SCHEMA_SQL) await runner.query(sql);
}

export async function dropMachineChecklistSchema(runner: Runner): Promise<void> {
  for (const table of ['machine_checklist_log_items', 'machine_checklist_logs', 'machine_checklist_items', 'machine_checklist_templates']) {
    await runner.query(`DROP TABLE IF EXISTS ${table}`);
  }
}
