import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  OnModuleInit,
  Optional,
  Inject,
  forwardRef,
} from '@nestjs/common';
import {
  extractAuditActor,
  isAdministratorRequest,
  isSuperAdministratorRequest,
  recordAdminOverrideAudit,
  describeLineChanges,
} from '../../../common/utils/admin-override.util';
import { ProductionEntryService } from '../../production/services/production-entry.service';
import { SalesAnalyticsService } from './sales-analytics.service';
import { packingStyleKey } from './fgr-available.util';
import { normalizePackingStyle } from '../../../common/packing-style.util';
import {
  PackingGateLine,
  PackingShortfall,
  SocItemPackingPosition,
  MIN_OVERRIDE_REASON_LENGTH,
  SOC_PACKING_SHORTFALL,
  deliveryLineSocTag,
  findPackingShortfalls,
  isLooseNippleItem,
  normalizeSoc,
  positionFrom,
  socItemKey,
  toGrs,
} from './sales-delivery-packing-gate';
import {
  PackedBatchLine,
  SocPackedBatch,
  deliveryLineBatchKey,
  findPackedBatchIssues,
  loadSocPackedBatches,
} from './soc-packed-batches.util';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { StockLedger } from '../../inventory/entities/stock-ledger.entity';
import {
  SalesDelivery,
  SalesDeliveryLine,
  SalesCustomer,
  SalesOrder,
  SalesOrderItem,
  SalesInvoice,
  SalesInvoiceLine,
} from '../entities';
import { Customer } from '../../customer/entities/customer.entity';
import { Item, Uom, UomConversion } from '../../item/entities';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import {
  applyDivisionScopeFilter,
  assertDivisionInScope,
  DivisionAccess,
  isUnrestricted,
  toDivisionList,
} from '../../../common/division-scope.util';
import {
  computeDeliveryInvoiceTotalsAndLines,
  ensureSalesInvoiceSchema,
  generateNextSalesInvoiceNo,
  resolvePaymentTermsAndDueDate,
} from './sales-invoice.util';
import { customerNameMatchKeys } from './customer-match.util';
import { CustomerCreditService, decideCreditBlock } from './customer-credit.service';
import {
  SOC_OVER_DISPATCH,
  SocOverDispatch,
  findSocOverDispatch,
  findUnpostedDispatchIds,
  inspectDeliveryStock,
  isDispatchedDnStatus,
  recomputeSocFulfilment,
  resolveAffectedOrderIds,
} from './soc-fulfilment.util';
import { documentNumberSqlPattern, documentNumberStem, formatDocumentNumber, loadDocumentNumberRule } from '../../../common/utils/document-number.util';

/** Error code returned when a delivery would take finished-goods stock below zero. */
export const INSUFFICIENT_FG_STOCK = 'INSUFFICIENT_FG_STOCK';

const isUuid = (val?: string | null): boolean =>
  typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

@Injectable()
export class SalesDeliveryService implements OnModuleInit {
  private readonly logger = new Logger(SalesDeliveryService.name);

  constructor(
    @InjectRepository(SalesDelivery)
    private readonly repo: Repository<SalesDelivery>,
    @InjectRepository(SalesDeliveryLine)
    private readonly lineRepo: Repository<SalesDeliveryLine>,
    @InjectRepository(SalesCustomer)
    private readonly customerRepo: Repository<SalesCustomer>,
    @InjectRepository(SalesOrder)
    private readonly orderRepo: Repository<SalesOrder>,
    @InjectRepository(SalesOrderItem)
    private readonly orderItemRepo: Repository<SalesOrderItem>,
    @InjectRepository(SalesInvoice)
    private readonly invoiceRepo: Repository<SalesInvoice>,
    @InjectRepository(Item)
    private readonly itemRepo: Repository<Item>,
    @InjectRepository(Uom)
    private readonly uomRepo: Repository<Uom>,
    @InjectRepository(UomConversion)
    _uomConversionRepo: Repository<UomConversion>,
    private readonly balanceService: InventoryBalanceService,
    private readonly ledgerService: StockLedgerService,
    @Optional()
    @InjectRepository(SalesInvoiceLine)
    private readonly invoiceLineRepo?: Repository<SalesInvoiceLine>,
    @Optional()
    @InjectRepository(Customer)
    private readonly customerMasterRepo?: Repository<Customer>,
    @Optional()
    private readonly customerCreditService?: CustomerCreditService,
    // SOC Packing Checkpoint: packed quantities from Daily Packing Entry.
    @Optional()
    @Inject(forwardRef(() => ProductionEntryService))
    private readonly productionEntryService?: ProductionEntryService,
    // Packing Style per line: ready styles of a SOC item from FGR Available.
    @Optional()
    @Inject(forwardRef(() => SalesAnalyticsService))
    private readonly analyticsService?: SalesAnalyticsService,
  ) {}

  async onModuleInit() {
    try {
      await this.repo.manager.query(
        `ALTER TABLE erp_sales.sales_deliveries ADD COLUMN IF NOT EXISTS gate_pass_number VARCHAR(60) NULL`,
      );
    } catch (err: any) {
      this.logger.warn(`Could not auto-verify gate_pass_number column: ${err?.message || err}`);
    }
    await ensureSalesInvoiceSchema(this.repo.manager, this.logger);
  }

  /**
   * Computes the next sequential Gate Pass Book serial number from the last recorded value.
   * Examples: "GP-1045" -> "GP-1046", "1045" -> "1046", "0045" -> "0046", null -> "GP-0001".
   */
  computeNextGatePassNumber(lastValue?: string | null): string {
    const trimmed = String(lastValue || '').trim();
    if (!trimmed) return 'GP-0001';
    const match = trimmed.match(/^(.*?)(\d+)([^0-9]*)$/);
    if (!match) return `${trimmed}-1`;
    const [, prefix, digits, suffix] = match;
    const nextInt = parseInt(digits, 10) + 1;
    const padded = String(nextInt).padStart(digits.length, '0');
    return `${prefix}${padded}${suffix}`;
  }

  async getNextGatePassNumber(companyId?: string): Promise<{ lastGatePassNumber: string | null; nextGatePassNumber: string }> {
    try {
      const params: any[] = [];
      let where = `WHERE gate_pass_number IS NOT NULL AND TRIM(gate_pass_number) <> '' AND deleted_at IS NULL`;
      if (companyId) {
        params.push(companyId);
        where += ` AND company_id = $1`;
      }
      const rows = await this.repo.manager.query(
        `SELECT gate_pass_number
         FROM erp_sales.sales_deliveries
         ${where}
         ORDER BY created_at DESC, updated_at DESC
         LIMIT 1`,
        params,
      );
      const lastGatePassNumber = rows?.[0]?.gate_pass_number ? String(rows[0].gate_pass_number).trim() : null;
      return {
        lastGatePassNumber,
        nextGatePassNumber: this.computeNextGatePassNumber(lastGatePassNumber),
      };
    } catch (err: any) {
      this.logger.warn(`Failed to compute next gate pass number: ${err?.message || err}`);
      return { lastGatePassNumber: null, nextGatePassNumber: 'GP-0001' };
    }
  }

  /**
   * SOC Packing Checkpoint: packed, already dispatched and available GRS per
   * SOC and item, for packing-governed items (see sales-delivery-packing-gate.ts).
   * Keyed `socItemKey(soc, itemId)`; also returned per SOC -> item id / item code
   * for the Sales Delivery form. `excludeDeliveryId` leaves that delivery's own
   * lines out of "Already Dispatched".
   */
  async getSocPackingAvailability(
    companyId: string,
    socNos: string[],
    opts: { excludeDeliveryId?: string; itemIds?: string[]; manager?: EntityManager } = {},
  ): Promise<{
    positions: Map<string, SocItemPackingPosition>;
    gatedItemIds: Set<string>;
    bySoc: Record<string, Record<string, SocItemPackingPosition & { gated: boolean }>>;
    enabled: boolean;
  }> {
    const socs = Array.from(new Set(socNos.map((s) => String(s || '').trim()).filter(Boolean))).slice(0, 300);
    const positions = new Map<string, SocItemPackingPosition>();
    const gatedItemIds = new Set<string>();
    const bySoc: Record<string, Record<string, SocItemPackingPosition & { gated: boolean }>> = {};
    if (!this.productionEntryService) {
      this.logger.warn('SOC packing checkpoint skipped: ProductionEntryService is not available');
      return { positions, gatedItemIds, bySoc, enabled: false };
    }
    if (socs.length === 0) return { positions, gatedItemIds, bySoc, enabled: true };

    const packed = await this.productionEntryService.findPackingSocSummaries(companyId, socs);
    const normalizedWanted = new Map(socs.map((s) => [normalizeSoc(s), s] as [string, string]));

    // Already dispatched: confirmed / shipped / delivered lines of these SOCs.
    // H2: SOC numbers are matched normalised (SOC-2026-5810 === SOC-2026-05810):
    // the header SOC by its normalised number, tagged lines by the numeric
    // suffix without leading zeros, then filtered exactly by normalizeSoc below.
    const normalizedSocs = Array.from(normalizedWanted.keys());
    const likes = Array.from(
      new Set(
        socs
          .map((s) => (s.match(/0*(\d+)\s*$/) || [])[1])
          .filter((d): d is string => Boolean(d))
          .map((d) => `%${d}%`),
      ),
    );
    const params: any[] = [companyId, normalizedSocs, likes];
    let exclude = '';
    if (opts.excludeDeliveryId && isUuid(opts.excludeDeliveryId)) {
      params.push(opts.excludeDeliveryId);
      exclude = ` AND sd.id <> $${params.length}::uuid`;
    }
    const manager = opts.manager || this.repo.manager;
    const dispatchedRows: any[] = await manager.query(
      `SELECT sd.id AS delivery_id, sd.status, so.order_number AS header_soc, sdl.item_id, sdl.description, sdl.quantity::float AS qty,
              u.code AS uom_code, i.packaging_size::float AS pkg_size
         FROM erp_sales.sales_delivery_lines sdl
         JOIN erp_sales.sales_deliveries sd ON sd.id = sdl.delivery_id
         LEFT JOIN erp_sales.sales_orders so ON so.id = sd.sales_order_id
         LEFT JOIN public.uoms u ON u.id = sdl.uom_id
         LEFT JOIN public.items i ON i.id = sdl.item_id
        WHERE sd.company_id = $1 AND sd.deleted_at IS NULL
          AND sd.status IN ('CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED')
          AND (regexp_replace(UPPER(REPLACE(COALESCE(so.order_number, ''), ' ', '')), '-0+([0-9])', '-\\1', 'g') = ANY($2::text[])
               OR sdl.description ILIKE ANY($3::text[]))${exclude}`,
      params,
    );
    const unposted = await findUnpostedDispatchIds(manager, dispatchedRows.map((r) => ({
      id: r.delivery_id, status: r.status,
    })));
    const dispatched = new Map<string, number>();
    for (const r of dispatchedRows) {
      if (unposted.has(r.delivery_id)) continue;
      const soc = deliveryLineSocTag(r.description) || r.header_soc;
      if (!soc || !r.item_id || !normalizedWanted.has(normalizeSoc(soc))) continue;
      const grs = toGrs(r.qty, r.uom_code || 'GRS', r.pkg_size);
      if (grs === null) continue;
      const key = socItemKey(soc, r.item_id);
      dispatched.set(key, (dispatched.get(key) || 0) + grs);
    }

    // Packing-governed items: finished goods with Daily Packing Entry (HAND-PACK) history.
    const itemIds = new Set<string>(opts.itemIds || []);
    Object.values(packed).forEach((byItem) => Object.keys(byItem).forEach((k) => isUuid(k) && itemIds.add(k)));
    dispatched.forEach((_v, key) => itemIds.add(key.split('__')[1]));
    if (itemIds.size > 0) {
      const rows: any[] = await this.repo.manager.query(
        `SELECT i.id, i.item_code, i.name,
                EXISTS (SELECT 1 FROM production_entries pe
                         WHERE pe.company_id = $1 AND pe.item_id = i.id AND pe.machine_no ILIKE 'HAND-PACK%') AS packed_item
           FROM public.items i WHERE i.id = ANY($2::uuid[])`,
        [companyId, Array.from(itemIds)],
      );
      rows.forEach((r) => {
        if (r.packed_item && !isLooseNippleItem(r.item_code, r.name)) gatedItemIds.add(String(r.id));
      });
      const codeById = new Map(rows.map((r) => [String(r.id), String(r.item_code || '')] as [string, string]));
      for (const soc of socs) {
        const stats = packed[soc] || {};
        for (const itemId of Array.from(itemIds)) {
          const code = codeById.get(itemId) || '';
          const packedGrs = Number((stats[itemId] || (code ? stats[code] : undefined))?.packedGross) || 0;
          const pos = positionFrom(packedGrs, dispatched.get(socItemKey(soc, itemId)) || 0);
          positions.set(socItemKey(soc, itemId), pos);
          if (packedGrs > 0 || pos.dispatchedGrs > 0 || (opts.itemIds || []).includes(itemId)) {
            const entry = { ...pos, gated: gatedItemIds.has(itemId) };
            const forSoc = bySoc[soc] || (bySoc[soc] = {});
            forSoc[itemId] = entry;
            if (code) forSoc[code] = entry;
          }
        }
      }
    }
    return { positions, gatedItemIds, bySoc, enabled: true };
  }

  /**
   * Hard gate: blocks a delivery whose SOC lines request more than the SOC's
   * available packed balance. Only a Super Administrator who sends
   * `packingOverride: true` with a reason may bypass it (the caller then records
   * ADMIN_OVERRIDE_DISPATCH). Returns the shortfalls that were overridden.
   */
  async assertSocPackingCheckpoint(params: {
    companyId: string;
    lines: Array<{ lineNumber?: number; itemId?: string | null; uomId?: string | null; quantity?: any; description?: string | null }>;
    headerSalesOrderId?: string | null;
    excludeDeliveryId?: string;
    packingOverride?: boolean;
    packingOverrideReason?: string;
    req?: any;
    /** Transaction manager of the caller (DN confirm), so the check reads under its locks. */
    manager?: EntityManager;
  }): Promise<{ overridden: PackingShortfall[] }> {
    if (!this.productionEntryService) return { overridden: [] };
    const lines = (params.lines || []).filter((l) => isUuid(l.itemId || undefined) && Number(l.quantity) > 0);
    if (lines.length === 0) return { overridden: [] };

    let headerSoc = '';
    if (isUuid(params.headerSalesOrderId || undefined)) {
      const order = await this.orderRepo.findOne({ where: { id: params.headerSalesOrderId as string, companyId: params.companyId } });
      headerSoc = String(order?.orderNumber || '');
    }
    const itemIds = Array.from(new Set(lines.map((l) => String(l.itemId))));
    const uomIds = Array.from(new Set(lines.map((l) => l.uomId).filter((u): u is string => isUuid(u || undefined))));
    const [items, uoms] = await Promise.all([
      this.itemRepo.find({ where: itemIds.map((id) => ({ id })) as any, relations: ['salesUom', 'baseUom'] }),
      uomIds.length ? this.uomRepo.find({ where: uomIds.map((id) => ({ id })) as any }) : Promise.resolve([] as Uom[]),
    ]);
    const itemById = new Map((items || []).map((i: any) => [String(i.id), i]));
    const uomCodeById = new Map((uoms || []).map((u: any) => [String(u.id), String(u.code || '')]));

    const gateLines: PackingGateLine[] = [];
    for (const l of lines) {
      const soc = deliveryLineSocTag(l.description) || headerSoc;
      if (!soc) continue;
      const item: any = itemById.get(String(l.itemId));
      const unit = (l.uomId && uomCodeById.get(String(l.uomId))) || item?.salesUom?.code || item?.baseUom?.code || 'GRS';
      const grs = toGrs(l.quantity, unit, item?.packagingSize);
      if (grs === null) continue;
      gateLines.push({ lineNumber: l.lineNumber, socNo: soc, itemId: String(l.itemId), itemCode: String(item?.itemCode || l.itemId), requestedGrs: grs });
    }
    if (gateLines.length === 0) return { overridden: [] };

    const availability = await this.getSocPackingAvailability(
      params.companyId,
      gateLines.map((l) => l.socNo),
      { excludeDeliveryId: params.excludeDeliveryId, itemIds, manager: params.manager },
    );
    if (!availability.enabled) return { overridden: [] };
    const shortfalls = findPackingShortfalls(
      gateLines.filter((l) => availability.gatedItemIds.has(l.itemId)),
      (soc, itemId) => availability.positions.get(socItemKey(soc, itemId)) || positionFrom(0, 0),
    );
    if (shortfalls.length === 0) return { overridden: [] };

    if (params.packingOverride === true) {
      const isSuperAdmin = await isSuperAdministratorRequest(params.req, this.repo.manager);
      if (!isSuperAdmin) {
        throw new ForbiddenException('Only a Super Administrator can override the SOC packing check.');
      }
      const reason = String(params.packingOverrideReason || '').trim();
      if (reason.length < MIN_OVERRIDE_REASON_LENGTH) {
        throw new BadRequestException(
          `An emergency override reason of at least ${MIN_OVERRIDE_REASON_LENGTH} characters is required to bypass the SOC packing check.`,
        );
      }
      return { overridden: shortfalls };
    }

    throw new BadRequestException({
      code: SOC_PACKING_SHORTFALL,
      message: shortfalls.map((s) => s.message).join(' '),
      shortfalls: shortfalls.map(({ message, ...s }) => ({ ...s, message })),
    });
  }

