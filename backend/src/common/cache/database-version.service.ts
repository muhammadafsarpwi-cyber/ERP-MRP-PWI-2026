import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

/**
 * Which writes a cached response depends on:
 *  - `all`:     any business table.
 *  - `masters`: any table except the high-volume transaction tables below, for
 *    lists that only join master data (items, departments, UOMs, shifts, ...).
 */
export type DatabaseScope = 'all' | 'masters';

/** Sessions, chat and notifications: never part of a cached business figure. */
const UNRELATED_TABLES = [
  'user_auth_sessions', 'user_auth_audit_logs', 'user_passkeys',
  'notifications', 'notification_deliveries',
  'chat_messages', 'chat_participants', 'chat_conversations',
];

/** Written all day by normal work. A table missing here only costs an extra reload. */
const TRANSACTION_TABLES = [
  'activity_logs', 'packing_activity_logs', 'barcodes', 'batches', 'stock_ledger', 'inventory_balances',
  'opening_stock_batches', 'opening_stock_batch_lines', 'store_replenishments', 'customer_ledger',
  'production_entries', 'production_entry_items', 'production_entry_downtimes', 'production_orders', 'qc_inspections',
  'sales_orders', 'sales_order_items', 'sales_deliveries', 'sales_delivery_lines', 'sales_invoices', 'sales_invoice_lines',
  'customer_receipts', 'customer_receipt_allocations', 'quotations',
  'purchase_requisitions', 'purchase_requisition_lines', 'purchase_orders', 'purchase_order_lines', 'purchase_order_import_updates',
  'goods_receipts', 'goods_receipt_lines', 'raw_material_receipts', 'raw_material_receipt_lines', 'raw_material_receipt_documents',
  'material_requests', 'material_request_lines', 'material_issues', 'material_issue_lines',
  'maintenance_job_cards', 'maintenance_job_card_status_history', 'maintenance_job_card_technicians', 'component_changes',
  'finance_journals', 'finance_journal_lines',
];

/**
 * Row-change counters PostgreSQL keeps for every table. They move on every
 * insert, update and delete by any client: this server, another instance, a
 * script or the Supabase console. Reading them returns two numbers (~100 bytes).
 */
const VERSION_SQL = `
  SELECT sum(changes)::text AS "all",
         sum(changes) FILTER (WHERE relname <> ALL($2::text[]))::text AS "masters"
    FROM (
      SELECT relname, n_tup_ins + n_tup_upd + n_tup_del AS changes
        FROM pg_stat_user_tables
       WHERE schemaname NOT IN ('auth', 'storage', 'realtime', 'vault', 'cron', 'net', 'extensions', 'graphql', 'supabase_functions', 'supabase_migrations')
         AND relname <> ALL($1::text[])
    ) t`;

const HOUR_MS = 3_600_000;

/**
 * Answers "has anything been written since this response was built?", so an
 * expired cache entry can be reused instead of downloading the same rows again.
 *
 * PostgreSQL publishes the counters of a finished transaction within about ten
 * seconds. Writes made through this server do not depend on that: they also
 * advance `localWrites`, and clear their cache tags at once.
 */
@Injectable()
export class DatabaseVersionService {
  private counters: { all: string; masters: string; readAt: number } | null = null;
  private flight: Promise<{ all: string; masters: string; readAt: number } | null> | null = null;
  private localWrites = 0;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Call after every request that may have written, successful or not. */
  noteLocalWrite(): void {
    this.localWrites += 1;
  }

  /**
   * The version of `scope`, or null when it cannot be read (callers then
   * reload as usual). `maxAgeMs` accepts counters read up to that long ago: an
   * older version is always safe to label NEW data with, because it can only
   * cause an extra reload.
   */
  async current(scope: DatabaseScope, maxAgeMs: number): Promise<string | null> {
    const localWrites = this.localWrites;
    const hour = Math.floor(Date.now() / HOUR_MS); // figures for "today" roll over with the clock
    const counters =
      this.counters && Date.now() - this.counters.readAt < maxAgeMs ? this.counters : await this.read();
    return counters ? `${localWrites}|${hour}|${counters[scope]}` : null;
  }

  private read(): Promise<{ all: string; masters: string; readAt: number } | null> {
    this.flight ??= (async () => {
      const readAt = Date.now();
      try {
        const [row] = await this.dataSource.query(VERSION_SQL, [UNRELATED_TABLES, TRANSACTION_TABLES]);
        this.counters = row?.all && row?.masters ? { all: row.all, masters: row.masters, readAt } : null;
      } catch {
        this.counters = null;
      }
      return this.counters;
    })().finally(() => {
      this.flight = null;
    });
    return this.flight;
  }
}
