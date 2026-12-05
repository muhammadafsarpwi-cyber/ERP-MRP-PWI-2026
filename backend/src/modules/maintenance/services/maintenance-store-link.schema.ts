/**
 * Phase 1 (C1-C3) schema for the Maintenance <-> Store integration.
 *
 * - Job card spare parts carry the Store Issue Note (SIN) they were issued
 *   through (or the existing SIN line they were linked to), plus who reversed
 *   them and why.
 * - Job cards carry cancel details and whether they placed the machine into
 *   MAINTENANCE status (so only those cards restore it).
 *
 * Idempotent: MaintenanceJobCardService.onModuleInit applies it at start-up and
 * migration 1823000000000 records it.
 */
type Runner = { query: (sql: string, params?: any[]) => Promise<any> };

export async function ensureMaintenanceStoreLinkSchema(runner: Runner): Promise<void> {
  await runner.query(`
    ALTER TABLE maintenance_job_card_parts ALTER COLUMN item_id DROP NOT NULL;
    ALTER TABLE maintenance_job_card_parts ALTER COLUMN uom_id DROP NOT NULL;
    ALTER TABLE maintenance_job_card_parts ADD COLUMN IF NOT EXISTS part_name VARCHAR(255);
    ALTER TABLE maintenance_job_card_parts ADD COLUMN IF NOT EXISTS part_code VARCHAR(100);
    ALTER TABLE maintenance_job_card_parts ADD COLUMN IF NOT EXISTS uom_code VARCHAR(30) DEFAULT 'Pcs';
    ALTER TABLE maintenance_job_card_parts ADD COLUMN IF NOT EXISTS stock_status VARCHAR(40) DEFAULT 'IN_STOCK';
    ALTER TABLE maintenance_job_card_parts ADD COLUMN IF NOT EXISTS issue_source VARCHAR(20);
    ALTER TABLE maintenance_job_card_parts ADD COLUMN IF NOT EXISTS store_id UUID;
    ALTER TABLE maintenance_job_card_parts ADD COLUMN IF NOT EXISTS store_issue_id UUID;
    ALTER TABLE maintenance_job_card_parts ADD COLUMN IF NOT EXISTS store_issue_line_id UUID;
    ALTER TABLE maintenance_job_card_parts ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ;
    ALTER TABLE maintenance_job_card_parts ADD COLUMN IF NOT EXISTS reversed_by UUID;
    ALTER TABLE maintenance_job_card_parts ADD COLUMN IF NOT EXISTS reversal_reason TEXT;
    CREATE INDEX IF NOT EXISTS idx_mjc_parts_store_issue ON maintenance_job_card_parts (store_issue_id);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_mjc_parts_active_sin_line
      ON maintenance_job_card_parts (store_issue_line_id)
      WHERE store_issue_line_id IS NOT NULL AND deleted_at IS NULL;


    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS cancelled_by UUID;
    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS holds_machine_status BOOLEAN NOT NULL DEFAULT false;
  `);
}

export async function dropMaintenanceStoreLinkSchema(runner: Runner): Promise<void> {
  await runner.query(`
    DROP INDEX IF EXISTS uq_mjc_parts_active_sin_line;
    DROP INDEX IF EXISTS idx_mjc_parts_store_issue;
    ALTER TABLE maintenance_job_card_parts
      DROP COLUMN IF EXISTS issue_source,
      DROP COLUMN IF EXISTS store_id,
      DROP COLUMN IF EXISTS store_issue_id,
      DROP COLUMN IF EXISTS store_issue_line_id,
      DROP COLUMN IF EXISTS reversed_at,
      DROP COLUMN IF EXISTS reversed_by,
      DROP COLUMN IF EXISTS reversal_reason;
    ALTER TABLE maintenance_job_card_work_logs DROP COLUMN IF EXISTS hourly_rate, DROP COLUMN IF EXISTS labour_cost;
    ALTER TABLE maintenance_technicians DROP COLUMN IF EXISTS hourly_rate;
    ALTER TABLE maintenance_job_cards
      DROP COLUMN IF EXISTS cancelled_at,
      DROP COLUMN IF EXISTS cancelled_by,
      DROP COLUMN IF EXISTS cancel_reason,
      DROP COLUMN IF EXISTS holds_machine_status;
  `);
}

/**
 * Phase 1b: pre-close parts / material cost confirmation and Administrator reopen details on
 * job cards. Idempotent: applied at start-up and by migration 1824000000000.
 */
export async function ensureJobCardCloseoutSchema(runner: Runner): Promise<void> {
  await runner.query(`
    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS cost_confirmed_at TIMESTAMPTZ;
    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS cost_confirmed_by UUID;
    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS confirmed_parts_cost NUMERIC(15,2);
    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS confirmed_total_cost NUMERIC(15,2);
    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ;
    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS reopened_by UUID;
    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS reopen_reason TEXT;
    ALTER TABLE maintenance_job_cards ADD COLUMN IF NOT EXISTS book_number VARCHAR(50);
    CREATE INDEX IF NOT EXISTS idx_mjc_book_number
      ON maintenance_job_cards (book_number)
      WHERE book_number IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_mjc_machine_active_status
      ON maintenance_job_cards (machine_id, current_status)
      WHERE deleted_at IS NULL;
  `);
}

export async function dropJobCardCloseoutSchema(runner: Runner): Promise<void> {
  await runner.query(`
    DROP INDEX IF EXISTS idx_mjc_machine_active_status;
    ALTER TABLE maintenance_job_cards
      DROP COLUMN IF EXISTS cost_confirmed_at,
      DROP COLUMN IF EXISTS cost_confirmed_by,
      DROP COLUMN IF EXISTS confirmed_parts_cost,
      DROP COLUMN IF EXISTS confirmed_total_cost,
      DROP COLUMN IF EXISTS reopened_at,
      DROP COLUMN IF EXISTS reopened_by,
      DROP COLUMN IF EXISTS reopen_reason;
  `);
}

/**
 * Maintenance Phase 2: usage-based component life alarms and preventive
 * maintenance job cards.
 *
 *   machine_components.auto_pm_on_life_end - raise a PM job card automatically
 *       when the component reaches 100 % of its target life
 *   component_changes.pm_job_card_id / pm_raised_at - the PM job card raised for
 *       a component run, so a run never gets a duplicate
 *
 * Idempotent: applied at start-up and by migration 1825000000000.
 */
export async function ensureComponentLifePmSchema(runner: Runner): Promise<void> {
  await runner.query(`
    ALTER TABLE machine_components ADD COLUMN IF NOT EXISTS auto_pm_on_life_end BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE component_changes ADD COLUMN IF NOT EXISTS pm_job_card_id UUID;
    ALTER TABLE component_changes ADD COLUMN IF NOT EXISTS pm_raised_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS idx_component_changes_pm_job_card
      ON component_changes (pm_job_card_id)
      WHERE pm_job_card_id IS NOT NULL;
  `);
}

export async function dropComponentLifePmSchema(runner: Runner): Promise<void> {
  await runner.query(`
    DROP INDEX IF EXISTS idx_component_changes_pm_job_card;
    ALTER TABLE component_changes
      DROP COLUMN IF EXISTS pm_job_card_id,
      DROP COLUMN IF EXISTS pm_raised_at;
    ALTER TABLE machine_components DROP COLUMN IF EXISTS auto_pm_on_life_end;
  `);
}