  /**
   * Ready packing styles (FGR Available) of a SOC item for the Delivery Note
   * line: style, ready cartons and ready quantity in the item's sales unit.
   * The SOC is given by Sales Order id or SOC number.
   */
  async getPackingStyleOptions(
    companyId: string,
    params: { socId?: string; socNo?: string; itemId?: string; excludeDeliveryId?: string },
  ): Promise<{ socNo: string | null; styles: Array<{ packingStyle: string; readyCartons: number; readyQty: number; uom: string }> }> {
    if (!this.analyticsService || !isUuid(params.itemId)) return { socNo: null, styles: [] };
    let socNo = String(params.socNo || '').trim();
    if (!socNo && isUuid(params.socId)) {
      const order = await this.orderRepo.findOne({ where: { id: params.socId as string, companyId } });
      socNo = String(order?.orderNumber || '');
    }
    if (!socNo) return { socNo: null, styles: [] };
    const styles = await this.analyticsService.getSocItemPackingStyles(companyId, socNo, params.itemId as string, {
      excludeDeliveryId: params.excludeDeliveryId,
    });
    return { socNo, styles: styles.sort((a, b) => b.readyCartons - a.readyCartons || a.packingStyle.localeCompare(b.packingStyle)) };
  }

  /** Packed batches of the selected SOCs: packing mode, cartons, dispatched and remaining (read only). */
  async getSocPackedBatches(
    companyId: string,
    socNos: string[],
    opts: { excludeDeliveryId?: string; allowedDivisionIds?: DivisionAccess } = {},
  ): Promise<SocPackedBatch[]> {
    return loadSocPackedBatches(this.repo.manager, companyId, socNos, {
      excludeDeliveryId: isUuid(opts.excludeDeliveryId) ? opts.excludeDeliveryId : undefined,
      allowedDivisionIds: isUnrestricted(opts.allowedDivisionIds) ? undefined : toDivisionList(opts.allowedDivisionIds).map(String),
    });
  }

  /**
   * Packed batch check for Delivery Note lines (save and confirm), before the
   * packing style check: a named batch must belong to the line's SOC and item,
   * have its nipples, and still hold the quantity; a SOC item ready in two or
   * more packing modes must name its batch, so outer-only and inner-only
   * cartons are never mixed. The line takes the batch's packing style. When a
   * Super Administrator has overridden the SOC packing shortfall (audited), the
   * quantity and "must name" rules are lifted too.
   */
  async assertPackedBatchLines(params: {
    companyId: string;
    lines: Array<{ lineNumber?: number; itemId?: string | null; uomId?: string | null; quantity?: any; description?: string | null; packingStyle?: string | null }>;
    headerSalesOrderId?: string | null;
    excludeDeliveryId?: string;
    packingOverride?: boolean;
    req?: any;
    manager?: EntityManager;
  }): Promise<void> {
    const manager: any = params.manager || this.repo.manager;
    if (typeof manager?.query !== 'function') return;
    const active = (params.lines || [])
      .map((line, i) => ({ line, lineNumber: line.lineNumber || i + 1 }))
      .filter(({ line }) => isUuid(line.itemId || undefined) && Number(line.quantity) > 0);
    if (active.length === 0) return;

    let headerSoc = '';
    if (isUuid(params.headerSalesOrderId || undefined)) {
      const order = await this.orderRepo.findOne({ where: { id: params.headerSalesOrderId as string, companyId: params.companyId } });
      headerSoc = String(order?.orderNumber || '');
    }
    const socOf = (l: { description?: string | null }) => deliveryLineSocTag(l.description) || headerSoc;
    const batches = await loadSocPackedBatches(manager, params.companyId, active.map(({ line }) => socOf(line)), {
      excludeDeliveryId: params.excludeDeliveryId,
    });
    const packedItems = new Set(batches.map((b) => b.itemId));
    const checked = active.filter(({ line }) => packedItems.has(String(line.itemId)) || deliveryLineBatchKey(line.description));
    if (checked.length === 0) return;

    const uomIds = Array.from(new Set(checked.map(({ line }) => line.uomId).filter((u): u is string => isUuid(u || undefined))));
    const itemIds = Array.from(new Set(checked.map(({ line }) => String(line.itemId))));
    const [items, uoms] = await Promise.all([
      this.itemRepo.find({ where: itemIds.map((id) => ({ id })) as any, relations: ['salesUom', 'baseUom'] }),
      uomIds.length ? this.uomRepo.find({ where: uomIds.map((id) => ({ id })) as any }) : Promise.resolve([] as Uom[]),
    ]);
    const itemById = new Map((items || []).map((i: any) => [String(i.id), i]));
    const uomCodeById = new Map((uoms || []).map((u: any) => [String(u.id), String(u.code || '')]));

    const batchLines: PackedBatchLine[] = [];
    checked.forEach(({ line, lineNumber }) => {
      const item: any = itemById.get(String(line.itemId));
      const unit = (line.uomId && uomCodeById.get(String(line.uomId))) || item?.salesUom?.code || item?.baseUom?.code || 'GRS';
      const grs = toGrs(line.quantity, unit, item?.packagingSize);
      const socNo = socOf(line);
      if (grs === null || !socNo) return;
      batchLines.push({
        lineNumber, socNo, grs,
        itemId: String(line.itemId),
        itemCode: String(item?.itemCode || line.itemId),
        batchKey: deliveryLineBatchKey(line.description),
      });
    });
    const { blocking, overridable } = findPackedBatchIssues(batchLines, batches);
    const lifted = overridable.length > 0 && params.packingOverride === true
      && (await isSuperAdministratorRequest(params.req, this.repo.manager));
    const errors = lifted ? blocking : [...blocking, ...overridable];
    if (errors.length > 0) {
      throw new BadRequestException({ code: 'PACKED_BATCH_REQUIRED', message: errors.join(' ') });
    }
    const batchByKey = new Map(batches.map((b) => [b.key, b]));
    checked.forEach(({ line }) => {
      const batch = batchByKey.get(deliveryLineBatchKey(line.description));
      if (batch) line.packingStyle = batch.packingStyle;
    });
  }

  /**
   * Packing Style check for Delivery Note lines (save and confirm). For each
   * SOC item with ready stock in FGR Available:
   *   - one ready style: a line without a style gets it;
   *   - two or more: every line must name one;
   *   - the named style must have ready stock, and the lines of one SOC item
   *     and style together may not exceed its ready quantity (a second line is
   *     needed for another style). A Super Administrator packing override
   *     (`packingOverride`) lifts the quantity cap only.
   * Lines are updated in place with the resolved, normalised style.
   * SOC items without packing data in FGR Available are not checked.
   */
  async applyPackingStyles(params: {
    companyId: string;
    lines: Array<{ lineNumber?: number; itemId?: string | null; uomId?: string | null; quantity?: any; description?: string | null; packingStyle?: string | null }>;
    headerSalesOrderId?: string | null;
    excludeDeliveryId?: string;
    packingOverride?: boolean;
    req?: any;
  }): Promise<void> {
    const lines = params.lines || [];
    lines.forEach((l) => {
      const style = normalizePackingStyle(l.packingStyle);
      l.packingStyle = style || null;
    });
    if (!this.analyticsService) return;
    const active = lines.filter((l) => isUuid(l.itemId || undefined) && Number(l.quantity) > 0);
    if (active.length === 0) return;

    let headerSoc = '';
    if (isUuid(params.headerSalesOrderId || undefined)) {
      const order = await this.orderRepo.findOne({ where: { id: params.headerSalesOrderId as string, companyId: params.companyId } });
      headerSoc = String(order?.orderNumber || '');
    }
    const socOf = (l: { description?: string | null }) => deliveryLineSocTag(l.description) || headerSoc;
    if (!active.some((l) => socOf(l))) return;

    const fgrRows = await this.analyticsService.getFgrAvailable(params.companyId, undefined, {
      excludeDeliveryId: params.excludeDeliveryId,
    });
    const stylesOf = (soc: string, itemId: string) =>
      fgrRows.filter((r) => !r.isSafetyStock && r.itemId === itemId && normalizeSoc(r.socNo) === normalizeSoc(soc));

    const itemIds = Array.from(new Set(active.map((l) => String(l.itemId))));
    const uomIds = Array.from(new Set(active.map((l) => l.uomId).filter((u): u is string => isUuid(u || undefined))));
    const [items, uoms] = await Promise.all([
      this.itemRepo.find({ where: itemIds.map((id) => ({ id })) as any, relations: ['salesUom', 'baseUom'] }),
      uomIds.length ? this.uomRepo.find({ where: uomIds.map((id) => ({ id })) as any }) : Promise.resolve([] as Uom[]),
    ]);
    const itemById = new Map((items || []).map((i: any) => [String(i.id), i]));
    const uomCodeById = new Map((uoms || []).map((u: any) => [String(u.id), String(u.code || '')]));
    const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const list = (rows: typeof fgrRows) =>
      rows.map((r) => `${r.packingStyle} (${fmt(r.readyCartons)} CTN, ${fmt(r.readyQty)} ${r.uom})`).join('; ');

    const requested = new Map<string, { qty: number; lineNos: number[]; soc: string; itemCode: string; row: (typeof fgrRows)[number] }>();
    const errors: string[] = [];
    active.forEach((l) => {
      const soc = socOf(l);
      if (!soc) return;
      const rows = stylesOf(soc, String(l.itemId));
      if (rows.length === 0) return;
      const item: any = itemById.get(String(l.itemId));
      const itemCode = String(item?.itemCode || l.itemId);
      const lineNo = l.lineNumber || lines.indexOf(l) + 1;
      if (!l.packingStyle) {
        if (rows.length === 1) {
          l.packingStyle = rows[0].packingStyle;
        } else {
          errors.push(
            `Line ${lineNo} (SOC ${soc}, item ${itemCode}): select a Packing Style. Ready styles: ${list(rows)}.`,
          );
          return;
        }
      }
      const row = rows.find((r) => packingStyleKey(r.packingStyle) === packingStyleKey(l.packingStyle));
      if (!row) {
        errors.push(
          `Line ${lineNo} (SOC ${soc}, item ${itemCode}): Packing Style "${l.packingStyle}" has no ready stock. Ready styles: ${list(rows)}.`,
        );
        return;
      }
      l.packingStyle = row.packingStyle;
      const unit = (l.uomId && uomCodeById.get(String(l.uomId))) || item?.salesUom?.code || item?.baseUom?.code || row.uom;
      const qty =
        String(row.uom).toUpperCase() === 'GRS'
          ? (toGrs(l.quantity, unit, item?.packagingSize) ?? Number(l.quantity))
          : Number(l.quantity);
      const key = `${normalizeSoc(soc)}__${l.itemId}__${packingStyleKey(row.packingStyle)}`;
      const cur = requested.get(key) || { qty: 0, lineNos: [], soc, itemCode, row };
      cur.qty += Number(qty) || 0;
      cur.lineNos.push(lineNo);
      requested.set(key, cur);
    });

    let capLifted = false;
    if (params.packingOverride === true && requested.size > 0) {
      capLifted = await isSuperAdministratorRequest(params.req, this.repo.manager);
    }
    if (!capLifted) {
      requested.forEach(({ qty, lineNos, soc, itemCode, row }) => {
        if (Math.round(qty * 100) / 100 <= row.readyQty + 0.01) return;
        errors.push(
          `Line ${lineNos.join(', ')} (SOC ${soc}, item ${itemCode}): ${fmt(qty)} ${row.uom} requested in "${row.packingStyle}", ` +
            `but only ${fmt(row.readyQty)} ${row.uom} (${fmt(row.readyCartons)} CTN) of that style is ready. ` +
            'Reduce the quantity, or add a second line for another packing style.',
        );
      });
    }
    if (errors.length > 0) {
      throw new BadRequestException({ code: 'PACKING_STYLE_REQUIRED', message: errors.join(' ') });
    }
  }

  /** Super Administrator emergency dispatch override: role and reason checks. */
  private async assertSuperAdminDispatchOverride(req: any, reason: string | undefined): Promise<void> {
    const isSuperAdmin = await isSuperAdministratorRequest(req, this.repo.manager);
    if (!isSuperAdmin) {
      throw new ForbiddenException('Only a Super Administrator can override the SOC dispatch checks.');
    }
    if (String(reason || '').trim().length < MIN_OVERRIDE_REASON_LENGTH) {
      throw new BadRequestException(
        `An emergency override reason of at least ${MIN_OVERRIDE_REASON_LENGTH} characters is required to bypass the SOC dispatch checks.`,
      );
    }
  }

  /** ADMIN_OVERRIDE_DISPATCH audit entry for a Super Administrator packing override. */
  private async recordPackingOverride(
    req: any,
    delivery: { id: string; deliveryNumber: string; status?: string },
    reason: string | undefined,
    shortfalls: PackingShortfall[],
    stage: 'create' | 'update' | 'confirm',
  ): Promise<void> {
    if (shortfalls.length === 0) return;
    await recordAdminOverrideAudit(this.repo.manager, {
      actor: extractAuditActor(req),
      action: 'ADMIN_OVERRIDE_DISPATCH',
      targetType: 'SALES_DELIVERY',
      targetId: delivery.id,
      targetName: delivery.deliveryNumber,
      previousStatus: delivery.status || 'DRAFT',
      details:
        `Super Administrator emergency override of the SOC packing check on ${stage} of ${delivery.deliveryNumber}. ` +
        `Reason: ${String(reason || '').trim()}. ` +
        shortfalls.map((s) => s.message).join(' '),
    });
  }

  private async resolveDeliveryAuditUserId(userId?: string, req?: any): Promise<string | null> {
    const erpUserId = req?.erpUser?.id;
    if (isUuid(erpUserId)) return erpUserId;
    if (!isUuid(userId)) return null;

    const [user] = await this.repo.manager.query<{ id: string }[]>(
      'SELECT id FROM public.erp_users WHERE id = $1 OR auth_user_id = $1 ORDER BY (id = $1) DESC LIMIT 1',
      [userId],
    );
    return user?.id ?? null;
  }

  private async attachDeliveryAuditNames(rows: Array<Pick<SalesDelivery, 'createdBy' | 'updatedBy'> & {
    createdByName: string | null; updatedByName: string | null;
  }>): Promise<void> {
    const ids = [...new Set(rows.flatMap(({ createdBy, updatedBy }) => [createdBy, updatedBy]).filter(isUuid))];
    if (ids.length === 0) return;
    const users = await this.repo.manager.query<Array<{ id: string; auth_user_id: string | null; display_name: string | null }>>(
      'SELECT id, auth_user_id, display_name FROM public.erp_users WHERE id = ANY($1::uuid[]) OR auth_user_id = ANY($1::uuid[])',
      [ids],
    );
    const byErpId = new Map(users.map((user) => [user.id, user]));
    const byAuthId = new Map(users.map((user) => [user.auth_user_id, user]));
    const displayName = (id: string | null) => {
      if (!id) return null;
      const name = (byErpId.get(id) ?? byAuthId.get(id))?.display_name?.trim();
      return name && !isUuid(name) ? name : null;
    };
    for (const row of rows) {
      row.createdByName = displayName(row.createdBy);
      row.updatedByName = displayName(row.updatedBy);
    }
  }

