/** Contracts of the PWI Executive AI Analyst. Every tool is read-only and returns this one shape. */

export type Cell = string | number | null;
export type Row = Record<string, Cell>;

export interface AnalystColumn {
  key: string;
  label: string;
  /** `number` cells are right-aligned and formatted with at most 2 decimals. */
  kind?: 'text' | 'number' | 'percent' | 'date';
}

export interface AnalystTable {
  title: string;
  columns: AnalystColumn[];
  rows: Row[];
  /** Bold rows under the table: one per unit or currency, never a sum across them. */
  totals?: Row[];
  /** Rows that matched, when only the first ones are returned. */
  matched?: number;
}

export interface AnalystKpi {
  label: string;
  value: string;
  hint?: string;
  tone?: 'good' | 'warn' | 'bad';
}

export interface ToolResult {
  title: string;
  /** What was counted: division, department, machine, item. */
  scope: string;
  period: string;
  /** The answer in one to three markdown sentences or bullets. */
  summary: string;
  kpis: AnalystKpi[];
  tables: AnalystTable[];
  notes: string[];
  followUps: string[];
  /** The one figure to set against another period. */
  headline?: { value: number; unit: string; what: string };
  /** Refused or not read, so there is no figure behind it. */
  failed?: boolean;
  /** True when nothing matched. */
  empty?: boolean;
}

export type ToolName =
  | 'production_summary' | 'downtime_reasons' | 'overtime_manhours'
  | 'stock_levels' | 'low_stock' | 'dead_stock' | 'import_reorder' | 'stock_movements' | 'store_issues'
  | 'sales_orders' | 'top_customers' | 'dispatches' | 'dispatch_readiness' | 'customer_balances'
  | 'purchase_orders' | 'requisitions_rfqs' | 'suppliers' | 'payables'
  | 'job_cards' | 'hr_summary' | 'finance_summary' | 'business_overview';

export type GroupBy =
  | 'department' | 'machine' | 'date' | 'item' | 'shift' | 'operator'
  | 'customer' | 'supplier' | 'warehouse' | 'reason' | 'month';

/** Everything a question can narrow by. The local engine and the LLM fill the same slots. */
export interface Slots {
  from?: string;
  to?: string;
  /** How the user named the period ("Yesterday"), kept for the answer. */
  periodLabel?: string;
  /** Division code: DIV-001-SPI, DIV-002-CCD, DIV-003-NB, DIV-004-MDE51, DIV-005-WRD. */
  division?: string;
  /** Canonical department keys, see departmentKey(). */
  departments?: string[];
  machine?: string;
  item?: string;
  customer?: string;
  supplier?: string;
  warehouse?: string;
  /** SOC, PO, PR, RFQ, invoice, gate pass or job card number. */
  document?: string;
  groupBy?: GroupBy;
  /** Which figure the question is about. */
  metric?: 'output' | 'target' | 'achievement' | 'hours' | 'downtime' | 'rejection' | 'quantity' | 'value' | 'cost';
  sort?: 'highest' | 'lowest';
  status?: 'open' | 'overdue' | 'closed' | 'all';
  limit?: number;
}

export interface ToolContext {
  companyId: string;
  /** Today in PKT, YYYY-MM-DD. */
  today: string;
  /** May see prices, values, balances and costs (`ai.financial.view`). */
  financials: boolean;
  slots: Slots;
  /** True when the caller holds the permission (admins hold all). */
  can(permission: string): Promise<boolean>;
  /** Divisions to read for that permission and the asked division. `null` = every division. */
  divisions(permission: string): Promise<string[] | null>;
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface AnalystTool {
  name: ToolName;
  /** Read by the LLM when it picks a tool. */
  description: string;
  /** Any one of these opens the tool. */
  permissions: string[];
  /** The whole tool is about money, so it also needs `ai.financial.view`. */
  financialOnly?: boolean;
  run(ctx: ToolContext): Promise<ToolResult>;
}

export interface ChatTurn { role: 'user' | 'assistant'; content: string }

export interface AnalystReply {
  /** `local` = built-in ERP engine, `llm` = a cloud model picked the tools and wrote the summary. */
  engine: 'local' | 'llm';
  model?: string;
  title: string;
  answer: string;
  kpis: AnalystKpi[];
  tables: AnalystTable[];
  notes: string[];
  suggestions: string[];
  scope: string;
  period: string;
  tools: ToolName[];
  /** PKT time of the lookup. */
  asOf: string;
}
