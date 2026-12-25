import { Injectable, NotFoundException, ConflictException, BadRequestException, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, SelectQueryBuilder } from 'typeorm';
import { PurchaseOrder, PurchaseOrderLine, PurchaseOrderImportUpdate } from '../entities';
import { CreatePurchaseOrderDto, UpdatePurchaseOrderDto, PurchaseOrderFilterDto, AddPoImportUpdateDto } from '../dto';
import { applyDivisionScopeFilter } from '../../../common/division-scope.util';
import { Item, Uom } from '../../item/entities';
import { normalizeCurrency, resolveExchangeRate, isBaseCurrency, BASE_CURRENCY } from '../utils/procurement-fx.util';
import { derivePoReceiptStatus } from '../utils/po-receipt-sync.util';
import { generateDivisionPoNumber, normalizePoNumber } from '../utils/po-number.util';
import { closeSupersededInterDivisionPos } from '../utils/inter-division-po.util';
import { requisitionWarehouseId } from '../utils/requisition-warehouse.util';
import { ProcurementActorContext, assertAdmin, auditAdminOverride } from '../utils/procurement-actor.util';
import { GoodsReceiptService } from './goods-receipt.service';
import { PurchaseInvoiceService } from './purchase-invoice.service';
import { PurchaseReturnService } from './purchase-return.service';
import {
  extractAuditActor,
  isAdministratorRequest,
  recordAdminOverrideAudit,
} from '../../../common/utils/admin-override.util';
import { assertDocumentEditable } from '../../../common/utils/company-settings.util';

/** Round a money value to 2 decimal places (half away from zero). */
const round2 = (v: number): number => Math.round((Number(v) || 0) * 100) / 100;

/**
 * Compute Purchase Order header totals from a numeric line subtotal.
 *
 * Every input is explicitly coerced with Number(): TypeORM returns Postgres
 * `numeric` columns as strings (e.g. shipping_cost = "0.000000"), and a bare
 * `+` on such a value concatenates instead of adding — which previously
 * inflated stored PO totals exactly 10x ("23788800" + "0.000000").
 */
export function computePurchaseOrderTotals(
  subtotal: unknown,
  taxPercent: unknown,
  discountPercent: unknown,
  shippingCost: unknown,
): { subtotal: number; taxAmount: number; discountAmount: number; totalAmount: number } {
  const sub = round2(Number(subtotal) || 0);
  const taxAmount = round2((sub * (Number(taxPercent) || 0)) / 100);
  const discountAmount = round2((sub * (Number(discountPercent) || 0)) / 100);
  const shipping = Number(shippingCost) || 0;
  const totalAmount = round2(sub + taxAmount - discountAmount + shipping);
  return { subtotal: sub, taxAmount, discountAmount, totalAmount };
}

/** Progress groups of the purchase order register. Every status belongs to exactly one. */
export const PO_STAGE_STATUSES: Record<string, string[]> = {
  PENDING: ['DRAFT', 'SUBMITTED', 'APPROVED'],
  PARTIAL: ['PARTIALLY_RECEIVED'],
  RECEIVED: ['FULLY_RECEIVED', 'FULLY_INVOICED', 'CLOSED'],
  CANCELLED: ['CANCELLED'],
};

export interface PurchaseOrderListSummary {
  /** Orders per stage, with every filter applied except the stage itself. */
  stageCounts: Record<string, number>;
  /** One entry per currency. Amounts of different currencies are never added together. */
  currencies: Array<{ currencyCode: string; orders: number; total: number; paid: number; due: number }>;
}

/** Money paid against the supplier invoices of a PO, in the PO currency. */
const PO_PAID_SQL = `(SELECT COALESCE(SUM(pi.paid_amount), 0) FROM purchase_invoices pi
  WHERE pi.po_id = po.id AND pi.status <> 'CANCELLED')`;

@Injectable()
export class PurchaseOrderService {
  private readonly logger = new Logger(PurchaseOrderService.name);

  constructor(
    @InjectRepository(PurchaseOrder)
    private readonly repo: Repository<PurchaseOrder>,
    @InjectRepository(PurchaseOrderLine)
    private readonly lineRepo: Repository<PurchaseOrderLine>,
    @InjectRepository(PurchaseOrderImportUpdate)
    private readonly importUpdateRepo: Repository<PurchaseOrderImportUpdate>,
    @Optional() private readonly grnService?: GoodsReceiptService,
    @Optional() private readonly invoiceService?: PurchaseInvoiceService,
    @Optional() private readonly returnService?: PurchaseReturnService,
  ) {}

  /** Entity manager, used by the controller to resolve the caller's roles. */
  get manager() {
    return this.repo.manager;
  }

  /** Every document that depends on the PO, grouped by kind. */
  private async downstream(poId: string) {
    const q = (sql: string) => this.repo.manager.query(sql, [poId]) as Promise<any[]>;
    const [grns, invoices, returns, rmReceipts] = await Promise.all([
      q(`SELECT id, receipt_code AS code, status FROM goods_receipts WHERE po_id = $1`),
      q(`SELECT id, invoice_code AS code, status, paid_amount FROM purchase_invoices WHERE po_id = $1`),
      q(`SELECT id, return_code AS code, status FROM purchase_returns WHERE po_id = $1`),
      q(`SELECT id, receipt_code AS code, status FROM raw_material_receipts WHERE purchase_order_id = $1 AND status <> 'CANCELLED'`),
    ]);
    const active = (rows: any[]) => (rows || []).filter((r) => r.status !== 'CANCELLED');
    return {
      grns: grns || [], invoices: invoices || [], returns: returns || [], rmReceipts: rmReceipts || [],
      activeGrns: active(grns), activeInvoices: active(invoices), activeReturns: active(returns),
    };
  }

  /**
   * Suggested next PO number for a division: PO-<DIV>-YYYY-XXXX
   * (e.g. PO-SPD-2026-0007). The sequence continues from the highest number
   * already used with the same prefix in the company.
   */
  async suggestPoNumber(companyId: string, divisionId?: string | null, year = new Date().getFullYear()): Promise<string> {
    return generateDivisionPoNumber(this.repo.manager, companyId, divisionId, year);
  }

