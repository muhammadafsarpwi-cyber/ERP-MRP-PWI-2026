/**
 * Read-only figures for the Finance / Director Overview screen.
 *
 * Every query here is a plain SELECT. Errors propagate on purpose: a payables
 * query that failed must not be shown as "nothing owed".
 *
 * Amounts of different currencies are never added together. Purchase documents
 * keep their own currency; the general ledger is kept in base PKR.
 */
interface Queryable {
  query(sql: string, params?: unknown[]): Promise<any[]>;
}

const round2 = (n: unknown): number => Math.round((Number(n) || 0) * 100) / 100;

/** Rows due within this many days are listed, along with everything overdue. */
const DUE_WINDOW_DAYS = 15;

/**
 * PWI's own name as a supplier, reduced to letters and digits (same rule as
 * procurement/utils/inter-division-po.util.ts). Orders between PWI divisions
 * move no cash out of the company, so they are reported apart.
 */
const INTER_DIVISION_SUPPLIER = 'pakistanwireindustriespvtltd';

export type DueStatus = 'OVERDUE' | 'DUE_7' | 'DUE_15';

export interface SupplierDueRow {
  id: string;
  type: 'PURCHASE_ORDER' | 'SUPPLIER_INVOICE';
  documentNo: string;
  supplierName: string;
  dueDate: string;
  daysToDue: number;
  dueStatus: DueStatus;
  currency: string;
  amount: number;
}

export interface SupplierCommitmentCurrency {
  currency: string;
  /** Ordered from outside suppliers, not received yet. Includes PO tax, discount and freight. */
  openOrders: number;
  /** Received, supplier invoice not posted yet. Same basis as openOrders. */
  receivedNotBilled: number;
  /** Unpaid balance of posted supplier invoices. */
  unpaidInvoices: number;
  /** Open and unbilled value of orders between PWI divisions. Not part of the figures above. */
  interDivision: number;
}

export interface SupplierCommitments {
  asOf: string;
  currencies: SupplierCommitmentCurrency[];
  upcoming: SupplierDueRow[];
}