  async create(dto: any, userId?: string, req?: any): Promise<SalesDelivery> {
    const customer = await this.customerRepo.findOne({
      where: { id: dto.customerId, companyId: dto.companyId },
    });
    if (!customer) {
      throw new BadRequestException('Customer not found for this company');
    }

    if (dto.salesOrderId) {
      const order = await this.orderRepo.findOne({
        where: { id: dto.salesOrderId, companyId: dto.companyId },
      });
      if (!order) {
        throw new BadRequestException('Sales order not found for this company');
      }
    }

    // SOC Packing Checkpoint (hard gate) before anything is saved.
    const packingGate = await this.assertSocPackingCheckpoint({
      companyId: dto.companyId,
      lines: (dto.lines || []).map((l: any, idx: number) => ({ ...l, lineNumber: idx + 1 })),
      headerSalesOrderId: dto.salesOrderId,
      packingOverride: dto.packingOverride,
      packingOverrideReason: dto.packingOverrideReason,
      req,
    });
    await this.assertPackedBatchLines({
      companyId: dto.companyId,
      lines: dto.lines || [],
      headerSalesOrderId: dto.salesOrderId,
      packingOverride: packingGate.overridden.length > 0,
      req,
    });
    // Packing Style per line (auto-selected when the SOC item has one ready style).
    await this.applyPackingStyles({
      companyId: dto.companyId,
      lines: dto.lines || [],
      headerSalesOrderId: dto.salesOrderId,
      packingOverride: dto.packingOverride,
      req,
    });

    const estimatedTotal = (dto.lines || []).reduce((sum: number, l: any) => {
      const qty = Number(l?.quantity || 0);
      const rate = Number(l?.unitPrice ?? l?.rate ?? 0);
      const lTax = Number(l?.taxAmount || 0);
      const lt = l?.lineTotal !== undefined && l?.lineTotal !== null ? Number(l.lineTotal) : qty * rate + lTax;
      return sum + (Number.isFinite(lt) ? lt : 0);
    }, 0);

    let deliveryNotes = dto.notes || null;
    let creditPolicyWarning: string | null = null;
    if (this.customerCreditService && dto.customerId && dto.companyId) {
      // A new delivery note is a draft: no stock or receivable moves until it is
      // confirmed. Only a credit hold blocks the draft here; the credit limit,
      // overdue invoices and Bill-to-Bill terms are enforced (with Administrator
      // override) inside the confirmation transaction.
      const { evaluation, overrideAuditNote } = await this.customerCreditService.assertAllowedOrOverride({
        companyId: dto.companyId,
        customerId: dto.customerId,
        proposedAmount: Math.round(estimatedTotal * 100) / 100,
        documentLabel: 'New Delivery Note',
        creditOverride: dto.creditOverride,
        creditOverrideReason: dto.creditOverrideReason,
        userId,
        enforceCreditLimit: false,
        req,
        targetType: 'SALES_DELIVERY',
      });
      if (overrideAuditNote) {
        deliveryNotes = deliveryNotes ? `${deliveryNotes}\n${overrideAuditNote}` : overrideAuditNote;
      }
      if (evaluation && decideCreditBlock(evaluation, true)) {
        creditPolicyWarning =
          `${evaluation.violationReason || 'Customer credit policy restriction'}. ` +
          'The delivery note was saved as a draft; confirming it requires a Super Administrator or Administrator override.';
      }
    }

    const safeUserId = await this.resolveDeliveryAuditUserId(userId, req);
    const deliveryNumber = await this.generateDeliveryNumber(dto.companyId);
    let resolvedCustomerPo: string | null = dto.customerPo ? String(dto.customerPo).trim() || null : null;
    if (!resolvedCustomerPo && isUuid(dto.salesOrderId)) {
      try {
        const soRows = await this.repo.manager.query(
          `SELECT customer_po FROM erp_sales.sales_orders WHERE id = $1 LIMIT 1`,
          [dto.salesOrderId],
        );
        if (soRows?.[0]?.customer_po) {
          resolvedCustomerPo = String(soRows[0].customer_po).trim() || null;
        }
      } catch {
        // Non-fatal fallback
      }
    }

    const delivery = this.repo.create({
      companyId: dto.companyId,
      salesOrderId: isUuid(dto.salesOrderId) ? dto.salesOrderId : null,
      customerPo: resolvedCustomerPo,
      customerId: dto.customerId,
      deliveryNumber,
      deliveryDate: dto.deliveryDate || new Date().toISOString().split('T')[0],
      expectedDate: dto.expectedDate || null,
      warehouseId: isUuid(dto.warehouseId) ? dto.warehouseId : null,
      shipToAddress: dto.shipToAddress || null,
      carrier: dto.carrier || null,
      trackingNumber: dto.trackingNumber || null,
      gatePassNumber: dto.gatePassNumber ? String(dto.gatePassNumber).trim() : null,
      notes: deliveryNotes,
      status: 'DRAFT',
      createdBy: safeUserId,
      updatedBy: null,
    });
    const saved = await this.repo.save(delivery) as SalesDelivery;

    if (dto.lines && dto.lines.length > 0) {
      let subtotal = 0;
      let taxAmount = 0;
      let totalAmount = 0;
      let lineNumber = 1;
      for (const lineDto of dto.lines) {
        const qty = Number(lineDto.quantity || 0);
        const rate = Number(lineDto.unitPrice ?? lineDto.rate ?? 0);
        const lSub = Math.round(qty * rate * 100) / 100;
        const lTax = Math.round(Number(lineDto.taxAmount || 0) * 100) / 100;
        const lineTotal =
          lineDto.lineTotal !== undefined && lineDto.lineTotal !== null
            ? Math.round(Number(lineDto.lineTotal) * 100) / 100
            : Math.round((lSub + lTax) * 100) / 100;
        const line = this.lineRepo.create({
          deliveryId: saved.id,
          lineNumber: lineNumber++,
          itemId: isUuid(lineDto.itemId) ? lineDto.itemId : null,
          description: lineDto.description || null,
          quantity: qty,
          uomId: isUuid(lineDto.uomId) ? lineDto.uomId : null,
          packingStyle: lineDto.packingStyle || null,
          warehouseId: isUuid(lineDto.warehouseId) ? lineDto.warehouseId : (isUuid(saved.warehouseId) ? saved.warehouseId : null),
          unitPrice: rate,
          taxAmount: lTax,
          lineTotal,
        });
        await this.lineRepo.save(line);
        subtotal += lSub;
        taxAmount += lTax;
        totalAmount += lineTotal;
      }
      saved.subtotal = Math.round(subtotal * 100) / 100;
      saved.taxAmount = Math.round(taxAmount * 100) / 100;
      saved.totalAmount = Math.round(totalAmount * 100) / 100;
      await this.repo.save(saved);
    }

    await this.recordPackingOverride(req, saved, dto.packingOverrideReason, packingGate.overridden, 'create');
    const created: any = await this.findOne(saved.id);
    if (creditPolicyWarning && created) created.creditPolicyWarning = creditPolicyWarning;
    return created;
  }

  async findAll(filter: any): Promise<{ data: any[]; total: number }> {
    const page = Number(filter.page) || 1;
    const limit = Math.min(Number(filter.limit) || 20, 300);
    const {
      companyId, divisionId, status, search, sortField = 'createdAt', sortOrder = 'DESC',
      allowedDivisionIds,
    } = filter;
    const qb = this.repo.createQueryBuilder('sd')
      .leftJoinAndSelect('sd.customer', 'customer')
      .leftJoinAndSelect('sd.salesOrder', 'salesOrder')
      .leftJoinAndSelect('salesOrder.division', 'division')
      .leftJoinAndSelect('salesOrder.section', 'section')
      .leftJoinAndSelect('salesOrder.items', 'orderItems')
      .leftJoinAndSelect('orderItems.item', 'orderItem')
      .leftJoinAndSelect('orderItems.uom', 'orderItemUom')
      .leftJoinAndSelect('orderItem.baseUom', 'orderItemBaseUom')
      .leftJoinAndSelect('orderItem.salesUom', 'orderItemSalesUom')
      .leftJoinAndSelect('sd.lines', 'lines')
      .leftJoinAndSelect('lines.item', 'lineItem')
      .leftJoinAndSelect('lines.uom', 'lineUom')
      .leftJoinAndSelect('lineItem.baseUom', 'lineItemBaseUom')
      .leftJoinAndSelect('lineItem.salesUom', 'lineItemSalesUom');
    let hasWhere = false;
    if (companyId) { qb.where('sd.companyId = :companyId', { companyId }); hasWhere = true; }
    if (divisionId && divisionId !== 'ALL') { qb[hasWhere ? 'andWhere' : 'where']('salesOrder.divisionId = :divisionId', { divisionId }); hasWhere = true; }
    if (status && status.toLowerCase() !== 'all') { qb[hasWhere ? 'andWhere' : 'where']('sd.status ILIKE :status', { status }); hasWhere = true; }
    if (search) { qb[hasWhere ? 'andWhere' : 'where']('(sd.deliveryNumber ILIKE :search OR sd.gatePassNumber ILIKE :search OR sd.carrier ILIKE :search OR sd.trackingNumber ILIKE :search OR customer.companyName ILIKE :search OR salesOrder.orderNumber ILIKE :search)', { search: `%${search}%` }); hasWhere = true; }
    // PROMPT #27 — `sales_deliveries` has no `division_id`; it inherits the
    // source order's. The `salesOrder` join already existed here for display
    // (`divisionName` below), so enforcing scope costs no extra query.
    applyDivisionScopeFilter(qb as any, 'salesOrder.divisionId', allowedDivisionIds);
    const validSortFields = ['createdAt', 'deliveryNumber', 'deliveryDate', 'status'];
    const field = validSortFields.includes(sortField) ? sortField : 'createdAt';
    const order = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    qb.orderBy(`sd.${field}`, order);
    qb.skip((page - 1) * limit).take(limit);
    const [rawDeliveries, total] = await qb.getManyAndCount();
    const data = (await this.enrichDeliveriesWithSocData(rawDeliveries)).map((delivery) => ({
      ...delivery,
      // Keep unposted documents visible without counting their lines as dispatched.
      ...(delivery.stockPostingPending ? { lines: [] } : {}),
      createdByName: null,
      updatedByName: null,
    }));
    await this.attachDeliveryAuditNames(data);
    const gatePassMeta = await this.getNextGatePassNumber(companyId);
    return { data, total, ...gatePassMeta } as any;
  }

  private normalizeSalesUomCode(raw?: string | null): string {
    const cleaned = String(raw || '').trim().toUpperCase();
    if (!cleaned) return '';
    if (['M', 'MTR', 'MTRS', 'METER', 'METRE', 'METERS', 'METRES'].includes(cleaned)) return 'M';
    if (cleaned === 'GROSS' || cleaned === 'GRS') return 'GRS';
    if (['KG', 'KGS', 'KILOGRAM', 'KILOGRAMS'].includes(cleaned)) return 'KG';
    return cleaned;
  }

  private resolveDivisionDefaultUom(division?: { divisionCode?: string; name?: string } | null): string {
    if (!division) return '';
    const code = String(division.divisionCode || '').trim().toUpperCase();
    const name = String(division.name || '').trim().toLowerCase();
    if (code.includes('CCD') || name.includes('control cable') || name.includes('cable')) return 'M';
    if (code.includes('SPI') || name.includes('spoke')) return 'GRS';
    if (code.includes('WRD') || name.includes('wire')) return 'KG';
    return '';
  }

  private isMeterUomCode(uom?: string | null): boolean {
    return this.normalizeSalesUomCode(uom) === 'M';
  }

  private resolvePackagingMeta(opts: {
    lineUomCode?: string | null;
    itemSalesUom?: string | null;
    itemBaseUom?: string | null;
    soItemUom?: string | null;
    packagingType?: string | null;
    rawPackagingUnit?: string | null;
    rawPackagingSize?: number | string | null;
    itemCode?: string | null;
    division?: { divisionCode?: string; name?: string } | null;
  }): { uomCode: string; packagingUnit: string; packagingSize: number | null } {
    const divDefaultUom = this.resolveDivisionDefaultUom(opts.division);
    const lineUom = this.normalizeSalesUomCode(opts.lineUomCode);
    const itemUom = this.normalizeSalesUomCode(opts.itemSalesUom) || this.normalizeSalesUomCode(opts.itemBaseUom);
    const soUom = this.normalizeSalesUomCode(opts.soItemUom);

    // Control Cable items operate strictly in Meters (M) + Coils; never leak hardcoded GRS/CTN defaults.
    let uomCode = '';
    if (divDefaultUom === 'M' && (itemUom === 'M' || soUom === 'M' || !lineUom || lineUom === 'GRS')) {
      uomCode = 'M';
    } else {
      uomCode = lineUom || itemUom || soUom || divDefaultUom || 'GRS';
    }

    const isMeter = uomCode === 'M';
    const rawPkgUnit = String(opts.rawPackagingUnit || '').trim();
    let packagingUnit: string;
    if (isMeter) {
      if (!rawPkgUnit || /^(ctn|carton|cartons)$/i.test(rawPkgUnit)) {
        packagingUnit = 'Coils';
      } else if (/^coils?$/i.test(rawPkgUnit)) {
        packagingUnit = 'Coils';
      } else {
        packagingUnit = rawPkgUnit;
      }
    } else if (uomCode === 'KG') {
      if (!rawPkgUnit || /^(ctn|carton|cartons)$/i.test(rawPkgUnit)) {
        packagingUnit = 'Coils';
      } else if (/^coils?$/i.test(rawPkgUnit)) {
        packagingUnit = 'Coils';
      } else {
        packagingUnit = rawPkgUnit;
      }
    } else {
      packagingUnit = (!rawPkgUnit || /^(ctn|carton|cartons)$/i.test(rawPkgUnit)) ? 'CTN' : rawPkgUnit;
    }

    const size = Number(opts.rawPackagingSize);
    const valid = Number.isFinite(size) && size > 0;
    // The master stores rounded gross per carton for the three 1,520-piece products.
    const special = /^SPI-FG-SPK-01[123]$/i.test(opts.itemCode ?? '');
    let packagingSize: number | null = valid ? size : null;
    if (isMeter && ((rawPkgUnit && !/^coils?$/i.test(rawPkgUnit)) ||
        (opts.packagingType && !/^coil$/i.test(opts.packagingType)))) packagingSize = null;
    if (valid && (uomCode === 'GRS' || uomCode === 'PCS') && (divDefaultUom === 'GRS' || special)) {
      const pieces = special ? 1520 : size === 10 ? 1440 : null;
      packagingSize = pieces && /^(ctn|cartons?)$/i.test(rawPkgUnit)
        ? (uomCode === 'PCS' ? pieces : pieces / 144) : null;
    }
    return { uomCode, packagingUnit, packagingSize };
  }

  private calcPackagesCount(qty: number, packagingSize: number | null): number | null {
    if (!qty) return 0;
    return packagingSize == null ? null : qty / packagingSize;
  }