  /** Rejects a PO number already used by another purchase order of the same company. */
  private async assertPoNumberFree(poCode: string, companyId: string, exceptId?: string): Promise<void> {
    const existing = await this.repo
      .createQueryBuilder('po')
      .where('po.companyId = :companyId', { companyId })
      .andWhere('UPPER(TRIM(po.poCode)) = UPPER(:poCode)', { poCode })
      .getOne();
    if (existing && existing.id !== exceptId) {
      throw new ConflictException(
        `PO Number '${poCode}' is already used by another purchase order in this company. Enter a different PO Number.`,
      );
    }
  }

  /**
   * Division is mandatory on a purchase order. When the client omits it, it is
   * derived from the target warehouse's division; if that also yields nothing
   * the request is rejected.
   */
  private async resolveRequiredDivisionId(divisionId: unknown, warehouseId: unknown): Promise<string> {
    const explicit = typeof divisionId === 'string' ? divisionId.trim() : '';
    if (explicit) return explicit;
    const whId = typeof warehouseId === 'string' ? warehouseId.trim() : '';
    if (whId && typeof (this.repo.manager as any)?.query === 'function') {
      try {
        const rows = await this.repo.manager.query('SELECT division_id FROM warehouses WHERE id = $1 LIMIT 1', [whId]);
        const derived = rows?.[0]?.division_id;
        if (derived) return String(derived);
      } catch {
        /* fall through to the validation error below */
      }
    }
    throw new BadRequestException('Division is required on a purchase order. Please select a division.');
  }

  async create(dto: CreatePurchaseOrderDto, userId?: string): Promise<PurchaseOrder> {
    const entered = normalizePoNumber(dto.poNumber ?? dto.poCode);
    if (entered) await this.assertPoNumberFree(entered, dto.companyId);
    // No warehouse chosen: take the one the linked requisition asked for.
    dto.warehouseId = dto.warehouseId?.trim()
      || (await requisitionWarehouseId(this.repo.manager, dto.requisitionId, dto.divisionId))
      || undefined;
    dto.divisionId = await this.resolveRequiredDivisionId(dto.divisionId, dto.warehouseId);
    const poCode = entered || (await this.suggestPoNumber(dto.companyId, dto.divisionId));
    if (!entered) await this.assertPoNumberFree(poCode, dto.companyId);

    const { lines, purchaseType, divisionId, purchaseOrigin, poNumber: _poNumber, ...rest } = dto;
    const restDto = { ...rest, poCode };
    const origin = (purchaseOrigin || purchaseType || 'LOCAL').toUpperCase();
    if (origin === 'IMPORT' && !restDto.currencyCode) {
      throw new BadRequestException('Select the currency for an import purchase order.');
    }
    const currencyCode = normalizeCurrency(restDto.currencyCode);
    const po = this.repo.create({
      ...restDto,
      currencyCode,
      exchangeRate: resolveExchangeRate(currencyCode, restDto.exchangeRate),
      divisionId: divisionId || null,
      purchaseOrigin: origin,
      // An import PO is not "Order Placed" with the supplier until it is
      // approved. Keep the stage empty while DRAFT unless the user explicitly
      // chose a later milestone (e.g. back-entering an in-transit shipment).
      importStage: origin === 'IMPORT' && dto.importStage && dto.importStage !== 'ORDER_PLACED' ? dto.importStage : null,
      status: 'DRAFT',
      createdBy: userId || null,
      updatedBy: userId || null,
    });
    const saved = await this.repo.save(po);

    if (origin === 'IMPORT') {
      const initialLogs: Array<Partial<PurchaseOrderImportUpdate>> = [];
      if (saved.productionReadyDate) {
        initialLogs.push({
          companyId: saved.companyId,
          poId: saved.id,
          milestoneType: 'PRODUCTION',
          stage: saved.importStage || 'ORDER_PLACED',
          previousDate: null,
          newDate: saved.productionReadyDate,
          locationPort: saved.portOfLoading || 'Supplier Factory',
          remarks: 'Initial promised production completion date',
          revisionNumber: 1,
          updatedBy: userId || null,
        });
      }
      if (saved.etdDate) {
        initialLogs.push({
          companyId: saved.companyId,
          poId: saved.id,
          milestoneType: 'ETD',
          stage: saved.importStage || 'ORDER_PLACED',
          previousDate: null,
          newDate: saved.etdDate,
          locationPort: saved.portOfLoading || 'Origin Port',
          remarks: 'Initial scheduled ETD (Estimated Departure)',
          revisionNumber: 1,
          updatedBy: userId || null,
        });
      }
      if (saved.etaDate) {
        initialLogs.push({
          companyId: saved.companyId,
          poId: saved.id,
          milestoneType: 'ETA',
          stage: saved.importStage || 'ORDER_PLACED',
          previousDate: null,
          newDate: saved.etaDate,
          locationPort: saved.portOfDischarge || 'Karachi Port',
          remarks: 'Initial scheduled ETA (Karachi Port)',
          revisionNumber: 1,
          updatedBy: userId || null,
        });
      }
      if (initialLogs.length > 0) {
        await this.importUpdateRepo.save(initialLogs.map((l) => this.importUpdateRepo.create(l)));
      }
    }

    if (dto.lines && dto.lines.length > 0) {
      let subtotal = 0;
      for (const lineDto of dto.lines) {
        let uomId = lineDto.uomId;
        if (!uomId || uomId.startsWith('00000000-0000-0000-0000-00000000000')) {
          const item = await this.repo.manager.findOne(Item, { where: { id: lineDto.itemId } });
          uomId = item?.purchaseUomId || item?.baseUomId;
          if (!uomId) {
            const firstUom = await this.repo.manager.findOne(Uom, { where: {} });
            uomId = firstUom?.id;
          }
        }
        const totalPrice = round2(Number(lineDto.quantity) * Number(lineDto.unitPrice) * (1 - (Number(lineDto.discountPercent) || 0) / 100));
        const line = this.lineRepo.create({
          poId: saved.id,
          ...lineDto,
          warehouseId: lineDto.warehouseId || saved.warehouseId || undefined,
          uomId: uomId || undefined,
          totalPrice,
          createdBy: userId || null,
          updatedBy: userId || null,
        });
        await this.lineRepo.save(line);
        await this.updateItemCostInBase(lineDto.itemId, uomId, lineDto.unitPrice, saved.currencyCode, saved.exchangeRate);
        subtotal += totalPrice;
      }
      const totals = computePurchaseOrderTotals(subtotal, dto.taxPercent, dto.discountPercent, dto.shippingCost);
      saved.subtotal = totals.subtotal;
      saved.taxAmount = totals.taxAmount;
      saved.discountAmount = totals.discountAmount;
      saved.totalAmount = totals.totalAmount;
      await this.repo.save(saved);
    }

    await this.closeSuperseded(saved, userId);
    return this.findOne(saved.id);
  }

