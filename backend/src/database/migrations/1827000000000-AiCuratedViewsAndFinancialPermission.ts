import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * AI assistant — curated report views + data permissions (audit H2, H4, H5, H7).
 *
 * 1. Read-only `ai_v_*` views that pre-join the newer modules so the LLM can
 *    answer them accurately. Every view exposes `company_id` and (where the
 *    data model has one) `division_id`, so the AI SQL guard applies company
 *    and division scoping to the view exactly as to a table. Money columns
 *    keep money-word names (`*_cost`, `*_amount`, `*_balance`, `*_value`) so
 *    the financial column mask hides them from users without cost authority.
 *
 *      ai_v_production_ledger      dept/item/machine production, scrap, downtime
 *      ai_v_store_stock            stock balances (is_store_item, reorder flag)
 *      ai_v_store_issues           store issues to departments / machines
 *      ai_v_tool_runs              machine tooling / belt / component life runs
 *      ai_v_job_cards              maintenance job cards (open flag, downtime)
 *      ai_v_customer_credit        customer credit hold & outstanding position
 *      ai_v_customer_aging         open invoices with aging buckets
 *      ai_v_sales_orders           sales orders with customer names
 *      ai_v_sales_deliveries       dispatches with order & customer
 *      ai_v_purchase_orders        POs with supplier, division, import ETA
 *      ai_v_purchase_requisitions  requisitions with status & dates
 *
 *    The sales views read the `erp_sales` schema, which `erp_ai_reader` cannot
 *    access directly: views run with their owner's rights, so the AI sees only
 *    the curated columns, never the raw schema.
 *
 * 2. Permissions `ai.financial.view` (Super Admin, Admin, Finance, Management)
 *    and `ai.sql.view` (Super Admin, Admin).
 */
export class AiCuratedViewsAndFinancialPermission1827000000000 implements MigrationInterface {
  name = 'AiCuratedViewsAndFinancialPermission1827000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of VIEW_DEFINITIONS) {
      await queryRunner.query(sql);
    }

    const readerExists = (await queryRunner.query(
      `SELECT 1 FROM pg_roles WHERE rolname = 'erp_ai_reader'`,
    )) as unknown[];
    if (readerExists.length > 0) {
      for (const view of VIEW_NAMES) {
        await queryRunner.query(`GRANT SELECT ON public.${view} TO erp_ai_reader`);
      }
    }

    await queryRunner.query(`
      INSERT INTO permissions (permission_code, name, module, resource, action, description, status, created_at, updated_at)
      VALUES
        ('ai.financial.view',
         'AI Assistant — View financial data',
         'ai', 'assistant', 'financial_view',
         'Allows the AI assistant to show costs, prices, amounts, balances, ledgers and payroll. Without it these are masked.',
         'ACTIVE', NOW(), NOW()),
        ('ai.sql.view',
         'AI Assistant — View generated SQL',
         'ai', 'assistant', 'sql_view',
         'Shows the generated SQL and detailed database errors in AI answers.',
         'ACTIVE', NOW(), NOW())
      ON CONFLICT DO NOTHING
    `);

    await this.grant(queryRunner, 'ai.financial.view', ['SUPER_ADMIN', 'ADMIN', 'FINANCE', 'MANAGEMENT']);
    await this.grant(queryRunner, 'ai.sql.view', ['SUPER_ADMIN', 'ADMIN']);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const view of [...VIEW_NAMES].reverse()) {
      await queryRunner.query(`DROP VIEW IF EXISTS public.${view}`);
    }
    await queryRunner.query(`
      DELETE FROM role_permissions
       WHERE permission_id IN (SELECT id FROM permissions WHERE permission_code IN ('ai.financial.view', 'ai.sql.view'))
    `);
    await queryRunner.query(
      `DELETE FROM permissions WHERE permission_code IN ('ai.financial.view', 'ai.sql.view')`,
    );
  }

  private async grant(queryRunner: QueryRunner, code: string, roleCodes: string[]): Promise<void> {
    await queryRunner.query(
      `
      INSERT INTO role_permissions (id, role_id, permission_id, status, is_active, created_at, updated_at)
      SELECT gen_random_uuid(), r.id, p.id, 'ACTIVE', true, NOW(), NOW()
        FROM roles r
        JOIN permissions p ON p.permission_code = $1
       WHERE r.role_code = ANY ($2::text[])
         AND r.status = 'ACTIVE'
         AND NOT EXISTS (
           SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = p.id
         )
      `,
      [code, roleCodes],
    );
  }
}

