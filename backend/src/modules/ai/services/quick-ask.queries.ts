// Only these static statements can reach the reader. Neither user text nor
// provider output supplies SQL, identifiers, predicates or ordering.
const scope = `
  WITH scope AS (
    SELECT id, division_code AS division FROM public.divisions
    WHERE company_id = $1 AND division_code IN ('DIV-001-SPI','DIV-002-CCD')
      AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
      AND ($3::text IS NULL OR division_code = $3)
  ), filters AS (
    SELECT lower($4::text) AS item, lower($5::text) AS place, lower($6::text) AS customer,
           $7::date AS start_day, $8::date AS end_day, $9::boolean AS pending_only
  )`;

const itemMatch = `strpos(lower(concat_ws(' ', i.item_code, i.name)), f.item) > 0`;
const salesFields = `d.division, s.customer, s.customer_code, i.item_code, i.name AS item,
  u.code AS unit, i.packaging_size`;

const issues = `
  FROM public.material_issues m
  JOIN scope d ON d.id = m.division_id
  JOIN public.material_issue_lines l ON l.issue_id = m.id
  JOIN public.items i ON i.id = l.item_id AND i.company_id = $1
  JOIN public.uoms u ON u.id = COALESCE(l.uom_id, i.base_uom_id)
  JOIN public.stores st ON st.id = m.store_id AND st.company_id = $1
  LEFT JOIN public.warehouses w ON w.id = st.warehouse_id AND w.company_id = $1
  LEFT JOIN public.departments dep ON dep.id = COALESCE(m.issued_to_department_id, m.department_id)
    AND dep.company_id = $1
  LEFT JOIN public.item_categories cat ON cat.id = i.category_id AND cat.company_id = $1
  CROSS JOIN filters f
  WHERE m.company_id = $1 AND m.deleted_at IS NULL AND upper(m.status) = 'POSTED'
    AND m.issue_date BETWEEN f.start_day AND f.end_day AND ${itemMatch}
    AND strpos(lower(concat_ws(' ', dep.name, st.store_name, w.name)), f.place) > 0`;