  /** The order itself is already saved, so a failure here is logged and approval tries again. */
  private async closeSuperseded(po: PurchaseOrder, userId?: string): Promise<void> {
    try {
      const closed = await closeSupersededInterDivisionPos(this.repo.manager, po.id, userId);
      if (closed.length > 0) this.logger.log(`Closed ${closed.join(', ')}: replaced by inter-division PO ${po.poCode}`);
    } catch (error) {
      this.logger.error(`Older inter-division orders were not closed for PO ${po.poCode}`, (error as Error)?.stack);
    }
  }

  async update(id: string, dto: UpdatePurchaseOrderDto, userId?: string, req?: any): Promise<PurchaseOrder> {
    const po = await this.repo.findOne({ where: { id } });
    if (!po) throw new NotFoundException(`Purchase order with ID '${id}' not found`);

    const statusUpper = String(po.status || 'DRAFT').toUpperCase();
    const isDraft = statusUpper === 'DRAFT';
    const isAdmin = req ? await isAdministratorRequest(req, this.repo.manager) : false;
    if (!isDraft) {
      if (!isAdmin) {
        throw new BadRequestException('Can only update purchase orders in DRAFT status');
      }
      if (statusUpper === 'CANCELLED') {
        throw new BadRequestException('Cancelled purchase orders cannot be edited.');
      }
    }
    // Settings → Edit Lock & Approval Rules (closed period, Administrator edit window).
    await assertDocumentEditable(this.repo.manager, {
      companyId: po.companyId,
      documentLabel: `Purchase order ${po.poCode}`,
      documentDate: po.orderDate || po.createdAt,
      isDraft,
      isAdmin,
    });

    const enteredPoNumber = normalizePoNumber(dto.poNumber ?? dto.poCode);
    if (enteredPoNumber && enteredPoNumber !== po.poCode) {
      await this.assertPoNumberFree(enteredPoNumber, po.companyId, id);
      po.poCode = enteredPoNumber;
    }

    if (dto.supplierId !== undefined) po.supplierId = dto.supplierId;
    if (dto.warehouseId !== undefined) po.warehouseId = dto.warehouseId;
    if (!po.warehouseId) {
      po.warehouseId = await requisitionWarehouseId(this.repo.manager, po.requisitionId, dto.divisionId || po.divisionId);
    }
    if (dto.divisionId !== undefined || !po.divisionId) {
      po.divisionId = await this.resolveRequiredDivisionId(
        dto.divisionId !== undefined ? dto.divisionId : po.divisionId,
        po.warehouseId,
      );
    }
    if (dto.orderDate !== undefined) po.orderDate = dto.orderDate;
    if (dto.expectedDeliveryDate !== undefined) po.expectedDeliveryDate = dto.expectedDeliveryDate;
    if (dto.deliveryAddress !== undefined) po.deliveryAddress = dto.deliveryAddress;
    if (dto.paymentTerms !== undefined) po.paymentTerms = dto.paymentTerms;
    if (dto.currencyCode !== undefined) po.currencyCode = normalizeCurrency(dto.currencyCode);
    if (dto.exchangeRate !== undefined || dto.currencyCode !== undefined) {
      po.exchangeRate = resolveExchangeRate(
        po.currencyCode,
        dto.exchangeRate !== undefined ? dto.exchangeRate : po.exchangeRate,
      );
    }
    if (dto.taxPercent !== undefined) po.taxPercent = dto.taxPercent;
    if (dto.discountPercent !== undefined) po.discountPercent = dto.discountPercent;
    if (dto.shippingCost !== undefined) po.shippingCost = dto.shippingCost;
    if (dto.notes !== undefined) po.notes = dto.notes;
    if (dto.purchaseOrigin !== undefined) po.purchaseOrigin = dto.purchaseOrigin.toUpperCase();
    if (dto.importCargoType !== undefined) po.importCargoType = dto.importCargoType || null;
    if (dto.incoterm !== undefined) po.incoterm = dto.incoterm || null;
    if (dto.portOfLoading !== undefined) po.portOfLoading = dto.portOfLoading || null;
    if (dto.portOfDischarge !== undefined) po.portOfDischarge = dto.portOfDischarge || null;
    if (dto.shippingLine !== undefined) po.shippingLine = dto.shippingLine || null;
    if (dto.vesselName !== undefined) po.vesselName = dto.vesselName || null;
    if (dto.blAwbNumber !== undefined) po.blAwbNumber = dto.blAwbNumber || null;
    if (dto.containerNumber !== undefined) po.containerNumber = dto.containerNumber || null;
    if (dto.lcTtNumber !== undefined) po.lcTtNumber = dto.lcTtNumber || null;
    if (dto.productionReadyDate !== undefined) po.productionReadyDate = dto.productionReadyDate || null;
    if (dto.etdDate !== undefined) po.etdDate = dto.etdDate || null;
    if (dto.etaDate !== undefined) po.etaDate = dto.etaDate || null;
    if (dto.importStage !== undefined) po.importStage = dto.importStage || null;
    po.updatedBy = userId || null;

    if (dto.lines !== undefined && Array.isArray(dto.lines) && dto.lines.length > 0) {
      const existingLines = await this.lineRepo.find({ where: { poId: id } });
      const existingMap = new Map(existingLines.map(l => [l.id, l]));
      const existingByLineNum = new Map(existingLines.map(l => [l.lineNumber, l]));
      const processedLineIds = new Set<string>();
      let subtotal = 0;

      for (let idx = 0; idx < dto.lines.length; idx++) {
        const lineDto = dto.lines[idx];
        let uomId = lineDto.uomId;
        if (!uomId || uomId.startsWith('00000000-0000-0000-0000-00000000000')) {
          const item = await this.repo.manager.findOne(Item, { where: { id: lineDto.itemId } });
          uomId = item?.purchaseUomId || item?.baseUomId;
          if (!uomId) {
            const firstUom = await this.repo.manager.findOne(Uom, { where: {} });
            uomId = firstUom?.id;
          }
        }

        const totalPrice = round2(Number(lineDto.quantity) * Number(lineDto.unitPrice) * (1 - (Number(lineDto.discountPercent) || 0) / 100));
        let line = (lineDto.id && existingMap.get(lineDto.id)) || existingByLineNum.get(lineDto.lineNumber || idx + 1);

        if (line) {
          const receivedQty = Number((line as any).receivedQuantity || 0);
          if (!isDraft && Number(lineDto.quantity || 0) < receivedQty - 0.001) {
            throw new BadRequestException(
              `Cannot reduce PO line quantity (${lineDto.quantity}) below already received quantity (${receivedQty}).`,
            );
          }
          line.itemId = lineDto.itemId;
          if (uomId) line.uomId = uomId;
          line.quantity = lineDto.quantity;
          line.unitPrice = lineDto.unitPrice;
          line.discountPercent = lineDto.discountPercent || 0;
          line.totalPrice = totalPrice;
          line.lineNumber = lineDto.lineNumber || idx + 1;
          if (lineDto.warehouseId || po.warehouseId) line.warehouseId = lineDto.warehouseId || po.warehouseId;
          if (lineDto.requiredDate) line.requiredDate = lineDto.requiredDate;
          if (lineDto.notes !== undefined) line.notes = lineDto.notes;
          line.updatedBy = userId || null;
        } else {
          line = this.lineRepo.create({
            poId: id,
            ...lineDto,
            warehouseId: lineDto.warehouseId || po.warehouseId || undefined,
            uomId: uomId || undefined,
            totalPrice,
            createdBy: userId || null,
            updatedBy: userId || null,
          });
        }

        const savedLine = await this.lineRepo.save(line);
        await this.updateItemCostInBase(lineDto.itemId, uomId, lineDto.unitPrice, po.currencyCode, po.exchangeRate);
        processedLineIds.add(savedLine.id);
        subtotal += totalPrice;
      }

      for (const oldLine of existingLines) {
        if (!processedLineIds.has(oldLine.id)) {
          try {
            await this.lineRepo.delete({ id: oldLine.id });
          } catch {
            // Keep referenced line intact to prevent constraint violation
          }
        }
      }

      const totals = computePurchaseOrderTotals(subtotal, po.taxPercent, po.discountPercent, po.shippingCost);
      po.subtotal = totals.subtotal;
      po.taxAmount = totals.taxAmount;
      po.discountAmount = totals.discountAmount;
      po.totalAmount = totals.totalAmount;
    } else if (dto.taxPercent !== undefined || dto.discountPercent !== undefined || dto.shippingCost !== undefined) {
      // Header-only change to tax / discount / shipping: re-derive totals from
      // the stored (numeric-coerced) subtotal so the header never drifts.
      const totals = computePurchaseOrderTotals(po.subtotal, po.taxPercent, po.discountPercent, po.shippingCost);
      po.subtotal = totals.subtotal;
      po.taxAmount = totals.taxAmount;
      po.discountAmount = totals.discountAmount;
      po.totalAmount = totals.totalAmount;
    }

    await this.repo.save(po);

    if (!isDraft && isAdmin) {
      await recordAdminOverrideAudit(this.repo.manager, {
        actor: extractAuditActor(req),
        targetType: 'PURCHASE_ORDER',
        targetId: po.id,
        targetName: po.poCode,
        previousStatus: po.status,
        details: `Admin override edited purchase order ${po.poCode} (Total: ${po.totalAmount})`,
      });
    }

    return this.findOne(id);
  }