  private formatDispatchOrdinal(n: number): string {
    const mod100 = n % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${n}th Dispatch`;
    switch (n % 10) {
      case 1: return `${n}st Dispatch`;
      case 2: return `${n}nd Dispatch`;
      case 3: return `${n}rd Dispatch`;
      default: return `${n}th Dispatch`;
    }
  }

  private async enrichDeliveriesWithSocData(rawDeliveries: any[]): Promise<any[]> {
    if (!rawDeliveries || rawDeliveries.length === 0) return [];

    const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
    const postings = await inspectDeliveryStock(this.repo.manager, rawDeliveries
      .filter((delivery) => String(delivery.status || '').trim().toUpperCase() === 'DRAFT' || isDispatchedDnStatus(delivery.status))
      .map((delivery) => delivery.id));
    const unposted = new Set(rawDeliveries.filter((delivery) =>
      isDispatchedDnStatus(delivery.status) && String(delivery.status).trim().toUpperCase() !== 'CONFIRMED'
      && postings.get(delivery.id)?.state !== 'COMPLETE',
    ).map((delivery) => delivery.id));

    // 1. Collect all distinct SOC numbers referenced across the deliveries
    const allSocNumbers = new Set<string>();
    const companyIds = Array.from(
      new Set(rawDeliveries.map((sd) => sd.companyId).filter(Boolean)),
    );
    for (const sd of rawDeliveries) {
      if (sd.salesOrder?.orderNumber) {
        allSocNumbers.add(sd.salesOrder.orderNumber.trim());
      }
      for (const l of sd.lines || []) {
        const socMatch = l.description?.match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+|[0-9A-Za-z-]+)/i);
        if (socMatch) {
          allSocNumbers.add(socMatch[1].trim());
        }
      }
    }

    const socList = Array.from(allSocNumbers);
    const soItemsMap = new Map<string, any[]>();
    const soMetaMap = new Map<string, { id: string; customerPo: string | null; divisionCode: string | null; divisionName: string | null }>();
    const socTimelineMap = new Map<string, Array<{
      deliveryId: string;
      deliveryNumber: string;
      deliveryDate: string;
      createdAt: string;
      status: string;
      lineQtyByItem: Map<string, number>;
    }>>();

    // Pre-seed soItemsMap & soMetaMap directly from joined `sd.salesOrder.items` (guaranteed even without raw SQL)
    for (const sd of rawDeliveries) {
      const so = sd.salesOrder;
      const socNum = so?.orderNumber ? String(so.orderNumber).trim() : '';
      if (!socNum) continue;
      if (!soMetaMap.has(socNum)) {
        soMetaMap.set(socNum, {
          id: so.id,
          customerPo: so.customerPo || null,
          divisionCode: so.division?.divisionCode || null,
          divisionName: so.division?.name || null,
        });
      }
      if (Array.isArray(so.items) && so.items.length > 0 && !soItemsMap.has(socNum)) {
        soItemsMap.set(
          socNum,
          so.items.map((oi: any) => ({
            id: so.id,
            soi_id: oi.id,
            order_number: socNum,
            customer_po: so.customerPo || null,
            division_id: so.divisionId || null,
            division_code: so.division?.divisionCode || null,
            division_name: so.division?.name || null,
            item_id: oi.itemId || oi.item?.id || null,
            order_qty: Number(oi.quantity || 0),
            uom_code: oi.uom?.code || null,
            packaging_type: oi.item?.packagingType,
            packaging_size: oi.item?.packagingSize ?? null,
            packaging_unit: oi.item?.packagingUnit ?? null,
            item_code: oi.item?.itemCode || oi.itemCode || null,
            item_name: oi.item?.name || oi.description || null,
            base_uom_code: oi.item?.baseUom?.code || null,
            sales_uom_code: oi.item?.salesUom?.code || null,
          })),
        );
      }
    }

    const deliveryEntryBySoc = new Map<string, Map<string, {
      deliveryId: string;
      deliveryNumber: string;
      deliveryDate: string;
      createdAt: string;
      status: string;
      lineQtyByItem: Map<string, number>;
    }>>();

    const registerTimelineRow = (opts: {
      soc: string;
      deliveryId: string;
      deliveryNumber: string;
      deliveryDate: string;
      createdAt: string;
      status: string;
      itemKey?: string | null;
      qty?: number;
      lineMatchesSoc?: boolean;
    }) => {
      let socDelivMap = deliveryEntryBySoc.get(opts.soc);
      if (!socDelivMap) {
        socDelivMap = new Map();
        deliveryEntryBySoc.set(opts.soc, socDelivMap);
      }
      let dEntry = socDelivMap.get(opts.deliveryId);
      if (!dEntry) {
        dEntry = {
          deliveryId: opts.deliveryId,
          deliveryNumber: opts.deliveryNumber,
          deliveryDate: opts.deliveryDate,
          createdAt: opts.createdAt,
          status: opts.status,
          lineQtyByItem: new Map<string, number>(),
        };
        socDelivMap.set(opts.deliveryId, dEntry);
        const list = socTimelineMap.get(opts.soc) || [];
        list.push(dEntry);
        socTimelineMap.set(opts.soc, list);
      }
      if (opts.lineMatchesSoc && opts.itemKey && Number(opts.qty) > 0) {
        dEntry.lineQtyByItem.set(opts.itemKey, (dEntry.lineQtyByItem.get(opts.itemKey) || 0) + Number(opts.qty));
      }
    };

    if (socList.length > 0) {
      try {
        if (typeof this.repo?.manager?.query === 'function') {
          const soRows = await this.repo.manager.query(
            `SELECT so.id, so.order_number, so.customer_po, so.division_id,
                    d.division_code, d.name AS division_name,
                    soi.item_id, soi.quantity as order_qty,
                    u.code AS uom_code,
                    i.packaging_size, i.packaging_unit, i.packaging_type, i.item_code, i.name as item_name,
                    bu.code AS base_uom_code, su.code AS sales_uom_code
             FROM erp_sales.sales_orders so
             JOIN erp_sales.sales_order_items soi ON soi.sales_order_id = so.id
             LEFT JOIN public.divisions d ON d.id = so.division_id
             LEFT JOIN public.items i ON i.id = soi.item_id
             LEFT JOIN public.uoms u ON u.id = soi.uom_id
             LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
             LEFT JOIN public.uoms su ON su.id = i.sales_uom_id
             WHERE so.order_number = ANY($1)`,
            [socList],
          );
          const sqlItemsBySoc = new Map<string, any[]>();
          for (const r of soRows || []) {
            if (!soMetaMap.has(r.order_number)) {
              soMetaMap.set(r.order_number, {
                id: r.id,
                customerPo: r.customer_po || null,
                divisionCode: r.division_code || null,
                divisionName: r.division_name || null,
              });
            }
            const list = sqlItemsBySoc.get(r.order_number) || [];
            list.push(r);
            sqlItemsBySoc.set(r.order_number, list);
          }
          for (const [socKey, rows] of sqlItemsBySoc.entries()) {
            if (rows.length > 0) {
              soItemsMap.set(socKey, rows);
            }
          }

          // Fetch non-cancelled deliveries referencing these SOCs sorted chronologically by deliveryDate + deliveryNumber
          const chronoParams: any[] = [socList];
          const likePatterns = socList.map((s) => `%${s}%`);
          chronoParams.push(likePatterns);
          const whereClauses = [
            `sd.deleted_at IS NULL`,
            `UPPER(COALESCE(sd.status, 'DRAFT')) <> 'CANCELLED'`,
            `(so.order_number = ANY($1) OR sdl.description ILIKE ANY($2))`,
          ];
          if (companyIds.length > 0) {
            chronoParams.push(companyIds);
            whereClauses.push(`sd.company_id = ANY($${chronoParams.length})`);
          }
          const chronoRows = await this.repo.manager.query(
            `SELECT sd.id AS delivery_id, sd.delivery_number,
                    UPPER(COALESCE(sd.status, 'DRAFT')) AS status,
                    sd.delivery_date, sd.created_at,
                    sdl.item_id, sdl.description, sdl.quantity AS line_qty,
                    so.order_number AS header_soc, i.packaging_size, i.item_code
             FROM erp_sales.sales_deliveries sd
             LEFT JOIN erp_sales.sales_orders so ON so.id = sd.sales_order_id
             LEFT JOIN erp_sales.sales_delivery_lines sdl ON sdl.delivery_id = sd.id
             LEFT JOIN public.items i ON i.id = sdl.item_id
             WHERE ${whereClauses.join(' AND ')}
             ORDER BY sd.delivery_date ASC, sd.delivery_number ASC, sd.created_at ASC`,
            chronoParams,
          );

          const chronoUnposted = await findUnpostedDispatchIds(this.repo.manager, (chronoRows || []).map((r: any) => ({
            id: r.delivery_id, status: r.status,
          })));
          for (const r of chronoRows || []) {
            if (chronoUnposted.has(r.delivery_id)) continue;
            const socMatch = r.description?.match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+|[0-9A-Za-z-]+)/i);
            const lineSoc = (socMatch ? socMatch[1].trim() : (r.header_soc ? String(r.header_soc).trim() : null));
            const headerSoc = r.header_soc ? String(r.header_soc).trim() : null;
            const touchedSocs = Array.from(new Set([lineSoc, headerSoc].filter(Boolean) as string[]))
              .filter((s) => allSocNumbers.has(s));
            const itemKey = r.item_id || (r.item_code ? `CODE:${String(r.item_code).toUpperCase()}` : null);
            for (const soc of touchedSocs) {
              registerTimelineRow({
                soc,
                deliveryId: r.delivery_id,
                deliveryNumber: String(r.delivery_number || ''),
                deliveryDate: String(r.delivery_date || '').slice(0, 10),
                createdAt: r.created_at ? String(r.created_at) : '',
                status: r.status,
                itemKey,
                qty: Number(r.line_qty || 0),
                lineMatchesSoc: lineSoc === soc,
              });
            }
          }
        }
      } catch (err: any) {
        this.logger.warn(`Failed to enrich deliveries with SOC data: ${err.message}`);
      }

      const sqlLoadedBySoc = new Map<string, Set<string>>();
      for (const [soc, dMap] of deliveryEntryBySoc.entries()) {
        sqlLoadedBySoc.set(soc, new Set(dMap.keys()));
      }

      // Supplement timeline with any non-cancelled deliveries present in rawDeliveries not yet in socTimelineMap
      for (const sd of rawDeliveries) {
        const st = String(sd.status || 'DRAFT').toUpperCase();
        if (st === 'CANCELLED' || unposted.has(sd.id)) continue;
        const headerSoc = sd.salesOrder?.orderNumber ? String(sd.salesOrder.orderNumber).trim() : null;
        for (const l of sd.lines || []) {
          const socMatch = l.description?.match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+|[0-9A-Za-z-]+)/i);
          const lineSoc = socMatch ? socMatch[1].trim() : headerSoc;
          const touchedSocs = Array.from(new Set([lineSoc, headerSoc].filter(Boolean) as string[]))
            .filter((s) => allSocNumbers.has(s));
          const itemKey = l.itemId || l.item?.id || (l.item?.itemCode || l.itemCode ? `CODE:${String(l.item?.itemCode || l.itemCode).toUpperCase()}` : null);
          for (const soc of touchedSocs) {
            if (sqlLoadedBySoc.get(soc)?.has(sd.id)) continue;
            registerTimelineRow({
              soc,
              deliveryId: sd.id,
              deliveryNumber: String(sd.deliveryNumber || ''),
              deliveryDate: String(sd.deliveryDate || '').slice(0, 10),
              createdAt: sd.createdAt ? String(sd.createdAt) : '',
              status: st,
              itemKey,
              qty: Number(l.quantity || 0),
              lineMatchesSoc: lineSoc === soc,
            });
          }
        }
      }

      // Enforce deterministic chronological sort (deliveryDate ASC, deliveryNumber ASC)
      for (const [soc, list] of socTimelineMap.entries()) {
        list.sort((a, b) => {
          if (a.deliveryDate !== b.deliveryDate) return a.deliveryDate.localeCompare(b.deliveryDate);
          if (a.deliveryNumber !== b.deliveryNumber) {
            return a.deliveryNumber.localeCompare(b.deliveryNumber, undefined, { numeric: true, sensitivity: 'base' });
          }
          return a.createdAt.localeCompare(b.createdAt);
        });
        socTimelineMap.set(soc, list);
      }
    }

    // Batch-lookup linked non-deleted Sales Invoices for these Delivery Notes
    const deliveryIds = rawDeliveries.map((sd: any) => sd.id).filter(Boolean);
    const invoicedByDeliveryMap = new Map<
      string,
      { id: string; invoiceNo: string; status: string; totalAmount: number; balance: number }
    >();
    if (deliveryIds.length > 0 && this.repo?.manager?.query) {
      try {
        const invRows = await this.repo.manager.query(
          `SELECT id, sales_delivery_id, invoice_no, status, total_amount, balance
           FROM erp_sales.sales_invoices
           WHERE sales_delivery_id = ANY($1)
             AND deleted_at IS NULL
             AND LOWER(COALESCE(status, 'pending')) <> 'cancelled'
           ORDER BY created_at DESC`,
          [deliveryIds],
        );
        for (const r of invRows || []) {
          if (r.sales_delivery_id && !invoicedByDeliveryMap.has(r.sales_delivery_id)) {
            invoicedByDeliveryMap.set(r.sales_delivery_id, {
              id: r.id,
              invoiceNo: r.invoice_no,
              status: r.status || 'Pending',
              totalAmount: Number(r.total_amount || 0),
              balance: Number(r.balance ?? r.total_amount ?? 0),
            });
          }
        }
      } catch (err: any) {
        this.logger.warn(`Failed to batch-load linked invoices for deliveries: ${err?.message || err}`);
      }
    }

    return rawDeliveries.map((sd: any) => {
      const sdStatusUpper = String(sd.status || 'DRAFT').toUpperCase();
      const isCancelledDelivery = sdStatusUpper === 'CANCELLED';
      const headerDivision = sd.salesOrder?.division || null;

      // Compute point-in-time chronological progress up to and including `sd` per SOC
      const seqBySoc = new Map<string, {
        dispatchOrdinal: number;
        totalSocDispatches: number;
        dispatchLabel: string;
        previousByItem: Map<string, number>;
        cumulativeByItem: Map<string, number>;
      }>();

      const getSocSequence = (soc: string | null) => {
        if (!soc) return null;
        if (seqBySoc.has(soc)) return seqBySoc.get(soc)!;
        const timeline = socTimelineMap.get(soc) || [];
        const activeTimeline = timeline.filter(
          (entry) => isDispatchedDnStatus(entry.status) || (!isCancelledDelivery && entry.deliveryId === sd.id),
        );
        const idx = activeTimeline.findIndex((entry) => entry.deliveryId === sd.id);
        const dispatchOrdinal = idx >= 0 ? idx + 1 : activeTimeline.length + 1;
        const totalSocDispatches = idx >= 0 ? activeTimeline.length : activeTimeline.length + 1;

        const previousByItem = new Map<string, number>();
        const cumulativeByItem = new Map<string, number>();
        const priorEnd = idx >= 0 ? idx : activeTimeline.length;
        for (let i = 0; i < priorEnd; i++) {
          const entry = activeTimeline[i];
          if (isDispatchedDnStatus(entry.status)) {
            entry.lineQtyByItem.forEach((qtyVal, itemId) => {
              previousByItem.set(itemId, (previousByItem.get(itemId) || 0) + qtyVal);
              cumulativeByItem.set(itemId, (cumulativeByItem.get(itemId) || 0) + qtyVal);
            });
          }
        }
        if (idx >= 0 && !isCancelledDelivery) {
          const currentEntry = activeTimeline[idx];
          currentEntry.lineQtyByItem.forEach((qtyVal, itemId) => {
            cumulativeByItem.set(itemId, (cumulativeByItem.get(itemId) || 0) + qtyVal);
          });
        }

        const computed = {
          dispatchOrdinal,
          totalSocDispatches,
          dispatchLabel: this.formatDispatchOrdinal(dispatchOrdinal),
          previousByItem,
          cumulativeByItem,
        };
        seqBySoc.set(soc, computed);
        return computed;
      };

      const lines = (sd.lines || []).map((l: any) => {
        const socMatch = l.description?.match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+|[0-9A-Za-z-]+)/i);
        const lineSoc = socMatch ? socMatch[1].trim() : (sd.salesOrder?.orderNumber || null);
        const soItems = lineSoc ? (soItemsMap.get(lineSoc) || []) : [];
        const lineItemCode = String(l.item?.itemCode || l.itemCode || '').trim().toUpperCase();
        const matchedSoi = soItems.find((oi: any) =>
          (l.itemId && oi.item_id === l.itemId) ||
          (lineItemCode && String(oi.item_code || '').trim().toUpperCase() === lineItemCode),
        );
        const soMeta = lineSoc ? soMetaMap.get(lineSoc) : undefined;
        const effectiveDiv = headerDivision || (soMeta ? { divisionCode: soMeta.divisionCode || '', name: soMeta.divisionName || '' } : null);

        const itemName = l.item?.name || l.itemName || matchedSoi?.item_name || l.description || 'Product';
        const { uomCode, packagingUnit, packagingSize: pSize } = this.resolvePackagingMeta({
          lineUomCode: l.uom?.code || l.uomCode,
          itemSalesUom: l.item?.salesUom?.code,
          itemBaseUom: l.item?.baseUom?.code || matchedSoi?.sales_uom_code || matchedSoi?.base_uom_code,
          soItemUom: matchedSoi?.uom_code,
          rawPackagingUnit: l.item ? l.item.packagingUnit : matchedSoi?.packaging_unit,
          packagingType: l.item ? l.item.packagingType : matchedSoi?.packaging_type,
          rawPackagingSize: l.item ? l.item.packagingSize : matchedSoi?.packaging_size,
          itemCode: l.item?.itemCode || matchedSoi?.item_code,
          division: effectiveDiv,
        });

        const qty = Number(l.quantity) || 0;
        const ctn = this.calcPackagesCount(qty, pSize);
        const rawWpm = l.item?.weightPerMeter != null ? Number(l.item.weightPerMeter) : null;
        const finWpm = l.item?.finishedWeightPerMeter != null ? Number(l.item.finishedWeightPerMeter) : null;
        const isMeter = uomCode === 'M';
        const effectiveWpm = isMeter
          ? ((finWpm != null && finWpm > 0) ? finWpm : ((rawWpm != null && rawWpm > 0) ? rawWpm : 0))
          : 0;
        const totalWeightKg = isMeter && effectiveWpm > 0 ? Number((qty * effectiveWpm).toFixed(3)) : null;

        const socSeq = getSocSequence(lineSoc);
        const lineOrderQty = matchedSoi ? round2(Number(matchedSoi.order_qty || 0)) : null;
        const lineOrderCtn = lineOrderQty != null ? this.calcPackagesCount(lineOrderQty, pSize) : null;

        let previousQty = 0;
        let cumulativeQty = isCancelledDelivery ? 0 : qty;
        const timelineItemKey = l.itemId || l.item?.id || matchedSoi?.item_id || (lineItemCode ? `CODE:${lineItemCode}` : null);
        if (lineSoc && timelineItemKey && socSeq) {
          previousQty = round2(socSeq.previousByItem.get(timelineItemKey) || 0);
          cumulativeQty = isCancelledDelivery
            ? previousQty
            : round2(socSeq.cumulativeByItem.get(timelineItemKey) ?? (previousQty + qty));
        }
        const previousCtn = this.calcPackagesCount(previousQty, pSize);
        const cumulativeCtn = this.calcPackagesCount(cumulativeQty, pSize);
        const lineBalanceAfter = lineOrderQty != null ? Math.max(0, round2(lineOrderQty - cumulativeQty)) : null;
        const lineBalanceCtnAfter = lineOrderCtn != null && cumulativeCtn != null ? Math.max(0, round2(lineOrderCtn - cumulativeCtn)) : null;
        const lineIsFinal = lineOrderQty != null && lineOrderQty > 0 && lineBalanceAfter != null && lineBalanceAfter <= 0.001;
        const lineCompletionPct = lineOrderQty != null && lineOrderQty > 0
          ? Math.min(100, Math.round((cumulativeQty / lineOrderQty) * 100))
          : (qty > 0 ? 100 : 0);

        // Strip heavyweight/unused JSONB item blobs (`processes`, `operationalSequenceMask`, etc.) from list payload
        const leanItem = l.item ? {
          id: l.item.id,
          itemCode: l.item.itemCode,
          name: l.item.name,
          packagingSize: l.item.packagingSize ?? null,
          packagingUnit: l.item.packagingUnit,
          packagingType: l.item.packagingType,
          weightPerMeter: l.item.weightPerMeter ?? null,
          finishedWeightPerMeter: l.item.finishedWeightPerMeter ?? null,
          baseUom: l.item.baseUom ? { id: l.item.baseUom.id, code: l.item.baseUom.code } : undefined,
          salesUom: l.item.salesUom ? { id: l.item.salesUom.id, code: l.item.salesUom.code } : undefined,
        } : undefined;

        return {
          ...l,
          item: leanItem,
          socNumber: lineSoc,
          packagingSize: pSize,
          packagingUnit,
          cartons: ctn,
          equivalentCoils: uomCode === 'M' ? ctn : null,
          itemCode: l.item?.itemCode || l.itemCode || matchedSoi?.item_code,
          itemName,
          uomCode,
          weightPerMeter: rawWpm,
          finishedWeightPerMeter: finWpm,
          ...(totalWeightKg != null ? { totalWeightKg } : {}),
          ...(socSeq ? {
            dispatchOrdinal: socSeq.dispatchOrdinal,
            dispatchLabel: socSeq.dispatchLabel,
            totalSocDispatches: socSeq.totalSocDispatches,
          } : {}),
          orderQuantity: lineOrderQty ?? 0,
          orderCartons: lineOrderCtn,
          previousDispatchedQuantity: previousQty,
          previousDispatchedCartons: previousCtn,
          cumulativeDispatchedQuantity: cumulativeQty,
          cumulativeDispatchedCartons: cumulativeCtn,
          balanceQuantity: lineBalanceAfter ?? 0,
          balanceCartons: lineBalanceCtnAfter,
          completionPercent: lineCompletionPct,
          isFinalDispatch: lineIsFinal,
        };
      });

      const delSocs = Array.from(
        new Set([sd.salesOrder?.orderNumber, ...lines.map((l: any) => l.socNumber)].filter(Boolean) as string[]),
      );

      const addPacks = (a: number | null, b: number | null) => a == null || b == null ? null : a + b;
      const sumPacks = (values: (number | null)[]) => values.reduce<number | null>(addPacks, 0);
      const salesOrdersSummary = delSocs.map((soc: string) => {
        const thisLines = lines.filter((l: any) => l.socNumber === soc);
        const thisDispQty = thisLines.reduce((sum: number, l: any) => sum + (Number(l.quantity) || 0), 0);
        const thisDispCtn = sumPacks(thisLines.map((l: any) => l.cartons));
        const primarySocUom = thisLines[0]?.uomCode || this.resolveDivisionDefaultUom(headerDivision) || 'GRS';
        const primarySocPkgUnit = thisLines[0]?.packagingUnit || (primarySocUom === 'M' || primarySocUom === 'KG' ? 'Coils' : 'CTN');

        const soItems = soItemsMap.get(soc) || [];
        const socSeq = getSocSequence(soc);

        let orderQty = 0;
        let orderCtn: number | null = 0;
        let previousQty = 0;
        let previousCtn: number | null = 0;
        let cumulativeQty = 0;
        let cumulativeCtn: number | null = 0;

        for (const soi of soItems) {
          const { uomCode: soiUom, packagingSize: pSize } = this.resolvePackagingMeta({
            soItemUom: soi.uom_code,
            itemBaseUom: soi.base_uom_code,
            itemSalesUom: soi.sales_uom_code,
            packagingType: soi.packaging_type,
            rawPackagingSize: soi.packaging_size,
            rawPackagingUnit: soi.packaging_unit,
            itemCode: soi.item_code,
            division: headerDivision || { divisionCode: soi.division_code, name: soi.division_name },
          });
          const oQty = Number(soi.order_qty) || 0;
          orderQty += oQty;
          orderCtn = addPacks(orderCtn, this.calcPackagesCount(oQty, pSize));

          const soiKey = soi.item_id || (soi.item_code ? `CODE:${String(soi.item_code).toUpperCase()}` : '');
          const pItemQty = (soiKey ? socSeq?.previousByItem.get(soiKey) : 0) || 0;
          const cItemQty = isCancelledDelivery
            ? pItemQty
            : ((soiKey ? socSeq?.cumulativeByItem.get(soiKey) : undefined) ?? pItemQty);
          previousQty += pItemQty;
          previousCtn = addPacks(previousCtn, this.calcPackagesCount(pItemQty, pSize));
          cumulativeQty += cItemQty;
          cumulativeCtn = addPacks(cumulativeCtn, this.calcPackagesCount(cItemQty, pSize));
        }

        // Handle direct delivery / SOC without matching item IDs gracefully
        if (soItems.length === 0) {
          previousQty = 0;
          previousCtn = 0;
          cumulativeQty = isCancelledDelivery ? 0 : thisDispQty;
          cumulativeCtn = isCancelledDelivery ? 0 : thisDispCtn;
        }

        const balAfter = orderQty > 0 ? Math.max(0, round2(orderQty - cumulativeQty)) : 0;
        const balCtnAfter = orderCtn == null || cumulativeCtn == null ? null : Math.max(0, orderCtn - cumulativeCtn);
        const pct = orderQty > 0 ? Math.min(100, Math.round((cumulativeQty / orderQty) * 100)) : 100;
        const dispatchOrdinal = socSeq?.dispatchOrdinal || 1;
        const totalSocDispatches = socSeq?.totalSocDispatches || 1;
        const completed = orderQty > 0 && balAfter <= 0.001;

        return {
          socNumber: soc,
          salesOrderId: soMetaMap.get(soc)?.id || null,
          customerPo: soMetaMap.get(soc)?.customerPo || null,
          uom: primarySocUom,
          packagingUnit: primarySocPkgUnit,
          dispatchOrdinal,
          dispatchLabel: this.formatDispatchOrdinal(dispatchOrdinal),
          totalSocDispatches,
          isFinalDispatch: completed,
          previousQuantity: round2(previousQty),
          previousCartons: previousCtn,
          previousDispatchedQuantity: round2(previousQty),
          previousDispatchedCartons: previousCtn,
          thisDeliveryQuantity: round2(thisDispQty),
          thisDeliveryCartons: thisDispCtn,
          totalOrderQuantity: round2(orderQty),
          totalOrderCartons: orderCtn,
          totalShippedQuantity: round2(cumulativeQty),
          totalShippedCartons: cumulativeCtn,
          balanceQuantity: balAfter,
          balanceAfterThisDelivery: balAfter,
          balanceCartons: balCtnAfter,
          isCompleted: completed,
          completionPercent: pct,
        };
      });

      const totalDispatchQuantity = lines.reduce((sum: number, l: any) => sum + (Number(l.quantity) || 0), 0);
      const totalDispatchCartons = sumPacks(lines.map((l: any) => l.cartons));

      const totalOrderQuantity = salesOrdersSummary.reduce((sum: number, s: any) => sum + s.totalOrderQuantity, 0);
      const totalOrderCartons = sumPacks(salesOrdersSummary.map(s => s.totalOrderCartons));
      const totalPreviousQuantity = salesOrdersSummary.reduce((sum: number, s: any) => sum + s.previousDispatchedQuantity, 0);
      const totalPreviousCartons = sumPacks(salesOrdersSummary.map(s => s.previousDispatchedCartons));
      const totalDeliveredQuantity = salesOrdersSummary.reduce((sum: number, s: any) => sum + s.totalShippedQuantity, 0);
      const totalDeliveredCartons = sumPacks(salesOrdersSummary.map(s => s.totalShippedCartons));
      const totalBalanceQuantity = salesOrdersSummary.reduce((sum: number, s: any) => sum + s.balanceQuantity, 0);
      const totalBalanceCartons = sumPacks(salesOrdersSummary.map(s => s.balanceCartons));

      const isCompleted = totalOrderQuantity > 0 && totalBalanceQuantity <= 0.001;
      const completionPercent = totalOrderQuantity > 0
        ? Math.min(100, Math.round((totalDeliveredQuantity / totalOrderQuantity) * 100))
        : (totalDispatchQuantity > 0 ? 100 : 0);

      const primaryUom = lines[0]?.uomCode || salesOrdersSummary[0]?.uom || this.resolveDivisionDefaultUom(headerDivision) || 'GRS';
      const primaryPackagingUnit = lines[0]?.packagingUnit || salesOrdersSummary[0]?.packagingUnit || (primaryUom === 'M' || primaryUom === 'KG' ? 'Coils' : 'CTN');

      // Item summary breakdown with full point-in-time ordered / previous / this / cumulative / balance metrics
      const itemsSummary = lines.map((l: any) => ({
        itemId: l.itemId,
        itemCode: l.itemCode || '-',
        itemName: l.itemName || 'Product',
        socNumber: l.socNumber,
        orderedQuantity: Number(l.orderQuantity || 0),
        orderedCartons: l.orderCartons,
        previousDispatchedQuantity: Number(l.previousDispatchedQuantity || 0),
        previousDispatchedCartons: l.previousDispatchedCartons,
        dispatchedQuantity: Number(l.quantity) || 0,
        dispatchedCartons: l.cartons,
        totalShippedQuantity: Number(l.cumulativeDispatchedQuantity ?? l.quantity ?? 0),
        totalShippedCartons: l.cumulativeDispatchedCartons,
        balanceQuantity: Number(l.balanceQuantity || 0),
        balanceCartons: l.balanceCartons,
        isCompleted: Boolean(l.isFinalDispatch),
        completionPercent: Number(l.completionPercent ?? 0),
        packagingUnit: l.packagingUnit || primaryPackagingUnit,
        packagingSize: l.packagingSize,
        uom: l.uomCode || primaryUom,
      }));

      const linkedInvoice = invoicedByDeliveryMap.get(sd.id) || null;
      const headerSocNum = sd.salesOrder?.orderNumber ? String(sd.salesOrder.orderNumber).trim() : '';
      const headerSoItems = headerSocNum ? (soItemsMap.get(headerSocNum) || []) : [];
      const leanOrderItems = headerSoItems.map((soi: any) => {
        const meta = this.resolvePackagingMeta({
          soItemUom: soi.uom_code,
          itemBaseUom: soi.base_uom_code,
          itemSalesUom: soi.sales_uom_code,
          packagingType: soi.packaging_type,
          rawPackagingSize: soi.packaging_size,
          rawPackagingUnit: soi.packaging_unit,
          itemCode: soi.item_code,
          division: headerDivision || { divisionCode: soi.division_code, name: soi.division_name },
        });
        const oQty = round2(Number(soi.order_qty || 0));
        return {
          id: soi.soi_id || undefined,
          itemId: soi.item_id,
          itemCode: soi.item_code || null,
          itemName: soi.item_name || null,
          quantity: oQty,
          packageQuantity: this.calcPackagesCount(oQty, meta.packagingSize),
          uom: { code: meta.uomCode },
          uomCode: meta.uomCode,
          packagingSize: meta.packagingSize,
          packagingUnit: meta.packagingUnit,
        };
      });
      const leanSalesOrder = sd.salesOrder ? {
        id: sd.salesOrder.id,
        orderNumber: sd.salesOrder.orderNumber,
        customerPo: sd.salesOrder.customerPo,
        divisionId: sd.salesOrder.divisionId,
        sectionId: sd.salesOrder.sectionId,
        division: sd.salesOrder.division,
        section: sd.salesOrder.section,
        items: leanOrderItems,
      } : null;

      return {
        ...sd,
        salesOrder: leanSalesOrder,
        stockPostingPending: unposted.has(sd.id),
        stockPostingVerified: postings.get(sd.id)?.state === 'COMPLETE',
        lines,
        salesOrderNumber: sd.salesOrder?.orderNumber || (delSocs.length > 0 ? delSocs.join(', ') : null),
        salesOrderNumbers: delSocs,
        salesOrdersSummary,
        divisionId: sd.salesOrder?.divisionId || sd.divisionId || null,
        divisionCode: sd.salesOrder?.division?.divisionCode || null,
        divisionName: sd.salesOrder?.division?.name || null,
        sectionName: sd.salesOrder?.section?.name || null,
        primaryUom,
        primaryPackagingUnit,
        totalPreviousQuantity: round2(totalPreviousQuantity),
        totalPreviousCartons,
        totalDispatchQuantity: round2(totalDispatchQuantity),
        totalDispatchCartons,
        equivalentCoils: primaryUom === 'M' && lines.every((line: any) => line.uomCode === 'M') ? totalDispatchCartons : null,
        totalOrderQuantity: round2(totalOrderQuantity),
        totalOrderCartons,
        totalDeliveredQuantity: round2(totalDeliveredQuantity),
        totalDeliveredCartons,
        totalBalanceQuantity: round2(totalBalanceQuantity),
        totalBalanceCartons,
        completionPercent,
        isCompleted,
        itemsSummary,
        invoicedInvoice: linkedInvoice,
        invoicedInvoiceNo: linkedInvoice?.invoiceNo || null,
        isInvoiced: Boolean(linkedInvoice),
      };
    });
  }

  async findOne(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<any> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      throw new BadRequestException(`Invalid ID format: ${id}`);
    }
    const where: any = { id };
    if (companyId) where.companyId = companyId;
    const delivery = await this.repo.findOne({
      where,
      relations: [
        'customer',
        'salesOrder',
        'salesOrder.division',
        'salesOrder.section',
        'salesOrder.items',
        'salesOrder.items.item',
        'salesOrder.items.item.baseUom',
        'salesOrder.items.item.salesUom',
        'salesOrder.items.uom',
        'lines',
        'lines.item',
        'lines.item.baseUom',
        'lines.item.salesUom',
        'lines.uom',
        'warehouse',
      ],
    });
    if (!delivery) throw new NotFoundException(`Sales delivery with ID '${id}' not found`);

    // PROMPT #27 — inherits the source order's division (TEST E).
    assertDivisionInScope(delivery.salesOrder?.divisionId, allowedDivisionIds);

    let relatedInvoices: any[] = [];
    try {
      relatedInvoices = await this.invoiceRepo.find({
        where: { salesDeliveryId: delivery.id, companyId: delivery.companyId },
        order: { createdAt: 'DESC' },
      });
      if (relatedInvoices.length === 0 && delivery.salesOrderId) {
        relatedInvoices = await this.invoiceRepo.find({
          where: { salesOrderId: delivery.salesOrderId, companyId: delivery.companyId },
          order: { createdAt: 'DESC' },
        });
      }
    } catch {
      relatedInvoices = [];
    }

    const [enriched] = await this.enrichDeliveriesWithSocData([delivery]);
    const activeDeliveryInvoice =
      relatedInvoices.find(
        (inv) =>
          inv.salesDeliveryId === delivery.id &&
          String(inv.status || '').toLowerCase() !== 'cancelled',
      ) || enriched?.invoicedInvoice || null;

    return Object.assign(delivery, enriched, {
      relatedInvoices,
      invoicedInvoice: activeDeliveryInvoice,
      invoicedInvoiceNo: activeDeliveryInvoice?.invoiceNo || null,
      isInvoiced: Boolean(activeDeliveryInvoice),
      salesOrderNumber: enriched?.salesOrderNumber || delivery.salesOrder?.orderNumber || null,
      divisionName: delivery.salesOrder?.division?.name || null,
      sectionName: delivery.salesOrder?.section?.name || null,
    });
  }

  async update(
    id: string, dto: any, userId?: string, companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    req?: any,
  ): Promise<SalesDelivery> {
    const delivery = await this.findOne(id, companyId, allowedDivisionIds);
    const statusUpper = String(delivery.status || 'DRAFT').toUpperCase();
    const isDraft = statusUpper === 'DRAFT';
    const isAdmin = req ? await isAdministratorRequest(req, this.repo.manager) : false;

    if (!isDraft) {
      if (!isAdmin) {
        throw new BadRequestException('Can only update deliveries in DRAFT status');
      }
      if (statusUpper === 'CANCELLED') {
        throw new BadRequestException('Cancelled deliveries cannot be edited.');
      }
      // H7: an Administrator override edit needs a recorded reason.
      if (String(dto?.adminOverrideReason || '').trim().length < MIN_OVERRIDE_REASON_LENGTH) {
        throw new BadRequestException(
          `A reason of at least ${MIN_OVERRIDE_REASON_LENGTH} characters is required to edit a ${delivery.status} delivery note.`,
        );
      }
    }
    const adminOverrideReason = String(dto?.adminOverrideReason || '').trim();
    if (dto && 'adminOverrideReason' in dto) delete dto.adminOverrideReason;

    const isUuid = (val?: string | null): boolean =>
      typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
    const safeUserId = await this.resolveDeliveryAuditUserId(userId, req);

    let subtotal = Number(delivery.subtotal || 0);
    let taxAmount = Number(delivery.taxAmount || 0);
    let totalAmount = Number(delivery.totalAmount || 0);

    // Admin Override safety: once a delivery has posted stock (CONFIRMED, or
    // legacy rows in stock_ledger), the stock ledger, inventory_balances and
    // the SOC shipped quantities were all derived from its lines. Re-posting a
    // changed item / quantity / UOM / warehouse would need a full reversal, so
    // those changes are blocked here; prices, tax, dates, carrier, notes and
    // other header details remain editable.
    const existingLines: any[] = (await this.lineRepo.find({ where: { deliveryId: id } })) || [];
    let stockPosted = statusUpper === 'CONFIRMED';
    if (!stockPosted && !isDraft) {
      try {
        const rows = await this.repo.manager.query(
          `SELECT 1 FROM stock_ledger WHERE reference_type = 'SALES_DELIVERY' AND reference_id = $1 LIMIT 1`,
          [id],
        );
        stockPosted = Array.isArray(rows) && rows.length > 0;
      } catch {
        stockPosted = false;
      }
    }
    if (stockPosted) {
      const blocked: string[] = [];
      if (isUuid(dto.warehouseId) && dto.warehouseId !== delivery.warehouseId) blocked.push('warehouse');
      if (dto.salesOrderId !== undefined && (dto.salesOrderId || null) !== (delivery.salesOrderId || null)) {
        blocked.push('linked sales order');
      }
      if (Array.isArray(dto.lines) && dto.lines.length > 0) {
        const socTag = (desc: any) => {
          const m = String(desc || '').match(/\[SOC:\s*([^\]]+)\]/i);
          if (m) return m[1].trim().toUpperCase();
          // Untagged lines belong to the header SOC.
          return String(delivery.salesOrder?.orderNumber || delivery.salesOrderNumber || '').toUpperCase();
        };
        const sig = (l: any) =>
          [
            l.itemId || '',
            l.uomId || '',
            (isUuid(l.warehouseId) ? l.warehouseId : delivery.warehouseId) || '',
            (Math.round(Number(l.quantity || 0) * 10000) / 10000).toFixed(4),
            socTag(l.description ?? l.itemName),
            deliveryLineBatchKey(l.description ?? l.itemName),
          ].join('|');
        const before = existingLines.map(sig).sort();
        const after = dto.lines.map(sig).sort();
        if (before.length !== after.length || before.some((v, i) => v !== after[i])) {
          blocked.push('line items, quantities, UOM, packed batch or SOC allocation');
        }
      }
      if (blocked.length > 0) {
        throw new BadRequestException(
          `Delivery ${delivery.deliveryNumber} has already posted stock, so its ${blocked.join(', ')} cannot be changed by an override edit. ` +
            'Prices, tax, dates, carrier, tracking, gate pass and notes can still be edited. ' +
            'To change goods or quantities, record a Sales Return for this delivery and issue a new delivery note.',
        );
      }
    }

    // SOC Packing Checkpoint on edited lines (stock not yet posted).
    let packingGate: { overridden: PackingShortfall[] } = { overridden: [] };
    if (!stockPosted && Array.isArray(dto.lines) && dto.lines.length > 0) {
      packingGate = await this.assertSocPackingCheckpoint({
        companyId: delivery.companyId,
        lines: dto.lines.map((l: any, idx: number) => ({ ...l, description: l.description || l.itemName, lineNumber: idx + 1 })),
        headerSalesOrderId: dto.salesOrderId !== undefined ? dto.salesOrderId : delivery.salesOrderId,
        excludeDeliveryId: id,
        packingOverride: dto.packingOverride,
        packingOverrideReason: dto.packingOverrideReason,
        req,
      });
    }
    if (Array.isArray(dto.lines) && dto.lines.length > 0) {
      if (stockPosted) {
        // Posted lines keep their stored style unless the override edit names one.
        dto.lines.forEach((l: any) => {
          const ex = existingLines.find((e) => e.id === l?.id);
          if (!l.packingStyle && ex?.packingStyle) l.packingStyle = ex.packingStyle;
          l.packingStyle = normalizePackingStyle(l.packingStyle) || null;
        });
      } else {
        dto.lines.forEach((l: any) => {
          if (!l.description && l.itemName) l.description = l.itemName;
        });
        await this.assertPackedBatchLines({
          companyId: delivery.companyId,
          lines: dto.lines,
          headerSalesOrderId: dto.salesOrderId !== undefined ? dto.salesOrderId : delivery.salesOrderId,
          excludeDeliveryId: id,
          packingOverride: packingGate.overridden.length > 0,
          req,
        });
        await this.applyPackingStyles({
          companyId: delivery.companyId,
          lines: dto.lines,
          headerSalesOrderId: dto.salesOrderId !== undefined ? dto.salesOrderId : delivery.salesOrderId,
          excludeDeliveryId: id,
          packingOverride: dto.packingOverride,
          req,
        });
      }
    }

    let pendingLines: SalesDeliveryLine[] | null = null;
    if (dto.lines && Array.isArray(dto.lines) && dto.lines.length > 0) {
      subtotal = 0;
      taxAmount = 0;
      totalAmount = 0;

      // Reuse existing line ids (sales_return_lines.sales_delivery_line_id
      // points at them) — match on the id sent by the client first, then on
      // the first unused line for the same item.
      const existingIds = new Set(existingLines.map((l) => l.id));
      const claimed = new Set<string>();
      const claimId = (l: any): string | undefined => {
        if (typeof l?.id === 'string' && existingIds.has(l.id) && !claimed.has(l.id)) {
          claimed.add(l.id);
          return l.id;
        }
        const match = existingLines.find((ex) => ex.itemId && ex.itemId === l?.itemId && !claimed.has(ex.id));
        if (match) {
          claimed.add(match.id);
          return match.id;
        }
        return undefined;
      };

      const newLines = dto.lines.map((l: any, idx: number) => {
        const reusedId = claimId(l);
        const qty = Number(l.quantity || 0);
        const rate = Number(l.unitPrice || l.rate || 0);
        const lSub = qty * rate;
        const lTax = Number(l.taxAmount || 0);
        const lTot = Number(l.lineTotal || (lSub + lTax));
        subtotal += lSub;
        taxAmount += lTax;
        totalAmount += lTot;

        return this.lineRepo.create({
          ...(reusedId ? { id: reusedId } : {}),
          deliveryId: id,
          lineNumber: idx + 1,
          itemId: isUuid(l.itemId) ? l.itemId : null,
          description: l.description || l.itemName || null,
          quantity: qty,
          uomId: isUuid(l.uomId) ? l.uomId : null,
          packingStyle: l.packingStyle || null,
          warehouseId: isUuid(l.warehouseId) ? l.warehouseId : (isUuid(delivery.warehouseId) ? delivery.warehouseId : null),
          unitPrice: rate,
          taxAmount: lTax,
          lineTotal: lTot,
        });
      });

      pendingLines = newLines;
    }

    const lineChangeSummary =
      !isDraft && Array.isArray(dto.lines) && dto.lines.length > 0
        ? await describeLineChanges(this.repo.manager, existingLines, dto.lines)
        : '';

    // Lines and header are written together: a failure part-way must never
    // leave the delivery with its old lines deleted and no new ones.
    const writeDelivery = async (deliveryRepo: Repository<SalesDelivery>, linesRepo: Repository<SalesDeliveryLine>) => {
      if (pendingLines) {
        await linesRepo.delete({ deliveryId: id });
        await linesRepo.save(pendingLines);
      }
      // Only editable delivery fields are written. The creator is set once on insert.
      await deliveryRepo.update(id, {
        salesOrderId: dto.salesOrderId !== undefined ? (dto.salesOrderId || null) : delivery.salesOrderId,
        customerPo: dto.customerPo !== undefined ? (dto.customerPo || null) : delivery.customerPo,
        deliveryDate: dto.deliveryDate ? dto.deliveryDate : delivery.deliveryDate,
        expectedDate: dto.expectedDate ? dto.expectedDate : null,
        warehouseId: isUuid(dto.warehouseId) ? dto.warehouseId : delivery.warehouseId,
        shipToAddress: dto.shipToAddress !== undefined ? (dto.shipToAddress || null) : delivery.shipToAddress,
        carrier: dto.carrier !== undefined ? (dto.carrier || null) : delivery.carrier,
        trackingNumber: dto.trackingNumber !== undefined ? (dto.trackingNumber || null) : delivery.trackingNumber,
        gatePassNumber: dto.gatePassNumber !== undefined ? (dto.gatePassNumber ? String(dto.gatePassNumber).trim() : null) : delivery.gatePassNumber,
        notes: dto.notes !== undefined ? (dto.notes || null) : delivery.notes,
        subtotal,
        taxAmount,
        totalAmount,
        updatedBy: safeUserId,
      });
    };
    if (typeof (this.repo.manager as any)?.transaction === 'function') {
      await this.repo.manager.transaction(async (m) => {
        const locked = await m.findOne(SalesDelivery, {
          where: { id, companyId: delivery.companyId }, lock: { mode: 'pessimistic_write' },
        });
        if (!locked || locked.status !== delivery.status) {
          throw new ConflictException('Delivery status changed. Refresh before editing.');
        }
        const txDelivery = m.getRepository(SalesDelivery);
        const txLines = m.getRepository(SalesDeliveryLine);
        return writeDelivery(
          typeof txDelivery?.update === 'function' ? txDelivery : this.repo,
          typeof txLines?.delete === 'function' ? txLines : this.lineRepo,
        );
      });
    } else {
      await writeDelivery(this.repo, this.lineRepo);
    }

    await this.recordPackingOverride(req, delivery, dto.packingOverrideReason, packingGate.overridden, 'update');

    if (!isDraft && isAdmin) {
      await recordAdminOverrideAudit(this.repo.manager, {
        actor: extractAuditActor(req),
        targetType: 'SALES_DELIVERY',
        targetId: delivery.id,
        targetName: delivery.deliveryNumber,
        previousStatus: delivery.status,
        details:
          `Admin override edited sales delivery ${delivery.deliveryNumber} ` +
          `(Total: ${Number(delivery.totalAmount || 0)} -> ${totalAmount}; stock posted: ${stockPosted ? 'yes, stock unchanged' : 'no'}). ` +
          `Reason: ${adminOverrideReason}.` +
          (lineChangeSummary ? ` ${lineChangeSummary}` : ''),
      });
    }

    return this.findOne(id, companyId, allowedDivisionIds);
  }

  /**
   * Apply a uniform tax percentage (e.g., 18% GST or 0% Tax-Free) across all lines
   * of an active delivery note and recalculate line & header totals atomically.
   */
  async applyTaxRate(
    id: string,
    taxPercent: number = 18,
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ): Promise<SalesDelivery> {
    const ratePct = Number(taxPercent);
    if (!Number.isFinite(ratePct) || ratePct < 0 || ratePct > 100) {
      throw new BadRequestException('Tax percentage must be between 0 and 100');
    }

    const delivery = await this.findOne(id, companyId, allowedDivisionIds);
    const statusUpper = String(delivery.status || '').toUpperCase();
    if (statusUpper === 'CANCELLED') {
      throw new BadRequestException('Cannot apply tax to a cancelled delivery note');
    }

    const lines = await this.lineRepo.find({
      where: { deliveryId: id },
      order: { lineNumber: 'ASC' },
    });
    if (lines.length === 0) {
      throw new BadRequestException('Delivery has no lines to update tax on');
    }

    const safeUserId = await this.resolveDeliveryAuditUserId(userId);

    let subtotal = 0;
    let taxAmount = 0;
    let totalAmount = 0;

    for (const line of lines) {
      const qty = Number(line.quantity || 0);
      const unitPrice = Number(line.unitPrice || 0);
      const lineSub = Math.round(qty * unitPrice * 100) / 100;
      const lineTax = Math.round(lineSub * (ratePct / 100) * 100) / 100;
      const lineTotal = Math.round((lineSub + lineTax) * 100) / 100;
      await this.lineRepo.update(line.id, {
        taxAmount: lineTax,
        lineTotal,
      });
      subtotal += lineSub;
      taxAmount += lineTax;
      totalAmount += lineTotal;
    }

    await this.repo.update(id, {
      subtotal: Math.round(subtotal * 100) / 100,
      taxAmount: Math.round(taxAmount * 100) / 100,
      totalAmount: Math.round(totalAmount * 100) / 100,
      updatedBy: safeUserId,
    });

    return this.findOne(id, companyId, allowedDivisionIds);
  }

  async ship(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<SalesDelivery> {
    const delivery = await this.findOne(id, companyId, allowedDivisionIds);
    const auditUserId = await this.resolveDeliveryAuditUserId(userId);
    await this.repo.manager.transaction(async (manager) => {
      const locked = await manager.findOne(SalesDelivery, {
        where: { id, companyId: delivery.companyId }, lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new NotFoundException('Delivery not found');
      if (locked.status !== 'CONFIRMED') {
        throw new BadRequestException('Confirm and post stock-out before marking the delivery as shipped.');
      }
      if ((await inspectDeliveryStock(manager, [id])).get(id)?.state !== 'COMPLETE') {
        throw new ConflictException('Full stock-out could not be verified. Reconcile the delivery before shipping.');
      }
      await manager.update(SalesDelivery, id, {
        status: 'SHIPPED', updatedBy: auditUserId,
      });
    });
    return this.findOne(id, companyId, allowedDivisionIds);
  }

  async deliver(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<SalesDelivery> {
    const delivery = await this.findOne(id, companyId, allowedDivisionIds);
    const auditUserId = await this.resolveDeliveryAuditUserId(userId);
    await this.repo.manager.transaction(async (manager) => {
      const locked = await manager.findOne(SalesDelivery, {
        where: { id, companyId: delivery.companyId }, lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new NotFoundException('Delivery not found');
      if (!isDispatchedDnStatus(locked.status)) {
        throw new BadRequestException('Confirm and post stock-out before acknowledging delivery.');
      }
      const posting = (await inspectDeliveryStock(manager, [id])).get(id);
      if (posting?.state !== 'COMPLETE') {
        throw new ConflictException('Full stock-out could not be verified. Confirm or reconcile the delivery before acknowledging it.');
      }
      if (locked.status !== 'DELIVERED') {
        await manager.update(SalesDelivery, id, {
          status: 'DELIVERED', updatedBy: auditUserId,
        });
      }
    });
    return this.findOne(id, companyId, allowedDivisionIds);
  }

  async confirm(
    id: string,
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    overrideOptions?: {
      creditOverride?: boolean;
      creditOverrideReason?: string;
      packingOverride?: boolean;
      packingOverrideReason?: string;
      stockOverride?: boolean;
      stockOverrideReason?: string;
    },
    req?: any,
  ): Promise<SalesDelivery> {
    const delivery = await this.findOne(id, companyId, allowedDivisionIds);
    // Stock override (negative finished-goods stock) is an Administrator decision with a reason.
    let stockOverrideAllowed = false;
    if (overrideOptions?.stockOverride === true) {
      const isAdmin = req ? await isAdministratorRequest(req, this.repo.manager) : false;
      if (!isAdmin) {
        throw new ForbiddenException('Only an Administrator or Super Administrator can override insufficient finished-goods stock.');
      }
      const reason = String(overrideOptions.stockOverrideReason || '').trim();
      if (reason.length < MIN_OVERRIDE_REASON_LENGTH) {
        throw new BadRequestException(
          `An override reason of at least ${MIN_OVERRIDE_REASON_LENGTH} characters is required to dispatch without sufficient stock.`,
        );
      }
      stockOverrideAllowed = true;
    }
    const stockShortfalls: string[] = [];

    // H1: the SOC packing checkpoint and the SOC over-dispatch check run INSIDE
    // the confirm transaction below, after the delivery and its Sales Orders are
    // locked, so two concurrent confirmations of the same SOC cannot both pass.
    let packingGate: { overridden: PackingShortfall[] } = { overridden: [] };
    let overDispatchOverridden: SocOverDispatch[] = [];

    const safeUserId = await this.resolveDeliveryAuditUserId(userId, req);

    // C4: ledger rows, balance deductions and the CONFIRMED status are written
    // in ONE transaction while the delivery row is locked. A second concurrent
    // confirm waits for the lock, then sees CONFIRMED and does nothing; a
    // failure on any line (e.g. insufficient stock) rolls back every line.
    const didConfirm = await this.repo.manager.transaction(async (manager: EntityManager) => {
      const locked = await manager
        .getRepository(SalesDelivery)
        .createQueryBuilder('d')
        .setLock('pessimistic_write')
        .where('d.id = :id AND d.company_id = :companyId', { id, companyId: delivery.companyId })
        .getOne();
      if (!locked) {
        throw new NotFoundException(`Delivery ${delivery.deliveryNumber} not found`);
      }
      const status = String(locked.status || '').toUpperCase();
      if (status !== 'DRAFT' && !isDispatchedDnStatus(status)) {
        throw new BadRequestException('This delivery cannot be confirmed in its current status.');
      }

      const posting = (await inspectDeliveryStock(manager, [id])).get(id)!;
      if (posting.state === 'INCOMPLETE' || (status === 'CONFIRMED' && posting.state !== 'COMPLETE')) {
        throw new ConflictException('Existing stock-out does not match every delivery line. Reconcile the ledger before confirming.');
      }
      if (posting.state === 'COMPLETE' && isDispatchedDnStatus(status)) return false;

      const lines = await manager.find(SalesDeliveryLine, { where: { deliveryId: id } });
      if (!lines.length) throw new BadRequestException('Delivery has no lines to confirm');
      if (posting.invalidLines.length) {
        throw new BadRequestException(`Invalid item, warehouse, quantity, or UOM on delivery lines: ${posting.invalidLines.map((n) => n ?? 'unnumbered').join(', ')}`);
      }

      if (posting.state === 'UNPOSTED') {
        // H1: over-dispatch against the SOC ordered quantity, for EVERY SOC item.
        // Locks the affected Sales Orders first (FOR UPDATE, in id order).
        if (typeof (manager as any).query === 'function') {
          const overDispatch = await findSocOverDispatch(manager, locked.companyId, locked.salesOrderId, delivery.id, lines);
          if (overDispatch.length > 0) {
            if (overrideOptions?.packingOverride !== true) {
              throw new BadRequestException({
                code: SOC_OVER_DISPATCH,
                message: overDispatch.map((o) => o.message).join(' '),
                overDispatch,
              });
            }
            await this.assertSuperAdminDispatchOverride(req, overrideOptions?.packingOverrideReason);
            overDispatchOverridden = overDispatch;
          }
        }
        // SOC Packing Checkpoint (packing-governed items), under the same locks.
        packingGate = await this.assertSocPackingCheckpoint({
          companyId: locked.companyId,
          lines,
          headerSalesOrderId: locked.salesOrderId,
          excludeDeliveryId: delivery.id,
          packingOverride: overrideOptions?.packingOverride,
          packingOverrideReason: overrideOptions?.packingOverrideReason,
          req,
          manager,
        });
        // Packing Style: required when the SOC item has 2+ ready styles; capped per style.
        const storedStyles = lines.map((l) => l.packingStyle || null);
        await this.assertPackedBatchLines({
          companyId: locked.companyId,
          lines,
          headerSalesOrderId: locked.salesOrderId,
          excludeDeliveryId: delivery.id,
          packingOverride: packingGate.overridden.length > 0,
          req,
          manager,
        });
        await this.applyPackingStyles({
          companyId: locked.companyId,
          lines,
          headerSalesOrderId: locked.salesOrderId,
          excludeDeliveryId: delivery.id,
          packingOverride: overrideOptions?.packingOverride,
          req,
        });
        for (let i = 0; i < lines.length; i++) {
          if ((lines[i].packingStyle || null) !== storedStyles[i] && typeof (manager as any).update === 'function') {
            await manager.update(SalesDeliveryLine, { id: lines[i].id }, { packingStyle: lines[i].packingStyle || null });
          }
        }
      }

      // H4: credit policy is evaluated INSIDE the confirmation transaction,
      // serialized per customer, so two concurrent confirmations cannot both
      // pass the limit; an Administrator override is audited in this transaction.
      let creditOverrideNote: string | null = null;
      if (this.customerCreditService) {
        if (typeof (manager as any).query === 'function') {
          await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
            `${locked.companyId}|CUSTOMER_CREDIT|${locked.customerId}`,
          ]);
        }
        const { overrideAuditNote } = await this.customerCreditService.assertAllowedOrOverride({
          companyId: locked.companyId,
          customerId: locked.customerId,
          proposedAmount: Number(locked.totalAmount) || 0,
          documentLabel: `Confirm Delivery ${delivery.deliveryNumber}`,
          creditOverride: overrideOptions?.creditOverride,
          creditOverrideReason: overrideOptions?.creditOverrideReason,
          userId,
          req,
          manager,
          targetType: 'SALES_DELIVERY',
          targetId: delivery.id,
        });
        creditOverrideNote = overrideAuditNote;
      }

      if (posting.state === 'UNPOSTED') {
        // Lock balances in a fixed order to avoid deadlocks between deliveries.
        const postings = [...posting.lines].sort((a, b) =>
          `${a.itemId}|${a.warehouseId}`.localeCompare(`${b.itemId}|${b.warehouseId}`),
        );

        // C5: never take finished-goods stock below zero without an audited
        // Administrator override. Checked per item + warehouse (all lines added
        // together) against the total on hand across batch and unbatched rows.
        const need = new Map<string, { itemId: string; warehouseId: string; qty: number; label: string }>();
        for (const p of postings) {
          const key = `${p.itemId}|${p.warehouseId}`;
          const cur = need.get(key) || { itemId: String(p.itemId), warehouseId: p.warehouseId, qty: 0, label: p.itemId };
          cur.qty += p.quantity;
          need.set(key, cur);
        }
        if (typeof (manager as any).query === 'function') {
          for (const n of need.values()) {
            const rows: any[] = await manager.query(
              `SELECT COALESCE(SUM(on_hand), 0)::float AS on_hand
                 FROM inventory_balances
                WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3 AND status = 'ACTIVE'`,
              [locked.companyId, n.itemId, n.warehouseId],
            );
            if (!Array.isArray(rows)) continue; // balance not readable here (e.g. isolated tests)
            const onHand = Number(rows[0]?.on_hand ?? 0);
            if (Number.isFinite(onHand) && onHand + 0.0001 < n.qty) {
              const codeRows: any = await manager.query(`SELECT item_code FROM items WHERE id = $1`, [n.itemId]);
              const it = Array.isArray(codeRows) ? codeRows[0] : undefined;
              stockShortfalls.push(
                `Item ${it?.item_code || n.label}: on hand ${Math.round(onHand * 100) / 100}, required ${Math.round(n.qty * 100) / 100} (base units).`,
              );
            }
          }
        }
        if (stockShortfalls.length > 0 && !stockOverrideAllowed) {
          throw new BadRequestException({
            code: INSUFFICIENT_FG_STOCK,
            message: `Insufficient finished-goods stock to confirm ${delivery.deliveryNumber}. ${stockShortfalls.join(' ')}`,
            shortfalls: stockShortfalls,
          });
        }

        for (const p of postings) {
          const txDate = locked.deliveryDate ? new Date(locked.deliveryDate) : new Date();
          await this.ledgerService.create({
            companyId: locked.companyId,
            transactionType: 'SALES_DELIVERY',
            transactionDate: txDate,
            itemId: p.itemId as string,
            warehouseId: p.warehouseId,
            quantity: p.quantity,
            uomId: p.uomId,
            direction: 'OUT',
            referenceType: 'SALES_DELIVERY',
            referenceId: delivery.id,
            referenceNumber: delivery.deliveryNumber,
            notes: `Sales delivery ${locked.deliveryNumber} confirmed (${p.rawQuantity} ${p.lineUom} = ${p.quantity} ${p.baseUom})`,
            createdBy: isUuid(userId) ? userId : undefined,
          }, manager);

          await this.balanceService.updateBalance(
            locked.companyId,
            p.itemId as string,
            p.warehouseId,
            null,
            null,
            p.uomId,
            p.quantity,
            'OUT',
            manager,
            stockOverrideAllowed && stockShortfalls.length > 0,
          );
        }
        if ((await inspectDeliveryStock(manager, [id])).get(id)?.state !== 'COMPLETE') {
          throw new ConflictException('Stock-out does not match the delivery lines. Confirmation was rolled back.');
        }
      }

      if (creditOverrideNote) {
        delivery.notes = locked.notes ? `${locked.notes}\n${creditOverrideNote}` : creditOverrideNote;
      }
      await manager.update(SalesDelivery, delivery.id, {
        status: 'CONFIRMED',
        updatedBy: safeUserId,
        ...(creditOverrideNote ? { notes: delivery.notes } : {}),
      });

      // C2: SOC shipped quantities, line and order statuses are re-derived from
      // the dispatched delivery lines in THIS transaction. Any failure rolls the
      // whole confirmation back; nothing is incremented, so nothing can double count.
      if (typeof (manager as any).query === 'function') {
        const orderIds = await resolveAffectedOrderIds(manager, locked.companyId, locked.salesOrderId, lines);
        await recomputeSocFulfilment(manager, orderIds);
      }

      if (stockOverrideAllowed && stockShortfalls.length > 0) {
        await recordAdminOverrideAudit(manager, {
          actor: extractAuditActor(req),
          action: 'ADMIN_OVERRIDE_STOCK',
          targetType: 'SALES_DELIVERY',
          targetId: delivery.id,
          targetName: delivery.deliveryNumber,
          previousStatus: String(locked.status || ''),
          details:
            `Administrator confirmed ${delivery.deliveryNumber} without sufficient finished-goods stock. ` +
            `Reason: ${String(overrideOptions?.stockOverrideReason || '').trim()}. ${stockShortfalls.join(' ')}`,
        });
      }
      if (overDispatchOverridden.length > 0) {
        await recordAdminOverrideAudit(manager, {
          actor: extractAuditActor(req),
          action: 'ADMIN_OVERRIDE_DISPATCH',
          targetType: 'SALES_DELIVERY',
          targetId: delivery.id,
          targetName: delivery.deliveryNumber,
          previousStatus: String(locked.status || ''),
          details:
            `Super Administrator emergency override of the SOC over-dispatch check on confirm of ${delivery.deliveryNumber}. ` +
            `Reason: ${String(overrideOptions?.packingOverrideReason || '').trim()}. ` +
            overDispatchOverridden.map((o) => o.message).join(' '),
        });
      }
      return true;
    });

    if (!didConfirm) {
      // A verified confirmation or delivery acknowledgement is already in place.
      return this.findOne(id, companyId, allowedDivisionIds);
    }

    delivery.status = 'CONFIRMED';
    delivery.updatedBy = safeUserId;
    delivery.stockPostingVerified = true;
    delivery.stockPostingPending = false;
    await this.recordPackingOverride(
      req,
      { id: delivery.id, deliveryNumber: delivery.deliveryNumber, status: 'CONFIRMED' },
      overrideOptions?.packingOverrideReason,
      packingGate.overridden,
      'confirm',
    );

    return delivery;
  }

  async convertToInvoice(
    id: string,
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    options?: { invoiceDate?: string; dueDate?: string; paymentTerms?: string; notes?: string },
  ): Promise<SalesInvoice> {
    const delivery = await this.findOne(id, companyId, allowedDivisionIds);
    const statusUpper = String(delivery.status || '').toUpperCase();
    if (statusUpper !== 'CONFIRMED' && statusUpper !== 'DELIVERED' && statusUpper !== 'SHIPPED') {
      throw new BadRequestException('Can only create invoices for DELIVERED, SHIPPED, or CONFIRMED deliveries');
    }

    // Strict per-Delivery Note duplicate prevention (ignores cancelled/soft-deleted invoices)
    const existingForDelivery = await this.invoiceRepo.findOne({
      where: { salesDeliveryId: delivery.id, companyId: delivery.companyId },
      order: { createdAt: 'DESC' },
    });
    if (existingForDelivery && String(existingForDelivery.status || '').toLowerCase() !== 'cancelled') {
      throw new BadRequestException(
        `Delivery Note ${delivery.deliveryNumber} has already been converted to Sales Invoice ${existingForDelivery.invoiceNo}`,
      );
    }

    await ensureSalesInvoiceSchema(this.repo.manager, this.logger);

    const { subtotal, taxAmount, totalAmount, lines } = computeDeliveryInvoiceTotalsAndLines(delivery);

    // Resolve Customer payment terms / credit days from master & sales customer records
    let customerPaymentTerms: string | null = null;
    let customerCreditDays: number = Number(delivery.customer?.creditDays || 0);
    try {
      if (this.customerMasterRepo && delivery.customer) {
        let master = await this.customerMasterRepo.findOne({
          where: { companyId: delivery.companyId, customerCode: delivery.customer.customerCode },
        });
        if (!master && delivery.customer.companyName) {
          const masters = await this.customerMasterRepo.find({
            where: { companyId: delivery.companyId },
            select: ['id', 'name', 'legalName', 'paymentTerms', 'creditDays'],
          });
          const keys = customerNameMatchKeys(delivery.customer.companyName);
          master =
            masters.find(
              (m) =>
                customerNameMatchKeys(m.name).some((k) => keys.includes(k)) ||
                customerNameMatchKeys(m.legalName).some((k) => keys.includes(k)),
            ) || null;
        }
        if (master) {
          customerPaymentTerms = master.paymentTerms || null;
          if (!customerCreditDays && master.creditDays) {
            customerCreditDays = Number(master.creditDays || 0);
          }
        }
      }
    } catch (err: any) {
      this.logger.warn(`Master customer terms lookup non-fatal error: ${err?.message || err}`);
    }

    const invoiceDate = (options?.invoiceDate && String(options.invoiceDate).slice(0, 10)) || new Date().toISOString().split('T')[0];
    const { paymentTerms, dueDate } = resolvePaymentTermsAndDueDate({
      invoiceDate,
      requestedTerms: options?.paymentTerms,
      requestedDueDate: options?.dueDate,
      customerPaymentTerms,
      customerCreditDays,
    });

    const socDisplay = delivery.salesOrderNumber || delivery.salesOrder?.orderNumber || null;
    const defaultNoteParts = [`Generated from Delivery Note ${delivery.deliveryNumber}`];
    if (delivery.gatePassNumber) defaultNoteParts.push(`Gate Pass: ${delivery.gatePassNumber}`);
    if (socDisplay) defaultNoteParts.push(`SOC: ${socDisplay}`);

    let invoiceNo = await generateNextSalesInvoiceNo(this.invoiceRepo, delivery.companyId);
    const buildInvoicePayload = (num: string) =>
      this.invoiceRepo.create({
        companyId: delivery.companyId,
        salesOrderId: delivery.salesOrderId || null,
        salesDeliveryId: delivery.id,
        deliveryNumber: delivery.deliveryNumber,
        gatePassNumber: delivery.gatePassNumber || null,
        divisionId: delivery.salesOrder?.divisionId || null,
        customerId: delivery.customerId,
        invoiceNo: num,
        invoiceDate,
        dueDate,
        paymentTerms,
        documentType: 'Tax Invoice',
        subtotal,
        discountAmount: 0,
        taxAmount,
        totalAmount,
        paidAmount: 0,
        balance: totalAmount,
        status: 'Pending',
        notes: options?.notes?.trim() || defaultNoteParts.join(' | '),
        createdBy: isUuid(userId) ? userId : null,
      });

    let savedInvoice: SalesInvoice;
    try {
      savedInvoice = await this.invoiceRepo.save(buildInvoicePayload(invoiceNo));
    } catch (err: any) {
      if (String(err?.code) === '23505' || String(err?.message || '').includes('sales_invoices_invoice_no_key')) {
        const m = invoiceNo.match(/^(SI-\d{4}-)(\d+)$/);
        invoiceNo = m
          ? `${m[1]}${String(Number(m[2]) + 1).padStart(5, '0')}`
          : `${invoiceNo}-${Date.now().toString().slice(-4)}`;
        savedInvoice = await this.invoiceRepo.save(buildInvoicePayload(invoiceNo));
      } else {
        throw err;
      }
    }

    if (lines.length > 0 && this.invoiceLineRepo) {
      try {
        const lineEntities = lines.map((l) =>
          this.invoiceLineRepo!.create({
            invoiceId: savedInvoice.id,
            lineNumber: l.lineNumber,
            itemId: l.itemId,
            itemCode: l.itemCode,
            description: l.description,
            socNumber: l.socNumber,
            quantity: l.quantity,
            uomId: l.uomId,
            uomCode: l.uomCode,
            unitPrice: l.unitPrice,
            discountAmount: l.discountAmount,
            taxRate: l.taxRate,
            taxAmount: l.taxAmount,
            lineTotal: l.lineTotal,
          }),
        );
        savedInvoice.lines = await this.invoiceLineRepo.save(lineEntities);
      } catch (err: any) {
        this.logger.warn(`Could not persist sales_invoice_lines snapshot for ${savedInvoice.invoiceNo}: ${err?.message || err}`);
      }
    }

    return Object.assign(savedInvoice, {
      customer: delivery.customer,
      salesOrder: delivery.salesOrder,
      divisionName: delivery.divisionName || delivery.salesOrder?.division?.name || null,
      socNumber: socDisplay,
    });
  }

  /**
   * Cancel a delivery note.
   *
   * A DRAFT note with no posted stock is cancelled by anyone holding the
   * permission. A note that has been dispatched (SHIPPED / DISPATCHED /
   * DELIVERED / CONFIRMED) or has posted stock can only be cancelled by an
   * Administrator / Super Administrator as a forced reversal with a reason:
   * the stock is returned, SOC fulfilment is re-derived and the action is
   * audited, all in ONE transaction. A note with a live sales invoice must have
   * that invoice cancelled first.
   */
  async cancel(
    id: string,
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    options?: { forceReversal?: boolean; reason?: string },
    req?: any,
  ): Promise<SalesDelivery> {
    const delivery = await this.findOne(id, companyId, allowedDivisionIds);
    const statusUpper = String(delivery.status || '').toUpperCase();
    if (statusUpper === 'CANCELLED') {
      throw new BadRequestException('This delivery note is already cancelled.');
    }

    const existingLedgers = await this.ledgerService?.findAll?.({
      companyId: delivery.companyId,
      referenceType: 'SALES_DELIVERY',
      referenceId: delivery.id,
    });
    const postedRows: any[] = existingLedgers?.data || [];
    const requiresForcedReversal = isDispatchedDnStatus(statusUpper) || postedRows.length > 0;
    const reason = String(options?.reason || '').trim();

    if (requiresForcedReversal) {
      const isAdmin = req ? await isAdministratorRequest(req, this.repo.manager) : false;
      if (!isAdmin) {
        throw new ForbiddenException(
          `Delivery note ${delivery.deliveryNumber} has already been dispatched and cannot be cancelled. ` +
            'Record a Sales Return, or ask an Administrator to perform a forced reversal.',
        );
      }
      if (options?.forceReversal !== true) {
        throw new BadRequestException(
          `Delivery note ${delivery.deliveryNumber} has already been dispatched. Cancelling it is a forced reversal that returns its stock; please confirm the forced reversal.`,
        );
      }
      if (reason.length < MIN_OVERRIDE_REASON_LENGTH) {
        throw new BadRequestException(
          `A reason of at least ${MIN_OVERRIDE_REASON_LENGTH} characters is required for a forced reversal.`,
        );
      }
      if (typeof this.repo.manager?.query === 'function') {
        const invoices: any[] = await this.repo.manager
          .query(
            `SELECT invoice_no FROM erp_sales.sales_invoices
              WHERE sales_delivery_id = $1 AND deleted_at IS NULL
                AND UPPER(COALESCE(status, '')) NOT IN ('CANCELLED', 'VOID')`,
            [delivery.id],
          )
          .catch(() => []);
        if (invoices.length > 0) {
          throw new BadRequestException(
            `Delivery note ${delivery.deliveryNumber} is invoiced (${invoices.map((r) => r.invoice_no).join(', ')}). Cancel the invoice first.`,
          );
        }
      }
    }

    const grouped = new Map<string, { itemId: string; warehouseId: string; uomId: string; netOut: number }>();
    for (const row of postedRows) {
      const qty = Number(row.quantity || 0);
      if (qty <= 0 || !row.itemId || !row.warehouseId || !row.uomId) continue;
      const key = `${row.itemId}|${row.warehouseId}|${row.uomId}`;
      const prev = grouped.get(key) || { itemId: row.itemId, warehouseId: row.warehouseId, uomId: row.uomId, netOut: 0 };
      prev.netOut += String(row.direction).toUpperCase() === 'OUT' ? qty : -qty;
      grouped.set(key, prev);
    }

    const safeUserId = await this.resolveDeliveryAuditUserId(userId, req);
    await this.repo.manager.transaction(async (manager: EntityManager) => {
      const locked = await manager
        .getRepository(SalesDelivery)
        .createQueryBuilder('d')
        .setLock('pessimistic_write')
        .where('d.id = :id', { id: delivery.id })
        .getOne();
      if (!locked) throw new NotFoundException(`Delivery ${delivery.deliveryNumber} not found`);
      if (String(locked.status || '').toUpperCase() === 'CANCELLED') {
        throw new BadRequestException('This delivery note is already cancelled.');
      }

      if (String(locked.status || '').toUpperCase() !== statusUpper) {
        throw new ConflictException('Delivery status changed. Refresh before cancelling.');
      }

      for (const entry of grouped.values()) {
        if (entry.netOut <= 0.0001) continue;
        await this.ledgerService.create(
          {
            companyId: delivery.companyId,
            transactionType: 'RETURN_IN',
            transactionDate: new Date(),
            itemId: entry.itemId,
            warehouseId: entry.warehouseId,
            quantity: entry.netOut,
            uomId: entry.uomId,
            direction: 'IN',
            referenceType: 'SALES_DELIVERY',
            referenceId: delivery.id,
            referenceNumber: delivery.deliveryNumber,
            notes: `Stock reversal for cancelled sales delivery ${delivery.deliveryNumber}`,
            createdBy: safeUserId || undefined,
          },
          manager,
        );
        await this.balanceService.updateBalance(
          delivery.companyId,
          entry.itemId,
          entry.warehouseId,
          null,
          null,
          entry.uomId,
          entry.netOut,
          'IN',
          manager,
        );
      }

      await manager.update(SalesDelivery, delivery.id, { status: 'CANCELLED', updatedBy: safeUserId });

      if (typeof (manager as any).query === 'function') {
        const lines = await manager.getRepository(SalesDeliveryLine).find({ where: { deliveryId: delivery.id } });
        const orderIds = await resolveAffectedOrderIds(manager, delivery.companyId, delivery.salesOrderId, lines || []);
        await recomputeSocFulfilment(manager, orderIds);
      }

      if (requiresForcedReversal) {
        await recordAdminOverrideAudit(manager, {
          actor: extractAuditActor(req),
          action: 'ADMIN_FORCED_REVERSAL',
          targetType: 'SALES_DELIVERY',
          targetId: delivery.id,
          targetName: delivery.deliveryNumber,
          previousStatus: String(locked.status || statusUpper),
          details:
            `Administrator forced reversal of ${delivery.deliveryNumber}: delivery cancelled, ` +
            `${grouped.size} stock movement(s) returned and SOC fulfilment re-derived. Reason: ${reason}`,
        });
      }
    });

    delivery.status = 'CANCELLED';
    delivery.updatedBy = safeUserId;
    return delivery;
  }

  /**
   * H7: restores a CANCELLED delivery note to DRAFT. A reason is mandatory and
   * the restore is written to activity_logs in the same transaction. A delivery
   * note that ever posted stock (dispatched, then force-reversed) cannot be
   * restored: its ledger rows would make a re-confirm skip the stock posting,
   * so a new delivery note must be raised instead.
   */
  async restoreToDraft(
    id: string,
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    options?: { reason?: string },
    req?: any,
  ): Promise<SalesDelivery> {
    const delivery = await this.findOne(id, companyId, allowedDivisionIds);
    if (String(delivery.status || '').toUpperCase() !== 'CANCELLED') {
      throw new BadRequestException('Only CANCELLED deliveries can be restored to DRAFT');
    }
    const reason = String(options?.reason || '').trim();
    if (reason.length < MIN_OVERRIDE_REASON_LENGTH) {
      throw new BadRequestException(
        `A reason of at least ${MIN_OVERRIDE_REASON_LENGTH} characters is required to restore a delivery note to DRAFT.`,
      );
    }
    const safeUserId = await this.resolveDeliveryAuditUserId(userId, req);
    await this.repo.manager.transaction(async (manager: EntityManager) => {
      const locked = await manager
        .getRepository(SalesDelivery)
        .createQueryBuilder('d')
        .setLock('pessimistic_write')
        .where('d.id = :id', { id: delivery.id })
        .getOne();
      if (!locked || String(locked.status || '').toUpperCase() !== 'CANCELLED') {
        throw new BadRequestException('Only CANCELLED deliveries can be restored to DRAFT');
      }
      const posted = await manager.getRepository(StockLedger).count({
        where: { companyId: delivery.companyId, referenceType: 'SALES_DELIVERY', referenceId: delivery.id },
      });
      if (posted > 0) {
        throw new BadRequestException(
          `Delivery note ${delivery.deliveryNumber} was dispatched and then reversed, so it cannot be restored. Raise a new delivery note instead.`,
        );
      }
      await manager.getRepository(SalesDelivery).update(delivery.id, { status: 'DRAFT', updatedBy: safeUserId });
      await recordAdminOverrideAudit(manager, {
        actor: { ...extractAuditActor(req), userId: extractAuditActor(req).userId || safeUserId },
        action: 'SALES_DELIVERY_RESTORED',
        targetType: 'SALES_DELIVERY',
        targetId: delivery.id,
        targetName: delivery.deliveryNumber,
        previousStatus: 'CANCELLED',
        details: `Delivery note ${delivery.deliveryNumber} restored from CANCELLED to DRAFT. Reason: ${reason}.`,
      });
    });
    delivery.status = 'DRAFT';
    delivery.updatedBy = safeUserId;
    return delivery;
  }

  /**
   * Move a delivery — the physical GATE PASS document — to the Recycle Bin.
   *
   * `DRAFT` only. Once a delivery is confirmed or shipped, goods have left (or
   * are leaving) the premises and the gate record is the evidence that they
   * did so; hiding it would break the outbound audit trail.
   */
  async remove(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<SalesDelivery> {
    const delivery = await this.findOne(id, companyId, allowedDivisionIds);
    const sUpper = (delivery.status || '').toUpperCase();
    if (sUpper !== 'DRAFT' && sUpper !== 'CANCELLED') {
      throw new BadRequestException(
        `A ${delivery.status || 'confirmed'} gate pass has already been raised and cannot be recycled. ` +
          'Cancel the delivery instead.',
      );
    }
    delivery.deletedAt = new Date();
    delivery.deletedBy = userId || null;
    return this.repo.save(delivery);
  }

  private async generateDeliveryNumber(companyId?: string): Promise<string> {
    const rule = await loadDocumentNumberRule((this.repo as any).manager, companyId, 'salesDelivery');
    const prefix = documentNumberStem(rule);
    const qb = this.repo
      .createQueryBuilder('sd')
      .withDeleted()
      .select('MAX(CAST(SUBSTRING(sd.delivery_number FROM :numPattern) AS INT))', 'maxNum')
      .where('sd.delivery_number LIKE :prefix', { prefix: `${prefix}%`, numPattern: documentNumberSqlPattern(prefix) });

    if (companyId) {
      qb.andWhere('sd.company_id = :companyId', { companyId });
    }

    const result = await qb.getRawOne();
    const maxNum = Number(result?.maxNum || result?.maxnum || 0);
    return formatDocumentNumber(prefix, maxNum + 1, rule);
  }
}
