import { inventoryCardRows, isMainStore, type OpenPoBalance } from './dashboard-inventory.util';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, IsNull, Not, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { ProductionEntry } from '../../production/entities/production-entry.entity';
import { Machine } from '../../production/entities/machine.entity';
import { Shift } from '../../production/entities/shift.entity';
import { MachineTarget } from '../../machine-target/entities/machine-target.entity';
import { Item, ItemPriorityTier, ItemStatus } from '../../item/entities/item.entity';
import { StockLedger } from '../../inventory/entities/stock-ledger.entity';
import { InventoryBalance } from '../../inventory/entities/inventory-balance.entity';
import { PurchaseOrder } from '../../procurement/entities/purchase-order.entity';
import { PurchaseOrderLine } from '../../procurement/entities/purchase-order-line.entity';
import { SalesOrder } from '../../sales/entities/sales-order.entity';
import { ActivityLog } from '../../audit/entities/activity-log.entity';
import { Department } from '../../organization/entities/department.entity';
import { Division } from '../../organization/entities/division.entity';
import { Section } from '../../organization/entities/section.entity';
import { Warehouse } from '../../organization/entities/warehouse.entity';
import { BomLine } from '../../bom/entities/bom-line.entity';
import { ProductionRouting, RoutingOperation, RoutingStatus } from '../../production-routing/entities';
import { ItemBarcode } from '../../item/entities/item-barcode.entity';
import { UomConversion } from '../../item/entities/uom-conversion.entity';
import { Uom } from '../../item/entities/uom.entity';
import { applyDivisionScopeFilter } from '../../../common/division-scope.util';
import { floorWiseDepartmentRank, sortDepartmentsFloorWise } from '../../../common/floor-wise-department.util';
import {
  buildDashboardOrderLoadAndTopCustomers,
  DashboardSalesDeliveryRow,
  DashboardSalesOrderRow,
  DashboardTopCustomersResponse,
  dominantUnit,
  lineCartons,
  normalizeDashboardQty,
} from './dashboard-sales-top.util';
import { loadStageDowntime, StageDowntime, StageDowntimeFilters } from './dashboard-downtime.util';
import { lowStockThresholdFactor } from '../../../common/utils/company-settings.util';
import { isLooseNippleItem } from '../../sales/services/fgr-available.util';

export interface DashboardFilters {
  divisionId?: string;
  sectionId?: string;
  departmentId?: string;
  shiftId?: string;
  machineId?: string;
  itemId?: string;
  dateFrom?: string;
  dateTo?: string;
  itemType?: string;
  status?: string;
  search?: string;
  warehouseId?: string;
  /**
   * Prompt #16 — server-side division scope resolved by `DivisionScopeGuard`.
   * `undefined` = unrestricted (legacy behaviour); a list restricts the query
   * to exactly those divisions; an empty list denies everything.
   */
  allowedDivisionIds?: string[];
}

/** Purchase orders that are finished: never open, never overdue. */
const CLOSED_PO_STATUSES = ['FULLY_RECEIVED', 'CLOSED', 'CANCELLED', 'FULLY_INVOICED', 'REJECTED', 'COMPLETED'];

/** Dashboard filters for order cards: the top Division filter plus the user's division scope. */
export interface DashboardOrderFilters {
  divisionId?: string;
  allowedDivisionIds?: string[];
}

/** Today's calendar date (YYYY-MM-DD) in the server's local time zone. */
const localToday = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Quantity per canonical unit (PCS, MTR, COIL, KG, …). */
export type ExecutiveUnitTotals = Record<string, number>;

export interface ExecutiveKpis {
  /** SPOKE → PCS / GRS · CTN, CABLE → MTR / COIL, ALL → multi-unit summary. */
  divisionKind: 'SPOKE' | 'CABLE' | 'ALL' | 'OTHER';
  divisionCode: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  production: {
    actual: number;
    target: number;
    achievementPct: number;
    entries: number;
    itemsProduced: number;
    units: Record<string, { actual: number; target: number }>;
  };
  dispatch: {
    dispatched: ExecutiveUnitTotals;
    /** Spoke cartons dispatched, at each item's pack size. */
    cartons: number;
    readyStock: ExecutiveUnitTotals;
    fulfillmentPct: number;
    customers: number;
    shipments: number;
  };
  maintenance: { created: number; closed: number; open: number; completionPct: number };
  lowStock: {
    items: number;
    outOfStock: number;
    bufferPercent: number;
    /** The same counts split by the item's store priority tier. */
    byTier: Record<ItemPriorityTier, { items: number; outOfStock: number }>;
  };
  purchaseOrders: { open: number; overdue: number; onTime: number; onTimePct: number };
}

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** One department's output on one day, in one physical unit (GRS folded into PCS). */
export interface ProductionTrendDepartment {
  departmentId: string;
  name: string;
  code: string | null;
  unit: 'PCS' | 'M' | 'KG';
  target: number;
  actual: number;
  entries: number;
}

/** Folds a UOM code into its canonical unit: GRS / DOZ → PCS, KM → MTR. */
export function normalizeExecutiveUom(code?: string | null): { unit: string; factor: number } {
  const c = String(code ?? '').toUpperCase().trim();
  if (['PCS', 'PC', 'EA', 'NOS', 'PIECE', 'PIECES'].includes(c)) return { unit: 'PCS', factor: 1 };
  if (c === 'GRS' || c === 'GROSS') return { unit: 'PCS', factor: 144 };
  if (c === 'DOZ' || c === 'DZ') return { unit: 'PCS', factor: 12 };
  if (['MTR', 'M', 'METER', 'METRE', 'METERS', 'METRES'].includes(c)) return { unit: 'MTR', factor: 1 };
  if (c === 'KM') return { unit: 'MTR', factor: 1000 };
  if (c === 'COIL' || c === 'COILS') return { unit: 'COIL', factor: 1 };
  if (c === 'KG' || c === 'KGS') return { unit: 'KG', factor: 1 };
  return { unit: c || 'PCS', factor: 1 };
}

export function executiveDivisionKind(code?: string | null, name?: string | null, hasDivision = true): ExecutiveKpis['divisionKind'] {
  if (!hasDivision) return 'ALL';
  const text = `${code ?? ''} ${name ?? ''}`.toUpperCase();
  if (text.includes('SPD') || text.includes('SPOKE')) return 'SPOKE';
  if (text.includes('CCD') || text.includes('CABLE')) return 'CABLE';
  return 'OTHER';
}

@Injectable()
export class DashboardService {
  constructor(
    @InjectRepository(ProductionEntry) private readonly entryRepo: Repository<ProductionEntry>,
    @InjectRepository(Machine) private readonly machineRepo: Repository<Machine>,
    @InjectRepository(Shift) private readonly shiftRepo: Repository<Shift>,
    @InjectRepository(MachineTarget) private readonly machineTargetRepo: Repository<MachineTarget>,
    @InjectRepository(Item) private readonly itemRepo: Repository<Item>,
    @InjectRepository(StockLedger) private readonly stockLedgerRepo: Repository<StockLedger>,
    @InjectRepository(InventoryBalance) private readonly inventoryBalanceRepo: Repository<InventoryBalance>,
    @InjectRepository(PurchaseOrder) private readonly purchaseOrderRepo: Repository<PurchaseOrder>,
    @InjectRepository(PurchaseOrderLine) private readonly poLineRepo: Repository<PurchaseOrderLine>,
    @InjectRepository(SalesOrder) private readonly salesOrderRepo: Repository<SalesOrder>,
    @InjectRepository(ActivityLog) private readonly activityLogRepo: Repository<ActivityLog>,
    @InjectRepository(Department) private readonly departmentRepo: Repository<Department>,
    @InjectRepository(Division) private readonly divisionRepo: Repository<Division>,
    @InjectRepository(Section) private readonly sectionRepo: Repository<Section>,
    @InjectRepository(Warehouse) private readonly warehouseRepo: Repository<Warehouse>,
    @InjectRepository(BomLine) private readonly bomLineRepo: Repository<BomLine>,
    @InjectRepository(ProductionRouting) private readonly routingRepo: Repository<ProductionRouting>,
    @InjectRepository(RoutingOperation) private readonly routingOpRepo: Repository<RoutingOperation>,
    @InjectRepository(ItemBarcode) private readonly itemBarcodeRepo: Repository<ItemBarcode>,
    @InjectRepository(UomConversion) private readonly uomConversionRepo: Repository<UomConversion>,
  ) {}

  // ── Filter Helpers ──────────────────────────────────────────────

  async getFilterDivisions(companyId: string, allowedDivisionIds?: string[]) {
    const qb = this.divisionRepo
      .createQueryBuilder('d')
      .where('d.companyId = :companyId', { companyId })
      .andWhere('d.isActive = true')
      .andWhere("d.status = 'ACTIVE'")
      .select(['d.id', 'd.divisionCode', 'd.name']);
    // Only the divisions the caller may see are offered to the filter dropdown.
    applyDivisionScopeFilter(qb, 'd.id', allowedDivisionIds);
    return qb.orderBy('d.divisionCode', 'ASC').getMany();
  }

  async getFilterSections(companyId: string, divisionId?: string, allowedDivisionIds?: string[]) {
    if (divisionId) {
      const qb = this.sectionRepo
        .createQueryBuilder('s')
        .innerJoin(Department, 'd', "d.section_id = s.id AND d.is_active = true AND d.status = 'ACTIVE'")
        .where('s.company_id = :companyId', { companyId })
        .andWhere('s.is_active = true')
        .andWhere('d.division_id = :divisionId', { divisionId })
        .select(['s.id', 's.section_code', 's.name'])
        .distinct(true)
        .orderBy('s.section_code', 'ASC');
      applyDivisionScopeFilter(qb, 's.divisionId', allowedDivisionIds);
      return qb.getMany();
    }
    const qb = this.sectionRepo
      .createQueryBuilder('s')
      .where('s.company_id = :companyId', { companyId })
      .andWhere('s.is_active = true')
      .select(['s.id', 's.section_code', 's.name'])
      .orderBy('s.section_code', 'ASC');
    applyDivisionScopeFilter(qb, 's.divisionId', allowedDivisionIds);
    return qb.getMany();
  }

  async getFilterDepartments(companyId: string, opts: { divisionId?: string; sectionId?: string; allowedDivisionIds?: string[] }) {
    const qb = this.departmentRepo
      .createQueryBuilder('d')
      .where('d.company_id = :companyId', { companyId })
      .andWhere('d.is_active = true')
      .andWhere("d.status = 'ACTIVE'")
      .andWhere("d.department_type = 'PRODUCTION'");

    if (opts.sectionId) {
      qb.andWhere('d.section_id = :sectionId', { sectionId: opts.sectionId });
    }
    if (opts.divisionId) {
      qb.innerJoin(Division, 'div', 'div.id = d.division_id')
        .andWhere('d.division_id = :divisionId', { divisionId: opts.divisionId });
    }
    applyDivisionScopeFilter(qb, 'd.divisionId', opts.allowedDivisionIds);

    const departments = await qb
      .select([
        'd.id',
        'd.name',
        'd.departmentCode',
        'd.divisionId',
        'd.reportingUom',
        'd.secondaryUom',
      ])
      .orderBy('d.name', 'ASC')
      .getMany();
    // Department listings follow the fixed floor-wise shop-floor sequence
    // (Straightener → Swaging → Spoke → Spoke Plating → Packing → Dispatch)
    // instead of alphabetical ordering.
    return sortDepartmentsFloorWise(departments, (d) => d.name);
  }

  async getFilterShifts(companyId: string) {
    return this.shiftRepo.find({
      where: { companyId, isActive: true },
      select: ['id', 'name', 'startTime', 'endTime'],
      order: { name: 'ASC' },
    });
  }

  // ── Core Dashboard Queries ──────────────────────────────────────

