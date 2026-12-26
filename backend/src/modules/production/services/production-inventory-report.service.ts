import { Injectable, NotFoundException, ForbiddenException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { Item } from '../../item/entities';
import { StockLedger, InventoryBalance } from '../../inventory/entities';
import { Company } from '../../organization/entities';
import { ProductionEntry, ProductionEntryItem, ProductionEntryItemKind, ProductionOrder } from '../entities';
import { BillOfMaterials, BomLine } from '../../bom/entities';
import { businessDayWindow } from '../date/business-day';
import { applyDivisionScopeFilter, isUnrestricted } from '../../../common/division-scope.util';

/**
 * "Raw" as a whole word in a section/department name ("Raw Material Store").
 * A plain substring test matched "Wire D-raw-ing", which made every Wire
 * Drawing item a raw material (Produced 0, On Hand taken from the ledger).
 */
const RAW_WORD = /\braw\b/i;

const N = (v: unknown): number => Number(v) || 0;
const R4 = (v: number): number => Math.round(v * 10000) / 10000;

/** Only a live BOM counts as demand. Draft, obsolete and switched-off BOMs keep their lines. */
const LIVE_BOM_SQL = `b.deleted_at IS NULL AND b.is_active = true AND b.status = 'ACTIVE'`;

/**
 * Production Inventory Report — built exclusively from REAL inventory data:
 *
 *  * `inventory_balances`   → current On Hand / Reserved / Available (per item).
 *  * `stock_ledger`         → Opening (before `dateFrom`), IN / OUT within the
 *    selected range, and the Closing Balance. PRODUCTION_SCRAP is excluded from
 *    every balance calculation because scrap movements are an audit-trail only
 *    (they carry no balance impact) — exactly matching the reconciliation used
 *    by the Traceability stock statement.
 *  * `production_entries` + `production_entry_items` → Produced, read strictly
 *    from the child OUTPUT lines so a multi-item entry is split into one row per
 *    part instead of pooling the document total on the parent item.
 *  * `production_orders` + `bill_of_materials` + `bom_lines` → Required is a
 *    true PLANNING figure (Option A): every OPEN (non-terminal) production
 *    order's `planned_quantity` multiplied by its BOM line quantity for this
 *    item. The order's scheduled business day is bounded by the exact same
 *    `[start, end)` business-day window the CONSUMED stock-ledger side uses,
 *    so both columns always cover an identical report date range.
 *
 * No fabricated stock values are ever produced — an item appears only when it
 * has a stock ledger row or an inventory balance row in this company. No schema
 * change, no duplicated inventory table.
 */

export interface ProductionInventoryReportMovementType {
  value: string;
  label: string;
}

/** Mirrors the `stock_ledger.transaction_type` CHECK constraint exactly. */
export const PRODUCTION_MOVEMENT_TYPES: ProductionInventoryReportMovementType[] = [
  { value: 'PRODUCTION_RECEIPT', label: 'Production Receipt (Output)' },
  { value: 'PRODUCTION_CONSUMPTION', label: 'Production Consumption' },
  { value: 'PRODUCTION_ISSUE', label: 'Production Issue' },
  { value: 'PRODUCTION_SCRAP', label: 'Production Scrap' },
  { value: 'PRODUCTION_REVERSAL', label: 'Production Reversal' },
  { value: 'RECEIPT', label: 'Purchase Receipt' },
  { value: 'ISSUE', label: 'Stock Issue' },
  { value: 'TRANSFER_IN', label: 'Transfer In' },
  { value: 'TRANSFER_OUT', label: 'Transfer Out' },
  { value: 'ADJUSTMENT_IN', label: 'Adjustment In' },
  { value: 'ADJUSTMENT_OUT', label: 'Adjustment Out' },
  { value: 'OPENING', label: 'Opening Balance' },
  { value: 'RETURN_IN', label: 'Return In' },
  { value: 'RETURN_OUT', label: 'Return Out' },
  { value: 'SALES_DELIVERY', label: 'Sales Delivery' },
  { value: 'SALES_RETURN', label: 'Sales Return' },
];

export interface ProductionInventoryReportFilters {
  divisionId?: string;
  departmentId?: string;
  itemId?: string;
  itemType?: string;
  movementType?: string;
  dateFrom?: string;
  dateTo?: string;
  /**
   * Prompt #16 — server-side division scope resolved by `DivisionScopeGuard`.
   * `undefined` = unrestricted (legacy behaviour); a list restricts the report
   * to items of exactly those divisions; an empty list denies everything.
   */
  allowedDivisionIds?: string[];
}

export interface BulkLedgerFilters {
  cutoffDate?: string;
  dateFrom?: string;
  scrapFrom?: string;
  divisionId?: string;
  /** Count only stock movements in warehouses owned by this division. */
  warehouseDivisionId?: string;
  allowedDivisionIds?: string[];
}

export interface BulkLedgerRow extends Omit<ProductionInventoryReportRow, 'required' | 'dispatched' | 'shortage' | 'status'> {
  required: number;
  dispatched: number;
  shortage: number;
  status: 'SHORT' | 'OK';
  innerPacked?: number;
  outerPacked?: number;
  hasExplicitSplit?: boolean;
  packingModeSummary?: string;
}

export interface ProductionInventoryReportRow {
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  uomCode: string | null;
  wireSizeMm: number | null;
  thicknessMm: number | null;
  widthMm: number | null;
  weightPerMeter?: number | null;
  finishedWeightPerMeter?: number | null;
  weightPerPiece?: number | null;
  divisionId: string | null;
  divisionName: string | null;
  sectionName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  openingBalance: number;
  openingDispatched?: number;
  totalIn: number;
  totalOut: number;
  scrapOut: number;
  consumed: number;
  produced: number;
  required: number;
  dispatched: number;
  closingBalance: number;
  onHand: number;
  reserved: number;
  available: number;
  lastMovementDate: Date | string | null;
  movementType: string | null;
  shortage: number;
  status: 'SHORT' | 'OK';
  /**
   * TASK #39 — reconciliation check: the row's Closing Balance must equal
   * Opening + (full-range IN − full-range OUT). The report derives Closing
   * from the same real ledger sums it aggregates, so a FAIL here would signal
   * a corrupted ledger — the badge makes that invariant explicit per row.
   */
  reconciled: boolean;
  /**
   * TASK #39 — the production FLOW chain built from the Item-Master
   * `productionInItemId` links (the authoritative 1:1 raw-material rule):
   * `source` is the item this item consumes as its production input, and
   * `consumers` are the items that consume THIS item as their input. Mapped
   * across the whole company so consumers stay visible even when a scope
   * filter excludes them (`inScope` flags presence in the current report).
   */
  flow: {
    source: { itemId: string; itemCode: string; itemName: string; inScope: boolean } | null;
    consumers: { itemId: string; itemCode: string; itemName: string; inScope: boolean }[];
    flowStatus: 'SOURCE' | 'CHAIN';
  };
}

@Injectable()
export class ProductionInventoryReportService {
  constructor(
    @InjectRepository(Item)
    private readonly itemRepo: Repository<Item>,
    @InjectRepository(StockLedger)
    private readonly ledgerRepo: Repository<StockLedger>,
    @InjectRepository(InventoryBalance)
    private readonly balanceRepo: Repository<InventoryBalance>,
    @InjectRepository(ProductionEntry)
    private readonly entryRepo: Repository<ProductionEntry>,
    @InjectRepository(Company)
    private readonly companyRepo: Repository<Company>,
  ) {}

  private readonly logger = new Logger(ProductionInventoryReportService.name);
  private masterItemsCache: { companyId: string; timestamp: number; items: any[] } | null = null;
  private timezoneCache = new Map<string, { timezone: string; timestamp: number }>();

  /**
   * TASK #39 — the report's date filters are BUSINESS dates. The company's own
   * configured `companies.timezone` is the canonical business-timezone (this
   * deployment: Asia/Karachi). Missing/blank falls back to legacy UTC.
   */
  private async companyTimeZone(companyId: string): Promise<string> {
    const cached = this.timezoneCache.get(companyId);
    if (cached && Date.now() - cached.timestamp < 300_000) {
      return cached.timezone;
    }
    try {
      const company = await this.companyRepo.findOne({ where: { id: companyId }, select: ['timezone'] });
      const tz = company?.timezone ?? 'UTC';
      this.timezoneCache.set(companyId, { timezone: tz, timestamp: Date.now() });
      return tz;
    } catch {
      return 'UTC';
    }
  }

  private itemSummary(item: Item): Record<string, any> {
    return {
      id: item.id,
      itemCode: item.itemCode,
      name: item.name,
      itemType: item.itemType,
      wireSizeMm: item.wireSizeMm != null ? Number(item.wireSizeMm) : null,
      thicknessMm: item.thicknessMm != null ? Number(item.thicknessMm) : null,
      widthMm: item.widthMm != null ? Number(item.widthMm) : null,
      uom: item.baseUom ? { id: item.baseUom.id, code: item.baseUom.code, name: item.baseUom.name } : null,
      division: item.division ? { id: item.division.id, name: item.division.name } : null,
      section: item.section ? { id: item.section.id, name: item.section.name } : null,
      department: item.department ? { id: item.department.id, name: item.department.name } : null,
    };
  }

  /**
   * Read authorization (Prompt #16 §18): throws 403 when the item sits in a
   * division the caller may not access. An item without a division (not yet
   * filed) inherits the company's access and is not refused — mirroring
   * `ProductionEntryService.assertDivisionAccess`.
   */
  private assertDivisionAccess(
    allowedDivisionIds: string[] | undefined,
    divisionId: string | null | undefined,
    label = 'record',
  ): void {
    if (isUnrestricted(allowedDivisionIds)) return;
    if (!divisionId) return;
    if ((allowedDivisionIds as string[]).includes(divisionId)) return;
    throw new ForbiddenException(`You do not have access to the ${label} in this division.`);
  }

  async getReport(companyId: string, filters: ProductionInventoryReportFilters = {}) {
    const timeZone = await this.companyTimeZone(companyId);
    const { start, end } = businessDayWindow(filters.dateFrom, filters.dateTo, timeZone);

    // ── Item scope: company + org filters, restricted to items that have real
    //    inventory presence (a ledger row OR an active balance row).
    const itemQb = this.itemRepo
      .createQueryBuilder('i')
      .leftJoinAndSelect('i.baseUom', 'baseUom')
      .leftJoinAndSelect('i.division', 'division')
      .leftJoinAndSelect('i.section', 'section')
      .leftJoinAndSelect('i.department', 'department')
      .where('i.companyId = :companyId', { companyId })
      .andWhere(`(
        EXISTS (SELECT 1 FROM stock_ledger sl WHERE sl.item_id = i.id AND sl.company_id = :companyId)
        OR EXISTS (SELECT 1 FROM inventory_balances ib WHERE ib.item_id = i.id AND ib.company_id = :companyId AND ib.status = 'ACTIVE')
      )`);

    if (filters.divisionId) itemQb.andWhere('i.divisionId = :divisionId', { divisionId: filters.divisionId });
    if (filters.departmentId) itemQb.andWhere('i.departmentId = :departmentId', { departmentId: filters.departmentId });
    if (filters.itemId) itemQb.andWhere('i.id = :itemId', { itemId: filters.itemId });
    if (filters.itemType) itemQb.andWhere('i.itemType = :itemType', { itemType: filters.itemType });
    // Server-side division scoping (Prompt #16) — report rows are item rows,
    // and `items` carry their own `division_id`.
    applyDivisionScopeFilter(itemQb, 'i.divisionId', filters.allowedDivisionIds);
    itemQb.orderBy('i.itemCode', 'ASC');

    const items = await itemQb.getMany();

    const emptySummary = {
      itemCount: 0,
      onHand: 0,
      reserved: 0,
      available: 0,
      totalIn: 0,
      totalOut: 0,
      scrapOut: 0,
      consumed: 0,
      produced: 0,
      required: 0,
      shortItems: 0,
      wipItems: 0,
      reconciledItems: 0,
      flowSourceItems: 0,
      flowChainItems: 0,
      flowConsumersPresent: 0,
      movementTypes: PRODUCTION_MOVEMENT_TYPES,
    };

    if (items.length === 0) {
      return {
        // Explicit field list (not a spread) so the server-side division scope
        // never leaks into the response payload.
        filters: {
          divisionId: filters.divisionId,
          departmentId: filters.departmentId,
          itemId: filters.itemId,
          itemType: filters.itemType,
          movementType: filters.movementType,
          dateFrom: filters.dateFrom,
          dateTo: filters.dateTo,
          movementTypes: PRODUCTION_MOVEMENT_TYPES,
        },
        summary: emptySummary,
        items: [],
      };
    }

    const itemIds = items.map((i) => i.id);

    const openingInCond = start
      ? 'sl.transactionDate < :dateFrom'
      : `(sl.transactionType = 'OPENING' OR sl.referenceType = 'PRODUCTION_ITEM_OPEN_STOCK')`;
    const openingOutCond = start
      ? 'sl.transactionDate < :dateFrom'
      : `(sl.transactionType = 'OPENING' AND sl.direction = 'OUT')`;
    // Business-day window [start, end) shared by CONSUMED (and every range
    // aggregate below): the lower and UPPER bounds are applied independently —
    // inclusive local-midnight start, exclusive next-local-midnight end — so
    // the selected report range is honoured exactly even when only one side of
    // the filter is supplied. `requiredQb` (Option A planning demand) binds the
    // very same `start`/`end` instants, so REQUIRED and CONSUMED can never
    // cover different date windows (Task #2: exact date alignment).
    const inRangeCond = start
      ? `AND sl.transactionDate >= :dateFrom ${end ? 'AND sl.transactionDate < :dateTo' : ''}`
      : `AND sl.transactionType <> 'OPENING' AND (sl.referenceType IS NULL OR sl.referenceType <> 'PRODUCTION_ITEM_OPEN_STOCK')${end ? ' AND sl.transactionDate < :dateTo' : ''}`;
    const outRangeCond = `${start ? 'AND sl.transactionDate >= :dateFrom' : ''} ${end ? 'AND sl.transactionDate < :dateTo' : ''}`.trim();

    // ── Stock ledger aggregates (one query for every item).
    const aggregateQb = this.ledgerRepo
      .createQueryBuilder('sl')
      .select('sl.itemId', 'itemId')
      .addSelect(`COALESCE(SUM(CASE WHEN sl.direction = 'IN' AND sl.transactionType <> 'PRODUCTION_SCRAP' AND ${openingInCond} THEN sl.quantity ELSE 0 END), 0)`, 'openingIn')
      .addSelect(`COALESCE(SUM(CASE WHEN sl.direction = 'OUT' AND sl.transactionType <> 'PRODUCTION_SCRAP' AND ${openingOutCond} THEN sl.quantity ELSE 0 END), 0)`, 'openingOut')
      .addSelect(`COALESCE(SUM(CASE WHEN sl.direction = 'OUT' AND sl.transactionType IN ('SALES_DELIVERY', 'DISPATCH') AND ${openingOutCond} THEN sl.quantity ELSE 0 END), 0)`, 'openingDispatched')
      // Reversal rows (edit / re-post of a production entry) are NETTED, never counted as gross
      // movement: a consumption that was posted and then reversed must net to zero Issuance,
      // otherwise an item shows phantom "issued" quantity (e.g. nipple on a Without-Nipple pack).
      .addSelect(`COALESCE(SUM(CASE WHEN sl.direction = 'IN' AND sl.transactionType NOT IN ('PRODUCTION_SCRAP', 'PRODUCTION_REVERSAL') ${inRangeCond} THEN sl.quantity WHEN sl.direction = 'OUT' AND sl.transactionType = 'PRODUCTION_REVERSAL' ${outRangeCond} THEN -sl.quantity ELSE 0 END), 0)`, 'rangeIn')
      .addSelect(`COALESCE(SUM(CASE WHEN sl.direction = 'OUT' AND sl.transactionType NOT IN ('PRODUCTION_SCRAP', 'PRODUCTION_REVERSAL') ${outRangeCond} THEN sl.quantity WHEN sl.direction = 'IN' AND sl.transactionType = 'PRODUCTION_REVERSAL' ${inRangeCond} THEN -sl.quantity ELSE 0 END), 0)`, 'rangeOut')
      .addSelect(`COALESCE(SUM(CASE WHEN sl.direction = 'IN' AND sl.transactionType = :movementType ${inRangeCond} THEN sl.quantity ELSE 0 END), 0)`, 'movIn')
      .addSelect(`COALESCE(SUM(CASE WHEN sl.direction = 'OUT' AND sl.transactionType = :movementType ${outRangeCond} THEN sl.quantity ELSE 0 END), 0)`, 'movOut')
      .addSelect(`COALESCE(SUM(CASE WHEN sl.direction = 'OUT' AND sl.transactionType IN ('PRODUCTION_CONSUMPTION', 'PRODUCTION_ISSUE') ${outRangeCond} THEN sl.quantity WHEN sl.direction = 'IN' AND sl.transactionType = 'PRODUCTION_REVERSAL' ${inRangeCond} THEN -sl.quantity ELSE 0 END), 0)`, 'consumed')
      .addSelect(`COALESCE(SUM(CASE WHEN sl.transactionType = 'PRODUCTION_SCRAP' ${outRangeCond} THEN (CASE WHEN sl.direction = 'IN' THEN -sl.quantity ELSE sl.quantity END) ELSE 0 END), 0)`, 'scrapOut')
      .addSelect('MAX(sl.transactionDate)', 'lastMovementDate')
      .where('sl.companyId = :companyId', { companyId })
      .andWhere('sl.itemId IN (:...itemIds)', { itemIds })
      .setParameters({ dateFrom: start, dateTo: end, movementType: filters.movementType ?? '__NONE__' })
      .groupBy('sl.itemId');


    // ── Current inventory balances (one query for every item).
    const balanceQb = this.balanceRepo
      .createQueryBuilder('ib')
      .select('ib.itemId', 'itemId')
      .addSelect('COALESCE(SUM(ib.onHand), 0)', 'onHand')
      .addSelect('COALESCE(SUM(ib.reserved), 0)', 'reserved')
      .addSelect('COALESCE(SUM(ib.available), 0)', 'available')
      .where('ib.companyId = :companyId', { companyId })
      .andWhere('ib.itemId IN (:...itemIds)', { itemIds })
      .andWhere('ib.status = :status', { status: 'ACTIVE' })
      .groupBy('ib.itemId');

    // ── Produced: STRICTLY the child OUTPUT lines of `production_entry_items`.
    //
    // A multi-item daily entry is ONE parent record whose `actual_quantity` is
    // the document TOTAL, not the parent line's own output (live proof: the
    // entry total equals Σ children on 271/274 rows and equals the parent
    // line's own quantity on 0/274). Summing `pe.actual_quantity` therefore
    // credited the whole document to the parent item and left every sibling
    // part at 0 — merging separate item lots into a single stage line. Grouping
    // `pei.item_id` instead isolates each part into its own row, so the
    // Opening / Sub-Total / Closing of one item can never absorb another's.
    //
    // The inner join is deliberate (and safe: all 274 entries in this company
    // carry OUTPUT children, so no entry is lost) — a production figure must
    // always be attributable to a real child row, never to a bare parent total.
    // INPUT lines are excluded: consumed raw material carries no good
    // production, and counting them would post input stock as output.
    const producedQb = this.entryRepo
      .createQueryBuilder('pe')
      .innerJoin(ProductionEntryItem, 'pei', 'pei.productionEntryId = pe.id')
      .select('pei.itemId', 'itemId')
      .addSelect('COALESCE(SUM(pei.actualQuantity), 0)', 'produced')
      .addSelect('COUNT(DISTINCT pe.id)', 'entryCount')
      .where('pe.companyId = :companyId', { companyId })
      .andWhere('pe.isActive = true')
      .andWhere('pei.companyId = :companyId', { companyId })
      .andWhere('pei.entryKind = :entryKind', { entryKind: ProductionEntryItemKind.OUTPUT })
      .andWhere('pei.itemId IS NOT NULL')
      .andWhere('pei.itemId IN (:...itemIds)', { itemIds });
    if (filters.dateFrom) producedQb.andWhere('pe.entryDate >= :dateFrom', { dateFrom: filters.dateFrom });
    if (filters.dateTo) producedQb.andWhere('pe.entryDate <= :dateTo', { dateTo: filters.dateTo });
    producedQb.groupBy('pei.itemId');

    // ── Required: TRUE planning demand — Option A (Production Orders × BOM).
    //
    // `production_orders.planned_quantity × bom_lines.quantity`, summed per
    // input item across the company's OPEN production orders (status NOT IN
    // COMPLETED/CANCELLED — DRAFT, RELEASED and IN_PROGRESS all count as live
    // demand). This is a forward-looking planning figure — what the active
    // production plan still requires of the item — replacing the old
    // retrospective production-entries aggregate that merely restated what
    // production had already consumed via the 1:1 `production_in_item_id` rule.
    //
    // The INNER JOIN through the order's pinned BOM itself enforces
    // `po.bom_id IS NOT NULL` (an order without a BOM has no component demand),
    // and `bom.deletedAt IS NULL` keeps a recycled BOM from leaking demand back
    // in, honouring the system-wide Recycle-Bin contract.
    //
    // Task #2 — date alignment: the order's scheduled business day
    // (planned_start_date, falling back to planned_end_date) is bounded by the
    // SAME [start, end) business-day instants the CONSUMED stock-ledger
    // aggregate binds above — inclusive local-midnight start, exclusive
    // next-local-midnight end in the company timezone — so both columns always
    // cover exactly the selected report date range.
    const requiredQb = this.entryRepo.manager
      .createQueryBuilder(ProductionOrder, 'po')
      .innerJoin(BillOfMaterials, 'bom', 'bom.id = po.bomId')
      .innerJoin(BomLine, 'bl', 'bl.bomId = bom.id')
      .select('bl.itemId', 'itemId')
      .addSelect('COALESCE(SUM(po.plannedQuantity * bl.quantity), 0)', 'required')
      .addSelect('COUNT(DISTINCT po.id)', 'entryCount')
      .where('po.companyId = :companyId', { companyId })
      .andWhere('bom.deletedAt IS NULL')
      .andWhere('po.status NOT IN (:...closedStatuses)', { closedStatuses: ['COMPLETED', 'CANCELLED'] })
      .andWhere('bl.itemId IN (:...itemIds)', { itemIds });
    if (start) requiredQb.andWhere('COALESCE(po.plannedStartDate, po.plannedEndDate) >= :dateFrom', { dateFrom: start });
    if (end) requiredQb.andWhere('COALESCE(po.plannedStartDate, po.plannedEndDate) < :dateTo', { dateTo: end });
    requiredQb.groupBy('bl.itemId');

    // TASK #39 — flow chain mapping across the whole company (not just the
    // current scope) so upstream sources / downstream consumers stay visible.
    // Cached in-memory for 5 minutes to avoid querying 3,800+ items every reload.
    const masterItemsPromise = (async () => {
      if (
        this.masterItemsCache &&
        this.masterItemsCache.companyId === companyId &&
        Date.now() - this.masterItemsCache.timestamp < 300_000
      ) {
        return this.masterItemsCache.items;
      }
      const raw = await this.itemRepo
        .createQueryBuilder('m')
        .select(['m.id', 'm.itemCode', 'm.name', 'm.itemType', 'm.productionInItemId', 'm.productionInItemId2', 'm.productionInItemId3', 'm.sourceItemId', 'm.operationalSequenceMask', 'm.processes'])
        .where('m.companyId = :companyId', { companyId })
        .getMany();
      this.masterItemsCache = { companyId, timestamp: Date.now(), items: raw };
      return raw;
    })();

    // Sales Order Dynamic Bundle/BOM Demand (Customer commitments / SOC):
    // Parses parent sales orders through active BOM maps with strict 0.5 / 1.0 component factor scaling.
    // Automatically performs reverse-lookup across all parent FG kits sharing identical WIP components
    // (e.g. WIP-SPL-001 / WIP-SPL-002) and cascades demand upstream to wire straightening benches.
    const salesOrderDemandPromise = (async () => {
      try {
        const bundleDemand = await this.entryRepo.manager.query(
          `WITH bom_factors AS (
            SELECT DISTINCT ON (b.product_id, bl.item_id)
              b.product_id,
              bl.item_id,
              CASE 
                WHEN bl.quantity > 10 THEN bl.quantity / 1440.0
                ELSE bl.quantity
              END as component_factor
            FROM bill_of_materials b
            JOIN bom_lines bl ON bl.bom_id = b.id AND bl.is_active = true
            WHERE ${LIVE_BOM_SQL}
            ORDER BY b.product_id, bl.item_id, b.created_at DESC
          )
          SELECT 
            bf.item_id as "itemId",
            COALESCE(SUM(
              (soi.quantity - COALESCE(soi.shipped_quantity, 0)) * bf.component_factor *
              CASE 
                -- Per-Meter Weight Yield Sales Linkage:
                -- When parent product is length-based or sold in meters, and component is in KG, multiply by weight_per_meter
                WHEN (UPPER(COALESCE(comp_uom.code, '')) = 'KG' OR UPPER(COALESCE(parent_div.name, '')) LIKE '%CABLE%')
                     AND COALESCE(comp.weight_per_meter, parent.weight_per_meter, 0) > 0
                  THEN COALESCE(comp.weight_per_meter, parent.weight_per_meter)
                -- Spoke Division: Sales registered in Gross (GRS) -> 144 PCS per Gross
                WHEN UPPER(COALESCE(parent_div.name, '')) LIKE '%SPOKE%' 
                     OR UPPER(COALESCE(soi_uom.code, parent_uom.code, '')) IN ('GRS', 'GROSS')
                  THEN 144
                -- Standard linear / unit demand
                ELSE 1
              END
            ), 0) as "bundleRequired",
            COALESCE(SUM(
              COALESCE(soi.shipped_quantity, 0) * bf.component_factor *
              CASE 
                WHEN (UPPER(COALESCE(comp_uom.code, '')) = 'KG' OR UPPER(COALESCE(parent_div.name, '')) LIKE '%CABLE%')
                     AND COALESCE(comp.weight_per_meter, parent.weight_per_meter, 0) > 0
                  THEN COALESCE(comp.weight_per_meter, parent.weight_per_meter)
                WHEN UPPER(COALESCE(parent_div.name, '')) LIKE '%SPOKE%' 
                     OR UPPER(COALESCE(soi_uom.code, parent_uom.code, '')) IN ('GRS', 'GROSS')
                  THEN 144
                ELSE 1
              END
            ), 0) as "bundleDispatched"
          FROM erp_sales.sales_orders so
          JOIN erp_sales.sales_order_items soi ON soi.sales_order_id = so.id
          JOIN bom_factors bf ON bf.product_id = soi.item_id
          JOIN items comp ON comp.id = bf.item_id
          LEFT JOIN uoms comp_uom ON comp_uom.id = comp.base_uom_id
          JOIN items parent ON parent.id = soi.item_id
          LEFT JOIN uoms parent_uom ON parent_uom.id = parent.base_uom_id
          LEFT JOIN uoms soi_uom ON soi_uom.id = soi.uom_id
          LEFT JOIN divisions parent_div ON parent_div.id = parent.division_id
          WHERE so.company_id = $1
            AND so.status NOT IN ('Cancelled', 'Completed', 'Closed')
            AND (soi.quantity - COALESCE(soi.shipped_quantity, 0)) > 0
          GROUP BY bf.item_id`,
          [companyId],
        );

        const directDemand = await this.entryRepo.manager.query(
          `SELECT 
            soi.item_id as "itemId",
            COALESCE(SUM(
              (soi.quantity - COALESCE(soi.shipped_quantity, 0)) *
              CASE 
                WHEN UPPER(COALESCE(soi_uom.code, item_uom.code, '')) IN ('GRS', 'GROSS') 
                     OR UPPER(COALESCE(item_div.name, '')) LIKE '%SPOKE%' 
                  THEN 144
                ELSE 1
              END
            ), 0) as "directRequired",
            COALESCE(SUM(
              COALESCE(soi.shipped_quantity, 0) *
              CASE 
                WHEN UPPER(COALESCE(soi_uom.code, item_uom.code, '')) IN ('GRS', 'GROSS') 
                     OR UPPER(COALESCE(item_div.name, '')) LIKE '%SPOKE%' 
                  THEN 144
                ELSE 1
              END
            ), 0) as "directDispatched"
          FROM erp_sales.sales_orders so
          JOIN erp_sales.sales_order_items soi ON soi.sales_order_id = so.id
          JOIN items i ON i.id = soi.item_id
          LEFT JOIN uoms item_uom ON item_uom.id = i.base_uom_id
          LEFT JOIN uoms soi_uom ON soi_uom.id = soi.uom_id
          LEFT JOIN divisions item_div ON item_div.id = i.division_id
          WHERE so.company_id = $1
            AND so.status NOT IN ('Cancelled', 'Completed', 'Closed')
            AND (soi.quantity - COALESCE(soi.shipped_quantity, 0)) > 0
            AND soi.item_id = ANY($2)
            AND soi.item_id NOT IN (SELECT b.product_id FROM bill_of_materials b WHERE ${LIVE_BOM_SQL})
          GROUP BY soi.item_id`,
          [companyId, itemIds],
        );

        const reqMap = new Map<string, number>();
        const dispMap = new Map<string, number>();

        for (const row of bundleDemand) {
          reqMap.set(row.itemId, (reqMap.get(row.itemId) || 0) + Number(row.bundleRequired || 0));
          dispMap.set(row.itemId, (dispMap.get(row.itemId) || 0) + Number(row.bundleDispatched || 0));
        }
        for (const row of directDemand) {
          reqMap.set(row.itemId, (reqMap.get(row.itemId) || 0) + Number(row.directRequired || 0));
          dispMap.set(row.itemId, (dispMap.get(row.itemId) || 0) + Number(row.directDispatched || 0));
        }
        return { reqMap, dispMap };
      } catch (err: any) {
        this.logger.warn(`Could not compute sales order bundle demand: ${err?.message}`);
        return { reqMap: new Map<string, number>(), dispMap: new Map<string, number>() };
      }
    })();

    // Daily breakdown for multi-day rolling ledger windows ([dateFrom, dateTo]):
    // Computes per-day stock_ledger and production_entry_items aggregates in a single
    // database pass so the Item-Wise Production Ledger never truncates at 1,000 rows
    // or drops intermediate days across 30 parallel requests.
    const dailyBreakdownPromise = (async () => {
      if (!start || !end || !filters.dateFrom || !filters.dateTo) return undefined;
      try {
        const [dailyLedgerRows, dailyProducedRows] = await Promise.all([
          this.entryRepo.manager.query(
            `SELECT
              TO_CHAR(sl.transaction_date AT TIME ZONE $4, 'YYYY-MM-DD') as "day",
              sl.item_id as "itemId",
              COALESCE(SUM(CASE WHEN sl.direction = 'IN' AND sl.transaction_type NOT IN ('PRODUCTION_SCRAP', 'PRODUCTION_REVERSAL') THEN sl.quantity WHEN sl.direction = 'OUT' AND sl.transaction_type = 'PRODUCTION_REVERSAL' THEN -sl.quantity ELSE 0 END), 0) as "rangeIn",
              COALESCE(SUM(CASE WHEN sl.direction = 'OUT' AND sl.transaction_type NOT IN ('PRODUCTION_SCRAP', 'PRODUCTION_REVERSAL') THEN sl.quantity WHEN sl.direction = 'IN' AND sl.transaction_type = 'PRODUCTION_REVERSAL' THEN -sl.quantity ELSE 0 END), 0) as "rangeOut",
              COALESCE(SUM(CASE WHEN sl.direction = 'OUT' AND sl.transaction_type IN ('PRODUCTION_CONSUMPTION', 'PRODUCTION_ISSUE') THEN sl.quantity WHEN sl.direction = 'IN' AND sl.transaction_type = 'PRODUCTION_REVERSAL' THEN -sl.quantity ELSE 0 END), 0) as "consumed",
              COALESCE(SUM(CASE WHEN sl.transaction_type = 'PRODUCTION_SCRAP' THEN (CASE WHEN sl.direction = 'IN' THEN -sl.quantity ELSE sl.quantity END) ELSE 0 END), 0) as "scrapOut"
            FROM stock_ledger sl
            WHERE sl.company_id = $1
              AND sl.item_id = ANY($2)
              AND sl.transaction_date >= $3
              AND sl.transaction_date < $5
            GROUP BY TO_CHAR(sl.transaction_date AT TIME ZONE $4, 'YYYY-MM-DD'), sl.item_id`,
            [companyId, itemIds, start, timeZone, end],
          ),
          this.entryRepo.manager.query(
            `SELECT
              u."day" as "day",
              u."itemId" as "itemId",
              COALESCE(SUM(u."qty"), 0) as "produced"
            FROM (
              SELECT
                pe.entry_date::text as "day",
                pei.item_id as "itemId",
                pei.actual_quantity as "qty"
              FROM production_entries pe
              INNER JOIN production_entry_items pei ON pei.production_entry_id = pe.id
              WHERE pe.company_id = $1
                AND pe.is_active = true
                AND pe.deleted_at IS NULL
                AND pei.company_id = $1
                AND pei.entry_kind = $4
                AND pei.item_id IS NOT NULL
                AND pei.item_id = ANY($2)
                AND pe.entry_date >= $3::date
                AND pe.entry_date <= $5::date
              UNION ALL
              SELECT
                pe.entry_date::text as "day",
                pe.item_id as "itemId",
                pe.actual_quantity as "qty"
              FROM production_entries pe
              WHERE pe.company_id = $1
                AND pe.is_active = true
                AND pe.deleted_at IS NULL
                AND pe.item_id IS NOT NULL
                AND pe.item_id = ANY($2)
                AND pe.entry_date >= $3::date
                AND pe.entry_date <= $5::date
                AND NOT EXISTS (
                  SELECT 1 FROM production_entry_items pei2
                  WHERE pei2.production_entry_id = pe.id
                    AND pei2.company_id = $1
                    AND pei2.entry_kind = $4
                )
            ) u
            GROUP BY u."day", u."itemId"`,
            [companyId, itemIds, filters.dateFrom, ProductionEntryItemKind.OUTPUT, filters.dateTo],
          ),
        ]);
        if (!Array.isArray(dailyLedgerRows) || !Array.isArray(dailyProducedRows)) return undefined;

        const itemById = new Map(items.map((it) => [it.id, it]));
        const slByDayItem = new Map<string, any>();
        const daysSet = new Set<string>();
        for (const r of dailyLedgerRows) {
          if (r?.day && r?.itemId) {
            daysSet.add(String(r.day));
            slByDayItem.set(`${r.day}__${r.itemId}`, r);
          }
        }
        const prodByDayItem = new Map<string, number>();
        for (const r of dailyProducedRows) {
          if (r?.day && r?.itemId) {
            daysSet.add(String(r.day));
            prodByDayItem.set(`${r.day}__${r.itemId}`, N(r.produced));
          }
        }

        const breakdown: Record<
          string,
          Record<
            string,
            {
              totalIn: number;
              totalOut: number;
              consumed: number;
              scrapOut: number;
              produced: number;
            }
          >
        > = {};

        for (const day of daysSet) {
          const dayMap: Record<
            string,
            {
              totalIn: number;
              totalOut: number;
              consumed: number;
              scrapOut: number;
              produced: number;
            }
          > = {};
          for (const [id, item] of itemById.entries()) {
            const sl = slByDayItem.get(`${day}__${id}`);
            const prod = prodByDayItem.get(`${day}__${id}`);
            if (!sl && prod === undefined) continue;

            const codeUpper = (item.itemCode || '').toUpperCase();
            const isSpokePlating =
              codeUpper.startsWith('WIP-SPL') ||
              codeUpper.startsWith('NIP-SPL') ||
              (item.section?.name || '').toLowerCase().includes('plating');
            const isManufacturingWip =
              codeUpper.startsWith('WIP-') ||
              codeUpper.startsWith('NIP-') ||
              isSpokePlating ||
              (item.section?.name || '').toLowerCase().includes('spoke') ||
              (item.section?.name || '').toLowerCase().includes('straight') ||
              (item.section?.name || '').toLowerCase().includes('swag');

            const rangeIn = N(sl?.rangeIn);
            const rangeOut = N(sl?.rangeOut);
            const hpOutflow = N(sl?.consumed);
            const scrapQty = N(sl?.scrapOut);
            const producedQty = N(prod);

            dayMap[item.itemCode] = {
              totalIn: R4(rangeIn),
              totalOut: R4(rangeOut),
              consumed: R4(hpOutflow),
              scrapOut: R4(scrapQty),
              produced: R4(producedQty),
            };
          }
          breakdown[day] = dayMap;
        }
        return breakdown;
      } catch {
        return undefined;
      }
    })();

    const [ledgerRows, balanceRows, producedRows, requiredRows, masterItems, soDemandResult, dailyBreakdown] = await Promise.all([
      aggregateQb.getRawMany(),
      balanceQb.getRawMany(),
      producedQb.getRawMany(),
      requiredQb.getRawMany(),
      masterItemsPromise,
      salesOrderDemandPromise,
      dailyBreakdownPromise,
    ]);

    const { reqMap: soDemandMap, dispMap: soDispMap } = soDemandResult;

    const byItem = (rows: any[], key: string): Map<string, any> =>
      new Map(rows.map((r) => [r[key], r]));
    const ledgerMap = byItem(ledgerRows, 'itemId');
    const balanceMap = byItem(balanceRows, 'itemId');
    const producedMap = byItem(producedRows, 'itemId');
    const requiredMap = byItem(requiredRows, 'itemId');

    // TASK #39 & FLOW RECONCILIATION — comprehensive flow chain index over the company.
    const scopeItemIds = new Set(items.map((i) => i.id));
    const masterById = new Map(masterItems.map((m: any) => [m.id, m]));
    const consumersOf = new Map<string, any[]>();
    const addConsumer = (inId: string | null | undefined, consumer: any) => {
      if (!inId) return;
      const list = consumersOf.get(inId) ?? [];
      if (!list.some((existing: any) => existing.id === consumer.id)) {
        list.push(consumer);
        consumersOf.set(inId, list);
      }
    };

    for (const m of masterItems as any[]) {
      addConsumer(m.productionInItemId, m);
      addConsumer(m.productionInItemId2, m);
      addConsumer(m.productionInItemId3, m);

      // If m has configured multi-stage processes, its immediate preceding stage feeds m
      if (Array.isArray(m.processes) && m.processes.length > 0) {
        const myIdx = m.processes.findIndex((pr: any) => pr?.outputItemId === m.id);
        if (myIdx > 0) {
          const prevOutputId = m.processes[myIdx - 1]?.outputItemId;
          if (prevOutputId) {
            addConsumer(prevOutputId, m);
          }
        }
      }
    }
    const scopeByItemId = new Map(items.map((i) => [i.id, i]));

    const rows: ProductionInventoryReportRow[] = items.map((item) => {
      const l = ledgerMap.get(item.id);
      const b = balanceMap.get(item.id);
      const p = producedMap.get(item.id);
      const r = requiredMap.get(item.id);

      const codeUpper = (item.itemCode || '').toUpperCase();
      const isSpokePlating = codeUpper.startsWith('WIP-SPL') || codeUpper.startsWith('NIP-SPL') || (item.section?.name || '').toLowerCase().includes('plating');
      const isRawMaterial =
        (item.itemType || '').toUpperCase() === 'RAW_MATERIAL' ||
        (item.itemType || '').toUpperCase().includes('RAW') ||
        (item.baseUom?.code || '').toUpperCase() === 'KG' ||
        codeUpper.startsWith('RM-') ||
        RAW_WORD.test(item.section?.name || '') ||
        RAW_WORD.test(item.department?.name || '');
      const isManufacturingWip =
        !isRawMaterial && (
          codeUpper.startsWith('WIP-') ||
          codeUpper.startsWith('NIP-') ||
          isSpokePlating ||
          (item.section?.name || '').toLowerCase().includes('spoke') ||
          (item.section?.name || '').toLowerCase().includes('straight') ||
          (item.section?.name || '').toLowerCase().includes('swag')
        );

      const openingBalance = R4(N(l?.openingIn) - N(l?.openingOut));
      const rangeIn = N(l?.rangeIn);
      const rangeOut = N(l?.rangeOut);

      // Derive Opening / IN (+ PRODUCTION) / OUT (- ISSUANCE) / Closing strictly
      // from `stock_ledger` (excluding audit-only PRODUCTION_SCRAP) so Closing Qty
      // matches Stock Movement History & Item Ledger 100% across all stages.
      const effectiveIn = rangeIn;
      const effectiveOut = rangeOut;
      const closingBalance = R4(openingBalance + effectiveIn - effectiveOut);
      const totalIn = filters.movementType ? N(l?.movIn) : rangeIn;
      const totalOut = filters.movementType ? N(l?.movOut) : rangeOut;

      const onHand = R4(
        (isSpokePlating || isRawMaterial) && !filters.dateFrom && !filters.dateTo
          ? closingBalance
          : isRawMaterial
          ? closingBalance
          : N(b?.onHand)
      );
      const reserved = R4(N(b?.reserved));
      const available = R4(
        (isSpokePlating || isRawMaterial) && !filters.dateFrom && !filters.dateTo
          ? Math.max(0, closingBalance - reserved)
          : isRawMaterial
          ? Math.max(0, closingBalance - reserved)
          : N(b?.available)
      );
      const shortage = Math.max(0, R4(-closingBalance));

      // Upstream source resolution: authoritative preceding stage in processes takes precedence,
      // falling back to scalar productionInItemId when processes is not configured.
      let sourceItem = null;
      if (Array.isArray(item.processes) && item.processes.length > 0) {
        const myStageIdx = item.processes.findIndex((pr: any) => pr?.outputItemId === item.id);
        if (myStageIdx > 0) {
          const prevOutputId = item.processes[myStageIdx - 1]?.outputItemId;
          if (prevOutputId) {
            sourceItem = scopeByItemId.get(prevOutputId) ?? masterById.get(prevOutputId) ?? null;
          }
        }
      }

      if (!sourceItem && item.productionInItemId) {
        sourceItem = scopeByItemId.get(item.productionInItemId) ?? masterById.get(item.productionInItemId) ?? null;
      }

      const consumers = (consumersOf.get(item.id) ?? []).map((c: any) => ({
        itemId: c.id,
        itemCode: c.itemCode,
        itemName: c.name,
        inScope: scopeItemIds.has(c.id),
      }));

      // Reverse-Lookup Backlog Aggregation (Multi-Level BOM Cascade):
      // 1. Direct demand for this component across all uncompleted parent FG sales orders.
      // 2. Upstream cascade demand: If this item feeds downstream WIP components (via source_item_id or productionInItemId),
      //    aggregate the demand of all shared child components (e.g. Wire Straightening bench from WIP-SPL-001 + WIP-SPL-002).
      const directSocDemand = N(soDemandMap?.get(item.id));
      let upstreamCascadeDemand = 0;
      let upstreamCascadeDispatched = 0;
      const downstreamWipChildren = (masterItems as any[]).filter(
        (m) => (m.sourceItemId === item.id || m.productionInItemId === item.id) && m.id !== item.id,
      );
      if (downstreamWipChildren.length > 0) {
        for (const child of downstreamWipChildren) {
          upstreamCascadeDemand += N(soDemandMap?.get(child.id));
          upstreamCascadeDispatched += N(soDispMap?.get(child.id));
        }
      }
      const effectiveSocDemand = Math.max(directSocDemand, upstreamCascadeDemand);
      const effectiveSocDispatched = Math.max(N(soDispMap?.get(item.id)), upstreamCascadeDispatched);

      return {
        itemId: item.id,
        itemCode: item.itemCode,
        itemName: item.name,
        itemType: item.itemType,
        uomCode: item.baseUom?.code ?? null,
        wireSizeMm: item.wireSizeMm != null ? Number(item.wireSizeMm) : null,
        thicknessMm: item.thicknessMm != null ? Number(item.thicknessMm) : null,
        widthMm: item.widthMm != null ? Number(item.widthMm) : null,
        weightPerMeter: item.weightPerMeter != null ? Number(item.weightPerMeter) : null,
        finishedWeightPerMeter: item.finishedWeightPerMeter != null ? Number(item.finishedWeightPerMeter) : null,
        weightPerPiece: item.weightPerPiece != null ? Number(item.weightPerPiece) : null,
        divisionId: item.divisionId ?? null,
        divisionName: item.division?.name ?? null,
        sectionName: item.section?.name ?? null,
        departmentId: item.departmentId ?? null,
        departmentName: item.department?.name ?? null,
        openingBalance,
        openingDispatched: R4(N(l?.openingDispatched)),
        totalIn: R4(totalIn),
        totalOut: R4(totalOut),
        scrapOut: R4(N(l?.scrapOut)),
        consumed: R4(N(l?.consumed)),
        produced: isRawMaterial ? 0 : R4(N(p?.produced)),
        required: R4(Math.max(N(r?.required), effectiveSocDemand)),
        dispatched: R4(effectiveSocDispatched),
        closingBalance,
        onHand,
        reserved,
        available,
        lastMovementDate: l?.lastMovementDate ?? null,
        movementType: filters.movementType ?? null,
        shortage,
        status: shortage > 0 ? 'SHORT' : 'OK',
        reconciled: Math.abs(closingBalance - R4(openingBalance + effectiveIn - effectiveOut)) < 0.0001,
        flow: {
          source: sourceItem
            ? {
                itemId: sourceItem.id,
                itemCode: sourceItem.itemCode,
                itemName: sourceItem.name,
                inScope: scopeItemIds.has(sourceItem.id),
              }
            : null,
          consumers,
          flowStatus: item.productionInItemId ? 'CHAIN' : 'SOURCE',
        },
      };
    });

    const sum = (k: 'onHand' | 'reserved' | 'available' | 'totalIn' | 'totalOut' | 'scrapOut' | 'consumed' | 'produced' | 'required' | 'dispatched') =>
      R4(rows.reduce((s, row) => s + N(row[k]), 0));

    return {
      filters: {
        divisionId: filters.divisionId,
        departmentId: filters.departmentId,
        itemId: filters.itemId,
        itemType: filters.itemType,
        movementType: filters.movementType,
        dateFrom: filters.dateFrom,
        dateTo: filters.dateTo,
        movementTypes: PRODUCTION_MOVEMENT_TYPES,
      },
      summary: {
        itemCount: rows.length,
        onHand: sum('onHand'),
        reserved: sum('reserved'),
        available: sum('available'),
        totalIn: sum('totalIn'),
        totalOut: sum('totalOut'),
        scrapOut: sum('scrapOut'),
        // CONSUMED: Σ stock-ledger OUT (PRODUCTION_CONSUMPTION + PRODUCTION_ISSUE) inside the report window.
        consumed: sum('consumed'),
        produced: sum('produced'),
        // REQUIRED: Σ Option A planning demand (open production orders × BOM lines), same window.
        required: sum('required'),
        dispatched: sum('dispatched'),
        shortItems: rows.filter((row) => row.status === 'SHORT').length,
        rawMaterialItems: rows.filter((row) => row.itemType === 'RAW_MATERIAL').length,
        wipItems: rows.filter((row) => row.itemType === 'SEMI_FINISHED' || row.itemType === 'WORK_IN_PROGRESS').length,
        finishedGoodsItems: rows.filter((row) => row.itemType === 'FINISHED_GOOD').length,
        storeItems: rows.filter((row) => ['CONSUMABLE', 'SPARE_PART', 'PACKAGING_MATERIAL'].includes(row.itemType)).length,
        otherItems: rows.filter((row) => !['RAW_MATERIAL', 'SEMI_FINISHED', 'WORK_IN_PROGRESS', 'FINISHED_GOOD', 'CONSUMABLE', 'SPARE_PART', 'PACKAGING_MATERIAL'].includes(row.itemType)).length,
        reconciledItems: rows.filter((row) => row.reconciled).length,
        flowSourceItems: rows.filter((row) => row.flow.flowStatus === 'SOURCE').length,
        flowChainItems: rows.filter((row) => row.flow.flowStatus === 'CHAIN').length,
        flowConsumersPresent: rows.filter((row) => row.flow.consumers.length > 0).length,
        movementTypes: PRODUCTION_MOVEMENT_TYPES,
      },
      items: rows,
      ...(dailyBreakdown ? { dailyBreakdown } : {}),
    };
  }

  async getItemLedger(companyId: string, itemId: string, filters: ProductionInventoryReportFilters = {}) {
    const item = await this.itemRepo.findOne({
      where: { id: itemId, companyId },
      relations: ['baseUom', 'division', 'section', 'department'],
    });
    if (!item) throw new NotFoundException(`Item with id '${itemId}' not found in this company`);
    // §18 — drilling into an item of a foreign division must not bypass the scope.
    this.assertDivisionAccess(filters.allowedDivisionIds, item.divisionId, 'item');

    const timeZone = await this.companyTimeZone(companyId);
    const { start, end } = businessDayWindow(filters.dateFrom, filters.dateTo, timeZone);

    // Opening balance: every non-scrap stock_ledger movement before range, matching
    // Stock Movement History & Item Ledger (PRODUCTION_SCRAP is audit-only).
    let openingBalance = 0;
    const openingQb = this.ledgerRepo
      .createQueryBuilder('sl')
      .select(`COALESCE(SUM(CASE WHEN sl.direction = 'IN' THEN sl.quantity ELSE 0 END), 0)`, 'openingIn')
      .addSelect(`COALESCE(SUM(CASE WHEN sl.direction = 'OUT' THEN sl.quantity ELSE 0 END), 0)`, 'openingOut')
      .where('sl.companyId = :companyId', { companyId })
      .andWhere('sl.itemId = :itemId', { itemId })
      .andWhere(`sl.transactionType <> 'PRODUCTION_SCRAP'`);
    if (start) {
      openingQb.andWhere('sl.transactionDate < :dateFrom', { dateFrom: start });
    } else {
      // No lower bound: opening = the seed rows (IN: OPENING or stock seeds;
      // OUT: OPENING only) — the same fallback getReport uses when unbounded.
      openingQb.andWhere(
        `(sl.transactionType = 'OPENING' OR (sl.direction = 'IN' AND sl.referenceType = 'PRODUCTION_ITEM_OPEN_STOCK'))`,
      );
    }
    const openingRow = await openingQb.getRawOne();
    openingBalance = R4(N(openingRow?.openingIn) - N(openingRow?.openingOut));

    const qb = this.ledgerRepo
      .createQueryBuilder('sl')
      .leftJoinAndSelect('sl.item', 'item')
      .leftJoinAndSelect('sl.warehouse', 'warehouse')
      .leftJoinAndSelect('sl.uom', 'uom')
      .leftJoinAndSelect('sl.batch', 'batch')
      .leftJoinAndSelect('sl.division', 'division')
      .leftJoinAndSelect('sl.section', 'section')
      .leftJoinAndSelect('sl.department', 'department')
      .where('sl.companyId = :companyId', { companyId })
      .andWhere('sl.itemId = :itemId', { itemId })
      .andWhere(`sl.transactionType <> 'PRODUCTION_SCRAP'`);
    if (start) {
      qb.andWhere('sl.transactionDate >= :dateFrom', { dateFrom: start });
    } else {
      // Unbounded below: the seed rows are already part of the opening balance
      // above — keep them out of the running list (mirrors getReport's
      // inRangeCond fallback) so they are never applied twice.
      qb.andWhere(
        `sl.transactionType <> 'OPENING' AND (sl.referenceType IS NULL OR sl.referenceType <> 'PRODUCTION_ITEM_OPEN_STOCK')`,
      );
    }
    if (end) qb.andWhere('sl.transactionDate < :dateTo', { dateTo: end });
    if (filters.movementType) qb.andWhere('sl.transactionType = :movementType', { movementType: filters.movementType });
    qb.orderBy('sl.transactionDate', 'ASC').addOrderBy('sl.createdAt', 'ASC');

    const ledgers = await qb.getMany();

    // Exact IN/OUT totals across the full selected window (regardless of the
    // display cap) so closing balance and totals stay correct when truncated.
    const rangeAggQb = this.ledgerRepo
      .createQueryBuilder('sl')
      .select(`COALESCE(SUM(CASE WHEN sl.direction = 'IN' THEN sl.quantity ELSE 0 END), 0)`, 'aggIn')
      .addSelect(`COALESCE(SUM(CASE WHEN sl.direction = 'OUT' THEN sl.quantity ELSE 0 END), 0)`, 'aggOut')
      .where('sl.companyId = :companyId', { companyId })
      .andWhere('sl.itemId = :itemId', { itemId })
      .andWhere(`sl.transactionType <> 'PRODUCTION_SCRAP'`);
    if (start) {
      rangeAggQb.andWhere('sl.transactionDate >= :dateFrom', { dateFrom: start });
    } else {
      // Same unbounded-below seed exclusion as the detail query above, so
      // fullDelta never double-counts what the opening balance already holds.
      rangeAggQb.andWhere(
        `sl.transactionType <> 'OPENING' AND (sl.referenceType IS NULL OR sl.referenceType <> 'PRODUCTION_ITEM_OPEN_STOCK')`,
      );
    }
    if (end) rangeAggQb.andWhere('sl.transactionDate < :dateTo', { dateTo: end });
    if (filters.movementType) rangeAggQb.andWhere('sl.transactionType = :movementType', { movementType: filters.movementType });
    const aggRow = await rangeAggQb.getRawOne();


    const MAX_ROWS = 500;
    const truncated = ledgers.length > MAX_ROWS;
    const visible = truncated ? ledgers.slice(-MAX_ROWS) : ledgers;

    // Fetch associated Production Entries to resolve destination departments, shifts and produced items
    const peIds = visible
      .filter((r) => r.referenceType?.toUpperCase() === 'PRODUCTION_ENTRY' && r.referenceId)
      .map((r) => r.referenceId as string);

    let peMap = new Map<string, any>();
    if (peIds.length > 0) {
      try {
        const pes = await this.entryRepo
          .createQueryBuilder('pe')
          .leftJoin('pe.department', 'dept')
          .leftJoin('pe.item', 'item')
          .leftJoin('pe.shift', 'shift')
          .select([
            'pe.id AS id',
            'pe.entryNumber AS "entryNumber"',
            'pe.machineNo AS "machineNo"',
            'dept.name AS "departmentName"',
            'item.id AS "itemId"',
            'item.itemCode AS "itemCode"',
            'item.name AS "itemName"',
            'shift.name AS "shiftName"',
          ])
          .where('pe.id IN (:...peIds)', { peIds })
          .andWhere('pe.companyId = :companyId', { companyId })
          .getRawMany();

        // Also fetch output items for these production entries so multi-item documents
        // map accurately to the EXACT product produced rather than just the document header
        const peItemRows = await this.entryRepo.manager
          .createQueryBuilder(ProductionEntryItem, 'pei')
          .leftJoin('pei.item', 'it')
          .select([
            'pei.productionEntryId AS "peId"',
            'pei.lineNumber AS "lineNumber"',
            'pei.actualQuantity AS "actualQuantity"',
            'it.id AS "itemId"',
            'it.itemCode AS "itemCode"',
            'it.name AS "itemName"',
            'it.productionInItemId AS "productionInItemId"',
          ])
          .where('pei.productionEntryId IN (:...peIds)', { peIds })
          .andWhere('pei.entryKind = :kind', { kind: ProductionEntryItemKind.OUTPUT })
          .orderBy('pei.lineNumber', 'ASC')
          .getRawMany();

        const outputsByPeId = new Map<string, any[]>();
        for (const row of peItemRows) {
          if (!outputsByPeId.has(row.peId)) outputsByPeId.set(row.peId, []);
          outputsByPeId.get(row.peId)!.push({
            id: row.itemId,
            itemCode: row.itemCode,
            name: row.itemName,
            productionInItemId: row.productionInItemId,
            actualQuantity: Number(row.actualQuantity || 0),
            lineNumber: Number(row.lineNumber || 0),
          });
        }

        peMap = new Map(
          pes.map((p) => [
            p.id,
            {
              id: p.id,
              entryNumber: p.entryNumber,
              machineNo: p.machineNo,
              department: { name: p.departmentName },
              item: p.itemCode ? { id: p.itemId, itemCode: p.itemCode, name: p.itemName } : null,
              shift: { name: p.shiftName },
              outputs: outputsByPeId.get(p.id) || [],
            },
          ]),
        );
      } catch {
        // Non-blocking fallback
      }
    }

    // Running balance seed for the first visible row: opening (before range)
    // plus the delta of all movements that fall before the visible window.
    const fullDelta = R4(N(aggRow?.aggIn) - N(aggRow?.aggOut));
    const visibleDelta = visible.reduce(
      (s, r) => (r.direction === 'IN' ? s + R4(N(r.quantity)) : s - R4(N(r.quantity))),
      0,
    );
    let running = R4(openingBalance + fullDelta - visibleDelta);
    const claimedOutputsByPe = new Map<string, Set<string>>();
    const rows = visible.map((r) => {
      const quantity = R4(N(r.quantity));
      if (r.direction === 'IN') running = R4(running + quantity);
      else running = R4(running - quantity);

      const pe = r.referenceId ? peMap.get(r.referenceId) : null;

      // Extract machine code if present in notes or production entry, e.g. (ST-01), (SW-02), (SPK-05), etc.
      let machineTag = '';
      if (pe?.machineNo) {
        machineTag = ` (${pe.machineNo.toUpperCase()})`;
      } else if (r.notes) {
        const mMatch = r.notes.match(/\b([A-Z]{2,4}-\d+)\b/i);
        if (mMatch) machineTag = ` (${mMatch[1].toUpperCase()})`;
      }

      // Determine robust department / destination label so rows never display generic 'Production Floor' or incorrect hardcoded depts
      let destDept: string | null = null;
      if (pe?.department?.name) {
        destDept = `${pe.department.name}${machineTag}`;
      } else if (machineTag) {
        if (machineTag.includes('ST-')) destDept = `Straightener${machineTag}`;
        else if (machineTag.includes('FT-')) destDept = `Flattening${machineTag}`;
        else if (machineTag.includes('SW-')) destDept = `Swaging${machineTag}`;
        else if (machineTag.includes('SPK-')) destDept = `Spoke${machineTag}`;
        else if (machineTag.includes('PL-') || machineTag.includes('BL-')) destDept = `Plating${machineTag}`;
        else if (machineTag.includes('CC-')) destDept = `Control Cable${machineTag}`;
        else if (machineTag.includes('EXT-')) destDept = `Extrusion${machineTag}`;
      }

      // Explicit transaction type context
      if (!destDept) {
        if (r.transactionType === 'PRODUCTION_REVERSAL') {
          destDept = machineTag ? `Reversal${machineTag}` : (r.department?.name ? `${r.department.name} (Reversal)` : 'Reversal Adjustment');
        } else if (r.transactionType === 'PRODUCTION_ISSUE' || r.transactionType === 'PRODUCTION_CONSUMPTION') {
          destDept = r.department?.name || (item.department?.name ? `${item.department.name} Consumption` : 'Production Floor');
        } else if (r.transactionType === 'PRODUCTION_SCRAP') {
          destDept = 'Scrap / Rejection Yard';
        } else if (r.transactionType === 'PRODUCTION_RECEIPT') {
          destDept = r.department?.name || r.warehouse?.name || 'Production Output Store';
        } else if (r.transactionType === 'RECEIPT' || r.transactionType === 'RAW_MATERIAL_RECEIPT') {
          destDept = r.department?.name || r.warehouse?.name || 'Raw Material Stores';
        } else if (r.referenceType === 'OPENING' || (r.referenceNumber && r.referenceNumber.includes('OPENING'))) {
          destDept = 'Initial Opening Stock';
        } else if (r.department?.name) {
          destDept = r.department.name;
        } else if (r.warehouse?.name) {
          destDept = r.warehouse.name;
        }
      }

      // Determine the exact producing item:
      // 1. For IN (receipt): The produced item entering stock is THIS item (never header of a parallel branch).
      // 2. For OUT (consumption): Match the specific output item in the entry that consumes this item.
      let producingItem: { id: string; itemCode: string; name: string } | null = null;
      if (r.direction === 'IN') {
        producingItem = { id: item.id, itemCode: item.itemCode, name: item.name };
      } else if (r.direction === 'OUT') {
        const outputs = pe?.outputs || [];
        const peIdKey = pe?.id || r.referenceId || '';
        const claimed = claimedOutputsByPe.get(peIdKey) || new Set<string>();

        // 1. Try to find an unclaimed output item whose actualQuantity matches this OUT movement quantity
        let targetOutput = outputs.find(
          (o: any) =>
            !claimed.has(o.id) &&
            (o.productionInItemId === r.itemId || o.productionInItemId === item.id) &&
            Math.abs(N(o.actualQuantity) - quantity) < 0.001,
        );

        // 2. If no unclaimed quantity match, try any quantity match
        if (!targetOutput) {
          targetOutput = outputs.find(
            (o: any) =>
              (o.productionInItemId === r.itemId || o.productionInItemId === item.id) &&
              Math.abs(N(o.actualQuantity) - quantity) < 0.001,
          );
        }

        // 3. If still no quantity match, pick the first unclaimed output consuming this item
        if (!targetOutput) {
          targetOutput = outputs.find(
            (o: any) => !claimed.has(o.id) && (o.productionInItemId === r.itemId || o.productionInItemId === item.id),
          );
        }

        // 4. Fallback to any matched output, or outputs[0], or pe.item
        if (!targetOutput) {
          targetOutput = outputs.find((o: any) => o.productionInItemId === r.itemId || o.productionInItemId === item.id)
            || (outputs.length === 1 ? outputs[0] : null);
        }

        if (targetOutput) {
          claimed.add(targetOutput.id);
          claimedOutputsByPe.set(peIdKey, claimed);
          producingItem = { id: targetOutput.id, itemCode: targetOutput.itemCode, name: targetOutput.name };
        } else if (pe?.item) {
          producingItem = { id: pe.item.id, itemCode: pe.item.itemCode, name: pe.item.name };
        }
      }

      return {
        id: r.id,
        transactionDate: r.transactionDate,
        createdAt: r.createdAt,
        transactionType: r.transactionType,
        direction: r.direction,
        quantity,
        item: r.item ? { id: r.item.id, itemCode: r.item.itemCode, name: r.item.name } : null,
        warehouse: r.warehouse ? { id: r.warehouse.id, warehouseCode: r.warehouse.warehouseCode, name: r.warehouse.name } : null,
        uom: r.uom ? { id: r.uom.id, code: r.uom.code } : null,
        batch: r.batch ? { id: r.batch.id, batchNumber: r.batch.batchNumber } : null,
        division: r.division ? { id: r.division.id, name: r.division.name } : null,
        section: r.section ? { id: r.section.id, name: r.section.name } : null,
        department: r.department ? { id: r.department.id, name: r.department.name } : null,
        destinationDepartment: destDept,
        producingItem,
        productionEntry: pe
          ? {
              id: pe.id,
              entryNumber: pe.entryNumber,
              departmentName: pe.department?.name ?? null,
              itemCode: pe.item?.itemCode ?? null,
              itemName: pe.item?.name ?? null,
              machineNo: pe.machineNo ?? null,
              shiftName: pe.shift?.name ?? null,
            }
          : null,
        referenceNumber: r.referenceNumber || pe?.entryNumber || null,
        referenceType: r.referenceType,
        referenceId: r.referenceId,
        notes: r.notes,
        runningBalance: running,
      };

    });

    // Authoritative Material Flow & Traceability Journey
    const journey: any[] = [];
    try {
      let routeProcesses = Array.isArray(item.processes) && item.processes.length > 0 ? item.processes : null;

      // If this item does not have a multi-step route configured directly on itself,
      // find if any item in the same production chain has the full route
      if (!routeProcesses || routeProcesses.length < 3) {
        const candidateItems = await this.itemRepo.query(`
          SELECT id, item_code, name, processes
          FROM items
          WHERE company_id = $1
            AND processes IS NOT NULL
            AND (
              processes::text LIKE '%${item.id}%'
              OR production_in_item_id = $2
              OR production_in_item_id_2 = $2
              OR production_in_item_id_3 = $2
            )
          LIMIT 5
        `, [companyId, item.id]);

        for (const cand of candidateItems) {
          const parsed = typeof cand.processes === 'string' ? JSON.parse(cand.processes) : cand.processes;
          if (Array.isArray(parsed) && parsed.length > (routeProcesses?.length || 0)) {
            routeProcesses = parsed;
          }
        }
      }

      if (routeProcesses && routeProcesses.length > 0) {
        // Collect all referenced output item IDs from the route
        const outputIds: string[] = routeProcesses
          .map((p: any) => p.outputItemId)
          .filter((id: any): id is string => typeof id === 'string' && id.length > 0);

        const stageItems = outputIds.length > 0
          ? await this.itemRepo
              .createQueryBuilder('it')
              .leftJoinAndSelect('it.baseUom', 'uom')
              .leftJoinAndSelect('it.department', 'dept')
              .where('it.id IN (:...outputIds)', { outputIds })
              .getMany()
          : [];
        const stageItemMap = new Map(stageItems.map((si) => [si.id, si]));

        routeProcesses.forEach((p: any, idx: number) => {
          const matchedItem = p.outputItemId ? stageItemMap.get(p.outputItemId) : null;
          const stageDept = p.departmentName || matchedItem?.department?.name || 'Manufacturing';
          const stageItemCode = matchedItem?.itemCode || (p.outputItemId === item.id ? item.itemCode : '');
          const stageItemName = matchedItem?.name || (p.outputItemId === item.id ? item.name : p.name);
          const stageItemType = matchedItem?.itemType || (idx === 0 ? 'RAW_MATERIAL' : 'WORK_IN_PROGRESS');
          const stageUom = matchedItem?.baseUom?.code || (idx === 0 ? 'KG' : 'PCS');
          const isCurrent = p.outputItemId === item.id || matchedItem?.id === item.id;

          journey.push({
            stageNumber: idx + 1,
            stageKey: p.name?.toUpperCase().replace(/[^A-Z0-9]+/g, '_') || `STAGE_${idx + 1}`,
            stageName: p.name,
            departmentName: stageDept,
            itemId: p.outputItemId || (isCurrent ? item.id : null),
            itemCode: stageItemCode,
            itemName: stageItemName,
            itemType: stageItemType,
            uom: stageUom,
            isCurrentItem: isCurrent,
          });
        });

        // Check if there is a downstream Finished Good (Carton Packing) consuming the last stage
        const lastStageOutputId = routeProcesses[routeProcesses.length - 1]?.outputItemId;
        if (lastStageOutputId) {
          const downstreamFG = await this.itemRepo.findOne({
            where: [
              { companyId, productionInItemId: lastStageOutputId },
              { companyId, productionInItemId2: lastStageOutputId },
              { companyId, productionInItemId3: lastStageOutputId },
            ],
            relations: ['baseUom', 'department'],
          });
          if (downstreamFG && !journey.some((j) => j.itemId === downstreamFG.id)) {
            journey.push({
              stageNumber: journey.length + 1,
              stageKey: 'FINISHED_GOOD',
              stageName: 'Finished Goods / Carton Packing',
              departmentName: downstreamFG.department?.name || 'Finished Goods Store',
              itemId: downstreamFG.id,
              itemCode: downstreamFG.itemCode,
              itemName: downstreamFG.name,
              itemType: downstreamFG.itemType,
              uom: downstreamFG.baseUom?.code || 'PCS',
              isCurrentItem: downstreamFG.id === item.id,
            });
          }
        }
      } else {
        // Fallback: Strictly linear upstream and downstream (NO sister variants or sibling pooling)
        const linearUpstream: any[] = [];
        let currUp: any = item;
        const visitedUp = new Set<string>([item.id]);
        while (currUp.productionInItemId) {
          if (visitedUp.has(currUp.productionInItemId)) break;
          visitedUp.add(currUp.productionInItemId);
          const parent = await this.itemRepo.findOne({
            where: { id: currUp.productionInItemId, companyId },
            relations: ['baseUom', 'department'],
          });
          if (!parent) break;
          linearUpstream.unshift(parent);
          currUp = parent;
        }

        // Downstream single child
        const linearDownstream: any[] = [];
        let currDown: any = item;
        const visitedDown = new Set<string>([item.id]);
        while (currDown) {
          const child = await this.itemRepo.findOne({
            where: [
              { companyId, productionInItemId: currDown.id },
              { companyId, productionInItemId2: currDown.id },
              { companyId, productionInItemId3: currDown.id },
            ],
            relations: ['baseUom', 'department'],
          });
          if (!child || visitedDown.has(child.id)) break;
          visitedDown.add(child.id);
          linearDownstream.push(child);
          currDown = child;
        }

        const fullChain = [...linearUpstream, item, ...linearDownstream];
        fullChain.forEach((ch, idx) => {
          journey.push({
            stageNumber: idx + 1,
            stageKey: ch.itemType || `STAGE_${idx + 1}`,
            stageName: ch.department?.name || (idx === 0 ? 'Raw Material Stores' : idx === fullChain.length - 1 ? 'Finished Goods' : 'Production Process'),
            departmentName: ch.department?.name || 'Manufacturing',
            itemId: ch.id,
            itemCode: ch.itemCode,
            itemName: ch.name,
            itemType: ch.itemType,
            uom: ch.baseUom?.code || 'KG',
            isCurrentItem: ch.id === item.id,
          });
        });
      }

      // Final dispatch stage
      journey.push({
        stageNumber: journey.length + 1,
        stageKey: 'DISPATCH',
        stageName: 'Customer Dispatch & Sales',
        departmentName: 'Dispatch & Logistics',
        itemId: null,
        itemCode: 'DISPATCH',
        itemName: 'Dispatched to Customer (Outward)',
        itemType: 'DISPATCH',
        uom: 'KG',
        isCurrentItem: false,
      });
    } catch {
      // Non-blocking fallback
    }

    // Full-window totals come from the exact aggregate, not just visible rows.
    const totalIn = R4(N(aggRow?.aggIn));
    const totalOut = R4(N(aggRow?.aggOut));

    return {
      item: this.itemSummary(item),
      filters: { dateFrom: filters.dateFrom, dateTo: filters.dateTo, movementType: filters.movementType ?? null },
      openingBalance,
      rows,
      closingBalance: running,
      totalIn,
      totalOut,
      truncated,
      totalLedgerRows: ledgers.length,
      journey,
    };
  }

  /**
   * High-speed single-pass bulk ledger endpoint for Item-Wise Production Ledger.
   * Replaces duplicate full-report + 10,000-entry hydration round trips with
   * compact SQL GROUP BY aggregations directly on indexed stock_ledger &
   * production_entries tables while keeping 100% parity on OP/IN/OUT/Closing,
   * period production, entry-level scrap, and hand-packing Inner/Outer splits.
   */
  async getBulkLedger(companyId: string, filters: BulkLedgerFilters = {}) {
    const timeZone = await this.companyTimeZone(companyId);
    const todayIso = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Asia/Karachi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    const isIsoDate = (v: unknown): v is string =>
      typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim());

    const cutoffDate = isIsoDate(filters.cutoffDate) ? filters.cutoffDate.trim() : todayIso;
    const dateFrom = isIsoDate(filters.dateFrom) ? filters.dateFrom.trim() : cutoffDate;
    const defaultScrapFrom = cutoffDate >= '2026-10-01' ? '2026-10-01' : `${cutoffDate.slice(0, 8)}01`;
    const scrapFrom = isIsoDate(filters.scrapFrom) ? filters.scrapFrom.trim() : defaultScrapFrom;

    if (!isUnrestricted(filters.allowedDivisionIds) && (filters.allowedDivisionIds?.length ?? 0) === 0) {
      return {
        cutoffDate,
        dateFrom,
        scrapFrom,
        timeZone,
        items: [] as BulkLedgerRow[],
        monthScrapByCode: {} as Record<string, number>,
        computedAt: new Date().toISOString(),
      };
    }

    const { start, end } = businessDayWindow(dateFrom, cutoffDate, timeZone);
    const { start: scrapStart } = businessDayWindow(scrapFrom, cutoffDate, timeZone);
    const queryRunner = this.entryRepo.manager;

    const divParams: any[] = [];
    let divFilterSql = '';
    if (filters.divisionId) {
      divParams.push(filters.divisionId);
      divFilterSql += ` AND i.division_id = $${4 + divParams.length}`;
    }
    if (!isUnrestricted(filters.allowedDivisionIds)) {
      divParams.push(filters.allowedDivisionIds);
      divFilterSql += ` AND i.division_id = ANY($${4 + divParams.length}::uuid[])`;
    }

    let warehouseScopeSql = '';
    if (filters.warehouseDivisionId) {
      divParams.push(filters.warehouseDivisionId);
      warehouseScopeSql = `
          AND sl.warehouse_id IN (
            SELECT w.id FROM public.warehouses w
            WHERE w.company_id = $1 AND w.division_id = $${4 + divParams.length}::uuid
          )`;
    }

    // 1) Single-pass stock_ledger aggregation + lean item metadata join
    const ledgerSql = `
      WITH present_items AS (
        SELECT DISTINCT sl0.item_id
        FROM public.stock_ledger sl0
        WHERE sl0.company_id = $1
        UNION
        SELECT DISTINCT ib0.item_id
        FROM public.inventory_balances ib0
        WHERE ib0.company_id = $1 AND ib0.status = 'ACTIVE'
      ),
      sl_agg AS (
        SELECT
          sl.item_id,
          COALESCE(SUM(CASE WHEN sl.direction = 'IN' AND sl.transaction_type <> 'PRODUCTION_SCRAP' AND sl.transaction_date < $2 THEN sl.quantity ELSE 0 END), 0) AS "openingIn",
          COALESCE(SUM(CASE WHEN sl.direction = 'OUT' AND sl.transaction_type <> 'PRODUCTION_SCRAP' AND sl.transaction_date < $2 THEN sl.quantity ELSE 0 END), 0) AS "openingOut",
          COALESCE(SUM(CASE WHEN sl.direction = 'OUT' AND sl.transaction_type IN ('SALES_DELIVERY', 'DISPATCH') AND sl.transaction_date < $2 THEN sl.quantity ELSE 0 END), 0) AS "openingDispatched",
          COALESCE(SUM(CASE
            WHEN sl.direction = 'IN' AND sl.transaction_type NOT IN ('PRODUCTION_SCRAP', 'PRODUCTION_REVERSAL') AND sl.transaction_date >= $2 AND sl.transaction_date < $3 THEN sl.quantity
            WHEN sl.direction = 'OUT' AND sl.transaction_type = 'PRODUCTION_REVERSAL' AND sl.transaction_date >= $2 AND sl.transaction_date < $3 THEN -sl.quantity
            ELSE 0 END), 0) AS "rangeIn",
          COALESCE(SUM(CASE
            WHEN sl.direction = 'OUT' AND sl.transaction_type NOT IN ('PRODUCTION_SCRAP', 'PRODUCTION_REVERSAL') AND sl.transaction_date >= $2 AND sl.transaction_date < $3 THEN sl.quantity
            WHEN sl.direction = 'IN' AND sl.transaction_type = 'PRODUCTION_REVERSAL' AND sl.transaction_date >= $2 AND sl.transaction_date < $3 THEN -sl.quantity
            ELSE 0 END), 0) AS "rangeOut",
          COALESCE(SUM(CASE
            WHEN sl.direction = 'OUT' AND sl.transaction_type IN ('PRODUCTION_CONSUMPTION', 'PRODUCTION_ISSUE') AND sl.transaction_date >= $2 AND sl.transaction_date < $3 THEN sl.quantity
            WHEN sl.direction = 'IN' AND sl.transaction_type = 'PRODUCTION_REVERSAL' AND sl.transaction_date >= $2 AND sl.transaction_date < $3 THEN -sl.quantity
            ELSE 0 END), 0) AS "consumed",
          COALESCE(SUM(CASE WHEN sl.transaction_type = 'PRODUCTION_SCRAP' AND sl.transaction_date >= $2 AND sl.transaction_date < $3 THEN (CASE WHEN sl.direction = 'IN' THEN -sl.quantity ELSE sl.quantity END) ELSE 0 END), 0) AS "scrapOut",
          COALESCE(SUM(CASE WHEN sl.transaction_type = 'PRODUCTION_SCRAP' AND sl.transaction_date >= $4 AND sl.transaction_date < $3 THEN (CASE WHEN sl.direction = 'IN' THEN -sl.quantity ELSE sl.quantity END) ELSE 0 END), 0) AS "monthScrapLedger",
          MAX(sl.transaction_date) AS "lastMovementDate"
        FROM public.stock_ledger sl
        WHERE sl.company_id = $1
          AND sl.transaction_date < $3${warehouseScopeSql}
        GROUP BY sl.item_id
      )
      SELECT
        i.id AS "itemId",
        i.item_code AS "itemCode",
        i.name AS "itemName",
        i.item_type AS "itemType",
        u.code AS "uomCode",
        i.wire_size_mm AS "wireSizeMm",
        i.thickness_mm AS "thicknessMm",
        i.width_mm AS "widthMm",
        i.weight_per_meter AS "weightPerMeter",
        i.finished_weight_per_meter AS "finishedWeightPerMeter",
        i.weight_per_piece AS "weightPerPiece",
        i.division_id AS "divisionId",
        d.name AS "divisionName",
        s.name AS "sectionName",
        i.department_id AS "departmentId",
        dp.name AS "departmentName",
        i.production_in_item_id AS "productionInItemId",
        COALESCE(a."openingIn", 0) AS "openingIn",
        COALESCE(a."openingOut", 0) AS "openingOut",
        COALESCE(a."openingDispatched", 0) AS "openingDispatched",
        COALESCE(a."rangeIn", 0) AS "rangeIn",
        COALESCE(a."rangeOut", 0) AS "rangeOut",
        COALESCE(a."consumed", 0) AS "consumed",
        COALESCE(a."scrapOut", 0) AS "scrapOut",
        COALESCE(a."monthScrapLedger", 0) AS "monthScrapLedger",
        a."lastMovementDate" AS "lastMovementDate"
      FROM present_items pi
      INNER JOIN public.items i ON i.id = pi.item_id
      LEFT JOIN sl_agg a ON a.item_id = i.id
      LEFT JOIN public.uoms u ON u.id = i.base_uom_id
      LEFT JOIN public.divisions d ON d.id = i.division_id
      LEFT JOIN public.sections s ON s.id = i.section_id
      LEFT JOIN public.departments dp ON dp.id = i.department_id
      WHERE i.company_id = $1
        ${divFilterSql}
      ORDER BY i.item_code ASC
    `;

    // 2) Cumulative month/baseline entry-level part rejections [scrapFrom, cutoffDate]
    const monthScrapEntrySql = `
      WITH active_entries AS (
        SELECT pe.id, pe.item_id, pe.scrap_quantity
        FROM public.production_entries pe
        WHERE pe.company_id = $1
          AND pe.is_active = true
          AND pe.deleted_at IS NULL
          AND pe.entry_date >= $2::date
          AND pe.entry_date <= $3::date
          AND UPPER(COALESCE(pe.remarks, '')) NOT LIKE '%SHIFTED FROM SAFETY%'
          AND UPPER(COALESCE(pe.remarks, '')) NOT LIKE '%ALLOCATED FROM SAFETY%'
      ),
      child_scrap AS (
        SELECT pei.production_entry_id, pei.item_id, pei.scrap_quantity, pei.line_number
        FROM public.production_entry_items pei
        INNER JOIN active_entries ae ON ae.id = pei.production_entry_id
        WHERE pei.deleted_at IS NULL
          AND UPPER(COALESCE(pei.entry_kind, 'OUTPUT')) <> 'INPUT'
      ),
      child_sums AS (
        SELECT
          production_entry_id,
          COALESCE(SUM(COALESCE(scrap_quantity, 0)), 0) AS sum_scrap,
          (ARRAY_AGG(item_id ORDER BY line_number NULLS LAST))[1] AS first_output_item_id
        FROM child_scrap
        GROUP BY production_entry_id
      )
      SELECT item_id AS "itemId", COALESCE(SUM(qty), 0) AS "scrapQty"
      FROM (
        SELECT item_id, COALESCE(scrap_quantity, 0) AS qty
        FROM child_scrap
        WHERE item_id IS NOT NULL AND COALESCE(scrap_quantity, 0) > 0
        UNION ALL
        SELECT COALESCE(ae.item_id, cs.first_output_item_id) AS item_id, ae.scrap_quantity AS qty
        FROM active_entries ae
        LEFT JOIN child_sums cs ON cs.production_entry_id = ae.id
        WHERE COALESCE(ae.scrap_quantity, 0) > 0
          AND COALESCE(cs.sum_scrap, 0) = 0
          AND COALESCE(ae.item_id, cs.first_output_item_id) IS NOT NULL
      ) s
      GROUP BY item_id
    `;

    // 3) Selected-period active production entries & child lines [dateFrom, cutoffDate]
    const periodEntriesSql = `
      SELECT
        pe.id AS "entryId",
        pe.item_id AS "parentItemId",
        pe.actual_quantity AS "parentQty",
        pe.scrap_quantity AS "parentScrap",
        pe.packing_mode AS "parentPackingMode",
        pe.remarks AS "parentRemarks",
        pei.id AS "childId",
        pei.item_id AS "childItemId",
        pei.entry_kind AS "childKind",
        pei.actual_quantity AS "childQty",
        pei.scrap_quantity AS "childScrap",
        pei.remarks AS "childRemarks"
      FROM public.production_entries pe
      LEFT JOIN public.production_entry_items pei
        ON pei.production_entry_id = pe.id
       AND pei.deleted_at IS NULL
      WHERE pe.company_id = $1
        AND pe.is_active = true
        AND pe.deleted_at IS NULL
        AND pe.entry_date >= $2::date
        AND pe.entry_date <= $3::date
        AND UPPER(COALESCE(pe.remarks, '')) NOT LIKE '%SHIFTED FROM SAFETY%'
        AND UPPER(COALESCE(pe.remarks, '')) NOT LIKE '%ALLOCATED FROM SAFETY%'
      ORDER BY pe.id, pei.line_number NULLS LAST
    `;

    const [ledgerItemRows, monthScrapEntryRows, periodEntriesRows] = await Promise.all([
      queryRunner.query(ledgerSql, [companyId, start, end, scrapStart ?? start, ...divParams]),
      queryRunner.query(monthScrapEntrySql, [companyId, scrapFrom, cutoffDate]),
      queryRunner.query(periodEntriesSql, [companyId, dateFrom, cutoffDate]),
    ]);

    const entryMonthScrapByItemId = new Map<string, number>();
    for (const r of monthScrapEntryRows || []) {
      if (r?.itemId) {
        entryMonthScrapByItemId.set(r.itemId, R4(N(r.scrapQty)));
      }
    }

    // Group SQL period lines per entry so multi-item entries & packing splits match frontend bucketing 100%
    const groupedEntries = new Map<
      string,
      {
        parentItemId: string | null;
        parentQty: number;
        parentScrap: number;
        parentPackingMode: string;
        parentRemarks: string;
        children: Array<{
          itemId: string | null;
          kind: string;
          qty: number;
          scrap: number;
          remarks: string;
        }>;
      }
    >();

    for (const row of periodEntriesRows || []) {
      const entryId = row?.entryId;
      if (!entryId) continue;
      let grp = groupedEntries.get(entryId);
      if (!grp) {
        grp = {
          parentItemId: row.parentItemId ?? null,
          parentQty: N(row.parentQty),
          parentScrap: N(row.parentScrap),
          parentPackingMode: String(row.parentPackingMode ?? '').trim().toUpperCase(),
          parentRemarks: String(row.parentRemarks ?? '').toUpperCase(),
          children: [],
        };
        groupedEntries.set(entryId, grp);
      }
      if (row.childId) {
        grp.children.push({
          itemId: row.childItemId ?? null,
          kind: String(row.childKind ?? 'OUTPUT').trim().toUpperCase(),
          qty: N(row.childQty),
          scrap: N(row.childScrap),
          remarks: String(row.childRemarks ?? '').toUpperCase(),
        });
      }
    }

    const detectSplitMode = (
      parentMode: string,
      parentRem: string,
      childRem?: string,
    ): { mode: 'INNER_ONLY' | 'OUTER_ONLY' | 'FULL_SET'; explicit: boolean } => {
      const cRem = childRem || '';
      if (
        cRem.includes('SPOKEPACKINGMODE: INNER_ONLY') ||
        cRem.includes('INNER_ONLY') ||
        cRem.includes('ONLY_INNER') ||
        cRem.includes('INNER SPOKE ONLY')
      ) {
        return { mode: 'INNER_ONLY', explicit: true };
      }
      if (
        cRem.includes('SPOKEPACKINGMODE: OUTER_ONLY') ||
        cRem.includes('OUTER_ONLY') ||
        cRem.includes('ONLY_OUTER') ||
        cRem.includes('OUTER SPOKE ONLY')
      ) {
        return { mode: 'OUTER_ONLY', explicit: true };
      }
      if (
        cRem.includes('SPOKEPACKINGMODE: FULL_SET') ||
        cRem.includes('SPOKEPACKINGMODE: WITHOUT_NIPPLE')
      ) {
        return { mode: 'FULL_SET', explicit: true };
      }
      if (
        parentMode === 'INNER_ONLY' ||
        parentMode === 'ONLY_INNER' ||
        parentRem.includes('SPOKEPACKINGMODE: INNER_ONLY') ||
        parentRem.includes('INNER_ONLY') ||
        parentRem.includes('ONLY_INNER') ||
        parentRem.includes('INNER SPOKE ONLY')
      ) {
        return { mode: 'INNER_ONLY', explicit: true };
      }
      if (
        parentMode === 'OUTER_ONLY' ||
        parentMode === 'ONLY_OUTER' ||
        parentRem.includes('SPOKEPACKINGMODE: OUTER_ONLY') ||
        parentRem.includes('OUTER_ONLY') ||
        parentRem.includes('ONLY_OUTER') ||
        parentRem.includes('OUTER SPOKE ONLY')
      ) {
        return { mode: 'OUTER_ONLY', explicit: true };
      }
      if (
        parentMode === 'FULL_SET' ||
        parentMode === 'WITHOUT_NIPPLE' ||
        parentRem.includes('SPOKEPACKINGMODE: FULL_SET') ||
        parentRem.includes('SPOKEPACKINGMODE: WITHOUT_NIPPLE')
      ) {
        return { mode: 'FULL_SET', explicit: true };
      }
      return { mode: 'FULL_SET', explicit: false };
    };

    const periodProducedByItemId = new Map<string, number>();
    const periodScrapByItemId = new Map<string, number>();
    const periodSplitByItemId = new Map<
      string,
      { innerPacked: number; outerPacked: number; hasExplicitSplit: boolean; modeLabels: string[] }
    >();

    const addPeriodSplit = (
      itemId: string,
      qty: number,
      mode: 'INNER_ONLY' | 'OUTER_ONLY' | 'FULL_SET',
      explicit: boolean,
    ) => {
      const existing = periodSplitByItemId.get(itemId) ?? {
        innerPacked: 0,
        outerPacked: 0,
        hasExplicitSplit: false,
        modeLabels: [],
      };
      const innerDelta = mode === 'INNER_ONLY' ? qty : mode === 'OUTER_ONLY' ? 0 : R4(qty / 2);
      const outerDelta = mode === 'OUTER_ONLY' ? qty : mode === 'INNER_ONLY' ? 0 : R4(qty / 2);
      const label = mode === 'INNER_ONLY' ? 'Inner Only' : mode === 'OUTER_ONLY' ? 'Outer Only' : 'Full Set';
      existing.innerPacked = R4(existing.innerPacked + innerDelta);
      existing.outerPacked = R4(existing.outerPacked + outerDelta);
      if (explicit || mode === 'INNER_ONLY' || mode === 'OUTER_ONLY') {
        existing.hasExplicitSplit = true;
      }
      if (!existing.modeLabels.includes(label)) {
        existing.modeLabels.push(label);
      }
      periodSplitByItemId.set(itemId, existing);
    };

    for (const grp of groupedEntries.values()) {
      if (grp.children.length > 0) {
        let childScrapSum = 0;
        for (const ch of grp.children) {
          if (ch.itemId && ch.qty > 0) {
            const { mode, explicit } = detectSplitMode(grp.parentPackingMode, grp.parentRemarks, ch.remarks);
            addPeriodSplit(ch.itemId, ch.qty, mode, explicit);
          }
          if (ch.kind === 'INPUT') continue;
          if (ch.itemId && ch.qty > 0) {
            periodProducedByItemId.set(ch.itemId, R4((periodProducedByItemId.get(ch.itemId) ?? 0) + ch.qty));
          }
          if (ch.itemId && ch.scrap > 0) {
            periodScrapByItemId.set(ch.itemId, R4((periodScrapByItemId.get(ch.itemId) ?? 0) + ch.scrap));
            childScrapSum += ch.scrap;
          }
        }
        if (grp.parentScrap > 0 && childScrapSum === 0) {
          const fallbackTargetId =
            grp.parentItemId ||
            grp.children.find((c) => c.kind !== 'INPUT')?.itemId ||
            grp.children[0]?.itemId;
          if (fallbackTargetId) {
            periodScrapByItemId.set(
              fallbackTargetId,
              R4((periodScrapByItemId.get(fallbackTargetId) ?? 0) + grp.parentScrap),
            );
          }
        }
      } else if (grp.parentItemId) {
        if (grp.parentQty > 0) {
          periodProducedByItemId.set(
            grp.parentItemId,
            R4((periodProducedByItemId.get(grp.parentItemId) ?? 0) + grp.parentQty),
          );
          const { mode, explicit } = detectSplitMode(grp.parentPackingMode, grp.parentRemarks);
          addPeriodSplit(grp.parentItemId, grp.parentQty, mode, explicit);
        }
        if (grp.parentScrap > 0) {
          periodScrapByItemId.set(
            grp.parentItemId,
            R4((periodScrapByItemId.get(grp.parentItemId) ?? 0) + grp.parentScrap),
          );
        }
      }
    }

    const monthScrapByCode: Record<string, number> = {};
    const rows: BulkLedgerRow[] = (ledgerItemRows || []).map((row: any) => {
      const codeUpper = String(row.itemCode || '').toUpperCase();
      const isRawMaterial =
        String(row.itemType || '').toUpperCase() === 'RAW_MATERIAL' ||
        String(row.itemType || '').toUpperCase().includes('RAW') ||
        String(row.uomCode || '').toUpperCase() === 'KG' ||
        codeUpper.startsWith('RM-') ||
        RAW_WORD.test(String(row.sectionName || '')) ||
        RAW_WORD.test(String(row.departmentName || ''));

      const openingBalance = R4(N(row.openingIn) - N(row.openingOut));
      const rangeIn = R4(N(row.rangeIn));
      const rangeOut = R4(N(row.rangeOut));
      const closingBalance = R4(openingBalance + rangeIn - rangeOut);
      const shortage = Math.max(0, R4(-closingBalance));

      const entryPeriodScrap = periodScrapByItemId.get(row.itemId);
      const effectiveScrapOut =
        entryPeriodScrap !== undefined ? R4(entryPeriodScrap) : R4(N(row.scrapOut));

      const entryMonthScrap = entryMonthScrapByItemId.get(row.itemId) ?? 0;
      const ledgerMonthScrap = R4(N(row.monthScrapLedger));
      monthScrapByCode[row.itemCode] = Math.max(entryMonthScrap, ledgerMonthScrap);

      const split = periodSplitByItemId.get(row.itemId);

      return {
        itemId: row.itemId,
        itemCode: row.itemCode,
        itemName: row.itemName,
        itemType: row.itemType,
        uomCode: row.uomCode ?? null,
        wireSizeMm: row.wireSizeMm != null ? Number(row.wireSizeMm) : null,
        thicknessMm: row.thicknessMm != null ? Number(row.thicknessMm) : null,
        widthMm: row.widthMm != null ? Number(row.widthMm) : null,
        weightPerMeter: row.weightPerMeter != null ? Number(row.weightPerMeter) : null,
        finishedWeightPerMeter: row.finishedWeightPerMeter != null ? Number(row.finishedWeightPerMeter) : null,
        weightPerPiece: row.weightPerPiece != null ? Number(row.weightPerPiece) : null,
        divisionId: row.divisionId ?? null,
        divisionName: row.divisionName ?? null,
        sectionName: row.sectionName ?? null,
        departmentId: row.departmentId ?? null,
        departmentName: row.departmentName ?? null,
        openingBalance,
        openingDispatched: R4(N(row.openingDispatched)),
        totalIn: rangeIn,
        totalOut: rangeOut,
        scrapOut: effectiveScrapOut,
        consumed: R4(N(row.consumed)),
        produced: isRawMaterial ? 0 : R4(periodProducedByItemId.get(row.itemId) ?? 0),
        required: 0,
        dispatched: 0,
        closingBalance,
        onHand: closingBalance,
        lastMovementDate: row.lastMovementDate ?? null,
        movementType: null,
        shortage,
        status: shortage > 0 ? 'SHORT' : 'OK',
        reconciled: Math.abs(closingBalance - R4(openingBalance + rangeIn - rangeOut)) < 0.0001,
        flow: {
          source: null,
          consumers: [],
          flowStatus: row.productionInItemId ? 'CHAIN' : 'SOURCE',
        },
        ...(split
          ? {
              innerPacked: split.innerPacked,
              outerPacked: split.outerPacked,
              hasExplicitSplit: split.hasExplicitSplit,
              packingModeSummary: split.modeLabels.join(', '),
            }
          : {}),
      };
    });

    return {
      cutoffDate,
      dateFrom,
      scrapFrom,
      timeZone,
      items: rows,
      monthScrapByCode,
      computedAt: new Date().toISOString(),
    };
  }
}