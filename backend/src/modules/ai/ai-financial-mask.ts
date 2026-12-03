/**
 * FINANCIAL DATA MASKING RULES for the AI assistant (audit finding H2).
 *
 * Users without cost-view authority (`ai.financial.view`, granted to Super
 * Admin / Admin / Finance / Management) must not be able to ask the AI for
 * valuations, prices, margins, ledgers or payroll. Two layers use these rules:
 *
 *   • SchemaCatalogService.forAccess — removes financial tables and columns
 *     from the schema the LLM sees and from the SQL allow-list;
 *   • SqlGuardService — rewrites every table the SQL reads into a derived
 *     table that projects ONLY non-financial columns, so `SELECT *`, `t.*`
 *     or a hand-written column name cannot reach a masked value.
 */

/** Whole tables that are financial / payroll records. */
export const AI_FINANCIAL_TABLES: ReadonlySet<string> = new Set([
  'customer_ledger',
  'supplier_payments',
  'batch_production_costing_ledger',
  'purchase_invoices',
  'purchase_invoice_lines',
  'monthly_utility_cost_sheets',
  'monthly_utility_item_allocations',
]);

/** Table-name prefixes that are financial or HR/payroll modules. */
export const AI_FINANCIAL_TABLE_PREFIXES: readonly string[] = ['finance_', 'hr_'];

/**
 * Column-name words that mark a money value. A column is financial when any
 * underscore-separated word of its name is in this set, e.g. `unit_cost`,
 * `cost_price`, `total_amount`, `opening_balance`, `running_balance`.
 */
const FINANCIAL_WORDS = new Set([
  'cost', 'costs', 'costing',
  'price', 'prices', 'pricing',
  'margin', 'margins', 'profit', 'profits',
  'valuation', 'value', 'values',
  'amount', 'amounts', 'subtotal', 'total', 'totals',
  'balance', 'balances',
  'debit', 'debits',
  'revenue', 'revenues',
  'discount',
  'salary', 'salaries', 'wage', 'wages', 'payroll', 'pay',
]);

/** Exact column names that are financial but not caught by the word rule. */
const FINANCIAL_COLUMNS = new Set(['credit', 'credit_limit', 'exchange_rate', 'price_list']);

/**
 * Word-rule exceptions: columns containing a financial word that are NOT money
 * (quantities / counts / flags). `total` alone is too broad, so totals are
 * financial only when paired with a money word or used alone.
 */
const NON_FINANCIAL_COLUMNS = new Set([
  'total_orders',
  'total_quantity',
  'total_qty',
  'total_production',
  'total_pieces',
]);

export function isFinancialTable(tableName: string): boolean {
  const name = tableName.toLowerCase();
  return AI_FINANCIAL_TABLES.has(name) || AI_FINANCIAL_TABLE_PREFIXES.some((p) => name.startsWith(p));
}

export function isFinancialColumn(columnName: string): boolean {
  const name = columnName.toLowerCase();
  if (NON_FINANCIAL_COLUMNS.has(name)) return false;
  if (FINANCIAL_COLUMNS.has(name)) return true;
  const words = name.split('_');
  if (words.includes('total') && words.some((w) => /^(qty|quantity|pieces|production|orders|count|minutes|hours)$/.test(w))) {
    return false;
  }
  return words.some((w) => FINANCIAL_WORDS.has(w));
}
