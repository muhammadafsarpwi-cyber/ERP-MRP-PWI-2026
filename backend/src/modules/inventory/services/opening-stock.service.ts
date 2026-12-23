import { Injectable, BadRequestException, NotFoundException, ForbiddenException, HttpException, ServiceUnavailableException, Logger, OnModuleInit, Optional, Inject, forwardRef } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { randomUUID } from 'crypto';
import { StockLedgerService } from './stock-ledger.service';
import { InventoryBalanceService } from './inventory-balance.service';
import { BatchService } from './batch.service';
import { PostOpeningStockDto } from '../dto';
import { FinanceAutoPostingService } from '../../finance/services/finance-auto-posting.service';
import { JournalType } from '../../finance/entities/finance-journal.entity';
import { AdminAuditActor } from '../../../common/utils/admin-override.util';
import { recordActivityLog } from '../../../common/utils/activity-log.util';

/** GL reference type of an Opening Stock batch journal (DR 1210 / CR 3900). */
export const OPENING_STOCK_GL_REFERENCE = 'OPENING_STOCK';
export const OPENING_BALANCE_EQUITY_ACCOUNT = '3900';
const RAW_MATERIAL_INVENTORY_ACCOUNT = '1210';
const PRODUCTION_OPENING_STOCK_REFERENCE = 'PRODUCTION_ITEM_OPEN_STOCK';
const OPENING_REASON_MIN = 5;

/** Ledger reference types that belong to an Opening Stock batch. */
const OPENING_BATCH_REF_TYPES = ['OPENING_STOCK', 'OPENING_REVERSAL', 'OPENING_RESTORE'];

/**
 * Who is changing posted opening stock. Built only from the authenticated
 * request; `isAdmin` covers Administrator and Super Administrator.
 */
export interface OpeningStockActorContext {
  userId?: string | null;
  isAdmin?: boolean;
  actor?: AdminAuditActor;
}

export type OpeningStockPostPhase = 'validating' | 'writing' | 'finalizing';

interface OpeningStockBalanceRow {
  id: string;
  item_id: string;
  location_id: string | null;
  batch_id: string | null;
  uom_id: string;
  on_hand: number;
  reserved: number;
  available: number;
  status: string;
  unit_cost: number | null;
  average_cost: number | null;
}

const DEFAULT_COMPANY_ID = '7725aa04-a270-4314-9e82-90949cbe7791';

@Injectable()
export class OpeningStockService implements OnModuleInit {
  private readonly logger = new Logger(OpeningStockService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly ledgerService: StockLedgerService,
    private readonly balanceService: InventoryBalanceService,
    private readonly batchService: BatchService,
    @Optional()
    @Inject(forwardRef(() => FinanceAutoPostingService))
    private readonly autoPosting?: FinanceAutoPostingService,
  ) {}

  /**
   * C3: posted opening stock has moved stock and GL. Only an Administrator may
   * change it, always with a reason. Returns the trimmed reason.
   */
  private assertAdminWithReason(ctx: OpeningStockActorContext | undefined, reason: string | null | undefined, action: string): string {
    if (!ctx?.isAdmin) {
      throw new ForbiddenException(`Only an Administrator can ${action} posted opening stock.`);
    }
    const text = String(reason ?? '').trim();
    if (text.length < OPENING_REASON_MIN) {
      throw new BadRequestException(`A reason of at least ${OPENING_REASON_MIN} characters is required for this action.`);
    }
    return text.slice(0, 500);
  }

  private async auditOpening(
    manager: EntityManager,
    ctx: OpeningStockActorContext | undefined,
    entry: { action: string; targetId: string; targetName: string; previousStatus: string; details: string; reason: string },
  ): Promise<void> {
    await recordActivityLog(manager, {
      actor: ctx?.actor || null,
      actorId: ctx?.userId || null,
      action: entry.action,
      targetType: 'OPENING_STOCK_BATCH',
      targetId: entry.targetId,
      targetName: entry.targetName,
      details: `[Status: ${entry.previousStatus}] ${entry.details} Reason: ${entry.reason}`,
    });
  }

  /**
   * C1: bring the GL of an Opening Stock batch in line with its stock ledger
   * value: DR Raw Material Inventory (1210) / CR Opening Balance Equity (3900)
   * on posting, the exact difference on an edit, and the full reversal on a
   * reverse or delete. Runs inside the caller's transaction.
   */
  private async syncOpeningGl(
    manager: EntityManager,
    batch: { id: string; company_id: string; reference_number: string; warehouse_id: string; division_id?: string | null; transaction_date?: string | Date | null },
    actorId?: string | null,
    reason?: string | null,
  ): Promise<void> {
    if (!this.autoPosting) return;
    const [journal] = await manager.query(
      `WITH stock AS (
         SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN total_cost ELSE -total_cost END), 0) AS value
           FROM stock_ledger
          WHERE company_id = $1 AND reference_id = $2 AND reference_type = ANY($3::text[])
       ), booked AS (
         SELECT COALESCE(SUM(l.debit - l.credit), 0) AS value, COUNT(DISTINCT j.id) AS count
           FROM finance_journals j
           JOIN finance_journal_lines l ON l.journal_id = j.id
           JOIN finance_accounts a ON a.id = l.account_id
          WHERE j.company_id = $1 AND j.reference_id = $2 AND j.reference_type = ANY($4::text[])
            AND j.status = 'POSTED' AND a.account_code = $5
       )
       SELECT stock.value AS target, booked.value AS booked, booked.count,
              w.name AS warehouse_name, w.warehouse_code
         FROM stock CROSS JOIN booked LEFT JOIN warehouses w ON w.id = $6`,
      [batch.company_id, batch.id, OPENING_BATCH_REF_TYPES,
        [OPENING_STOCK_GL_REFERENCE, `${OPENING_STOCK_GL_REFERENCE}_ADJUSTMENT`, `${OPENING_STOCK_GL_REFERENCE}_REVERSAL`],
        RAW_MATERIAL_INVENTORY_ACCOUNT, batch.warehouse_id],
    );
    const delta = (Math.round(Number(journal.target) * 100) - Math.round(Number(journal.booked) * 100)) / 100;
    if (delta === 0) return;

    const adjustment = Number(journal.count) > 0;
    const warehouse = [journal.warehouse_code, journal.warehouse_name].filter(Boolean).join(' ');
    const description = [
      `Opening Stock ${batch.reference_number}${adjustment ? ' adjustment' : ''}`,
      reason && `Reason: ${reason}`,
      warehouse && `Warehouse: ${warehouse}`,
    ].filter(Boolean).join(' | ');
    const rawDate = batch.transaction_date instanceof Date ? batch.transaction_date.toISOString() : String(batch.transaction_date || '');
    await this.autoPosting.postAutoJournal({
      manager,
      companyId: batch.company_id,
      // Deployed finance journals accept GENERAL journal vouchers. The reference identifies Opening Stock.
      journalType: JournalType.GENERAL,
      voucherType: 'JV',
      referenceType: adjustment ? `${OPENING_STOCK_GL_REFERENCE}_ADJUSTMENT` : OPENING_STOCK_GL_REFERENCE,
      referenceId: batch.id,
      entryDate: rawDate ? new Date(`${rawDate.slice(0, 10)}T00:00:00`) : new Date(),
      divisionId: batch.division_id ?? null,
      description: description.slice(0, 500),
      actorId: actorId ?? undefined,
      lines: [
        { accountCode: RAW_MATERIAL_INVENTORY_ACCOUNT, debit: Math.max(delta, 0), credit: Math.max(-delta, 0), description: description.slice(0, 255) },
        { accountCode: OPENING_BALANCE_EQUITY_ACCOUNT, debit: Math.max(-delta, 0), credit: Math.max(delta, 0), description: description.slice(0, 255) },
      ],
    });
  }

  private postFailure(error: unknown, phase: OpeningStockPostPhase): HttpException {
    if (error instanceof HttpException) return error;

    const failure = error as { code?: string; message?: string } | undefined;
    const code = failure?.code;
    this.logger.error(`Opening stock posting failed during ${phase} (${code || 'unknown'}): ${failure?.message || 'no error details'}`);
    switch (code) {
      case '22001':
        return new BadRequestException('A batch, lot, or serial reference is too long. Shorten it in the spreadsheet and try again.');
      case '22003':
        return new BadRequestException('A quantity, unit cost, or batch total exceeds the supported range. Check the values in the spreadsheet.');
      case '22P02':
      case '23503':
        return new BadRequestException('An item, unit of measure, warehouse, or lot is no longer valid. Refresh the import and review the rows.');
      case '23505':
        return new ServiceUnavailableException('A stock or accounting record changed while this batch was posting. Refresh the import and try again.');
      case '40001':
      case '40P01':
      case '55P03':
      case '57014':
        return new ServiceUnavailableException('The inventory database is busy. Wait a moment and try posting the batch again.');
    }
    if (code?.startsWith('08') || code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'EPIPE') {
      return new ServiceUnavailableException('The database connection was interrupted. Check Batch History before posting again.');
    }
    if (phase === 'finalizing') {
      return new ServiceUnavailableException('The opening stock journal could not be saved. Ask an administrator to check the finance setup before retrying.');
    }
    return new ServiceUnavailableException('The database rejected the opening stock batch. Ask an administrator to review the posting error.');
  }

  private async batchById(manager: EntityManager, batchRowId: string | null | undefined): Promise<any | null> {
    if (!batchRowId) return null;
    const rows = await manager.query(`SELECT * FROM opening_stock_batches WHERE id = $1 LIMIT 1`, [batchRowId]);
    return rows?.[0] || null;
  }

  private async runInTransaction<T>(fn: (manager: EntityManager) => Promise<T>): Promise<T> {
    if (typeof this.dataSource?.transaction === 'function') {
      return this.dataSource.transaction(fn);
    }
    return fn(this.dataSource as unknown as EntityManager);
  }