export const quickQueries = {
  stock_level: `
    SELECT d.division, i.item_code, i.name AS item, w.name AS warehouse, w.warehouse_code,
           u.code AS unit, sum(b.on_hand) AS on_hand, sum(b.available) AS available
    FROM public.inventory_balances b
    JOIN public.warehouses w ON w.id = b.warehouse_id AND w.company_id = $1
    JOIN scope d ON d.id = w.division_id
    JOIN public.items i ON i.id = b.item_id AND i.company_id = $1
    JOIN public.uoms u ON u.id = COALESCE(b.uom_id, i.base_uom_id)
    CROSS JOIN filters f
    WHERE b.company_id = $1
      AND (strpos(lower(i.item_code), f.item) > 0
        OR strpos(lower(regexp_replace(i.name, '[[:space:]]+', ' ', 'g')), f.item) > 0)
      AND strpos(lower(concat_ws(' ', w.warehouse_code, w.name)), f.place) > 0
    GROUP BY 1,2,3,4,5,6, f.item
    ORDER BY (lower(i.item_code) = f.item OR lower(i.name) = f.item) DESC, 2, 4, 5, 6`,

  sales_balance: `
    SELECT ${salesFields}, sum(s.quantity) AS ordered, sum(s.dispatched) AS dispatched,
           sum(s.pending) AS pending
    FROM public.quick_ask_order_quantities s
    JOIN scope d ON d.id = s.division_id
    JOIN public.items i ON i.id = s.item_id AND i.company_id = $1
    JOIN public.uoms u ON u.id = COALESCE(s.uom_id, i.sales_uom_id, i.base_uom_id)
    CROSS JOIN filters f
    WHERE s.company_id = $1 AND s.order_date BETWEEN f.start_day AND f.end_day
      AND strpos(lower(concat_ws(' ', s.customer_code, s.customer, s.order_number)), f.customer) > 0
      AND ${itemMatch} AND (NOT f.pending_only OR s.pending > 0)
    GROUP BY 1,2,3,4,5,6,7 ORDER BY 10 DESC, 2, 4`,

  dispatch: `
    SELECT d.division, s.customer_name AS customer, s.customer_code, s.item_code,
           s.item_name AS item, s.uom AS unit, i.packaging_size, sum(s.dispatched_quantity) AS dispatched
    FROM public.ai_v_sales_dispatch_lines s
    JOIN scope d ON d.id = s.division_id
    LEFT JOIN LATERAL (
      SELECT packaging_size FROM public.items
      WHERE company_id = $1 AND item_code = s.item_code AND (division_id = d.id OR division_id IS NULL)
      ORDER BY division_id NULLS LAST LIMIT 1
    ) i ON true
    CROSS JOIN filters f
    WHERE s.company_id = $1 AND s.delivery_date BETWEEN f.start_day AND f.end_day
      AND strpos(lower(concat_ws(' ', s.customer_code, s.customer_name, s.order_number)), f.customer) > 0
      AND strpos(lower(concat_ws(' ', s.item_code, s.item_name)), f.item) > 0
    GROUP BY 1,2,3,4,5,6,7 ORDER BY 8 DESC, 2, 4`,

  overdue_invoices: `
    SELECT d.division, a.customer_name, a.customer_code, a.invoice_no, a.due_date::text,
           a.outstanding_balance, 'PKR' AS currency
    FROM public.ai_v_customer_aging a JOIN scope d ON d.id = a.division_id
    CROSS JOIN filters f
    WHERE a.company_id = $1 AND a.due_date < (now() AT TIME ZONE 'Asia/Karachi')::date
      AND a.due_date BETWEEN f.start_day AND f.end_day
      AND upper(a.status) NOT IN ('DRAFT','CANCELLED','CANCELED','VOID','REJECTED','PAID')
      AND strpos(lower(concat_ws(' ', a.customer_code, a.customer_name, a.invoice_no)), f.customer) > 0
    ORDER BY a.due_date, a.invoice_no`,

  production: `
    SELECT d.division, dep.name AS stage, u.code AS unit,
           sum(CASE WHEN l.id IS NULL THEN p.actual_quantity ELSE l.actual_quantity END) AS output
    FROM public.production_entries p
    JOIN scope d ON d.id = p.division_id
    JOIN public.departments dep ON dep.id = p.department_id AND dep.company_id = $1
    LEFT JOIN public.production_entry_items l ON l.production_entry_id = p.id
      AND l.company_id = $1 AND l.entry_kind = 'OUTPUT' AND l.deleted_at IS NULL AND l.is_active
    JOIN public.items i ON i.id = COALESCE(l.item_id, p.item_id) AND i.company_id = $1
    JOIN public.uoms u ON u.id = COALESCE(l.uom_id, p.uom_id, i.base_uom_id)
    CROSS JOIN filters f
    WHERE p.company_id = $1 AND p.deleted_at IS NULL AND p.is_active
      AND p.entry_date BETWEEN f.start_day AND f.end_day AND ${itemMatch}
      AND strpos(lower(dep.name), f.place) > 0
    GROUP BY 1,2,3
    ORDER BY 1, array_position(ARRAY['straightener','swagging','spoke','spoke plating','spoke packing',
      'flattening','spiral','pvc','packing','cutting & packing'], lower(dep.name)), 2,3`,

  store_issues: `
    SELECT d.division, m.issue_date::text, m.issue_number, st.store_name, w.name AS warehouse,
           dep.name AS department, i.item_code, i.name AS item, l.quantity, u.code AS unit
    ${issues} ORDER BY m.issue_date DESC, m.issue_number DESC, l.line_number`,

  chemical_usage: `
    SELECT d.division, to_char(m.issue_date, 'YYYY-MM') AS month, dep.name AS department,
           w.name AS warehouse, i.item_code, i.name AS item, u.code AS unit, sum(l.quantity) AS issued,
           NULL::numeric AS consumed
    ${issues}
      AND (f.item <> '' OR concat_ws(' ', cat.name, cat.category_code, i.name, i.item_type) ILIKE '%chem%')
    GROUP BY 1,2,3,4,5,6,7
    UNION ALL
    SELECT d.division, to_char(p.entry_date, 'YYYY-MM'), dep.name, w.name, i.item_code, i.name,
           u.code, NULL::numeric, sum(l.actual_quantity)
    FROM public.production_entries p
    JOIN scope d ON d.id = p.division_id
    JOIN public.departments dep ON dep.id = p.department_id AND dep.company_id = $1
    JOIN public.production_entry_items l ON l.production_entry_id = p.id AND l.company_id = $1
      AND l.entry_kind = 'INPUT' AND l.is_active AND l.deleted_at IS NULL
    JOIN public.items i ON i.id = l.item_id AND i.company_id = $1
    JOIN public.uoms u ON u.id = COALESCE(l.uom_id, i.base_uom_id)
    LEFT JOIN public.warehouses w ON w.id = l.source_warehouse_id AND w.company_id = $1
    LEFT JOIN public.item_categories cat ON cat.id = i.category_id AND cat.company_id = $1
    CROSS JOIN filters f
    WHERE p.company_id = $1 AND p.is_active AND p.deleted_at IS NULL
      AND p.entry_date BETWEEN f.start_day AND f.end_day AND ${itemMatch}
      AND strpos(lower(concat_ws(' ', dep.name, w.name)), f.place) > 0
      AND (f.item <> '' OR concat_ws(' ', cat.name, cat.category_code, i.name, i.item_type) ILIKE '%chem%')
    GROUP BY 1,2,3,4,5,6,7 ORDER BY 2 DESC, 1,3,5`,
};

export type QuickTool = keyof typeof quickQueries;

export function quickSql(tool: QuickTool): string {
  return `${scope} ${quickQueries[tool]} LIMIT 41`;
}
