import { Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { GoodsReceipt, GoodsReceiptLine, PurchaseOrder, PurchaseOrderLine } from '../entities';
import { CreateGoodsReceiptDto, UpdateGoodsReceiptDto, GoodsReceiptFilterDto } from '../dto';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { FinanceAutoPostingService } from '../../finance/services/finance-auto-posting.service';
import { Warehouse, WarehouseStatus, WarehouseType } from '../../organization/entities/warehouse.entity';
import { StockLedger } from '../../inventory/entities';
import { Item, UomConversion } from '../../item/entities';
import {
  isBaseCurrency,
  normalizeCurrency,
  requireExchangeRate,
  maxReceivableQty,
  getOverReceiptTolerancePct,
} from '../utils/procurement-fx.util';
import { derivePoReceiptStatus } from '../utils/po-receipt-sync.util';
import { assertAdmin, auditAdminOverride } from '../utils/procurement-actor.util';
import { saveNumbered } from '../utils/document-number.util';
import {
  AdminAuditActor,
  extractAuditActor,
  isAdministratorRequest,
  isSuperAdministratorRequest,
  recordAdminOverrideAudit,
} from '../../../common/utils/admin-override.util';
import { assertDocumentEditable } from '../../../common/utils/company-settings.util';

const GRN_REFERENCE_TYPE = 'GOODS_RECEIPT';

/** PO statuses that have not been approved yet: goods must not be received against them. */
const UNAPPROVED_PO_STATUSES = ['DRAFT', 'SUBMITTED'];
/** PO statuses that are finished: goods can never be received against them. */
const CLOSED_PO_STATUSES = ['CANCELLED', 'CLOSED'];
/** PO statuses whose header status must not be rewritten by receipt changes. */
const FROZEN_PO_STATUSES = ['CANCELLED', 'CLOSED', 'FULLY_INVOICED'];
const QTY_EPSILON = 0.000001;

const round2 = (v: number): number => Math.round((Number(v) || 0) * 100) / 100;
const round4 = (v: number): number => Math.round((Number(v) || 0) * 10000) / 10000;

/**
 * Server-derived authority of the caller, used for audited overrides of
 * business controls on goods receipts. Built by the controller from the
 * authenticated request - never from client-supplied flags.
 */
export interface GrnOverrideContext {
  /** Administrator or Super Administrator. */
  isAdmin?: boolean;
  /** Super Administrator only. */
  isSuperAdmin?: boolean;
  actor?: AdminAuditActor;
}

@Injectable()
export class GoodsReceiptService {
  private readonly logger = new Logger(GoodsReceiptService.name);

  constructor(
    @InjectRepository(GoodsReceipt)
    private readonly repo: Repository<GoodsReceipt>,
    @InjectRepository(GoodsReceiptLine)
    private readonly lineRepo: Repository<GoodsReceiptLine>,
    @InjectRepository(PurchaseOrder)
    private readonly poRepo: Repository<PurchaseOrder>,
    @InjectRepository(PurchaseOrderLine)
    private readonly poLineRepo: Repository<PurchaseOrderLine>,
    private readonly stockLedgerService: StockLedgerService,
    private readonly inventoryBalanceService: InventoryBalanceService,
    @Optional()
    private readonly autoPosting?: FinanceAutoPostingService,
  ) {}

  /**
   * Enforce server-derived company ownership for any goods-receipt state
   * transition. The caller passes the company it is authorised for (never a
   * client-supplied value). When provided, a receipt belonging to another
   * company is rejected outright — a user from Company A can never post a
   * Company B receipt / stock.
   */
  private assertCompanyOwned(receipt: GoodsReceipt, companyId?: string): void {
    if (companyId && receipt.companyId !== companyId) {
      throw new ForbiddenException('Goods receipt belongs to a different company');
    }
  }

  /** Resolve the caller's override authority from the authenticated request. */
  async buildOverrideContext(req: any): Promise<GrnOverrideContext> {
    const [isAdmin, isSuperAdmin] = await Promise.all([
      isAdministratorRequest(req, this.repo.manager),
      isSuperAdministratorRequest(req, this.repo.manager),
    ]);
    return { isAdmin: isAdmin || isSuperAdmin, isSuperAdmin, actor: extractAuditActor(req) };
  }

  /**
   * Goods may only be received against an APPROVED (or partially received)
   * Purchase Order. DRAFT / SUBMITTED orders are blocked unless a Super
   * Administrator overrides; CANCELLED / CLOSED orders are always blocked.
   * Returns whether a Super Administrator override was applied.
   */
  private async assertPoReceivable(
    poId: string | null | undefined,
    ctx: GrnOverrideContext | undefined,
    manager?: EntityManager,
  ): Promise<{ overridden: boolean; poCode?: string; poStatus?: string }> {
    if (!poId) return { overridden: false };
    const poRepo = manager ? manager.getRepository(PurchaseOrder) : this.poRepo;
    if (!poRepo || typeof poRepo.findOne !== 'function') return { overridden: false };
    const po = await poRepo.findOne({ where: { id: poId } });
    if (!po) return { overridden: false };
    const status = String(po.status || 'DRAFT').toUpperCase();
    if (CLOSED_PO_STATUSES.includes(status)) {
      throw new BadRequestException(
        `Purchase order ${po.poCode} is ${status.toLowerCase()} and cannot receive goods.`,
      );
    }
    if (UNAPPROVED_PO_STATUSES.includes(status)) {
      if (!ctx?.isSuperAdmin) {
        throw new BadRequestException(
          `Purchase order ${po.poCode} is not approved (status: ${status}). Approve the purchase order before receiving goods, or ask a Super Administrator to override.`,
        );
      }
      return { overridden: true, poCode: po.poCode, poStatus: status };
    }
    return { overridden: false, poCode: po.poCode, poStatus: status };
  }

  /** Convert a quantity in the line's UOM into the item's base UOM (e.g. GRS -> PCS). */
  private async toBaseQty(
    manager: EntityManager,
    itemId: string,
    uomId: string,
    qty: number,
  ): Promise<{ qty: number; uomId: string }> {
    if (itemId && uomId) {
      const itemRepo = manager.getRepository(Item);
      const item = itemRepo && typeof itemRepo.findOne === 'function'
        ? await itemRepo.findOne({ where: { id: itemId } })
        : null;
      if (item && item.baseUomId && item.baseUomId !== uomId) {
        const conv = await manager.getRepository(UomConversion).findOne({
          where: { fromUomId: uomId, toUomId: item.baseUomId },
        });
        if (conv && Number(conv.conversionFactor) > 0) {
          return { qty: qty * Number(conv.conversionFactor), uomId: item.baseUomId };
        }
      }
    }
    return { qty, uomId };
  }

  /** True when this GRN's inventory accrual journal (DR 1210 / CR 2010) exists. */
  private async hasAccrualJournal(manager: EntityManager, receipt: GoodsReceipt): Promise<boolean> {
    if (typeof manager.query !== 'function') return false;
    const rows = await manager.query(
      `SELECT 1 FROM finance_journals
        WHERE company_id = $1 AND reference_type = 'GOODS_RECEIPT' AND reference_id = $2
        LIMIT 1`,
      [receipt.companyId, receipt.id],
    );
    return Array.isArray(rows) && rows.length > 0;
  }

  /**
   * Posted documents that depend on this receipt: POSTED purchase invoices on
   * the same PO / GRN, and approved-or-later purchase returns against the GRN
   * (or COMPLETED returns on the same PO). Reversing the receipt underneath
   * them would break three-way matching and the supplier balance.
   */
  private async findPostedDownstream(manager: EntityManager, receipt: GoodsReceipt): Promise<string[]> {
    if (typeof manager.query !== 'function') return [];
    const lineIds = (receipt.lines || []).map((l) => l.id).filter(Boolean);
    const invoices: Array<{ code: string }> = await manager.query(
      `SELECT DISTINCT pi.invoice_code AS code
         FROM purchase_invoices pi
         LEFT JOIN purchase_invoice_lines pil ON pil.invoice_id = pi.id
        WHERE pi.status = 'POSTED'
          AND (pi.grn_id = $1
               OR ($2::uuid IS NOT NULL AND pi.po_id = $2::uuid)
               OR pil.grn_line_id = ANY($3::uuid[]))`,
      [receipt.id, receipt.poId || null, lineIds],
    );
    const returns: Array<{ code: string }> = await manager.query(
      `SELECT return_code AS code
         FROM purchase_returns
        WHERE (grn_id = $1 AND status IN ('APPROVED', 'SHIPPED', 'COMPLETED'))
           OR ($2::uuid IS NOT NULL AND po_id = $2::uuid AND status = 'COMPLETED')`,
      [receipt.id, receipt.poId || null],
    );
    return [
      ...(invoices || []).map((r) => `Invoice ${r.code}`),
      ...(returns || []).map((r) => `Return ${r.code}`),
    ];
  }

  /** Apply a signed money change to the PO's received value (never below zero). */
  private async adjustPoReceivedAmount(manager: EntityManager, poId: string | null, delta: number): Promise<void> {
    if (!poId || Math.abs(delta) < 0.005) return;
    const poRepo = manager.getRepository(PurchaseOrder);
    const po = await poRepo.findOne({ where: { id: poId } });
    if (!po) return;
    const next = Math.max(0, round2(Number(po.receivedAmount || 0) + delta));
    await poRepo.update(po.id, { receivedAmount: next });
  }

  /**
   * Re-derive the PO receipt status from its lines after a receipt is reversed
   * or edited: FULLY_RECEIVED / PARTIALLY_RECEIVED / back to APPROVED (or DRAFT
   * when it was never approved). Invoiced, closed or cancelled POs keep their status.
   */
  private async recomputePoReceiptStatus(manager: EntityManager, poId: string | null): Promise<void> {
    if (!poId) return;
    const poRepo = manager.getRepository(PurchaseOrder);
    const po = await poRepo.findOne({ where: { id: poId } });
    if (!po) return;
    const status = String(po.status || '').toUpperCase();
    if (FROZEN_PO_STATUSES.includes(status)) return;
    const lines = await manager.getRepository(PurchaseOrderLine).find({ where: { poId } });
    const anyReceived = lines.some((l) => Number(l.receivedQuantity || 0) > QTY_EPSILON);
    const allReceived =
      lines.length > 0 &&
      lines.every((l) => Number(l.receivedQuantity || 0) >= Number(l.quantity || 0) - QTY_EPSILON);
    const next = derivePoReceiptStatus(status, po.approvedAt, anyReceived, allReceived);
    if (next !== status) await poRepo.update(po.id, { status: next });
  }

  async create(
    dto: CreateGoodsReceiptDto,
    userId?: string,
    ctx?: GrnOverrideContext,
  ): Promise<GoodsReceipt> {
    const { divisionId, purchaseType, lines, poId, ...restDto } = dto;

    // Combine division, origin, and user notes
    const metaParts: string[] = [];
    if (divisionId) metaParts.push(`[Division: ${divisionId}]`);
    if (purchaseType) metaParts.push(`[Origin: ${purchaseType}]`);
    const prefix = metaParts.join(' ');
    const combinedNotes = [prefix, dto.notes].filter(Boolean).join('\n');

    // Clean poId: ensure only valid non-empty string or null is passed
    const cleanPoId = poId && poId.trim().length > 0 ? poId.trim() : null;
    // Fail early: an unapproved PO cannot receive goods (Super Administrator may override).
    await this.assertPoReceivable(cleanPoId, ctx);
    const { exchangeRate: dtoRate, currencyCode: dtoCurrency } = restDto as any;
    const receipt = this.repo.create({
      ...restDto,
      currencyCode: dtoCurrency ? normalizeCurrency(dtoCurrency) : null,
      exchangeRate: dtoRate !== undefined && dtoRate !== null && Number(dtoRate) > 0 ? Number(dtoRate) : null,
      divisionId: divisionId || null,
      poId: cleanPoId as any,
      notes: combinedNotes || dto.notes || null,
      status: 'DRAFT',
      createdBy: userId || null,
      updatedBy: userId || null,
    });
    const saved = await saveNumbered(
      this.repo.manager,
      { type: 'GRN', companyId: dto.companyId, divisionId, warehouseId: dto.warehouseId },
      dto.receiptCode,
      (manager, receiptCode) => manager.save(GoodsReceipt, Object.assign(receipt, { receiptCode })),
    );

    if (lines && lines.length > 0) {
      for (const lineDto of lines) {
        const { poLineId, locationId, batchId, ...restLine } = lineDto;
        const line = this.lineRepo.create({
          receiptId: saved.id,
          ...restLine,
          poLineId: poLineId && poLineId.trim().length > 0 ? poLineId.trim() : undefined,
          locationId: locationId && locationId.trim().length > 0 ? locationId.trim() : undefined,
          batchId: batchId && batchId.trim().length > 0 ? batchId.trim() : undefined,
          createdBy: userId || null,
          updatedBy: userId || null,
        });
        await this.lineRepo.save(line);
      }
    }

    return this.findOne(saved.id);
  }

  async findAll(filter: GoodsReceiptFilterDto): Promise<{ data: GoodsReceipt[]; total: number }> {
    const { page = 1, limit = 20, companyId, poId, status, search, sortField = 'createdAt', sortOrder = 'DESC' } = filter;
    const qb = this.repo.createQueryBuilder('gr')
      .leftJoinAndSelect('gr.supplier', 'supplier')
      .leftJoinAndSelect('gr.po', 'po')
      .leftJoinAndSelect('gr.warehouse', 'warehouse')
      .leftJoinAndSelect('gr.division', 'division')
      // Source PR reference only, for the "PO / PR #" columns.
      .leftJoin('po.requisition', 'requisition')
      .addSelect(['requisition.id', 'requisition.requisitionCode']);

    let hasWhere = false;
    if (companyId) { qb.where('gr.companyId = :companyId', { companyId }); hasWhere = true; }
    if (poId) { qb[hasWhere ? 'andWhere' : 'where']('gr.poId = :poId', { poId }); hasWhere = true; }
    if (status) { qb[hasWhere ? 'andWhere' : 'where']('gr.status = :status', { status }); hasWhere = true; }
    if (search) { qb[hasWhere ? 'andWhere' : 'where']('(gr.receiptCode ILIKE :search OR gr.grnNumber ILIKE :search)', { search: `%${search}%` }); hasWhere = true; }
    const validSortFields = ['createdAt', 'receiptCode', 'receiptDate', 'status'];
    const field = validSortFields.includes(sortField) ? sortField : 'createdAt';
    const order = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    qb.orderBy(`gr.${field}`, order);
    qb.skip((page - 1) * limit).take(limit);
    const [data, total] = await qb.getManyAndCount();

    const amounts: Array<{ receipt_id: string; amount: string }> = data.length
      ? await this.lineRepo.query(
          `SELECT receipt_id, SUM(COALESCE(quantity_accepted, quantity_received, 0) * COALESCE(unit_price, 0)) AS amount
             FROM goods_receipt_lines WHERE receipt_id = ANY($1) GROUP BY receipt_id`,
          [data.map((item) => item.id)],
        )
      : [];
    const amountById = new Map(amounts.map((row) => [row.receipt_id, Number(row.amount) || 0]));
    for (const item of data) {
      this.addDisplayFields(item);
      // Accepted value in the document currency, before tax.
      (item as any).totalAmount = amountById.get(item.id) ?? 0;
    }

    return { data, total };
  }

  async findOne(id: string, companyId?: string): Promise<GoodsReceipt> {
    const receipt = await this.repo.findOne({
      where: { id },
      relations: ['supplier', 'po', 'po.requisition', 'warehouse', 'division', 'lines', 'lines.item', 'lines.uom', 'lines.poLine', 'lines.location', 'lines.batch'],
    });
    if (!receipt) throw new NotFoundException(`Goods receipt with ID '${id}' not found`);
    this.assertCompanyOwned(receipt, companyId);
    this.addDisplayFields(receipt);
    return receipt;
  }

  /** Flat, human-readable fields shared by the list, details and print screens. */
  private addDisplayFields(receipt: GoodsReceipt): void {
    const view = receipt as any;
    view.poCode = receipt.po?.poCode;
    view.supplierName = receipt.supplier?.name;
    view.warehouseName = receipt.warehouse?.name;
    view.divisionName = receipt.division?.name;
    view.divisionCode = receipt.division?.divisionCode;
    view.divisionId = receipt.divisionId || receipt.warehouse?.divisionId || (receipt.notes?.match(/\[Division:\s*([^\]]+)\]/)?.[1]);
    view.purchaseType = this.derivePurchaseType(receipt);
    // TypeORM saves a loaded relation in preference to its id column, which
    // would discard a later divisionId change on this same object.
    delete receipt.division;
  }

  /**
   * IMPORT when any document says so: the receipt's own origin tag, its
   * purchase order, a foreign document currency or a foreign supplier. LOCAL is
   * only the default of those fields, so it never overrides an import signal.
   */
  private derivePurchaseType(receipt: GoodsReceipt): 'IMPORT' | 'LOCAL' {
    const country = String(receipt.supplier?.country || '').trim().toUpperCase();
    const isImport =
      /\[Origin:\s*IMPORT\s*\]/i.test(receipt.notes || '') ||
      String(receipt.po?.purchaseOrigin || '').toUpperCase() === 'IMPORT' ||
      [receipt.currencyCode, receipt.po?.currencyCode, receipt.supplier?.currencyCode].some((c) => !isBaseCurrency(c)) ||
      (country !== '' && !['PAKISTAN', 'PK', 'PAK'].includes(country));
    return isImport ? 'IMPORT' : 'LOCAL';
  }

  async receive(id: string, userId?: string, companyId?: string): Promise<GoodsReceipt> {
    const receipt = await this.findOne(id);
    this.assertCompanyOwned(receipt, companyId);
    if (receipt.status !== 'DRAFT') throw new BadRequestException('Can only receive receipts in DRAFT status');
    receipt.status = 'RECEIVED';
    receipt.updatedBy = userId || null;
    return this.repo.save(receipt);
  }

  async inspect(id: string, userId?: string, companyId?: string): Promise<GoodsReceipt> {
    const receipt = await this.findOne(id);
    this.assertCompanyOwned(receipt, companyId);
    if (receipt.status !== 'RECEIVED') throw new BadRequestException('Can only inspect receipts in RECEIVED status');
    receipt.status = 'INSPECTION';
    receipt.inspectedBy = userId || null;
    receipt.inspectedAt = new Date();
    receipt.updatedBy = userId || null;
    return this.repo.save(receipt);
  }

  async accept(id: string, userId?: string, companyId?: string): Promise<GoodsReceipt> {
    const receipt = await this.findOne(id);
    this.assertCompanyOwned(receipt, companyId);
    if (receipt.status !== 'INSPECTION') throw new BadRequestException('Can only accept receipts in INSPECTION status');
    receipt.status = 'ACCEPTED';
    receipt.updatedBy = userId || null;
    return this.repo.save(receipt);
  }

  async reject(id: string, userId?: string, companyId?: string): Promise<GoodsReceipt> {
    const receipt = await this.findOne(id);
    this.assertCompanyOwned(receipt, companyId);
    if (receipt.status !== 'INSPECTION') throw new BadRequestException('Can only reject receipts in INSPECTION status');
    receipt.status = 'REJECTED';
    receipt.updatedBy = userId || null;
    return this.repo.save(receipt);
  }

  /**
   * Post an accepted goods receipt into inventory atomically.
   *
   * Everything — GRN header status flip, every stock-ledger entry, every
   * inventory-balance update, and every Purchase Order received-quantity/value
   * change — happens inside ONE database transaction. If any step fails the
   * whole post rolls back, so the states `Inventory = POSTED` with
   * `GRN = NOT POSTED` (or the reverse) can never occur.
   *
   * Idempotency: the receipt row is re-read with a pessimistic write lock
   * inside the transaction so two concurrent post() calls cannot both pass the
   * status guard. A receipt already carrying postedAt/postedBy (or already
   * POSTED) is rejected — a GRN can never post inventory twice.
   *
   * Organisation scope: the optional companyId is server-derived (never
   * client-supplied). A receipt belonging to another company is rejected, and
   * its warehouse must belong to the same company and be ACTIVE.
   */
  async post(id: string, userId?: string, companyId?: string, ctx?: GrnOverrideContext): Promise<GoodsReceipt> {
    const receipt = await this.findOne(id);
    this.assertCompanyOwned(receipt, companyId);
    if (receipt.status !== 'ACCEPTED' && receipt.status !== 'PARTIALLY_ACCEPTED') {
      throw new BadRequestException('Can only post receipts in ACCEPTED or PARTIALLY_ACCEPTED status');
    }

    await this.repo.manager.transaction(async (manager) => {
      const receiptRepo = manager.getRepository(GoodsReceipt);
      const poLineRepo = manager.getRepository(PurchaseOrderLine);
      const poRepo = manager.getRepository(PurchaseOrder);

      // Re-read the receipt inside the transaction under a write lock so two
      // concurrent post() attempts cannot both observe an unposted status.
      // Locked directly without outer join to prevent PostgreSQL FOR UPDATE join error.
      const locked = await receiptRepo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new NotFoundException(`Goods receipt with ID '${id}' not found`);
      if (locked.postedAt || locked.postedBy || locked.status === 'POSTED') {
        throw new BadRequestException('Goods receipt has already been posted');
      }
      locked.lines = await manager.getRepository(GoodsReceiptLine).find({ where: { receiptId: id } });
      this.assertCompanyOwned(locked, companyId);

      // C6: never receive stock against an unapproved / closed Purchase Order.
      const poCheck = await this.assertPoReceivable(locked.poId, ctx, manager);
      if (poCheck.overridden) {
        await recordAdminOverrideAudit(manager, {
          actor: ctx?.actor,
          action: 'SUPER_ADMIN_OVERRIDE_RECEIVE',
          targetType: 'GOODS_RECEIPT',
          targetId: locked.id,
          targetName: locked.grnNumber || locked.receiptCode,
          previousStatus: locked.status,
          details: `Super Administrator posted goods receipt ${locked.receiptCode} against unapproved purchase order ${poCheck.poCode} (status: ${poCheck.poStatus}).`,
        });
      }

      // Warehouse must belong to the same company and be ACTIVE. Posting must
      // not silently fall through to a random/default warehouse.
      if (!locked.warehouseId) {
        throw new BadRequestException('Goods receipt has no warehouse; cannot post inventory');
      }
      const wh = await manager
        .getRepository(Warehouse)
        .findOne({ where: { id: locked.warehouseId, companyId: locked.companyId } });
      if (!wh) {
        throw new BadRequestException(`Warehouse with ID '${locked.warehouseId}' not found in this company`);
      }
      if (wh.status !== 'ACTIVE') {
        throw new BadRequestException(`Warehouse '${wh.warehouseCode}' is not ACTIVE`);
      }

      const poLines = locked.poId ? await poLineRepo.find({ where: { poId: locked.poId } }) : [];
      const byId = new Map(poLines.map((l) => [l.id, l]));
      const receivedBefore = new Map(poLines.map((l) => [l.id, Number(l.receivedQuantity || 0)]));

      // C7: stock cost, item cost and the GL are all held in the base currency
      // (PKR). A foreign-currency purchase order therefore needs an exchange rate.
      const poHeader = locked.poId && typeof poRepo.findOne === 'function'
        ? await poRepo.findOne({ where: { id: locked.poId } })
        : null;
      const docCurrency = normalizeCurrency(locked.currencyCode || poHeader?.currencyCode);
      const hasValue = (locked.lines || []).some(
        (l) => Number(l.quantityAccepted || 0) > 0 && (Number(l.unitPrice || 0) > 0 || poLines.length > 0),
      );
      const fxRate = hasValue
        ? requireExchangeRate(docCurrency, `Goods receipt ${locked.receiptCode}`, locked.exchangeRate, poHeader?.exchangeRate)
        : 1;
      // Money value of the goods physically accepted into stock this receipt —
      // maintained alongside the existing received-quantity tracking so the PO
      // carries BOTH a received quantity and a received value for reconciliation.
      let receivedMoney = 0;
      let totalAcceptedValue = 0;

      for (const line of locked.lines || []) {
        const acceptedQty = Number(line.quantityAccepted || 0);
        if (acceptedQty <= 0) continue;

        let postQty = acceptedQty;
        let postUomId = line.uomId;

        // Auto-convert to item's base UOM (e.g. Gross to Pieces) when posting to inventory
        let itemEntity: Item | null = null;
        if (line.itemId) {
          const itemRepo = manager.getRepository(Item);
          if (itemRepo && typeof itemRepo.findOne === 'function') {
            itemEntity = await itemRepo.findOne({ where: { id: line.itemId } });
            if (itemEntity && itemEntity.baseUomId && line.uomId && itemEntity.baseUomId !== line.uomId) {
              const conv = await manager.getRepository(UomConversion).findOne({
                where: { fromUomId: line.uomId, toUomId: itemEntity.baseUomId },
              });
              if (conv && Number(conv.conversionFactor) > 0) {
                postQty = acceptedQty * Number(conv.conversionFactor);
                postUomId = itemEntity.baseUomId;
              }
            }
          }
        }

        const poLineForCost = (line.poLineId ? byId.get(line.poLineId) : undefined)
          || poLines.find((l) => l.itemId === line.itemId);
        const rawUnitPrice = Number(line.unitPrice || poLineForCost?.unitPrice || 0);
        // Base-currency (PKR) unit price of the receipt line.
        const baseUnitPrice = rawUnitPrice * fxRate;
        if (baseUnitPrice > 0 && acceptedQty > 0) {
          totalAcceptedValue += acceptedQty * baseUnitPrice;
        }
        const effectiveUnitCost =
          baseUnitPrice > 0 && postQty > 0
            ? Number(((acceptedQty * baseUnitPrice) / postQty).toFixed(4))
            : 0;

        let prevWarehouseOnHand = 0;
        if (effectiveUnitCost > 0 && typeof manager.query === 'function') {
          try {
            const balSumRows: Array<{ prev_qty: string | number }> = await manager.query(
              `SELECT COALESCE(SUM(on_hand), 0) AS prev_qty
                 FROM inventory_balances
                WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3 AND status = 'ACTIVE'`,
              [locked.companyId, line.itemId, locked.warehouseId],
            );
            prevWarehouseOnHand = Number(balSumRows?.[0]?.prev_qty || 0);
          } catch {
            prevWarehouseOnHand = 0;
          }
        }

        await this.stockLedgerService.create({
          companyId: locked.companyId,
          transactionType: 'RECEIPT',
          transactionDate: locked.receiptDate || undefined,
          itemId: line.itemId,
          warehouseId: locked.warehouseId,
          locationId: line.locationId || undefined,
          batchId: line.batchId || undefined,
          quantity: postQty,
          unitCost: effectiveUnitCost > 0 ? effectiveUnitCost : null,
          totalCost: effectiveUnitCost > 0 ? Number((postQty * effectiveUnitCost).toFixed(4)) : null,
          uomId: postUomId,
          direction: 'IN',
          referenceType: GRN_REFERENCE_TYPE,
          referenceId: locked.id,
          referenceNumber: locked.grnNumber || locked.receiptCode,
          notes: `Goods receipt ${locked.receiptCode}${postQty !== acceptedQty ? ` (${acceptedQty} converted to ${postQty})` : ''}`,
          createdBy: userId ?? undefined,
        }, manager);
        await this.inventoryBalanceService.updateBalance(
          locked.companyId, line.itemId, locked.warehouseId,
          line.locationId, line.batchId, postUomId, postQty, 'IN', manager,
        );

        // Update warehouse weighted average cost and Item Master latest purchase cost
        // (Historical posted issues & past month vouchers remain untouched)
        if (effectiveUnitCost > 0) {
          await this.inventoryBalanceService.updateWeightedAverageCost?.(
            locked.companyId,
            line.itemId,
            locked.warehouseId,
            postQty,
            effectiveUnitCost,
            prevWarehouseOnHand,
            manager,
          );
          const itemRepo = manager.getRepository(Item);
          if (itemRepo && typeof itemRepo.update === 'function') {
            await itemRepo.update({ id: line.itemId }, { costPrice: effectiveUnitCost });
          }
        }

        const poLine = (line.poLineId ? byId.get(line.poLineId) : undefined)
          || poLines.find((l) => l.itemId === line.itemId);
        if (poLine) {
          const received = Number(poLine.receivedQuantity || 0) + acceptedQty;
          await poLineRepo.update(poLine.id, { receivedQuantity: received });
          byId.set(poLine.id, { ...poLine, receivedQuantity: received });
          receivedMoney += acceptedQty * Number(poLine.unitPrice || 0);
        }
      }

      // C8: over-receipt guard - a PO line may not exceed its ordered quantity by
      // more than the configured tolerance unless a Super Administrator overrides.
      const overReceipts: string[] = [];
      for (const [lineId, before] of receivedBefore) {
        const current = byId.get(lineId);
        if (!current) continue;
        const after = Number(current.receivedQuantity || 0);
        if (after > before + 0.000001 && after > maxReceivableQty(Number(current.quantity || 0)) + 0.000001) {
          overReceipts.push(`line ${current.lineNumber ?? ''}: received ${after} of ${Number(current.quantity || 0)} ordered`);
        }
      }
      if (overReceipts.length > 0) {
        if (!ctx?.isSuperAdmin) {
          throw new BadRequestException(
            `Over-receipt beyond the ${getOverReceiptTolerancePct()}% tolerance: ${overReceipts.join('; ')}. Reduce the accepted quantity, amend the purchase order, or ask a Super Administrator to override.`,
          );
        }
        await recordAdminOverrideAudit(manager, {
          actor: ctx?.actor,
          action: 'SUPER_ADMIN_OVERRIDE_OVER_RECEIPT',
          targetType: 'GOODS_RECEIPT',
          targetId: locked.id,
          targetName: locked.grnNumber || locked.receiptCode,
          previousStatus: locked.status,
          details: `Super Administrator accepted an over-receipt on goods receipt ${locked.receiptCode}: ${overReceipts.join('; ')}.`,
        });
      }

      // Advance the Purchase Order towards FULLY_RECEIVED / PARTIALLY_RECEIVED
      // based on received-vs-ordered quantities, making the existing close()
      // step reachable. The received VALUE (money) is also reflected.
      if (locked.poId) {
        const currentPoId = locked.poId;
        const updatedLines = await poLineRepo.find({ where: { poId: currentPoId } });
        if (updatedLines.length > 0) {
          const anyReceived = updatedLines.some((l) => Number(l.receivedQuantity || 0) > 0);
          const allReceived = updatedLines.every(
            (l) => Number(l.receivedQuantity || 0) >= Number(l.quantity || 0),
          );
          if (anyReceived || allReceived) {
            const po = await poRepo.findOne({ where: { id: currentPoId } });
            if (po && (po.status === 'APPROVED' || po.status === 'PARTIALLY_RECEIVED' || po.status === 'FULLY_RECEIVED' || po.status === 'DRAFT' || po.status === 'SUBMITTED')) {
              // Money value of the goods accepted this receipt (received_quantity is
              // already maintained line-by-line above; keep the PO value in step).
              if (receivedMoney > 0) {
                const newReceivedAmount = Math.round((Number(po.receivedAmount || 0) + receivedMoney) * 100) / 100;
                await poRepo.update(po.id, { receivedAmount: newReceivedAmount });
              }
              const nextStatus = allReceived ? 'FULLY_RECEIVED' : 'PARTIALLY_RECEIVED';
              await poRepo.update(po.id, {
                status: nextStatus,
                receivedBy: userId || null,
                receivedAt: new Date(),
              });

              // Sync linked Material Request delivery status & ETA flag for Store Dashboard pipeline
              const deliveryDateStr = locked.receiptDate
                ? new Date(locked.receiptDate).toISOString().slice(0, 10)
                : new Date().toISOString().slice(0, 10);
              if (po.requisitionId) {
                await manager.query(
                  `UPDATE material_requests
                      SET actual_delivery_date = $1,
                          eta_pending = CASE WHEN $2 THEN false ELSE eta_pending END,
                          po_id = COALESCE(po_id, $3),
                          po_number = COALESCE(po_number, $4),
                          updated_at = NOW()
                    WHERE company_id = $5 AND (pr_id = $6 OR po_id = $3)`,
                  [deliveryDateStr, allReceived, po.id, po.poCode, locked.companyId, po.requisitionId],
                );
              } else {
                await manager.query(
                  `UPDATE material_requests
                      SET actual_delivery_date = $1,
                          eta_pending = CASE WHEN $2 THEN false ELSE eta_pending END,
                          updated_at = NOW()
                    WHERE company_id = $3 AND po_id = $4`,
                  [deliveryDateStr, allReceived, locked.companyId, po.id],
                );
              }
            }
          }
        }
      }

      // GRN header status flip is INSIDE the transaction so a GRN can never be
      // posted without its inventory effect (and vice versa).
      await receiptRepo.update(locked.id, {
        status: 'POSTED',
        postedBy: userId || null,
        postedAt: new Date(),
        updatedBy: userId || null,
        currencyCode: docCurrency,
        exchangeRate: fxRate,
      } as any);

      // Perpetual inventory accrual: DR 1210 Raw Material Inventory / CR 2010 GRN Clearing
      if (this.autoPosting && totalAcceptedValue > 0.005) {
        const divId =
          locked.divisionId ||
          wh?.divisionId ||
          locked.notes?.match(/\[Division:\s*([^\]]+)\]/)?.[1] ||
          null;
        await this.autoPosting.postGoodsReceiptAccrual({
          companyId: locked.companyId,
          grnId: locked.id,
          grnNumber: locked.grnNumber || locked.receiptCode,
          receiptDate: locked.receiptDate ? new Date(locked.receiptDate) : new Date(),
          amount: Math.round(totalAcceptedValue * 100) / 100,
          supplierId: locked.supplierId || null,
          divisionId: divId,
          actorId: userId,
          manager,
        });
      }
    });

    return this.findOne(id);
  }

  async update(
    id: string,
    dto: UpdateGoodsReceiptDto,
    userId?: string,
    companyId?: string,
    ctx?: GrnOverrideContext,
  ): Promise<GoodsReceipt> {
    // Destructure first: the POSTED branch reads `lines` (it previously hit a
    // temporal-dead-zone ReferenceError because this ran after it).
    const { divisionId, purchaseType, lines, poId, ...restDto } = dto;
    const receipt = await this.findOne(id);
    this.assertCompanyOwned(receipt, companyId);
    if (receipt.status === 'CANCELLED') {
      throw new BadRequestException('A cancelled goods receipt cannot be edited.');
    }

    if (receipt.status === 'POSTED') {
      return this.updatePosted(receipt, dto, userId, ctx);
    }

    // Apply header fields to receipt. A relation loaded by findOne() wins over its
    // id column on save, so drop it or the new supplier / PO / warehouse is lost.
    if (dto.supplierId !== undefined && dto.supplierId.trim().length > 0) {
      receipt.supplierId = dto.supplierId.trim();
      (receipt as any).supplier = undefined;
    }
    if (poId !== undefined) {
      receipt.poId = (poId && poId.trim().length > 0 ? poId.trim() : null) as any;
      (receipt as any).po = undefined;
    }
    if (dto.warehouseId !== undefined && dto.warehouseId.trim().length > 0) {
      receipt.warehouseId = dto.warehouseId.trim();
      (receipt as any).warehouse = undefined;
    }
    if (divisionId !== undefined) {
      receipt.divisionId = divisionId && divisionId.trim().length > 0 ? divisionId.trim() : null;
    }
    if (dto.receiptDate !== undefined) {
      receipt.receiptDate = dto.receiptDate ? new Date(dto.receiptDate) : null;
    }
    if (dto.grnNumber !== undefined) receipt.grnNumber = dto.grnNumber;
    if (dto.deliveryNoteNumber !== undefined) receipt.deliveryNoteNumber = dto.deliveryNoteNumber;

    const notes = this.composeNotes(receipt, divisionId, purchaseType, dto.notes);

    Object.assign(receipt, restDto);
    if (notes !== undefined) receipt.notes = notes;
    receipt.updatedBy = userId || null;
    await this.repo.save(receipt);

    if (lines && Array.isArray(lines)) {
      await this.lineRepo.delete({ receiptId: id });
      for (const lineDto of lines) {
        const { poLineId, locationId, batchId, ...restLine } = lineDto;
        const line = this.lineRepo.create({
          receiptId: receipt.id,
          ...restLine,
          poLineId: poLineId && poLineId.trim().length > 0 ? poLineId.trim() : undefined,
          locationId: locationId && locationId.trim().length > 0 ? locationId.trim() : undefined,
          batchId: batchId && batchId.trim().length > 0 ? batchId.trim() : undefined,
          createdBy: userId || null,
          updatedBy: userId || null,
        });
        await this.lineRepo.save(line);
      }
    }

    return this.findOne(id);
  }

  /** Rebuild the "[Division: x] [Origin: y]" notes prefix; undefined when nothing changed. */
  private composeNotes(
    receipt: GoodsReceipt,
    divisionId: string | undefined,
    purchaseType: string | undefined,
    notes: string | undefined,
  ): string | null | undefined {
    if (divisionId === undefined && purchaseType === undefined && notes === undefined) return undefined;
    const metaParts: string[] = [];
    const div = divisionId || receipt.divisionId;
    if (div) metaParts.push(`[Division: ${div}]`);
    if (purchaseType) metaParts.push(`[Origin: ${purchaseType}]`);
    const prefix = metaParts.join(' ');
    const userNotes =
      notes !== undefined ? notes : receipt.notes?.replace(/\[(Division|Origin):[^\]]+\]\s*/g, '').trim();
    return [prefix, userNotes].filter(Boolean).join('\n') || userNotes || null;
  }

  /**
   * Edit a POSTED goods receipt.
   *
   * Header metadata (GRN number, delivery note, date, notes, division) may be
   * changed by any user with update rights. Warehouse, quantity and price changes
   * are Administrator-only, audited operations and are applied as NEW movements -
   * posted stock-ledger rows are never rewritten:
   *  - a new warehouse takes over the receipt's whole stock (see moveReceiptStock);
   *  - a stock-ledger ADJUSTMENT (IN or OUT) for the accepted-quantity delta,
   *    converted to the item's base UOM and scoped to company / warehouse /
   *    location / batch, with the matching inventory-balance change;
   *  - the PO line received quantity, PO received value and PO status;
   *  - a GRN accrual adjustment journal (DR 1210 / CR 2010 or the reverse).
   * Everything commits or rolls back together.
   */
  private async updatePosted(
    receipt: GoodsReceipt,
    dto: UpdateGoodsReceiptDto,
    userId?: string,
    ctx?: GrnOverrideContext,
  ): Promise<GoodsReceipt> {
    const { divisionId, purchaseType, lines, poId } = dto;
    const same = (a: unknown, b: unknown) => String(a ?? '').trim() === String(b ?? '').trim();
    if (poId !== undefined && !same(poId || '', receipt.poId || '')) {
      throw new BadRequestException(
        'The purchase order of a posted goods receipt cannot be changed. Cancel the receipt and enter a new one.',
      );
    }
    if (dto.supplierId !== undefined && dto.supplierId.trim().length > 0 && !same(dto.supplierId, receipt.supplierId)) {
      throw new BadRequestException(
        'The supplier of a posted goods receipt cannot be changed. Cancel the receipt and enter a new one.',
      );
    }

    const headerPatch: Partial<GoodsReceipt> = { updatedBy: userId || null };
    if (dto.grnNumber !== undefined) headerPatch.grnNumber = dto.grnNumber;
    if (dto.deliveryNoteNumber !== undefined) headerPatch.deliveryNoteNumber = dto.deliveryNoteNumber;
    if (dto.receiptDate !== undefined) headerPatch.receiptDate = dto.receiptDate ? new Date(dto.receiptDate) : null;
    if (divisionId !== undefined) {
      headerPatch.divisionId = divisionId && divisionId.trim().length > 0 ? divisionId.trim() : null;
    }
    const notes = this.composeNotes(receipt, divisionId, purchaseType, dto.notes);
    if (notes !== undefined) headerPatch.notes = notes;

    await this.repo.manager.transaction(async (manager) => {
      const receiptRepo = manager.getRepository(GoodsReceipt);
      const locked = await receiptRepo.findOne({ where: { id: receipt.id }, lock: { mode: 'pessimistic_write' } });
      if (!locked || locked.status !== 'POSTED') {
        throw new BadRequestException('Goods receipt is no longer posted. Refresh and try again.');
      }
      const targetId = dto.warehouseId?.trim();
      if (targetId && !same(targetId, locked.warehouseId)) {
        assertAdmin(ctx, 'Only an Administrator can change the warehouse of a posted goods receipt.');
        // The quantity changes below then apply to the new warehouse.
        receipt.warehouse = await this.moveReceiptStock(manager, locked, targetId, userId, ctx);
        headerPatch.warehouseId = targetId;
      }
      receipt.warehouseId = headerPatch.warehouseId ?? locked.warehouseId;
      await receiptRepo.update(receipt.id, headerPatch as any);

      if (!Array.isArray(lines) || lines.length === 0) return;

      const lineRepo = manager.getRepository(GoodsReceiptLine);
      const poLineRepo = manager.getRepository(PurchaseOrderLine);
      const currentLines = await lineRepo.find({ where: { receiptId: receipt.id } });
      const poLines = receipt.poId ? await poLineRepo.find({ where: { poId: receipt.poId } }) : [];
      const poLineById = new Map(poLines.map((p) => [p.id, p]));
      const used = new Set<string>();
      const changes: string[] = [];
      let accrualDelta = 0;
      let poAmountDelta = 0;
      let anyDecrease = false;

      for (const lineDto of lines) {
        const lineAny = lineDto as any;
        const existingLine =
          currentLines.find((cl) => !used.has(cl.id) && lineAny.id && cl.id === lineAny.id) ||
          currentLines.find((cl) => !used.has(cl.id) && lineDto.poLineId && cl.poLineId === lineDto.poLineId) ||
          currentLines.find((cl) => !used.has(cl.id) && lineDto.itemId && cl.itemId === lineDto.itemId);
        if (!existingLine) {
          if (Number(lineDto.quantityAccepted ?? lineDto.quantityReceived ?? 0) > 0) {
            throw new BadRequestException(
              'New lines cannot be added to a posted goods receipt. Enter a new goods receipt for the additional items.',
            );
          }
          continue;
        }
        used.add(existingLine.id);

        const poLine =
          (existingLine.poLineId ? poLineById.get(existingLine.poLineId) : undefined) ||
          poLines.find((l) => l.itemId === existingLine.itemId);
        const oldAccepted = Number(existingLine.quantityAccepted || 0);
        const newReceived = Number(
          lineDto.quantityReceived ?? lineDto.quantityAccepted ?? existingLine.quantityReceived ?? oldAccepted,
        );
        const newAccepted = Number(lineDto.quantityAccepted ?? newReceived);
        const newRejected =
          lineDto.quantityRejected !== undefined
            ? Number(lineDto.quantityRejected)
            : Number(existingLine.quantityRejected || 0);
        if (!Number.isFinite(newAccepted) || !Number.isFinite(newReceived) || newAccepted < 0 || newReceived < 0) {
          throw new BadRequestException('Received and accepted quantities must be zero or greater.');
        }
        if (newAccepted > newReceived + QTY_EPSILON) {
          throw new BadRequestException('Accepted quantity cannot be greater than the received quantity.');
        }

        const poPrice = Number(poLine?.unitPrice || 0);
        const oldPrice = Number(existingLine.unitPrice || 0) || poPrice;
        // Posted receipts carry the rate used at posting; legacy ones were posted at 1.
        const fxRate = Number(receipt.exchangeRate) > 0 ? Number(receipt.exchangeRate) : 1;
        const newLinePrice =
          lineDto.unitPrice !== undefined ? Number(lineDto.unitPrice || 0) : Number(existingLine.unitPrice || 0);
        const newPrice = newLinePrice || poPrice;
        const deltaAccepted = newAccepted - oldAccepted;
        const valueDelta = round4((newAccepted * newPrice - oldAccepted * oldPrice) * fxRate);
        const qtyChanged = Math.abs(deltaAccepted) > QTY_EPSILON;
        const valueChanged = Math.abs(valueDelta) > 0.005;

        if ((qtyChanged || valueChanged) && !ctx?.isAdmin) {
          throw new ForbiddenException(
            'Only an Administrator can change quantities or prices on a posted goods receipt. Cancel the receipt and enter a new one instead.',
          );
        }

        if (qtyChanged) {
          const direction: 'IN' | 'OUT' = deltaAccepted > 0 ? 'IN' : 'OUT';
          if (direction === 'OUT') anyDecrease = true;
          const base = await this.toBaseQty(manager, existingLine.itemId, existingLine.uomId, Math.abs(deltaAccepted));
          const unitCost =
            newPrice > 0 && base.qty > 0 ? round4((Math.abs(deltaAccepted) * newPrice * fxRate) / base.qty) : null;
          await this.stockLedgerService.create({
            companyId: receipt.companyId,
            transactionType: `ADJUSTMENT_${direction}`,
            transactionDate: new Date(),
            itemId: existingLine.itemId,
            warehouseId: receipt.warehouseId,
            locationId: existingLine.locationId || undefined,
            batchId: existingLine.batchId || undefined,
            quantity: base.qty,
            unitCost,
            totalCost: unitCost ? round4(base.qty * unitCost) : null,
            uomId: base.uomId,
            direction,
            referenceType: GRN_REFERENCE_TYPE,
            referenceId: receipt.id,
            referenceNumber: receipt.grnNumber || receipt.receiptCode,
            notes: `Posted goods receipt ${receipt.receiptCode} edited: accepted ${oldAccepted} -> ${newAccepted}`,
            createdBy: userId ?? undefined,
          }, manager);
          await this.inventoryBalanceService.updateBalance(
            receipt.companyId, existingLine.itemId, receipt.warehouseId,
            existingLine.locationId || null, existingLine.batchId || null,
            base.uomId, base.qty, direction, manager,
          );

          if (poLine) {
            const nextReceived = Math.max(0, Number(poLine.receivedQuantity || 0) + deltaAccepted);
            await poLineRepo.update(poLine.id, { receivedQuantity: nextReceived });
            poLine.receivedQuantity = nextReceived;
            poAmountDelta += deltaAccepted * poPrice;
          }
        }
        if (valueDelta < 0) anyDecrease = true;
        accrualDelta += valueDelta;

        if (qtyChanged || valueChanged) {
          changes.push(
            `${(existingLine as any).item?.itemCode || existingLine.itemId}: accepted ${oldAccepted} -> ${newAccepted}` +
              (Math.abs(newPrice - oldPrice) > 0.000001 ? `, unit price ${oldPrice} -> ${newPrice}` : ''),
          );
        }

        existingLine.quantityReceived = newReceived;
        existingLine.quantityAccepted = newAccepted;
        existingLine.quantityRejected = newRejected;
        if (lineDto.quantityOrdered !== undefined) existingLine.quantityOrdered = Number(lineDto.quantityOrdered);
        if (lineDto.unitPrice !== undefined) existingLine.unitPrice = Number(lineDto.unitPrice);
        existingLine.updatedBy = userId || null;
        await lineRepo.save(existingLine);
      }

      if (changes.length === 0) return;

      await this.adjustPoReceivedAmount(manager, receipt.poId, poAmountDelta);
      await this.recomputePoReceiptStatus(manager, receipt.poId);

      if (this.autoPosting && Math.abs(accrualDelta) > 0.005 && (await this.hasAccrualJournal(manager, receipt))) {
        await this.autoPosting.postGoodsReceiptAccrualAdjustment({
          companyId: receipt.companyId,
          grnId: receipt.id,
          grnNumber: receipt.grnNumber || receipt.receiptCode,
          amount: round2(accrualDelta),
          kind: 'ADJUSTMENT',
          supplierId: receipt.supplierId || null,
          divisionId: receipt.divisionId || (receipt as any).warehouse?.divisionId || null,
          reason: 'posted receipt edited',
          actorId: userId,
          manager,
        });
      }

      const downstream = anyDecrease ? await this.findPostedDownstream(manager, receipt) : [];
      await recordAdminOverrideAudit(manager, {
        actor: ctx?.actor,
        action: 'ADMIN_OVERRIDE_EDIT',
        targetType: 'GOODS_RECEIPT',
        targetId: receipt.id,
        targetName: receipt.grnNumber || receipt.receiptCode,
        previousStatus: receipt.status,
        details:
          `Administrator edited posted goods receipt ${receipt.receiptCode}. ${changes.join('; ')}.` +
          (downstream.length ? ` Linked posted documents: ${downstream.join(', ')}.` : ''),
      });
    });

    return this.findOne(receipt.id);
  }

  /**
   * Take everything a posted receipt put into stock out of its warehouse and post it into
   * another one, inside the caller's transaction. The quantities and costs come from the
   * receipt's own ledger rows, and the new rows keep their date, so stock on any past date
   * is right in both warehouses. The accrual journal is unaffected: value and division stay.
   */
  private async moveReceiptStock(
    manager: EntityManager,
    receipt: GoodsReceipt,
    targetId: string,
    userId?: string,
    ctx?: GrnOverrideContext,
  ): Promise<Warehouse> {
    const { companyId, warehouseId: sourceId, receiptCode } = receipt;
    // The new rows carry the receipt's date, so a closed period must refuse them.
    await assertDocumentEditable(manager, {
      companyId,
      documentLabel: `Goods receipt ${receiptCode}`,
      documentDate: receipt.receiptDate || receipt.postedAt,
      isDraft: false,
      isAdmin: true,
    });
    const warehouseRepo = manager.getRepository(Warehouse);
    const source = await warehouseRepo.findOne({ where: { id: sourceId, companyId } });
    const target = await warehouseRepo.findOne({ where: { id: targetId, companyId } });
    if (!target || target.status !== WarehouseStatus.ACTIVE
      || [WarehouseType.WORK_IN_PROGRESS, WarehouseType.SCRAP].includes(target.warehouseType)) {
      throw new BadRequestException('Select an active receiving warehouse.');
    }
    // The accrual journal stays in the division the receipt was posted to.
    const divisionId = receipt.divisionId || source?.divisionId;
    if (divisionId && target.divisionId && target.divisionId !== divisionId) {
      throw new BadRequestException(`Warehouse ${target.name} belongs to another division.`);
    }

    const returns: Array<{ code: string }> = await manager.query(
      `SELECT return_code AS code FROM purchase_returns
        WHERE grn_id = $1 AND status IN ('APPROVED', 'SHIPPED', 'COMPLETED')`,
      [receipt.id],
    );
    if (returns.length > 0) {
      throw new BadRequestException(
        `The warehouse cannot be changed because goods were returned from this receipt: ${returns.map((r) => r.code).join(', ')}.`,
      );
    }

    const moves: Array<{
      item_id: string; item_code: string; uom_id: string; uom_code: string | null;
      location_id: string | null; batch_id: string | null; quantity: string; unit_cost: string | null; posted_on: Date;
    }> = await manager.query(
      `SELECT s.item_id, i.item_code, s.uom_id, u.code AS uom_code, s.location_id, s.batch_id,
              SUM(s.sign * s.quantity) AS quantity,
              SUM(s.sign * s.total_cost) / NULLIF(SUM(s.sign * s.quantity) FILTER (WHERE s.total_cost IS NOT NULL), 0) AS unit_cost,
              MIN(s.transaction_date) AS posted_on
         FROM (SELECT *, CASE WHEN direction = 'IN' THEN 1 ELSE -1 END AS sign FROM stock_ledger
                WHERE company_id = $1 AND reference_type = $2 AND reference_id = $3 AND warehouse_id = $4) s
         JOIN items i ON i.id = s.item_id
         LEFT JOIN uoms u ON u.id = s.uom_id
        GROUP BY s.item_id, i.item_code, s.uom_id, u.code, s.location_id, s.batch_id
       HAVING SUM(s.sign * s.quantity) > 0
        ORDER BY i.item_code`,
      [companyId, GRN_REFERENCE_TYPE, receipt.id, sourceId],
    );
    if (moves.length === 0) {
      throw new BadRequestException(`No stock of ${receiptCode} was found in its warehouse, so the warehouse cannot be changed.`);
    }
    if (moves.some((m) => m.batch_id)) {
      throw new BadRequestException('A receipt with batch items cannot change warehouse. Transfer the batches instead.');
    }

    // The locks InventoryBalanceService takes, all at once and in a fixed order.
    const lockKeys = moves.flatMap((m) =>
      [sourceId, targetId].map((id) => `inventory_balance:${companyId}:${m.item_id}:${id}`));
    for (const key of [...new Set(lockKeys)].sort()) {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
    }

    for (const move of moves) {
      const quantity = Number(move.quantity);
      const unitCost = Number(move.unit_cost) > 0 ? round4(Number(move.unit_cost)) : null;
      const [stock] = await manager.query(
        `SELECT COALESCE(SUM(on_hand - COALESCE(reserved, 0)) FILTER (
                  WHERE warehouse_id = $3 AND ($5::uuid IS NULL OR location_id = $5::uuid)), 0) AS free,
                COALESCE(SUM(on_hand) FILTER (WHERE warehouse_id = $4), 0) AS held
           FROM inventory_balances
          WHERE company_id = $1 AND item_id = $2 AND status = 'ACTIVE'`,
        [companyId, move.item_id, sourceId, targetId, move.location_id],
      );
      if (Number(stock.free) < quantity - QTY_EPSILON) {
        const unit = move.uom_code ? ` ${move.uom_code}` : '';
        throw new BadRequestException(
          `${source?.name ?? 'The current warehouse'} has ${Number(stock.free)}${unit} of ${move.item_code} free, but this receipt brought in ${quantity}${unit}. Its stock was already used or reserved, so the warehouse cannot be changed.`,
        );
      }

      for (const direction of ['OUT', 'IN'] as const) {
        const out = direction === 'OUT';
        await this.stockLedgerService.create({
          companyId,
          transactionType: `ADJUSTMENT_${direction}`,
          transactionDate: move.posted_on,
          itemId: move.item_id,
          warehouseId: out ? sourceId : targetId,
          locationId: (out && move.location_id) || undefined,
          quantity,
          unitCost,
          uomId: move.uom_id,
          direction,
          referenceType: GRN_REFERENCE_TYPE,
          referenceId: receipt.id,
          referenceNumber: receipt.grnNumber || receiptCode,
          notes: `Goods receipt ${receiptCode} moved ${out ? `to ${target.warehouseCode}` : `from ${source?.warehouseCode ?? sourceId}`}`,
          createdBy: userId,
        }, manager);
        await this.inventoryBalanceService.updateBalance(
          companyId, move.item_id, out ? sourceId : targetId, out ? move.location_id : null, null,
          move.uom_id, quantity, direction, manager,
        );
      }
      if (unitCost) {
        await this.inventoryBalanceService.updateWeightedAverageCost(
          companyId, move.item_id, targetId, quantity, unitCost, Number(stock.held), manager,
        );
      }
    }

    // A storage location belongs to one warehouse.
    await manager.getRepository(GoodsReceiptLine).update({ receiptId: receipt.id }, { locationId: null } as any);

    await recordAdminOverrideAudit(manager, {
      actor: ctx?.actor,
      action: 'ADMIN_OVERRIDE_WAREHOUSE',
      targetType: 'GOODS_RECEIPT',
      targetId: receipt.id,
      targetName: receipt.grnNumber || receiptCode,
      previousStatus: receipt.status,
      details:
        `Administrator moved posted goods receipt ${receiptCode} from ${source?.warehouseCode ?? sourceId} to ${target.warehouseCode}: ` +
        `${moves.map((m) => `${m.item_code} ${Number(m.quantity)} ${m.uom_code ?? ''}`.trim()).join(', ')}.`,
    });
    return target;
  }

  /**
   * Cancel a goods receipt. A POSTED receipt is fully reversed in ONE
   * transaction: stock-ledger OUT movements (base UOM, company / warehouse /
   * location / batch scoped) with inventory-balance reductions, PO line
   * received quantities, PO received value and PO status, and the GRN accrual
   * reversal journal (DR 2010 GRN Clearing / CR 1210 Inventory).
   *
   * A receipt that posted invoices or returns depend on is blocked unless an
   * Administrator overrides; every posted reversal is written to activity_logs.
   */
  async cancel(
    id: string,
    userId?: string,
    companyId?: string,
    ctx?: GrnOverrideContext,
    outer?: EntityManager,
  ): Promise<GoodsReceipt> {
    const receipt = await this.findOne(id);
    this.assertCompanyOwned(receipt, companyId);
    if (receipt.status === 'CANCELLED') {
      throw new BadRequestException('Goods receipt is already cancelled');
    }

    if (receipt.status !== 'POSTED') {
      await (outer || this.repo.manager).getRepository(GoodsReceipt).update(receipt.id, {
        status: 'CANCELLED',
        updatedBy: userId || null,
      });
      return this.findOne(id);
    }

    await (outer || this.repo.manager).transaction(async (manager) => {
      const receiptRepo = manager.getRepository(GoodsReceipt);
      const locked = await receiptRepo.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!locked) throw new NotFoundException('Goods receipt not found');
      if (locked.status !== 'POSTED') {
        throw new BadRequestException('Goods receipt is no longer posted. Refresh and try again.');
      }
      locked.lines = await manager.getRepository(GoodsReceiptLine).find({ where: { receiptId: id } });

      const downstream = await this.findPostedDownstream(manager, locked);
      if (downstream.length > 0 && !ctx?.isAdmin) {
        throw new BadRequestException(
          `Goods receipt ${locked.receiptCode} cannot be cancelled because posted documents depend on it: ${downstream.join(', ')}. Reverse those documents first, or ask an Administrator to override.`,
        );
      }

      const poLineRepo = manager.getRepository(PurchaseOrderLine);
      const poLines = locked.poId ? await poLineRepo.find({ where: { poId: locked.poId } }) : [];
      const poLineById = new Map(poLines.map((p) => [p.id, p]));
      let reversalValue = 0;
      let poAmountDelta = 0;
      // Reverse at the rate the receipt was posted at (legacy receipts: 1).
      const fxRate = Number(locked.exchangeRate) > 0 ? Number(locked.exchangeRate) : 1;

      for (const line of locked.lines || []) {
        const acceptedQty = Number(line.quantityAccepted || 0);
        if (acceptedQty <= 0) continue;

        const poLine =
          (line.poLineId ? poLineById.get(line.poLineId) : undefined) ||
          poLines.find((l) => l.itemId === line.itemId);
        const poPrice = Number(poLine?.unitPrice || 0);
        const unitPrice = (Number(line.unitPrice || 0) || poPrice) * fxRate;
        const base = await this.toBaseQty(manager, line.itemId, line.uomId, acceptedQty);
        const unitCost = unitPrice > 0 && base.qty > 0 ? round4((acceptedQty * unitPrice) / base.qty) : null;

        await this.stockLedgerService.create({
          companyId: locked.companyId,
          transactionType: 'ADJUSTMENT_OUT',
          transactionDate: new Date(),
          itemId: line.itemId,
          warehouseId: locked.warehouseId,
          locationId: line.locationId || undefined,
          batchId: line.batchId || undefined,
          quantity: base.qty,
          unitCost,
          totalCost: unitCost ? round4(base.qty * unitCost) : null,
          uomId: base.uomId,
          direction: 'OUT',
          referenceType: GRN_REFERENCE_TYPE,
          referenceId: locked.id,
          referenceNumber: locked.grnNumber || locked.receiptCode,
          notes: `Cancellation reversal for ${locked.receiptCode}`,
          createdBy: userId ?? undefined,
        }, manager);
        await this.inventoryBalanceService.updateBalance(
          locked.companyId, line.itemId, locked.warehouseId,
          line.locationId || null, line.batchId || null, base.uomId, base.qty, 'OUT', manager,
        );

        if (poLine) {
          const nextReceived = Math.max(0, Number(poLine.receivedQuantity || 0) - acceptedQty);
          await poLineRepo.update(poLine.id, { receivedQuantity: nextReceived });
          poLine.receivedQuantity = nextReceived;
          poAmountDelta -= acceptedQty * poPrice;
        }
        reversalValue += acceptedQty * unitPrice;
      }

      await this.adjustPoReceivedAmount(manager, locked.poId, poAmountDelta);
      await this.recomputePoReceiptStatus(manager, locked.poId);

      await receiptRepo.update(locked.id, { status: 'CANCELLED', updatedBy: userId || null });

      if (this.autoPosting && reversalValue > 0.005 && (await this.hasAccrualJournal(manager, locked))) {
        const whRepo = manager.getRepository(Warehouse);
        const wh = locked.warehouseId && whRepo && typeof whRepo.findOne === 'function'
          ? await whRepo.findOne({ where: { id: locked.warehouseId } })
          : null;
        await this.autoPosting.postGoodsReceiptAccrualAdjustment({
          companyId: locked.companyId,
          grnId: locked.id,
          grnNumber: locked.grnNumber || locked.receiptCode,
          amount: -round2(reversalValue),
          kind: 'REVERSAL',
          supplierId: locked.supplierId || null,
          divisionId: locked.divisionId || wh?.divisionId || null,
          reason: 'receipt cancelled',
          actorId: userId,
          manager,
        });
      }

      await recordAdminOverrideAudit(manager, {
        actor: ctx?.actor,
        action: downstream.length > 0 ? 'ADMIN_OVERRIDE_CANCEL' : 'GRN_CANCEL_REVERSAL',
        targetType: 'GOODS_RECEIPT',
        targetId: locked.id,
        targetName: locked.grnNumber || locked.receiptCode,
        previousStatus: 'POSTED',
        details:
          `Posted goods receipt ${locked.receiptCode} cancelled; stock, PO receipt and GRN accrual (${round2(reversalValue)}) reversed.` +
          (downstream.length ? ` Administrator override - linked posted documents: ${downstream.join(', ')}.` : ''),
      });
    });

    return this.findOne(id);
  }

  /**
   * Delete a goods receipt.
   *  - Regular users: receipts that never reached stock (not POSTED and never posted).
   *  - Administrators: any receipt. A POSTED receipt is first fully reversed
   *    (stock, PO receipt, GRN accrual - see cancel()) and then deleted, in ONE
   *    transaction. Receipts referenced by invoices or returns cannot be deleted.
   */
  async remove(id: string, ctx?: GrnOverrideContext & { userId?: string | null }, companyId?: string) {
    const receipt = await this.findOne(id);
    this.assertCompanyOwned(receipt, companyId);
    const wasPosted = receipt.status === 'POSTED' || Boolean(receipt.postedAt);
    if (wasPosted) {
      assertAdmin(ctx, 'A goods receipt that reached stock can only be deleted by an Administrator. Cancel it instead.');
    }
    const refs: any[] = await this.repo.manager.query(
      `SELECT invoice_code AS code FROM purchase_invoices WHERE grn_id = $1
       UNION ALL SELECT return_code FROM purchase_returns WHERE grn_id = $1`,
      [id],
    );
    if (refs?.length) {
      throw new BadRequestException(
        `Goods receipt ${receipt.receiptCode} is referenced by ${refs.map((r) => r.code).join(', ')} and cannot be deleted.`,
      );
    }
    await this.repo.manager.transaction(async (manager) => {
      if (receipt.status === 'POSTED') {
        await this.cancel(id, ctx?.userId || undefined, companyId, { ...ctx, isAdmin: true }, manager);
      }
      await manager.getRepository(GoodsReceiptLine).delete({ receiptId: id });
      await manager.getRepository(GoodsReceipt).delete({ id });
      if (wasPosted) {
        await auditAdminOverride(manager, ctx, {
          action: 'ADMIN_OVERRIDE_DELETE',
          targetType: 'GOODS_RECEIPT',
          targetId: receipt.id,
          targetName: receipt.grnNumber || receipt.receiptCode,
          previousStatus: receipt.status,
          details: `Administrator deleted goods receipt ${receipt.receiptCode}${receipt.status === 'POSTED' ? ' after reversing its stock, PO receipt and GRN accrual' : ''}.`,
        });
      }
    });
    return { id: receipt.id, receiptCode: receipt.receiptCode, status: receipt.status };
  }

  /**
   * Administrator: reopen a CANCELLED or REJECTED receipt as DRAFT. A receipt
   * that was posted to stock and then reversed cannot be reopened (its stock
   * and accrual history is final) - enter a new receipt instead.
   */
  async reopen(id: string, ctx: GrnOverrideContext & { userId?: string | null }, companyId?: string, reason?: string) {
    assertAdmin(ctx, 'Only an Administrator can reopen a goods receipt.');
    const receipt = await this.findOne(id);
    this.assertCompanyOwned(receipt, companyId);
    if (!['CANCELLED', 'REJECTED'].includes(receipt.status)) {
      throw new BadRequestException('Only cancelled or rejected goods receipts can be reopened.');
    }
    if (receipt.postedAt) {
      throw new BadRequestException(
        `Goods receipt ${receipt.receiptCode} was posted to stock and reversed; its history is final. Enter a new goods receipt instead.`,
      );
    }
    await this.repo.manager.transaction(async (manager) => {
      await manager.getRepository(GoodsReceipt).update(id, {
        status: 'DRAFT',
        inspectedBy: null,
        inspectedAt: null,
        updatedBy: ctx.userId || null,
      } as any);
      await auditAdminOverride(manager, ctx, {
        action: 'ADMIN_OVERRIDE_REOPEN',
        targetType: 'GOODS_RECEIPT',
        targetId: receipt.id,
        targetName: receipt.grnNumber || receipt.receiptCode,
        previousStatus: receipt.status,
        details: `Administrator reopened goods receipt ${receipt.receiptCode} as DRAFT.${reason ? ` Reason: ${reason}` : ''}`,
      });
    });
    return this.findOne(id);
  }
}