  private async lockBatchReference(manager: EntityManager, companyId: string, referenceNumber: string): Promise<void> {
    // Lock the reference even when no tracked header exists (legacy batches and first-time imports).
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `opening_stock:${companyId}:${referenceNumber}`,
    ]);
  }

  private async lockLineBatchReference(manager: EntityManager, companyId: string, ledgerId: string): Promise<void> {
    const [line] = await manager.query(
      'SELECT reference_number FROM stock_ledger WHERE id = $1 AND company_id = $2',
      [ledgerId, companyId],
    );
    if (line?.reference_number) await this.lockBatchReference(manager, companyId, line.reference_number);
  }

  private async writeOpeningBalances(
    manager: EntityManager,
    companyId: string,
    warehouseId: string,
    balances: OpeningStockBalanceRow[],
    movements: Array<Pick<OpeningStockBalanceRow, 'item_id' | 'location_id' | 'batch_id' | 'uom_id' | 'unit_cost'> & { quantity: number }>,
  ): Promise<void> {
    const byItem = new Map<string, OpeningStockBalanceRow[]>();
    const onHandByItem = new Map<string, number>();
    for (const balance of balances) {
      const rows = byItem.get(balance.item_id) ?? [];
      rows.push(balance);
      byItem.set(balance.item_id, rows);
      if (balance.status === 'ACTIVE') {
        onHandByItem.set(balance.item_id, (onHandByItem.get(balance.item_id) ?? 0) + Number(balance.on_hand || 0));
      }
    }

    const changed = new Map<string, OpeningStockBalanceRow>();
    // Apply receipts in file order to preserve balance selection and weighted costing for repeated items.
    for (const line of movements) {
      const rows = byItem.get(line.item_id) ?? [];
      let balance: OpeningStockBalanceRow | undefined;
      for (const row of rows) {
        if (row.batch_id === line.batch_id && (!line.location_id || row.location_id === line.location_id) &&
            (!balance || Number(row.on_hand) > Number(balance.on_hand))) {
          balance = row;
        }
      }
      if (!balance) {
        balance = {
          id: randomUUID(), item_id: line.item_id, location_id: line.location_id, batch_id: line.batch_id,
          uom_id: line.uom_id, on_hand: 0, reserved: 0, available: 0,
          status: 'ACTIVE', unit_cost: null, average_cost: null,
        };
        rows.push(balance);
        byItem.set(line.item_id, rows);
      }
      balance.on_hand = Number((Number(balance.on_hand || 0) + line.quantity).toFixed(4));
      balance.available = Number((balance.on_hand - Number(balance.reserved || 0)).toFixed(4));
      changed.set(balance.id, balance);

      const before = onHandByItem.get(line.item_id) ?? 0;
      onHandByItem.set(line.item_id, before + line.quantity);
      if (line.unit_cost === null) continue;
      const active = rows.filter((row) => row.status === 'ACTIVE');
      const costed = active.find((row) => Number(row.average_cost ?? row.unit_cost ?? 0) > 0);
      const prevAverage = Number(costed?.average_cost ?? costed?.unit_cost ?? 0);
      const average = before > 0 && prevAverage > 0
        ? Number(((before * prevAverage + line.quantity * line.unit_cost) / (before + line.quantity)).toFixed(4))
        : line.unit_cost;
      for (const row of active) {
        row.unit_cost = line.unit_cost;
        row.average_cost = average;
        changed.set(row.id, row);
      }
    }

    await manager.query(
      `INSERT INTO inventory_balances (
         id, company_id, warehouse_id, item_id, location_id, batch_id, uom_id, on_hand,
         reserved, available, status, unit_cost, average_cost
       )
       SELECT id, $1, $2, item_id, location_id, batch_id, uom_id, on_hand,
              reserved, available, status, unit_cost, average_cost
         FROM jsonb_to_recordset($3::jsonb) AS balance(
           id uuid, item_id uuid, location_id uuid, batch_id uuid, uom_id uuid,
           on_hand numeric, reserved numeric, available numeric, status text, unit_cost numeric, average_cost numeric
         )
       ON CONFLICT (id) DO UPDATE SET on_hand = EXCLUDED.on_hand,
         available = EXCLUDED.available, unit_cost = EXCLUDED.unit_cost,
         average_cost = EXCLUDED.average_cost, updated_at = NOW()`,
      [companyId, warehouseId, JSON.stringify([...changed.values()])],
    );
  }

  private async resolveErpUserId(manager: EntityManager, rawUserId?: string): Promise<string | null> {
    if (!rawUserId) return null;
    try {
      const rows: Array<{ id: string }> = await manager.query(
        `SELECT id FROM erp_users WHERE id = $1 OR auth_user_id = $1 LIMIT 1`,
        [rawUserId],
      );
      return rows?.[0]?.id || rawUserId;
    } catch {
      return rawUserId;
    }
  }

  async onModuleInit(): Promise<void> {
    try {
      if (typeof this.dataSource?.query !== 'function') return;

      await this.dataSource.query(`
        ALTER TABLE stock_ledger
          ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(19, 4) NULL,
          ADD COLUMN IF NOT EXISTS total_cost NUMERIC(19, 4) NULL
      `);
      await this.dataSource.query(`
        ALTER TABLE inventory_balances
          ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(19, 4) NULL,
          ADD COLUMN IF NOT EXISTS average_cost NUMERIC(19, 4) NULL
      `);
      await this.dataSource.query(`
        ALTER TABLE material_issue_lines
          ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(19, 4) NULL,
          ADD COLUMN IF NOT EXISTS total_cost NUMERIC(19, 4) NULL
      `);
      await this.dataSource.query(`
        ALTER TABLE component_changes
          ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(19, 4) NULL
      `);

      await this.dataSource.query(`
        CREATE TABLE IF NOT EXISTS opening_stock_batches (
          id UUID PRIMARY KEY,
          company_id UUID NOT NULL,
          reference_number VARCHAR(100) NOT NULL,
          warehouse_id UUID NOT NULL,
          division_id UUID NULL,
          transaction_date TIMESTAMPTZ NOT NULL,
          status VARCHAR(20) NOT NULL DEFAULT 'POSTED',
          line_count INT NOT NULL DEFAULT 0,
          total_quantity NUMERIC(19, 4) NOT NULL DEFAULT 0,
          total_value NUMERIC(19, 4) NOT NULL DEFAULT 0,
          source VARCHAR(30) NOT NULL DEFAULT 'MANUAL',
          notes TEXT NULL,
          created_by UUID NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          reversed_by UUID NULL,
          reversed_at TIMESTAMPTZ NULL,
          restored_by UUID NULL,
          restored_at TIMESTAMPTZ NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (company_id, reference_number, warehouse_id)
        )
      `);

      await this.dataSource.query(`
        CREATE TABLE IF NOT EXISTS opening_stock_batch_lines (
          id UUID PRIMARY KEY,
          batch_row_id UUID NOT NULL REFERENCES opening_stock_batches(id) ON DELETE CASCADE,
          line_no INT NOT NULL,
          ledger_id UUID NULL,
          item_id UUID NOT NULL,
          uom_id UUID NOT NULL,
          quantity NUMERIC(19, 4) NOT NULL,
          unit_cost NUMERIC(19, 4) NOT NULL DEFAULT 0,
          total_cost NUMERIC(19, 4) NOT NULL DEFAULT 0,
          batch_id UUID NULL,
          batch_number VARCHAR(100) NULL,
          serial_number VARCHAR(100) NULL,
          notes TEXT NULL
        )
      `);

      await this.dataSource.query(`
        CREATE INDEX IF NOT EXISTS idx_opening_stock_batches_company_date
          ON opening_stock_batches (company_id, transaction_date DESC, created_at DESC)
      `);
      await this.dataSource.query(`
        CREATE INDEX IF NOT EXISTS idx_opening_stock_batch_lines_batch
          ON opening_stock_batch_lines (batch_row_id, line_no)
      `);

      // Recover & sync existing costs across items, inventory_balances, stock_ledger (OPENING/RECEIPT), and uncosted component_changes
      await this.dataSource.query(`
        UPDATE items i
           SET cost_price = mc.unit_cost
          FROM (
            SELECT DISTINCT ON (item_id) item_id, unit_cost
              FROM machine_components
             WHERE item_id IS NOT NULL AND is_active = true AND COALESCE(unit_cost, 0) > 0
             ORDER BY item_id, updated_at DESC
          ) mc
         WHERE i.id = mc.item_id
           AND (i.cost_price IS NULL OR i.cost_price = 0)
      `);

      await this.dataSource.query(`
        UPDATE items i
           SET cost_price = grn.unit_price
          FROM (
            SELECT DISTINCT ON (grl.item_id) grl.item_id, grl.uom_id, grl.unit_price
              FROM goods_receipt_lines grl
              INNER JOIN goods_receipts gr ON gr.id = grl.receipt_id
             WHERE gr.is_active = true AND grl.is_active = true AND grl.unit_price > 0
             ORDER BY grl.item_id, COALESCE(gr.receipt_date, gr.created_at) DESC, grl.created_at DESC
          ) grn
         WHERE i.id = grn.item_id
           AND grn.uom_id = i.base_uom_id
           AND (i.cost_price IS NULL OR i.cost_price = 0)
      `);

      // Item Master records a cost amount without its pricing UOM. Even when the
      // posting UOM matches the base UOM, the source cost may be per KG or per GRS.
      const skippedProductionRows: Array<{ id: string; item_code: string; uom_code: string | null }> =
        await this.dataSource.query(
          `SELECT sl.id, i.item_code, u.code AS uom_code
             FROM stock_ledger sl
             JOIN items i ON i.id = sl.item_id AND i.company_id = sl.company_id
             LEFT JOIN uoms u ON u.id = sl.uom_id
            WHERE sl.reference_type = $1
              AND UPPER(sl.transaction_type) = 'OPENING'
              AND COALESCE(sl.unit_cost, 0) = 0
              AND COALESCE(i.cost_price, 0) > 0`,
          [PRODUCTION_OPENING_STOCK_REFERENCE],
        );
      for (const row of skippedProductionRows) {
        this.logger.warn(
          `Skipped opening-stock cost backfill for ledger ${row.id}, item ${row.item_code} (${row.uom_code ?? 'unknown UOM'}). Item Master pricing UOM is unverified.`,
        );
      }

      // Produced and semi-finished items are left out: their Item Master cost was often
      // entered per KG or per GRS, which overstated stock kept in PCS.
      await this.dataSource.query(
        `UPDATE inventory_balances ib
            SET unit_cost = COALESCE(NULLIF(ib.unit_cost, 0), i.cost_price),
                average_cost = COALESCE(NULLIF(ib.average_cost, 0), i.cost_price)
           FROM items i
          WHERE i.id = ib.item_id
            AND COALESCE(i.cost_price, 0) > 0
            AND ib.uom_id = i.base_uom_id
            AND COALESCE(i.item_type, '') NOT IN ('FINISHED_GOOD', 'SEMI_FINISHED', 'WORK_IN_PROGRESS')
            AND (ib.unit_cost IS NULL OR ib.unit_cost = 0 OR ib.average_cost IS NULL OR ib.average_cost = 0)
            AND NOT EXISTS (
              SELECT 1 FROM stock_ledger sl
               WHERE sl.reference_type = $1
                 AND sl.company_id = ib.company_id AND sl.item_id = ib.item_id
                 AND sl.warehouse_id = ib.warehouse_id AND sl.uom_id = ib.uom_id
                 AND sl.location_id IS NOT DISTINCT FROM ib.location_id
                 AND sl.batch_id IS NOT DISTINCT FROM ib.batch_id
            )`,
        [PRODUCTION_OPENING_STOCK_REFERENCE],
      );

      await this.dataSource.query(
        `UPDATE stock_ledger sl
            SET unit_cost = i.cost_price,
                total_cost = ROUND((sl.quantity * i.cost_price)::numeric, 4)
           FROM items i
          WHERE i.id = sl.item_id
            AND UPPER(sl.transaction_type) = 'OPENING'
            AND sl.reference_type IS DISTINCT FROM $1
            AND COALESCE(sl.unit_cost, 0) = 0
            AND sl.uom_id = i.base_uom_id
            AND COALESCE(i.item_type, '') NOT IN ('FINISHED_GOOD', 'SEMI_FINISHED', 'WORK_IN_PROGRESS')
            AND COALESCE(i.cost_price, 0) > 0`,
        [PRODUCTION_OPENING_STOCK_REFERENCE],
      );

      await this.dataSource.query(`
        UPDATE component_changes cc
           SET unit_cost = COALESCE(NULLIF(mc.unit_cost, 0), NULLIF(i.cost_price, 0))
          FROM machine_components mc
          LEFT JOIN items i ON i.id = mc.item_id
         WHERE cc.component_id = mc.id
           AND cc.unit_cost IS NULL
           AND COALESCE(NULLIF(mc.unit_cost, 0), NULLIF(i.cost_price, 0), 0) > 0
      `);

      this.logger.log('Verified opening stock batch tables, costing columns, and unit cost sync.');
    } catch (err: any) {
      this.logger.warn(`Cost schema init/backfill skipped: ${err?.message || err}`);
    }
  }

  async postOpeningStock(
    dto: PostOpeningStockDto,
    userId?: string,
    onPhase?: (phase: OpeningStockPostPhase) => void,
  ): Promise<{
    batchId: string;
    referenceNumber: string;
    warehouseId: string;
    status: string;
    posted: number;
    totalQuantity: number;
    totalValue: number;
    lines: any[];
  }> {
    if (!dto.lines || dto.lines.length === 0) {
      throw new BadRequestException('Opening stock must have at least one line');
    }

    let phase: OpeningStockPostPhase = 'validating';
    onPhase?.(phase);
    const companyId = (dto.companyId || DEFAULT_COMPANY_ID).toLowerCase();
    const warehouseId = dto.warehouseId.toLowerCase();
    const txDate = dto.transactionDate ? new Date(dto.transactionDate) : new Date();
    if (!Number.isFinite(txDate.getTime())) throw new BadRequestException('Invalid opening stock posting date.');

    const source = (dto.source || (dto.lines.length > 5 ? 'IMPORT' : 'MANUAL')).toUpperCase().slice(0, 30);
    const movements = dto.lines.map((line, index) => {
      const quantity = Number(Number(line.quantity).toFixed(4));
      if (!Number.isFinite(quantity) || quantity <= 0) {
        throw new BadRequestException(`Line #${index + 1}: Opening quantity must be greater than 0.`);
      }
      const rate = Number(line.unitCost || 0);
      const unitCost = Number.isFinite(rate) && rate > 0 ? rate : null;
      return {
        id: randomUUID(),
        ledger_id: randomUUID(),
        line_no: index + 1,
        item_id: line.itemId.toLowerCase(),
        uom_id: line.uomId.toLowerCase(),
        location_id: line.locationId?.toLowerCase() || null,
        batch_id: line.batchId?.toLowerCase() || null,
        batch_number: line.batchNumber || null,
        serial_number: line.serialNumber || null,
        notes: line.notes || null,
        quantity,
        unit_cost: unitCost,
        total_cost: unitCost === null ? 0 : Number((quantity * unitCost).toFixed(4)),
      };
    });

    return this.dataSource.transaction(async (manager) => {
      await this.lockBatchReference(manager, companyId, dto.referenceNumber);
      const [scope] = await manager.query(
        `SELECT w.division_id, b.id, b.status, b.line_count, b.total_quantity, b.total_value,
                COALESCE((SELECT id FROM erp_users WHERE id = $4 OR auth_user_id = $4 LIMIT 1), $4::uuid) AS actor_id
           FROM warehouses w
           LEFT JOIN opening_stock_batches b
             ON b.company_id = w.company_id AND b.warehouse_id = w.id AND b.reference_number = $3
          WHERE w.company_id = $1 AND w.id = $2`,
        [companyId, warehouseId, dto.referenceNumber, userId || null],
      );
      if (!scope) throw new BadRequestException('The selected warehouse does not belong to this company.');
      const { division_id: divisionId, actor_id: resolvedUserId } = scope;

      if (scope.status === 'REVERSED') {
        throw new BadRequestException(
          `Reference '${dto.referenceNumber}' already exists as REVERSED for this warehouse. Use a new reference number or restore that batch from Opening Stock History.`,
        );
      }

      const itemIds = [...new Set(movements.map((line) => line.item_id))];
      // Match InventoryBalanceService locks, including items with no existing balance row.
      await manager.query(
        `SELECT pg_advisory_xact_lock(hashtext('inventory_balance:' || $1 || ':' || ids.item_id || ':' || $2))
           FROM unnest($3::text[]) AS ids(item_id)
          ORDER BY ids.item_id COLLATE "C"`,
        [companyId, warehouseId, itemIds],
      );

      const [stock] = await manager.query(
        `WITH balances AS (
           SELECT b.id, b.item_id, b.location_id, b.batch_id, b.uom_id, b.on_hand, b.reserved, b.available,
                  b.status, b.unit_cost, b.average_cost
             FROM inventory_balances b
            WHERE b.company_id = $1 AND b.warehouse_id = $2 AND b.item_id = ANY($3::uuid[])
            ORDER BY b.item_id, b.id
            FOR UPDATE
         ), invalid AS (
           SELECT line.line_no
             FROM jsonb_to_recordset($4::jsonb) AS line(
               line_no int, item_id uuid, uom_id uuid, location_id uuid, batch_id uuid
             )
             LEFT JOIN items i ON i.id = line.item_id AND i.company_id = $1
             LEFT JOIN uoms u ON u.id = line.uom_id AND (u.company_id IS NULL OR u.company_id = $1)
             LEFT JOIN warehouse_locations l ON l.id = line.location_id AND l.warehouse_id = $2
             LEFT JOIN batches b ON b.id = line.batch_id AND b.item_id = line.item_id AND b.company_id = $1
            WHERE i.id IS NULL OR u.id IS NULL OR (line.location_id IS NOT NULL AND l.id IS NULL)
               OR (line.batch_id IS NOT NULL AND b.id IS NULL)
            ORDER BY line.line_no LIMIT 1
         )
         SELECT (SELECT line_no FROM invalid) AS invalid_line,
                COALESCE((SELECT jsonb_agg(balances ORDER BY item_id, id) FROM balances), '[]'::jsonb) AS balances`,
        [companyId, warehouseId, itemIds, JSON.stringify(movements)],
      );
      if (stock.invalid_line != null) {
        throw new BadRequestException(`Line #${stock.invalid_line}: Invalid item, unit of measure, location, or batch.`);
      }

      const batchRowId = scope.id || randomUUID();
      const baseLineNo = Number(scope.line_count || 0);
      phase = 'writing';
      onPhase?.(phase);

      if (!scope.id) {
        await manager.query(
          `INSERT INTO opening_stock_batches (
             id, company_id, reference_number, warehouse_id, division_id, transaction_date,
             status, line_count, total_quantity, total_value, source, notes, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, 'POSTED', 0, 0, 0, $7, $8, $9)`,
          [batchRowId, companyId, dto.referenceNumber, warehouseId, divisionId, txDate, source, dto.notes || null, resolvedUserId],
        );
      }

      const lots = movements.filter((line) => line.batch_number && !line.batch_id);
      if (lots.length) {
        const lotRows = JSON.stringify(lots);
        await manager.query(
          `INSERT INTO batches (company_id, warehouse_id, item_id, batch_number, quantity, created_by, updated_by)
           SELECT DISTINCT ON (item_id, batch_number) $1, $2, item_id, batch_number, quantity, $3, $3
             FROM jsonb_to_recordset($4::jsonb) AS lot(item_id uuid, batch_number text, quantity numeric, line_no int)
            ORDER BY item_id, batch_number, line_no
           ON CONFLICT (batch_number, item_id, company_id) DO NOTHING`,
          [companyId, warehouseId, resolvedUserId, lotRows],
        );
        const resolvedLots: Array<{ line_no: number; id: string }> = await manager.query(
          `SELECT lot.line_no, b.id
             FROM jsonb_to_recordset($2::jsonb) AS lot(item_id uuid, batch_number text, line_no int)
             JOIN batches b ON b.company_id = $1 AND b.item_id = lot.item_id AND b.batch_number = lot.batch_number`,
          [companyId, lotRows],
        );
        const lotIds = new Map(resolvedLots.map((lot) => [lot.line_no, lot.id]));
        for (const line of lots) {
          line.batch_id = lotIds.get(line.line_no) ?? null;
          if (!line.batch_id) throw new BadRequestException(`Line #${line.line_no}: The stock lot could not be resolved.`);
        }
      }

      await manager.query(
        `WITH lines AS (
           SELECT * FROM jsonb_to_recordset($7::jsonb) AS line(
             id uuid, ledger_id uuid, line_no int, item_id uuid, uom_id uuid, location_id uuid, batch_id uuid,
             batch_number text, serial_number text, notes text, quantity numeric, unit_cost numeric, total_cost numeric
           )
         ), ledger AS (
           INSERT INTO stock_ledger (
             id, company_id, division_id, warehouse_id, transaction_type, transaction_date, direction,
             reference_id, reference_type, reference_number, created_by, item_id, uom_id, location_id,
             batch_id, serial_number, notes, quantity, unit_cost, total_cost
           )
           SELECT ledger_id, $1, $2, $3, 'OPENING', $4, 'IN', $5, 'OPENING_STOCK', $6, $8,
                  item_id, uom_id, location_id, batch_id, serial_number, notes, quantity, unit_cost,
                  CASE WHEN unit_cost IS NOT NULL THEN total_cost END
             FROM lines
           RETURNING id
         )
         INSERT INTO opening_stock_batch_lines (
           id, batch_row_id, line_no, ledger_id, item_id, uom_id, quantity, unit_cost, total_cost,
           batch_id, batch_number, serial_number, notes
         )
         SELECT lines.id, $5, line_no + $9::int, ledger.id, item_id, uom_id, quantity, COALESCE(unit_cost, 0),
                total_cost, batch_id, batch_number, serial_number, notes
           FROM lines JOIN ledger ON ledger.id = lines.ledger_id`,
        [companyId, divisionId, warehouseId, txDate, batchRowId, dto.referenceNumber, JSON.stringify(movements), resolvedUserId, baseLineNo],
      );

      await this.writeOpeningBalances(manager, companyId, warehouseId, stock.balances, movements);

      phase = 'finalizing';
      onPhase?.(phase);
      const firstRates = new Map<string, number>();
      let addedQty = 0;
      let addedVal = 0;
      const results = movements.map((line) => {
        addedQty += line.quantity;
        addedVal += line.total_cost;
        if (line.unit_cost !== null && !firstRates.has(line.item_id)) {
          firstRates.set(line.item_id, line.unit_cost);
        }
        return {
          ledgerId: line.ledger_id,
          itemId: line.item_id,
          quantity: line.quantity,
          unitCost: line.unit_cost,
          totalCost: line.total_cost,
          batchId: line.batch_id,
        };
      });

      if (firstRates.size) {
        await manager.query(
          `WITH rates AS (
             SELECT * FROM unnest($2::uuid[], $3::numeric[]) AS rate(item_id, unit_cost)
           ), item_costs AS (
             UPDATE items i SET cost_price = rates.unit_cost
               FROM rates
              WHERE i.id = rates.item_id AND i.company_id = $1 AND COALESCE(i.cost_price, 0) = 0
           )
           UPDATE machine_components mc SET unit_cost = rates.unit_cost
             FROM rates
            WHERE mc.item_id = rates.item_id AND mc.company_id = $1 AND mc.is_active = true
              AND COALESCE(mc.unit_cost, 0) = 0`,
          [companyId, [...firstRates.keys()], [...firstRates.values()]],
        );
      }

      const nextLineCount = baseLineNo + results.length;
      const nextTotalQty = Number((Number(scope.total_quantity || 0) + addedQty).toFixed(4));
      const nextTotalVal = Number((Number(scope.total_value || 0) + addedVal).toFixed(4));

      await manager.query(
        `UPDATE opening_stock_batches
            SET line_count = $1,
                total_quantity = $2,
                total_value = $3,
                updated_at = NOW()
          WHERE id = $4`,
        [nextLineCount, nextTotalQty, nextTotalVal, batchRowId],
      );

      // C1: DR 1210 Raw Material Inventory / CR 3900 Opening Balance Equity (same transaction).
      await this.syncOpeningGl(
        manager,
        {
          id: batchRowId,
          company_id: companyId,
          reference_number: dto.referenceNumber,
          warehouse_id: warehouseId,
          division_id: divisionId,
          transaction_date: txDate,
        },
        resolvedUserId,
      );

      this.logger.log(
        `Opening stock batch ${dto.referenceNumber} (${source}) posted: ${results.length} lines, qty=${addedQty}, value=${addedVal}`,
      );

      return {
        batchId: batchRowId,
        referenceNumber: dto.referenceNumber,
        warehouseId,
        status: 'POSTED',
        posted: results.length,
        totalQuantity: addedQty,
        totalValue: Number(addedVal.toFixed(2)),
        lines: results,
      };
    }).catch((error: unknown) => {
      throw this.postFailure(error, phase);
    });
  }

  async getHistory(
    companyId: string,
    filters?: { warehouseId?: string; divisionId?: string; status?: string; search?: string },
  ) {
    const statusFilter = filters?.status ? String(filters.status).toUpperCase() : 'ALL';
    const searchTerm = filters?.search?.trim() ? `%${filters.search.trim()}%` : null;

    // 1. Query tracked batches from opening_stock_batches
    const batchParams: any[] = [companyId];
    const batchConds: string[] = ['osb.company_id = $1'];

    if (filters?.warehouseId) {
      batchParams.push(filters.warehouseId);
      batchConds.push(`osb.warehouse_id = $${batchParams.length}`);
    }
    if (filters?.divisionId) {
      batchParams.push(filters.divisionId);
      batchConds.push(`COALESCE(osb.division_id, w.division_id) = $${batchParams.length}`);
    }
    if (statusFilter === 'POSTED' || statusFilter === 'REVERSED') {
      batchParams.push(statusFilter);
      batchConds.push(`osb.status = $${batchParams.length}`);
    }
    if (searchTerm) {
      batchParams.push(searchTerm);
      const p = `$${batchParams.length}`;
      batchConds.push(`(
        osb.reference_number ILIKE ${p}
        OR w.name ILIKE ${p}
        OR d.name ILIKE ${p}
        OR EXISTS (
          SELECT 1
            FROM opening_stock_batch_lines obl
            JOIN items it ON it.id = obl.item_id
           WHERE obl.batch_row_id = osb.id
             AND (it.item_code ILIKE ${p} OR it.name ILIKE ${p})
        )
      )`);
    }

    let trackedBatches: any[] = [];
    try {
      trackedBatches = await this.dataSource.query(
        `SELECT
           osb.id,
           osb.reference_number,
           osb.transaction_date,
           osb.warehouse_id,
           COALESCE(osb.division_id, w.division_id) AS division_id,
           osb.status,
           osb.line_count,
           osb.total_quantity,
           osb.total_value,
           osb.source,
           osb.notes,
           osb.created_at,
           osb.reversed_at,
           osb.restored_at,
           w.warehouse_code,
           w.name AS warehouse_name,
           d.name AS division_name,
           COALESCE(NULLIF(TRIM(CONCAT(COALESCE(cu.first_name, ''), ' ', COALESCE(cu.last_name, ''))), ''), cu.username, 'System') AS created_by_name,
           COALESCE(NULLIF(TRIM(CONCAT(COALESCE(ru.first_name, ''), ' ', COALESCE(ru.last_name, ''))), ''), ru.username, NULL) AS reversed_by_name,
           COALESCE(NULLIF(TRIM(CONCAT(COALESCE(rsu.first_name, ''), ' ', COALESCE(rsu.last_name, ''))), ''), rsu.username, NULL) AS restored_by_name
         FROM opening_stock_batches osb
         LEFT JOIN warehouses w ON w.id = osb.warehouse_id
         LEFT JOIN divisions d ON d.id = COALESCE(osb.division_id, w.division_id)
         LEFT JOIN erp_users cu ON cu.id = osb.created_by
         LEFT JOIN erp_users ru ON ru.id = osb.reversed_by
         LEFT JOIN erp_users rsu ON rsu.id = osb.restored_by
         WHERE ${batchConds.join(' AND ')}
         ORDER BY osb.transaction_date DESC, osb.created_at DESC
         LIMIT 500`,
        batchParams,
      );
    } catch (err: any) {
      this.logger.warn(`Tracked batch query fallback: ${err?.message || err}`);
      trackedBatches = [];
    }

    const trackedIds = trackedBatches.map((b) => b.id);
    const trackedKeySet = new Set<string>(
      trackedBatches.map((b) => `${b.reference_number || 'OPN-UNREF'}::${b.warehouse_id || ''}`),
    );

    const linesByBatchId = new Map<string, any[]>();
    if (trackedIds.length > 0) {
      const batchLineRows = await this.dataSource.query(
        `SELECT
           obl.id,
           obl.batch_row_id,
           obl.line_no,
           obl.ledger_id,
           obl.item_id,
           obl.uom_id,
           obl.quantity,
           COALESCE(NULLIF(obl.unit_cost, 0), NULLIF(i.cost_price, 0), 0) AS unit_cost,
           obl.total_cost,
           obl.batch_id,
           COALESCE(obl.batch_number, b.batch_number) AS batch_number,
           obl.serial_number,
           obl.notes,
           i.item_code,
           i.name AS item_name,
           i.item_type,
           u.code AS uom_code
         FROM opening_stock_batch_lines obl
         LEFT JOIN items i ON i.id = obl.item_id
         LEFT JOIN uoms u ON u.id = obl.uom_id
         LEFT JOIN batches b ON b.id = obl.batch_id
         WHERE obl.batch_row_id = ANY($1::uuid[])
         ORDER BY obl.line_no ASC, i.item_code ASC`,
        [trackedIds],
      );
      for (const ln of batchLineRows || []) {
        const list = linesByBatchId.get(ln.batch_row_id) || [];
        const qty = Number(ln.quantity || 0);
        const unitCost = Number(ln.unit_cost || 0);
        list.push({
          ledgerId: ln.ledger_id || ln.id,
          itemId: ln.item_id,
          itemCode: ln.item_code || '',
          itemName: ln.item_name || '',
          itemType: ln.item_type || '',
          uomId: ln.uom_id,
          uomCode: ln.uom_code || '',
          quantity: qty,
          unitCost,
          totalCost: Number((qty * unitCost).toFixed(2)),
          batchNumber: ln.batch_number || null,
          serialNumber: ln.serial_number || null,
          notes: ln.notes || null,
          createdAt: null,
        });
        linesByBatchId.set(ln.batch_row_id, list);
      }
    }

    const resultList: any[] = trackedBatches.map((b) => {
      const ref = b.reference_number || 'OPN-UNREF';
      const lines = linesByBatchId.get(b.id) || [];
      const lineSumQty = lines.reduce((s, l) => s + Number(l.quantity || 0), 0);
      const lineSumVal = Number(lines.reduce((s, l) => s + Number(l.totalCost || 0), 0).toFixed(2));
      return {
        key: `${ref}::${b.warehouse_id || ''}`,
        batchId: b.id,
        referenceNumber: ref,
        transactionDate: b.transaction_date,
        warehouseId: b.warehouse_id,
        warehouseCode: b.warehouse_code || '',
        warehouseName: b.warehouse_name || 'Unknown Warehouse',
        divisionId: b.division_id || null,
        divisionName: b.division_name || '',
        status: b.status || 'POSTED',
        source: b.source || 'MANUAL',
        createdByName: b.created_by_name || 'System',
        createdAt: b.created_at,
        reversedAt: b.reversed_at || null,
        reversedByName: b.reversed_by_name || null,
        restoredAt: b.restored_at || null,
        restoredByName: b.restored_by_name || null,
        lineCount: lines.length > 0 ? lines.length : Number(b.line_count || 0),
        totalQuantity: lines.length > 0 ? lineSumQty : Number(b.total_quantity || 0),
        totalValue: lines.length > 0 ? lineSumVal : Number(b.total_value || 0),
        lines,
      };
    });

    // 2. Include historical un-tracked stock_ledger IN opening rows unless status filter is strictly REVERSED
    if (statusFilter !== 'REVERSED') {
      const params: any[] = [companyId];
      const conds: string[] = [
        'sl.company_id = $1',
        "sl.direction = 'IN'",
        "UPPER(COALESCE(sl.reference_type, '')) <> 'OPENING_REVERSAL'",
        "(UPPER(sl.transaction_type) = 'OPENING' OR UPPER(COALESCE(sl.reference_type, '')) IN ('OPENING', 'OPENING_STOCK', 'PRODUCTION_ITEM_OPEN_STOCK', 'OPENING_RESTORE'))",
      ];

      if (filters?.warehouseId) {
        params.push(filters.warehouseId);
        conds.push(`sl.warehouse_id = $${params.length}`);
      }
      if (filters?.divisionId) {
        params.push(filters.divisionId);
        conds.push(`w.division_id = $${params.length}`);
      }
      if (searchTerm) {
        params.push(searchTerm);
        const p = `$${params.length}`;
        conds.push(`(sl.reference_number ILIKE ${p} OR i.item_code ILIKE ${p} OR i.name ILIKE ${p} OR w.name ILIKE ${p} OR d.name ILIKE ${p})`);
      }

      const rows = await this.dataSource.query(
        `SELECT
           sl.id AS ledger_id,
           sl.reference_number,
           sl.transaction_date,
           sl.warehouse_id,
           w.division_id,
           sl.item_id,
           sl.uom_id,
           sl.quantity,
           COALESCE(NULLIF(sl.unit_cost, 0), NULLIF(i.cost_price, 0), 0) AS unit_cost,
           sl.serial_number,
           sl.notes,
           sl.created_at,
           i.item_code,
           i.name AS item_name,
           i.item_type,
           u.code AS uom_code,
           w.warehouse_code AS warehouse_code,
           w.name AS warehouse_name,
           d.name AS division_name,
           b.batch_number,
           COALESCE(NULLIF(TRIM(CONCAT(COALESCE(usr.first_name, ''), ' ', COALESCE(usr.last_name, ''))), ''), usr.username, 'System') AS created_by_name
         FROM stock_ledger sl
         LEFT JOIN items i ON i.id = sl.item_id
         LEFT JOIN uoms u ON u.id = sl.uom_id
         LEFT JOIN warehouses w ON w.id = sl.warehouse_id
         LEFT JOIN divisions d ON d.id = w.division_id
         LEFT JOIN batches b ON b.id = sl.batch_id
         LEFT JOIN erp_users usr ON usr.id = sl.created_by
         WHERE ${conds.join(' AND ')}
         ORDER BY sl.transaction_date DESC, sl.created_at DESC, i.item_code ASC
         LIMIT 1000`,
        params,
      );

      const legacyBatches = new Map<string, any>();
      for (const r of rows || []) {
        const ref = r.reference_number || 'OPN-UNREF';
        const key = `${ref}::${r.warehouse_id || ''}`;
        if (trackedKeySet.has(key)) continue;
        if (!legacyBatches.has(key)) {
          legacyBatches.set(key, {
            key,
            batchId: null,
            referenceNumber: ref,
            transactionDate: r.transaction_date,
            warehouseId: r.warehouse_id,
            warehouseCode: r.warehouse_code || '',
            warehouseName: r.warehouse_name || 'Unknown Warehouse',
            divisionId: r.division_id || null,
            divisionName: r.division_name || '',
            status: 'POSTED',
            source: 'LEGACY',
            createdByName: r.created_by_name || 'System',
            createdAt: r.created_at,
            reversedAt: null,
            reversedByName: null,
            restoredAt: null,
            restoredByName: null,
            lineCount: 0,
            totalQuantity: 0,
            totalValue: 0,
            lines: [],
          });
        }
        const batch = legacyBatches.get(key)!;
        const qty = Number(r.quantity || 0);
        const unitCost = Number(r.unit_cost || 0);
        batch.lineCount += 1;
        batch.totalQuantity += qty;
        batch.totalValue = Number((batch.totalValue + qty * unitCost).toFixed(2));
        batch.lines.push({
          ledgerId: r.ledger_id,
          itemId: r.item_id,
          itemCode: r.item_code || '',
          itemName: r.item_name || '',
          itemType: r.item_type || '',
          uomId: r.uom_id,
          uomCode: r.uom_code || '',
          quantity: qty,
          unitCost,
          totalCost: Number((qty * unitCost).toFixed(2)),
          batchNumber: r.batch_number || null,
          serialNumber: r.serial_number || null,
          notes: r.notes || null,
          createdAt: r.created_at,
        });
      }

      for (const lb of legacyBatches.values()) {
        resultList.push(lb);
      }
    }

    resultList.sort((a, b) => {
      const da = a.transactionDate ? new Date(a.transactionDate).getTime() : 0;
      const db = b.transactionDate ? new Date(b.transactionDate).getTime() : 0;
      if (db !== da) return db - da;
      const ca = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const cb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return cb - ca;
    });

    return resultList;
  }

  /** Ensure a batch exists in `opening_stock_batches` + `opening_stock_batch_lines` (backfilling legacy batches on demand). */
  private async resolveOrSnapshotBatch(
    manager: EntityManager,
    companyId: string,
    referenceNumber: string,
    warehouseId?: string,
  ): Promise<{
    id: string;
    company_id: string;
    reference_number: string;
    warehouse_id: string;
    division_id: string | null;
    transaction_date: Date;
    status: string;
    line_count: number;
    total_quantity: number;
    total_value: number;
  }> {
    const params: any[] = [companyId, referenceNumber];
    let whClause = '';
    if (warehouseId) {
      params.push(warehouseId);
      whClause = `AND warehouse_id = $${params.length}`;
    }

    const found = await manager.query(
      `SELECT * FROM opening_stock_batches
        WHERE company_id = $1 AND reference_number = $2 ${whClause}
        ORDER BY created_at DESC`,
      params,
    );
    if (found.length > 1) {
      throw new BadRequestException(
        `Multiple warehouses share batch reference '${referenceNumber}'. Please specify warehouseId.`,
      );
    }
    if (found.length === 1) {
      return found[0];
    }

    // Backfill from historical stock_ledger rows
    const ledgerRows = await manager.query(
      `SELECT sl.*, w.division_id AS wh_division_id, b.batch_number
         FROM stock_ledger sl
         LEFT JOIN warehouses w ON w.id = sl.warehouse_id
         LEFT JOIN batches b ON b.id = sl.batch_id
        WHERE sl.company_id = $1 AND sl.reference_number = $2 ${warehouseId ? 'AND sl.warehouse_id = $3' : ''}
          AND sl.direction = 'IN'
          AND UPPER(COALESCE(sl.reference_type, '')) <> 'OPENING_REVERSAL'
          AND (UPPER(sl.transaction_type) = 'OPENING' OR UPPER(COALESCE(sl.reference_type, '')) IN ('OPENING', 'OPENING_STOCK', 'PRODUCTION_ITEM_OPEN_STOCK', 'OPENING_RESTORE'))
        ORDER BY sl.created_at ASC`,
      params,
    );
    if (!ledgerRows.length) {
      throw new NotFoundException(`Opening stock batch '${referenceNumber}' not found`);
    }

    const distinctWhIds = new Set(ledgerRows.map((r: any) => r.warehouse_id));
    if (distinctWhIds.size > 1 && !warehouseId) {
      throw new BadRequestException(
        `Multiple warehouses share batch reference '${referenceNumber}'. Please specify warehouseId.`,
      );
    }

    const first = ledgerRows[0];
    const batchRowId = randomUUID();
    const totalQty = ledgerRows.reduce((s: number, r: any) => s + Number(r.quantity || 0), 0);
    const totalVal = Number(
      ledgerRows
        .reduce((s: number, r: any) => s + Number(r.quantity || 0) * Number(r.unit_cost || 0), 0)
        .toFixed(4),
    );

    await manager.query(
      `INSERT INTO opening_stock_batches (
         id, company_id, reference_number, warehouse_id, division_id, transaction_date,
         status, line_count, total_quantity, total_value, source, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6, 'POSTED', $7, $8, $9, 'LEGACY', $10)`,
      [
        batchRowId,
        companyId,
        referenceNumber,
        first.warehouse_id,
        first.division_id || first.wh_division_id || null,
        first.transaction_date || new Date(),
        ledgerRows.length,
        totalQty,
        totalVal,
        first.created_by || null,
      ],
    );

    for (let i = 0; i < ledgerRows.length; i++) {
      const r = ledgerRows[i];
      const qty = Number(r.quantity || 0);
      const uCost = Number(r.unit_cost || 0);
      await manager.query(
        `INSERT INTO opening_stock_batch_lines (
           id, batch_row_id, line_no, ledger_id, item_id, uom_id,
           quantity, unit_cost, total_cost, batch_id, batch_number, serial_number, notes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          randomUUID(),
          batchRowId,
          i + 1,
          r.id,
          r.item_id,
          r.uom_id,
          qty,
          uCost,
          Number((qty * uCost).toFixed(4)),
          r.batch_id || null,
          r.batch_number || null,
          r.serial_number || null,
          r.notes || null,
        ],
      );
    }

    return {
      id: batchRowId,
      company_id: companyId,
      reference_number: referenceNumber,
      warehouse_id: first.warehouse_id,
      division_id: first.division_id || first.wh_division_id || null,
      transaction_date: first.transaction_date || new Date(),
      status: 'POSTED',
      line_count: ledgerRows.length,
      total_quantity: totalQty,
      total_value: totalVal,
    };
  }

  /**
   * Safely undo / reverse a posted Opening Stock batch:
   * - Prevents negative stock if quantities were already consumed (unless warehouse/item policy allows negative stock)
   * - Posts exact reversing OUT ledger entries (transactionType='OPENING', direction='OUT', referenceType='OPENING_REVERSAL')
   * - Deducts batch quantities from inventory_balances atomically
   * - Retains preserved lines under status='REVERSED' so it can be restored later in 1 click
   */
  async reverseBatch(
    companyId: string,
    referenceNumber: string,
    warehouseId?: string,
    userId?: string,
    ctx?: OpeningStockActorContext,
    reasonInput?: string | null,
  ) {
    const reason = this.assertAdminWithReason(ctx, reasonInput, 'reverse');
    return this.runInTransaction(async (manager) => {
      await this.lockBatchReference(manager, companyId, referenceNumber);
      const resolvedUserId = await this.resolveErpUserId(manager, userId);
      const batch = await this.resolveOrSnapshotBatch(manager, companyId, referenceNumber, warehouseId);
      if (batch.status === 'REVERSED') {
        throw new BadRequestException(`Opening stock batch '${referenceNumber}' is already reversed.`);
      }

      const lines: Array<{
        id: string;
        item_id: string;
        uom_id: string;
        quantity: string | number;
        unit_cost: string | number;
        total_cost: string | number;
        batch_id: string | null;
        batch_number: string | null;
        serial_number: string | null;
        notes: string | null;
        item_code: string | null;
        item_name: string | null;
      }> = await manager.query(
        `SELECT obl.*, i.item_code, i.name AS item_name
           FROM opening_stock_batch_lines obl
           LEFT JOIN items i ON i.id = obl.item_id
          WHERE obl.batch_row_id = $1
          ORDER BY obl.line_no ASC`,
        [batch.id],
      );

      if (!lines.length) {
        throw new BadRequestException(`Opening stock batch '${referenceNumber}' has no lines to reverse.`);
      }

      const whRows: Array<{ name: string }> = await manager.query(
        `SELECT name FROM warehouses WHERE id = $1 LIMIT 1`,
        [batch.warehouse_id],
      );
      const warehouseName = whRows?.[0]?.name || 'this warehouse';

      // Pre-validate on-hand quantities across batch lines to give crystal-clear item-level errors before deducting
      const requiredByKey = new Map<string, { itemId: string; batchId: string | null; itemLabel: string; required: number }>();
      for (const ln of lines) {
        const q = Number(ln.quantity || 0);
        if (q <= 0) continue;
        const k = `${ln.item_id}::${ln.batch_id || ''}`;
        const existing = requiredByKey.get(k);
        if (existing) {
          existing.required += q;
        } else {
          requiredByKey.set(k, {
            itemId: ln.item_id,
            batchId: ln.batch_id || null,
            itemLabel: ln.item_code ? `${ln.item_code} (${ln.item_name || ''})` : ln.item_id,
            required: q,
          });
        }
      }

      for (const check of requiredByKey.values()) {
        const policyRows: Array<{ allow_negative_stock: boolean }> = await manager.query(
          `SELECT allow_negative_stock FROM inventory_policies WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3 LIMIT 1`,
          [companyId, check.itemId, batch.warehouse_id],
        );
        const allowNeg = Boolean(policyRows?.[0]?.allow_negative_stock);
        if (!allowNeg) {
          const balQuery = check.batchId
            ? `SELECT COALESCE(SUM(on_hand), 0) AS on_hand FROM inventory_balances WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3 AND batch_id = $4 AND status = 'ACTIVE'`
            : `SELECT COALESCE(SUM(on_hand), 0) AS on_hand FROM inventory_balances WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3 AND status = 'ACTIVE'`;
          const balParams = check.batchId
            ? [companyId, check.itemId, batch.warehouse_id, check.batchId]
            : [companyId, check.itemId, batch.warehouse_id];
          const balRows: Array<{ on_hand: string | number }> = await manager.query(balQuery, balParams);
          const onHand = Number(balRows?.[0]?.on_hand || 0);
          if (onHand + 0.0001 < check.required) {
            throw new BadRequestException(
              `Cannot reverse batch '${referenceNumber}': Item ${check.itemLabel} only has ${onHand} on hand in ${warehouseName}, but reversal requires ${check.required}. Stock may have already been issued or consumed.`,
            );
          }
        }
      }

      for (const ln of lines) {
        const qty = Number(ln.quantity || 0);
        if (qty <= 0) continue;

        await this.balanceService.updateBalance(
          companyId,
          ln.item_id,
          batch.warehouse_id,
          null,
          ln.batch_id || null,
          ln.uom_id,
          qty,
          'OUT',
          manager,
          false,
        );

        const unitCost = Number(ln.unit_cost || 0);
        await this.ledgerService.create(
          {
            companyId,
            transactionType: 'OPENING',
            transactionDate: new Date(),
            itemId: ln.item_id,
            warehouseId: batch.warehouse_id,
            quantity: qty,
            unitCost: unitCost > 0 ? unitCost : null,
            totalCost: unitCost > 0 ? Number((qty * unitCost).toFixed(4)) : null,
            uomId: ln.uom_id,
            direction: 'OUT',
            referenceType: 'OPENING_REVERSAL',
            referenceId: batch.id,
            referenceNumber: batch.reference_number,
            batchId: ln.batch_id || undefined,
            serialNumber: ln.serial_number || undefined,
            divisionId: batch.division_id || null,
            notes: `Reversal of Opening Stock batch ${batch.reference_number}`,
            createdBy: resolvedUserId || undefined,
          },
          manager,
        );
      }

      await manager.query(
        `UPDATE opening_stock_batches
            SET status = 'REVERSED',
                reversed_by = $1,
                reversed_at = NOW(),
                updated_at = NOW()
          WHERE id = $2`,
        [resolvedUserId, batch.id],
      );

      await this.syncOpeningGl(manager, batch, resolvedUserId, reason);
      await this.auditOpening(manager, ctx, {
        action: 'ADMIN_OVERRIDE_CANCEL',
        targetId: batch.id,
        targetName: batch.reference_number,
        previousStatus: batch.status || 'POSTED',
        details: `Administrator reversed Opening Stock batch ${batch.reference_number} (${lines.length} lines); stock and opening GL journal reversed.`,
        reason,
      });

      this.logger.log(`Reversed Opening Stock batch ${referenceNumber} (${lines.length} lines)`);

      return {
        reversed: true,
        batchId: batch.id,
        referenceNumber: batch.reference_number,
        warehouseId: batch.warehouse_id,
        status: 'REVERSED',
        lineCount: lines.length,
        totalQuantity: Number(batch.total_quantity || 0),
        totalValue: Number(batch.total_value || 0),
      };
    });
  }

  /**
   * Restore / Re-Post a previously reversed Opening Stock batch atomically.
   */
  async restoreBatch(
    companyId: string,
    referenceNumber: string,
    warehouseId?: string,
    userId?: string,
    ctx?: OpeningStockActorContext,
    reasonInput?: string | null,
  ) {
    const reason = this.assertAdminWithReason(ctx, reasonInput, 'restore');
    return this.runInTransaction(async (manager) => {
      await this.lockBatchReference(manager, companyId, referenceNumber);
      const resolvedUserId = await this.resolveErpUserId(manager, userId);
      const params: any[] = [companyId, referenceNumber];
      let whClause = '';
      if (warehouseId) {
        params.push(warehouseId);
        whClause = `AND warehouse_id = $${params.length}`;
      }

      const found = await manager.query(
        `SELECT * FROM opening_stock_batches
          WHERE company_id = $1 AND reference_number = $2 ${whClause}
          ORDER BY created_at DESC`,
        params,
      );
      if (!found || !found.length) {
        throw new NotFoundException(`Opening stock batch '${referenceNumber}' not found`);
      }
      if (found.length > 1) {
        throw new BadRequestException(
          `Multiple warehouses share batch reference '${referenceNumber}'. Please specify warehouseId.`,
        );
      }

      const batch = found[0];
      // M5: a restored batch is re-posted on its original document date, not today.
      const originalDate = batch.transaction_date ? new Date(batch.transaction_date) : null;
      const restoreDate = originalDate && !Number.isNaN(originalDate.getTime()) ? originalDate : new Date();
      if (batch.status !== 'REVERSED') {
        throw new BadRequestException(
          `Opening stock batch '${referenceNumber}' is currently '${batch.status}', not REVERSED.`,
        );
      }

      const lines: Array<{
        id: string;
        item_id: string;
        uom_id: string;
        quantity: string | number;
        unit_cost: string | number;
        total_cost: string | number;
        batch_id: string | null;
        batch_number: string | null;
        serial_number: string | null;
        notes: string | null;
      }> = await manager.query(
        `SELECT * FROM opening_stock_batch_lines
          WHERE batch_row_id = $1
          ORDER BY line_no ASC`,
        [batch.id],
      );

      if (!lines.length) {
        throw new BadRequestException(`Opening stock batch '${referenceNumber}' has no preserved lines to restore.`);
      }

      const uniqueItemIds = Array.from(new Set(lines.map((l) => l.item_id).filter(Boolean)));
      const onHandByItem = new Map<string, number>();
      if (uniqueItemIds.length > 0) {
        const prevRows: Array<{ item_id: string; prev_qty: string | number }> = await manager.query(
          `SELECT item_id, COALESCE(SUM(on_hand), 0) AS prev_qty
             FROM inventory_balances
            WHERE company_id = $1 AND warehouse_id = $2 AND status = 'ACTIVE' AND item_id = ANY($3::uuid[])
            GROUP BY item_id`,
          [companyId, batch.warehouse_id, uniqueItemIds],
        );
        for (const r of prevRows || []) {
          onHandByItem.set(r.item_id, Number(r.prev_qty || 0));
        }
      }

      for (const ln of lines) {
        const qty = Number(ln.quantity || 0);
        if (qty <= 0) continue;

        let batchId = ln.batch_id || undefined;
        if (ln.batch_number && !batchId) {
          const existingLot: Array<{ id: string }> = await manager.query(
            `SELECT id FROM batches WHERE company_id = $1 AND item_id = $2 AND batch_number = $3 LIMIT 1`,
            [companyId, ln.item_id, ln.batch_number],
          );
          if (existingLot?.[0]?.id) {
            batchId = existingLot[0].id;
          } else {
            const created = await this.batchService.create(
              {
                companyId,
                itemId: ln.item_id,
                warehouseId: batch.warehouse_id,
                batchNumber: ln.batch_number,
                quantity: qty,
              },
              userId,
            );
            batchId = created.id;
          }
        }

        const prevOnHand = onHandByItem.get(ln.item_id) || 0;
        const unitCost = Number(ln.unit_cost || 0);
        const totalCost = unitCost > 0 ? Number((qty * unitCost).toFixed(4)) : null;

        const ledgerEntry = await this.ledgerService.create(
          {
            companyId,
            transactionType: 'OPENING',
            transactionDate: restoreDate,
            itemId: ln.item_id,
            warehouseId: batch.warehouse_id,
            quantity: qty,
            unitCost: unitCost > 0 ? unitCost : null,
            totalCost,
            uomId: ln.uom_id,
            direction: 'IN',
            referenceType: 'OPENING_RESTORE',
            referenceId: batch.id,
            referenceNumber: batch.reference_number,
            batchId,
            serialNumber: ln.serial_number || undefined,
            divisionId: batch.division_id || null,
            notes: `Restore of Opening Stock batch ${batch.reference_number}`,
            createdBy: resolvedUserId || undefined,
          },
          manager,
        );

        await this.balanceService.updateBalance(
          companyId,
          ln.item_id,
          batch.warehouse_id,
          null,
          batchId || null,
          ln.uom_id,
          qty,
          'IN',
          manager,
        );

        if (unitCost > 0) {
          await this.balanceService.updateWeightedAverageCost(
            companyId,
            ln.item_id,
            batch.warehouse_id,
            qty,
            unitCost,
            prevOnHand,
            manager,
          );
        }

        onHandByItem.set(ln.item_id, prevOnHand + qty);

        await manager.query(
          `UPDATE opening_stock_batch_lines SET ledger_id = $1, batch_id = COALESCE($2, batch_id) WHERE id = $3`,
          [ledgerEntry.id, batchId || null, ln.id],
        );
      }

      await manager.query(
        `UPDATE opening_stock_batches
            SET status = 'POSTED',
                restored_by = $1,
                restored_at = NOW(),
                updated_at = NOW()
          WHERE id = $2`,
        [resolvedUserId, batch.id],
      );

      await this.syncOpeningGl(manager, batch, resolvedUserId, reason);
      await this.auditOpening(manager, ctx, {
        action: 'ADMIN_OVERRIDE_REOPEN',
        targetId: batch.id,
        targetName: batch.reference_number,
        previousStatus: 'REVERSED',
        details: `Administrator restored Opening Stock batch ${batch.reference_number} (${lines.length} lines); stock and opening GL journal re-posted.`,
        reason,
      });

      this.logger.log(`Restored Opening Stock batch ${referenceNumber} (${lines.length} lines)`);

      return {
        restored: true,
        batchId: batch.id,
        referenceNumber: batch.reference_number,
        warehouseId: batch.warehouse_id,
        status: 'POSTED',
        lineCount: lines.length,
        totalQuantity: Number(batch.total_quantity || 0),
        totalValue: Number(batch.total_value || 0),
      };
    });
  }

  private async recalculateBatchTotals(manager: EntityManager, batchRowId: string): Promise<void> {
    const agg = await manager.query(
      `SELECT COUNT(*)::int AS cnt,
              COALESCE(SUM(quantity), 0) AS total_qty,
              COALESCE(SUM(total_cost), 0) AS total_val
         FROM opening_stock_batch_lines
        WHERE batch_row_id = $1`,
      [batchRowId],
    );
    const row = agg?.[0];
    if (row) {
      await manager.query(
        `UPDATE opening_stock_batches
            SET line_count = $1,
                total_quantity = $2,
                total_value = $3,
                updated_at = NOW()
          WHERE id = $4`,
        [row.cnt, Number(row.total_qty || 0), Number(row.total_val || 0), batchRowId],
      );
    }
  }

  async updateLine(
    companyId: string,
    ledgerId: string,
    body: { quantity: number; unitCost?: number; notes?: string; reason?: string },
    ctx?: OpeningStockActorContext,
  ) {
    const reason = this.assertAdminWithReason(ctx, body?.reason, 'edit');
    const newQty = Number(body.quantity);
    if (!Number.isFinite(newQty) || newQty < 0) {
      throw new BadRequestException('Quantity must be zero or greater');
    }

    return this.runInTransaction(async (manager) => {
      await this.lockLineBatchReference(manager, companyId, ledgerId);
      const reversedCheck = await manager.query(
        `SELECT osb.status, osb.reference_number
           FROM opening_stock_batch_lines obl
           JOIN opening_stock_batches osb ON osb.id = obl.batch_row_id
          WHERE (obl.ledger_id = $1 OR obl.id = $1) AND osb.company_id = $2
          LIMIT 1`,
        [ledgerId, companyId],
      );
      if (reversedCheck?.[0]?.status === 'REVERSED') {
        throw new BadRequestException(
          `Batch '${reversedCheck[0].reference_number}' is currently REVERSED. Restore it first before editing lines.`,
        );
      }

      const rows = await manager.query(
        `SELECT * FROM stock_ledger
         WHERE id = $1 AND company_id = $2
           AND direction = 'IN'
           AND UPPER(COALESCE(reference_type, '')) <> 'OPENING_REVERSAL'
           AND (UPPER(transaction_type) = 'OPENING' OR UPPER(COALESCE(reference_type, '')) IN ('OPENING', 'OPENING_STOCK', 'PRODUCTION_ITEM_OPEN_STOCK', 'OPENING_RESTORE'))`,
        [ledgerId, companyId],
      );
      if (!rows.length) {
        throw new NotFoundException('Opening stock entry line not found');
      }
      const existing = rows[0];
      const oldQty = Number(existing.quantity || 0);
      const delta = newQty - oldQty;

      if (delta !== 0) {
        await this.balanceService.updateBalance(
          companyId,
          existing.item_id,
          existing.warehouse_id,
          existing.location_id || null,
          existing.batch_id || null,
          existing.uom_id,
          Math.abs(delta),
          delta > 0 ? 'IN' : 'OUT',
          manager,
        );
      }

      const nextUnitCost =
        body.unitCost !== undefined && body.unitCost !== null && Number.isFinite(Number(body.unitCost))
          ? Math.max(0, Number(body.unitCost))
          : existing.unit_cost !== null && existing.unit_cost !== undefined
            ? Number(existing.unit_cost)
            : null;
      const nextTotalCost =
        nextUnitCost !== null ? Number((newQty * nextUnitCost).toFixed(4)) : null;

      await manager.query(
        `UPDATE stock_ledger
         SET quantity = $1,
             unit_cost = COALESCE($2, unit_cost),
             total_cost = COALESCE($3, total_cost),
             notes = COALESCE($4, notes)
         WHERE id = $5 AND company_id = $6`,
        [
          newQty,
          nextUnitCost,
          nextTotalCost,
          body.notes !== undefined ? body.notes : null,
          ledgerId,
          companyId,
        ],
      );

      const batchLineRows = await manager.query(
        `UPDATE opening_stock_batch_lines
            SET quantity = $1,
                unit_cost = COALESCE($2, unit_cost),
                total_cost = COALESCE($3, total_cost),
                notes = COALESCE($4, notes)
          WHERE ledger_id = $5
         RETURNING batch_row_id`,
        [
          newQty,
          nextUnitCost,
          nextTotalCost,
          body.notes !== undefined ? body.notes : null,
          ledgerId,
        ],
      );
      if (batchLineRows?.[0]?.batch_row_id) {
        await this.recalculateBatchTotals(manager, batchLineRows[0].batch_row_id);
      }
      const editedBatch = await this.batchById(manager, batchLineRows?.[0]?.batch_row_id);
      if (editedBatch) await this.syncOpeningGl(manager, editedBatch, ctx?.userId, reason);
      await this.auditOpening(manager, ctx, {
        action: 'ADMIN_OVERRIDE_EDIT',
        targetId: editedBatch?.id || ledgerId,
        targetName: editedBatch?.reference_number || existing.reference_number || ledgerId,
        previousStatus: editedBatch?.status || 'POSTED',
        details: `Administrator edited an opening stock line: quantity ${oldQty} -> ${newQty}${
          nextUnitCost !== null ? `, unit cost ${nextUnitCost}` : ''
        }.`,
        reason,
      });

      if (nextUnitCost !== null && nextUnitCost > 0) {
        await manager.query(
          `UPDATE inventory_balances
              SET unit_cost = $1,
                  average_cost = COALESCE(NULLIF(average_cost, 0), $1)
            WHERE company_id = $2 AND item_id = $3 AND warehouse_id = $4 AND status = 'ACTIVE'`,
          [nextUnitCost, companyId, existing.item_id, existing.warehouse_id],
        );
        await manager.query(
          `UPDATE items
              SET cost_price = $1
            WHERE id = $2 AND company_id = $3`,
          [nextUnitCost, existing.item_id, companyId],
        );
        await manager.query(
          `UPDATE machine_components
              SET unit_cost = $1
            WHERE item_id = $2 AND company_id = $3 AND is_active = true AND (unit_cost IS NULL OR unit_cost = 0)`,
          [nextUnitCost, existing.item_id, companyId],
        );
        await manager.query(
          `UPDATE component_changes cc
              SET unit_cost = $1
             FROM machine_components mc
            WHERE cc.component_id = mc.id
              AND mc.item_id = $2
              AND cc.company_id = $3
              AND (cc.unit_cost IS NULL OR cc.unit_cost = 0)`,
          [nextUnitCost, existing.item_id, companyId],
        );
      }

      return { ledgerId, quantity: newQty, unitCost: nextUnitCost, delta };
    });
  }

  async deleteLine(companyId: string, ledgerId: string, ctx?: OpeningStockActorContext, reasonInput?: string | null) {
    const reason = this.assertAdminWithReason(ctx, reasonInput, 'delete');
    return this.runInTransaction(async (manager) => {
      await this.lockLineBatchReference(manager, companyId, ledgerId);
      const reversedCheck = await manager.query(
        `SELECT osb.status, osb.reference_number
           FROM opening_stock_batch_lines obl
           JOIN opening_stock_batches osb ON osb.id = obl.batch_row_id
          WHERE (obl.ledger_id = $1 OR obl.id = $1) AND osb.company_id = $2
          LIMIT 1`,
        [ledgerId, companyId],
      );
      if (reversedCheck?.[0]?.status === 'REVERSED') {
        throw new BadRequestException(
          `Batch '${reversedCheck[0].reference_number}' is already REVERSED. Restore it first or keep it in history.`,
        );
      }

      const rows = await manager.query(
        `SELECT * FROM stock_ledger
         WHERE id = $1 AND company_id = $2
           AND direction = 'IN'
           AND (UPPER(transaction_type) = 'OPENING' OR UPPER(COALESCE(reference_type, '')) IN ('OPENING', 'OPENING_STOCK', 'PRODUCTION_ITEM_OPEN_STOCK', 'OPENING_RESTORE'))`,
        [ledgerId, companyId],
      );
      if (!rows.length) {
        throw new NotFoundException('Opening stock entry line not found');
      }
      const existing = rows[0];
      const qty = Number(existing.quantity || 0);
      if (qty > 0) {
        await this.balanceService.updateBalance(
          companyId,
          existing.item_id,
          existing.warehouse_id,
          existing.location_id || null,
          existing.batch_id || null,
          existing.uom_id,
          qty,
          'OUT',
          manager,
        );
      }

      await manager.query(
        `DELETE FROM stock_ledger WHERE id = $1 AND company_id = $2`,
        [ledgerId, companyId],
      );

      const deletedBatchLine = await manager.query(
        `DELETE FROM opening_stock_batch_lines WHERE ledger_id = $1 RETURNING batch_row_id`,
        [ledgerId],
      );
      const lineBatch = await this.batchById(manager, deletedBatchLine?.[0]?.batch_row_id);
      if (lineBatch) await this.syncOpeningGl(manager, lineBatch, ctx?.userId, reason);
      if (deletedBatchLine?.[0]?.batch_row_id) {
        const batchRowId = deletedBatchLine[0].batch_row_id;
        await this.recalculateBatchTotals(manager, batchRowId);
        await manager.query(
          `DELETE FROM opening_stock_batches WHERE id = $1 AND line_count = 0`,
          [batchRowId],
        );
      }
      await this.auditOpening(manager, ctx, {
        action: 'ADMIN_OVERRIDE_DELETE',
        targetId: lineBatch?.id || ledgerId,
        targetName: lineBatch?.reference_number || existing.reference_number || ledgerId,
        previousStatus: lineBatch?.status || 'POSTED',
        details: `Administrator deleted an opening stock line (quantity ${qty}); stock and opening GL journal reduced.`,
        reason,
      });

      return { deleted: true, ledgerId };
    });
  }

  /**
   * Delete an opening stock batch, scoped to its warehouse when supplied.
   *
   * C2: stock is reversed by the NET of the batch's ledger rows per item /
   * warehouse / location / batch / UOM, so a batch that was already REVERSED
   * (IN + OUT rows) nets to zero and is not taken out of stock a second time,
   * and the rows selected for reversal are exactly the rows deleted.
   */
  async deleteBatch(
    companyId: string,
    referenceNumber: string,
    ctx?: OpeningStockActorContext,
    reasonInput?: string | null,
    warehouseId?: string,
    batchId?: string,
  ) {
    const reason = this.assertAdminWithReason(ctx, reasonInput, 'delete');
    if (batchId && !warehouseId) throw new BadRequestException('A warehouse is required to delete this batch.');
    const params = warehouseId ? [companyId, referenceNumber, warehouseId] : [companyId, referenceNumber];
    const batchFilter = `company_id = $1 AND reference_number = $2${warehouseId ? ' AND warehouse_id = $3' : ''}`;
    const ledgerFilter = `${batchFilter}
           AND (UPPER(transaction_type) = 'OPENING'
                OR UPPER(COALESCE(reference_type, '')) IN ('OPENING', 'OPENING_STOCK', 'OPENING_REVERSAL', 'OPENING_RESTORE', 'PRODUCTION_ITEM_OPEN_STOCK'))`;
    return this.dataSource.transaction(async (manager) => {
      await this.lockBatchReference(manager, companyId, referenceNumber);
      const batches: any[] = await manager.query(
        `SELECT * FROM opening_stock_batches WHERE ${batchFilter}`,
        params,
      );
      if (batchId && batches[0]?.id !== batchId) {
        throw new NotFoundException(`Opening stock batch '${referenceNumber}' has changed. Refresh history and try again.`);
      }
      const reversedWarehouses = batches.filter((batch) => batch.status === 'REVERSED').map((batch) => batch.warehouse_id);
      // Older reversals recorded the OUT movement without a location. Net those
      // rows at warehouse level so deletion cannot move stock between locations.
      const location = `CASE WHEN warehouse_id = ANY($${params.length + 1}::uuid[]) THEN NULL ELSE location_id END`;
      const nets: Array<{
        item_id: string;
        warehouse_id: string;
        location_id: string | null;
        batch_id: string | null;
        uom_id: string;
        net_qty: string | number;
        row_count: string | number;
      }> = await manager.query(
        `SELECT item_id, warehouse_id, location_id, batch_id, uom_id,
                SUM(CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END) AS net_qty,
                COUNT(*) AS row_count
           FROM (
             SELECT item_id, warehouse_id, ${location} AS location_id, batch_id, uom_id, direction, quantity
               FROM stock_ledger
              WHERE ${ledgerFilter}
           ) movements
          GROUP BY item_id, warehouse_id, location_id, batch_id, uom_id
          ORDER BY item_id, warehouse_id, location_id, batch_id, uom_id`,
        [...params, reversedWarehouses],
      );
      if (!nets.length && !batches.length) {
        throw new NotFoundException(`Opening stock batch '${referenceNumber}' not found`);
      }

      let deletedLines = 0;
      for (const n of nets) {
        deletedLines += Number(n.row_count || 0);
        const net = Number(n.net_qty || 0);
        if (Math.abs(net) < 0.00005) continue;
        await this.balanceService.updateBalance(
          companyId,
          n.item_id,
          n.warehouse_id,
          n.location_id || null,
          n.batch_id || null,
          n.uom_id,
          Math.abs(net),
          net > 0 ? 'OUT' : 'IN',
          manager,
        );
      }

      await manager.query(`DELETE FROM stock_ledger WHERE ${ledgerFilter}`, params);

      for (const b of batches) {
        await this.syncOpeningGl(manager, b, ctx?.userId, reason);
        await this.auditOpening(manager, ctx, {
          action: 'ADMIN_OVERRIDE_DELETE',
          targetId: b.id,
          targetName: b.reference_number,
          previousStatus: b.status || 'POSTED',
          details: `Administrator deleted Opening Stock batch ${b.reference_number}; remaining stock and opening GL journal reversed.`,
          reason,
        });
      }
      const trackedWarehouses = new Set(batches.map((batch) => batch.warehouse_id));
      const ledgerWarehouses = new Set(nets.map((net) => net.warehouse_id));
      for (const id of ledgerWarehouses) {
        if (trackedWarehouses.has(id)) continue;
        await this.auditOpening(manager, ctx, {
          action: 'ADMIN_OVERRIDE_DELETE',
          targetId: `${referenceNumber}:${id}`,
          targetName: referenceNumber,
          previousStatus: 'POSTED',
          details: `Administrator deleted legacy Opening Stock batch ${referenceNumber} in warehouse ${id} and reversed its net stock.`,
          reason,
        });
      }
      await manager.query(
        `DELETE FROM opening_stock_batches WHERE ${batchFilter}`,
        params,
      );

      return { deleted: true, referenceNumber, deletedLines };
    });
  }
}