  /**
   * Item master cost_price is PKR per base unit, so a price per GRS is divided
   * by 144 for an item stocked in PCS. Without a conversion it is left alone. A
   * foreign-currency price is converted with the PO exchange rate; without a
   * rate the cost is left untouched rather than overwritten with a raw
   * CNY / USD figure.
   */
  private async updateItemCostInBase(
    itemId: string | undefined,
    uomId: string | null | undefined,
    unitPrice: unknown,
    currencyCode: string | null | undefined,
    exchangeRate: unknown,
  ): Promise<void> {
    const price = Number(unitPrice);
    if (!itemId || !(price > 0)) return;
    const rate = resolveExchangeRate(currencyCode, exchangeRate);
    if (rate === null) return;
    try {
      await this.repo.manager.query(
        `UPDATE items SET cost_price = COALESCE(ROUND($1::numeric / CASE
              WHEN $3::uuid IS NULL OR base_uom_id IS NULL OR base_uom_id = $3::uuid THEN 1
              ELSE (SELECT c.conversion_factor FROM uom_conversions c
                     WHERE c.from_uom_id = $3::uuid AND c.to_uom_id = items.base_uom_id AND c.conversion_factor > 0
                     LIMIT 1)
            END, 4), cost_price), updated_at = NOW()
          WHERE id = $2`,
        [Math.round(price * rate * 10000) / 10000, itemId, uomId || null],
      );
    } catch {
      /* cost refresh is best-effort */
    }
  }