export async function loadSupplierCommitments(
  db: Queryable,
  companyId: string,
  divisionIds?: string[],
): Promise<SupplierCommitments> {
  const params: unknown[] = divisionIds ? [companyId, divisionIds] : [companyId];

  const [clockRows, poRows, invoiceRows] = await Promise.all([
    db.query(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date::text AS today`),
    // Line values are scaled by total / subtotal so tax, discount and freight
    // stay with the goods they belong to. Billing is netted per order, because
    // a supplier invoice can be posted without lines. Payments on invoices not
    // posted yet count as settled too: they have already left the cash balance.
    db.query(
      `WITH po AS (
         SELECT p.id, p.po_code, p.status,
                UPPER(COALESCE(NULLIF(TRIM(p.currency_code), ''), 'PKR')) AS currency,
                COALESCE(p.eta_date, p.expected_delivery_date) AS due_date,
                COALESCE(s.name, 'Supplier') AS supplier_name,
                regexp_replace(lower(COALESCE(s.name, '')), '[^a-z0-9]', '', 'g') = '${INTER_DIVISION_SUPPLIER}' AS inter_division,
                CASE WHEN p.subtotal > 0 THEN p.total_amount / p.subtotal ELSE 1 END AS factor,
                COALESCE(p.invoiced_amount, 0) + COALESCE((
                  SELECT SUM(early.paid_amount) FROM public.purchase_invoices early
                   WHERE early.po_id = p.id AND early.status NOT IN ('POSTED', 'CANCELLED')), 0) AS billed
           FROM public.purchase_orders p
           LEFT JOIN public.suppliers s ON s.id = p.supplier_id
          WHERE p.company_id = $1
            AND p.is_active IS NOT FALSE
            AND p.status NOT IN ('DRAFT', 'SUBMITTED', 'REJECTED', 'CANCELLED')
            ${divisionIds ? 'AND p.division_id = ANY($2::uuid[])' : ''}
       ), priced AS (
         SELECT l.po_id, l.quantity, COALESCE(l.received_quantity, 0) AS received,
                CASE WHEN l.quantity > 0 AND l.total_price > 0 THEN l.total_price / l.quantity ELSE COALESCE(l.unit_price, 0) END AS price
           FROM public.purchase_order_lines l
           JOIN po ON po.id = l.po_id
       ), value AS (
         SELECT po.id,
                SUM(GREATEST(x.quantity - x.received, 0) * x.price) * MAX(po.factor) AS not_received,
                SUM(x.received * x.price) * MAX(po.factor) AS received
           FROM po JOIN priced x ON x.po_id = po.id
          GROUP BY po.id
       )
       SELECT po.id, po.po_code, po.currency, po.due_date::text AS due_date, po.supplier_name, po.inter_division,
              CASE WHEN po.status IN ('APPROVED', 'PARTIALLY_RECEIVED')
                   THEN GREATEST(v.not_received - GREATEST(po.billed - v.received, 0), 0) ELSE 0 END AS open_value,
              GREATEST(v.received - po.billed, 0) AS unbilled_value
         FROM po JOIN value v ON v.id = po.id`,
      params,
    ),
    db.query(
      `SELECT pi.id, pi.invoice_code, COALESCE(pi.due_date, pi.invoice_date)::text AS due_date,
              UPPER(COALESCE(NULLIF(TRIM(pi.currency_code), ''), 'PKR')) AS currency,
              COALESCE(s.name, 'Supplier') AS supplier_name,
              regexp_replace(lower(COALESCE(s.name, '')), '[^a-z0-9]', '', 'g') = '${INTER_DIVISION_SUPPLIER}' AS inter_division,
              pi.total_amount - COALESCE(pi.paid_amount, 0) AS balance
         FROM public.purchase_invoices pi
         LEFT JOIN public.purchase_orders p ON p.id = pi.po_id
         LEFT JOIN public.suppliers s ON s.id = pi.supplier_id
        WHERE pi.company_id = $1
          AND pi.status = 'POSTED'
          AND pi.total_amount - COALESCE(pi.paid_amount, 0) > 0.01
          ${divisionIds ? 'AND p.division_id = ANY($2::uuid[])' : ''}`,
      params,
    ),
  ]);

  const asOf = String(clockRows[0].today);
  const byCurrency = new Map<string, SupplierCommitmentCurrency>();
  const bucket = (currency: string): SupplierCommitmentCurrency => {
    let row = byCurrency.get(currency);
    if (!row) {
      row = { currency, openOrders: 0, receivedNotBilled: 0, unpaidInvoices: 0, interDivision: 0 };
      byCurrency.set(currency, row);
    }
    return row;
  };

  const upcoming: SupplierDueRow[] = [];
  const addDue = (row: Omit<SupplierDueRow, 'daysToDue' | 'dueStatus' | 'dueDate'>, dueDate: string | null) => {
    if (!dueDate || row.amount <= 0.01) return;
    const daysToDue = daysBetween(asOf, dueDate);
    const dueStatus = dueStatusOf(daysToDue);
    if (dueStatus) upcoming.push({ ...row, dueDate, daysToDue, dueStatus });
  };

  for (const po of poRows) {
    const open = round2(po.open_value);
    const unbilled = round2(po.unbilled_value);
    const totals = bucket(po.currency);
    if (po.inter_division) {
      totals.interDivision = round2(totals.interDivision + open + unbilled);
      continue;
    }
    totals.openOrders = round2(totals.openOrders + open);
    totals.receivedNotBilled = round2(totals.receivedNotBilled + unbilled);
    addDue(
      { id: po.id, type: 'PURCHASE_ORDER', documentNo: po.po_code, supplierName: po.supplier_name, currency: po.currency, amount: open },
      po.due_date,
    );
  }

  for (const inv of invoiceRows) {
    const balance = round2(inv.balance);
    const totals = bucket(inv.currency);
    if (inv.inter_division) {
      totals.interDivision = round2(totals.interDivision + balance);
      continue;
    }
    totals.unpaidInvoices = round2(totals.unpaidInvoices + balance);
    addDue(
      { id: inv.id, type: 'SUPPLIER_INVOICE', documentNo: inv.invoice_code, supplierName: inv.supplier_name, currency: inv.currency, amount: balance },
      inv.due_date,
    );
  }

  upcoming.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.documentNo.localeCompare(b.documentNo));
  return { asOf, currencies: Array.from(byCurrency.values()), upcoming };
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function dueStatusOf(daysToDue: number): DueStatus | null {
  if (daysToDue < 0) return 'OVERDUE';
  if (daysToDue <= 7) return 'DUE_7';
  return daysToDue <= DUE_WINDOW_DAYS ? 'DUE_15' : null;
}

export type ExpenseBucketKey = 'RAW_MATERIALS' | 'PACKAGING' | 'MAINTENANCE_SPARES' | 'PAYROLL_ADMIN';
const EXPENSE_BUCKETS: ExpenseBucketKey[] = ['RAW_MATERIALS', 'PACKAGING', 'MAINTENANCE_SPARES', 'PAYROLL_ADMIN'];

export interface MonthResult {
  /** YYYY-MM */
  month: string;
  revenue: number;
  costs: number;
  margin: number;
}

export interface PerformanceOverview {
  asOf: string;
  /** Current month up to today. */
  current: MonthResult;
  /** Highest-revenue month before the current one, in full. */
  best: MonthResult | null;
  /** Same month last year, up to the same day. Null when nothing was posted. */
  lastYear: MonthResult | null;
  /** False when the current month has sales but no cost of goods sold or purchases posted. */
  costOfGoodsPosted: boolean;
  expenses: {
    from: string;
    to: string;
    total: number;
    buckets: Array<{ key: ExpenseBucketKey; amount: number; share: number }>;
  };
}

/** Posted P&L by month, and where this financial year's expenses went. Base PKR. */
export async function loadPerformanceOverview(
  db: Queryable,
  companyId: string,
  divisionIds?: string[],
): Promise<PerformanceOverview> {
  const params: unknown[] = divisionIds ? [companyId, divisionIds] : [companyId];
  const divisionSql = divisionIds ? 'AND COALESCE(l.division_id, j.division_id) = ANY($2::uuid[])' : '';
  const clock = `clock AS (SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date AS today)`;

  const [clockRows, monthRows, expenseRows] = await Promise.all([
    db.query(
      `WITH ${clock}
       SELECT today::text AS today, to_char(today, 'YYYY-MM') AS month,
              to_char(today - INTERVAL '1 year', 'YYYY-MM') AS last_year_month,
              ((date_trunc('year', today - INTERVAL '6 months') + INTERVAL '6 months')::date)::text AS fy_start
         FROM clock`,
    ),
    db.query(
      `WITH ${clock}
       SELECT to_char(j.entry_date, 'YYYY-MM') AS month,
              SUM(CASE WHEN a.account_type = 'REVENUE' THEN l.credit - l.debit ELSE 0 END) AS revenue,
              SUM(CASE WHEN a.account_type = 'EXPENSE' THEN l.debit - l.credit ELSE 0 END) AS costs,
              SUM(CASE WHEN LEFT(a.account_code, 2) IN ('50', '51') THEN l.debit - l.credit ELSE 0 END) AS cost_of_goods,
              SUM(CASE WHEN a.account_type = 'REVENUE' AND same_days THEN l.credit - l.debit ELSE 0 END) AS revenue_to_day,
              SUM(CASE WHEN a.account_type = 'EXPENSE' AND same_days THEN l.debit - l.credit ELSE 0 END) AS costs_to_day,
              COUNT(*) FILTER (WHERE same_days) AS entries_to_day
         FROM public.finance_journal_lines l
         JOIN public.finance_journals j ON j.id = l.journal_id
         JOIN public.finance_accounts a ON a.id = l.account_id
         CROSS JOIN clock
         CROSS JOIN LATERAL (SELECT EXTRACT(DAY FROM j.entry_date) <= EXTRACT(DAY FROM clock.today) AS same_days) d
        WHERE j.company_id = $1
          AND j.status = 'POSTED'
          AND a.account_type IN ('REVENUE', 'EXPENSE')
          AND j.entry_date <= clock.today
          ${divisionSql}
        GROUP BY 1`,
      params,
    ),
    // Store issues all post to 5210 Store Consumption, so that account is split
    // by what was issued (stock-ledger cost of each item). Every other account
    // belongs to one bucket. The split always adds up to the ledger amount.
    db.query(
      `WITH ${clock}, expense AS (
         SELECT a.account_code, a.account_name,
                CASE WHEN a.account_code = '5210' AND j.reference_type LIKE 'STORE_ISSUE_NOTE%' THEN j.reference_id END AS issue_id,
                SUM(l.debit - l.credit) AS amount
           FROM public.finance_journal_lines l
           JOIN public.finance_journals j ON j.id = l.journal_id
           JOIN public.finance_accounts a ON a.id = l.account_id
           CROSS JOIN clock
          WHERE j.company_id = $1
            AND j.status = 'POSTED'
            AND a.account_type = 'EXPENSE'
            AND j.entry_date BETWEEN (date_trunc('year', clock.today - INTERVAL '6 months') + INTERVAL '6 months')::date AND clock.today
            ${divisionSql}
          GROUP BY 1, 2, 3
       ), issued AS (
         SELECT sl.reference_id AS issue_id,
                CASE
                  WHEN i.item_type = 'PACKAGING_MATERIAL' OR c.category_code LIKE 'CAT-PKG%' THEN 'PACKAGING'
                  WHEN i.item_type IN ('RAW_MATERIAL', 'CHEMICAL', 'SEMI_FINISHED', 'WORK_IN_PROGRESS', 'FINISHED_GOOD')
                    OR c.category_code LIKE 'CAT-RAW%' OR c.category_code LIKE 'SPA-EPC%'
                    OR i.import_category IS NOT NULL THEN 'RAW_MATERIALS'
                  WHEN i.item_type LIKE 'STATIONERY%' THEN 'PAYROLL_ADMIN'
                  ELSE 'MAINTENANCE_SPARES'
                END AS bucket,
                SUM(sl.total_cost) AS cost
           FROM public.stock_ledger sl
           JOIN public.items i ON i.id = sl.item_id
           LEFT JOIN public.item_categories c ON c.id = i.category_id
          WHERE sl.company_id = $1
            AND sl.reference_type = 'MATERIAL_ISSUE'
            AND sl.direction = 'OUT'
            AND sl.total_cost > 0
            AND sl.reference_id IN (SELECT issue_id FROM expense WHERE issue_id IS NOT NULL)
          GROUP BY 1, 2
       ), mix AS (
         SELECT issue_id, bucket, cost / SUM(cost) OVER (PARTITION BY issue_id) AS share FROM issued
       )
       SELECT COALESCE(mix.bucket,
                CASE
                  WHEN e.account_name ILIKE '%packag%' THEN 'PACKAGING'
                  WHEN LEFT(e.account_code, 2) IN ('50', '51') THEN 'RAW_MATERIALS'
                  WHEN e.account_code IN ('5210', '5600') OR e.account_name ~* '(repair|maintenance|spare)' THEN 'MAINTENANCE_SPARES'
                  ELSE 'PAYROLL_ADMIN'
                END) AS bucket,
              SUM(e.amount * COALESCE(mix.share, 1)) AS amount
         FROM expense e
         LEFT JOIN mix ON mix.issue_id = e.issue_id
        GROUP BY 1`,
      params,
    ),
  ]);

  const { today, month, last_year_month: lastYearMonth, fy_start: fyStart } = clockRows[0];
  const result = (key: string, revenue: unknown, costs: unknown): MonthResult => ({
    month: key,
    revenue: round2(revenue),
    costs: round2(costs),
    margin: round2(Number(revenue || 0) - Number(costs || 0)),
  });

  const currentRow = monthRows.find((r) => r.month === month);
  const lastYearRow = monthRows.find((r) => r.month === lastYearMonth);
  const best = monthRows
    .filter((r) => r.month < month && Number(r.revenue) > 0)
    .reduce<any>((top, r) => (!top || Number(r.revenue) > Number(top.revenue) ? r : top), null);

  const amounts = new Map(expenseRows.map((r) => [r.bucket as ExpenseBucketKey, round2(r.amount)]));
  const buckets = EXPENSE_BUCKETS.map((key) => ({ key, amount: amounts.get(key) ?? 0 }));
  // A net credit (e.g. a purchase return) has no share of the spend.
  const spend = buckets.reduce((sum, b) => sum + Math.max(b.amount, 0), 0);

  return {
    asOf: today,
    current: result(month, currentRow?.revenue, currentRow?.costs),
    best: best ? result(best.month, best.revenue, best.costs) : null,
    lastYear:
      lastYearRow && Number(lastYearRow.entries_to_day) > 0
        ? result(lastYearMonth, lastYearRow.revenue_to_day, lastYearRow.costs_to_day)
        : null,
    costOfGoodsPosted: !(Number(currentRow?.revenue || 0) > 0) || Number(currentRow?.cost_of_goods || 0) > 0,
    expenses: {
      from: fyStart,
      to: today,
      total: round2(buckets.reduce((sum, b) => sum + b.amount, 0)),
      buckets: buckets.map((b) => ({ ...b, share: spend > 0 ? (Math.max(b.amount, 0) / spend) * 100 : 0 })),
    },
  };
}