const VIEW_NAMES = [
  'ai_v_production_ledger',
  'ai_v_store_stock',
  'ai_v_store_issues',
  'ai_v_tool_runs',
  'ai_v_job_cards',
  'ai_v_customer_credit',
  'ai_v_customer_aging',
  'ai_v_sales_orders',
  'ai_v_sales_deliveries',
  'ai_v_purchase_orders',
  'ai_v_purchase_requisitions',
] as const;

const VIEW_DEFINITIONS: string[] = [
  `CREATE OR REPLACE VIEW public.ai_v_production_ledger AS
   SELECT pe.id                AS entry_id,
          pe.company_id,
          pe.division_id,
          dv.division_code,
          dv.name               AS division_name,
          pe.department_id,
          d.name                AS department_name,
          d.department_type,
          pe.entry_date,
          pe.entry_number,
          sh.name               AS shift_name,
          pe.machine_id,
          m.machine_code,
          m.machine_name,
          COALESCE(pe.machine_no, m.machine_number) AS machine_no,
          pe.item_id,
          i.item_code,
          i.name                AS item_name,
          u.code                AS uom,
          pe.target_quantity,
          COALESCE(pe.calculated_target, pe.target_quantity) AS effective_target,
          pe.actual_quantity,
          pe.scrap_quantity,
          pe.process_scrap_kg,
          CASE WHEN COALESCE(pe.actual_quantity, 0) + COALESCE(pe.scrap_quantity, 0) > 0
               THEN ROUND(COALESCE(pe.scrap_quantity, 0) * 100.0
                          / (COALESCE(pe.actual_quantity, 0) + COALESCE(pe.scrap_quantity, 0)), 2)
          END                   AS scrap_percentage,
          pe.achievement_percentage,
          pe.efficiency_percentage,
          pe.running_hours,
          pe.downtime_hours,
          pe.downtime_reason,
          pe.overtime_hours,
          pe.operator_name,
          pe.supervisor_name,
          pe.packing_mode,
          pe.created_at
     FROM public.production_entries pe
     LEFT JOIN public.divisions dv  ON dv.id = pe.division_id
     LEFT JOIN public.departments d ON d.id = pe.department_id
     LEFT JOIN public.shifts sh     ON sh.id = pe.shift_id
     LEFT JOIN public.machines m    ON m.id = pe.machine_id
     LEFT JOIN public.items i       ON i.id = pe.item_id
     LEFT JOIN public.uoms u        ON u.id = pe.uom_id
    WHERE pe.deleted_at IS NULL
      AND COALESCE(pe.is_active, true)`,

  `CREATE OR REPLACE VIEW public.ai_v_store_stock AS
   SELECT ib.company_id,
          w.division_id,
          dv.name               AS division_name,
          ib.warehouse_id,
          w.warehouse_code,
          w.name                AS warehouse_name,
          w.warehouse_type,
          ib.item_id,
          i.item_code,
          i.name                AS item_name,
          i.item_type,
          COALESCE(i.is_store_item, false) AS is_store_item,
          i.storage_location,
          u.code                AS uom,
          ib.on_hand,
          ib.reserved,
          ib.available,
          ib.quarantine_qty,
          ib.scrap_qty,
          i.reorder_level,
          i.minimum_stock_level,
          i.safety_stock_level,
          (COALESCE(i.reorder_level, 0) > 0 AND COALESCE(ib.available, 0) <= i.reorder_level) AS below_reorder_level,
          ib.average_cost,
          ROUND(COALESCE(ib.on_hand, 0) * COALESCE(ib.average_cost, ib.unit_cost, 0), 2) AS stock_value
     FROM public.inventory_balances ib
     JOIN public.items i            ON i.id = ib.item_id
     LEFT JOIN public.warehouses w  ON w.id = ib.warehouse_id
     LEFT JOIN public.divisions dv  ON dv.id = w.division_id
     LEFT JOIN public.uoms u        ON u.id = COALESCE(ib.uom_id, i.base_uom_id)
    WHERE COALESCE(ib.is_active, true)`,

  `CREATE OR REPLACE VIEW public.ai_v_store_issues AS
   SELECT mi.company_id,
          mi.division_id,
          dv.name               AS division_name,
          mi.issue_number,
          mi.issue_date,
          mi.status,
          st.store_name,
          mi.issued_to_department_id,
          td.name               AS issued_to_department,
          mil.line_number,
          mil.item_id,
          i.item_code,
          i.name                AS item_name,
          COALESCE(i.is_store_item, false) AS is_store_item,
          mil.quantity,
          u.code                AS uom,
          mil.machine_id,
          m.machine_code,
          m.machine_name,
          mil.slot_label,
          mi.purpose,
          mi.operator_name,
          mil.unit_cost,
          mil.total_cost
     FROM public.material_issues mi
     JOIN public.material_issue_lines mil ON mil.issue_id = mi.id
     LEFT JOIN public.divisions dv   ON dv.id = mi.division_id
     LEFT JOIN public.stores st      ON st.id = mi.store_id
     LEFT JOIN public.departments td ON td.id = mi.issued_to_department_id
     LEFT JOIN public.items i        ON i.id = mil.item_id
     LEFT JOIN public.uoms u         ON u.id = mil.uom_id
     LEFT JOIN public.machines m     ON m.id = mil.machine_id
    WHERE mi.deleted_at IS NULL`,

  `CREATE OR REPLACE VIEW public.ai_v_tool_runs AS
   SELECT cc.id                AS run_id,
          cc.company_id,
          m.division_id,
          dv.name               AS division_name,
          m.department_id,
          d.name                AS department_name,
          cc.machine_id,
          m.machine_code,
          m.machine_name,
          cc.component_id,
          mc.component_name,
          mc.component_code,
          mc.component_type,
          cc.slot_label,
          cc.run_number,
          cc.old_tool_code,
          cc.new_tool_code,
          cc.new_tool_description,
          cc.change_date,
          cc.reason,
          cc.condition_status,
          cc.lifecycle_status,
          cc.production_since_previous,
          cc.accumulated_life_before_current_session,
          mc.expected_life_quantity,
          CASE WHEN COALESCE(mc.expected_life_quantity, 0) > 0
               THEN ROUND(COALESCE(cc.production_since_previous, 0) * 100.0 / mc.expected_life_quantity, 1)
          END                   AS life_used_percent,
          cc.closed_at,
          cc.last_operator_name,
          cc.job_card_id,
          cc.pm_job_card_id,
          cc.unit_cost
     FROM public.component_changes cc
     LEFT JOIN public.machines m            ON m.id = cc.machine_id
     LEFT JOIN public.divisions dv          ON dv.id = m.division_id
     LEFT JOIN public.departments d         ON d.id = m.department_id
     LEFT JOIN public.machine_components mc ON mc.id = cc.component_id
    WHERE COALESCE(cc.is_active, true)`,

  `CREATE OR REPLACE VIEW public.ai_v_job_cards AS
   SELECT jc.id                AS job_card_id,
          jc.company_id,
          jc.division_id,
          dv.name               AS division_name,
          jc.job_card_no,
          jc.machine_id,
          m.machine_code,
          m.machine_name,
          m.department_id       AS machine_department_id,
          md.name               AS machine_department,
          ad.name               AS assigned_department,
          jc.maintenance_type,
          jc.priority,
          jc.current_status,
          (jc.current_status NOT IN ('COMPLETED', 'CLOSED', 'VERIFIED', 'APPROVED', 'CANCELLED', 'REJECTED')) AS is_open,
          jc.complaint,
          jc.diagnosis,
          jc.corrective_action,
          jc.requested_at,
          jc.started_at,
          jc.completed_at,
          jc.closed_at,
          jc.downtime_start,
          jc.downtime_end,
          jc.downtime_minutes,
          CASE WHEN jc.current_status NOT IN ('COMPLETED', 'CLOSED', 'VERIFIED', 'APPROVED', 'CANCELLED', 'REJECTED')
               THEN ROUND(EXTRACT(EPOCH FROM (NOW() - jc.requested_at)) / 86400.0, 1)
          END                   AS open_age_days,
          jc.holds_machine_status,
          jc.confirmed_parts_cost,
          jc.confirmed_labour_cost,
          jc.confirmed_total_cost
     FROM public.maintenance_job_cards jc
     LEFT JOIN public.divisions dv   ON dv.id = jc.division_id
     LEFT JOIN public.machines m     ON m.id = jc.machine_id
     LEFT JOIN public.departments md ON md.id = m.department_id
     LEFT JOIN public.departments ad ON ad.id = jc.assigned_department_id
    WHERE jc.deleted_at IS NULL`,

  `CREATE OR REPLACE VIEW public.ai_v_customer_credit AS
   SELECT c.id                 AS customer_id,
          c.company_id,
          c.division_id,
          dv.name               AS division_name,
          c.customer_code,
          c.company_name        AS customer_name,
          c.city,
          c.status,
          COALESCE(c.credit_hold, false) AS credit_hold,
          c.credit_hold_reason,
          c.credit_days,
          c.payment_terms,
          c.credit_limit,
          c.opening_balance,
          c.opening_balance_type,
          COALESCE(inv.open_invoice_count, 0) AS open_invoice_count,
          COALESCE(inv.overdue_invoice_count, 0) AS overdue_invoice_count,
          inv.oldest_due_date,
          inv.max_days_overdue,
          COALESCE(inv.outstanding_balance, 0) AS outstanding_balance,
          COALESCE(inv.overdue_balance, 0)     AS overdue_balance
     FROM erp_sales.customers c
     LEFT JOIN public.divisions dv ON dv.id = c.division_id
     LEFT JOIN LATERAL (
       SELECT COUNT(*)                                                   AS open_invoice_count,
              COUNT(*) FILTER (WHERE si.due_date < CURRENT_DATE)         AS overdue_invoice_count,
              MIN(si.due_date)                                           AS oldest_due_date,
              MAX(GREATEST(CURRENT_DATE - si.due_date, 0))               AS max_days_overdue,
              SUM(si.balance)                                            AS outstanding_balance,
              SUM(si.balance) FILTER (WHERE si.due_date < CURRENT_DATE)  AS overdue_balance
         FROM erp_sales.sales_invoices si
        WHERE si.customer_id = c.id
          AND si.deleted_at IS NULL
          AND COALESCE(si.balance, 0) > 0
     ) inv ON true
    WHERE COALESCE(c.is_active, true)`,

  `CREATE OR REPLACE VIEW public.ai_v_customer_aging AS
   SELECT si.company_id,
          si.division_id,
          dv.name               AS division_name,
          c.customer_code,
          c.company_name        AS customer_name,
          COALESCE(c.credit_hold, false) AS credit_hold,
          si.invoice_no,
          si.invoice_date,
          si.due_date,
          si.status,
          GREATEST(CURRENT_DATE - si.due_date, 0) AS days_overdue,
          CASE
            WHEN si.due_date IS NULL OR si.due_date >= CURRENT_DATE THEN 'Current'
            WHEN CURRENT_DATE - si.due_date <= 30 THEN '1-30 days'
            WHEN CURRENT_DATE - si.due_date <= 60 THEN '31-60 days'
            WHEN CURRENT_DATE - si.due_date <= 90 THEN '61-90 days'
            ELSE 'Over 90 days'
          END                   AS aging_bucket,
          si.total_amount,
          si.paid_amount,
          si.balance            AS outstanding_balance
     FROM erp_sales.sales_invoices si
     JOIN erp_sales.customers c   ON c.id = si.customer_id
     LEFT JOIN public.divisions dv ON dv.id = si.division_id
    WHERE si.deleted_at IS NULL
      AND COALESCE(si.balance, 0) > 0`,

  `CREATE OR REPLACE VIEW public.ai_v_sales_orders AS
   SELECT so.company_id,
          so.division_id,
          dv.name               AS division_name,
          so.order_number,
          so.order_date,
          so.delivery_date,
          so.status,
          so.customer_po,
          c.customer_code,
          c.company_name        AS customer_name,
          so.currency,
          so.subtotal,
          so.total_amount,
          so.created_at
     FROM erp_sales.sales_orders so
     LEFT JOIN erp_sales.customers c ON c.id = so.customer_id
     LEFT JOIN public.divisions dv   ON dv.id = so.division_id
    WHERE so.deleted_at IS NULL`,

  `CREATE OR REPLACE VIEW public.ai_v_sales_deliveries AS
   SELECT sd.company_id,
          so.division_id,
          dv.name               AS division_name,
          sd.delivery_number,
          sd.delivery_date,
          sd.status,
          sd.gate_pass_number,
          sd.customer_po,
          so.order_number,
          c.customer_code,
          c.company_name        AS customer_name,
          w.name                AS warehouse_name,
          sd.total_amount
     FROM erp_sales.sales_deliveries sd
     LEFT JOIN erp_sales.sales_orders so ON so.id = sd.sales_order_id
     LEFT JOIN erp_sales.customers c     ON c.id = sd.customer_id
     LEFT JOIN public.warehouses w       ON w.id = sd.warehouse_id
     LEFT JOIN public.divisions dv       ON dv.id = so.division_id
    WHERE sd.deleted_at IS NULL`,

  `CREATE OR REPLACE VIEW public.ai_v_purchase_orders AS
   SELECT po.company_id,
          po.division_id,
          dv.name               AS division_name,
          po.po_code,
          po.order_date,
          po.expected_delivery_date,
          po.status,
          s.supplier_code,
          s.name                AS supplier_name,
          pr.requisition_code,
          w.name                AS warehouse_name,
          po.purchase_origin,
          po.import_cargo_type,
          po.incoterm,
          po.import_stage,
          po.production_ready_date,
          po.etd_date,
          po.eta_date,
          (po.eta_date - CURRENT_DATE) AS days_to_eta,
          po.eta_revision_count,
          po.currency_code,
          po.exchange_rate,
          po.total_amount,
          po.received_amount,
          po.invoiced_amount
     FROM public.purchase_orders po
     LEFT JOIN public.suppliers s               ON s.id = po.supplier_id
     LEFT JOIN public.purchase_requisitions pr  ON pr.id = po.requisition_id
     LEFT JOIN public.warehouses w              ON w.id = po.warehouse_id
     LEFT JOIN public.divisions dv              ON dv.id = po.division_id
    WHERE COALESCE(po.is_active, true)`,

  // Requisitions carry no division; it is derived from the warehouses on their
  // lines. A requisition with no resolvable division is visible only to users
  // with unrestricted division access (the guard's division filter is fail-closed).
  `CREATE OR REPLACE VIEW public.ai_v_purchase_requisitions AS
   SELECT pr.company_id,
          ln.division_id,
          dv.name               AS division_name,
          pr.requisition_code,
          pr.title,
          pr.request_type,
          pr.department,
          pr.status,
          pr.requested_delivery_date,
          pr.approved_at,
          pr.purchase_origin,
          pr.expected_etd,
          pr.expected_eta,
          COALESCE(ln.line_count, 0)     AS line_count,
          COALESCE(ln.total_quantity, 0) AS total_quantity,
          COALESCE(po.po_count, 0)       AS purchase_order_count,
          ln.estimated_total_price
     FROM public.purchase_requisitions pr
     LEFT JOIN LATERAL (
       SELECT COUNT(*)                     AS line_count,
              SUM(l.quantity)              AS total_quantity,
              SUM(l.estimated_total_price) AS estimated_total_price,
              (ARRAY_AGG(w.division_id) FILTER (WHERE w.division_id IS NOT NULL))[1] AS division_id
         FROM public.purchase_requisition_lines l
         LEFT JOIN public.warehouses w ON w.id = l.warehouse_id
        WHERE l.requisition_id = pr.id
     ) ln ON true
     LEFT JOIN LATERAL (
       SELECT COUNT(*) AS po_count FROM public.purchase_orders p WHERE p.requisition_id = pr.id
     ) po ON true
     LEFT JOIN public.divisions dv ON dv.id = ln.division_id
    WHERE COALESCE(pr.is_active, true)`,
];