  /** Filters shared by the list and its summary. The query must join `supplier` and `warehouse`. */
  private applyListFilters(qb: SelectQueryBuilder<PurchaseOrder>, filter: PurchaseOrderFilterDto, withStage = true): void {
    const { companyId, supplierId, status, origin, search, divisionId, stage, payment, dateFrom, dateTo } = filter;
    for (const date of [dateFrom, dateTo]) {
      if (date && !(/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)))) {
        throw new BadRequestException('Dates must be valid and use the format YYYY-MM-DD.');
      }
    }
    if (stage && !PO_STAGE_STATUSES[stage]) throw new BadRequestException(`Unknown purchase order stage '${stage}'.`);
    if (payment && !['PAID', 'PARTIAL', 'DUE'].includes(payment)) {
      throw new BadRequestException(`Unknown settlement filter '${payment}'.`);
    }

    qb.where('1 = 1');
    if (companyId) qb.andWhere('po.companyId = :companyId', { companyId });
    if (supplierId) qb.andWhere('po.supplierId = :supplierId', { supplierId });
    if (status) qb.andWhere('po.status = :status', { status });
    if (stage && withStage) qb.andWhere('po.status IN (:...stageStatuses)', { stageStatuses: PO_STAGE_STATUSES[stage] });
    if (origin && origin !== 'ALL') qb.andWhere('po.purchaseOrigin = :origin', { origin: origin.toUpperCase() });
    if (search) {
      qb.andWhere('(po.poCode ILIKE :search OR supplier.name ILIKE :search OR supplier.supplierCode ILIKE :search)', { search: `%${search}%` });
    }
    // Older orders have no division of their own, so their warehouse decides.
    // Orders with neither stay visible: hiding them would lose them from every division.
    if (divisionId) {
      qb.andWhere('(COALESCE(po.divisionId, warehouse.divisionId) = :divisionId OR COALESCE(po.divisionId, warehouse.divisionId) IS NULL)', { divisionId });
    }
    if (dateFrom) qb.andWhere('po.orderDate >= :dateFrom', { dateFrom });
    if (dateTo) qb.andWhere('po.orderDate <= :dateTo', { dateTo });
    if (payment === 'PAID') qb.andWhere(`po.totalAmount > 0 AND po.totalAmount - ${PO_PAID_SQL} <= 0.005`);
    if (payment === 'DUE') qb.andWhere(`po.totalAmount - ${PO_PAID_SQL} > 0.005`);
    if (payment === 'PARTIAL') qb.andWhere(`${PO_PAID_SQL} > 0 AND po.totalAmount - ${PO_PAID_SQL} > 0.005`);
    // H5: hide other divisions' POs. Division is optional on a PO, so POs with
    // no division stay visible company-wide. Applied after all other filters.
    applyDivisionScopeFilter(qb, 'po.divisionId', filter.allowedDivisionIds, 'allowedDivisionIds', { includeUnassigned: true });
  }

  /** Stage counts and per-currency totals over every filtered order, not only one page. */
  private async summarizeList(filter: PurchaseOrderFilterDto): Promise<PurchaseOrderListSummary> {
    const base = (withStage: boolean) => {
      const qb = this.repo.createQueryBuilder('po').leftJoin('po.supplier', 'supplier').leftJoin('po.warehouse', 'warehouse');
      this.applyListFilters(qb, filter, withStage);
      return qb;
    };
    const statusRows: Array<{ status: string; count: string }> = await base(false)
      .select('po.status', 'status').addSelect('COUNT(*)', 'count').groupBy('po.status').getRawMany();

    const money = base(true);
    // A cancelled order is no commitment, so it counts only when cancelled orders are what was asked for.
    if (filter.stage !== 'CANCELLED') money.andWhere(`po.status <> 'CANCELLED'`);
    const moneyRows: Array<{ currency: string; orders: string; total: string; paid: string; due: string }> = await money
      .select('po.currencyCode', 'currency')
      .addSelect('COUNT(*)', 'orders')
      .addSelect('COALESCE(SUM(po.totalAmount), 0)', 'total')
      .addSelect(`COALESCE(SUM(${PO_PAID_SQL}), 0)`, 'paid')
      .addSelect(`COALESCE(SUM(GREATEST(po.totalAmount - ${PO_PAID_SQL}, 0)), 0)`, 'due')
      .groupBy('po.currencyCode')
      .getRawMany();

    const stageCounts: Record<string, number> = { ALL: 0, PENDING: 0, PARTIAL: 0, RECEIVED: 0, CANCELLED: 0 };
    for (const row of statusRows) {
      const count = Number(row.count) || 0;
      stageCounts.ALL += count;
      const stage = Object.keys(PO_STAGE_STATUSES).find((key) => PO_STAGE_STATUSES[key].includes(row.status));
      if (stage) stageCounts[stage] += count;
    }
    const byCurrency = new Map<string, PurchaseOrderListSummary['currencies'][number]>();
    for (const row of moneyRows) {
      const currencyCode = normalizeCurrency(row.currency);
      const sum = byCurrency.get(currencyCode) || { currencyCode, orders: 0, total: 0, paid: 0, due: 0 };
      sum.orders += Number(row.orders) || 0;
      sum.total = round2(sum.total + Number(row.total));
      sum.paid = round2(sum.paid + Number(row.paid));
      sum.due = round2(sum.due + Number(row.due));
      byCurrency.set(currencyCode, sum);
    }
    const currencies = [...byCurrency.values()].sort((a, b) =>
      Number(b.currencyCode === BASE_CURRENCY) - Number(a.currencyCode === BASE_CURRENCY) || a.currencyCode.localeCompare(b.currencyCode));
    return { stageCounts, currencies };
  }

  async findAll(filter: PurchaseOrderFilterDto): Promise<{ data: PurchaseOrder[]; total: number; summary?: PurchaseOrderListSummary }> {
    const { page = 1, limit = 20, sortField = 'createdAt', sortOrder = 'DESC' } = filter;
    const qb = this.repo.createQueryBuilder('po')
      .leftJoinAndSelect('po.supplier', 'supplier')
      .leftJoinAndSelect('po.warehouse', 'warehouse')
      // Source PR reference (code + title only) for the list "PR #" badge.
      .leftJoin('po.requisition', 'requisition')
      .addSelect(['requisition.id', 'requisition.requisitionCode', 'requisition.title', 'requisition.status']);
    this.applyListFilters(qb, filter);
    const validSortFields = ['createdAt', 'poCode', 'orderDate', 'expectedDeliveryDate', 'status', 'totalAmount'];
    const field = validSortFields.includes(sortField) ? sortField : 'createdAt';
    const order = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    // Amounts are only comparable inside one currency.
    if (field === 'totalAmount') qb.orderBy('po.currencyCode', 'ASC').addOrderBy('po.totalAmount', order);
    else qb.orderBy(`po.${field}`, order);
    // Equal values must not move between pages.
    qb.addOrderBy('po.id', 'ASC');
    qb.skip((page - 1) * limit).take(limit);
    const [data, total] = await qb.getManyAndCount();

    // Aggregate received-vs-ordered per PO (separate query to avoid a cartesian
    // join inflating the row count) so the UI can show delivery fulfilment.
    const poIds = data.map((po) => po.id);
    if (poIds.length > 0) {
      const agg = await this.lineRepo
        .createQueryBuilder('line')
        .leftJoin('line.uom', 'uom')
        .select('line.poId', 'poId')
        .addSelect('COALESCE(SUM(line.quantity), 0)', 'orderedQty')
        .addSelect('COALESCE(SUM(line.receivedQuantity), 0)', 'receivedQty')
        .addSelect('COUNT(line.id)', 'lineCount')
        .addSelect('MAX(uom.code)', 'uomCode')
        .where('line.poId IN (:...poIds)', { poIds })
        .groupBy('line.poId')
        .getRawMany();
      const map = new Map<string, { orderedQty: number; receivedQty: number; lineCount: number; uomCode: string | null }>();
      for (const row of agg) {
        map.set(row.poId, {
          orderedQty: Number(row.orderedQty),
          receivedQty: Number(row.receivedQty),
          lineCount: Number(row.lineCount || 0),
          uomCode: row.uomCode || null,
        });
      }
      const allLines = await this.lineRepo.find({
        where: { poId: In(poIds) },
        relations: ['item', 'uom'],
        order: { lineNumber: 'ASC' },
      });
      // Real settlement: money actually paid against the PO's supplier invoices.
      const paidRows: Array<{ po_id: string; paid: string }> = await this.repo.manager.query(
        `SELECT po_id, COALESCE(SUM(paid_amount), 0) AS paid
           FROM purchase_invoices
          WHERE po_id = ANY($1::uuid[]) AND status <> 'CANCELLED'
          GROUP BY po_id`,
        [poIds],
      );
      const paidByPo = new Map((paidRows || []).map((r) => [r.po_id, Number(r.paid || 0)]));
      const linesByPo = new Map<string, PurchaseOrderLine[]>();
      for (const l of allLines) {
        const list = linesByPo.get(l.poId) || [];
        list.push(l);
        linesByPo.set(l.poId, list);
      }

      const creatorIds = [...new Set(data.map((po) => po.createdBy).filter(Boolean))];
      const creators: Array<{ id: string; name: string }> = creatorIds.length
        ? await this.repo.manager.query(
            `SELECT id, COALESCE(NULLIF(display_name, ''), username) AS name FROM erp_users WHERE id = ANY($1::uuid[])`,
            [creatorIds],
          )
        : [];
      const creatorById = new Map((creators || []).map((c) => [c.id, c.name]));

      for (const po of data) {
        const a = map.get(po.id) || { orderedQty: 0, receivedQty: 0, lineCount: 0, uomCode: null };
        (po as any).orderedQty = a.orderedQty;
        (po as any).receivedQty = a.receivedQty;
        (po as any).lineCount = a.lineCount;
        (po as any).uomCode = a.uomCode;
        (po as any).paidAmount = paidByPo.get(po.id) || 0;
        po.lines = linesByPo.get(po.id) || [];
        (po as any).createdByName = (po.createdBy && creatorById.get(po.createdBy)) || null;
        // Quantities per unit. `orderedQty` above adds units together, so it is only safe for one-unit orders.
        const byUnit = new Map<string, { uomCode: string; ordered: number; received: number }>();
        for (const l of po.lines) {
          const uomCode = l.uom?.code || '';
          const q = byUnit.get(uomCode) || { uomCode, ordered: 0, received: 0 };
          q.ordered += Number(l.quantity) || 0;
          q.received += Number(l.receivedQuantity) || 0;
          byUnit.set(uomCode, q);
        }
        (po as any).quantities = [...byUnit.values()];
      }
    } else {
      for (const po of data) {
        (po as any).orderedQty = 0;
        (po as any).receivedQty = 0;
        (po as any).lineCount = 0;
        (po as any).uomCode = null;
      }
    }

    if (!filter.includeSummary) return { data, total };
    return { data, total, summary: await this.summarizeList(filter) };
  }

  async findOne(id: string): Promise<PurchaseOrder> {
    const po = await this.repo.findOne({
      where: { id },
      relations: ['supplier', 'quotation', 'requisition', 'warehouse', 'lines', 'lines.item', 'lines.uom', 'lines.warehouse', 'importUpdates'],
    });
    if (!po) throw new NotFoundException(`Purchase order with ID '${id}' not found`);
    return po;
  }

  async getImportUpdates(poId: string): Promise<PurchaseOrderImportUpdate[]> {
    return this.importUpdateRepo.find({
      where: { poId },
      order: { createdAt: 'DESC' },
    });
  }

  async addImportUpdate(
    poId: string,
    dto: AddPoImportUpdateDto,
    user?: { id?: string; name?: string },
  ): Promise<{ po: PurchaseOrder; update: PurchaseOrderImportUpdate }> {
    return this.repo.manager.transaction(async (manager) => {
      const poRepo = manager.getRepository(PurchaseOrder);
      const updRepo = manager.getRepository(PurchaseOrderImportUpdate);

      const po = await poRepo.findOne({ where: { id: poId } });
      if (!po) throw new NotFoundException(`Purchase order with ID '${poId}' not found`);

      let previousDate: string | null = null;
      if (dto.milestoneType === 'PRODUCTION' || dto.milestoneType === 'READY_TO_SHIP') {
        previousDate = po.productionReadyDate || null;
        if (dto.newDate) po.productionReadyDate = dto.newDate;
      } else if (dto.milestoneType === 'ETD') {
        previousDate = po.etdDate || null;
        if (dto.newDate) po.etdDate = dto.newDate;
      } else if (dto.milestoneType === 'ETA') {
        previousDate = po.etaDate || null;
        if (dto.newDate) {
          if (po.etaDate && dto.newDate !== po.etaDate) {
            po.etaRevisionCount = (po.etaRevisionCount || 0) + 1;
          }
          po.etaDate = dto.newDate;
          po.expectedDeliveryDate = dto.newDate;
        }
      }

      if (dto.stage) po.importStage = dto.stage;
      if (dto.vesselName !== undefined && dto.vesselName !== '') po.vesselName = dto.vesselName;
      if (dto.blAwbNumber !== undefined && dto.blAwbNumber !== '') po.blAwbNumber = dto.blAwbNumber;
      if (dto.containerNumber !== undefined && dto.containerNumber !== '') po.containerNumber = dto.containerNumber;
      if (dto.lcTtNumber !== undefined && dto.lcTtNumber !== '') po.lcTtNumber = dto.lcTtNumber;
      if (dto.fileNumber !== undefined && dto.fileNumber !== '') po.lcTtNumber = dto.fileNumber;
      po.purchaseOrigin = 'IMPORT';
      po.updatedBy = user?.id || null;
      await poRepo.save(po);

      const existingCount = await updRepo.count({
        where: { poId, milestoneType: dto.milestoneType },
      });

      const update = updRepo.create({
        companyId: po.companyId,
        poId: po.id,
        milestoneType: dto.milestoneType,
        stage: dto.stage || po.importStage || null,
        previousDate,
        newDate: dto.newDate || null,
        locationPort: dto.locationPort || null,
        vesselName: dto.vesselName || po.vesselName || null,
        blAwbNumber: dto.blAwbNumber || po.blAwbNumber || null,
        remarks: dto.remarks || null,
        revisionNumber: existingCount + 1,
        updatedBy: user?.id || null,
        updatedByName: user?.name || null,
      });
      const savedUpdate = await updRepo.save(update);
      return { po, update: savedUpdate };
    });
  }

  async submit(id: string, userId?: string): Promise<PurchaseOrder> {
    const po = await this.findOne(id);
    if (po.status !== 'DRAFT') throw new BadRequestException('Can only submit POs in DRAFT status');
    po.status = 'SUBMITTED';
    po.updatedBy = userId || null;
    return this.repo.save(po);
  }

  async approve(id: string, userId?: string): Promise<PurchaseOrder> {
    const po = await this.findOne(id);
    if (po.status !== 'SUBMITTED' && po.status !== 'DRAFT') {
      throw new BadRequestException('Can only approve POs in DRAFT or SUBMITTED status');
    }
    if (!isBaseCurrency(po.currencyCode) && resolveExchangeRate(po.currencyCode, po.exchangeRate) === null) {
      throw new BadRequestException(
        `Purchase order ${po.poCode} is in ${normalizeCurrency(po.currencyCode)}. Enter the exchange rate to ${BASE_CURRENCY} before approving it.`,
      );
    }
    po.status = 'APPROVED';
    po.approvedBy = userId || null;
    po.approvedAt = new Date();
    // Import shipment tracking starts only once the PO is approved/placed.
    if (String(po.purchaseOrigin || '').toUpperCase() === 'IMPORT' && !po.importStage) {
      po.importStage = 'ORDER_PLACED';
    }
    po.updatedBy = userId || null;
    const saved = await this.repo.save(po);
    await this.closeSuperseded(saved, userId);
    return saved;
  }

  /**
   * Cancel a purchase order.
   *  - Regular users: DRAFT / SUBMITTED / APPROVED orders with nothing received,
   *    invoiced or returned.
   *  - Administrators: any order. When goods receipts, invoices or returns
   *    exist the cancellation must be forced; it then reverses, in ONE atomic
   *    transaction, every posted invoice (and its payments), every completed
   *    return and every posted goods receipt (stock, PO totals and GL), and
   *    cancels the unposted ones. Raw-material receipts are store documents
   *    and must be removed in the Store module first.
   */
  async cancel(
    id: string,
    reason: string,
    userId?: string,
    ctx?: ProcurementActorContext,
    opts?: { force?: boolean },
  ): Promise<PurchaseOrder> {
    const po = await this.findOne(id);
    const previousStatus = po.status;
    if (po.status === 'CANCELLED') throw new BadRequestException('Purchase order is already cancelled');
    await assertDocumentEditable(this.repo.manager, {
      companyId: po.companyId,
      documentLabel: `Purchase order ${po.poCode}`,
      documentDate: po.orderDate || po.createdAt,
      isDraft: String(po.status || '').toUpperCase() === 'DRAFT',
      isAdmin: true,
      action: 'cancelled',
    });
    const ds = await this.downstream(id);
    const received = (po.lines || []).some((l) => Number(l.receivedQuantity || 0) > 0);
    const hasDownstream = ds.activeGrns.length + ds.activeInvoices.length + ds.activeReturns.length + ds.rmReceipts.length > 0;
    const regularAllowed = ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(po.status) && !received && !hasDownstream;
    if (!regularAllowed) {
      assertAdmin(ctx, 'This purchase order has receipts, invoices or is closed. Only an Administrator can cancel it.');
      if (ds.rmReceipts.length) {
        throw new BadRequestException(
          `Purchase order ${po.poCode} has raw material receipts (${ds.rmReceipts.map((r) => r.code).join(', ')}). Remove them in the Store module before cancelling the order.`,
        );
      }
      if (hasDownstream && !opts?.force) {
        const docs = [...ds.activeInvoices, ...ds.activeReturns, ...ds.activeGrns].map((d) => d.code);
        throw new BadRequestException(
          `Purchase order ${po.poCode} has linked documents (${docs.join(', ')}). Confirm a forced cancellation to reverse them.`,
        );
      }
    }

    const reversed: string[] = [];
    await this.repo.manager.transaction(async (manager) => {
      if (hasDownstream) {
        if (!this.invoiceService || !this.grnService || !this.returnService) {
          throw new BadRequestException('Reversal services are unavailable; the purchase order cannot be force-cancelled.');
        }
        const adminCtx = { ...ctx, isAdmin: true };
        for (const inv of ds.activeInvoices) {
          await this.invoiceService.cancel(inv.id, po.companyId, userId, adminCtx, { force: true, reason: `PO ${po.poCode} cancelled` }, manager);
          reversed.push(inv.code);
        }
        for (const ret of ds.activeReturns) {
          await this.returnService.cancel(ret.id, userId, adminCtx, { reason: `PO ${po.poCode} cancelled` }, manager);
          reversed.push(ret.code);
        }
        for (const grn of ds.activeGrns) {
          await this.grnService.cancel(grn.id, userId, po.companyId, adminCtx, manager);
          reversed.push(grn.code);
        }
      }
      await manager.getRepository(PurchaseOrder).update(id, {
        status: 'CANCELLED',
        cancelledBy: userId || null,
        cancelledAt: new Date(),
        cancellationReason: reason || null,
        updatedBy: userId || null,
      } as any);
      if (!regularAllowed) {
        await auditAdminOverride(manager, ctx, {
          action: 'ADMIN_OVERRIDE_CANCEL',
          targetType: 'PURCHASE_ORDER',
          targetId: po.id,
          targetName: po.poCode,
          previousStatus,
          details:
            `Administrator cancelled purchase order ${po.poCode}` +
            `${reversed.length ? `; reversed ${reversed.join(', ')}` : ''}.${reason ? ` Reason: ${reason}` : ''}`,
        });
      }
    });
    return this.findOne(id);
  }

  /**
   * Administrator: reopen a purchase order.
   *  - CANCELLED / SUBMITTED / APPROVED with nothing received -> DRAFT (needs re-approval)
   *  - CLOSED / FULLY_INVOICED -> back to its receipt status
   */
  async reopen(id: string, ctx: ProcurementActorContext, reason?: string): Promise<PurchaseOrder> {
    assertAdmin(ctx, 'Only an Administrator can reopen a purchase order.');
    const po = await this.findOne(id);
    const previousStatus = po.status;
    const lines = po.lines || [];
    const anyReceived = lines.some((l) => Number(l.receivedQuantity || 0) > 0.000001);
    const allReceived = lines.length > 0 && lines.every((l) => Number(l.receivedQuantity || 0) >= Number(l.quantity || 0) - 0.000001);
    let next: string;
    if (['CANCELLED', 'SUBMITTED', 'APPROVED'].includes(po.status)) {
      if (anyReceived) {
        throw new BadRequestException(`Purchase order ${po.poCode} has goods received and cannot return to DRAFT.`);
      }
      next = 'DRAFT';
    } else if (['CLOSED', 'FULLY_INVOICED'].includes(po.status)) {
      next = derivePoReceiptStatus('APPROVED', po.approvedAt, anyReceived, allReceived);
    } else {
      throw new BadRequestException(`A purchase order in ${po.status} status does not need reopening.`);
    }
    const patch: any = { status: next, updatedBy: ctx.userId || null };
    if (next === 'DRAFT') {
      Object.assign(patch, { approvedBy: null, approvedAt: null, cancelledBy: null, cancelledAt: null, cancellationReason: null });
    }
    await this.repo.manager.transaction(async (manager) => {
      await manager.getRepository(PurchaseOrder).update(id, patch);
      await auditAdminOverride(manager, ctx, {
        action: 'ADMIN_OVERRIDE_REOPEN', targetType: 'PURCHASE_ORDER', targetId: po.id, targetName: po.poCode,
        previousStatus, details: `Administrator reopened purchase order ${po.poCode} as ${next}.${reason ? ` Reason: ${reason}` : ''}`,
      });
    });
    return this.findOne(id);
  }

  async close(id: string, userId?: string): Promise<PurchaseOrder> {
    const po = await this.findOne(id);
    if (po.status !== 'FULLY_RECEIVED' && po.status !== 'FULLY_INVOICED') {
      throw new BadRequestException('Can only close POs that are fully received or invoiced');
    }
    po.status = 'CLOSED';
    po.updatedBy = userId || null;
    const { lines: _lines, ...header } = po as any;
    await this.repo.save(header);
    return this.findOne(id);
  }

  async addLine(poId: string, dto: any): Promise<PurchaseOrderLine> {
    const po = await this.findOne(poId);
    if (po.status !== 'DRAFT') throw new BadRequestException('Can only add lines to POs in DRAFT status');
    const line = this.lineRepo.create({
      poId,
      ...dto,
      totalPrice: dto.quantity * dto.unitPrice * (1 - (dto.discountPercent || 0) / 100),
    });
    return this.lineRepo.save(line) as unknown as Promise<PurchaseOrderLine>;
  }

  async removeLine(poId: string, lineId: string): Promise<void> {
    const po = await this.findOne(poId);
    if (po.status !== 'DRAFT') throw new BadRequestException('Can only remove lines from POs in DRAFT status');
    const line = await this.lineRepo.findOne({ where: { id: lineId, poId } });
    if (!line) throw new NotFoundException(`Line with ID '${lineId}' not found`);
    await this.lineRepo.remove(line);
  }

  /**
   * Delete a purchase order. Regular users: DRAFT / CANCELLED orders.
   * Administrators: any status. Never while goods receipts, invoices, returns
   * or raw-material receipts reference it - cancel / remove those first.
   */
  async remove(id: string, ctx?: ProcurementActorContext) {
    const po = await this.findOne(id);
    const ds = await this.downstream(id);
    const refs = [...ds.grns, ...ds.invoices, ...ds.returns, ...ds.rmReceipts].map((d) => d.code);
    if (refs.length) {
      throw new BadRequestException(
        `Purchase order ${po.poCode} is referenced by ${refs.join(', ')}. Cancel the order instead, or delete those documents first.`,
      );
    }
    const override = !['DRAFT', 'CANCELLED'].includes(po.status);
    if (override) assertAdmin(ctx, 'Only DRAFT or CANCELLED purchase orders can be deleted. Ask an Administrator.');
    await this.repo.manager.transaction(async (manager) => {
      for (const sql of [
        `UPDATE store_replenishments SET po_id = NULL WHERE po_id = $1`,
        `UPDATE material_requests SET po_id = NULL WHERE po_id = $1`,
      ]) {
        try {
          await manager.query(`SAVEPOINT po_unlink`);
          await manager.query(sql, [id]);
          await manager.query(`RELEASE SAVEPOINT po_unlink`);
        } catch {
          await manager.query(`ROLLBACK TO SAVEPOINT po_unlink`);
        }
      }
      await manager.getRepository(PurchaseOrderLine).delete({ poId: id });
      await manager.getRepository(PurchaseOrder).delete({ id });
      if (override) {
        await auditAdminOverride(manager, ctx, {
          action: 'ADMIN_OVERRIDE_DELETE', targetType: 'PURCHASE_ORDER', targetId: po.id, targetName: po.poCode,
          previousStatus: po.status, details: `Administrator deleted purchase order ${po.poCode} (${po.status}).`,
        });
      }
    });
    return { id: po.id, poCode: po.poCode, status: po.status };
  }

  /** Last order rate per item in PKR. Foreign orders without an exchange rate are skipped. */
  async getLatestItemRates(): Promise<Record<string, { lastPrice: number; orderDate?: string; poCode?: string }>> {
    const lines = await this.lineRepo.query(`
      SELECT DISTINCT ON (pol.item_id) pol.item_id, po.order_date, po.po_code,
        ROUND(pol.unit_price * CASE WHEN COALESCE(NULLIF(UPPER(po.currency_code), ''), 'PKR') = 'PKR' THEN 1 ELSE po.exchange_rate END, 4) AS unit_price
      FROM purchase_order_lines pol
      JOIN purchase_orders po ON po.id = pol.po_id
      WHERE pol.unit_price > 0
        AND (COALESCE(NULLIF(UPPER(po.currency_code), ''), 'PKR') = 'PKR' OR po.exchange_rate > 0)
      ORDER BY pol.item_id, po.order_date DESC, pol.created_at DESC
    `);
    const result: Record<string, { lastPrice: number; orderDate?: string; poCode?: string }> = {};
    if (Array.isArray(lines)) {
      for (const row of lines) {
        result[row.item_id] = {
          lastPrice: Number(row.unit_price) || 0,
          orderDate: row.order_date,
          poCode: row.po_code,
        };
      }
    }
    return result;
  }
}