  async getSummary(companyId: string, filters?: DashboardFilters) {
    const today = new Date().toISOString().slice(0, 10);
    const allowedDivisionIds = filters?.allowedDivisionIds;

    const qb = (repo: Repository<any>, alias: string) => {
      const q = repo.createQueryBuilder(alias).where(`${alias}."company_id" = :companyId`, { companyId });
      if (filters?.departmentId) q.andWhere(`${alias}."department_id" = :departmentId`, { departmentId: filters.departmentId });
      return q;
    };

    const itemCountQb = this.itemRepo
      .createQueryBuilder('i')
      .where('i.companyId = :companyId', { companyId });
    if (filters?.departmentId) itemCountQb.andWhere('i.department_id = :departmentId', { departmentId: filters.departmentId });
    if (filters?.sectionId) itemCountQb.andWhere('i.section_id = :sectionId', { sectionId: filters.sectionId });
    if (filters?.divisionId) itemCountQb.andWhere('i.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(itemCountQb, 'i.divisionId', allowedDivisionIds);
    const [totalItems, activeItems] = await Promise.all([
      itemCountQb.getCount(),
      itemCountQb.clone().andWhere('i.status = :itemStatus', { itemStatus: 'ACTIVE' }).getCount(),
    ]);

    const machineCountQb = this.machineRepo
      .createQueryBuilder('m')
      .innerJoin('m.department', 'd', "d.is_active = true AND d.status = 'ACTIVE'")
      .where('m.companyId = :companyId', { companyId });
    if (filters?.departmentId) machineCountQb.andWhere('m.department_id = :departmentId', { departmentId: filters.departmentId });
    if (filters?.sectionId) machineCountQb.andWhere('d.section_id = :sectionId', { sectionId: filters.sectionId });
    if (filters?.divisionId) machineCountQb.andWhere('(m.division_id = :divisionId OR d.division_id = :divisionId)', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(machineCountQb, 'm.divisionId', allowedDivisionIds);
    let totalMachines = await machineCountQb.getCount();
    // Fleet = active machines in ACTIVE or MAINTENANCE status (same rule as the
    // Production Entry Wizard: machines under a breakdown job card still run shifts).
    let activeMachines = await machineCountQb
      .clone()
      .andWhere('m.is_active = true')
      .andWhere('m.status IN (:...fleetStatuses)', { fleetStatuses: ['ACTIVE', 'MAINTENANCE'] })
      .getCount();
    const machineStatusMap: Record<string, number> = {};

    if (filters?.departmentId || filters?.divisionId || filters?.sectionId) {
      const deptStatusQb = this.machineRepo
        .createQueryBuilder('m')
        .innerJoin('m.department', 'd', "d.is_active = true AND d.status = 'ACTIVE'")
        .select('m.status', 'status')
        .addSelect('COUNT(*)', 'count')
        .where('m."company_id" = :companyId', { companyId });
      if (filters?.departmentId) deptStatusQb.andWhere('m."department_id" = :departmentId', { departmentId: filters.departmentId });
      if (filters?.sectionId) deptStatusQb.andWhere('d.section_id = :sectionId', { sectionId: filters.sectionId });
      if (filters?.divisionId) deptStatusQb.andWhere('(m.division_id = :divisionId OR d.division_id = :divisionId)', { divisionId: filters.divisionId });
      deptStatusQb.groupBy('m.status');
      applyDivisionScopeFilter(deptStatusQb, 'm.divisionId', allowedDivisionIds);
      const statusRows = await deptStatusQb.getRawMany();
      totalMachines = statusRows.reduce((s, r) => s + parseInt(r.count, 10), 0);
      activeMachines = statusRows
        .filter((r) => r.status === 'ACTIVE' || r.status === 'MAINTENANCE')
        .reduce((sum, r) => sum + parseInt(r.count, 10), 0);
      for (const row of statusRows) machineStatusMap[row.status] = parseInt(row.count, 10);
    } else {
      const allStatusQb = this.machineRepo
        .createQueryBuilder('m')
        .select('m.status', 'status')
        .addSelect('COUNT(*)', 'count')
        .where('m."company_id" = :companyId', { companyId })
        .andWhere('m.is_active = true')
        .groupBy('m.status');
      applyDivisionScopeFilter(allStatusQb, 'm.divisionId', allowedDivisionIds);
      const statusRows = await allStatusQb.getRawMany();
      for (const row of statusRows) machineStatusMap[row.status] = parseInt(row.count, 10);
    }

    const entryQb = this.entryRepo.createQueryBuilder('pe')
      .where('pe.company_id = :companyId', { companyId })
      .andWhere('pe.is_active = true');
    if (filters?.departmentId) entryQb.andWhere('pe.department_id = :departmentId', { departmentId: filters.departmentId });
    if (filters?.sectionId) {
      entryQb.innerJoin(Department, 'dSec', 'dSec.id = pe.department_id')
        .andWhere('dSec.section_id = :sectionId', { sectionId: filters.sectionId });
    }
    if (filters?.divisionId) {
      entryQb.innerJoin(Department, 'dDiv', 'dDiv.id = pe.department_id')
        .andWhere('dDiv.division_id = :divisionId', { divisionId: filters.divisionId });
    }
    applyDivisionScopeFilter(entryQb, 'pe.divisionId', allowedDivisionIds);

    const [totalEntries, todayEntries, lastEntryRow] = await Promise.all([
      entryQb.getCount(),
      entryQb.clone().andWhere('pe.entry_date = :today', { today }).getCount(),
      entryQb.clone().select("TO_CHAR(MAX(pe.entry_date), 'YYYY-MM-DD')", 'lastDate').getRawOne<{ lastDate: string | null }>(),
    ]);
    const lastEntryDate = lastEntryRow?.lastDate ?? null;

    const targetCountQb = this.machineTargetRepo.createQueryBuilder('mt')
      .where('mt."company_id" = :companyId', { companyId });
    const targetActiveCountQb = this.machineTargetRepo.createQueryBuilder('mt')
      .where('mt."company_id" = :companyId', { companyId });
    // MachineTarget has no division_id of its own — its division is inherited
    // from the machine it targets (machine.division_id).
    targetCountQb.leftJoin(Machine, 'mtm', 'mtm.id = mt.machine_id');
    targetActiveCountQb.leftJoin(Machine, 'mtm', 'mtm.id = mt.machine_id');
    if (filters?.departmentId) {
      targetCountQb.andWhere('mt."department_id" = :departmentId', { departmentId: filters.departmentId });
      targetActiveCountQb.andWhere('mt."department_id" = :departmentId', { departmentId: filters.departmentId });
    }
    applyDivisionScopeFilter(targetCountQb, 'mtm.divisionId', allowedDivisionIds);
    applyDivisionScopeFilter(targetActiveCountQb, 'mtm.divisionId', allowedDivisionIds);

    const whCountQb = this.warehouseRepo.createQueryBuilder('w').where('w.company_id = :companyId', { companyId }).andWhere('w.is_active = true');
    if (filters?.divisionId) whCountQb.andWhere('w.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(whCountQb, 'w.divisionId', allowedDivisionIds);

    const [totalTargets, activeTargets, totalWarehouses, totalPOs, totalSOs] = await Promise.all([
      targetCountQb.getCount(),
      targetActiveCountQb.andWhere('mt.status = :status', { status: 'ACTIVE' }).getCount(),
      whCountQb.getCount(),
      this.purchaseOrderRepo.count({ where: { companyId } }),
      this.salesOrderRepo.count({ where: { companyId } }),
    ]);

    // bom_lines has no company column: scope through the BOM header.
    const totalBomLines = await this.bomLineRepo
      .createQueryBuilder('bl')
      .innerJoin('bl.bom', 'bom')
      .where('bom.company_id = :companyId', { companyId })
      .getCount();

    const lowStockQb = this.inventoryBalanceRepo
      .createQueryBuilder('ib')
      .innerJoin(Item, 'i', 'i.id = ib.itemId')
      .where('ib."company_id" = :companyId', { companyId })
      .andWhere('ib.status = :status', { status: 'ACTIVE' })
      .andWhere('i.is_active = true AND i.status = :itemStatus', { itemStatus: ItemStatus.ACTIVE })
      .andWhere('i."minimum_stock_level" IS NOT NULL')
      // Settings → Inventory & Store Options may add a buffer above minimum stock.
      .andWhere('ib.on_hand <= i."minimum_stock_level" * :lowStockFactor', {
        lowStockFactor: await lowStockThresholdFactor(this.inventoryBalanceRepo.manager, companyId),
      });
    if (filters?.divisionId) lowStockQb.andWhere('i."division_id" = :divisionId', { divisionId: filters.divisionId });
    if (filters?.departmentId) lowStockQb.andWhere('i."department_id" = :departmentId', { departmentId: filters.departmentId });
    applyDivisionScopeFilter(lowStockQb, 'i.divisionId', allowedDivisionIds);
    // One item low in several warehouses is still one low-stock item.
    const lowStockRow = await lowStockQb.select('COUNT(DISTINCT ib.item_id)', 'count').getRawOne();
    const lowStockItems = Number(lowStockRow?.count ?? 0);

    const stockValueQb = this.inventoryBalanceRepo
      .createQueryBuilder('ib')
      // Money, not mixed KG + PCS quantities: on hand × cost (average cost,
      // then unit cost, then the item's cost price).
      .select(
        'COALESCE(SUM(ib.on_hand * COALESCE(NULLIF(ib.average_cost, 0), NULLIF(ib.unit_cost, 0), svItem.cost_price, 0)), 0)',
        'total',
      )
      .where('ib."company_id" = :companyId', { companyId })
      .andWhere('ib.status = :status', { status: 'ACTIVE' });
    // inventory_balances carries no division_id — scope it through the item.
    stockValueQb.leftJoin(Item, 'svItem', 'svItem.id = ib.item_id');
    if (filters?.divisionId) stockValueQb.andWhere('svItem.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(stockValueQb, 'svItem.divisionId', allowedDivisionIds);
    const totalStockValue = await stockValueQb.getRawOne();

    // Open orders. Statuses are matched case-insensitively (sales orders are
    // stored as `Confirmed`, `Processing`, …; purchase orders in upper case).
    const activePOsQb = this.purchaseOrderRepo
      .createQueryBuilder('po')
      .where('po.company_id = :companyId', { companyId })
      .andWhere('UPPER(po.status::text) NOT IN (:...closedPoStatuses)', { closedPoStatuses: CLOSED_PO_STATUSES });
    if (filters?.divisionId) activePOsQb.andWhere('po.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(activePOsQb, 'po.divisionId', allowedDivisionIds);
    const activePOs = await activePOsQb.getCount();
    const activeSOsQb = this.salesOrderRepo
      .createQueryBuilder('so')
      .where('so.company_id = :companyId', { companyId });
    if (filters?.divisionId) activeSOsQb.andWhere('so.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(activeSOsQb, 'so.divisionId', allowedDivisionIds);
    const activeSOs = await activeSOsQb
      .andWhere('UPPER(so.status::text) IN (:...soStatuses)', {
        soStatuses: ['DRAFT', 'CONFIRMED', 'PROCESSING', 'PARTIAL', 'PARTIALLY DISPATCHED', 'PARTIALLY_DISPATCHED'],
      })
      .getCount();

    return {
      items: { total: totalItems, active: activeItems },
      machines: { total: totalMachines, active: activeMachines, statusBreakdown: machineStatusMap },
      productionEntries: { total: totalEntries, today: todayEntries, lastEntryDate },
      machineTargets: { total: totalTargets, active: activeTargets },
      warehouses: { total: totalWarehouses },
      purchaseOrders: { total: totalPOs, active: activePOs },
      salesOrders: { total: totalSOs, active: activeSOs },
      bomLines: { total: totalBomLines },
      inventory: {
        totalStockValue: Number(totalStockValue?.total ?? 0),
        lowStockItems,
      },
    };
  }

  private dispatchSource(companyId: string, filters: DashboardFilters) {
    const { dateFrom, dateTo, divisionId, allowedDivisionIds: allowed } = filters;
    const values: unknown[] = [companyId];
    const add = (value: unknown) => `$${values.push(value)}`;
    let dispWhere = `sd.company_id = $1 AND sd.deleted_at IS NULL
      AND UPPER(COALESCE(sd.status, '')) IN ('CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED')`;
    if (dateFrom) dispWhere += ` AND COALESCE(sd.delivery_date, sd.created_at::date) >= ${add(dateFrom)}`;
    if (dateTo) dispWhere += ` AND COALESCE(sd.delivery_date, sd.created_at::date) <= ${add(dateTo)}`;
    if (divisionId) dispWhere += ` AND COALESCE(hso.division_id, i.division_id) = ${add(divisionId)}`;
    if (allowed) dispWhere += ` AND COALESCE(hso.division_id, i.division_id) = ANY(${add(allowed)}::uuid[])`;
    const dispFrom = `
      FROM erp_sales.sales_delivery_lines sdl
      INNER JOIN erp_sales.sales_deliveries sd ON sd.id = sdl.delivery_id
      LEFT JOIN erp_sales.sales_orders hso ON hso.id = sd.sales_order_id AND hso.deleted_at IS NULL
      LEFT JOIN items i ON i.id = sdl.item_id
      LEFT JOIN uoms u ON u.id = sdl.uom_id
      LEFT JOIN uoms su ON su.id = i.sales_uom_id
      LEFT JOIN uoms bu ON bu.id = i.base_uom_id
      WHERE ${dispWhere}`;
    return { dispFrom, values };
  }

  async getDispatchTrend(companyId: string, filters: DashboardOrderFilters) {
    const asOf = localToday();
    if (filters.allowedDivisionIds?.length === 0) return { asOf, days: [] };
    // Eight calendar quarters, including the current quarter through today.
    const [year, month] = asOf.split('-').map(Number);
    const dateFrom = new Date(Date.UTC(year, Math.floor((month - 1) / 3) * 3 - 21, 1)).toISOString().slice(0, 10);
    const { dispFrom, values } = this.dispatchSource(companyId, { ...filters, dateFrom, dateTo: asOf });
    const rows: { day: string; uom: string; quantity: string }[] = await this.salesOrderRepo.manager.query(
      `SELECT TO_CHAR(COALESCE(sd.delivery_date, sd.created_at::date), 'YYYY-MM-DD') AS day,
              UPPER(COALESCE(u.code, su.code, bu.code, 'GRS')) AS uom, SUM(sdl.quantity) AS quantity
       ${dispFrom}
       GROUP BY 1, 2 ORDER BY 1, 2`,
      values,
    );
    const totals = new Map<string, ExecutiveUnitTotals>();
    for (const row of rows) {
      const { unit, factor } = normalizeExecutiveUom(row.uom);
      const units = totals.get(row.day) ?? {};
      units[unit] = (units[unit] ?? 0) + Number(row.quantity) * factor;
      totals.set(row.day, units);
    }
    return { asOf, days: Array.from(totals, ([day, units]) => ({ day, units })) };
  }

  /**
   * Executive KPI strip — five headline gauges for the Main Dashboard, scoped
   * by the top Division filter and the Date Range (`dateFrom` / `dateTo`):
   * production output vs target, dispatch vs ready FG stock, maintenance job
   * cards, low-stock alerts and open / overdue purchase orders.
   */
  async getExecutiveKpis(companyId: string, filters?: DashboardFilters): Promise<ExecutiveKpis> {
    const allowed = filters?.allowedDivisionIds;
    const divisionId = filters?.divisionId;
    const dateFrom = filters?.dateFrom;
    const dateTo = filters?.dateTo;
    const manager = this.entryRepo.manager;
    const today = localToday();
    const num = (v: unknown) => Number(v ?? 0) || 0;
    const round2 = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);
    const pct = (a: number, b: number) => (b > 0 ? round2((a / b) * 100) : 0);

    const division = divisionId
      ? await this.divisionRepo.findOne({ where: { id: divisionId, companyId }, select: ['id', 'divisionCode', 'name'] })
      : null;
    const divisionKind = executiveDivisionKind(division?.divisionCode, division?.name, Boolean(divisionId));

    const empty: ExecutiveKpis = {
      divisionKind,
      divisionCode: division?.divisionCode ?? null,
      dateFrom: dateFrom ?? null,
      dateTo: dateTo ?? null,
      production: { actual: 0, target: 0, achievementPct: 0, entries: 0, itemsProduced: 0, units: {} },
      dispatch: { dispatched: {}, cartons: 0, readyStock: {}, fulfillmentPct: 0, customers: 0, shipments: 0 },
      maintenance: { created: 0, closed: 0, open: 0, completionPct: 0 },
      lowStock: {
        items: 0,
        outOfStock: 0,
        bufferPercent: 0,
        byTier: {
          HIGH_CRITICAL: { items: 0, outOfStock: 0 },
          MEDIUM_CONSUMABLE: { items: 0, outOfStock: 0 },
          GENERAL_STORE: { items: 0, outOfStock: 0 },
        },
      },
      purchaseOrders: { open: 0, overdue: 0, onTime: 0, onTimePct: 100 },
    };
    if (Array.isArray(allowed) && allowed.length === 0) return empty;

    /** Builds `$n` parameters for one raw query. */
    const sqlParams = () => {
      const values: unknown[] = [companyId];
      const add = (v: unknown) => { values.push(v); return `$${values.length}`; };
      return { values, add };
    };

    // ── 1. Production output vs target ──
    const prod = sqlParams();
    let prodWhere = `pe.company_id = $1 AND pe.is_active = true`;
    if (dateFrom) prodWhere += ` AND pe.entry_date >= ${prod.add(dateFrom)}`;
    if (dateTo) prodWhere += ` AND pe.entry_date <= ${prod.add(dateTo)}`;
    if (divisionId) { const p = prod.add(divisionId); prodWhere += ` AND (pe.division_id = ${p} OR dep.division_id = ${p})`; }
    if (allowed) prodWhere += ` AND pe.division_id = ANY(${prod.add(allowed)}::uuid[])`;
    const prodFrom = `
      FROM production_entries pe
      INNER JOIN departments dep ON dep.id = pe.department_id AND dep.is_active = true AND dep.status = 'ACTIVE'
      LEFT JOIN uoms u ON u.id = pe.uom_id
      WHERE ${prodWhere}`;

    // ── 2. Dispatch (period) and ready FG stock (now) ──
    const { dispFrom, values: dispatchParams } = this.dispatchSource(companyId, filters ?? {});

    const fg = sqlParams();
    let fgWhere = `ib.company_id = $1 AND ib.status = 'ACTIVE' AND ib.on_hand > 0
      AND w.is_active = true
      AND (w.warehouse_type = 'FINISHED_GOODS' OR UPPER(w.warehouse_code) LIKE '%FGDW%')`;
    if (divisionId) fgWhere += ` AND COALESCE(i.division_id, w.division_id) = ${fg.add(divisionId)}`;
    if (allowed) fgWhere += ` AND COALESCE(i.division_id, w.division_id) = ANY(${fg.add(allowed)}::uuid[])`;

    // ── 3. Maintenance job cards ──
    const mnt = sqlParams();
    let mntScope = `jc.company_id = $1`;
    if (divisionId) mntScope += ` AND jc.division_id = ${mnt.add(divisionId)}`;
    if (allowed) mntScope += ` AND jc.division_id = ANY(${mnt.add(allowed)}::uuid[])`;
    const inPeriod = (col: string) => {
      const parts: string[] = [];
      if (dateFrom) parts.push(`${col}::date >= ${mnt.add(dateFrom)}`);
      if (dateTo) parts.push(`${col}::date <= ${mnt.add(dateTo)}`);
      return parts.length ? parts.join(' AND ') : 'true';
    };
    const doneStatuses = `('COMPLETED', 'CLOSED', 'PENDING_VERIFICATION', 'VERIFIED', 'APPROVED')`;
    const createdCond = inPeriod('jc.requested_at');
    const closedCond = `jc.current_status IN ${doneStatuses} AND ${inPeriod('COALESCE(jc.closed_at, jc.verified_at, jc.approved_at, jc.completed_at, jc.requested_at)')}`;

    // ── 5. Purchase orders ──
    const po = sqlParams();
    let poWhere = `po.company_id = $1 AND UPPER(po.status::text) <> ALL(${po.add(CLOSED_PO_STATUSES)}::text[])`;
    const todayParam = po.add(today);
    if (divisionId) poWhere += ` AND po.division_id = ${po.add(divisionId)}`;
    if (allowed) poWhere += ` AND po.division_id = ANY(${po.add(allowed)}::uuid[])`;

    // ── 4. Low stock (same rule as the summary KPI + Settings buffer) ──
    const lowStockFactor = await lowStockThresholdFactor(manager, companyId);
    const lowStockQb = this.inventoryBalanceRepo
      .createQueryBuilder('ib')
      .innerJoin(Item, 'i', 'i.id = ib.itemId')
      .where('ib."company_id" = :companyId', { companyId })
      .andWhere('ib.status = :status', { status: 'ACTIVE' })
      .andWhere('i.is_active = true AND i.status = :itemStatus', { itemStatus: ItemStatus.ACTIVE })
      .andWhere('i."minimum_stock_level" IS NOT NULL')
      .andWhere('ib.on_hand <= i."minimum_stock_level" * :lowStockFactor', { lowStockFactor });
    if (divisionId) lowStockQb.andWhere('i."division_id" = :divisionId', { divisionId });
    applyDivisionScopeFilter(lowStockQb, 'i.divisionId', allowed);

    lowStockQb
      .select('COUNT(DISTINCT ib.item_id)', 'count')
      .addSelect('COUNT(DISTINCT ib.item_id) FILTER (WHERE ib.on_hand <= 0)', 'outOfStock');
    const priorityTiers = Object.values(ItemPriorityTier);
    for (const tier of priorityTiers) {
      lowStockQb
        .addSelect(`COUNT(DISTINCT ib.item_id) FILTER (WHERE i.priority_tier = '${tier}')`, `${tier}_items`)
        .addSelect(`COUNT(DISTINCT ib.item_id) FILTER (WHERE i.priority_tier = '${tier}' AND ib.on_hand <= 0)`, `${tier}_out`);
    }

    type UomRow = { uom: string | null; actual?: string; target?: string; qty?: string };
    const [prodRows, prodTotals, dispRows, dispCounts, fgRows, mntRow, poRow, lowRow] = await Promise.all([
      manager.query(
        // Packing logs one shift target on every part entry, so it counts once per
        // shift, the same rule as the production trend. Other targets are per machine.
        `SELECT uom, COALESCE(SUM(actual), 0) AS actual, COALESCE(SUM(target), 0) AS target
         FROM (
           SELECT UPPER(COALESCE(u.code, dep.reporting_uom, 'PCS')) AS uom,
                  SUM(COALESCE(pe.actual_quantity, 0)) AS actual,
                  CASE WHEN dep.name ILIKE '%pack%'
                    THEN MAX(COALESCE(pe.target_quantity, 0))
                    ELSE SUM(COALESCE(pe.target_quantity, 0))
                  END AS target
           ${prodFrom}
           GROUP BY 1, pe.entry_date, pe.department_id, pe.shift_id, dep.name
         ) shift_output
         GROUP BY uom`,
        prod.values,
      ) as Promise<UomRow[]>,
      manager.query(
        `SELECT COUNT(*) AS entries, COUNT(DISTINCT pe.item_id) AS items,
                COALESCE(SUM(pe.actual_quantity), 0) AS actual
         ${prodFrom}`,
        prod.values,
      ) as Promise<Array<{ entries: string; items: string; actual: string }>>,
      manager.query(
        `SELECT UPPER(COALESCE(u.code, su.code, bu.code, 'GRS')) AS uom, COALESCE(SUM(sdl.quantity), 0) AS qty,
                i.packaging_size::float AS packaging_size, i.packaging_unit
         ${dispFrom}
         GROUP BY 1, i.packaging_size, i.packaging_unit`,
        dispatchParams,
      ) as Promise<Array<UomRow & { packaging_size: number | null; packaging_unit: string | null }>>,
      manager.query(
        `SELECT COUNT(DISTINCT sd.customer_id) AS customers, COUNT(DISTINCT sd.id) AS shipments
         ${dispFrom}`,
        dispatchParams,
      ) as Promise<Array<{ customers: string; shipments: string }>>,
      manager.query(
        `SELECT UPPER(COALESCE(u.code, bu.code, 'PCS')) AS uom, i.item_code AS "itemCode", i.name AS "itemName",
                COALESCE(SUM(ib.on_hand), 0) AS qty
         FROM inventory_balances ib
         INNER JOIN warehouses w ON w.id = ib.warehouse_id
         LEFT JOIN items i ON i.id = ib.item_id
         LEFT JOIN uoms u ON u.id = ib.uom_id
         LEFT JOIN uoms bu ON bu.id = i.base_uom_id
         WHERE ${fgWhere}
         GROUP BY 1, 2, 3`,
        fg.values,
      ) as Promise<Array<UomRow & { itemCode: string | null; itemName: string | null }>>,
      manager.query(
        `SELECT
           COUNT(*) FILTER (WHERE ${createdCond}) AS created,
           COUNT(*) FILTER (WHERE ${closedCond}) AS closed,
           COUNT(*) FILTER (WHERE jc.current_status NOT IN ${doneStatuses} AND jc.current_status NOT IN ('CANCELLED', 'REJECTED')) AS open
         FROM maintenance_job_cards jc
         WHERE ${mntScope}`,
        mnt.values,
      ) as Promise<Array<{ created: string; closed: string; open: string }>>,
      manager.query(
        `SELECT COUNT(*) AS open,
                COUNT(*) FILTER (WHERE po.expected_delivery_date IS NOT NULL AND po.expected_delivery_date < ${todayParam}::date) AS overdue
         FROM purchase_orders po
         WHERE ${poWhere}`,
        po.values,
      ) as Promise<Array<{ open: string; overdue: string }>>,
      lowStockQb.getRawOne<Record<string, string>>(),
    ]);

    const addUnits = (target: ExecutiveUnitTotals, uom: string | null, qty: number) => {
      const { unit, factor } = normalizeExecutiveUom(uom);
      target[unit] = round2((target[unit] ?? 0) + qty * factor);
    };

    const prodUnits: Record<string, { actual: number; target: number }> = {};
    for (const r of prodRows) {
      const { unit, factor } = normalizeExecutiveUom(r.uom);
      const cur = prodUnits[unit] ?? { actual: 0, target: 0 };
      cur.actual = round2(cur.actual + num(r.actual) * factor);
      cur.target = round2(cur.target + num(r.target) * factor);
      prodUnits[unit] = cur;
    }
    const pt = prodTotals[0];
    const prodActual = num(pt?.actual);
    const prodTarget = prodRows.reduce((sum, r) => sum + num(r.target), 0);

    const dispatched: ExecutiveUnitTotals = {};
    let cartons = 0;
    for (const r of dispRows) {
      addUnits(dispatched, r.uom, num(r.qty));
      const { quantity, unit } = normalizeDashboardQty(r.qty, r.uom);
      cartons += lineCartons(r, quantity, unit);
    }
    const readyStock: ExecutiveUnitTotals = {};
    for (const r of fgRows) {
      if (isLooseNippleItem(r.itemCode, r.itemName)) continue;
      addUnits(readyStock, r.uom, num(r.qty));
    }
    const dispatchedSum = Object.values(dispatched).reduce((s, v) => s + v, 0);
    const readySum = Object.values(readyStock).reduce((s, v) => s + v, 0);

    const created = num(mntRow[0]?.created);
    const closed = num(mntRow[0]?.closed);
    const openPos = num(poRow[0]?.open);
    const overduePos = num(poRow[0]?.overdue);

    return {
      ...empty,
      production: {
        actual: round2(prodActual),
        target: round2(prodTarget),
        achievementPct: pct(prodActual, prodTarget),
        entries: num(pt?.entries),
        itemsProduced: num(pt?.items),
        units: prodUnits,
      },
      dispatch: {
        dispatched,
        cartons: Math.round(cartons),
        readyStock,
        fulfillmentPct: pct(dispatchedSum, dispatchedSum + readySum),
        customers: num(dispCounts[0]?.customers),
        shipments: num(dispCounts[0]?.shipments),
      },
      maintenance: {
        created,
        closed,
        open: num(mntRow[0]?.open),
        completionPct: pct(closed, created),
      },
      lowStock: {
        items: num(lowRow?.count),
        outOfStock: num(lowRow?.outOfStock),
        bufferPercent: round2((lowStockFactor - 1) * 100),
        byTier: Object.fromEntries(priorityTiers.map((tier) => [tier, {
          items: num(lowRow?.[`${tier}_items`]),
          outOfStock: num(lowRow?.[`${tier}_out`]),
        }])) as ExecutiveKpis['lowStock']['byTier'],
      },
      purchaseOrders: {
        open: openPos,
        overdue: overduePos,
        onTime: Math.max(0, openPos - overduePos),
        onTimePct: openPos > 0 ? pct(openPos - overduePos, openPos) : 100,
      },
    };
  }

  async getLastEntryDate(companyId: string, filters?: DashboardFilters): Promise<{ lastEntryDate: string | null }> {
    const qb = this.entryRepo.createQueryBuilder('pe')
      .where('pe.company_id = :companyId', { companyId })
      .andWhere('pe.is_active = true')
      .innerJoin(Department, 'depLast', "depLast.id = pe.department_id AND depLast.is_active = true AND depLast.status = 'ACTIVE'")
      .select("TO_CHAR(MAX(pe.entry_date), 'YYYY-MM-DD')", 'lastEntryDate');
    if (filters?.departmentId) qb.andWhere('pe.department_id = :departmentId', { departmentId: filters.departmentId });
    if (filters?.sectionId) {
      qb.innerJoin(Department, 'dSec', 'dSec.id = pe.department_id')
        .andWhere('dSec.section_id = :sectionId', { sectionId: filters.sectionId });
    }
    if (filters?.divisionId) {
      qb.innerJoin(Department, 'dDiv', 'dDiv.id = pe.department_id')
        .andWhere('dDiv.division_id = :divisionId', { divisionId: filters.divisionId });
    }
    applyDivisionScopeFilter(qb, 'pe.divisionId', filters?.allowedDivisionIds);
    const row = await qb.getRawOne<{ lastEntryDate: string | null }>();
    return { lastEntryDate: row?.lastEntryDate ?? null };
  }

  /** Downtime of one stage by reason. Read only. */
  async getStageDowntime(companyId: string, filters: StageDowntimeFilters): Promise<StageDowntime> {
    return loadStageDowntime(this.entryRepo.manager, companyId, filters);
  }

  async getProductionSummary(companyId: string, filters?: DashboardFilters) {
    /**
     * This endpoint is an AGGREGATE, not a list. It used to hydrate every
     * matching production entry (four joined relations) and reduce it in JS —
     * an unbounded full scan that grew with company history. Both queries below
     * push the same work into SQL: one totals row, one GROUP BY department.
     */
    const applyScope = <T extends ObjectLiteral>(qb: SelectQueryBuilder<T>): SelectQueryBuilder<T> => {
      qb.innerJoin(Department, 'depScope', "depScope.id = pe.department_id AND depScope.is_active = true AND depScope.status = 'ACTIVE'")
        .where('pe.company_id = :companyId', { companyId }).andWhere('pe.is_active = true');
      if (filters?.dateFrom) qb.andWhere('pe.entry_date >= :dateFrom', { dateFrom: filters.dateFrom });
      if (filters?.dateTo) qb.andWhere('pe.entry_date <= :dateTo', { dateTo: filters.dateTo });
      if (filters?.departmentId) qb.andWhere('pe.department_id = :departmentId', { departmentId: filters.departmentId });
      if (filters?.shiftId) qb.andWhere('pe.shift_id = :shiftId', { shiftId: filters.shiftId });
      if (filters?.machineId) qb.andWhere('pe.machine_no = :machineId', { machineId: filters.machineId });
      if (filters?.itemId) qb.andWhere('pe.item_id = :itemId', { itemId: filters.itemId });
      if (filters?.sectionId) {
        qb.innerJoin(Department, 'd', 'd.id = pe.department_id')
          .andWhere('d.section_id = :sectionId', { sectionId: filters.sectionId });
      }
      if (filters?.divisionId) {
        qb.innerJoin(Department, 'd2', 'd2.id = pe.department_id')
          .andWhere('(pe.division_id = :divisionId OR d2.division_id = :divisionId)', { divisionId: filters.divisionId });
      }
      // Server-side division scoping (Prompt #16) — never trusts a client dropdown.
      applyDivisionScopeFilter(qb, 'pe.divisionId', filters?.allowedDivisionIds);
      return qb;
    };

    const totals = await applyScope(this.entryRepo.createQueryBuilder('pe'))
      .select('COUNT(*)', 'entryCount')
      .addSelect('COALESCE(SUM(pe.target_quantity), 0)', 'totalTarget')
      .addSelect('COALESCE(SUM(pe.actual_quantity), 0)', 'totalActual')
      .addSelect('COALESCE(SUM(pe.scrap_quantity), 0)', 'totalScrap')
      .addSelect('COALESCE(SUM(pe.process_scrap_kg), 0)', 'totalProcessScrap')
      .addSelect('COALESCE(SUM(pe.running_hours), 0)', 'totalRunningHours')
      .addSelect('COALESCE(SUM(pe.downtime_hours), 0)', 'totalDowntimeHours')
      .addSelect(`COALESCE(SUM(
        CASE
          WHEN COALESCE(pe.overtime_hours, 0) > 0 THEN pe.overtime_hours
          WHEN pe.remarks ~* 'OT:\\s*([0-9]+(?:\\.[0-9]+)?)' THEN
            CAST(SUBSTRING(pe.remarks FROM '(?i)OT:\\s*([0-9]+(?:\\.[0-9]+)?)') AS NUMERIC)
          ELSE 0
        END
      ), 0)`, 'totalOvertimeHours')
      .getRawOne<{
        entryCount: string;
        totalTarget: string;
        totalActual: string;
        totalScrap: string;
        totalProcessScrap: string;
        totalRunningHours: string;
        totalDowntimeHours: string;
        totalOvertimeHours: string;
      }>();

    // Item weight averaged by quantity, so quantity × average equals the true weight.
    // Items without a weight are left out and take the department average.
    const weightedAverage = (weight: string, quantity: string) =>
      `SUM(${quantity} * ${weight}) FILTER (WHERE ${weight} > 0) / NULLIF(SUM(${quantity}) FILTER (WHERE ${weight} > 0), 0)`;

    const deptRows = await applyScope(this.entryRepo.createQueryBuilder('pe'))
      .select('pe.department_id', 'departmentId')
      .addSelect('dep.name', 'departmentName')
      .addSelect('dep.division_id', 'divisionId')
      .addSelect('COALESCE(dep.reporting_uom, \'PCS\')', 'reportingUom')
      .addSelect('COALESCE(dep.secondary_uom, \'NONE\')', 'secondaryUom')
      .addSelect('COALESCE(dep.enable_conversion_bridge, false)', 'enableConversionBridge')
      .addSelect('COUNT(*)', 'entryCount')
      .addSelect('COALESCE(SUM(pe.target_quantity), 0)', 'targetQuantity')
      .addSelect('COALESCE(SUM(pe.actual_quantity), 0)', 'actualQuantity')
      .addSelect('COALESCE(SUM(pe.scrap_quantity), 0)', 'scrapQuantity')
      .addSelect('COALESCE(SUM(pe.process_scrap_kg), 0)', 'processScrapKg')
      .addSelect('COALESCE(SUM(pe.running_hours), 0)', 'runningHours')
      .addSelect('COALESCE(SUM(pe.downtime_hours), 0)', 'downtimeHours')
      .addSelect(`COALESCE(SUM(
        CASE
          WHEN COALESCE(pe.overtime_hours, 0) > 0 THEN pe.overtime_hours
          WHEN pe.remarks ~* 'OT:\\s*([0-9]+(?:\\.[0-9]+)?)' THEN
            CAST(SUBSTRING(pe.remarks FROM '(?i)OT:\\s*([0-9]+(?:\\.[0-9]+)?)') AS NUMERIC)
          ELSE 0
        END
      ), 0)`, 'overtimeHours')
      .addSelect(`COALESCE(${weightedAverage('it.weight_per_meter', 'pe.actual_quantity')}, AVG(NULLIF(it.weight_per_meter, 0)), 0)`, 'avgWeightPerMeter')
      .addSelect(`COALESCE(${weightedAverage('it.weight_per_piece', 'pe.actual_quantity')}, AVG(NULLIF(it.weight_per_piece, 0)), 0.008)`, 'avgWeightPerPiece')
      // Rejected parts have their own item mix. Null when nothing was rejected.
      .addSelect(weightedAverage('it.weight_per_piece', 'pe.scrap_quantity'), 'rejectedWeightPerPiece')
      .addSelect(weightedAverage('it.weight_per_meter', 'pe.scrap_quantity'), 'rejectedWeightPerMeter')
      // Unit actually recorded on this department's entries (dominant class).
      // Masters can disagree with the floor (e.g. CCD Packing master = PCS,
      // entries = M), and the dashboard must show the physical unit used.
      .addSelect(`MODE() WITHIN GROUP (ORDER BY CASE
          WHEN UPPER(TRIM(COALESCE(uDep.code, ''))) IN ('KG','KGS','KGM','KILOGRAM','KILOGRAMS') THEN 'KG'
          WHEN UPPER(TRIM(COALESCE(uDep.code, ''))) IN ('M','MTR','METER','METRE','METERS','METRES') THEN 'M'
          WHEN UPPER(TRIM(COALESCE(uDep.code, ''))) IN ('PCS','PC','PIECE','PIECES','EA','NOS','NO','UNIT','GRS','GROSS') THEN 'PCS'
          ELSE NULL END)`, 'recordedUom')
      .leftJoin(Department, 'dep', 'dep.id = pe.department_id')
      .leftJoin(Item, 'it', 'it.id = pe.item_id')
      .leftJoin(Uom, 'uDep', 'uDep.id = pe.uom_id')
      .groupBy('pe.department_id')
      .addGroupBy('dep.name')
      .addGroupBy('dep.division_id')
      .addGroupBy('dep.reporting_uom')
      .addGroupBy('dep.secondary_uom')
      .addGroupBy('dep.enable_conversion_bridge')
      .orderBy('dep.name', 'ASC')
      .getRawMany<{
        departmentId: string;
        departmentName: string | null;
        divisionId: string | null;
        reportingUom: string;
        secondaryUom: string;
        enableConversionBridge: boolean;
        entryCount: string;
        targetQuantity: string;
        actualQuantity: string;
        scrapQuantity: string;
        processScrapKg: string;
        runningHours: string;
        downtimeHours: string;
        overtimeHours: string;
        avgWeightPerMeter: string;
        avgWeightPerPiece: string;
        rejectedWeightPerPiece?: string | null;
        rejectedWeightPerMeter?: string | null;
        recordedUom: string | null;
      }>();

    const num = (v: string | number | null | undefined) => Number(v ?? 0);
    const round4 = (v: number) => Math.round(v * 10000) / 10000;
    // Round HALF-UP to 2 decimals. (A previous `* 100 * 100` typo inflated
    // every 2-dp value 100× — achievement showed 8265.5% instead of 82.66%.)
    const round2 = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);

    const totalTarget = num(totals?.totalTarget);
    const totalActual = num(totals?.totalActual);
    const totalScrap = num(totals?.totalScrap);
    const totalProcessScrap = num(totals?.totalProcessScrap);
    const totalRunningHours = num(totals?.totalRunningHours);
    const totalDowntimeHours = num(totals?.totalDowntimeHours);
    const totalOvertimeHours = num(totals?.totalOvertimeHours);

    // If no single department filter is applied, guarantee all canonical floor-line
    // departments are present on the floor line with 0 baseline even when 0 entries exist on that date.
    let baselineDepts: Array<{
      id: string;
      name: string;
      divisionId?: string;
      reportingUom?: string;
      secondaryUom?: string | null;
      enableConversionBridge?: boolean;
    }> = [];
    if (!filters?.departmentId) {
      try {
        const depQb = this.departmentRepo
          .createQueryBuilder('d')
          .where('d.company_id = :companyId', { companyId })
          .andWhere('d.is_active = true')
      .andWhere("d.status = 'ACTIVE'");

        if (filters?.sectionId) {
          depQb.andWhere('d.section_id = :sectionId', { sectionId: filters.sectionId });
        } else if (filters?.divisionId) {
          depQb.andWhere('d.division_id = :divisionId', { divisionId: filters.divisionId });
        } else {
          depQb.andWhere('(d.division_id = :spokeDivId OR d.name IN (:...floorNames))', {
            spokeDivId: 'd1000000-0000-0000-0000-000000000001',
            floorNames: ['Raw Material (RM)', 'Raw Material Stores', 'SPI Stores', 'Straightener', 'Swagging', 'Spoke', 'Spoke Plating', 'Spoke Packing', 'Packing'],
          });
        }
        applyDivisionScopeFilter(depQb, 'd.divisionId', filters?.allowedDivisionIds);
        const fetchedDepts = await depQb
          .select([
            'd.id',
            'd.name',
            'd.division_id',
            'd.reporting_uom',
            'd.secondary_uom',
            'd.enable_conversion_bridge',
          ])
          .getMany();
        
        if (filters?.divisionId === 'd1000000-0000-0000-0000-000000000001' || !filters?.divisionId) {
          baselineDepts = fetchedDepts.filter((d) => floorWiseDepartmentRank(d.name) !== -1);
        } else if (filters?.divisionId) {
          const nonProdNames = ['facility maintenance', 'accounts', 'hr', 'finance', 'admin', 'warehouse', 'sales', 'it'];
          baselineDepts = fetchedDepts.filter((d) => !nonProdNames.some((np) => d.name.toLowerCase().includes(np)));
        }
      } catch {
        // Fallback gracefully to existing rows if query fails
      }
    }

    // Preserve canonical departments: Spoke Packing aliases merge into Spoke Packing,
    // while Nipple Packing remains its own distinct department.
    const SPOKE_PACKING_ID = 'd3000000-0000-0000-0000-000000000008';
    const normalizedDeptRows: Array<(typeof deptRows)[number]> = [];
    let spokePackingAcc: (typeof deptRows)[number] | null = null;

    for (const r of deptRows) {
      const nameLower = (r.departmentName || '').trim().toLowerCase();
      const isSpokePack =
        r.departmentId === SPOKE_PACKING_ID ||
        nameLower === 'spoke packing' ||
        nameLower === 'hand packing' ||
        nameLower === 'spoke packing department';

      if (isSpokePack) {
        if (!spokePackingAcc) {
          spokePackingAcc = {
            ...r,
            departmentId: SPOKE_PACKING_ID,
            departmentName: 'Spoke Packing',
            reportingUom: 'GRS',
            secondaryUom: 'PCS',
            enableConversionBridge: true,
          };
        } else {
          // Merge the weights before the quantities they are averaged over.
          const merged = (a: number, qtyA: number, b: number, qtyB: number) =>
            String(qtyA + qtyB > 0 ? (a * qtyA + b * qtyB) / (qtyA + qtyB) : a);
          spokePackingAcc.rejectedWeightPerPiece = merged(
            num(spokePackingAcc.rejectedWeightPerPiece ?? spokePackingAcc.avgWeightPerPiece), num(spokePackingAcc.scrapQuantity),
            num(r.rejectedWeightPerPiece ?? r.avgWeightPerPiece), num(r.scrapQuantity),
          );
          spokePackingAcc.avgWeightPerPiece = merged(
            num(spokePackingAcc.avgWeightPerPiece), num(spokePackingAcc.actualQuantity),
            num(r.avgWeightPerPiece), num(r.actualQuantity),
          );
          spokePackingAcc.entryCount = String(Number(spokePackingAcc.entryCount || 0) + Number(r.entryCount || 0));
          spokePackingAcc.targetQuantity = String(Number(spokePackingAcc.targetQuantity || 0) + Number(r.targetQuantity || 0));
          spokePackingAcc.actualQuantity = String(Number(spokePackingAcc.actualQuantity || 0) + Number(r.actualQuantity || 0));
          spokePackingAcc.scrapQuantity = String(Number(spokePackingAcc.scrapQuantity || 0) + Number(r.scrapQuantity || 0));
          spokePackingAcc.processScrapKg = String(Number(spokePackingAcc.processScrapKg || 0) + Number(r.processScrapKg || 0));
          spokePackingAcc.runningHours = String(Number(spokePackingAcc.runningHours || 0) + Number(r.runningHours || 0));
          spokePackingAcc.downtimeHours = String(Number(spokePackingAcc.downtimeHours || 0) + Number(r.downtimeHours || 0));
          spokePackingAcc.overtimeHours = String(Number(spokePackingAcc.overtimeHours || 0) + Number(r.overtimeHours || 0));
        }
      } else {
        normalizedDeptRows.push(r);
      }
    }

    if (spokePackingAcc) {
      // Authoritative Packing Shift Target Calculation
      // Packing has no individual machines; work is organized by daily shift.
      // If a day has 4 entries (for 4 parts), the shift target is applied ONCE for that day,
      // NOT duplicated 4 times!
      // In the database: entries are in PCS (1 Gross = 144 PCS).
      // Frontend resolveDynamicUnits expects PCS and converts to GRS (/ 144) for primary display
      // and displays PCS as secondary (e.g. 25,751 GRS / 3,708,075 PCS).
      try {
        const packingDailyTargetRes = await this.entryRepo.query(`
          SELECT pe.entry_date,
                 MAX(COALESCE(pe.target_quantity, 0)) AS "dayTargetPcs",
                 MAX(COALESCE(pe.overtime_hours, 0)) AS "maxOt"
          FROM production_entries pe
          JOIN departments dep ON dep.id = pe.department_id
          WHERE (pe.company_id = $1 OR pe.company_id IS NULL)
            AND pe.is_active = true
            AND (pe.department_id = 'd3000000-0000-0000-0000-000000000008' OR dep.name ILIKE '%spoke pack%' OR dep.name ILIKE '%hand pack%')
            AND ($2::date IS NULL OR pe.entry_date >= $2)
            AND ($3::date IS NULL OR pe.entry_date <= $3)
          GROUP BY pe.entry_date
        `, [companyId, filters?.dateFrom || null, filters?.dateTo || null]);

        if (packingDailyTargetRes && packingDailyTargetRes.length > 0) {
          let calculatedPackingTargetPcs = 0;
          for (const row of packingDailyTargetRes) {
            const loggedDayTargetPcs = Number(row.dayTargetPcs || 0);
            if (loggedDayTargetPcs > 0) {
              // Take the day's single target once (not multiplied across part entries)
              calculatedPackingTargetPcs += loggedDayTargetPcs;
            } else {
              // Standard baseline fallback: 1,250 GRS (180,000 PCS) + OT scaling
              const ot = Number(row.maxOt || 0);
              const baselineDayTargetPcs = (1250 + (ot * 156.25)) * 144;
              calculatedPackingTargetPcs += baselineDayTargetPcs;
            }
          }
          spokePackingAcc.targetQuantity = String(Math.round(calculatedPackingTargetPcs * 10) / 10);
        }
      } catch {
        // Fallback gracefully to existing targetQuantity if query fails
      }

      normalizedDeptRows.push(spokePackingAcc);
    }

    const rowMap = new Map<string, (typeof deptRows)[number]>();
    for (const r of normalizedDeptRows) {
      if (r.departmentId) rowMap.set(r.departmentId, r);
    }

    const combinedRows = [...normalizedDeptRows];
    for (const bd of baselineDepts) {
      if (!rowMap.has(bd.id)) {
        combinedRows.push({
          departmentId: bd.id,
          departmentName: bd.name,
          divisionId: bd.divisionId ?? null,
          reportingUom: (bd as any).reportingUom || (bd as any).reporting_uom || 'PCS',
          secondaryUom: (bd as any).secondaryUom || (bd as any).secondary_uom || 'NONE',
          enableConversionBridge: Boolean((bd as any).enableConversionBridge ?? (bd as any).enable_conversion_bridge),
          entryCount: '0',
          targetQuantity: '0',
          actualQuantity: '0',
          scrapQuantity: '0',
          processScrapKg: '0',
          runningHours: '0',
          downtimeHours: '0',
          overtimeHours: '0',
          avgWeightPerMeter: '0',
          avgWeightPerPiece: '0.008',
          recordedUom: null,
        });
      }
    }

    // ── Raw Material Receiving & Requirement (PO) Analytics ──
    let rmReceiptCount = 0;
    let rmTargetKg = 0;
    let rmReceivedKg = 0;
    let rmReturnedKg = 0;
    let activePoCode = '';

    const divScopeId = filters?.divisionId || null;

    try {
      // 1. Query verified Purchase Orders for Raw Material strictly within division
      const poList = await this.entryRepo.query(`
        SELECT po.id, po.po_code, po.order_date, po.expected_delivery_date, po.notes,
               COALESCE(SUM(pol.quantity), 0) AS "poKg",
               COALESCE(SUM(pol.received_quantity), 0) AS "poReceivedKg"
        FROM purchase_orders po
        INNER JOIN purchase_order_lines pol ON pol.po_id = po.id
        INNER JOIN items itm ON itm.id = pol.item_id
        WHERE (po.company_id = $1 OR po.company_id IS NULL)
          AND po.status NOT IN ('CANCELLED')
          AND itm.item_type = 'RAW_MATERIAL'
          AND ($2::uuid IS NULL OR itm.division_id = $2)
        GROUP BY po.id, po.po_code, po.order_date, po.expected_delivery_date, po.notes
        ORDER BY po.order_date DESC
      `, [companyId, divScopeId]);

      // Determine active target month in PKT (UTC+5)
      const targetMonth = filters?.dateFrom
        ? new Date(new Date(`${filters.dateFrom}T12:00:00Z`).getTime()).toISOString().slice(0, 7)
        : null;

      // Match the PO that specifically drives this target period
      let matchingPos: any[] = [];
      if (targetMonth && poList.length > 0) {
        matchingPos = poList.filter((p: any) => {
          const d = p.expected_delivery_date ? new Date(p.expected_delivery_date) : new Date(p.order_date);
          const pkt = new Date(d.getTime() + 5 * 3600 * 1000);
          return pkt.toISOString().slice(0, 7) === targetMonth;
        });

        // Secondary match: check order_date if expected_delivery_date was blank
        if (matchingPos.length === 0) {
          matchingPos = poList.filter((p: any) => {
            const d = new Date(p.order_date);
            const pkt = new Date(d.getTime() + 5 * 3600 * 1000);
            return pkt.toISOString().slice(0, 7) === targetMonth;
          });
        }
      }

      if (matchingPos.length > 0) {
        rmTargetKg = matchingPos.reduce((sum: number, p: any) => sum + Math.round(Number(p.poKg || 0) * 10) / 10, 0);
        activePoCode = matchingPos.map((p: any) => p.po_code).filter(Boolean).join(', ');
      } else if (poList.length > 0 && !targetMonth) {
        // All-time or unfiltered view: take latest PO requirement
        rmTargetKg = Math.round(Number(poList[0]?.poKg || 0) * 10) / 10;
        activePoCode = poList[0]?.po_code || '';
      }

      // 2. Query actual Raw Material Receipts for the period from confirmed raw_material_receipts
      const rmRes = await this.entryRepo.query(`
        SELECT COALESCE(SUM(rl.received_quantity), 0) AS "totalReceivedKg",
               COALESCE(SUM(rl.gate_pass_quantity), 0) AS "totalGatePassKg",
               COUNT(DISTINCT r.id) AS "receiptCount"
        FROM raw_material_receipts r
        INNER JOIN raw_material_receipt_lines rl ON rl.receipt_id = r.id
        INNER JOIN items itm ON itm.id = rl.item_id
        WHERE (r.company_id = $1 OR r.company_id IS NULL)
          AND r.status = 'CONFIRMED'
          AND ($2::uuid IS NULL OR r.division_id = $2)
          AND ($3::date IS NULL OR r.receipt_date >= $3)
          AND ($4::date IS NULL OR r.receipt_date <= $4)
      `, [
        companyId,
        divScopeId,
        filters?.dateFrom || null,
        filters?.dateTo || null,
      ]);

      const totalReceivedKg = Math.round(Number(rmRes?.[0]?.totalReceivedKg || 0) * 10) / 10;
      const totalGatePassKg = Math.round(Number(rmRes?.[0]?.totalGatePassKg || 0) * 10) / 10;
      rmReceiptCount = Number(rmRes?.[0]?.receiptCount || 0);

      // 3. Query confirmed returns / rejections for Raw Material
      const retRes = await this.entryRepo.query(`
        SELECT COALESCE(SUM(rl.quantity), 0) AS "totalReturnedKg"
        FROM raw_material_returns r
        INNER JOIN raw_material_return_lines rl ON rl.return_id = r.id
        WHERE (r.company_id = $1 OR r.company_id IS NULL)
          AND r.status = 'CONFIRMED'
          AND ($2::uuid IS NULL OR r.division_id = $2)
          AND ($3::date IS NULL OR r.return_date >= $3)
          AND ($4::date IS NULL OR r.return_date <= $4)
      `, [
        companyId,
        divScopeId,
        filters?.dateFrom || null,
        filters?.dateTo || null,
      ]);
      rmReturnedKg = Math.round(Number(retRes?.[0]?.totalReturnedKg || 0) * 10) / 10;

      // 4. Actual Verified Receipts Inflow
      rmReceivedKg = totalReceivedKg;
      if (rmTargetKg === 0 && totalGatePassKg > 0) {
        rmTargetKg = totalGatePassKg;
      }
    } catch {
      // Fallback gracefully if queries fail
    }

    // Secondary fallback: if no target could be determined, calculate from first manufacturing line requirement
    if (rmTargetKg === 0 && rmReceivedKg > 0) {
      const firstLineRow = combinedRows.find((r) => {
        const n = (r.departmentName || '').toLowerCase();
        return n.includes('straight') || n.includes('flat') || n.includes('spiral');
      });
      const firstTargetPcs = num(firstLineRow?.targetQuantity);
      const pieceWeight = num(firstLineRow?.avgWeightPerPiece) > 0 ? num(firstLineRow?.avgWeightPerPiece) : 0.0114;
      const plannedWireKg = firstTargetPcs > 0 ? Math.round(firstTargetPcs * pieceWeight * 10) / 10 : 0;
      rmTargetKg = plannedWireKg > 0 ? plannedWireKg : rmReceivedKg;
    }

    const rmAch = rmTargetKg > 0 ? Math.round((rmReceivedKg / rmTargetKg) * 10000) / 100 : (rmReceivedKg > 0 ? 100 : 0);

    // Ensure Raw Material (RM) row exists for any active division or all divisions
    const rmRowIdx = combinedRows.findIndex((r) => {
      const n = (r.departmentName || '').toLowerCase();
      return n.includes('raw material') || n.includes('spi stores') || n.includes('ccd stores') || r.departmentId === 'f8312f0c-ba1e-401a-80cd-43d6b5cc8c05' || r.departmentId === 'd8cf64a6-ebfc-4a94-a807-4960d3166752';
    });

    const isCcd = filters?.divisionId === 'd1000000-0000-0000-0000-000000000002';
    const canonicalRmId = isCcd
      ? 'd8cf64a6-ebfc-4a94-a807-4960d3166752' // CCD Stores
      : 'f8312f0c-ba1e-401a-80cd-43d6b5cc8c05'; // Spoke Raw Material (RM)

    if (rmRowIdx !== -1) {
      combinedRows[rmRowIdx].departmentName = 'Raw Material (RM)';
      combinedRows[rmRowIdx].reportingUom = 'KG';
      combinedRows[rmRowIdx].secondaryUom = 'NONE';
      combinedRows[rmRowIdx].enableConversionBridge = true;
      combinedRows[rmRowIdx].entryCount = String(rmReceiptCount);
      combinedRows[rmRowIdx].actualQuantity = String(rmReceivedKg);
      combinedRows[rmRowIdx].targetQuantity = String(rmTargetKg);
      combinedRows[rmRowIdx].scrapQuantity = String(rmReturnedKg);
      combinedRows[rmRowIdx].processScrapKg = '0';
      (combinedRows[rmRowIdx] as any).netQuantity = String(Math.max(0, rmReceivedKg - rmReturnedKg));
      (combinedRows[rmRowIdx] as any).achievementPercentage = rmAch;
      (combinedRows[rmRowIdx] as any).poCode = activePoCode;
      if (filters?.divisionId) {
        combinedRows[rmRowIdx].divisionId = filters.divisionId;
      }
    } else {
      combinedRows.unshift({
        departmentId: canonicalRmId,
        departmentName: 'Raw Material (RM)',
        divisionId: filters?.divisionId || (isCcd ? 'd1000000-0000-0000-0000-000000000002' : 'd1000000-0000-0000-0000-000000000001'),
        reportingUom: 'KG',
        secondaryUom: 'NONE',
        enableConversionBridge: true,
        entryCount: String(rmReceiptCount || 1),
        targetQuantity: String(rmTargetKg),
        actualQuantity: String(rmReceivedKg),
        scrapQuantity: String(rmReturnedKg),
        netQuantity: String(Math.max(0, rmReceivedKg - rmReturnedKg)),
        processScrapKg: '0',
        runningHours: '0',
        downtimeHours: '0',
        overtimeHours: '0',
        avgWeightPerMeter: '0',
        avgWeightPerPiece: '1',
        achievementPercentage: rmAch,
        poCode: activePoCode,
      } as any);
    }

    // Guarantee Spoke Plating is always reported in GRS and PCS (never mislabeled raw KG)
    for (const r of combinedRows) {
      const n = (r.departmentName || '').toLowerCase();
      if (n.includes('plat') && (n.includes('spoke') || !n.includes('nipple'))) {
        r.reportingUom = 'GRS';
        r.secondaryUom = 'PCS';
        r.enableConversionBridge = true;
      }
    }

    const departments = sortDepartmentsFloorWise(
      combinedRows.map((r) => {
        const targetQuantity = num(r.targetQuantity);
        const actualQuantity = num(r.actualQuantity);
        const rawScrap = num(r.scrapQuantity);
        const rawProcScrap = num(r.processScrapKg);
        const deptLower = (r.departmentName ?? '').toLowerCase();
        const isNoCuttingDept = deptLower.includes('pack') || deptLower.includes('plat');
        // Packing and Plating departments have NO process cutting scrap — all scrap is Product Rejection (Part Reject)
        const scrapQuantity = isNoCuttingDept ? rawScrap + rawProcScrap : rawScrap;
        const processScrapKg = isNoCuttingDept ? 0 : rawProcScrap;
        const repUom = ((r as any).reportingUom || (r as any).reporting_uom || 'PCS').toUpperCase();
        const isWeightBased = repUom === 'KG';
        const productRejectionPieces = isWeightBased ? 0 : scrapQuantity;
        const productRejectionKg = isWeightBased
          ? scrapQuantity
          : round2(scrapQuantity * (num(r.rejectedWeightPerPiece) || num(r.avgWeightPerPiece) || 0.008));
        const processCuttingScrap = isNoCuttingDept || isWeightBased ? 0 : rawProcScrap;
        const totalScrapKg = isWeightBased ? scrapQuantity : round2(processCuttingScrap + productRejectionKg);

        return {
          departmentId: r.departmentId,
          departmentName: r.departmentName ?? 'Unknown',
          divisionId: (r as any).divisionId ?? null,
          primaryUom: (r as any).primaryUom || (r as any).primary_uom || (r as any).reportingUom || (r as any).reporting_uom || 'PCS',
          reportingUom: (r as any).reportingUom || (r as any).reporting_uom || 'PCS',
          secondaryUom: (r as any).secondaryUom || (r as any).secondary_uom || 'NONE',
          bridgeConversion: Boolean((r as any).bridgeConversion ?? (r as any).bridge_conversion ?? (r as any).enableConversionBridge ?? (r as any).enable_conversion_bridge),
          enableConversionBridge: Boolean((r as any).enableConversionBridge ?? (r as any).enable_conversion_bridge),
          avgWeightPerMeter: num((r as any).avgWeightPerMeter),
          avgWeightPerPiece: num((r as any).avgWeightPerPiece) || 0.008,
          /** Weight per metre of the rejected items only. */
          rejectedWeightPerMeter: num(r.rejectedWeightPerMeter) || num(r.avgWeightPerMeter),
          /** Physical unit recorded on the entries: PCS (GRS folded in), M or KG. */
          recordedUom: (r as any).recordedUom || null,
          targetQuantity,
          actualQuantity,
          scrapQuantity,
          processScrapKg,
          productRejection: productRejectionPieces,
          productRejectionPieces,
          productRejectionKg,
          processCuttingScrap,
          totalScrapKg,
          runningHours: num(r.runningHours),
          downtimeHours: num(r.downtimeHours),
          overtimeHours: round2(num(r.overtimeHours)),
          entryCount: num(r.entryCount),
          // Achievement per department = Actual ÷ Target × 100 with a
          // division-by-zero guard (no target ⇒ 0%, never Infinity/NaN).
          achievementPercentage: targetQuantity > 0
            ? round2((actualQuantity / targetQuantity) * 100)
            : 0,
        };
      }),
      (d) => d.departmentName,
    );

    const totalProductRejectionKg = round2(
      departments.reduce((acc, d: any) => acc + (d.productRejectionKg || 0), 0)
    );

    // Target and actual per physical unit. Pieces, metres and kilograms are
    // never added together. Raw Material receipts are not production output.
    const byUom: Partial<Record<'PCS' | 'M' | 'KG', { target: number; actual: number; departments: number }>> = {};
    for (const r of normalizedDeptRows) {
      const target = num(r.targetQuantity);
      const actual = num(r.actualQuantity);
      if (target <= 0 && actual <= 0) continue;
      const name = (r.departmentName || '').toLowerCase();
      if (name.includes('raw material')) continue;
      const master = String(r.reportingUom || 'PCS').toUpperCase();
      // Spoke Plating and Spoke Packing are always reported in pieces (see above).
      const recorded = master === 'GRS' ? 'PCS' : r.recordedUom;
      const uom = (recorded
        || (master === 'KG' ? 'KG' : ['M', 'MTR', 'METER', 'METRE'].includes(master) ? 'M' : 'PCS')) as 'PCS' | 'M' | 'KG';
      const row = byUom[uom] ?? { target: 0, actual: 0, departments: 0 };
      row.target = round4(row.target + target);
      row.actual = round4(row.actual + actual);
      row.departments += 1;
      byUom[uom] = row;
    }

    return {
      dateRange: { dateFrom: filters?.dateFrom ?? null, dateTo: filters?.dateTo ?? null },
      totalEntries: num(totals?.entryCount),
      summary: {
        totalTarget: round4(
          normalizedDeptRows.length > 0
            ? normalizedDeptRows.reduce((acc, d) => acc + num(d.targetQuantity), 0)
            : totalTarget
        ),
        totalActual: round4(totalActual),
        totalScrap: round4(totalScrap),
        productRejection: round4(totalScrap),
        productRejectionPieces: round4(totalScrap),
        productRejectionKg: totalProductRejectionKg,
        processCuttingScrap: round4(totalProcessScrap),
        byUom,
        totalRunningHours: round2(totalRunningHours),
        totalDowntimeHours: round2(totalDowntimeHours),
        totalOvertimeHours: round2(totalOvertimeHours),
        // Overall achievement = Actual ÷ Target × 100 with a
        // division-by-zero guard (no target ⇒ 0%, never Infinity/NaN).
        achievementPercentage: (() => {
          const effectiveTarget = normalizedDeptRows.length > 0
            ? normalizedDeptRows.reduce((acc, d) => acc + num(d.targetQuantity), 0)
            : totalTarget;
          return effectiveTarget > 0 ? round2((totalActual / effectiveTarget) * 100) : 0;
        })(),
        efficiencyPercentage: (totalRunningHours + totalDowntimeHours) > 0
          ? round2((totalRunningHours / (totalRunningHours + totalDowntimeHours)) * 100)
          : 0,
      },
      departments,
    };
  }

  async getProductionTrend(companyId: string, days: number = 31, filters?: DashboardFilters) {
    let effectiveDateFrom = filters?.dateFrom;
    let effectiveDateTo = filters?.dateTo;

    // If dateFrom and dateTo are identical (e.g. single-day KPI preset: today / yesterday / lastEntry),
    // a 31-day / MTD trend chart must show the full month (MTD) rather than collapsing to a single bar.
    if (effectiveDateFrom && effectiveDateTo && effectiveDateFrom === effectiveDateTo) {
      const targetDate = new Date(`${effectiveDateTo}T12:00:00`);
      if (!Number.isNaN(targetDate.getTime())) {
        const y = targetDate.getFullYear();
        const m = String(targetDate.getMonth() + 1).padStart(2, '0');
        effectiveDateFrom = `${y}-${m}-01`;
        const lastDayOfMonth = new Date(y, targetDate.getMonth() + 1, 0).getDate();
        effectiveDateTo = `${y}-${m}-${String(lastDayOfMonth).padStart(2, '0')}`;
      }
    }

    if (!effectiveDateFrom) {
      const now = new Date();
      const firstOfMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
      const dateLimit = new Date();
      dateLimit.setDate(dateLimit.getDate() - days);
      const limitStr = dateLimit.toISOString().slice(0, 10);
      effectiveDateFrom = firstOfMonth < limitStr ? firstOfMonth : limitStr;
    }

    // Raw Material Department Handling: receipts are tracked in raw_material_receipts
    const isRmDept =
      filters?.departmentId === 'f8312f0c-ba1e-401a-80cd-43d6b5cc8c05' ||
      filters?.departmentId === 'd8cf64a6-ebfc-4a94-a807-4960d3166752';

    if (isRmDept) {
      const rmParams: any[] = [companyId];
      let rmIdx = 2;
      let rmDateWhere = `AND r.receipt_date >= $${rmIdx++}`;
      rmParams.push(effectiveDateFrom);
      if (effectiveDateTo) {
        rmDateWhere += ` AND r.receipt_date <= $${rmIdx++}`;
        rmParams.push(effectiveDateTo);
      }
      let rmDivWhere = '';
      if (filters?.divisionId) {
        rmDivWhere = ` AND r.division_id = $${rmIdx++}`;
        rmParams.push(filters.divisionId);
      }

      const rmSql = `
        SELECT 
          TO_CHAR(r.receipt_date, 'YYYY-MM-DD') AS date,
          COUNT(DISTINCT r.id) AS "entryCount",
          COALESCE(SUM(rl.received_quantity), 0) AS target,
          COALESCE(SUM(rl.received_quantity), 0) AS actual,
          0 AS scrap,
          0 AS "scrapPieces",
          0 AS "scrapKg",
          0 AS "runningHours",
          0 AS "downtimeHours"
        FROM raw_material_receipts r
        INNER JOIN raw_material_receipt_lines rl ON rl.receipt_id = r.id
        WHERE (r.company_id = $1 OR r.company_id IS NULL)
          AND r.status = 'CONFIRMED'
          ${rmDivWhere}
          ${rmDateWhere}
        GROUP BY r.receipt_date
        ORDER BY r.receipt_date ASC
      `;
      const rmEntries = await this.entryRepo.query(rmSql, rmParams);

      return rmEntries.map((e: any) => ({
        date: e.date,
        entryCount: parseInt(e.entryCount, 10),
        targetQuantity: Math.round(Number(e.target) * 10) / 10,
        actualQuantity: Math.round(Number(e.actual) * 10) / 10,
        scrapQuantity: 0,
        scrapPieces: 0,
        scrapKg: 0,
        runningHours: 0,
        downtimeHours: 0,
        achievementPercentage: 100,
      }));
    }

    // Authoritative Packing Shift Target Calculation:
    // In Packing, work is organized by daily shift/line, NOT by individual machines.
    // If a day has 4 entries (for 4 different parts packed), the shift target is applied ONCE
    // for that day/shift (including overtime if logged), NOT duplicated 4 times!
    // All actual production quantities across all parts are fully summed.
    const params: any[] = [companyId];
    let paramIdx = 2;

    let dateWhere = `AND pe.entry_date >= $${paramIdx++}`;
    params.push(effectiveDateFrom);
    if (effectiveDateTo) {
      dateWhere += ` AND pe.entry_date <= $${paramIdx++}`;
      params.push(effectiveDateTo);
    }

    let filterWheres = '';
    if (filters?.departmentId) {
      const department = filters.departmentId.trim();
      if (UUID_PATTERN.test(department)) {
        filterWheres += ` AND pe.department_id = $${paramIdx++}`;
      } else {
        // A department name or code also works, whatever its letter case.
        filterWheres += ` AND UPPER($${paramIdx++}) IN (UPPER(TRIM(depTrend.name)), UPPER(TRIM(depTrend.department_code)))`;
      }
      params.push(department);
    }
    if (filters?.shiftId) {
      filterWheres += ` AND pe.shift_id = $${paramIdx++}`;
      params.push(filters.shiftId);
    }
    if (filters?.machineId) {
      filterWheres += ` AND pe.machine_no = $${paramIdx++}`;
      params.push(filters.machineId);
    }
    if (filters?.itemId) {
      filterWheres += ` AND pe.item_id = $${paramIdx++}`;
      params.push(filters.itemId);
    }
    if (filters?.sectionId) {
      filterWheres += ` AND depTrend.section_id = $${paramIdx++}`;
      params.push(filters.sectionId);
    }
    if (filters?.divisionId) {
      filterWheres += ` AND depTrend.division_id = $${paramIdx++}`;
      params.push(filters.divisionId);
    }
    if (filters?.allowedDivisionIds && filters.allowedDivisionIds.length > 0) {
      filterWheres += ` AND pe.division_id = ANY($${paramIdx++}::uuid[])`;
      params.push(filters.allowedDivisionIds);
    }

    const sql = `
      WITH daily_dept_shift AS (
        SELECT 
          pe.entry_date,
          pe.department_id,
          depTrend.name AS department_name,
          depTrend.department_code,
          pe.shift_id,
          -- Physical unit class: quantities are stored in each entry's own UOM,
          -- so the trend keeps PCS / M / KG apart instead of adding meters to pieces.
          CASE
            WHEN UPPER(TRIM(COALESCE(uTrend.code, ''))) IN ('KG','KGS','KGM','KILOGRAM','KILOGRAMS') THEN 'KG'
            WHEN UPPER(TRIM(COALESCE(uTrend.code, ''))) IN ('M','MTR','METER','METRE','METERS','METRES') THEN 'M'
            WHEN UPPER(TRIM(COALESCE(uTrend.code, ''))) IN ('PCS','PC','PIECE','PIECES','EA','NOS','NO','UNIT','GRS','GROSS') THEN 'PCS'
            ELSE 'OTHER'
          END AS uom_class,
          CASE 
            WHEN depTrend.name ILIKE '%pack%' OR pe.department_id = 'd3000000-0000-0000-0000-000000000008' THEN
              -- Packing: target is per shift/day, NOT multiplied per part entry
              MAX(COALESCE(pe.target_quantity, 0) * CASE WHEN UPPER(TRIM(COALESCE(uTrend.code, ''))) IN ('GRS','GROSS') THEN 144 ELSE 1 END)
            ELSE
              -- Non-packing: sum across machines/lines
              SUM(COALESCE(pe.target_quantity, 0) * CASE WHEN UPPER(TRIM(COALESCE(uTrend.code, ''))) IN ('GRS','GROSS') THEN 144 ELSE 1 END)
          END AS target_qty,
          SUM(COALESCE(pe.actual_quantity, 0) * CASE WHEN UPPER(TRIM(COALESCE(uTrend.code, ''))) IN ('GRS','GROSS') THEN 144 ELSE 1 END) AS actual_qty,
          SUM(COALESCE(pe.scrap_quantity, 0)) AS scrap_qty_pcs,
          SUM(
            COALESCE(pe.process_scrap_kg, 0) + 
            (COALESCE(pe.scrap_quantity, 0) * COALESCE(itm.weight_per_piece, CASE WHEN itm.pieces_per_kg > 0 THEN 1.0 / itm.pieces_per_kg ELSE 0.008 END))
          ) AS scrap_weight_kg,
          COUNT(*) AS entry_count,
          SUM(COALESCE(pe.running_hours, 0)) AS running_hours,
          SUM(COALESCE(pe.downtime_hours, 0)) AS downtime_hours
        FROM production_entries pe
        INNER JOIN departments depTrend ON depTrend.id = pe.department_id AND depTrend.is_active = true AND depTrend.status = 'ACTIVE'
        LEFT JOIN items itm ON itm.id = pe.item_id
        LEFT JOIN uoms uTrend ON uTrend.id = pe.uom_id
        WHERE pe.is_active = true
          AND (pe.company_id = $1 OR pe.company_id IS NULL)
          ${dateWhere}
          ${filterWheres}
        GROUP BY pe.entry_date, pe.department_id, pe.shift_id, depTrend.name, depTrend.department_code, uom_class
      ),
      -- The same rows per department, so one department and the total can never disagree.
      daily_departments AS (
        SELECT entry_date, JSON_AGG(JSON_BUILD_OBJECT(
          'departmentId', department_id, 'name', department_name, 'code', department_code, 'unit', uom_class,
          'target', target_qty, 'actual', actual_qty, 'entries', entry_count
        )) AS departments
        FROM (
          SELECT entry_date, department_id, department_name, department_code, uom_class,
            ROUND(SUM(target_qty)::numeric, 2) AS target_qty,
            ROUND(SUM(actual_qty)::numeric, 2) AS actual_qty,
            SUM(entry_count) AS entry_count
          FROM daily_dept_shift
          WHERE uom_class <> 'OTHER'
          GROUP BY entry_date, department_id, department_name, department_code, uom_class
        ) per_department
        GROUP BY entry_date
      )
      SELECT 
        TO_CHAR(dds.entry_date, 'YYYY-MM-DD') AS date,
        (SELECT dd.departments FROM daily_departments dd WHERE dd.entry_date = dds.entry_date) AS departments,
        SUM(entry_count) AS "entryCount",
        COALESCE(SUM(target_qty), 0) AS target,
        COALESCE(SUM(actual_qty), 0) AS actual,
        COALESCE(SUM(scrap_qty_pcs), 0) AS scrap,
        COALESCE(SUM(scrap_qty_pcs), 0) AS "scrapPieces",
        COALESCE(SUM(scrap_weight_kg), 0) AS "scrapKg",
        COALESCE(SUM(running_hours), 0) AS "runningHours",
        COALESCE(SUM(downtime_hours), 0) AS "downtimeHours",
        COALESCE(SUM(CASE WHEN uom_class = 'PCS' THEN target_qty END), 0) AS "targetPcs",
        COALESCE(SUM(CASE WHEN uom_class = 'PCS' THEN actual_qty END), 0) AS "actualPcs",
        COALESCE(SUM(CASE WHEN uom_class = 'M' THEN target_qty END), 0) AS "targetM",
        COALESCE(SUM(CASE WHEN uom_class = 'M' THEN actual_qty END), 0) AS "actualM",
        COALESCE(SUM(CASE WHEN uom_class = 'KG' THEN target_qty END), 0) AS "targetKg",
        COALESCE(SUM(CASE WHEN uom_class = 'KG' THEN actual_qty END), 0) AS "actualKg"
      FROM daily_dept_shift dds
      GROUP BY dds.entry_date
      ORDER BY dds.entry_date ASC
    `;

    const entries = await this.entryRepo.query(sql, params);

    return entries.map((e: any) => ({
      date: e.date,
      entryCount: parseInt(e.entryCount, 10),
      targetQuantity: Math.round(Number(e.target) * 100) / 100,
      actualQuantity: Math.round(Number(e.actual) * 100) / 100,
      scrapQuantity: Math.round(Number(e.scrap) * 100) / 100,
      scrapPieces: Math.round(Number(e.scrapPieces ?? e.scrap) * 100) / 100,
      scrapKg: Math.round(Number(e.scrapKg || 0) * 100) / 100,
      runningHours: Math.round(Number(e.runningHours) * 100) / 100,
      downtimeHours: Math.round(Number(e.downtimeHours) * 100) / 100,
      achievementPercentage: Number(e.target) > 0 ? Math.round((Number(e.actual) / Number(e.target)) * 100 * 100) / 100 : 0,
      // Per physical unit (GRS folded into PCS) — the dashboard plots one unit only.
      byUom: {
        PCS: { target: Math.round(Number(e.targetPcs || 0) * 100) / 100, actual: Math.round(Number(e.actualPcs || 0) * 100) / 100 },
        M: { target: Math.round(Number(e.targetM || 0) * 100) / 100, actual: Math.round(Number(e.actualM || 0) * 100) / 100 },
        KG: { target: Math.round(Number(e.targetKg || 0) * 100) / 100, actual: Math.round(Number(e.actualKg || 0) * 100) / 100 },
      },
      byDepartment: (e.departments ?? []) as ProductionTrendDepartment[],
    }));
  }

  async getMachinePerformance(companyId: string, filters?: DashboardFilters) {
    const machineQb = this.machineRepo
      .createQueryBuilder('m')
      .innerJoinAndSelect('m.department', 'department', "department.is_active = true AND department.status = 'ACTIVE'")
      .where('m.company_id = :companyId', { companyId })
      .andWhere('m.is_active = true');

    if (filters?.departmentId) machineQb.andWhere('m.department_id = :departmentId', { departmentId: filters.departmentId });
    if (filters?.sectionId) {
      machineQb.innerJoin(Department, 'd', 'd.id = m.department_id')
        .andWhere('d.section_id = :sectionId', { sectionId: filters.sectionId });
    }
    if (filters?.divisionId) {
      machineQb.innerJoin(Department, 'd2', 'd2.id = m.department_id')
        .innerJoin(Division, 'div', 'div.id = d2.division_id')
        .andWhere('d2.division_id = :divisionId', { divisionId: filters.divisionId });
    }
    applyDivisionScopeFilter(machineQb, 'm.divisionId', filters?.allowedDivisionIds);

    machineQb.orderBy('m.machine_code', 'ASC');
    const machines = await machineQb.getMany();

    const entryQb = this.entryRepo
      .createQueryBuilder('pe')
      .innerJoin(Department, 'depPerf', "depPerf.id = pe.department_id AND depPerf.is_active = true AND depPerf.status = 'ACTIVE'")
      .leftJoin(Machine, 'm', 'm.id = pe.machine_id')
      .select('COALESCE(pe.machine_id::text, m.id::text)', 'machineId')
      .addSelect('COALESCE(m.machine_code, pe.machine_no)', 'machineCode')
      .addSelect('pe.machine_no', 'machineNo')
      .addSelect('COUNT(*)', 'entryCount')
      .addSelect('SUM(pe.target_quantity)', 'target')
      .addSelect('SUM(pe.actual_quantity)', 'actual')
      .addSelect('SUM(pe.scrap_quantity)', 'scrap')
      .addSelect('COALESCE(SUM(pe.process_scrap_kg), 0)', 'processScrap')
      .addSelect('SUM(pe.running_hours)', 'runningHours')
      .addSelect('SUM(pe.downtime_hours)', 'downtimeHours')
      .addSelect('AVG(pe.achievement_percentage)', 'avgAchievement')
      .where('pe.company_id = :companyId', { companyId })
      .andWhere('pe.is_active = true');

    if (filters?.dateFrom) entryQb.andWhere('pe.entry_date >= :dateFrom', { dateFrom: filters.dateFrom });
    if (filters?.dateTo) entryQb.andWhere('pe.entry_date <= :dateTo', { dateTo: filters.dateTo });
    if (filters?.departmentId) entryQb.andWhere('pe.department_id = :departmentId', { departmentId: filters.departmentId });
    if (filters?.shiftId) entryQb.andWhere('pe.shift_id = :shiftId', { shiftId: filters.shiftId });
    applyDivisionScopeFilter(entryQb, 'pe.divisionId', filters?.allowedDivisionIds);

    entryQb.groupBy('COALESCE(pe.machine_id::text, m.id::text)')
      .addGroupBy('COALESCE(m.machine_code, pe.machine_no)')
      .addGroupBy('pe.machine_no')
      .orderBy('COALESCE(m.machine_code, pe.machine_no)', 'ASC');
    const performance = await entryQb.getRawMany();

    const normalizeKey = (k?: string | null) => (k || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    const perfMap = new Map<string, any>();
    for (const p of performance) {
      const perfObj = {
        machineNo: p.machineCode || p.machineNo,
        entryCount: parseInt(p.entryCount, 10),
        targetQuantity: Math.round(Number(p.target) * 100) / 100,
        actualQuantity: Math.round(Number(p.actual) * 100) / 100,
        scrapQuantity: Math.round(Number(p.scrap) * 100) / 100,
        processScrapKg: Math.round(Number(p.processScrap) * 100) / 100,
        runningHours: Math.round(Number(p.runningHours) * 100) / 100,
        downtimeHours: Math.round(Number(p.downtimeHours) * 100) / 100,
        avgAchievement: p.avgAchievement != null ? Math.round(Number(p.avgAchievement) * 100) / 100 : 0,
      };

      if (p.machineId) perfMap.set(p.machineId.toLowerCase(), perfObj);
      if (p.machineCode) {
        perfMap.set(p.machineCode.toLowerCase().trim(), perfObj);
        perfMap.set(normalizeKey(p.machineCode), perfObj);
      }
      if (p.machineNo) {
        perfMap.set(p.machineNo.toLowerCase().trim(), perfObj);
        perfMap.set(normalizeKey(p.machineNo), perfObj);
      }
    }

    return machines.map(m => {
      const deptLower = (m.department?.name || '').toLowerCase();
      const isNoCuttingDept = deptLower.includes('pack') || deptLower.includes('plat');
      const perf =
        (m.id && perfMap.get(m.id.toLowerCase())) ||
        (m.machineCode && perfMap.get(m.machineCode.toLowerCase().trim())) ||
        (m.machineCode && perfMap.get(normalizeKey(m.machineCode))) ||
        (m.machineNumber && perfMap.get(m.machineNumber.toLowerCase().trim())) ||
        (m.name && perfMap.get(m.name.toLowerCase().trim())) || {
          machineNo: m.machineCode,
          entryCount: 0,
          targetQuantity: 0,
          actualQuantity: 0,
          scrapQuantity: 0,
          processScrapKg: 0,
          runningHours: 0,
          downtimeHours: 0,
          avgAchievement: 0,
        };

      // In packing and plating departments, all scrap is Part Reject with zero cutting scrap
      const scrapQuantity = isNoCuttingDept ? Math.round((perf.scrapQuantity + perf.processScrapKg) * 100) / 100 : perf.scrapQuantity;
      const processScrapKg = isNoCuttingDept ? 0 : perf.processScrapKg;

      return {
        id: m.id,
        machineCode: m.machineCode,
        machineName: m.name,
        departmentName: m.department?.name ?? null,
        status: m.status,
        criticality: m.criticality,
        ...perf,
        scrapQuantity,
        processScrapKg,
      };
    });
  }

  async getItemOverview(companyId: string, filters?: DashboardFilters) {
    const qb = this.itemRepo
      .createQueryBuilder('i')
      .leftJoinAndSelect('i.department', 'department')
      .leftJoinAndSelect('i.baseUom', 'baseUom')
      .select([
        'i.id', 'i.itemCode', 'i.name', 'i.itemType', 'i.status',
        'i.isManufacturable', 'i.isPurchasable', 'i.isSellable',
        'i.costPrice', 'i.sellingPrice',
        'i.minimumStockLevel', 'i.maximumStockLevel', 'i.reorderLevel',
        'i.departmentId', 'department.name', 'baseUom.id', 'baseUom.code',
      ])
      .where('i."company_id" = :companyId', { companyId });

    if (filters?.itemType) qb.andWhere('i.item_type = :itemType', { itemType: filters.itemType });
    if (filters?.status) qb.andWhere('i.status = :status', { status: filters.status });
    if (filters?.departmentId) qb.andWhere('i.department_id = :departmentId', { departmentId: filters.departmentId });
    if (filters?.sectionId) {
      qb.andWhere('(i.section_id = :sectionId OR department.section_id = :sectionId)', { sectionId: filters.sectionId });
    }
    if (filters?.divisionId) {
      qb.andWhere('(i.division_id = :divisionId OR department.division_id = :divisionId)', { divisionId: filters.divisionId });
    }
    if (filters?.search) qb.andWhere('(LOWER(i.item_code) LIKE :search OR LOWER(i.name) LIKE :search)', { search: `%${filters.search.toLowerCase()}%` });
    applyDivisionScopeFilter(qb, 'i.divisionId', filters?.allowedDivisionIds);

    qb.orderBy('i.item_code', 'ASC');
    const items = await qb.getMany();

    const stockBalancesQb = this.inventoryBalanceRepo
      .createQueryBuilder('ib')
      .leftJoin('ib.warehouse', 'w')
      .select('ib."item_id"', 'itemId')
      .addSelect('SUM(ib.on_hand)', 'onHand')
      .addSelect('SUM(ib.reserved)', 'reserved')
      .addSelect('SUM(ib.available)', 'available')
      .addSelect("STRING_AGG(DISTINCT w.name, ', ')", 'warehouseName')
      .addSelect("STRING_AGG(DISTINCT w.warehouse_code, ', ')", 'warehouseCode')
      .where('ib."company_id" = :companyId', { companyId })
      .andWhere('ib.status = :status', { status: 'ACTIVE' });

    if (filters?.divisionId) {
      stockBalancesQb.andWhere('w.division_id = :divisionId', { divisionId: filters.divisionId });
    }

    stockBalancesQb.groupBy('ib."item_id"');
    const stockBalances = await stockBalancesQb.getRawMany();

    const stockMap = new Map<string, any>();
    for (const s of stockBalances) {
      stockMap.set(s.itemId, {
        onHand: Math.round(Number(s.onHand) * 100) / 100,
        reserved: Math.round(Number(s.reserved) * 100) / 100,
        available: Math.round(Number(s.available) * 100) / 100,
        warehouseName: s.warehouseName || null,
        warehouseCode: s.warehouseCode || null,
      });
    }

    const productionCounts = await this.entryRepo
      .createQueryBuilder('pe')
      .select('pe."item_id"', 'itemId')
      .addSelect('COUNT(*)', 'entryCount')
      .addSelect('SUM(pe.actual_quantity)', 'totalActual')
      .where('pe.company_id = :companyId', { companyId })
      .andWhere('pe.is_active = true')
      .groupBy('pe."item_id"')
      .getRawMany();

    const prodMap = new Map<string, any>();
    for (const p of productionCounts) {
      prodMap.set(p.itemId, {
        entryCount: parseInt(p.entryCount, 10),
        totalActual: Math.round(Number(p.totalActual) * 100) / 100,
      });
    }

    return items.map(item => {
      const stock = stockMap.get(item.id) ?? {
        onHand: 0,
        reserved: 0,
        available: 0,
        warehouseName: null,
        warehouseCode: null,
      };
      return {
        id: item.id,
        itemCode: item.itemCode,
        name: item.name,
        departmentName: (item.department as any)?.name ?? null,
        wireSizeMm: item.wireSizeMm != null ? Number(item.wireSizeMm) : null,
        itemType: item.itemType,
        uom: item.baseUom?.code ?? null,
        status: item.status,
        isManufacturable: item.isManufacturable,
        isPurchasable: item.isPurchasable,
        isSellable: item.isSellable,
        costPrice: item.costPrice,
        sellingPrice: item.sellingPrice,
        minimumStockLevel: item.minimumStockLevel,
        maximumStockLevel: item.maximumStockLevel,
        reorderLevel: item.reorderLevel,
        warehouseName: stock.warehouseName ?? null,
        warehouseCode: stock.warehouseCode ?? null,
        stock,
        production: prodMap.get(item.id) ?? { entryCount: 0, totalActual: 0 },
      };
    });
  }

  async getItemRoute(companyId: string, itemId: string) {
    const item = await this.itemRepo.findOne({
      where: { id: itemId, companyId },
      relations: ['department', 'baseUom', 'productionInItem', 'productionInItem.baseUom', 'productionInItem.department', 'routeTypeRef'],
    });

    if (!item) {
      return { routing: null, operations: [], productionFlow: null };
    }

    const routing = await this.routingRepo
      .createQueryBuilder('r')
      .leftJoinAndSelect('r.operations', 'ops')
      .leftJoinAndSelect('ops.inputs', 'opInputs')
      .leftJoinAndSelect('opInputs.item', 'inputItem')
      .leftJoinAndSelect('ops.outputs', 'opOutputs')
      .leftJoinAndSelect('opOutputs.item', 'outputItem')
      .where('r.product_id = :itemId', { itemId })
      .andWhere('r.company_id = :companyId', { companyId })
      .andWhere('r.status = :status', { status: 'ACTIVE' })
      .orderBy('ops.sequence_no', 'ASC')
      .getOne();

    // Output Item is ALWAYS the current Item
    const outputItem = {
      id: item.id,
      itemCode: item.itemCode,
      name: item.name,
      itemType: item.itemType,
      wireSizeMm: item.wireSizeMm != null ? Number(item.wireSizeMm) : null,
      uom: item.baseUom?.code || null,
      departmentName: item.department?.name || null,
    };

    // Input Material from exact productionInItemId
    let inputItem: any = null;
    if (item.productionInItemId) {
      const inItem = item.productionInItem ?? (await this.itemRepo.findOne({
        where: { id: item.productionInItemId, companyId },
        relations: ['department', 'baseUom'],
      }));
      if (inItem) {
        inputItem = {
          id: inItem.id,
          itemCode: inItem.itemCode,
          name: inItem.name,
          itemType: inItem.itemType,
          wireSizeMm: inItem.wireSizeMm != null ? Number(inItem.wireSizeMm) : null,
          uom: inItem.baseUom?.code || null,
          departmentName: inItem.department?.name || null,
          storeWarehouseName: inItem.department?.name || null,
        };
      }
    }

    // Operation / Department resolution — always dynamic: no hard-coded
    // department/operation names (PVC/CCD/Spoke mappings intentionally removed).
    const deptName = item.department?.name || null;
    let operationName = deptName;
    if (!operationName && routing?.operations?.[0]?.operationName) operationName = routing.operations[0].operationName;
    else if (!operationName) operationName = item.process1 || (item.isManufacturable ? 'Manufacturing' : null);

    const isRawMaterial = item.itemType === 'RAW_MATERIAL' || (!item.isManufacturable && !item.productionInItemId);
    const hasConfiguredRoute = Boolean(item.productionInItemId || (routing && routing.operations?.length > 0));
    let statusMessage = 'Configured';
    if (!hasConfiguredRoute) {
      if (isRawMaterial) {
        statusMessage = 'Raw Material / No upstream production route';
      } else {
        statusMessage = 'Manufacturing Item with missing route configuration';
      }
    }

    // Multi-stage chain resolution. When an ACTIVE routing with operations exists,
    // the chain is derived from the routing relationship GRAPH (the exact
    // configured input/output item IDs per operation) — never from hard-coded
    // department or item names. Legacy Item-Master productionInItemId walk is
    // used only as the fallback (still dynamic per-item names).
    const chain =
      routing && routing.operations?.length
        ? await this.buildChainFromRouting(routing, item, companyId)
        : await this.buildLegacyChain(item, companyId);

    const legacyRouting = routing
      ? {
          id: routing.id,
          routingCode: routing.routingCode,
          name: routing.name,
          description: routing.description,
          estimatedTotalTime: routing.estimatedTotalTime,
          isDefault: routing.isDefault,
          baseQuantity: routing.baseQuantity,
        }
      : hasConfiguredRoute
      ? {
          id: `syn-rtg-${item.id}`,
          routingCode: `RTG-${item.itemCode}`,
          name: `${operationName || 'Production'} — ${item.name}`,
          description: `Authoritative Item Master production flow for ${item.itemCode}`,
          estimatedTotalTime: 0,
          isDefault: true,
          baseQuantity: 1,
        }
      : null;

    const legacyOps =
      routing && routing.operations?.length > 0
        ? routing.operations.map((op) => ({
            sequenceNo: op.sequenceNo,
            operationCode: op.operationCode,
            operationName: op.operationName,
            description: op.description,
            departmentId: op.departmentId,
            setupTimeMinutes: Number(op.setupTimeMinutes || 0),
            runTimeMinutes: Number(op.runTimeMinutes || 0),
            queueTimeMinutes: Number(op.queueTimeMinutes || 0),
            machineRequired: op.machineRequired,
            inputQuantity: Number(op.inputQuantity || 1),
            outputQuantity: Number(op.outputQuantity || 1),
            scrapPercentage: Number(op.scrapPercentage || 0),
            status: op.status,
          }))
        : hasConfiguredRoute
        ? [
            {
              sequenceNo: 10,
              operationCode: `OP-${(item.department?.departmentCode || 'MFG').toUpperCase()}`,
              operationName: operationName || 'Manufacturing',
              description: `Stage Operation: ${operationName || 'Manufacturing'}`,
              departmentId: item.departmentId,
              setupTimeMinutes: 0,
              runTimeMinutes: 0,
              queueTimeMinutes: 0,
              machineRequired: false,
              inputQuantity: 1,
              outputQuantity: 1,
              scrapPercentage: 0,
              status: 'ACTIVE',
            },
          ]
        : [];

    return {
      routing: legacyRouting,
      operations: legacyOps,
      productionFlow: {
        isRawMaterial,
        hasConfiguredRoute,
        statusMessage,
        operationName,
        departmentName: item.department?.name || null,
        routeTypeName: item.routeTypeRef?.name || item.routeType || null,
        wireSizeMm: item.wireSizeMm != null ? Number(item.wireSizeMm) : null,
        diameterMm: item.diameterMm != null ? Number(item.diameterMm) : (item.wireSizeMm != null ? Number(item.wireSizeMm) : null),
        thicknessMm: item.thicknessMm != null ? Number(item.thicknessMm) : null,
        widthMm: item.widthMm != null ? Number(item.widthMm) : null,
        lengthPerPiece: item.lengthPerPiece != null ? Number(item.lengthPerPiece) : null,
        finalProduct: item.finalProduct || null,
        packingNextStep: item.packingNextStep || null,
        processes: Array.isArray(item.processes) && item.processes.length > 0
          ? item.processes.map((p, idx) => ({ step: p.sequence ?? (idx + 1), name: p.name }))
          : [
              item.process1 ? { step: 1, name: item.process1 } : null,
              item.process2 ? { step: 2, name: item.process2 } : null,
              item.process3 ? { step: 3, name: item.process3 } : null,
              item.process4 ? { step: 4, name: item.process4 } : null,
              item.process5 ? { step: 5, name: item.process5 } : null,
              item.process6 ? { step: 6, name: item.process6 } : null,
            ].filter(Boolean),
        inputItem,
        outputItem,
        chain,
      },
    };
  }

  /**
   * Builds the production-flow chain from the routing RELATIONSHIP GRAPH only:
   * each operation's exact configured input/output item IDs, with stage names
   * coming from the operation name (or its department) — no hard-coded names.
   * Items that appear only as inputs and are not produced by any operation in
   * the route are treated as raw-material/store source nodes.
   */
  private async buildChainFromRouting(
    routing: ProductionRouting,
    item: Item,
    companyId: string,
  ): Promise<any[]> {
    const ops = [...(routing.operations ?? [])].sort(
      (a, b) => Number(a.sequenceNo) - Number(b.sequenceNo),
    );
    const opInputs = (op: RoutingOperation): string[] =>
      (Array.isArray(op.inputs) && op.inputs.length ? op.inputs.map((i: any) => i.itemId) : [op.inputItemId])
        .filter((id): id is string => Boolean(id));
    const opOutputs = (op: RoutingOperation): string[] =>
      (Array.isArray(op.outputs) && op.outputs.length ? op.outputs.map((o: any) => o.itemId) : [op.outputItemId])
        .filter((id): id is string => Boolean(id));

    const stageByItem = new Map<string, { name: string; departmentName: string | null }>();
    for (const op of ops) {
      for (const oid of opOutputs(op)) {
        if (!stageByItem.has(oid)) {
          stageByItem.set(oid, {
            name: op.operationName?.trim() || (op.department as any)?.name || 'Manufacturing',
            departmentName: (op.department as any)?.name ?? null,
          });
        }
      }
    }

    const ordered: string[] = [];
    const seen = new Set<string>([item.id]);
    for (const op of ops) {
      for (const iid of opInputs(op)) {
        if (!seen.has(iid)) {
          seen.add(iid);
          ordered.push(iid);
        }
      }
      for (const oid of opOutputs(op)) {
        if (!seen.has(oid)) {
          seen.add(oid);
          ordered.push(oid);
        }
      }
    }
    if (!seen.has(item.id)) ordered.push(item.id);

    const entities = await this.itemRepo.find({
      where: { id: In([...seen]), companyId },
      relations: ['department', 'baseUom'],
    });
    const byId = new Map(entities.map((e) => [e.id, e]));

    return ordered.map((id, idx) => {
      const node = byId.get(id);
      const stage = stageByItem.get(id);
      const isSourceMaterial = !stage;
      const stageName = isSourceMaterial
        ? 'RAW MATERIAL / STORE'
        : stage!.name.toUpperCase();
      return {
        stageOrder: idx + 1,
        stageName,
        itemId: id,
        itemCode: node?.itemCode ?? null,
        itemName: node?.name ?? null,
        itemType: node?.itemType ?? null,
        departmentName: node?.department?.name ?? stage?.departmentName ?? null,
        wireSizeMm: node?.wireSizeMm != null ? Number(node.wireSizeMm) : null,
        uom: node?.baseUom?.code ?? null,
        isCurrent: node?.id === item.id,
      };
    });
  }

  /**
   * Legacy fallback: walks the Item-Master productionInItemId chain upstream
   * and downstream. Stage names are always derived dynamically from each item's
   * own department (uppercased) or generic RAW MATERIAL / FINISHED GOODS
   * markers — no hard-coded operation names.
   */
  private async buildLegacyChain(item: Item, companyId: string): Promise<any[]> {
    const chainList: any[] = [];
    const visited = new Set<string>([item.id]);
    let currentUp: any = item;
    while (currentUp?.productionInItemId) {
      const parentId = currentUp.productionInItemId;
      if (visited.has(parentId) || chainList.length > 20) break;
      visited.add(parentId);
      const parent = await this.itemRepo.findOne({
        where: { id: parentId, companyId },
        relations: ['department', 'baseUom'],
      });
      if (!parent) break;
      chainList.unshift(parent);
      currentUp = parent;
    }

    chainList.push(item);

    let currentDown: any = item;
    while (currentDown) {
      const child = await this.itemRepo.findOne({
        where: { productionInItemId: currentDown.id, companyId, status: ItemStatus.ACTIVE },
        relations: ['department', 'baseUom'],
      });
      if (!child || visited.has(child.id) || chainList.length > 20) break;
      visited.add(child.id);
      chainList.push(child);
      currentDown = child;
    }

    return chainList.map((node, idx) => {
      const isRawStore =
        !node.productionInItemId || node.itemType === 'RAW_MATERIAL';
      let stageName = 'MANUFACTURING';
      if (isRawStore) {
        stageName = 'RAW MATERIAL / STORE';
      } else if (node.department?.name) {
        // Dynamic per-item department name — no hard-coded operation labels.
        stageName = node.department.name.toUpperCase();
      } else if (node.itemType === 'FINISHED_GOOD') {
        stageName = 'FINISHED GOODS / STORE';
      }

      return {
        stageOrder: idx + 1,
        stageName,
        itemId: node.id,
        itemCode: node.itemCode,
        itemName: node.name,
        itemType: node.itemType,
        departmentName: node.department?.name || null,
        wireSizeMm: node.wireSizeMm != null ? Number(node.wireSizeMm) : null,
        uom: node.baseUom?.code || null,
        isCurrent: node.id === item.id,
      };
    });
  }

  async getInventorySummary(
    companyId: string,
    filters?: { warehouseId?: string; divisionId?: string; sectionId?: string; departmentId?: string; allowedDivisionIds?: string[] },
  ) {
    const whQb = this.warehouseRepo
      .createQueryBuilder('w')
      .where('w.company_id = :companyId', { companyId })
      .andWhere('w.is_active = true');

    if (filters?.warehouseId) whQb.andWhere('w.id = :warehouseId', { warehouseId: filters.warehouseId });
    if (filters?.divisionId) whQb.andWhere('w.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(whQb, 'w.divisionId', filters?.allowedDivisionIds);

    whQb.orderBy('w.warehouse_code', 'ASC');
    const allWarehouses = await whQb.getMany();

    const warehousesMap = new Map<string, {
      warehouseId: string;
      warehouseCode: string;
      warehouseName: string;
      totalItems: number;
      totalOnHand: number;
      totalReserved: number;
      totalAvailable: number;
      onHandByUnit: Map<string, number>;
    }>();

    for (const w of allWarehouses) {
      warehousesMap.set(w.id, {
        warehouseId: w.id,
        warehouseCode: w.warehouseCode || '',
        warehouseName: w.name || '',
        totalItems: 0,
        totalOnHand: 0,
        totalReserved: 0,
        totalAvailable: 0,
        onHandByUnit: new Map(),
      });
    }

    const warehouseStockQb = this.inventoryBalanceRepo
      .createQueryBuilder('ib')
      .innerJoinAndSelect('ib.warehouse', 'warehouse')
      .innerJoinAndSelect('ib.item', 'item')
      .innerJoinAndSelect('ib.uom', 'uom')
      .where('ib."company_id" = :companyId', { companyId })
      .andWhere('warehouse.is_active = true')
      .andWhere('ib.status = :status', { status: 'ACTIVE' });

    if (filters?.warehouseId) warehouseStockQb.andWhere('ib.warehouse_id = :warehouseId', { warehouseId: filters.warehouseId });
    if (filters?.divisionId) warehouseStockQb.andWhere('warehouse.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(warehouseStockQb, 'warehouse.divisionId', filters?.allowedDivisionIds);

    const warehouseStock = await warehouseStockQb.getMany();

    for (const bal of warehouseStock) {
      const whId = bal.warehouseId;
      if (!warehousesMap.has(whId)) {
        warehousesMap.set(whId, {
          warehouseId: whId,
          warehouseCode: (bal.warehouse as any)?.warehouseCode ?? '',
          warehouseName: (bal.warehouse as any)?.name ?? '',
          totalItems: 0,
          totalOnHand: 0,
          totalReserved: 0,
          totalAvailable: 0,
          onHandByUnit: new Map(),
        });
      }
      const wh = warehousesMap.get(whId)!;
      const stock = normalizeDashboardQty(Number(bal.onHand), bal.uom?.code);
      wh.onHandByUnit.set(stock.unit, (wh.onHandByUnit.get(stock.unit) || 0) + stock.quantity);
      wh.totalItems += 1;
      wh.totalOnHand += Number(bal.onHand);
      wh.totalReserved += Number(bal.reserved);
      wh.totalAvailable += Number(bal.available);
    }

    const recentTransactionsQb = this.stockLedgerRepo
      .createQueryBuilder('sl')
      .leftJoinAndSelect('sl.item', 'item')
      .leftJoinAndSelect('sl.warehouse', 'warehouse')
      .leftJoinAndSelect('sl.uom', 'uom')
      .where('sl."company_id" = :companyId', { companyId })
      .orderBy('sl.created_at', 'DESC')
      .limit(10);

    if (filters?.warehouseId) recentTransactionsQb.andWhere('sl.warehouse_id = :warehouseId', { warehouseId: filters.warehouseId });
    if (filters?.divisionId) {
      recentTransactionsQb.andWhere('(warehouse.division_id = :divisionId OR item.division_id = :divisionId)', { divisionId: filters.divisionId });
    }
    applyDivisionScopeFilter(recentTransactionsQb, 'warehouse.divisionId', filters?.allowedDivisionIds);
    // Aggregate before combining with balances so batches never multiply a PO line.
    const remaining = 'SUM(GREATEST(line.quantity - COALESCE(line.received_quantity, 0), 0))';
    const openOrders = this.poLineRepo.createQueryBuilder('line')
      .innerJoin('line.po', 'po')
      .innerJoin('line.item', 'item')
      .innerJoin('line.uom', 'orderedUnit')
      .innerJoin('item.baseUom', 'stockUnit')
      .where('po.company_id = :companyId', { companyId })
      .andWhere('po.is_active = true AND line.is_active = true')
      .andWhere('po.status IN (:...statuses)', { statuses: ['APPROVED', 'PARTIALLY_RECEIVED'] })
      .select('line.item_id', 'itemId')
      .addSelect('orderedUnit.code', 'orderedUnit')
      .addSelect('stockUnit.code', 'stockUnit')
      .addSelect('SUM(line.quantity)', 'ordered')
      .addSelect(remaining, 'remaining')
      .groupBy('po.id, line.item_id, orderedUnit.code, stockUnit.code')
      .having(remaining + ' > 0');
    if (filters?.divisionId) openOrders.andWhere('po.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(openOrders, 'po.divisionId', filters?.allowedDivisionIds);
    const [recentTransactions, orderRows] = await Promise.all([
      recentTransactionsQb.getMany(),
      openOrders.getRawMany<{
        itemId: string; orderedUnit: string; stockUnit: string; ordered: string; remaining: string;
      }>(),
    ]);
    const orders = new Map<string, OpenPoBalance | null>();
    for (const line of orderRows) {
      const from = normalizeExecutiveUom(line.orderedUnit);
      const to = normalizeExecutiveUom(line.stockUnit);
      if (from.unit !== to.unit) {
        orders.set(line.itemId, null);
        continue;
      }
      if (orders.get(line.itemId) === null) continue;
      const total = orders.get(line.itemId) ?? { ordered: 0, remaining: 0 };
      total.ordered += Number(line.ordered) * from.factor / to.factor;
      total.remaining += Number(line.remaining) * from.factor / to.factor;
      orders.set(line.itemId, total);
    }

    return {
      warehouses: [...warehousesMap.values()].filter(wh => !isMainStore(wh.warehouseName)).map(wh => ({
        ...wh,
        totalOnHand: Math.round(wh.totalOnHand * 100) / 100,
        totalReserved: Math.round(wh.totalReserved * 100) / 100,
        totalAvailable: Math.round(wh.totalAvailable * 100) / 100,
        onHandByUnit: Array.from(wh.onHandByUnit, ([unit, quantity]) => ({ unit, quantity: Math.round(quantity * 100) / 100 }))
          .filter((u) => u.quantity !== 0)
          .sort((a, b) => a.unit.localeCompare(b.unit)),
      })),
      ...inventoryCardRows(warehouseStock, orders),
      recentTransactions: recentTransactions.map(t => ({
        id: t.id,
        transactionType: t.transactionType,
        itemCode: (t.item as any)?.itemCode ?? '',
        itemName: (t.item as any)?.name ?? '',
        warehouseCode: (t.warehouse as any)?.warehouseCode ?? '',
        quantity: Number(t.quantity),
        uom: t.uom?.code ?? null,
        direction: t.direction,
        createdAt: t.createdAt,
      })),
    };
  }

  async getPurchaseOrderSummary(companyId: string, filters?: DashboardOrderFilters) {
    // Open purchase orders only (not fully received / closed / cancelled),
    // most urgent first: earliest expected delivery, then newest.
    const ordersQb = this.purchaseOrderRepo
      .createQueryBuilder('po')
      .leftJoinAndSelect('po.supplier', 'supplier')
      .where('po."company_id" = :companyId', { companyId })
      .andWhere('UPPER(po.status::text) NOT IN (:...closedPoStatuses)', { closedPoStatuses: CLOSED_PO_STATUSES });
    if (filters?.divisionId) ordersQb.andWhere('po.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(ordersQb, 'po.divisionId', filters?.allowedDivisionIds);
    const orders = await ordersQb
      .orderBy('po.expected_delivery_date', 'ASC', 'NULLS LAST')
      .addOrderBy('po.created_at', 'DESC')
      .limit(20)
      .getMany();

    const statusQb = this.purchaseOrderRepo
      .createQueryBuilder('po')
      .select('po.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .addSelect('SUM(po.total_amount)', 'totalValue')
      .where('po."company_id" = :companyId', { companyId });
    if (filters?.divisionId) statusQb.andWhere('po.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(statusQb, 'po.divisionId', filters?.allowedDivisionIds);
    // Fetch lines only after limiting the scoped orders, so a long PO cannot truncate the list.
    const [statusCounts, lines] = await Promise.all([
      statusQb.groupBy('po.status').getRawMany(),
      orders.length ? this.poLineRepo.createQueryBuilder('line')
        .leftJoin('line.item', 'item')
        .leftJoin('line.uom', 'uom')
        .select(['line.id', 'line.poId', 'line.lineNumber', 'line.quantity', 'line.receivedQuantity',
          'line.unitPrice', 'line.totalPrice', 'item.id', 'item.name', 'item.itemCode', 'uom.id', 'uom.code'])
        .where('line.poId IN (:...ids)', { ids: orders.map(po => po.id) })
        .orderBy('line.lineNumber', 'ASC')
        .getMany() : [],
    ]);
    const linesByOrder = new Map<string, PurchaseOrderLine[]>();
    for (const line of lines) {
      const group = linesByOrder.get(line.poId) ?? [];
      group.push(line);
      linesByOrder.set(line.poId, group);
    }

    const today = localToday();
    const dateOnly = (v: unknown): string | null => {
      if (!v) return null;
      if (v instanceof Date) {
        return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
      }
      return String(v).slice(0, 10);
    };

    return {
      recentOrders: orders.map(po => {
        const expected = dateOnly(po.expectedDeliveryDate);
        return {
          id: po.id,
          poCode: po.poCode,
          divisionId: po.divisionId,
          items: (linesByOrder.get(po.id) ?? []).map(line => ({
            id: line.id,
            itemCode: line.item?.itemCode,
            itemName: line.item?.name,
            unit: line.uom?.code,
            ordered: Number(line.quantity),
            received: Number(line.receivedQuantity),
            rate: Number(line.unitPrice),
            amount: line.totalPrice == null ? null : Number(line.totalPrice),
          })),
          supplierName: (po.supplier as any)?.name ?? '',
          orderDate: dateOnly(po.orderDate),
          expectedDeliveryDate: expected,
          totalAmount: Number(po.totalAmount),
          status: po.status,
          currencyCode: po.currencyCode,
          // Open (the query excludes finished POs) and past its expected delivery date.
          isOverdue: Boolean(expected && expected < today),
        };
      }),
      statusBreakdown: statusCounts.map(s => ({
        status: s.status,
        count: parseInt(s.count, 10),
        totalValue: Math.round(Number(s.totalValue) * 100) / 100,
      })),
    };
  }

  async getSalesOrderSummary(companyId: string, filters?: DashboardOrderFilters & Pick<DashboardFilters, 'dateFrom' | 'dateTo'>) {
    const period = filters?.dateFrom && filters.dateTo
      ? { dateFrom: filters.dateFrom, dateTo: filters.dateTo } : null;
    const bookedInPeriod = `COALESCE(so.order_date, so.created_at::date) BETWEEN :dateFrom AND :dateTo
      AND UPPER(COALESCE(so.status, '')) <> 'CANCELLED'`;
    const ordersQb = this.salesOrderRepo
      .createQueryBuilder('so')
      .leftJoinAndSelect('so.customer', 'customer')
      .leftJoinAndSelect('so.items', 'items')
      .leftJoinAndSelect('items.item', 'item')
      .leftJoinAndSelect('items.uom', 'uom')
      .where('so."company_id" = :companyId', { companyId });
    if (period) ordersQb.andWhere(bookedInPeriod, period);
    if (filters?.divisionId) ordersQb.andWhere('so.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(ordersQb, 'so.divisionId', filters?.allowedDivisionIds);
    const orders = await ordersQb
      // Sorting by a joined line column here would make take() count lines, not
      // orders. Lines are sorted when the orders are mapped below.
      .orderBy('so.createdAt', 'DESC')
      .take(60)
      .getMany();

    const soStatusQb = this.salesOrderRepo
      .createQueryBuilder('so')
      .select('so.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .addSelect('SUM(so.total_amount)', 'totalValue')
      .where('so."company_id" = :companyId', { companyId });
    if (period) soStatusQb.andWhere(bookedInPeriod, period);
    if (filters?.divisionId) soStatusQb.andWhere('so.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(soStatusQb, 'so.divisionId', filters?.allowedDivisionIds);
    const statusCounts = await soStatusQb.groupBy('so.status').getRawMany();

    // Same division rules for the raw GRS totals below ($5 = division, $6 = scope).
    const scope = filters?.allowedDivisionIds;
    const scopeIds = Array.isArray(scope) ? scope : null;

    const now = new Date();
    const thisMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
      .toISOString()
      .slice(0, 10);
    const nextMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
      .toISOString()
      .slice(0, 10);
    const lastMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
      .toISOString()
      .slice(0, 10);

    // Mirrors normalizeDashboardQty: piece units fold into GRS, metres and
    // kilograms keep their own row, so no total adds GRS to M.
    const uomExpr = `UPPER(TRIM(COALESCE(NULLIF(TRIM(u.code), ''), 'GRS')))`;
    const unitExpr = `
      CASE
        WHEN ${uomExpr} IN ('GRS', 'GROSS', 'PCS', 'PC', 'EA', 'DOZ', 'DZ', 'PAIR', 'PRS') THEN 'GRS'
        WHEN ${uomExpr} IN ('M', 'MTR', 'MTRS', 'METER', 'METERS', 'METRE', 'METRES', 'KM') THEN 'M'
        WHEN ${uomExpr} IN ('KG', 'KGS', 'KGM', 'KILOGRAM', 'KILOGRAMS') THEN 'KG'
        ELSE ${uomExpr}
      END
    `;
    const qtyExpr = (col: string) => `
      CASE
        WHEN ${uomExpr} IN ('PCS', 'PC', 'EA') THEN COALESCE(${col}, 0) / 144.0
        WHEN ${uomExpr} IN ('DOZ', 'DZ') THEN COALESCE(${col}, 0) / 12.0
        WHEN ${uomExpr} IN ('PAIR', 'PRS') THEN COALESCE(${col}, 0) / 72.0
        WHEN ${uomExpr} = 'KM' THEN COALESCE(${col}, 0) * 1000.0
        ELSE COALESCE(${col}, 0)
      END
    `;

    const summaryAggRows = await this.salesOrderRepo.manager.query(
      `
      SELECT
        unit_row.unit AS unit,
        GROUPING(unit_row.unit) AS is_total,
        COUNT(soi.id) AS line_count,
        COALESCE(SUM(CASE WHEN UPPER(COALESCE(so.status, '')) != 'CANCELLED' THEN ${qtyExpr('soi.quantity')} ELSE 0 END), 0) AS total_ordered_grs,
        COALESCE(SUM(CASE WHEN UPPER(COALESCE(so.status, '')) != 'CANCELLED' THEN ${qtyExpr('soi.shipped_quantity')} ELSE 0 END), 0) AS total_dispatched_grs,
        COUNT(DISTINCT CASE WHEN UPPER(COALESCE(so.status, '')) != 'CANCELLED' AND COALESCE(so.order_date, so.created_at::date) >= $2::date AND COALESCE(so.order_date, so.created_at::date) < $3::date THEN so.id END) AS this_month_count,
        COALESCE(SUM(CASE WHEN UPPER(COALESCE(so.status, '')) != 'CANCELLED' AND COALESCE(so.order_date, so.created_at::date) >= $2::date AND COALESCE(so.order_date, so.created_at::date) < $3::date THEN ${qtyExpr('soi.quantity')} ELSE 0 END), 0) AS this_month_grs,
        COUNT(DISTINCT CASE WHEN UPPER(COALESCE(so.status, '')) != 'CANCELLED' AND COALESCE(so.order_date, so.created_at::date) >= $4::date AND COALESCE(so.order_date, so.created_at::date) < $2::date THEN so.id END) AS last_month_count,
        COALESCE(SUM(CASE WHEN UPPER(COALESCE(so.status, '')) != 'CANCELLED' AND COALESCE(so.order_date, so.created_at::date) >= $4::date AND COALESCE(so.order_date, so.created_at::date) < $2::date THEN ${qtyExpr('soi.quantity')} ELSE 0 END), 0) AS last_month_grs
      FROM erp_sales.sales_orders so
      LEFT JOIN erp_sales.sales_order_items soi ON soi.sales_order_id = so.id
      LEFT JOIN public.uoms u ON u.id = soi.uom_id
      CROSS JOIN LATERAL (SELECT ${unitExpr} AS unit) unit_row
      WHERE so.company_id = $1 AND so.deleted_at IS NULL
        AND ($5::uuid IS NULL OR so.division_id = $5::uuid)
        AND ($6::uuid[] IS NULL OR so.division_id = ANY($6::uuid[]))
        AND ($7::date IS NULL OR (COALESCE(so.order_date, so.created_at::date) BETWEEN $7::date AND $8::date
          AND UPPER(COALESCE(so.status, '')) <> 'CANCELLED'))
      GROUP BY GROUPING SETS ((unit_row.unit), ())
      `,
      [companyId, thisMonthStart, nextMonthStart, lastMonthStart, filters?.divisionId || null, scopeIds,
        period?.dateFrom ?? null, period?.dateTo ?? null],
    );

    const round2 = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;
    const aggRows: any[] = summaryAggRows ?? [];
    // Order counts come from the grand total row: an order can hold two units.
    const totalRow = aggRows.find((r) => Number(r.is_total) === 1) ?? aggRows[0] ?? {};
    const unitRows = aggRows.filter((r) => Number(r.is_total) !== 1 && Number(r.line_count) > 0);
    const mainUnit = dominantUnit(new Map(unitRows.map((r) => [String(r.unit), Number(r.line_count)])));
    const byUnit = unitRows
      .map((r) => {
        const ordered = round2(r.total_ordered_grs);
        const dispatched = round2(r.total_dispatched_grs);
        return {
          unit: String(r.unit),
          ordered,
          dispatched,
          balance: Math.max(0, round2(ordered - dispatched)),
          thisMonth: round2(r.this_month_grs),
          lastMonth: round2(r.last_month_grs),
        };
      })
      .sort((x, y) => Number(y.unit === mainUnit) - Number(x.unit === mainUnit) || x.unit.localeCompare(y.unit));
    const main = byUnit[0];

    return {
      // The `*Grs` names are kept for existing consumers. They hold `unit`:
      // GRS for Spoke, M for Control Cable.
      summary: {
        unit: mainUnit,
        byUnit,
        totalOrderedGrs: main?.ordered ?? 0,
        totalDispatchedGrs: main?.dispatched ?? 0,
        totalBalanceGrs: main?.balance ?? 0,
        thisMonthCount: parseInt(totalRow.this_month_count || '0', 10),
        thisMonthGrs: main?.thisMonth ?? 0,
        lastMonthCount: parseInt(totalRow.last_month_count || '0', 10),
        lastMonthGrs: main?.lastMonth ?? 0,
      },
      recentOrders: orders.map(so => {
        const mappedItems = (so.items ?? [])
          .slice()
          .sort((a, b) => (a.lineNumber ?? 0) - (b.lineNumber ?? 0))
          .map(li => {
            const uomCode = li.uom?.code ?? 'GRS';
            const orderedLine = normalizeDashboardQty(li.quantity, uomCode);
            const unit = orderedLine.unit;
            const orderedGrs = round2(orderedLine.quantity);
            const dispatchedGrs = round2(normalizeDashboardQty(li.shippedQuantity, uomCode).quantity);
            const balanceGrs = Math.max(0, Math.round((orderedGrs - dispatchedGrs) * 100) / 100);
            const completionPct =
              orderedGrs > 0 ? Math.min(100, Math.round((dispatchedGrs / orderedGrs) * 100)) : 0;
            const itemCompleted = orderedGrs > 0 && balanceGrs <= 0.01;
            return {
              id: li.id,
              lineNumber: li.lineNumber ?? 0,
              itemCode: li.item?.itemCode ?? '',
              itemName: li.item?.name ?? li.description ?? 'Item',
              uomCode,
              unit,
              orderedGrs,
              dispatchedGrs,
              balanceGrs,
              completionPct,
              status: itemCompleted ? 'Completed' : li.status || 'Pending',
            };
          });

        const lineCounts = new Map<string, number>();
        mappedItems.forEach((x) => lineCounts.set(x.unit, (lineCounts.get(x.unit) || 0) + 1));
        const orderUnit = dominantUnit(lineCounts) ?? 'GRS';
        const mainItems = mappedItems.filter((x) => x.unit === orderUnit);
        const hasOtherUnits = mainItems.length < mappedItems.length;
        const orderedGrs = round2(mainItems.reduce((acc, x) => acc + x.orderedGrs, 0));
        const dispatchedGrs = round2(mainItems.reduce((acc, x) => acc + x.dispatchedGrs, 0));
        const balanceGrs = Math.max(0, Math.round((orderedGrs - dispatchedGrs) * 100) / 100);
        const completionPct =
          orderedGrs > 0 ? Math.min(100, Math.round((dispatchedGrs / orderedGrs) * 100)) : 0;
        const isCompleted =
          (orderedGrs > 0 && mappedItems.every((x) => x.balanceGrs <= 0.01)) ||
          ['DELIVERED', 'COMPLETED', 'CLOSED'].includes((so.status || '').toUpperCase());

        return {
          id: so.id,
          orderNumber: so.orderNumber,
          customerName: (so.customer as any)?.companyName ?? (so.customer as any)?.customerName ?? '',
          orderDate: so.orderDate,
          deliveryDate: so.deliveryDate,
          totalAmount: Number(so.totalAmount),
          status: so.status,
          currency: so.currency,
          partsCount: mappedItems.length,
          unit: orderUnit,
          hasOtherUnits,
          orderedGrs,
          dispatchedGrs,
          balanceGrs,
          completionPct,
          isCompleted,
          items: mappedItems,
        };
      }),
      statusBreakdown: statusCounts.map(s => ({
        status: s.status,
        count: parseInt(s.count, 10),
        totalValue: Math.round(Number(s.totalValue) * 100) / 100,
      })),
    };
  }

  async getSalesTopCustomersAndLoad(
    companyId: string,
    filters?: DashboardFilters,
  ): Promise<DashboardTopCustomersResponse> {
    if (Array.isArray(filters?.allowedDivisionIds) && filters.allowedDivisionIds.length === 0) {
      return buildDashboardOrderLoadAndTopCustomers({
        orderRows: [],
        deliveryRows: [],
        dateFrom: filters?.dateFrom,
        dateTo: filters?.dateTo,
        divisionId: filters?.divisionId,
        allowedDivisionIds: filters?.allowedDivisionIds,
      });
    }

    const manager = this.salesOrderRepo.manager;
    const [orderRows, deliveryRows]: [DashboardSalesOrderRow[], DashboardSalesDeliveryRow[]] = await Promise.all([
      manager.query(
        `
        SELECT
          so.id AS order_id,
          so.order_number,
          so.customer_id,
          COALESCE(sc.customer_code, '') AS customer_code,
          COALESCE(TRIM(sc.company_name), '') AS customer_name,
          so.division_id,
          TO_CHAR(COALESCE(so.order_date, so.created_at::date), 'YYYY-MM-DD') AS order_date,
          COALESCE(so.status, 'Draft') AS order_status,
          soi.id AS order_item_id,
          soi.item_id,
          COALESCE(u.code, su.code, bu.code, 'GRS') AS uom_code,
          COALESCE(soi.quantity, 0)::float AS ordered_qty,
          COALESCE(soi.shipped_quantity, 0)::float AS soi_shipped_qty
        FROM erp_sales.sales_orders so
        LEFT JOIN erp_sales.sales_order_items soi ON soi.sales_order_id = so.id
        LEFT JOIN erp_sales.customers sc ON sc.id = so.customer_id
        LEFT JOIN public.uoms u ON u.id = soi.uom_id
        LEFT JOIN public.items itm ON itm.id = soi.item_id
        LEFT JOIN public.uoms su ON su.id = itm.sales_uom_id
        LEFT JOIN public.uoms bu ON bu.id = itm.base_uom_id
        WHERE so.company_id = $1
          AND so.deleted_at IS NULL
          AND UPPER(COALESCE(so.status, '')) NOT IN ('DRAFT', 'CANCELLED', 'VOID')
        `,
        [companyId],
      ),
      manager.query(
        `
        SELECT
          sd.id AS delivery_id,
          sd.delivery_number,
          TO_CHAR(COALESCE(sd.delivery_date, sd.created_at::date), 'YYYY-MM-DD') AS delivery_date,
          COALESCE(sd.status, '') AS delivery_status,
          sd.customer_id,
          COALESCE(sc.customer_code, '') AS customer_code,
          COALESCE(TRIM(sc.company_name), '') AS customer_name,
          sd.sales_order_id AS hdr_order_id,
          hso.order_number AS hdr_soc_number,
          hso.division_id AS hdr_division_id,
          sdl.item_id,
          i.division_id AS item_division_id,
          COALESCE(u.code, su.code, bu.code, 'GRS') AS uom_code,
          COALESCE(sdl.quantity, 0)::float AS line_qty,
          sdl.description AS line_description,
          i.packaging_size::float AS packaging_size,
          i.packaging_unit
        FROM erp_sales.sales_delivery_lines sdl
        INNER JOIN erp_sales.sales_deliveries sd ON sd.id = sdl.delivery_id
        LEFT JOIN erp_sales.customers sc ON sc.id = sd.customer_id
        LEFT JOIN erp_sales.sales_orders hso ON hso.id = sd.sales_order_id AND hso.deleted_at IS NULL
        LEFT JOIN public.items i ON i.id = sdl.item_id
        LEFT JOIN public.uoms u ON u.id = sdl.uom_id
        LEFT JOIN public.uoms su ON su.id = i.sales_uom_id
        LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
        WHERE sd.company_id = $1
          AND sd.deleted_at IS NULL
          AND UPPER(COALESCE(sd.status, '')) IN ('CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED')
        `,
        [companyId],
      ),
    ]);

    return buildDashboardOrderLoadAndTopCustomers({
      orderRows,
      deliveryRows,
      dateFrom: filters?.dateFrom,
      dateTo: filters?.dateTo,
      divisionId: filters?.divisionId,
      allowedDivisionIds: filters?.allowedDivisionIds,
    });
  }

  async getDashboardSchedule(companyId: string, filters?: DashboardFilters) {
    const ordersQb = this.salesOrderRepo
      .createQueryBuilder('so')
      .leftJoinAndSelect('so.customer', 'customer')
      .where('so.company_id = :companyId', { companyId })
      .andWhere("UPPER(COALESCE(so.status, '')) NOT IN ('CANCELLED', 'CLOSED', 'VOID', 'DELIVERED', 'COMPLETED')")
      .orderBy('so.delivery_date', 'ASC')
      .addOrderBy('so.created_at', 'DESC')
      .limit(10);
    if (filters?.divisionId) ordersQb.andWhere('so.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(ordersQb, 'so.divisionId', filters?.allowedDivisionIds);
    const orders = await ordersQb.getMany();

    const todayStr = localToday();
    return orders.map((o) => {
      const status = String(o.status ?? '').toUpperCase();
      const isToday = o.deliveryDate === todayStr;
      return {
        id: o.id,
        type: 'DISPATCH',
        title: o.customer?.companyName || 'Customer not set',
        subtitle: `${o.orderNumber} · ${Number(o.totalAmount || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${o.currency || 'PKR'}`,
        time: isToday ? 'Today · Delivery' : o.deliveryDate ? `Due: ${o.deliveryDate}` : 'Scheduled',
        deliveryDate: o.deliveryDate,
        status: status === 'CONFIRMED' ? 'Confirmed' : status === 'DRAFT' ? 'Pending' : status === 'PROCESSING' ? 'Processing' : 'Booked',
      };
    });
  }

  async getCalendarActivity(companyId: string, year: number, month: number, filters?: DashboardFilters) {
    const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    const endDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;

    const qb = this.entryRepo
      .createQueryBuilder('pe')
      .innerJoin(Department, 'depTrend', "depTrend.id = pe.department_id AND depTrend.is_active = true AND depTrend.status = 'ACTIVE'")
      .select("TO_CHAR(pe.entry_date, 'YYYY-MM-DD')", 'date')
      .addSelect('COUNT(*)', 'count')
      .addSelect('COALESCE(SUM(pe.actual_quantity), 0)', 'totalActual')
      .where('pe.company_id = :companyId', { companyId })
      .andWhere('pe.is_active = true')
      .andWhere('pe.entry_date >= :startDate', { startDate })
      .andWhere('pe.entry_date < :endDate', { endDate })
      .groupBy('pe.entry_date')
      .orderBy('pe.entry_date', 'ASC');

    if (filters?.departmentId) qb.andWhere('pe.department_id = :departmentId', { departmentId: filters.departmentId });
    if (filters?.divisionId) {
      qb.innerJoin(Department, 'dDiv', 'dDiv.id = pe.department_id')
        .andWhere('dDiv.division_id = :divisionId', { divisionId: filters.divisionId });
    }
    applyDivisionScopeFilter(qb, 'pe.divisionId', filters?.allowedDivisionIds);

    const rows = await qb.getRawMany<{ date: string; count: string; totalActual: string }>();
    return rows.map(r => ({
      date: r.date,
      count: parseInt(r.count, 10),
      totalActual: Number(r.totalActual),
    }));
  }

  async getAlerts(companyId: string, filters?: DashboardFilters) {
    const alerts: Array<{
      type: string;
      severity: 'warning' | 'error' | 'info';
      title: string;
      description: string;
      link?: string;
      count?: number;
    }> = [];

    // ── LOW STOCK ──
    const lowStockQb = this.inventoryBalanceRepo
      .createQueryBuilder('ib')
      .innerJoin(Item, 'i', 'i.id = ib."item_id"')
      .where('ib."company_id" = :companyId', { companyId })
      .andWhere('ib.status = :status', { status: 'ACTIVE' })
      .andWhere('i.is_active = true AND i.status = :itemStatus', { itemStatus: ItemStatus.ACTIVE })
      .andWhere('i."minimum_stock_level" IS NOT NULL')
      .andWhere('ib.on_hand <= i."minimum_stock_level"')
      .select('i.id', 'itemId')
      .addSelect('i.item_code', 'itemCode')
      .addSelect('i.name', 'itemName')
      .addSelect('SUM(ib.on_hand)', 'onHand')
      .addSelect('i."minimum_stock_level"', 'minStock')
      .addSelect('i.priority_tier', 'priorityTier')
      .groupBy('i.id')
      .addGroupBy('i.priority_tier')
      .addGroupBy('i.item_code')
      .addGroupBy('i.name')
      .addGroupBy('i."minimum_stock_level"');
    if (filters?.divisionId) lowStockQb.andWhere('i."division_id" = :divisionId', { divisionId: filters.divisionId });
    if (filters?.departmentId) lowStockQb.andWhere('i."department_id" = :departmentId', { departmentId: filters.departmentId });
    applyDivisionScopeFilter(lowStockQb, 'i.divisionId', filters?.allowedDivisionIds);
    const lowStockItems = await lowStockQb.getRawMany();

    const describeLowStock = (rows: any[]) => rows.slice(0, 3)
      .map(ls => `${ls.itemCode}: ${Math.round(Number(ls.onHand) * 100) / 100} of ${Number(ls.minStock)} minimum`)
      .join('; ');
    // Critical items get their own alert, ahead of the rest, so the long tail cannot hide them.
    const criticalLowStock = lowStockItems.filter(ls => ls.priorityTier === ItemPriorityTier.HIGH_CRITICAL);
    const otherLowStock = lowStockItems.filter(ls => ls.priorityTier !== ItemPriorityTier.HIGH_CRITICAL);
    if (criticalLowStock.length > 0) {
      alerts.push({
        type: 'LOW_STOCK_CRITICAL',
        severity: 'error',
        title: `${criticalLowStock.length} High-Priority Critical Item(s) Below Minimum Stock`,
        description: describeLowStock(criticalLowStock),
        link: '/inventory',
        count: criticalLowStock.length,
      });
    }
    if (otherLowStock.length > 0) {
      alerts.push({
        type: 'LOW_STOCK',
        severity: otherLowStock.some(ls => Number(ls.onHand) === 0) ? 'error' : 'warning',
        title: `${otherLowStock.length} ${criticalLowStock.length > 0 ? 'Other ' : ''}Item(s) Below Minimum Stock`,
        description: describeLowStock(otherLowStock),
        link: '/inventory',
        count: otherLowStock.length,
      });
    }

    // ── MACHINE STATUS ISSUES ──
    const machineQb = this.machineRepo
      .createQueryBuilder('m')
      .where('m."company_id" = :companyId', { companyId })
      .andWhere('m.is_active = true')
      .andWhere('m.status != :status', { status: 'ACTIVE' })
      .andWhere('m.status != :inactiveStatus', { inactiveStatus: 'INACTIVE' });
    if (filters?.divisionId) machineQb.andWhere('m."division_id" = :divisionId', { divisionId: filters.divisionId });
    if (filters?.departmentId) machineQb.andWhere('m."department_id" = :departmentId', { departmentId: filters.departmentId });
    applyDivisionScopeFilter(machineQb, 'm.divisionId', filters?.allowedDivisionIds);
    const inactiveMachines = await machineQb.getMany();

    if (inactiveMachines.length > 0) {
      alerts.push({
        type: 'MACHINE_STATUS',
        severity: 'warning',
        title: `${inactiveMachines.length} Machine(s) Not Active`,
        description: inactiveMachines.slice(0, 3).map(m => `${m.machineCode} (${m.status})`).join(', '),
        link: '/production/machines',
        count: inactiveMachines.length,
      });
    }

    // ── EXPIRED TARGETS ──
    const expiredTargetsQb = this.machineTargetRepo
      .createQueryBuilder('mt')
      .where('mt."company_id" = :companyId', { companyId })
      .andWhere('mt.status = :status', { status: 'ACTIVE' })
      .andWhere('mt.effective_to < :today', { today: new Date().toISOString().slice(0, 10) });
    // MachineTarget has no division_id — inherit it from the target's machine.
    expiredTargetsQb.leftJoin(Machine, 'mtm', 'mtm.id = mt.machine_id');
    if (filters?.divisionId) expiredTargetsQb.andWhere('mtm.division_id = :divisionId', { divisionId: filters.divisionId });
    if (filters?.departmentId) expiredTargetsQb.andWhere('mt."department_id" = :departmentId', { departmentId: filters.departmentId });
    applyDivisionScopeFilter(expiredTargetsQb, 'mtm.divisionId', filters?.allowedDivisionIds);
    const expiredTargets = await expiredTargetsQb.getCount();

    if (expiredTargets > 0) {
      alerts.push({
        type: 'EXPIRED_TARGETS',
        severity: 'info',
        title: `${expiredTargets} Expired Machine Target(s)`,
        description: 'Active machine targets past their effective_to date. Review and update.',
        link: '/production/targets',
        count: expiredTargets,
      });
    }

    // ── OVERDUE POs ──
    const overduePOsQb = this.purchaseOrderRepo
      .createQueryBuilder('po')
      .where('po."company_id" = :companyId', { companyId })
      .andWhere('UPPER(po.status::text) NOT IN (:...closedPoStatuses)', { closedPoStatuses: CLOSED_PO_STATUSES })
      .andWhere('po."expected_delivery_date" < :today', { today: localToday() });
    if (filters?.divisionId) overduePOsQb.andWhere('po.division_id = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(overduePOsQb, 'po.divisionId', filters?.allowedDivisionIds);
    const overduePOs = await overduePOsQb.getCount();

    if (overduePOs > 0) {
      alerts.push({
        type: 'OVERDUE_PO',
        severity: 'warning',
        title: `${overduePOs} Overdue Purchase Order(s)`,
        description: 'Purchase orders past their expected delivery date.',
        link: '/procurement/orders',
        count: overduePOs,
      });
    }

    // ── MISSING ROUTES ──
    const mfgItemsQb = this.itemRepo
      .createQueryBuilder('i')
      .where('i."company_id" = :companyId', { companyId })
      .andWhere('i.status = :status', { status: 'ACTIVE' })
      .andWhere('i.is_manufacturable = true')
      .select(['i.id', 'i.itemCode', 'i.name']);
    if (filters?.divisionId) mfgItemsQb.andWhere('i."division_id" = :divisionId', { divisionId: filters.divisionId });
    applyDivisionScopeFilter(mfgItemsQb, 'i.divisionId', filters?.allowedDivisionIds);
    const mfgItems = await mfgItemsQb.getMany();

    const activeRoutings = await this.routingRepo
      .createQueryBuilder('r')
      .select('DISTINCT r.product_id', 'productId')
      .where('r.company_id = :companyId', { companyId })
      .andWhere('r.status = :status', { status: RoutingStatus.ACTIVE })
      .getRawMany();
    const routedProductIds = new Set(activeRoutings.map(r => r.productId));

    const missingRouteItems = mfgItems.filter(item => !routedProductIds.has(item.id));
    if (missingRouteItems.length > 0) {
      alerts.push({
        type: 'MISSING_ROUTE',
        severity: 'info',
        title: `${missingRouteItems.length} Manufacturable Item(s) Without Route`,
        description: missingRouteItems.slice(0, 3).map(i => `${i.itemCode}: ${i.name}`).join('; '),
        link: '/production/routings',
        count: missingRouteItems.length,
      });
    }

    // ── MISSING BARCODES ──
    const allItemsQb = this.itemRepo
      .createQueryBuilder('i')
      .where('i."company_id" = :companyId', { companyId })
      .andWhere('i.status = :status', { status: 'ACTIVE' })
      .select('i.id', 'id');
    applyDivisionScopeFilter(allItemsQb, 'i.divisionId', filters?.allowedDivisionIds);
    const allItems = await allItemsQb.getMany();

    const itemsWithBarcodes = await this.itemBarcodeRepo
      .createQueryBuilder('ib')
      .innerJoin(Item, 'i', 'i.id = ib.item_id')
      .select('DISTINCT ib.item_id', 'itemId')
      .where('i."company_id" = :companyId', { companyId })
      .getRawMany();
    const itemsWithBarcodeIds = new Set(itemsWithBarcodes.map(r => r.itemId));

    const missingBarcodeItems = allItems.filter(item => !itemsWithBarcodeIds.has(item.id));
    if (missingBarcodeItems.length > 0) {
      alerts.push({
        type: 'MISSING_BARCODE',
        severity: 'info',
        title: `${missingBarcodeItems.length} Item(s) Without Barcode`,
        description: 'Active items missing barcode labels.',
        link: '/master-data/items',
        count: missingBarcodeItems.length,
      });
    }

    alerts.sort((a, b) => {
      const sev = { error: 0, warning: 1, info: 2 };
      return (sev[a.severity] ?? 3) - (sev[b.severity] ?? 3);
    });

    return alerts;
  }

  async getRecentActivity(companyId: string, limit: number = 15) {
    let logs: ActivityLog[];
    try {
      logs = await this.activityLogRepo
        .createQueryBuilder('al')
        .orderBy('al.created_at', 'DESC')
        .limit(Math.min(limit, 50))
        .getMany();
    } catch {
      logs = [];
    }

    return logs.map(log => ({
      id: log.id,
      actorEmail: log.actorEmail ?? 'System',
      action: log.action,
      targetType: log.targetType,
      targetId: log.targetId,
      targetName: log.targetName,
      details: log.details,
      createdAt: log.createdAt,
    }));
  }

  async getDepartmentProductionLedger(
    companyId: string,
    filters: {
      departmentId?: string;
      divisionId?: string;
      dateFrom?: string;
      dateTo?: string;
      allowedDivisionIds?: string[];
    } = {},
  ) {
    const SPOKE_STAGES = [
      { key: 'rm-store', code: 'RM-STORE', name: 'Raw Material Stores (RM Wire Coil)', stageOrder: 1, prevCode: 'SUPPLIER-IN', prevName: 'Vendor / Mill Wire Coil Receipt', nextCode: 'SPD-DEPT001', nextName: 'Wire Straightening (Straightener)' },
      { key: 'straightener', code: 'SPD-DEPT001', name: 'Straightener', stageOrder: 2, prevCode: 'RM-STORE', prevName: 'Raw Material Stores (RM Wire Coil)', nextCode: 'SPD-DEPT002', nextName: 'Swaging / Spoke Heading (Dynamic Route)' },
      { key: 'swaging', code: 'SPD-DEPT002', name: 'Swagging', stageOrder: 3, prevCode: 'SPD-DEPT001', prevName: 'Straightener (Swaged Route Only)', nextCode: 'SPD-DEPT003', nextName: 'Spoke Heading' },
      { key: 'spoke', code: 'SPD-DEPT003', name: 'Spoke', stageOrder: 4, prevCode: 'SPD-DEPT002', prevName: 'Swaging + Direct Straightener Bypass', nextCode: 'SPD-DEPT006', nextName: 'Spoke Plating' },
      { key: 'plating', code: 'SPD-DEPT006', name: 'Spoke Plating', stageOrder: 5, prevCode: 'SPD-DEPT003', prevName: 'Spoke Heading', nextCode: 'SPD-DEPT008', nextName: 'Spoke Packing' },
      { key: 'packing', code: 'SPD-DEPT008', name: 'Spoke Packing', stageOrder: 6, prevCode: 'SPD-DEPT006', prevName: 'Spoke Plating', nextCode: 'FG-DISPATCH', nextName: 'Dispatch / FG Logistics' },
      { key: 'dispatch', code: 'FG-DISPATCH', name: 'Dispatch / FG Logistics', stageOrder: 7, prevCode: 'SPD-DEPT008', prevName: 'Spoke Packing', nextCode: 'CUSTOMER-GATE', nextName: 'Customer Gate / Sales Dispatch' },
    ];

    const CONTROL_CABLE_STAGES = [
      { key: 'rm-store-ccd', code: 'RM-STORE', name: 'Raw Material Stores (RM Wire Coil)', stageOrder: 1, prevCode: 'SUPPLIER-IN', prevName: 'Vendor / Wire Rod Receipt', nextCode: 'CCD-DEPT001', nextName: 'Flattening' },
      { key: 'flattening', code: 'CCD-DEPT001', name: 'Flattening', stageOrder: 2, prevCode: 'RM-STORE', prevName: 'Raw Material Stores (RM Wire Coil)', nextCode: 'CCD-DEPT002', nextName: 'Spiral' },
      { key: 'spiral', code: 'CCD-DEPT002', name: 'Spiral', stageOrder: 3, prevCode: 'CCD-DEPT001', prevName: 'Flattening', nextCode: 'CCD-DEPT003', nextName: 'PVC Coating' },
      { key: 'pvc', code: 'CCD-DEPT003', name: 'PVC Coating', stageOrder: 4, prevCode: 'CCD-DEPT002', prevName: 'Spiral', nextCode: 'CCD-DEPT004', nextName: 'Assembly' },
      { key: 'assembly', code: 'CCD-DEPT004', name: 'Assembly', stageOrder: 5, prevCode: 'CCD-DEPT003', prevName: 'PVC Coating', nextCode: 'CCD-DEPT005', nextName: 'Packing' },
      { key: 'packing', code: 'CCD-DEPT005', name: 'Packing', stageOrder: 6, prevCode: 'CCD-DEPT004', prevName: 'Assembly', nextCode: 'FG-DISPATCH', nextName: 'Dispatch / FG Logistics' },
      { key: 'dispatch-ccd', code: 'FG-DISPATCH', name: 'Dispatch / FG Logistics', stageOrder: 7, prevCode: 'CCD-DEPT005', prevName: 'Packing', nextCode: 'CUSTOMER-GATE', nextName: 'Customer Gate / Sales Dispatch' },
    ];

    // Load all active departments to build selector options
    const allDepts = await this.departmentRepo.find({
      where: { status: 'ACTIVE' as any, isActive: true },
      order: { name: 'ASC' },
    });

    const isAnchorCode = filters.departmentId === 'RM-STORE' || filters.departmentId === 'FG-DISPATCH';
    const isControlCableDiv = filters.divisionId === 'd1000000-0000-0000-0000-000000000002';
    const activeStageCatalog = isControlCableDiv ? CONTROL_CABLE_STAGES : SPOKE_STAGES;

    // Identify target department adhering to division filter (or virtual anchor node RM-STORE / FG-DISPATCH)
    let targetDept: { id: string; departmentCode: string; name: string; divisionId?: string } | undefined;
    if (isAnchorCode) {
      const anchorStage = activeStageCatalog.find(s => s.code === filters.departmentId)!;
      targetDept = {
        id: anchorStage.code,
        departmentCode: anchorStage.code,
        name: anchorStage.name,
        divisionId: filters.divisionId || 'd1000000-0000-0000-0000-000000000001',
      };
    } else {
      targetDept = allDepts.find(
        d => (d.id === filters.departmentId || d.departmentCode === filters.departmentId) && (!filters.divisionId || d.divisionId === filters.divisionId),
      );
      if (!targetDept) {
        targetDept = allDepts.find(d => d.id === filters.departmentId || d.departmentCode === filters.departmentId);
      }
      if (!targetDept) {
        if (filters.divisionId && filters.divisionId !== 'd1000000-0000-0000-0000-000000000001') {
          targetDept = allDepts.find(d => d.divisionId === filters.divisionId) || allDepts[0];
        } else {
          targetDept = allDepts.find(d => d.departmentCode === 'SPD-DEPT001') || allDepts.find(d => d.departmentCode === 'SPD-DEPT008') || allDepts[0];
        }
      }
    }

    const isCcd = isControlCableDiv
      || targetDept?.divisionId === 'd1000000-0000-0000-0000-000000000002'
      || (targetDept?.departmentCode && targetDept.departmentCode.startsWith('CCD'));

    const currentStageInfo =
      SPOKE_STAGES.find(s => s.code === targetDept?.departmentCode) ||
      CONTROL_CABLE_STAGES.find(s => s.code === targetDept?.departmentCode);
    const sourceDeptName = currentStageInfo ? currentStageInfo.prevName : 'Preceding Process / Stores';
    const targetDeptName = currentStageInfo ? currentStageInfo.nextName : 'Next Sequential Process / Warehouse';

    // Identify items that pass through Swaging vs items that bypass Swaging directly (Straightener -> Spoke Heading)
    const swagedUpstreamItemIds = new Set<string>();
    try {
      const swagingDept = allDepts.find(d => d.departmentCode === 'SPD-DEPT002');
      if (swagingDept) {
        const swagingItems = await this.itemRepo.find({
          where: { departmentId: swagingDept.id },
          select: ['id', 'productionInItemId', 'productionInItemId2', 'productionInItemId3'],
        });
        for (const si of swagingItems) {
          if (si.productionInItemId) swagedUpstreamItemIds.add(si.productionInItemId);
          if (si.productionInItemId2) swagedUpstreamItemIds.add(si.productionInItemId2);
          if (si.productionInItemId3) swagedUpstreamItemIds.add(si.productionInItemId3);
        }
      }
    } catch {
      // Fallback to item routeType / process inspection if query fails
    }

    // Query item-wise daily aggregates across active departments for dynamic multi-path routing
    const dailyQb = this.entryRepo
      .createQueryBuilder('pe')
      .innerJoin('pe.department', 'd', "d.is_active = true AND d.status = 'ACTIVE'")
      .leftJoin('pe.item', 'i')
      .leftJoin('pe.uom', 'u')
      .where('pe.company_id = :companyId', { companyId })
      .andWhere('pe.deleted_at IS NULL')
      .select("TO_CHAR(pe.entry_date, 'YYYY-MM-DD')", 'entryDate')
      .addSelect('d.department_code', 'departmentCode')
      .addSelect('u.code', 'uomCode')
      .addSelect('i.id', 'itemId')
      .addSelect('i.item_code', 'itemCode')
      .addSelect('i.name', 'itemName')
      .addSelect('i.route_type', 'routeType')
      .addSelect('i.process_1', 'process1')
      .addSelect('i.process_2', 'process2')
      .addSelect('i.process_3', 'process3')
      .addSelect('COALESCE(i.weight_per_piece, CASE WHEN i.pieces_per_kg > 0 THEN 1.0 / i.pieces_per_kg ELSE 0.008 END)', 'unitWeightKg')
      .addSelect('COALESCE(SUM(pe.actual_quantity), 0)', 'outQty')
      .addSelect('COALESCE(SUM(pe.scrap_quantity), 0)', 'scrapQty')
      .addSelect('COALESCE(SUM(pe.process_scrap_kg), 0)', 'processScrapKg')
      .addSelect('COUNT(pe.id)', 'entryCount')
      .addSelect('COALESCE(SUM(pe.overtime_hours), 0)', 'otHours')
      .groupBy("TO_CHAR(pe.entry_date, 'YYYY-MM-DD')")
      .addGroupBy('d.department_code')
      .addGroupBy('u.code')
      .addGroupBy('i.id')
      .addGroupBy('i.item_code')
      .addGroupBy('i.name')
      .addGroupBy('i.route_type')
      .addGroupBy('i.process_1')
      .addGroupBy('i.process_2')
      .addGroupBy('i.process_3')
      .addGroupBy('i.weight_per_piece')
      .addGroupBy('i.pieces_per_kg')
      .orderBy("TO_CHAR(pe.entry_date, 'YYYY-MM-DD')", 'ASC');

    const dailyItemRows = await dailyQb.getRawMany();

    // Helper: does a Straightener item require Swaging or bypass Swaging directly to Spoke Heading?
    const doesStraightenerItemRequireSwaging = (r: any): boolean => {
      const p2 = String(r.process2 || '').toLowerCase().trim();
      const p3 = String(r.process3 || '').toLowerCase().trim();
      const nameAndCode = `${r.itemCode || ''} ${r.itemName || ''}`.toLowerCase();
      // If item explicitly says Straight or process_2/process_3 is 'spoke' without swaging, it goes Direct to Spoke Heading
      if (p3 === 'spoke' || p2 === 'spoke' || nameAndCode.includes('straight')) {
        return false;
      }
      if (p3.includes('swag') || p2.includes('swag') || nameAndCode.includes('butted') || nameAndCode.includes('swag')) {
        return true;
      }
      if (r.itemId && swagedUpstreamItemIds.has(r.itemId)) return true;
      const rt = String(r.routeType || '').toUpperCase().trim();
      if (rt === 'DIRECT_SPOKE') return false;
      if (rt === 'STANDARD_SPD') return true;
      return false;
    };

    interface DailyStageBucket {
      outQty: number;
      outWeightKg: number;
      toSwagingQty: number;
      toSwagingKg: number;
      directToSpokeQty: number;
      directToSpokeKg: number;
      scrapQty: number;
      scrapWeightKg: number;
      partRejectPcs: number;
      partRejectKg: number;
      processScrapKg: number;
      entryCount: number;
      otHours: number;
    }

    const emptyBucket = (): DailyStageBucket => ({
      outQty: 0,
      outWeightKg: 0,
      toSwagingQty: 0,
      toSwagingKg: 0,
      directToSpokeQty: 0,
      directToSpokeKg: 0,
      scrapQty: 0,
      scrapWeightKg: 0,
      partRejectPcs: 0,
      partRejectKg: 0,
      processScrapKg: 0,
      entryCount: 0,
      otHours: 0,
    });

    const dailyByDate: Record<string, Record<string, DailyStageBucket>> = {};
    for (const r of dailyItemRows) {
      const dt = typeof r.entryDate === 'string' ? r.entryDate.slice(0, 10) : '';
      if (!dt) continue;
      if (!dailyByDate[dt]) dailyByDate[dt] = {};
      const deptCode = r.departmentCode || 'UNKNOWN';
      if (!dailyByDate[dt][deptCode]) dailyByDate[dt][deptCode] = emptyBucket();

      const uomCode = String(r.uomCode || '').toUpperCase().trim();
      const isWeightUom = uomCode === 'KG' || uomCode === 'KGS' || uomCode === 'KILOGRAM' || uomCode === 'KILOGRAMS';
      const unitWt = parseFloat(r.unitWeightKg) || 0.008;
      const rawOut = parseFloat(r.outQty) || 0;
      const outQty = isWeightUom ? (unitWt > 0 ? Math.round(rawOut / unitWt) : rawOut) : rawOut;
      const outWeightKg = isWeightUom ? rawOut : outQty * unitWt;

      // On Production EntryForm, pe.scrap_quantity is recorded in PIECES for piece-based items (Part Rejection),
      // and pe.process_scrap_kg is recorded in KG (Process Cutting Scrap).
      const rawScrap = parseFloat(r.scrapQty) || 0;
      const procScrapKg = parseFloat(r.processScrapKg) || 0;
      let calcScrapPcs = 0;
      let calcScrapKg = 0;
      let partRejPcs = 0;
      let partRejKg = 0;

      if (isWeightUom) {
        calcScrapKg = rawScrap + procScrapKg;
        calcScrapPcs = unitWt > 0 ? Math.round(calcScrapKg / unitWt) : 0;
        partRejKg = rawScrap;
        partRejPcs = unitWt > 0 ? Math.round(rawScrap / unitWt) : 0;
      } else {
        partRejPcs = rawScrap;
        partRejKg = Number((partRejPcs * unitWt).toFixed(4));
        calcScrapKg = Number((partRejKg + procScrapKg).toFixed(4));
        calcScrapPcs = partRejPcs;
      }

      const b = dailyByDate[dt][deptCode];
      b.outQty += outQty;
      b.outWeightKg += outWeightKg;
      b.scrapQty += calcScrapPcs;
      b.scrapWeightKg += calcScrapKg;
      b.partRejectPcs += partRejPcs;
      b.partRejectKg += partRejKg;
      b.processScrapKg += procScrapKg;
      b.entryCount += parseInt(r.entryCount, 10) || 0;
      b.otHours += parseFloat(r.otHours) || 0;

      if (deptCode === 'SPD-DEPT001') {
        if (doesStraightenerItemRequireSwaging(r)) {
          b.toSwagingQty += outQty;
          b.toSwagingKg += outWeightKg;
        } else {
          b.directToSpokeQty += outQty;
          b.directToSpokeKg += outWeightKg;
        }
      }
    }

    // Query discrete stock_ledger transfer / receipt / issue / dispatch vouchers
    const ledgerVouchersByDate: Record<string, {
      rmInPcs: number;
      rmInKg: number;
      rmOutPcs: number;
      rmOutKg: number;
      fgDispatchOutPcs: number;
      fgDispatchOutKg: number;
      deptInByCode: Record<string, { pcs: number; kg: number }>;
    }> = {};

    try {
      const slQb = this.stockLedgerRepo
        .createQueryBuilder('sl')
        .leftJoin(Warehouse, 'w', 'w.id = sl.warehouse_id')
        .leftJoin(Department, 'd', 'd.id = COALESCE(sl.department_id, w.department_id)')
        .leftJoin(Item, 'i', 'i.id = sl.item_id')
        .where('sl.company_id = :companyId', { companyId });

      if (isCcd) {
        slQb.andWhere(
          "(w.division_id = 'd1000000-0000-0000-0000-000000000002' OR d.division_id = 'd1000000-0000-0000-0000-000000000002' OR w.warehouse_code LIKE 'CCD%' OR w.warehouse_code = 'RM-001-CCD')"
        );
      } else {
        slQb.andWhere(
          "(w.division_id = 'd1000000-0000-0000-0000-000000000001' OR d.division_id = 'd1000000-0000-0000-0000-000000000001' OR w.warehouse_code LIKE 'SPI%' OR w.warehouse_code = 'RM-002-SPI' OR (w.warehouse_code NOT LIKE 'CCD%' AND w.warehouse_code != 'RM-001-CCD'))"
        );
      }

      const slRows = await slQb
        .select("TO_CHAR(sl.transaction_date, 'YYYY-MM-DD')", 'txDate')
        .addSelect('sl.direction', 'direction')
        .addSelect('sl.transaction_type', 'txType')
        .addSelect('w.warehouse_type', 'whType')
        .addSelect('w.warehouse_code', 'whCode')
        .addSelect('d.department_code', 'deptCode')
        .addSelect('COALESCE(i.weight_per_piece, CASE WHEN i.pieces_per_kg > 0 THEN 1.0 / i.pieces_per_kg ELSE 0.008 END)', 'unitWt')
        .addSelect('COALESCE(SUM(sl.quantity), 0)', 'qty')
        .groupBy("TO_CHAR(sl.transaction_date, 'YYYY-MM-DD')")
        .addGroupBy('sl.direction')
        .addGroupBy('sl.transaction_type')
        .addGroupBy('w.warehouse_type')
        .addGroupBy('w.warehouse_code')
        .addGroupBy('d.department_code')
        .addGroupBy('i.weight_per_piece')
        .addGroupBy('i.pieces_per_kg')
        .getRawMany();

      for (const s of slRows) {
        const dt = s.txDate;
        if (!dt) continue;
        if (!ledgerVouchersByDate[dt]) {
          ledgerVouchersByDate[dt] = {
            rmInPcs: 0,
            rmInKg: 0,
            rmOutPcs: 0,
            rmOutKg: 0,
            fgDispatchOutPcs: 0,
            fgDispatchOutKg: 0,
            deptInByCode: {},
          };
        }
        const v = ledgerVouchersByDate[dt];
        const qty = Math.abs(parseFloat(s.qty) || 0);
        const unitWt = parseFloat(s.unitWt) || 0.008;
        const dir = String(s.direction || '').toUpperCase();
        const whType = String(s.whType || '').toUpperCase();
        const whCode = String(s.whCode || '').toUpperCase();
        const txType = String(s.txType || '').toUpperCase();

        // Raw Material Store movements — scoped strictly to active division
        const isDivRmWh = isCcd
          ? (whCode === 'RM-001-CCD' || (whType === 'RAW_MATERIAL' && (whCode.includes('CCD') || !whCode.includes('SPI'))))
          : (whCode === 'RM-002-SPI' || (whType === 'RAW_MATERIAL' && !whCode.includes('CCD') && !whCode.includes('RM-001')));

        if (isDivRmWh) {
          // RM wire coil is typically tracked in KG or PCS; convert appropriately
          const kgVal = qty < 5000 ? qty : qty * unitWt;
          const pcsVal = qty < 5000 ? Math.round(qty / unitWt) : qty;
          if (dir === 'IN') {
            v.rmInPcs += pcsVal;
            v.rmInKg += kgVal;
          } else if (dir === 'OUT') {
            v.rmOutPcs += pcsVal;
            v.rmOutKg += kgVal;
          }
        }

        // Finished Goods / Dispatch movements — scoped strictly to active division
        const isDivFgWh = isCcd
          ? (whCode.includes('CCD') || whType === 'FINISHED_GOODS')
          : (!whCode.includes('CCD') && (whType === 'FINISHED_GOODS' || whCode.includes('FGDW') || whCode.includes('WH-00')));
        if (isDivFgWh && (whType === 'FINISHED_GOODS' || whCode.includes('FGDW') || whCode.includes('WH-00') || txType.includes('DISPATCH') || txType.includes('SALE'))) {
          if (dir === 'OUT') {
            v.fgDispatchOutPcs += qty;
            v.fgDispatchOutKg += qty * unitWt;
          }
        }

        // Department-specific discrete transfer-in vouchers
        if (s.deptCode && dir === 'IN' && (txType.includes('TRANSFER') || txType.includes('ISSUE'))) {
          if (!v.deptInByCode[s.deptCode]) {
            v.deptInByCode[s.deptCode] = { pcs: 0, kg: 0 };
          }
          v.deptInByCode[s.deptCode].pcs += qty;
          v.deptInByCode[s.deptCode].kg += qty * unitWt;
        }
      }
    } catch {
      // Proceed gracefully if stock_ledger table is empty
    }

    // Load individual production tickets for target department
    const ticketsByDate: Record<string, any[]> = {};
    if (!isAnchorCode && targetDept?.id) {
      const ticketsQb = this.entryRepo
        .createQueryBuilder('pe')
        .leftJoinAndSelect('pe.item', 'i')
        .leftJoinAndSelect('pe.shift', 's')
        .leftJoinAndSelect('pe.uom', 'u')
        .where('pe.company_id = :companyId', { companyId })
        .andWhere('pe.department_id = :deptId', { deptId: targetDept.id })
        .andWhere('pe.deleted_at IS NULL')
        .orderBy('pe.entry_date', 'ASC')
        .addOrderBy('pe.created_at', 'ASC');

      if (filters.dateFrom) {
        ticketsQb.andWhere('pe.entry_date >= :dateFrom', { dateFrom: filters.dateFrom });
      }
      if (filters.dateTo) {
        ticketsQb.andWhere('pe.entry_date <= :dateTo', { dateTo: filters.dateTo });
      }

      const tickets = await ticketsQb.getMany();
      const formatLocalYmd = (val: any): string => {
        if (!val) return '';
        if (typeof val === 'string') return val.slice(0, 10);
        if (val instanceof Date) {
          const y = val.getFullYear();
          const m = String(val.getMonth() + 1).padStart(2, '0');
          const d = String(val.getDate()).padStart(2, '0');
          return `${y}-${m}-${d}`;
        }
        return '';
      };
      for (const t of tickets) {
        const dt = formatLocalYmd(t.entryDate);
        if (!dt) continue;
        if (!ticketsByDate[dt]) ticketsByDate[dt] = [];
        const uomCode = String(t.uom?.code || '').toUpperCase().trim();
        const isWeightUom = uomCode === 'KG' || uomCode === 'KGS' || uomCode === 'KILOGRAM' || uomCode === 'KILOGRAMS';
        const unitWt = t.item?.weightPerPiece
          ? Number(t.item.weightPerPiece)
          : (t.item?.piecesPerKg && Number(t.item.piecesPerKg) > 0 ? 1.0 / Number(t.item.piecesPerKg) : 0.008);
        const rawAct = Number(t.actualQuantity) || 0;
        const actQty = isWeightUom ? (unitWt > 0 ? Math.round(rawAct / unitWt) : rawAct) : rawAct;
        const actWeightKg = isWeightUom ? rawAct : actQty * unitWt;

        const rawScrap = Number(t.scrapQuantity) || 0;
        const procScKg = Number(t.processScrapKg) || 0;
        let calcScrapPcs = 0;
        let calcScrapKg = 0;
        let partRejPcs = 0;
        let partRejKg = 0;

        if (isWeightUom) {
          calcScrapKg = rawScrap + procScKg;
          calcScrapPcs = unitWt > 0 ? Math.round(calcScrapKg / unitWt) : 0;
          partRejKg = rawScrap;
          partRejPcs = unitWt > 0 ? Math.round(rawScrap / unitWt) : 0;
        } else {
          partRejPcs = rawScrap;
          partRejKg = Number((partRejPcs * unitWt).toFixed(4));
          calcScrapKg = Number((partRejKg + procScKg).toFixed(4));
          calcScrapPcs = partRejPcs;
        }

        let ticketNextProcess = targetDeptName;
        if (targetDept?.departmentCode === 'SPD-DEPT001') {
          const requiresSwaging = doesStraightenerItemRequireSwaging({
            itemId: t.itemId,
            itemCode: t.item?.itemCode,
            itemName: t.item?.name,
            routeType: (t.item as any)?.routeType,
            process1: (t.item as any)?.process1,
            process2: (t.item as any)?.process2,
            process3: (t.item as any)?.process3,
          });
          ticketNextProcess = requiresSwaging ? '3. Swaging (Butted Route)' : '4. Spoke (Header) [Direct]';
        }

        ticketsByDate[dt].push({
          id: t.id,
          entryNumber: t.entryNumber,
          itemCode: t.item?.itemCode || 'N/A',
          itemName: t.item?.name || 'N/A',
          shiftName: t.shift?.name || 'General',
          machineNo: t.machineNo || 'N/A',
          operatorName: t.operatorName || 'N/A',
          quantityPcs: actQty,
          quantityKg: Number((actQty * unitWt).toFixed(2)),
          scrapPcs: calcScrapPcs,
          scrapKg: Number(calcScrapKg.toFixed(3)),
          partRejectPcs: Math.round(partRejPcs),
          partRejectKg: Number(partRejKg.toFixed(3)),
          processScrapKg: Number(procScKg.toFixed(3)),
          overtimeHours: Number(t.overtimeHours) || 0,
          remarks: t.remarks || '',
          nextProcess: ticketNextProcess,
        });
      }
    }

    // Merge all chronological dates from production entries and stock transfer vouchers
    const dateSet = new Set<string>([...Object.keys(dailyByDate), ...Object.keys(ledgerVouchersByDate)]);
    const allDates = Array.from(dateSet).sort();

    const targetCode = targetDept?.departmentCode || '';

    // Resolve target department's physical/WIP warehouse to query actual on-hand stock and closing balances
    let targetWhCode = '';
    if (targetCode === 'RM-STORE') {
      targetWhCode = isCcd ? 'RM-001-CCD' : 'RM-002-SPI';
    } else if (targetCode === 'SPD-DEPT001') {
      targetWhCode = 'SPI-ST-001';
    } else if (targetCode === 'SPD-DEPT002') {
      targetWhCode = 'SPI-SW-002';
    } else if (targetCode === 'SPD-DEPT003') {
      targetWhCode = 'SPI-SPK-003';
    } else if (targetCode === 'SPD-DEPT006') {
      targetWhCode = 'SPI-PL-004';
    } else if (targetCode === 'SPD-DEPT008') {
      targetWhCode = 'SPI-FGDW-001';
    } else if (targetCode === 'CCD-DEPT001') {
      targetWhCode = 'CCD-FT-001';
    } else if (targetCode === 'CCD-DEPT002') {
      targetWhCode = 'CCD-SP-002';
    } else if (targetCode === 'CCD-DEPT003') {
      targetWhCode = 'CCD-PVC-003';
    } else if (targetCode === 'FG-DISPATCH') {
      targetWhCode = isCcd ? 'WH-001' : 'SPI-FGDW-001';
    }

    let targetWarehouse: Warehouse | null = null;
    try {
      if (targetWhCode) {
        targetWarehouse = await this.warehouseRepo.findOne({ where: { warehouseCode: targetWhCode } });
      }
      if (!targetWarehouse && targetDept?.id && !isAnchorCode) {
        targetWarehouse = await this.warehouseRepo.findOne({
          where: { departmentId: targetDept.id, warehouseType: 'WORK_IN_PROGRESS' as any },
        });
        if (!targetWarehouse) {
          targetWarehouse = await this.warehouseRepo.findOne({ where: { departmentId: targetDept.id } });
        }
      }
    } catch {
      // Continue gracefully if warehouse lookup fails
    }

    // 1. Authoritative Live Current Stock sitting in this department (inventory_balances)
    let liveWipPcs = 0;
    let liveWipKg = 0;
    if (targetWarehouse) {
      try {
        const liveBalRow = await this.inventoryBalanceRepo
          .createQueryBuilder('ib')
          .leftJoin(Item, 'i', 'i.id = ib.item_id')
          .where('ib.warehouse_id = :whId', { whId: targetWarehouse.id })
          .andWhere("ib.status = 'ACTIVE'")
          .select('COALESCE(SUM(ib.on_hand), 0)', 'totalPcs')
          .addSelect(
            'COALESCE(SUM(ib.on_hand * COALESCE(i.weight_per_piece, CASE WHEN i.pieces_per_kg > 0 THEN 1.0 / i.pieces_per_kg ELSE 0.008 END)), 0)',
            'totalKg'
          )
          .getRawOne();

        if (liveBalRow) {
          const rawPcs = parseFloat(liveBalRow.totalPcs) || 0;
          const rawKg = parseFloat(liveBalRow.totalKg) || 0;
          if (targetCode === 'RM-STORE') {
            liveWipKg = Number(rawPcs.toFixed(2));
            liveWipPcs = Math.round(rawPcs / 0.0115);
          } else {
            liveWipPcs = Math.round(rawPcs);
            liveWipKg = Number(rawKg.toFixed(2));
          }
        }
      } catch {
        // Fallback
      }
    }

    // 2. Date-wise closing stock ledger balances for this department's warehouse
    const closingBalByDate: Record<string, { pcs: number; kg: number }> = {};
    if (targetWarehouse) {
      try {
        const slDeltas = await this.stockLedgerRepo
          .createQueryBuilder('sl')
          .leftJoin(Item, 'i', 'i.id = sl.item_id')
          .where('sl.warehouse_id = :whId', { whId: targetWarehouse.id })
          .select("TO_CHAR(sl.transaction_date, 'YYYY-MM-DD')", 'dt')
          .addSelect(
            "SUM(CASE WHEN sl.direction = 'IN' THEN sl.quantity ELSE -sl.quantity END)",
            'deltaPcs'
          )
          .addSelect(
            "SUM(CASE WHEN sl.direction = 'IN' THEN sl.quantity * COALESCE(i.weight_per_piece, CASE WHEN i.pieces_per_kg > 0 THEN 1.0 / i.pieces_per_kg ELSE 0.008 END) ELSE -sl.quantity * COALESCE(i.weight_per_piece, CASE WHEN i.pieces_per_kg > 0 THEN 1.0 / i.pieces_per_kg ELSE 0.008 END) END)",
            'deltaKg'
          )
          .groupBy("TO_CHAR(sl.transaction_date, 'YYYY-MM-DD')")
          .orderBy("TO_CHAR(sl.transaction_date, 'YYYY-MM-DD')", 'ASC')
          .getRawMany();

        let rollingPcs = 0;
        let rollingKg = 0;
        for (const row of slDeltas) {
          rollingPcs += parseFloat(row.deltaPcs) || 0;
          rollingKg += parseFloat(row.deltaKg) || 0;
          if (targetCode === 'RM-STORE') {
            closingBalByDate[row.dt] = {
              pcs: Math.round(rollingPcs / 0.0115),
              kg: Number(rollingPcs.toFixed(2)),
            };
          } else {
            closingBalByDate[row.dt] = {
              pcs: Math.round(rollingPcs),
              kg: Number(rollingKg.toFixed(2)),
            };
          }
        }
      } catch {
        // Fallback
      }
    }

    let cumulativeFloorBalPcs = 0;
    let cumulativeFloorBalKg = 0;

    let openingBalancePcs = 0;
    let openingBalanceKg = 0;
    let totalInflowPcs = 0;
    let totalInflowKg = 0;
    let totalOutflowPcs = 0;
    let totalOutflowKg = 0;
    let totalScrapPcs = 0;
    let totalScrapKg = 0;
    let totalPartRejectPcs = 0;
    let totalPartRejectKg = 0;
    let totalProcessScrapKg = 0;

    const transactions: any[] = [];

    for (const dt of allDates) {
      const isBeforeDateFrom = filters.dateFrom && dt < filters.dateFrom;
      const isAfterDateTo = filters.dateTo && dt > filters.dateTo;

      const dayData = dailyByDate[dt] || {};
      const voucherData = ledgerVouchersByDate[dt];
      const deptData = dayData[targetCode] || emptyBucket();

      let inflowPcs = 0;
      let inflowKg = 0;
      let outflowPcs = deptData.outQty;
      let outflowKg = deptData.outWeightKg;
      let scrapPcs = deptData.scrapQty;
      let scrapKg = deptData.scrapWeightKg;
      let partRejPcs = deptData.partRejectPcs;
      let partRejKg = deptData.partRejectKg;
      let procScrapKg = deptData.processScrapKg;
      let rowSourceDept = sourceDeptName;
      let rowTargetDept = targetDeptName;

      const stData = dayData['SPD-DEPT001'];
      const swData = dayData['SPD-DEPT002'];
      const spData = dayData['SPD-DEPT003'];
      const plData = dayData['SPD-DEPT006'];
      const pkData = dayData['SPD-DEPT008'];

      if (targetCode === 'RM-STORE') {
        // Position 1: Entry Anchor — Raw Material Stores (RM Wire Coil)
        // Raw material is tracked in KG (Wire Coil) and issued strictly to 2. Straightener (or 2. Flattening for CCD)
        const firstStageData = stData || dayData['CCD-DEPT001'];
        const firstStageConsumptionPcs = firstStageData ? firstStageData.outQty + firstStageData.scrapQty : 0;
        const firstStageConsumptionKg = firstStageData ? firstStageData.outWeightKg + firstStageData.scrapWeightKg : 0;

        outflowPcs = firstStageConsumptionPcs;
        outflowKg = firstStageConsumptionKg;
        inflowPcs = voucherData && voucherData.rmInPcs > 0 ? voucherData.rmInPcs : 0;
        inflowKg = voucherData && voucherData.rmInKg > 0 ? voucherData.rmInKg : 0;
        scrapPcs = 0;
        scrapKg = 0;
        partRejPcs = 0;
        partRejKg = 0;
        procScrapKg = 0;
        rowSourceDept = 'Vendor / Steel Wire Mill (GRN Receipt)';
        rowTargetDept = isCcd ? '2. Flattening' : '2. Straightener';
      } else if (targetCode === 'SPD-DEPT001') {
        // Position 2: Wire Straightening — Inflow pulls from RM Wire Coil in KG & PCS
        // In Wire Straightening, wire coil is drawn and cut on the machine to fulfill the shift tickets.
        // Professional ERP Material Balance: Wire Drawn (Inflow) = Good Output Spoke Pieces + Cutting/Rejection Scrap.
        const discreteIn = voucherData?.deptInByCode['SPD-DEPT001'];
        if (discreteIn && discreteIn.pcs > 0) {
          inflowPcs = discreteIn.pcs;
          inflowKg = discreteIn.kg;
        } else if (outflowPcs > 0 || scrapKg > 0 || scrapPcs > 0) {
          inflowPcs = outflowPcs + scrapPcs;
          inflowKg = outflowKg + scrapKg;
        } else {
          inflowPcs = 0;
          inflowKg = 0;
        }
        rowSourceDept = '1. Raw Material Stores (RM Wire Coil)';
        if (deptData.toSwagingQty > 0 && deptData.directToSpokeQty > 0) {
          rowTargetDept = '4. Spoke (Header) [Direct] + 3. Swaging [Butted]';
        } else if (deptData.directToSpokeQty > 0 && deptData.toSwagingQty === 0) {
          rowTargetDept = '4. Spoke (Header) [Direct — No Swaging]';
        } else if (deptData.toSwagingQty > 0) {
          rowTargetDept = '3. Swaging';
        }
      } else if (targetCode === 'SPD-DEPT002') {
        // Position 3: Swaging — ONLY receives items from Straightener that require Swaging (Direct Spoke items bypass Swaging!)
        const discreteIn = voucherData?.deptInByCode['SPD-DEPT002'];
        if (discreteIn && discreteIn.pcs > 0) {
          inflowPcs = discreteIn.pcs;
          inflowKg = discreteIn.kg;
        } else if (stData) {
          inflowPcs = stData.toSwagingQty;
          inflowKg = stData.toSwagingKg;
        }
      } else if (targetCode === 'SPD-DEPT003') {
        // Position 4: Spoke Heading — Dynamically receives Swaging Outflow + Direct Spoke items bypassing Swaging from Straightener!
        const discreteIn = voucherData?.deptInByCode['SPD-DEPT003'];
        if (discreteIn && discreteIn.pcs > 0) {
          inflowPcs = discreteIn.pcs;
          inflowKg = discreteIn.kg;
        } else {
          const fromSwagingPcs = swData ? swData.outQty : 0;
          const fromSwagingKg = swData ? swData.outWeightKg : 0;
          const directFromStraightenerPcs = stData ? stData.directToSpokeQty : 0;
          const directFromStraightenerKg = stData ? stData.directToSpokeKg : 0;

          inflowPcs = fromSwagingPcs + directFromStraightenerPcs;
          inflowKg = fromSwagingKg + directFromStraightenerKg;

          if (fromSwagingPcs > 0 && directFromStraightenerPcs > 0) {
            rowSourceDept = 'Swaging + Straightener (Direct Bypass)';
          } else if (directFromStraightenerPcs > 0) {
            rowSourceDept = 'Straightener (Direct Bypass)';
          } else if (fromSwagingPcs > 0) {
            rowSourceDept = 'Swaging';
          }
        }
      } else if (targetCode === 'SPD-DEPT006') {
        // Position 5: Spoke Plating — Inflow strictly from preceding Spoke Heading outflow
        const discreteIn = voucherData?.deptInByCode['SPD-DEPT006'];
        if (discreteIn && discreteIn.pcs > 0) {
          inflowPcs = discreteIn.pcs;
          inflowKg = discreteIn.kg;
        } else if (spData) {
          inflowPcs = spData.outQty;
          inflowKg = spData.outWeightKg;
        }
      } else if (targetCode === 'SPD-DEPT008') {
        // Position 6: Spoke Packing — Inflow strictly from preceding Spoke Plating outflow
        const discreteIn = voucherData?.deptInByCode['SPD-DEPT008'];
        if (discreteIn && discreteIn.pcs > 0) {
          inflowPcs = discreteIn.pcs;
          inflowKg = discreteIn.kg;
        } else if (plData) {
          inflowPcs = plData.outQty;
          inflowKg = plData.outWeightKg;
        }
      } else if (targetCode === 'FG-DISPATCH') {
        // Position 7: Exit Anchor — Dispatch Department / Finished Goods Logistics
        const packSource = pkData || dayData['CCD-DEPT005'];
        inflowPcs = packSource ? packSource.outQty : 0;
        inflowKg = packSource ? packSource.outWeightKg : 0;
        outflowPcs = voucherData && voucherData.fgDispatchOutPcs > 0 ? voucherData.fgDispatchOutPcs : 0;
        outflowKg = voucherData && voucherData.fgDispatchOutKg > 0 ? voucherData.fgDispatchOutKg : 0;
        scrapPcs = 0;
        scrapKg = 0;
        partRejPcs = 0;
        partRejKg = 0;
        procScrapKg = 0;
      } else if (currentStageInfo && currentStageInfo.prevCode && dayData[currentStageInfo.prevCode]) {
        // Control Cable & other multi-stage sequential departments: pull strictly from preceding stage outflow
        const prevStageData = dayData[currentStageInfo.prevCode];
        inflowPcs = prevStageData.outQty;
        inflowKg = prevStageData.outWeightKg;
      } else {
        const discreteIn = voucherData?.deptInByCode[targetCode];
        if (discreteIn && discreteIn.pcs > 0) {
          inflowPcs = discreteIn.pcs;
          inflowKg = discreteIn.kg;
        } else {
          inflowPcs = outflowPcs + scrapPcs;
          inflowKg = outflowKg + scrapKg;
        }
      }

      // Authoritative day-ending WIP stock sitting in this department on date dt
      const dayClosing = closingBalByDate[dt];
      if (dayClosing) {
        cumulativeFloorBalPcs = dayClosing.pcs;
        cumulativeFloorBalKg = dayClosing.kg;
      } else {
        cumulativeFloorBalPcs = (cumulativeFloorBalPcs + inflowPcs) - (outflowPcs + scrapPcs);
        cumulativeFloorBalKg = (cumulativeFloorBalKg + inflowKg) - (outflowKg + scrapKg);
      }

      if (isBeforeDateFrom) {
        openingBalancePcs = cumulativeFloorBalPcs;
        openingBalanceKg = cumulativeFloorBalKg;
        continue;
      }

      if (isAfterDateTo) {
        continue;
      }

      if (inflowPcs > 0 || outflowPcs > 0 || scrapKg > 0 || scrapPcs > 0 || (ticketsByDate[dt] && ticketsByDate[dt].length > 0)) {
        totalInflowPcs += inflowPcs;
        totalInflowKg += inflowKg;
        totalOutflowPcs += outflowPcs;
        totalOutflowKg += outflowKg;
        totalScrapPcs += scrapPcs;
        totalScrapKg += scrapKg;
        totalPartRejectPcs += partRejPcs;
        totalPartRejectKg += partRejKg;
        totalProcessScrapKg += procScrapKg;

        transactions.push({
          date: dt,
          sourceDepartment: rowSourceDept,
          targetDepartment: rowTargetDept,
          inflowPcs: Math.round(inflowPcs),
          inflowKg: Number(inflowKg.toFixed(2)),
          outflowPcs: Math.round(outflowPcs),
          outflowKg: Number(outflowKg.toFixed(2)),
          toSwagingPcs: Math.round(deptData.toSwagingQty),
          toSwagingKg: Number(deptData.toSwagingKg.toFixed(2)),
          directToSpokePcs: Math.round(deptData.directToSpokeQty),
          directToSpokeKg: Number(deptData.directToSpokeKg.toFixed(2)),
          scrapPcs: Math.round(scrapPcs),
          scrapKg: Number(scrapKg.toFixed(3)),
          partRejectPcs: Math.round(partRejPcs),
          partRejectKg: Number(partRejKg.toFixed(3)),
          processScrapKg: Number(procScrapKg.toFixed(3)),
          runningFloorBalancePcs: Math.round(cumulativeFloorBalPcs),
          runningFloorBalanceKg: Number(cumulativeFloorBalKg.toFixed(2)),
          entryCount: deptData.entryCount,
          overtimeHours: deptData.otHours,
          tickets: ticketsByDate[dt] || [],
        });
      }
    }

    // Authoritative Current Net Floor Balance: Real live on-hand WIP stock sitting in this department
    const netFloorBalancePcs = liveWipPcs > 0 ? liveWipPcs : Math.round(cumulativeFloorBalPcs);
    const netFloorBalanceKg = liveWipKg > 0 ? liveWipKg : Number(cumulativeFloorBalKg.toFixed(2));

    transactions.sort((a, b) => b.date.localeCompare(a.date));

    let stages = SPOKE_STAGES.map(s => {
      const matched = allDepts.find(d => d.departmentCode === s.code);
      return {
        key: s.key,
        code: s.code,
        name: s.name,
        departmentId: matched?.id || s.code,
        active: targetDept?.departmentCode === s.code || targetDept?.id === (matched?.id || s.code),
      };
    });

    if (filters.divisionId && filters.divisionId !== 'd1000000-0000-0000-0000-000000000001') {
      const divDepts = allDepts.filter(d => d.divisionId === filters.divisionId);
      if (isControlCableDiv) {
        stages = CONTROL_CABLE_STAGES.map(s => {
          const matched = divDepts.find(d => d.departmentCode === s.code || d.name.toLowerCase().includes(s.name.toLowerCase()));
          return {
            key: s.key,
            code: s.code,
            name: s.name,
            departmentId: matched?.id || s.code,
            active: Boolean(targetDept?.departmentCode === s.code || targetDept?.id === (matched?.id || s.code) || (matched && targetDept?.name === matched.name)),
          };
        });
      } else if (divDepts.length > 0) {
        stages = [
          {
            key: 'rm-store-div',
            code: 'RM-STORE',
            name: 'Raw Material Stores (RM Wire Coil)',
            departmentId: 'RM-STORE',
            active: targetDept?.departmentCode === 'RM-STORE',
          },
          ...divDepts.map(d => ({
            key: d.id,
            code: d.departmentCode || d.id,
            name: d.name,
            departmentId: d.id,
            active: targetDept?.id === d.id || targetDept?.departmentCode === d.departmentCode,
          })),
          {
            key: 'fg-dispatch-div',
            code: 'FG-DISPATCH',
            name: 'Dispatch / FG Logistics',
            departmentId: 'FG-DISPATCH',
            active: targetDept?.departmentCode === 'FG-DISPATCH',
          },
        ];
      }
    }

    const activeDivisionIdForAnchors = filters.divisionId || 'd1000000-0000-0000-0000-000000000001';
    const allDepartmentOptions = [
      {
        id: 'RM-STORE',
        code: 'RM-STORE',
        name: 'Raw Material Stores (RM Wire Coil)',
        divisionId: activeDivisionIdForAnchors,
      },
      ...(filters.divisionId
        ? allDepts.filter(d => d.divisionId === filters.divisionId)
        : allDepts
      ).map(d => ({
        id: d.id,
        code: d.departmentCode,
        name: d.name,
        divisionId: d.divisionId,
      })),
      {
        id: 'FG-DISPATCH',
        code: 'FG-DISPATCH',
        name: 'Dispatch / FG Logistics',
        divisionId: activeDivisionIdForAnchors,
      },
    ];

    return {
      department: {
        id: targetDept?.id,
        code: targetDept?.departmentCode,
        name: targetDept?.name,
        sourceDepartment: sourceDeptName,
        targetDepartment: targetDeptName,
      },
      summary: {
        openingBalancePcs: Math.round(openingBalancePcs),
        openingBalanceKg: Number(openingBalanceKg.toFixed(2)),
        totalInflowPcs: Math.round(totalInflowPcs),
        totalInflowKg: Number(totalInflowKg.toFixed(2)),
        totalOutflowPcs: Math.round(totalOutflowPcs),
        totalOutflowKg: Number(totalOutflowKg.toFixed(2)),
        totalScrapPcs: Math.round(totalScrapPcs),
        totalScrapKg: Number(totalScrapKg.toFixed(2)),
        totalPartRejectPcs: Math.round(totalPartRejectPcs),
        totalPartRejectKg: Number(totalPartRejectKg.toFixed(2)),
        totalProcessScrapKg: Number(totalProcessScrapKg.toFixed(2)),
        currentFloorBalancePcs: netFloorBalancePcs,
        currentFloorBalanceKg: netFloorBalanceKg,
        totalTransactions: transactions.length,
      },
      stages,
      allDepartments: allDepartmentOptions,
      transactions,
    };
  }
}

