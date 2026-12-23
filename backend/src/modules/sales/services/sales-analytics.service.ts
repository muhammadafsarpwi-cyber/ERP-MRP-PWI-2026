import { Injectable, Logger, Inject, forwardRef, OnModuleDestroy, Optional, NotFoundException } from '@nestjs/common';
import { loadCustomerSocActivity, type ItemActivity, type ItemActivityTotals } from './customer-soc-activity.util';
import { cacheInvalidationBus } from '../../../common/cache/cache-invalidation-bus';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, LessThanOrEqual, MoreThanOrEqual, Not } from 'typeorm';
import {
  SalesOrder, SalesOrderItem,
  SalesDelivery, SalesDeliveryLine,
  SalesInvoice,
  SalesQuotation,
  SalesReturn, SalesReturnLine,
  SalesCustomer,
} from '../entities';
import { ProductionOrder } from '../../production/entities/production-order.entity';
import { InventoryBalance } from '../../inventory/entities/inventory-balance.entity';
import { CustomerLedgerEntry, CustomerDocumentType } from '../../customer/entities/customer-ledger.entity';
import { Item, ItemType } from '../../item/entities/item.entity';
import { Customer } from '../../customer/entities/customer.entity';
import { CustomerLedgerService } from '../../customer/services/customer-ledger.service';
import { customerNameMatchKeys, normalizeCustomerName } from './customer-match.util';
import { isCommittedOrderStatus } from './sales-order-status.util';
import { isCommittedReturnStatus } from './sales-return-status.util';
import {
  computeSocPositionByItem,
  computeSocReadyToDispatchByItem,
  computeSpokePackedPositionByItem,
  classifyPackingBatch,
  isOpenWithoutNipplePacking,
  packingSocTag,
  normalizeSocNo,
  packedAgainstOrders,
  buildSocNoIndex,
  resolveDeliveryLineOrderId,
} from './spoke-nipple-position.util';
import { ProductionEntryService } from '../../production/services/production-entry.service';
import {
  computeFgrAvailable,
  FgrPackingBatch,
  FgrWarehouseStock,
  packingCartonsOf,
  packingGrossOf,
  packingStyleKey,
  packingWeightKgOf,
} from './fgr-available.util';

const isUuidLike = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** YYYY-MM-DD of a date in the server's local calendar (toISOString() would shift it to UTC). */
const localDateKey = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Packed cartons / gross / pieces per SOC -> item id and item code (Daily Packing Entry). */
type SocPackingSummaries = Record<string, Record<string, { packedCartons: number; packedGross: number; packedPcs: number }>>;
import {
  applyDivisionScopeFilter,
  narrowWhereByDivision,
  DivisionAccess,
  isUnrestricted,
  toDivisionList,
} from '../../../common/division-scope.util';

/**
 * Deliveries, invoices and returns carry no division of their own (invoices
 * may), so a division-scoped view keeps only the documents raised against a
 * sales order that is inside the scope. Unrestricted access returns the
 * documents unchanged.
 */
export function scopeDocsToDivisionOrders<
  D extends { salesOrderId?: string | null },
  I extends { salesOrderId?: string | null; divisionId?: string | null },
  R extends { salesOrderId?: string | null },
>(
  access: DivisionAccess | undefined,
  scopedOrders: Array<{ id: string }>,
  docs: { deliveries: D[]; invoices: I[]; returns: R[] },
): { deliveries: D[]; invoices: I[]; returns: R[]; restricted: boolean } {
  if (isUnrestricted(access)) return { ...docs, restricted: false };
  const divisionIds = new Set(toDivisionList(access));
  const orderIds = new Set(scopedOrders.map((o) => o.id));
  const inScope = (orderId?: string | null) => Boolean(orderId && orderIds.has(orderId));
  return {
    deliveries: docs.deliveries.filter((d) => inScope(d.salesOrderId)),
    invoices: docs.invoices.filter((i) =>
      i.divisionId ? divisionIds.has(i.divisionId) : inScope(i.salesOrderId),
    ),
    returns: docs.returns.filter((r) => inScope(r.salesOrderId)),
    restricted: true,
  };
}
import {
  getCurrentFiscalYearInfo,
  getFiscalQuarterInfo,
} from '../../../common/fiscal-year.util';
import {
  SalesAnalyticsFilterDto,
  SalesAnalyticsPeriod,
  CustomerRankingMetric,
} from '../dto/sales-analytics.dto';

export interface MatrixCell {
  customerId: string;
  customerCode: string;
  customerName: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
  ordered: number;
  produced: number;
  delivered: number;
  returned: number;
  netSold?: number;
  invoiced: number;
  paid: number;
  outstanding: number;
}

/** Tags whose invalidation means the dashboard memo is stale. */
const DASHBOARD_MEMO_TAGS = ['sales-analytics', 'nipple-alerts'];
/** How long one dashboard computation is reused by /dashboard, /nipple-shipment-plan and /nipple-import-alerts. */
export const DASHBOARD_MEMO_TTL_MS = 30_000;

@Injectable()
export class SalesAnalyticsService implements OnModuleDestroy {
  private readonly logger = new Logger(SalesAnalyticsService.name);

  /**
   * Memo of getSalesDashboard per (company, filter, division scope). The dashboard
   * is the heaviest analytics computation and three endpoints need it; without the
   * memo the Nipple Demand page computed it twice per load and again on every
   * planning-filter change. Concurrent callers share one in-flight promise.
   * Cleared through cacheInvalidationBus whenever the HTTP response cache drops
   * sales-analytics (any sales/inventory/production/procurement mutation, or a
   * manual no-cache refresh), so it is never staler than the response cache.
   */
  private readonly dashboardMemo = new Map<string, { expiresAt: number; promise: Promise<any> }>();
  /** Fully delivered order ids found by a computation, until getSalesDashboard writes their status. */
  private readonly completedOrderIds = new WeakMap<object, string[]>();
  private readonly unsubscribeInvalidation = cacheInvalidationBus.subscribe((tags) => {
    if (tags === 'ALL' || tags.some((t) => DASHBOARD_MEMO_TAGS.includes(t))) {
      this.dashboardMemo.clear();
    }
  });

  onModuleDestroy() {
    this.unsubscribeInvalidation();
    this.dashboardMemo.clear();
  }

  constructor(
    @InjectRepository(SalesOrder)
    private readonly orderRepo: Repository<SalesOrder>,
    @InjectRepository(SalesOrderItem)
    private readonly orderItemRepo: Repository<SalesOrderItem>,
    @InjectRepository(SalesDelivery)
    private readonly deliveryRepo: Repository<SalesDelivery>,
    @InjectRepository(SalesDeliveryLine)
    private readonly deliveryLineRepo: Repository<SalesDeliveryLine>,
    @InjectRepository(SalesInvoice)
    private readonly invoiceRepo: Repository<SalesInvoice>,
    @InjectRepository(SalesQuotation)
    private readonly quotationRepo: Repository<SalesQuotation>,
    @InjectRepository(SalesReturn)
    private readonly returnRepo: Repository<SalesReturn>,
    @InjectRepository(SalesReturnLine)
    private readonly returnLineRepo: Repository<SalesReturnLine>,
    @InjectRepository(SalesCustomer)
    private readonly salesCustomerRepo: Repository<SalesCustomer>,
    @InjectRepository(ProductionOrder)
    private readonly productionOrderRepo: Repository<ProductionOrder>,
    @InjectRepository(InventoryBalance)
    private readonly balanceRepo: Repository<InventoryBalance>,
    @InjectRepository(CustomerLedgerEntry)
    private readonly ledgerRepo: Repository<CustomerLedgerEntry>,
    @InjectRepository(Item)
    private readonly itemRepo: Repository<Item>,
    @InjectRepository(Customer)
    private readonly customerMasterRepo: Repository<Customer>,
    @Inject(forwardRef(() => CustomerLedgerService))
    private readonly customerLedgerService: CustomerLedgerService,
    // Packed quantities come from the same method Daily Packing Entry uses.
    @Optional()
    @Inject(forwardRef(() => ProductionEntryService))
    private readonly productionEntryService?: ProductionEntryService,
  ) {}

  /**
   * Helper to convert quantity between UOM codes for sales analytics.
   * Standard conversion: 1 GRS = 144 PCS (or reverse).
   */
  private convertQty(qty: number, fromCode?: string, toCode?: string): number {
    const n = Number(qty || 0);
    if (!n || !fromCode || !toCode) return n;
    const from = fromCode.toUpperCase().trim();
    const to = toCode.toUpperCase().trim();
    if (from === to) return n;
    if ((from === 'PCS' || from === 'PC' || from === 'EA') && (to === 'GRS' || to === 'GROSS')) {
      return Math.round((n / 144) * 10000) / 10000;
    }
    if ((from === 'GRS' || from === 'GROSS') && (to === 'PCS' || to === 'PC' || to === 'EA')) {
      return Math.round(n * 144);
    }
    return n;
  }

  /**
   * Helper to resolve date range from filter
   */
  private resolveDateRange(filter?: SalesAnalyticsFilterDto): { startDate?: string; endDate?: string } {
    if (!filter) return {};
    const now = new Date();
    if (filter.period) {
      switch (filter.period) {
        case SalesAnalyticsPeriod.ALL:
        case 'all' as any:
          return {};
        case SalesAnalyticsPeriod.TODAY: {
          const today = localDateKey(now);
          return { startDate: today, endDate: today };
        }
        case SalesAnalyticsPeriod.THIS_WEEK: {
          const day = now.getDay();
          const diff = now.getDate() - day + (day === 0 ? -6 : 1);
          const monday = new Date(now.setDate(diff));
          const sunday = new Date(monday);
          sunday.setDate(monday.getDate() + 6);
          return {
            startDate: localDateKey(monday),
            endDate: localDateKey(sunday),
          };
        }
        case SalesAnalyticsPeriod.THIS_MONTH: {
          const year = now.getFullYear();
          const month = now.getMonth();
          const start = new Date(year, month, 1);
          const end = new Date(year, month + 1, 0);
          return {
            startDate: localDateKey(start),
            endDate: localDateKey(end),
          };
        }
        case SalesAnalyticsPeriod.THIS_QUARTER: {
          const q = getFiscalQuarterInfo(now);
          return {
            startDate: q.startDate,
            endDate: q.endDate,
          };
        }
        case SalesAnalyticsPeriod.THIS_YEAR: {
          const fy = getCurrentFiscalYearInfo(now);
          return {
            startDate: fy.startDate,
            endDate: fy.endDate,
          };
        }
        case SalesAnalyticsPeriod.CUSTOM:
        default:
          return { startDate: filter.dateFrom, endDate: filter.dateTo };
      }
    }
    return { startDate: filter.dateFrom, endDate: filter.dateTo };
  }

  /**
   * 1. SALES DASHBOARD & EXECUTIVE KPIS
   */
  async getSalesDashboard(
    companyId: string,
    filter?: SalesAnalyticsFilterDto,
    allowedDivisionIds?: DivisionAccess,
  ): ReturnType<SalesAnalyticsService['computeSalesDashboard']> {
    const dashboard = await this.loadSalesDashboard(companyId, filter, allowedDivisionIds);

    // Sync database status to 'Delivered' for 100% completed orders, once per computation.
    // Orders that already say so are left alone: rewriting them on every dashboard
    // view (~213,000 updates for 76 orders) made every cached figure look out of date.
    const orderIds = this.completedOrderIds.get(dashboard) ?? [];
    this.completedOrderIds.delete(dashboard);
    for (const id of orderIds) {
      await this.orderRepo.update({ id, status: Not('Delivered') }, { status: 'Delivered' }).catch(() => {});
    }
    return dashboard;
  }

  /** The dashboard figures through the shared memo. Read-only: never writes to the database. */
  private async loadSalesDashboard(
    companyId: string,
    filter?: SalesAnalyticsFilterDto,
    allowedDivisionIds?: DivisionAccess,
  ): ReturnType<SalesAnalyticsService['computeSalesDashboard']> {
    const scopeKey = Array.isArray(allowedDivisionIds)
      ? allowedDivisionIds.slice().sort().join(',')
      : String(allowedDivisionIds ?? 'ALL');
    const filterKey = filter
      ? JSON.stringify(
          Object.keys(filter)
            .filter((k) => (filter as any)[k] !== undefined && (filter as any)[k] !== null && (filter as any)[k] !== '')
            .sort()
            .map((k) => [k, String((filter as any)[k])]),
        )
      : '';
    const key = `${companyId}|${scopeKey}|${filterKey}`;
    const now = Date.now();
    const hit = this.dashboardMemo.get(key);
    if (hit && hit.expiresAt > now) return hit.promise;

    const promise = this.computeSalesDashboard(companyId, filter, allowedDivisionIds);
    this.dashboardMemo.set(key, { expiresAt: now + DASHBOARD_MEMO_TTL_MS, promise });
    // Never cache a failure.
    promise.catch(() => {
      if (this.dashboardMemo.get(key)?.promise === promise) this.dashboardMemo.delete(key);
    });
    if (this.dashboardMemo.size > 50) {
      for (const [k, v] of this.dashboardMemo) if (v.expiresAt <= now) this.dashboardMemo.delete(k);
    }
    return promise;
  }

  private async computeSalesDashboard(
    companyId: string,
    filter?: SalesAnalyticsFilterDto,
    allowedDivisionIds?: DivisionAccess,
  ) {
    const { startDate, endDate } = this.resolveDateRange(filter);

    // 1. Sales Orders query (committed orders only)
    const orderQb = this.orderRepo.createQueryBuilder('so')
      .where('so.companyId = :companyId', { companyId })
      .andWhere("UPPER(so.status) NOT IN ('DRAFT', 'CANCELLED', 'VOID')");
    if (startDate) orderQb.andWhere('so.orderDate >= :startDate', { startDate });
    if (endDate) orderQb.andWhere('so.orderDate <= :endDate', { endDate });
    // PROMPT #27 — `so.divisionId` is the single authoritative attribution for
    // the whole dashboard, so scoping this one query keeps every order-derived
    // KPI (open / in-production / delivered / pipeline value) inside the
    // caller's divisions. Not `includeUnassigned`: an order with no division
    // is not inside any restricted caller's permitted set.
    applyDivisionScopeFilter(orderQb as any, 'so.divisionId', allowedDivisionIds);
    const orders = await orderQb.getMany();

    // Authoritative real-time fulfillment analysis for order status & delivery progress
    const fulfillmentAnalysis = await this.getOrderFulfillmentAnalysis(companyId, filter, allowedDivisionIds);
    const totalSalesOrders = fulfillmentAnalysis.length > 0 ? fulfillmentAnalysis.length : orders.length;
    const deliveredOrders = fulfillmentAnalysis.filter(o => o.status === 'Delivered' || o.fulfillmentPercentage >= 100).length;
    const openOrders = fulfillmentAnalysis.filter(o => o.status !== 'Delivered' && o.status !== 'Cancelled' && o.status !== 'Closed').length;
    const ordersInProduction = fulfillmentAnalysis.filter(o => (o.producedQuantity > 0 && o.fulfillmentPercentage < 100) || o.status === 'Processing').length;
    const pendingDelivery = fulfillmentAnalysis.filter(o => o.remainingDeliveryQuantity > 0 && o.status !== 'Cancelled').length;

    const completedOrderIds = fulfillmentAnalysis
      .filter((f) => f.fulfillmentPercentage >= 100 && f.status === 'Delivered')
      .map((f) => f.orderId);

    // 2. Invoices query — invoices have no division of their own; they inherit
    // the billing order's, so the scope is applied through a join to that order.
    const invQb = this.invoiceRepo.createQueryBuilder('si')
      .leftJoin('si.salesOrder', 'invOrder')
      .where('si.companyId = :companyId', { companyId });
    if (startDate) invQb.andWhere('si.invoiceDate >= :startDate', { startDate });
    if (endDate) invQb.andWhere('si.invoiceDate <= :endDate', { endDate });
    applyDivisionScopeFilter(invQb as any, 'invOrder.divisionId', allowedDivisionIds);
    const invoices = await invQb.getMany();

    const activeInvoices = invoices.filter(i => i.status !== 'Cancelled');
    const invoicedAmount = activeInvoices.reduce((sum, i) => sum + (Number(i.totalAmount) || 0), 0);
    const paidAmount = activeInvoices.reduce((sum, i) => sum + (Number(i.paidAmount) || 0), 0);
    const outstandingAmount = Math.max(0, invoicedAmount - paidAmount);

    // 3. Finished Goods Availability & 5-Step Management Analytics Flow (Uniformly in Gross / GRS)
    const fgPlanning = await this.getFinishedGoodsAvailability(companyId, filter, allowedDivisionIds);

    // 1. Total Order Demand: absolute total volume of orders received from all customers (in Gross)
    const totalOrderDemand = Math.round(fulfillmentAnalysis.reduce((sum, o) => sum + (Number(o.orderedQuantity) || 0), 0) * 100) / 100;

    // 2. Dispatched / Delivered Volume: total stock successfully shipped out to customers (in Gross)
    const dispatchedVolume = Math.round(fulfillmentAnalysis.reduce((sum, o) => sum + (Number(o.deliveredQuantity) || 0), 0) * 100) / 100;

    // 3. Net Pending Orders: remaining customer volume needing fulfillment (Total Demand - Dispatched)
    const netPendingOrders = Math.max(0, Math.round((totalOrderDemand - dispatchedVolume) * 100) / 100);

    // 4. Available FG Stock: total usable inventory currently resting in warehouse (Sum of floor stock and packed cartons in Gross)
    const planningTotalAvailable = Math.round(fgPlanning.reduce((sum, p) => sum + (Number(p.totalAvailableStock) || 0), 0) * 100) / 100;
    const fulfillmentFgAvailable = Math.round(fulfillmentAnalysis.reduce((sum, o) => sum + (Number(o.finishedGoodsAvailable) || 0), 0) * 100) / 100;
    const availableFgStock = planningTotalAvailable > 0 ? planningTotalAvailable : fulfillmentFgAvailable;
    const finishedGoodsReady = availableFgStock;

    // 5. Net Deficit for Production: actual remaining gap production/packing must manufacture (Net Pending Orders - Available FG Stock)
    const netDeficitForProduction = Math.max(0, Math.round((netPendingOrders - availableFgStock) * 100) / 100);

    // 4. Quotations
    const qtnQb = this.quotationRepo.createQueryBuilder('sq')
      .where('sq.companyId = :companyId', { companyId });
    if (startDate) qtnQb.andWhere('sq.quotationDate >= :startDate', { startDate });
    if (endDate) qtnQb.andWhere('sq.quotationDate <= :endDate', { endDate });
    const quotationScope = await this.quotationIdsInDivisionScope(companyId, allowedDivisionIds);
    const quotations = (await qtnQb.getMany()).filter(q => !quotationScope || quotationScope.has(q.id));
    const totalQuotationsCount = quotations.length;
    const totalQuotationsAmount = quotations.reduce((sum, q) => sum + (Number(q.totalAmount) || 0), 0);

    // 5. Deliveries — inherits the source order's division.
    const delQb = this.deliveryRepo.createQueryBuilder('sd')
      .leftJoin('sd.salesOrder', 'delOrder')
      .where('sd.companyId = :companyId', { companyId });
    if (startDate) delQb.andWhere('sd.deliveryDate >= :startDate', { startDate });
    if (endDate) delQb.andWhere('sd.deliveryDate <= :endDate', { endDate });
    applyDivisionScopeFilter(delQb as any, 'delOrder.divisionId', allowedDivisionIds);
    const deliveries = await delQb.getMany();
    const totalDeliveriesCount = deliveries.length;
    const totalDeliveriesAmount = deliveries.reduce((sum, d) => sum + (Number(d.totalAmount) || 0), 0);

    // 6. Production Entries: finished-goods output in the selected period and
    // division scope, converted from each item's base unit to its sales unit
    // (PCS -> GRS for Spoke, M stays M for Control Cable, ...).
    const peDivisionIds = isUnrestricted(allowedDivisionIds) ? null : toDivisionList(allowedDivisionIds);
    const peRows: any[] = this.orderRepo.manager?.query
      ? await this.orderRepo.manager
          .query(
            `SELECT pe.item_id,
                    COUNT(*)::int AS entries,
                    COALESCE(SUM(pe.actual_quantity), 0) AS qty,
                    bu.code AS base_uom,
                    su.code AS sales_uom
               FROM public.production_entries pe
               JOIN public.items i ON i.id = pe.item_id
               LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
               LEFT JOIN public.uoms su ON su.id = i.sales_uom_id
              WHERE pe.company_id = $1
                AND pe.deleted_at IS NULL
                AND UPPER(COALESCE(i.item_type, '')) = 'FINISHED_GOOD'
                AND ($2::text[] IS NULL OR COALESCE(pe.division_id, i.division_id)::text = ANY($2::text[]))
                AND ($3::date IS NULL OR pe.entry_date >= $3::date)
                AND ($4::date IS NULL OR pe.entry_date <= $4::date)
              GROUP BY pe.item_id, bu.code, su.code`,
            [companyId, peDivisionIds, startDate || null, endDate || null],
          )
          .catch(() => [])
      : [];
    const totalProdEntriesCount = peRows.reduce((sum, r) => sum + (Number(r.entries) || 0), 0);
    const totalProdQtyGRS =
      Math.round(
        peRows.reduce(
          (sum, r) =>
            sum + this.convertQty(Number(r.qty) || 0, r.base_uom || 'PCS', r.sales_uom || r.base_uom || 'PCS'),
          0,
        ) * 100,
      ) / 100;

    // 7. Returns & Credit Notes — inherits the source order's division.
    const retQb = this.returnRepo.createQueryBuilder('sr')
      .leftJoin('sr.salesOrder', 'retOrder')
      .where('sr.companyId = :companyId', { companyId });
    if (startDate) retQb.andWhere('sr.returnDate >= :startDate', { startDate });
    if (endDate) retQb.andWhere('sr.returnDate <= :endDate', { endDate });
    applyDivisionScopeFilter(retQb as any, 'retOrder.divisionId', allowedDivisionIds);
    const allReturns = await retQb.getMany();

    const activeReturns = allReturns.filter(r => isCommittedReturnStatus(r.status));
    const returnCount = activeReturns.length;
    const returnAmount = activeReturns.reduce((sum, r) => sum + (Number(r.totalAmount) || 0), 0);
    const creditNotesCount = activeReturns.filter(r => Boolean(r.creditNoteNumber) || r.creditPosted).length;
    const creditNoteAmount = activeReturns.filter(r => r.creditPosted).reduce((sum, r) => sum + (Number(r.totalAmount) || 0), 0);

    const grossSales = invoicedAmount;
    const netSales = Math.max(0, grossSales - returnAmount);
    const reconciledOutstanding = Math.max(0, grossSales - paidAmount - returnAmount);

    // 8. Visual Sales Pipeline with counts & monetary values
    const salesPipeline = [
      { stage: 'QUOTATION', title: 'Quotations', count: totalQuotationsCount, value: totalQuotationsAmount, unit: 'PKR', color: '#1890ff' },
      { stage: 'SALES_ORDER', title: 'Sales Orders', count: totalSalesOrders, value: orders.reduce((sum, o) => sum + (Number(o.totalAmount) || 0), 0), unit: 'PKR', color: '#722ed1' },
      { stage: 'PRODUCTION', title: 'Packing & Production', count: totalProdEntriesCount, value: totalProdQtyGRS, unit: 'GRS', color: '#fa8c16' },
      { stage: 'FINISHED_GOODS', title: 'FG Available Stock', count: finishedGoodsReady, value: finishedGoodsReady, unit: 'GRS', color: '#13c2c2' },
      { stage: 'DELIVERY', title: 'Deliveries / Dispatches', count: totalDeliveriesCount, value: totalDeliveriesAmount, unit: 'PKR', color: '#faad14' },
      { stage: 'INVOICE', title: 'Gross Invoices', count: activeInvoices.length, value: invoicedAmount, unit: 'PKR', color: '#2f54eb' },
      { stage: 'SALES_RETURN', title: 'Sales Returns', count: returnCount, value: returnAmount, unit: 'PKR', color: '#f5222d' },
      { stage: 'CREDIT_NOTE', title: 'Credit Notes', count: creditNotesCount, value: creditNoteAmount, unit: 'PKR', color: '#722ed1' },
      { stage: 'PAYMENT', title: 'Customer Payments', count: activeInvoices.filter(i => Number(i.paidAmount) > 0).length, value: paidAmount, unit: 'PKR', color: '#52c41a' },
    ];

    // 9. Customer Section: Top customers & recent records
    const customerAgg = await this.getCustomerSalesAnalytics(companyId, filter, allowedDivisionIds);
    const activeCustomerAgg = customerAgg.filter(c => (c.totalSalesOrders > 0 || c.invoicedAmount > 0 || c.orderedQuantity > 0));
    const customerPool = activeCustomerAgg.length > 0 ? activeCustomerAgg : customerAgg;

    const topCustomersBySalesAmount = [...customerPool].sort((a, b) => {
      const aVal = (a.invoicedAmount > 0 ? a.invoicedAmount : ((a as any).salesOrderAmount || 0));
      const bVal = (b.invoicedAmount > 0 ? b.invoicedAmount : ((b as any).salesOrderAmount || 0));
      return bVal - aVal;
    }).slice(0, 5);

    const topCustomersByDeliveredQty = [...customerPool].sort((a, b) => (b.deliveredQuantity || 0) - (a.deliveredQuantity || 0)).slice(0, 5);
    const topCustomersByOutstanding = [...customerPool].sort((a, b) => (b.outstandingAmount || 0) - (a.outstandingAmount || 0)).slice(0, 5);

    const recentOrders = await this.orderRepo.find({
      where: narrowWhereByDivision({ companyId }, 'divisionId', allowedDivisionIds),
      order: { createdAt: 'DESC' },
      take: 5,
    });
    // PROMPT #27 — "recent invoices" must not surface another division's
    // billing activity, so the scope is applied through the billing order.
    const recentInvoiceQb = this.invoiceRepo
      .createQueryBuilder('si')
      .leftJoin('si.salesOrder', 'riOrder')
      .where('si.companyId = :companyId', { companyId })
      .orderBy('si.createdAt', 'DESC')
      .take(5);
    applyDivisionScopeFilter(recentInvoiceQb as any, 'riOrder.divisionId', allowedDivisionIds);
    const recentInvoices = await recentInvoiceQb.getMany();

    // 10. Item Section: Top selling FG & alerts
    const itemAgg = await this.getItemSalesAnalysis(companyId, filter, allowedDivisionIds);
    const activeItemAgg = itemAgg.filter(i => (i.orderedQuantity > 0 || i.salesAmount > 0 || i.deliveredQuantity > 0));
    const itemPool = activeItemAgg.length > 0 ? activeItemAgg : itemAgg;

    const topSellingFinishedGoods = [...itemPool].sort((a, b) => {
      const aVal = (a.salesAmount > 0 ? a.salesAmount : (a.orderedQuantity || 0));
      const bVal = (b.salesAmount > 0 ? b.salesAmount : (b.orderedQuantity || 0));
      return bVal - aVal;
    }).slice(0, 5);

    const highestOrderedFinishedGoods = [...itemPool].sort((a, b) => (b.orderedQuantity || 0) - (a.orderedQuantity || 0)).slice(0, 5);
    const highestDeliveredFinishedGoods = [...itemPool].sort((a, b) => (b.deliveredQuantity || 0) - (a.deliveredQuantity || 0)).slice(0, 5);

    const finishedGoodsWithOpenOrders = fgPlanning.filter(p => p.openSalesOrderQuantity > 0).slice(0, 5);
    const finishedGoodsBelowSafetyStock = fgPlanning.filter(p => ['BELOW_REQUIREMENT', 'SHORTAGE'].includes(p.status)).slice(0, 5);

    // 11. Nipple Analytics: Map Spoke Set orders to required Nipple components and compare with FG Stock & Purchase Orders
    const nippleItems = itemAgg.filter(i => 
      (i.itemCode && i.itemCode.startsWith('FG-NP-')) || 
      (i.itemName && i.itemName.toLowerCase().includes('nipple') && !i.itemName.includes('_'))
    );

    const spokeSetsWithNipples = itemAgg.filter(i => i.itemName && i.itemName.includes('_'));

    // Fetch linked Purchase Orders for Nipple items
    const nipplePoRows: any[] = this.orderRepo.manager?.query
      ? await this.orderRepo.manager
          .query(
            `SELECT po.id as po_id, po.po_code, po.order_date, po.expected_delivery_date, po.eta_date, po.etd_date,
                    po.status, po.purchase_origin, po.import_stage, po.lc_tt_number, po.vessel_name, po.container_number,
                    s.name as supplier_name, i.item_code, i.name as item_name,
                    COALESCE(pol.quantity, 0) as ordered_qty,
                    COALESCE(pol.received_quantity, 0) as received_qty,
                    COALESCE(u.code, 'GRS') as uom_code
             FROM public.purchase_order_lines pol
             JOIN public.purchase_orders po ON po.id = pol.po_id
             LEFT JOIN public.suppliers s ON s.id = po.supplier_id
             LEFT JOIN public.items i ON i.id = pol.item_id
             LEFT JOIN public.uoms u ON u.id = pol.uom_id
             WHERE (i.item_code LIKE 'FG-NP-%' OR LOWER(i.name) LIKE '%nipple%')
               AND UPPER(COALESCE(po.status, 'DRAFT')) NOT IN ('FULLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED', 'VOID')
               AND (COALESCE(pol.quantity, 0) - COALESCE(pol.received_quantity, 0)) > 0
             ORDER BY COALESCE(po.eta_date, po.expected_delivery_date, po.order_date) ASC, po.po_code ASC`,
          )
          .catch(() => [])
      : [];

    const poByItemCode = new Map<string, any[]>();
    for (const row of nipplePoRows) {
      const code = String(row.item_code || '').trim().toUpperCase();
      if (!code) continue;
      const statusUpper = String(row.status || 'DRAFT').toUpperCase();
      if (['FULLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED', 'VOID'].includes(statusUpper)) continue;
      const ordQty = this.convertQty(Number(row.ordered_qty) || 0, row.uom_code || 'GRS', 'GRS');
      const recQty = this.convertQty(Number(row.received_qty) || 0, row.uom_code || 'GRS', 'GRS');
      const pendingQty = Math.max(0, Math.round((ordQty - recQty) * 100) / 100);
      if (pendingQty <= 0) continue;
      const list = poByItemCode.get(code) || [];
      list.push({
        poId: row.po_id,
        poCode: row.po_code,
        fileNumber: row.lc_tt_number || row.po_code,
        lcTtNumber: row.lc_tt_number || null,
        vesselName: row.vessel_name || null,
        containerNumber: row.container_number || null,
        orderDate: row.order_date,
        expectedDeliveryDate: row.expected_delivery_date,
        etaDate: row.eta_date || row.expected_delivery_date,
        etdDate: row.etd_date || null,
        status: row.status || 'DRAFT',
        purchaseOrigin: row.purchase_origin || 'IMPORT',
        importStage: row.import_stage || null,
        supplierName: row.supplier_name || 'Overseas Supplier',
        orderedQuantity: Math.round(ordQty * 100) / 100,
        receivedQuantity: Math.round(recQty * 100) / 100,
        pendingQuantity: pendingQty,
        uom: 'GRS',
      });
      poByItemCode.set(code, list);
    }

    const nippleConfigRows: any[] = this.orderRepo.manager?.query
      ? await this.orderRepo.manager
          .query(
            `SELECT id, manual_monthly_usage_grs, import_lead_time_months, safety_buffer_months
             FROM public.items
             WHERE company_id = $1
               AND (item_code LIKE 'FG-NP-%' OR LOWER(name) LIKE '%nipple%')`,
            [companyId],
          )
          .catch(() => [])
      : [];

    const nippleConfigById = new Map<
      string,
      {
        manualMonthlyUsageGrs: number | null;
        importLeadTimeMonths: number;
        safetyBufferMonths: number;
      }
    >();
    for (const row of nippleConfigRows) {
      nippleConfigById.set(String(row.id), {
        manualMonthlyUsageGrs:
          row.manual_monthly_usage_grs !== null && row.manual_monthly_usage_grs !== undefined
            ? Number(row.manual_monthly_usage_grs)
            : null,
        importLeadTimeMonths:
          row.import_lead_time_months !== null && row.import_lead_time_months !== undefined
            ? Number(row.import_lead_time_months)
            : 4,
        safetyBufferMonths:
          row.safety_buffer_months !== null && row.safety_buffer_months !== undefined
            ? Number(row.safety_buffer_months)
            : 1,
      });
    }

    const nippleAnalytics = nippleItems.map(nItem => {
      const nName = (nItem.itemName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const linkedSpokeSets: Array<{
        spokeName: string;
        itemCode: string;
        orderedQuantity: number;
        dispatchedQuantity: number;
        pendingOrderQuantity: number;
        packedQuantity: number;
        socPackedQuantity: number;
        safetyStockQuantity: number;
        unassignedQuantity: number;
        recordExcessQuantity: number;
        packedAppliedQuantity: number;
        packedBeyondOrdersQuantity: number;
        withoutNippleQuantity: number;
        withoutNippleBatchCount: number;
        safetyStockBatchCount: number;
        withoutNippleCartonCount: number;
        safetyStockCartonCount: number;
        balanceToPackQuantity: number;
        pendingQuantity: number;
        uom: string;
      }> = [];

      let totalDemand = 0;
      let totalDispatchedInSpokes = 0;
      let totalPendingOrderInSpokes = 0;
      let totalPackedInSpokes = 0;
      let totalSocPackedInSpokes = 0;
      let totalSafetyStockInSpokes = 0;
      let totalUnassignedInSpokes = 0;
      let totalRecordExcessInSpokes = 0;
      let totalPackedAppliedInSpokes = 0;
      let totalPackedBeyondInSpokes = 0;
      let totalWithoutNippleInSpokes = 0;
      let totalBalanceToPackInSpokes = 0;

      spokeSetsWithNipples.forEach(sItem => {
        const parts = sItem.itemName.split('_');
        const nippleSpec = parts.slice(1).join('_').trim();
        const cleanSpec = nippleSpec.toLowerCase().replace(/[^a-z0-9]/g, '');

        let matches = false;
        if (nName && cleanSpec) {
          if (cleanSpec.includes('225x17') && nName.includes('225x17')) matches = true;
          else if (cleanSpec.includes('125s9') && nName.includes('125s9')) matches = true;
          else if (cleanSpec.includes('rm250') && nName.includes('rm250')) matches = true;
          else if (cleanSpec.includes('cd250') && nName.includes('cd250')) matches = true;
          else if ((cleanSpec.includes('125300') || cleanSpec.includes('300x17')) && (nName.includes('125300') || nName.includes('300x17'))) matches = true;
          else if (cleanSpec === nName || nName.includes(cleanSpec) || cleanSpec.includes(nName)) matches = true;
        }

        const hasActivity =
          (Number(sItem.orderedQuantity) || 0) > 0 ||
          (Number(sItem.deliveredQuantity) || 0) > 0 ||
          (Number((sItem as any).packedWithNippleQuantity) || 0) > 0 ||
          (Number((sItem as any).withoutNippleHeldQuantity) || 0) > 0;
        if (matches && hasActivity) {
          // 1. Canonical SOC-line pending (spoke-nipple-position.util): Delivered/Closed SOCs owe 0,
          //    open SOCs owe max(0, ordered - confirmed deliveries raised on that SOC).
          const totalOrderedGrs = Math.max(0, Math.round((Number(sItem.orderedQuantity) || 0) * 100) / 100);
          const dispatchedGrs = Math.max(
            0,
            Math.round((Number((sItem as any).socDispatchedQuantity ?? sItem.deliveredQuantity) || 0) * 100) / 100,
          );
          const pendingOrderGrs = Math.max(
            0,
            Math.round((Number((sItem as any).pendingOrderQuantity ?? totalOrderedGrs - dispatchedGrs) || 0) * 100) / 100,
          );

          // 2. Packed w/ Nipple = full sets in the FG Dispatch Warehouse (stock ledger), split into
          //    SOC Packed + Safety Stock + Unassigned. Without Nipple = batches with no nipples yet.
          const q2 = (v: unknown) => Math.max(0, Math.round((Number(v) || 0) * 100) / 100);
          const socPackedGrs = q2((sItem as any).socPackedReadyQuantity);
          const safetyStockGrs = q2((sItem as any).safetyStockFullSetQuantity);
          const unassignedGrs = q2((sItem as any).unassignedFullSetQuantity);
          const recordExcessGrs = q2((sItem as any).packingRecordExcessQuantity);
          const packedWithNipplesGrs = q2((sItem as any).packedWithNippleQuantity);
          const withoutNippleCartonsGrs = Math.max(
            0,
            Math.round((Number((sItem as any).withoutNippleHeldQuantity) || 0) * 100) / 100,
          );

          // 3. Balance to Pack = Pending Order - Packed applied to THIS spoke set's orders;
          //    packed cartons beyond its own orders cannot fill another spoke set.
          const applied = packedAgainstOrders(pendingOrderGrs, packedWithNipplesGrs);
          const balanceToPackGrs = applied.balanceToPackQty;

          linkedSpokeSets.push({
            spokeName: parts[0].trim(),
            itemCode: sItem.itemCode,
            orderedQuantity: totalOrderedGrs,
            dispatchedQuantity: dispatchedGrs,
            pendingOrderQuantity: pendingOrderGrs,
            packedQuantity: packedWithNipplesGrs,
            socPackedQuantity: socPackedGrs,
            safetyStockQuantity: safetyStockGrs,
            unassignedQuantity: unassignedGrs,
            recordExcessQuantity: recordExcessGrs,
            packedAppliedQuantity: applied.appliedQty,
            packedBeyondOrdersQuantity: applied.beyondOrdersQty,
            withoutNippleQuantity: withoutNippleCartonsGrs,
            withoutNippleBatchCount: Number((sItem as any).withoutNippleBatchCount) || 0,
            safetyStockBatchCount: Number((sItem as any).safetyStockBatchCount) || 0,
            withoutNippleCartonCount: Number((sItem as any).withoutNippleCartonCount) || 0,
            safetyStockCartonCount: Number((sItem as any).safetyStockCartonCount) || 0,
            balanceToPackQuantity: balanceToPackGrs,
            pendingQuantity: balanceToPackGrs,
            uom: sItem.uom || 'GRS',
          });
          totalDemand += totalOrderedGrs;
          totalDispatchedInSpokes += dispatchedGrs;
          totalPendingOrderInSpokes += pendingOrderGrs;
          totalPackedInSpokes += packedWithNipplesGrs;
          totalSocPackedInSpokes += socPackedGrs;
          totalSafetyStockInSpokes += safetyStockGrs;
          totalUnassignedInSpokes += unassignedGrs;
          totalRecordExcessInSpokes += recordExcessGrs;
          totalPackedAppliedInSpokes += applied.appliedQty;
          totalPackedBeyondInSpokes += applied.beyondOrdersQty;
          totalWithoutNippleInSpokes += withoutNippleCartonsGrs;
          totalBalanceToPackInSpokes += balanceToPackGrs;
        }
      });

      const totalOrderDemand = Math.round(totalDemand * 100) / 100;
      const totalDispatched = Math.round(totalDispatchedInSpokes * 100) / 100;
      const netPendingOrder = Math.round(totalPendingOrderInSpokes * 100) / 100;
      const packedInCartonsFgr = Math.max(0, Math.round(totalPackedInSpokes * 100) / 100);
      const withoutNippleCartonsFgr = Math.max(0, Math.round(totalWithoutNippleInSpokes * 100) / 100);
      const remainingToPack = Math.max(0, Math.round(totalBalanceToPackInSpokes * 100) / 100);

      // 4. Current Unpacked Nipple Stock (WH-002) & Packable Balance (compare against remainingToPack without double-adding packedWithNipplesFgr)
      const currentFgStock = Math.max(0, Math.round((Number(nItem.finishedGoodsAvailable) || 0) * 100) / 100);
      const packableFromStockGrs = Math.round(Math.min(currentFgStock, remainingToPack) * 100) / 100;
      const totalAvailableStock = Math.round((packedInCartonsFgr + currentFgStock) * 100) / 100;

      // Net Nipple Shortage / Surplus: remainingToPack - currentUnpackedNippleStock
      const finalBalanceShortage = Math.round((remainingToPack - currentFgStock) * 100) / 100;
      const netDeficitRequired = Math.max(0, finalBalanceShortage);
      const stockSurplus = Math.max(0, Math.round((currentFgStock - remainingToPack) * 100) / 100);

      // Step 3 (Advanced 3-Month Sales Forecasting & Safety Stock Buffer)
      const rolling3MonthVolume = Math.round(Math.max(totalOrderDemand, Number(nItem.orderedQuantity) || 0, Number(nItem.deliveredQuantity) || 0) * 100) / 100;
      const monthlyAvgConsumption = Math.round((rolling3MonthVolume / 3) * 100) / 100;
      const trendMinMonthly = Math.round(monthlyAvgConsumption * 0.85);
      const trendMaxMonthly = Math.round(monthlyAvgConsumption * 1.15);
      const threeMonthForecast = Math.round(Math.max(rolling3MonthVolume * 1.1, remainingToPack + monthlyAvgConsumption));
      const safetyStockBuffer = Math.round(Math.max(monthlyAvgConsumption * 0.75, threeMonthForecast * 0.25, rolling3MonthVolume > 0 ? 500 : 0));
      const recommendedOrderQty = Math.round(netDeficitRequired + safetyStockBuffer);

      // Step 4 (Purchase Orders & Import Coverage)
      const linkedPurchaseOrders = poByItemCode.get(String(nItem.itemCode || '').trim().toUpperCase()) || [];
      const totalPoOrdered = Math.round(linkedPurchaseOrders.reduce((s, p) => s + (Number(p.orderedQuantity) || 0), 0) * 100) / 100;
      const totalPoReceived = Math.round(linkedPurchaseOrders.reduce((s, p) => s + (Number(p.receivedQuantity) || 0), 0) * 100) / 100;
      const openPoPendingQty = Math.round(linkedPurchaseOrders.reduce((s, p) => s + (Number(p.pendingQuantity) || 0), 0) * 100) / 100;
      const remainingImportRequirement = Math.max(0, Math.round((netDeficitRequired - openPoPendingQty) * 100) / 100);
      const remainingTargetImportReq = Math.max(0, Math.round((recommendedOrderQty - openPoPendingQty) * 100) / 100);

      // Step 5 (Hybrid 4-Month Advance Import Lead-Time Planning: Auto + Manual Monthly Usage Override)
      const cfg = nippleConfigById.get(String(nItem.itemId)) || {
        manualMonthlyUsageGrs: null,
        importLeadTimeMonths: 4,
        safetyBufferMonths: 1,
      };
      const manualMonthlyUsageGrs = cfg.manualMonthlyUsageGrs;
      const importLeadTimeMonths = Number(cfg.importLeadTimeMonths > 0 ? cfg.importLeadTimeMonths : 4);
      const safetyBufferMonths = Number(cfg.safetyBufferMonths >= 0 ? cfg.safetyBufferMonths : 1);
      const effectiveMonthlyUsage =
        manualMonthlyUsageGrs !== null && manualMonthlyUsageGrs > 0
          ? Math.round(manualMonthlyUsageGrs * 100) / 100
          : monthlyAvgConsumption;
      const usageSource: 'MANUAL' | 'AUTO' =
        manualMonthlyUsageGrs !== null && manualMonthlyUsageGrs > 0 ? 'MANUAL' : 'AUTO';

      const totalPipelineSupply = Math.round((currentFgStock + openPoPendingQty) * 100) / 100;
      const netAvailableAfterPendingOrders = Math.round((totalPipelineSupply - remainingToPack) * 100) / 100;
      const coverageMonths =
        effectiveMonthlyUsage > 0
          ? Number((netAvailableAfterPendingOrders / effectiveMonthlyUsage).toFixed(1))
          : 999;
      let projectedStockoutDate: string | null = null;
      if (effectiveMonthlyUsage > 0 && coverageMonths < 999) {
        const d = new Date();
        d.setUTCDate(d.getUTCDate() + Math.max(0, Math.round(coverageMonths * 30)));
        projectedStockoutDate = d.toISOString().slice(0, 10);
      }
      const targetCoverageMonths = Math.round((importLeadTimeMonths + safetyBufferMonths) * 100) / 100;
      const targetStockNeeded = Math.round(effectiveMonthlyUsage * targetCoverageMonths);
      const orderTodayQty = Math.max(0, Math.round(targetStockNeeded - netAvailableAfterPendingOrders));
      const reorderAlertStatus: 'ORDER_TODAY' | 'COVERED' =
        coverageMonths < importLeadTimeMonths || orderTodayQty > 0 ? 'ORDER_TODAY' : 'COVERED';

      return {
        itemId: nItem.itemId,
        itemCode: nItem.itemCode,
        itemName: nItem.itemName,
        uom: 'GRS',
        linkedSpokeSets,
        linkedPurchaseOrders,
        totalPoOrdered,
        totalPoReceived,
        openPoPendingQty,
        remainingImportRequirement,
        remainingTargetImportReq,
        manualMonthlyUsageGrs,
        importLeadTimeMonths,
        safetyBufferMonths,
        effectiveMonthlyUsage,
        usageSource,
        totalPipelineSupply,
        netAvailableAfterPendingOrders,
        coverageMonths,
        projectedStockoutDate,
        targetCoverageMonths,
        targetStockNeeded,
        orderTodayQty,
        reorderAlertStatus,
        totalDemand: totalOrderDemand,
        totalOrderDemand,
        totalDispatched,
        netPendingOrder,
        totalPackedInSpokes: packedInCartonsFgr,
        packedInCartonsFgr,
        packedWithNipplesFgr: packedInCartonsFgr,
        socPackedFgr: Math.round(totalSocPackedInSpokes * 100) / 100,
        safetyStockFullSetFgr: Math.round(totalSafetyStockInSpokes * 100) / 100,
        unassignedFullSetFgr: Math.round(totalUnassignedInSpokes * 100) / 100,
        packingRecordExcessFgr: Math.round(totalRecordExcessInSpokes * 100) / 100,
        packedAppliedFgr: Math.round(totalPackedAppliedInSpokes * 100) / 100,
        packedBeyondOrdersFgr: Math.round(totalPackedBeyondInSpokes * 100) / 100,
        withoutNippleCartonsFgr,
        remainingToPack,
        netPendingDemand: remainingToPack,
        fgStock: currentFgStock,
        currentFgStock,
        currentUnpackedNippleStock: currentFgStock,
        packableFromStockGrs,
        totalAvailableStock,
        baseQuantity: nItem.baseQuantity || 0,
        baseUom: nItem.baseUom || 'PCS',
        balance: finalBalanceShortage,
        finalBalanceShortage,
        netShortageOrSurplus: finalBalanceShortage,
        netDeficitRequired,
        stockSurplus,
        rolling3MonthVolume,
        monthlyAvgConsumption,
        trendMinMonthly,
        trendMaxMonthly,
        threeMonthForecast,
        safetyStockBuffer,
        recommendedOrderQty,
        status: finalBalanceShortage > 0 ? 'SHORTAGE' : finalBalanceShortage === 0 && remainingToPack > 0 ? 'EXACT' : 'SUFFICIENT',
      };
    }).sort((a, b) => String(a.itemCode || '').localeCompare(String(b.itemCode || '')));

    const result = {
      kpis: {
        totalSalesOrders,
        openOrders,
        ordersInProduction,
        finishedGoodsReady,
        pendingDelivery,
        deliveredOrders,
        totalOrderDemand,
        dispatchedVolume,
        netPendingOrders,
        availableFgStock,
        netDeficitForProduction,
        grossSales,
        invoicedAmount,
        returnCount,
        returnAmount,
        creditNotesCount,
        creditNoteAmount,
        netSales,
        paidAmount,
        outstandingAmount: reconciledOutstanding,
      },
      salesPipeline,
      customerSection: {
        topCustomersBySalesAmount,
        topCustomersByDeliveredQty,
        topCustomersByOutstanding,
        recentOrders,
        recentInvoices,
      },
      itemSection: {
        topSellingFinishedGoods,
        highestOrderedFinishedGoods,
        highestDeliveredFinishedGoods,
        finishedGoodsWithOpenOrders,
        finishedGoodsBelowSafetyStock,
        nippleAnalytics,
      },
      nippleAnalytics,
    };
    this.completedOrderIds.set(result, completedOrderIds);
    return result;
  }

  /**
   * 2. CUSTOMER-WISE SALES ANALYTICS
   */
  /**
   * Packed quantities per SOC, from `ProductionEntryService.findPackingSocSummaries`:
   * the one implementation behind Daily Packing Entry's `findPackingSocSummary`.
   * No division filter is passed: hand-packing rows are saved with
   * division_id = NULL; division isolation comes from the in-scope SOCs.
   */
  private async loadSocPackingSummaries(companyId: string, socNos: string[]): Promise<SocPackingSummaries> {
    const socs = Array.from(new Set(socNos.map((s) => String(s || '').trim()).filter(Boolean)));
    if (!this.productionEntryService || socs.length === 0) return {};
    return this.productionEntryService.findPackingSocSummaries(companyId, socs);
  }

  /** Packed GRS for one SOC line, by item code first (as Daily Packing Entry), then item id. */
  private packedGrsFor(
    summaries: SocPackingSummaries,
    socNo: unknown,
    itemId: unknown,
    itemCode?: unknown,
  ): number | undefined {
    const stats = summaries[String(socNo || '').trim()];
    if (!stats) return undefined;
    const hit = (itemCode ? stats[String(itemCode)] : undefined) || stats[String(itemId || '')];
    return hit ? Number(hit.packedGross) || 0 : undefined;
  }

  /**
   * Quotations carry no division. In a division-scoped view a quotation
   * belongs to the division when it was converted into one of the division's
   * sales orders, or when any of its lines is one of the division's items.
   * Returns null for unrestricted (company-wide) access.
   */
  private async quotationIdsInDivisionScope(
    companyId: string,
    allowedDivisionIds?: DivisionAccess,
  ): Promise<Set<string> | null> {
    if (isUnrestricted(allowedDivisionIds)) return null;
    const divisionIds = toDivisionList(allowedDivisionIds);
    if (divisionIds.length === 0) return new Set();
    const [scopedOrders, itemRows] = await Promise.all([
      this.orderRepo.find({
        where: narrowWhereByDivision({ companyId }, 'divisionId', allowedDivisionIds),
        select: ['id', 'quotationId'] as any,
      }),
      this.orderRepo.manager?.query
        ? this.orderRepo.manager
            .query(
              `SELECT DISTINCT qi.quotation_id
                 FROM erp_sales.quotation_items qi
                 JOIN public.items i ON i.id = qi.item_id
                WHERE i.division_id::text = ANY($1::text[])`,
              [divisionIds],
            )
            .catch(() => [])
        : Promise.resolve([]),
    ]);
    const ids = new Set<string>();
    (scopedOrders as any[]).forEach((o) => {
      if (o.quotationId) ids.add(String(o.quotationId));
    });
    (itemRows as any[]).forEach((r) => {
      if (r.quotation_id) ids.add(String(r.quotation_id));
    });
    return ids;
  }

  async getCustomerSocActivity(companyId: string, orderIds: string[], divisionIds?: string[]): Promise<Record<string, ItemActivityTotals>>;
  async getCustomerSocActivity(companyId: string, orderIds: string[], divisionIds: string[] | undefined, itemId: string): Promise<ItemActivity>;
  async getCustomerSocActivity(companyId: string, orderIds: string[], divisionIds?: string[], itemId?: string) {
    const { pairs } = await loadCustomerSocActivity(this.orderRepo.manager, companyId, orderIds, divisionIds, itemId);
    if (itemId) {
      const activity = pairs.get(orderIds[0] + '|' + itemId);
      if (!activity) throw new NotFoundException('SOC item not found');
      return activity;
    }

    return Object.fromEntries([...pairs].map(([key, { uom, packed, dispatched }]) => [key, { uom, packed, dispatched }]));
  }

  async getCustomerSalesAnalytics(
    companyId: string,
    filter?: SalesAnalyticsFilterDto,
    allowedDivisionIds?: DivisionAccess,
  ) {
    const { startDate, endDate } = this.resolveDateRange(filter);

    // Fetch all sales customers in company
    const salesCustomers = await this.salesCustomerRepo.find({
      where: { companyId },
    });

    // Fetch all master customers to reconcile names/codes
    const masterCustomers = await this.customerMasterRepo.find({
      where: { companyId },
    });
    const masterMapByName = new Map<string, Customer>();
    const masterMapByCode = new Map<string, Customer>();
    const masterMapById = new Map<string, Customer>();
    masterCustomers.forEach(c => {
      if (c.name) masterMapByName.set(c.name.trim().toLowerCase(), c);
      if (c.customerCode) masterMapByCode.set(c.customerCode.trim().toLowerCase(), c);
      masterMapById.set(c.id, c);
    });

    // Fetch orders, quotations, deliveries, delivery lines, invoices, returns, return lines
    const [orders, orderItems, quotations, allDeliveries, deliveryLines, allInvoices, allReturns, returnLines, prodOrders, ledgerEntries] = await Promise.all([
      this.orderRepo.find({ 
        where: narrowWhereByDivision({ companyId }, 'divisionId', allowedDivisionIds),
        relations: ['customer'],
      }),
      this.orderItemRepo.find(),
      this.quotationRepo.find({ where: { companyId } }),
      this.deliveryRepo.find({ where: { companyId } }),
      this.deliveryLineRepo.find(),
      this.invoiceRepo.find({ where: { companyId } }),
      this.returnRepo.find({ where: { companyId } }),
      this.returnLineRepo.find(),
      this.productionOrderRepo.find({ where: { companyId } }),
      this.ledgerRepo.find({ where: { companyId } }),
    ]);

    // Division scope: only documents raised against in-scope sales orders.
    const {
      deliveries,
      invoices,
      returns,
      restricted: divisionRestricted,
    } = scopeDocsToDivisionOrders(allowedDivisionIds, orders, {
      deliveries: allDeliveries,
      invoices: allInvoices,
      returns: allReturns,
    });

    const quotationScope = await this.quotationIdsInDivisionScope(companyId, allowedDivisionIds);

    // Map order lines by orderId
    const orderItemsByOrderId = new Map<string, SalesOrderItem[]>();
    orderItems.forEach(item => {
      const arr = orderItemsByOrderId.get(item.salesOrderId) || [];
      arr.push(item);
      orderItemsByOrderId.set(item.salesOrderId, arr);
    });

    // Map return lines by returnId
    const retLinesByRetId = new Map<string, SalesReturnLine[]>();
    returnLines.forEach(line => {
      const arr = retLinesByRetId.get(line.returnId) || [];
      arr.push(line);
      retLinesByRetId.set(line.returnId, arr);
    });

    // Map production completed by salesOrderItemId
    const prodBySoItem = new Map<string, number>();
    prodOrders.forEach(po => {
      if (po.salesOrderItemId) {
        prodBySoItem.set(po.salesOrderItemId, (prodBySoItem.get(po.salesOrderItemId) || 0) + (Number(po.completedQuantity) || 0));
      }
    });

    // Map delivery lines by deliveryId
    const delLinesByDelId = new Map<string, SalesDeliveryLine[]>();
    deliveryLines.forEach(line => {
      const arr = delLinesByDelId.get(line.deliveryId) || [];
      arr.push(line);
      delLinesByDelId.set(line.deliveryId, arr);
    });

    // Build unified customers list: start with salesCustomers
    const unifiedCustomers = new Map<string, { id: string; customerCode: string; companyName: string; creditDays?: number }>();
    salesCustomers.forEach(sc => {
      unifiedCustomers.set(sc.id, {
        id: sc.id,
        customerCode: sc.customerCode,
        companyName: sc.companyName,
        creditDays: sc.creditDays,
      });
    });

    // Filter committed orders only (exclude DRAFT, CANCELLED, VOID)
    const committedOrders = orders.filter(o => isCommittedOrderStatus(o.status));

    // Also inject any customer from orders that may not be in salesCustomers
    committedOrders.forEach(o => {
      if (o.customerId && !unifiedCustomers.has(o.customerId)) {
        const mc = masterMapById.get(o.customerId);
        const name = o.customer?.companyName || mc?.name || (o as any).customerName || 'Customer';
        const code = o.customer?.customerCode || mc?.customerCode || 'CUST';
        unifiedCustomers.set(o.customerId, {
          id: o.customerId,
          customerCode: code,
          companyName: name,
          creditDays: 30,
        });
      }
    });

    const results = Array.from(unifiedCustomers.values()).map(sc => {
      const master = masterMapByName.get((sc.companyName || '').trim().toLowerCase()) ||
                     masterMapByCode.get((sc.customerCode || '').trim().toLowerCase()) ||
                     masterMapById.get(sc.id);

      const cOrders = committedOrders.filter(o => 
        o.customerId === sc.id || 
        (master && o.customerId === master.id) ||
        (o.customer?.companyName && (sc.companyName || '').trim().toLowerCase() === o.customer.companyName.trim().toLowerCase())
      );
      const cQuotations = quotations.filter(
        q =>
          (q.customerId === sc.id || (master && q.customerId === master.id)) &&
          (!quotationScope || quotationScope.has(q.id)),
      );
      const cDeliveries = deliveries.filter(d => d.customerId === sc.id || (master && d.customerId === master.id));
      const cInvoices = invoices.filter(i => (i.customerId === sc.id || (master && i.customerId === master.id)) && i.status !== 'Cancelled');
      const cReturns = returns.filter(r => (r.customerId === sc.id || (master && r.customerId === master.id)) && isCommittedReturnStatus(r.status));
      const salesOrderAmount = cOrders.reduce((sum, o) => sum + (Number(o.totalAmount) || 0), 0);

      // Quantities and Item Diversity
      const custItemIds = new Set<string>();
      let orderedQuantity = 0;
      let producedQuantity = 0;
      let totalItemLines = 0;
      cOrders.forEach(o => {
        const items = orderItemsByOrderId.get(o.id) || [];
        totalItemLines += items.length;
        items.forEach(it => {
          if (it.itemId) custItemIds.add(it.itemId);
          orderedQuantity += Number(it.quantity) || 0;
          producedQuantity += prodBySoItem.get(it.id) || 0;
        });
      });

      let deliveredQuantity = 0;
      cDeliveries.forEach(d => {
        const lines = delLinesByDelId.get(d.id) || [];
        lines.forEach(l => {
          deliveredQuantity += Number(l.quantity) || 0;
        });
      });

      // Returns and Credit Notes
      let returnedQuantity = 0;
      cReturns.forEach(r => {
        const lines = retLinesByRetId.get(r.id) || [];
        lines.forEach(l => {
          returnedQuantity += Number(l.quantity) || 0;
        });
      });
      const returnAmount = cReturns.reduce((sum, r) => sum + (Number(r.totalAmount) || 0), 0);
      const creditNoteAmount = cReturns.filter(r => r.creditPosted).reduce((sum, r) => sum + (Number(r.totalAmount) || 0), 0);
      const creditNotesCount = cReturns.filter(r => Boolean(r.creditNoteNumber) || r.creditPosted).length;

      const invoicedAmount = cInvoices.reduce((sum, i) => sum + (Number(i.totalAmount) || 0), 0);
      const paidAmount = cInvoices.reduce((sum, i) => sum + (Number(i.paidAmount) || 0), 0);
      const netSoldQuantity = Math.max(0, deliveredQuantity - returnedQuantity);
      const netSales = Math.max(0, invoicedAmount - returnAmount);

      // Outstanding: credits (posted credit notes) reduce AR, not un-credited
      // return proposals. The ledger becomes authoritative only once it fully
      // covers this customer's invoices; legacy invoices predate ledger posting.
      let outstandingAmount = Math.max(0, invoicedAmount - paidAmount - creditNoteAmount);
      // The customer ledger spans every division, so it only overrides the
      // invoice-based balance in an unrestricted (company-wide) view.
      if (master && !divisionRestricted) {
        const cLedger = ledgerEntries.filter(l => l.customerId === master.id);
        const ledgerInvoiceDebits = cLedger
          .filter(l => l.documentType === CustomerDocumentType.SALES_INVOICE)
          .reduce((sum, l) => sum + (Number(l.debit) || 0), 0);
        if (cLedger.length > 0 && ledgerInvoiceDebits >= invoicedAmount) {
          const debits = cLedger.reduce((sum, l) => sum + (Number(l.debit) || 0), 0);
          const credits = cLedger.reduce((sum, l) => sum + (Number(l.credit) || 0), 0);
          outstandingAmount = Math.max(0, debits - credits);
        }
      }

      // Dates
      const orderDates = cOrders.map(o => o.orderDate).filter(Boolean).sort();
      const lastOrderDate = orderDates.length > 0 ? orderDates[orderDates.length - 1] : null;

      const delDates = cDeliveries.map(d => d.deliveryDate).filter(Boolean).sort();
      const lastDeliveryDate = delDates.length > 0 ? delDates[delDates.length - 1] : null;

      const invDates = cInvoices.map(i => i.invoiceDate).filter(Boolean).sort();
      const lastInvoiceDate = invDates.length > 0 ? invDates[invDates.length - 1] : null;

      const retDates = cReturns.map(r => r.returnDate).filter(Boolean).sort();
      const lastReturnDate = retDates.length > 0 ? retDates[retDates.length - 1] : null;
      const lastSaleDate = lastInvoiceDate || lastDeliveryDate || lastOrderDate;

      return {
        customerId: sc.id,
        masterCustomerId: master ? master.id : null,
        customerCode: sc.customerCode,
        customerName: sc.companyName,
        customerStatus: master ? master.status : 'ACTIVE',
        paymentTerms: master?.paymentTerms || 'Net 30 Days',
        totalQuotations: cQuotations.length,
        totalSalesOrders: cOrders.length,
        totalItemsCount: custItemIds.size,
        itemCount: custItemIds.size,
        totalItemLines,
        uom: 'GRS',
        salesOrderAmount,
        orderedQuantity,
        producedQuantity,
        deliveredQuantity,
        returnedQuantity,
        netSoldQuantity,
        invoicedAmount,
        returnAmount,
        creditNoteAmount,
        netSales,
        paidAmount,
        creditNotesCount,
        outstandingAmount: Math.max(0, outstandingAmount),
        lastOrderDate,
        lastDeliveryDate,
        lastInvoiceDate,
        lastSaleDate,
        lastReturnDate,
      };
    });

    // In a division view, list only customers with activity in that division.
    const scopedResults = divisionRestricted
      ? results.filter(
          (r) =>
            r.totalSalesOrders > 0 ||
            r.deliveredQuantity > 0 ||
            r.invoicedAmount > 0 ||
            (r.returnedQuantity || 0) > 0 ||
            (r.returnAmount || 0) > 0,
        )
      : results;

    const sortedResults = scopedResults.sort((a, b) => {
      if (b.totalSalesOrders !== a.totalSalesOrders) {
        return b.totalSalesOrders - a.totalSalesOrders;
      }
      const bVal = b.invoicedAmount || b.salesOrderAmount || 0;
      const aVal = a.invoicedAmount || a.salesOrderAmount || 0;
      if (bVal !== aVal) return bVal - aVal;
      return a.customerName.localeCompare(b.customerName);
    });

    if (filter?.search) {
      const q = filter.search.toLowerCase();
      return sortedResults.filter(r => r.customerName.toLowerCase().includes(q) || r.customerCode.toLowerCase().includes(q));
    }

    return sortedResults;
  }

  /**
   * 3. ITEM-WISE SALES ANALYSIS
   * Sellable Finished Goods Only
   */
  async getItemSalesAnalysis(
    companyId: string,
    filter?: SalesAnalyticsFilterDto,
    allowedDivisionIds?: DivisionAccess,
  ) {
    // Sellable FG Items only (exclude Raw Materials, Chemicals, Packaging, Spare Parts, Machinery, Consumables)
    const rawItems = await this.itemRepo.find({
      where: { companyId, itemType: ItemType.FINISHED_GOOD },
      relations: ['baseUom', 'salesUom'],
    });

    const nonSellableTypes = [
      ItemType.RAW_MATERIAL,
      ItemType.PACKAGING_MATERIAL,
      ItemType.SPARE_PART,
      ItemType.CONSUMABLE,
      ItemType.SERVICE,
      ItemType.ASSET,
      ItemType.OTHER,
      ItemType.WORK_IN_PROGRESS,
      ItemType.SEMI_FINISHED,
    ];

    const items = rawItems.filter(item => {
      if (item.itemType === ItemType.FINISHED_GOOD) return true;
      if (item.isSellable && !nonSellableTypes.includes(item.itemType as any)) return true;
      return false;
    });

    if (items.length === 0) return [];

    const itemIds = items.map(i => i.id);

    const [orderItems, deliveryLines, returnLines, allReturns, prodOrders, balances, orders, withoutNippleRows, deliveryHeaders] = await Promise.all([
      this.orderItemRepo.createQueryBuilder('soi')
        .where('soi.itemId IN (:...itemIds)', { itemIds })
        .getMany(),
      this.deliveryLineRepo.createQueryBuilder('sdl')
        .where('sdl.itemId IN (:...itemIds)', { itemIds })
        .getMany(),
      this.returnLineRepo.createQueryBuilder('srl')
        .where('srl.itemId IN (:...itemIds)', { itemIds })
        .getMany(),
      this.returnRepo.find({ where: { companyId }, select: ['id', 'status'] }),
      this.productionOrderRepo.createQueryBuilder('po')
        .where('po.companyId = :companyId', { companyId })
        .andWhere('po.productId IN (:...itemIds)', { itemIds })
        .getMany(),
      this.balanceRepo.createQueryBuilder('ib')
        .where('ib.companyId = :companyId', { companyId })
        .andWhere('ib.itemId IN (:...itemIds)', { itemIds })
        .getMany(),
      this.orderRepo.find({ where: narrowWhereByDivision({ companyId }, 'divisionId', allowedDivisionIds), select: ['id', 'orderNumber', 'customerId', 'orderDate', 'divisionId', 'status'] as any }),
      // Packed spoke-set batches, the same sources Daily Packing Entry reads:
      // hand-packing entries + opening-stock packed batches (stock_ledger) that
      // name a customer / SOC / Safety Stock. classifyPackingBatch() buckets them.
      this.orderRepo.manager?.query
        ? this.orderRepo.manager
            .query(
              `SELECT pe.item_id, pe.packing_mode, pe.remarks,
                      COALESCE(pe.actual_quantity, 0) AS qty
               FROM public.production_entries pe
               WHERE pe.company_id = $1
                 AND pe.deleted_at IS NULL
                 AND pe.is_active = true
                 AND (pe.machine_no ILIKE 'HAND-PACK%' OR pe.remarks ILIKE '%[HAND PACKING]%'
                      OR pe.packing_mode = 'WITHOUT_NIPPLE' OR pe.remarks ILIKE '%WITHOUT_NIPPLE%')
               UNION ALL
               SELECT sl.item_id, NULL AS packing_mode, sl.notes AS remarks,
                      COALESCE(sl.quantity, 0) AS qty
               FROM public.stock_ledger sl
               WHERE sl.company_id = $1
                 AND sl.reference_type IN ('PRODUCTION_ITEM_OPEN_STOCK', 'PRODUCTION_STOCK_ADJUSTMENT', 'OPENING_STOCK')
                 AND UPPER(sl.direction) = 'IN'
                 AND COALESCE(sl.quantity, 0) > 0
                 AND (sl.notes ILIKE '%Customer:%' OR sl.notes ILIKE '%SOC:%' OR sl.notes ILIKE '%safety%stock%')`,
              // No division filter: hand-packing rows have division_id = NULL.
              [companyId],
            )
            .catch(() => [])
        : Promise.resolve([]),
      // Delivery headers: only confirmed (non-draft/cancelled/void, non-deleted)
      // deliveries count as dispatched, and only against their own SOC.
      this.deliveryRepo
        ? this.deliveryRepo.find({ where: { companyId }, select: ['id', 'salesOrderId', 'status'] as any }).catch(() => [])
        : Promise.resolve([]),
    ]);

    const packingRows: any[] = Array.isArray(withoutNippleRows) ? withoutNippleRows : [];
    const withoutNippleBaseByItem = new Map<string, number>();
    for (const r of packingRows) {
      if (!r.item_id) continue;
      if (!isOpenWithoutNipplePacking({ packingMode: r.packing_mode, remarks: r.remarks })) continue;
      const k = String(r.item_id);
      withoutNippleBaseByItem.set(k, (withoutNippleBaseByItem.get(k) || 0) + Math.max(0, Number(r.qty) || 0));
    }

    const deliveryHeaderById = new Map<string, any>();
    for (const d of (deliveryHeaders || []) as any[]) {
      if (d && d.id) deliveryHeaderById.set(String(d.id), d);
    }

    // Only committed returns (approved or later) may reduce returned quantities/values;
    // DRAFT/SUBMITTED return lines are proposals and are excluded.
    const committedReturnIds = new Set(
      allReturns.filter(r => isCommittedReturnStatus(r.status)).map(r => r.id),
    );

    // Only committed orders (exclude DRAFT, CANCELLED, VOID) are counted in demand & analytics
    const committedOrders = orders.filter(o => isCommittedOrderStatus(o.status));
    const committedOrderIdSet = new Set(committedOrders.map(o => o.id));

    const orderCustMap = new Map<string, string>();
    const orderDateMap = new Map<string, string>();
    committedOrders.forEach(o => {
      orderCustMap.set(o.id, o.customerId);
      if (o.orderDate) orderDateMap.set(o.id, o.orderDate);
    });

    const orderStatusById = new Map<string, string>();
    committedOrders.forEach(o => orderStatusById.set(o.id, String(o.status || '')));

    // Each delivery line dispatches against the SOC written on the line ("[SOC: ...]"),
    // falling back to the delivery header — the same rule delivery confirmation uses to
    // credit shipped quantities, and the one Customer Analytics applies.
    const socNoIndex = buildSocNoIndex(
      (orders as any[]).map(o => ({ orderId: o.id, orderNumber: String(o.orderNumber || '') })),
    );
    const dispatchLines = deliveryLines.map(dl => {
      const hdr = deliveryHeaderById.get(String(dl.deliveryId));
      return {
        salesOrderId: resolveDeliveryLineOrderId(hdr?.salesOrderId || null, (dl as any).description, socNoIndex),
        deliveryStatus: hdr ? String(hdr.status || '') : 'VOID',
        deleted: !hdr,
        itemKey: String(dl.itemId || ''),
        qty: Number(dl.quantity) || 0,
      };
    });

    // Canonical SOC position (identical rule to Customer Analytics' reconcileCustomerSocContracts):
    // pending per SOC line = Delivered/Closed ? 0 : max(0, ordered - confirmed deliveries of THAT SOC).
    const socPositionByItem = computeSocPositionByItem(
      orderItems
        .filter(oi => committedOrderIdSet.has(oi.salesOrderId))
        .map(oi => ({
          salesOrderId: oi.salesOrderId,
          orderStatus: orderStatusById.get(oi.salesOrderId) || '',
          itemKey: String(oi.itemId || ''),
          orderedQty: Number(oi.quantity) || 0,
        })),
      dispatchLines,
    );

    // Packed w/ Nipple = SOC-allocated full sets awaiting dispatch + Safety Stock full sets;
    // Without Nipple = batches held in Safety Stock for nipples (Daily Packing Entry queue).
    // Batches are in the item's base unit; convert to the sales unit used by SOC lines.
    const itemById = new Map(items.map(i => [i.id, i]));
    const toSalesUnit = (itemId: string, qty: number) => {
      const it: any = itemById.get(itemId);
      const base = it?.baseUom?.code || 'PCS';
      return this.convertQty(Number(qty) || 0, base, it?.salesUom?.code || base);
    };
    const spokeBatches = packingRows
      .filter(r => r.item_id && itemById.has(String(r.item_id)))
      .map(r => ({
        itemKey: String(r.item_id),
        remarks: r.remarks,
        packingMode: r.packing_mode,
        qty: toSalesUnit(String(r.item_id), Number(r.qty) || 0),
      }));
    const socReadyByItem = computeSocReadyToDispatchByItem(
      (orders as any[]).map(o => ({
        orderId: o.id,
        orderNumber: String(o.orderNumber || ''),
        customerKey: String(o.customerId || ''),
        status: String(o.status || ''),
      })),
      orderItems.map(oi => ({
        salesOrderId: oi.salesOrderId,
        orderStatus: orderStatusById.get(oi.salesOrderId) || '',
        itemKey: String(oi.itemId || ''),
        orderedQty: Number(oi.quantity) || 0,
      })),
      dispatchLines,
      spokeBatches
        .filter(b => classifyPackingBatch(b) === 'SOC')
        .map(b => ({ socNo: packingSocTag(b.remarks), itemKey: b.itemKey, qty: b.qty }))
        .filter(b => b.socNo),
    );
    // Without Nipple batches are never received into the FG Dispatch Warehouse, so a spoke
    // set's on-hand balance is full-set stock only (stock ledger / inventory_balances).
    const fullSetOnHandByItem = new Map<string, number>();
    for (const it of items as any[]) {
      const isSpoke = Boolean(
        (it.name && String(it.name).includes('_')) || String(it.itemCode || '').toUpperCase().startsWith('SPI-FG-SPK-'),
      );
      if (!isSpoke) continue;
      const onHandBase = balances
        .filter(b => b.itemId === it.id)
        .reduce((sum, b) => sum + (Number(b.onHand) || 0), 0);
      fullSetOnHandByItem.set(it.id, Math.max(0, Math.round(toSalesUnit(it.id, onHandBase) * 100) / 100));
    }
    const packedPositionByItem = computeSpokePackedPositionByItem(spokeBatches, socReadyByItem, fullSetOnHandByItem);
    // "Produced" for packed (GRS) items = packed against the in-scope SOCs,
    // exactly as Daily Packing Entry reports it.
    const socPacking = await this.loadSocPackingSummaries(
      companyId,
      committedOrders.map(o => String(o.orderNumber || '')),
    );

    // Division scope: a delivery line counts only when it dispatches against an
    // in-scope sales order, and only the division's items are listed (an
    // unassigned item is listed when it has activity in the division).
    const divisionRestricted = !isUnrestricted(allowedDivisionIds);
    const scopedDivisionIds = new Set(toDivisionList(allowedDivisionIds));
    const scopedOrderIdSet = new Set((orders as any[]).map(o => String(o.id)));
    const scopedDeliveryLineIds = new Set<string>();
    if (divisionRestricted) {
      deliveryLines.forEach((dl, idx) => {
        const orderId = dispatchLines[idx]?.salesOrderId;
        if (orderId && scopedOrderIdSet.has(String(orderId))) scopedDeliveryLineIds.add(String(dl.id));
      });
    }

    const itemRows = items.map(item => {
      const curOrderItems = orderItems.filter(oi => oi.itemId === item.id && committedOrderIdSet.has(oi.salesOrderId));
      const curDelLines = deliveryLines.filter(dl => {
        if (dl.itemId !== item.id) return false;
        if (divisionRestricted && !scopedDeliveryLineIds.has(String(dl.id))) return false;
        // Draft / cancelled / void / deleted deliveries never left the warehouse.
        if (deliveryHeaderById.size === 0) return true;
        const hdr = deliveryHeaderById.get(String(dl.deliveryId));
        return Boolean(hdr) && !['DRAFT', 'CANCELLED', 'VOID'].includes(String(hdr.status || '').toUpperCase());
      });
      const curReturnLines = returnLines.filter(rl => rl.itemId === item.id && committedReturnIds.has(rl.returnId));
      const curProdOrders = prodOrders.filter(po => po.productId === item.id);
      const curBalances = balances.filter(b => b.itemId === item.id);

      // Customer count
      const custSet = new Set<string>();
      curOrderItems.forEach(oi => {
        const cId = orderCustMap.get(oi.salesOrderId);
        if (cId) custSet.add(cId);
      });

      const baseUomCode = item.baseUom?.code || 'PCS';
      const salesUomCode = item.salesUom?.code || baseUomCode || 'GRS';

      const orderedQuantity = curOrderItems.reduce((sum, oi) => sum + (Number(oi.quantity) || 0), 0);
      const shippedFromOrderItems = curOrderItems.reduce((sum, oi) => sum + (Number((oi as any).shippedQuantity) || 0), 0);
      const deliveredFromLines = curDelLines.reduce((sum, dl) => sum + (Number(dl.quantity) || 0), 0);
      const deliveredQuantity = Math.max(deliveredFromLines, shippedFromOrderItems);
      const returnedQuantity = curReturnLines.reduce((sum, rl) => sum + (Number(rl.quantity) || 0), 0);
      const producedQuantityBase = curProdOrders.reduce((sum, po) => sum + (Number(po.completedQuantity) || 0), 0);
      let canonicalPackedGrs: number | undefined;
      for (const soc of Object.keys(socPacking)) {
        const packed = this.packedGrsFor(socPacking, soc, item.id, item.itemCode);
        if (packed !== undefined) canonicalPackedGrs = (canonicalPackedGrs || 0) + packed;
      }
      const producedQuantity =
        canonicalPackedGrs !== undefined && String(salesUomCode).toUpperCase() === 'GRS'
          ? Math.round(canonicalPackedGrs * 100) / 100
          : Math.round(this.convertQty(producedQuantityBase, baseUomCode, salesUomCode) * 100) / 100;
      
      const isSpokeSetItem = Boolean(
        (item.name && item.name.includes('_')) ||
          (item.itemCode && item.itemCode.toUpperCase().startsWith('SPI-FG-SPK-')),
      );
      const rawOnHandBase = Math.max(0, curBalances.reduce((sum, b) => sum + (Number(b.onHand) || 0), 0));
      const positiveOnHandBase = Math.max(0, curBalances.reduce((sum, b) => sum + Math.max(0, Number(b.onHand) || 0), 0));
      // FG Dispatch Warehouse holds full sets only: Without Nipple batches are never received
      // there (production-entry service), so nothing is subtracted from the on-hand balance.
      const withoutNippleBase = Math.max(0, withoutNippleBaseByItem.get(item.id) || 0);
      const verifiedWithNippleBase = rawOnHandBase;
      const withNippleFgrAvailable = Math.max(
        0,
        Math.round(this.convertQty(verifiedWithNippleBase, baseUomCode, salesUomCode) * 100) / 100,
      );
      const withoutNippleFgrGrs = Math.max(
        0,
        Math.round(this.convertQty(withoutNippleBase, baseUomCode, salesUomCode) * 100) / 100,
      );

      // For loose Nipple / non-spoke items, sum positive warehouse on_hand balances (e.g. WH-002) clamped >= 0
      const rawAvailableBase = isSpokeSetItem
        ? verifiedWithNippleBase
        : positiveOnHandBase;
      const finishedGoodsAvailable = isSpokeSetItem
        ? withNippleFgrAvailable
        : Math.max(0, Math.round(this.convertQty(positiveOnHandBase, baseUomCode, salesUomCode) * 100) / 100);

      const socPosition = socPositionByItem.get(item.id) || { orderedQty: 0, dispatchedQty: 0, pendingQty: 0 };
      const pendingOrderQuantity = socPosition.pendingQty;
      const socDispatchedQuantity = socPosition.dispatchedQty;
      const packedPosition = packedPositionByItem.get(item.id);
      const socPackedReadyQuantity = packedPosition?.socPackedQty || 0;
      const safetyStockFullSetQuantity = packedPosition?.safetyStockQty || 0;
      const unassignedFullSetQuantity = packedPosition?.unassignedQty || 0;
      const packingRecordExcessQuantity = packedPosition?.recordExcessQty || 0;
      const socPackedRecordQuantity = packedPosition?.socRecordQty || 0;
      const safetyStockRecordQuantity = packedPosition?.safetyRecordQty || 0;
      const packedWithNippleQuantity = packedPosition?.packedWithNippleQty || 0;
      const withoutNippleHeldQuantity = packedPosition?.withoutNippleQty || 0;

      const netSoldQuantity = Math.max(0, deliveredQuantity - returnedQuantity);
      const salesAmount = curDelLines.reduce((sum, dl) => sum + (Number(dl.lineTotal) || 0), 0);
      const returnValue = curReturnLines.reduce((sum, rl) => sum + (Number(rl.lineTotal) || 0), 0);
      const netSalesValue = Math.max(0, salesAmount - returnValue);
      const averageSellingPrice = netSoldQuantity > 0 ? netSalesValue / netSoldQuantity : 0;

      // Last sale date
      const saleDates = curOrderItems
        .map(oi => orderDateMap.get(oi.salesOrderId))
        .filter(Boolean)
        .sort();
      const lastSaleDate = saleDates.length > 0 ? saleDates[saleDates.length - 1] : null;

      // Automated Stock Inventory, Shortage & 3-Month Sales Forecasting
      const packedInCartonsFgr = Math.round(Math.max(0, producedQuantity - deliveredQuantity) * 100) / 100;
      const currentFgStock = finishedGoodsAvailable;
      const totalAvailableStock = Math.round((packedInCartonsFgr + currentFgStock) * 100) / 100;
      const netPendingDemand = Math.round(Math.max(0, orderedQuantity - deliveredQuantity) * 100) / 100;
      const finalBalanceShortage = Math.round((netPendingDemand - totalAvailableStock) * 100) / 100;
      const netDeficitRequired = Math.max(0, finalBalanceShortage);

      const rolling3MonthVolume = Math.round(Math.max(orderedQuantity, deliveredQuantity, producedQuantity) * 100) / 100;
      const monthlyAvgConsumption = Math.round((rolling3MonthVolume / 3) * 100) / 100;
      const trendMinMonthly = Math.round(monthlyAvgConsumption * 0.85);
      const trendMaxMonthly = Math.round(monthlyAvgConsumption * 1.15);
      const threeMonthForecast = Math.round(Math.max(rolling3MonthVolume * 1.1, netPendingDemand + monthlyAvgConsumption));
      const configuredSafety = Number(item.safetyStockLevel) || 0;
      const safetyStockBuffer = Math.round(Math.max(configuredSafety, monthlyAvgConsumption * 0.75, threeMonthForecast * 0.25, rolling3MonthVolume > 0 ? 500 : 0));
      const recommendedOrderQty = Math.round(netDeficitRequired + safetyStockBuffer);

      return {
        itemId: item.id,
        itemCode: item.itemCode,
        itemName: item.name,
        itemType: item.itemType || 'FINISHED_GOOD',
        uom: salesUomCode,
        salesUom: salesUomCode,
        baseUom: baseUomCode,
        baseQuantity: rawAvailableBase,
        baseProducedQuantity: producedQuantityBase,
        customerCount: custSet.size,
        orderedQuantity,
        producedQuantity,
        finishedGoodsAvailable,
        fgAvailable: finishedGoodsAvailable,
        withNippleFgrAvailable,
        withoutNippleFgrGrs,
        pendingOrderQuantity,
        socDispatchedQuantity,
        socPackedReadyQuantity,
        safetyStockFullSetQuantity,
        unassignedFullSetQuantity,
        packingRecordExcessQuantity,
        socPackedRecordQuantity,
        safetyStockRecordQuantity,
        packedWithNippleQuantity,
        withoutNippleHeldQuantity,
        withoutNippleBatchCount: packedPosition?.withoutNippleBatches || 0,
        safetyStockBatchCount: packedPosition?.safetyStockBatches || 0,
        withoutNippleCartonCount: packedPosition?.withoutNippleCartons || 0,
        safetyStockCartonCount: packedPosition?.safetyStockCartons || 0,
        packedInCartonsFgr,
        currentFgStock,
        totalAvailableStock,
        netPendingDemand,
        finalBalanceShortage,
        netDeficitRequired,
        rolling3MonthVolume,
        monthlyAvgConsumption,
        trendMinMonthly,
        trendMaxMonthly,
        threeMonthForecast,
        safetyStockBuffer,
        recommendedOrderQty,
        deliveredQuantity,
        invoicedQuantity: deliveredQuantity,
        returnedQuantity,
        netSoldQuantity,
        salesAmount,
        salesValue: salesAmount,
        invoicedValue: salesAmount,
        returnAmount: returnValue,
        returnValue,
        netSalesValue,
        averageSellingPrice: Math.round(averageSellingPrice * 100) / 100,
        lastSaleDate,
        __itemDivisionId: (item as any).divisionId || null,
      };
    });

    return itemRows
      .filter(row => {
        if (!divisionRestricted) return true;
        if (row.__itemDivisionId) return scopedDivisionIds.has(String(row.__itemDivisionId));
        return row.orderedQuantity > 0 || row.deliveredQuantity > 0 || row.returnedQuantity > 0;
      })
      .map(({ __itemDivisionId, ...row }) => row);
  }

  /**
   * 4. CUSTOMER × ITEM MATRIX
   */
  async getCustomerItemMatrix(
    companyId: string,
    filter?: SalesAnalyticsFilterDto,
    allowedDivisionIds?: DivisionAccess,
  ) {
    const [salesCustomers, items, orders, orderItems, deliveryLines, allInvoices, allDeliveries, allReturns, returnLines, prodOrders] = await Promise.all([
      this.salesCustomerRepo.find({ where: { companyId } }),
      this.itemRepo.find({ where: { companyId }, relations: ['baseUom', 'salesUom'] }),
      this.orderRepo.find({ where: narrowWhereByDivision({ companyId }, 'divisionId', allowedDivisionIds) }),
      this.orderItemRepo.find(),
      this.deliveryLineRepo.find(),
      this.invoiceRepo.find({ where: { companyId } }),
      this.deliveryRepo.find({ where: { companyId } }),
      this.returnRepo.find({ where: { companyId } }),
      this.returnLineRepo.find(),
      this.productionOrderRepo.find({ where: { companyId } }),
    ]);

    // Division scope: only documents raised against in-scope sales orders.
    const { deliveries, invoices, returns } = scopeDocsToDivisionOrders(allowedDivisionIds, orders, {
      deliveries: allDeliveries,
      invoices: allInvoices,
      returns: allReturns,
    });

    // Production completed quantity mapped by sales order line
    const prodBySoItem = new Map<string, number>();
    prodOrders.forEach(po => {
      if (po.salesOrderItemId) {
        prodBySoItem.set(po.salesOrderItemId, (prodBySoItem.get(po.salesOrderItemId) || 0) + (Number(po.completedQuantity) || 0));
      }
    });

    const custMap = new Map(salesCustomers.map(c => [c.id, c]));
    const itemMap = new Map(items.map(i => [i.id, i]));
    const committedOrders = orders.filter(o => isCommittedOrderStatus(o.status));
    const orderMap = new Map(committedOrders.map(o => [o.id, o]));
    const delMap = new Map(deliveries.map(d => [d.id, d]));
    const retMap = new Map(returns.map(r => [r.id, r]));

    const matrix = new Map<string, MatrixCell>();

    // 1. Accumulate orders
    orderItems.forEach(oi => {
      if (!oi.itemId) return;
      const order = orderMap.get(oi.salesOrderId);
      if (!order) return;
      const cust = custMap.get(order.customerId);
      const item = itemMap.get(oi.itemId);
      if (!cust || !item) return;

      const key = `${cust.id}:${item.id}`;
      let cell = matrix.get(key);
      if (!cell) {
        cell = {
          customerId: cust.id,
          customerCode: cust.customerCode,
          customerName: cust.companyName,
          itemId: item.id,
          itemCode: item.itemCode,
          itemName: item.name,
          uom: item.salesUom?.code || item.baseUom?.code || 'GRS',
          ordered: 0,
          produced: 0,
          delivered: 0,
          returned: 0,
          netSold: 0,
          invoiced: 0,
          paid: 0,
          outstanding: 0,
        };
        matrix.set(key, cell);
      }
      cell.ordered += Number(oi.quantity) || 0;
      cell.produced += prodBySoItem.get(oi.id) || 0; // actual production completion (not shipped qty)
    });

    // 2. Accumulate deliveries
    deliveryLines.forEach(dl => {
      if (!dl.itemId) return;
      const delivery = delMap.get(dl.deliveryId);
      if (!delivery) return;
      const cust = custMap.get(delivery.customerId);
      const item = itemMap.get(dl.itemId);
      if (!cust || !item) return;

      const key = `${cust.id}:${item.id}`;
      let cell = matrix.get(key);
      if (!cell) {
        cell = {
          customerId: cust.id,
          customerCode: cust.customerCode,
          customerName: cust.companyName,
          itemId: item.id,
          itemCode: item.itemCode,
          itemName: item.name,
          uom: item.salesUom?.code || item.baseUom?.code || 'GRS',
          ordered: 0,
          produced: 0,
          delivered: 0,
          returned: 0,
          netSold: 0,
          invoiced: 0,
          paid: 0,
          outstanding: 0,
        };
        matrix.set(key, cell);
      }
      cell.delivered += Number(dl.quantity) || 0;
      cell.invoiced += Number(dl.lineTotal) || 0;
    });

    // 3. Accumulate returns
    returnLines.forEach(rl => {
      if (!rl.itemId) return;
      const ret = retMap.get(rl.returnId);
      if (!ret || !isCommittedReturnStatus(ret.status)) return;
      const cust = custMap.get(ret.customerId);
      const item = itemMap.get(rl.itemId);
      if (!cust || !item) return;

      const key = `${cust.id}:${item.id}`;
      let cell = matrix.get(key);
      if (!cell) {
        cell = {
          customerId: cust.id,
          customerCode: cust.customerCode,
          customerName: cust.companyName,
          itemId: item.id,
          itemCode: item.itemCode,
          itemName: item.name,
          uom: item.salesUom?.code || item.baseUom?.code || 'GRS',
          ordered: 0,
          produced: 0,
          delivered: 0,
          returned: 0,
          netSold: 0,
          invoiced: 0,
          paid: 0,
          outstanding: 0,
        };
        matrix.set(key, cell);
      }
      cell.returned += Number(rl.quantity) || 0;
    });

    // Allocate invoice payments and posted credit notes to matrix cells.
    // Sales invoices are header-only (no per-item lines), so money columns are
    // distributed by each cell's share of the customer's delivered value; this
    // keeps the invoiced column reconciled with actual invoice headers instead
    // of raw delivery line totals, and makes paid/outstanding non-zero.
    const invByCust = new Map<string, { invoiced: number; paid: number }>();
    invoices.filter(i => i.status !== 'Cancelled').forEach(i => {
      const cur = invByCust.get(i.customerId) || { invoiced: 0, paid: 0 };
      cur.invoiced += Number(i.totalAmount) || 0;
      cur.paid += Number(i.paidAmount) || 0;
      invByCust.set(i.customerId, cur);
    });
    const creditByCust = new Map<string, number>();
    returns
      .filter(r => isCommittedReturnStatus(r.status) && r.creditPosted)
      .forEach(r => {
        creditByCust.set(r.customerId, (creditByCust.get(r.customerId) || 0) + (Number(r.totalAmount) || 0));
      });

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const allCells = Array.from(matrix.values());
    const deliveredValueByCust = new Map<string, number>();
    allCells.forEach(c => {
      deliveredValueByCust.set(c.customerId, (deliveredValueByCust.get(c.customerId) || 0) + (Number(c.invoiced) || 0));
    });

    let resultList = allCells.map(c => {
      const deliveredValue = Number(c.invoiced) || 0;
      const inv = invByCust.get(c.customerId);
      const custDeliveredValue = deliveredValueByCust.get(c.customerId) || 0;

      let invoiced = 0;
      let paid = 0;
      let outstanding = 0;
      if (inv && custDeliveredValue > 0) {
        const share = deliveredValue / custDeliveredValue;
        invoiced = round2(inv.invoiced * share);
        paid = round2(Math.min(inv.invoiced * share, inv.paid * share));
        const creditShare = round2((creditByCust.get(c.customerId) || 0) * share);
        outstanding = Math.max(0, round2(invoiced - paid - creditShare));
      }

      return {
        ...c,
        invoiced,
        paid,
        outstanding,
        netSold: Math.max(0, c.delivered - c.returned),
      };
    });

    if (filter?.customerId) {
      resultList = resultList.filter(r => r.customerId === filter.customerId);
    }
    if (filter?.itemId) {
      resultList = resultList.filter(r => r.itemId === filter.itemId);
    }

    return resultList;
  }

  /**
   * 5. CUSTOMER RANKINGS
   * Dynamic metric ranking
   */
  async getCustomerRankings(
    companyId: string,
    metric: CustomerRankingMetric,
    filter?: SalesAnalyticsFilterDto,
    allowedDivisionIds?: DivisionAccess,
  ) {
    const analytics = await this.getCustomerSalesAnalytics(companyId, filter, allowedDivisionIds);

    const sorted = [...analytics].sort((a, b) => {
      switch (metric) {
        case CustomerRankingMetric.SALES_AMOUNT:
          return b.invoicedAmount - a.invoicedAmount;
        case CustomerRankingMetric.DELIVERED_QTY:
          return b.deliveredQuantity - a.deliveredQuantity;
        case CustomerRankingMetric.INVOICED_AMOUNT:
          return b.invoicedAmount - a.invoicedAmount;
        case CustomerRankingMetric.PAID_AMOUNT:
          return b.paidAmount - a.paidAmount;
        case CustomerRankingMetric.OUTSTANDING_AMOUNT:
          return b.outstandingAmount - a.outstandingAmount;
        case CustomerRankingMetric.ORDER_COUNT:
        default:
          return b.totalSalesOrders - a.totalSalesOrders;
      }
    });

    return sorted.map((c, idx) => {
      let metricValue = 0;
      switch (metric) {
        case CustomerRankingMetric.SALES_AMOUNT:
        case CustomerRankingMetric.INVOICED_AMOUNT:
          metricValue = c.invoicedAmount;
          break;
        case CustomerRankingMetric.DELIVERED_QTY:
          metricValue = c.deliveredQuantity;
          break;
        case CustomerRankingMetric.PAID_AMOUNT:
          metricValue = c.paidAmount;
          break;
        case CustomerRankingMetric.OUTSTANDING_AMOUNT:
          metricValue = c.outstandingAmount;
          break;
        case CustomerRankingMetric.ORDER_COUNT:
          metricValue = c.totalSalesOrders;
          break;
      }

      return {
        rank: idx + 1,
        customerId: c.customerId,
        customerCode: c.customerCode,
        customerName: c.customerName,
        metric,
        metricValue,
        orders: c.totalSalesOrders,
        delivered: c.deliveredQuantity,
        invoiced: c.invoicedAmount,
        paid: c.paidAmount,
        outstanding: c.outstandingAmount,
      };
    });
  }

  /**
   * 6. SALES ORDER FULFILLMENT ANALYSIS
   */
  async getOrderFulfillmentAnalysis(
    companyId: string,
    filter?: SalesAnalyticsFilterDto,
    allowedDivisionIds?: DivisionAccess,
  ) {
    const rawOrders = await this.orderRepo.find({
      where: narrowWhereByDivision({ companyId }, 'divisionId', allowedDivisionIds),
      relations: ['customer', 'items', 'items.item', 'items.item.baseUom', 'items.item.salesUom'],
      order: { orderDate: 'DESC' },
    });
    const orders = rawOrders.filter(o => isCommittedOrderStatus(o.status));

    // Shipped quantities from confirmed deliveries (line-level and header-level SOC)
    const shippedRows = this.orderRepo.manager?.query
      ? await this.orderRepo.manager.query(
          `SELECT sd.delivery_number, so.order_number as header_soc,
                  sdl.item_id, sdl.description, sdl.quantity
           FROM erp_sales.sales_delivery_lines sdl
           JOIN erp_sales.sales_deliveries sd ON sd.id = sdl.delivery_id
           LEFT JOIN erp_sales.sales_orders so ON so.id = sd.sales_order_id
           WHERE sd.status IN ('CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED')`
        )
      : [];
    const shippedBySocItem = new Map<string, number>();
    const shippedBySoc = new Map<string, number>();
    for (const r of shippedRows) {
      const socMatch = r.description?.match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+|[0-9A-Za-z-]+)/i);
      const soc = socMatch ? socMatch[1].trim() : r.header_soc;
      if (!soc) continue;
      const qty = Number(r.quantity) || 0;
      shippedBySoc.set(soc, (shippedBySoc.get(soc) || 0) + qty);
      if (r.item_id) {
        const key = `${soc}__${r.item_id}`;
        shippedBySocItem.set(key, (shippedBySocItem.get(key) || 0) + qty);
      }
    }

    // Packed quantity per SOC and item: the canonical Daily Packing Entry rows
    // (HAND-PACK entries + opening-stock packing), so this tab matches it exactly.
    const socPacking = await this.loadSocPackingSummaries(
      companyId,
      orders.map(o => String(o.orderNumber || '')),
    );

    // Production orders linked (fallback)
    const prodOrders = await this.productionOrderRepo.find({
      where: { companyId },
    });
    const prodBySoItem = new Map<string, number>();
    prodOrders.forEach(po => {
      if (po.salesOrderItemId) {
        prodBySoItem.set(po.salesOrderItemId, (prodBySoItem.get(po.salesOrderItemId) || 0) + (Number(po.completedQuantity) || 0));
      }
    });

    return orders.map(order => {
      const isOrderDelivered = String(order.status).trim().toLowerCase() === 'delivered' || String(order.status).trim().toLowerCase() === 'closed';
      let orderedQuantity = 0;
      let deliveredQuantity = 0;
      let producedQuantity = 0;
      let fgAvailable = 0;

      const itemBreakdowns = (order.items || []).map(item => {
        const itemOrdered = Number(item.quantity) || 0;
        const isItemDelivered = isOrderDelivered || String(item.status).trim().toLowerCase() === 'delivered';

        let itemDelivered = shippedBySocItem.get(`${order.orderNumber}__${item.itemId}`) ?? Number(item.shippedQuantity || 0);
        const rawItemProduced =
          this.packedGrsFor(socPacking, order.orderNumber, item.itemId, (item as any).item?.itemCode) ??
          (prodBySoItem.get(item.id) || 0);
        
        // Fulfillment production allocated to this order: at least what was shipped, capped at ordered requirement
        let itemProduced = Math.min(itemOrdered, Math.max(itemDelivered, rawItemProduced));
        let itemRemaining = Math.max(0, itemOrdered - itemDelivered);
        // FG available ready for this order: produced minus already delivered, capped by remaining needed
        let itemAvailable = Math.max(0, Math.min(itemRemaining, itemProduced - itemDelivered));

        // THE ULTIMATE RULE:
        // If Order Status = Delivered, then DELIVERED quantity must equal ORDERED quantity,
        // and REMAINING must automatically reduce to 0.
        if (isItemDelivered) {
          itemDelivered = itemOrdered;
          itemProduced = Math.max(itemOrdered, rawItemProduced);
          itemRemaining = 0;
          itemAvailable = 0;
        }

        orderedQuantity += itemOrdered;
        deliveredQuantity += itemDelivered;
        producedQuantity += itemProduced;
        fgAvailable += itemAvailable;

        return {
          itemId: item.itemId,
          itemCode: item.item?.itemCode || 'N/A',
          itemName: item.item?.name || item.description || 'N/A',
          orderedQuantity: Math.round(itemOrdered * 100) / 100,
          producedQuantity: Math.round(itemProduced * 100) / 100,
          finishedGoodsAvailable: Math.round(itemAvailable * 100) / 100,
          deliveredQuantity: Math.round(itemDelivered * 100) / 100,
          remainingDeliveryQuantity: Math.round(itemRemaining * 100) / 100,
          fulfillmentPercentage: itemOrdered > 0 ? (isItemDelivered ? 100 : Math.min(100, Math.round((itemDelivered / itemOrdered) * 100))) : 0,
        };
      });

      // Order-level fallbacks if item lines didn't capture all
      if (!isOrderDelivered) {
        if (shippedBySoc.has(order.orderNumber)) {
          const rawShip = shippedBySoc.get(order.orderNumber) || 0;
          if (rawShip > deliveredQuantity) {
            deliveredQuantity = Math.min(orderedQuantity, rawShip);
          }
        }
      } else {
        deliveredQuantity = orderedQuantity;
        producedQuantity = Math.max(orderedQuantity, producedQuantity);
        fgAvailable = 0;
      }

      const remainingDeliveryQuantity = isOrderDelivered ? 0 : Math.max(0, orderedQuantity - deliveredQuantity);
      const fulfillmentPercentage = isOrderDelivered ? 100 : (orderedQuantity > 0 ? Math.min(100, Math.round((deliveredQuantity / orderedQuantity) * 100)) : 0);
      const effectiveStatus = isOrderDelivered ? 'Delivered' : (fulfillmentPercentage >= 100 ? 'Delivered' : fulfillmentPercentage > 0 ? 'Processing' : order.status);

      return {
        orderId: order.id,
        orderNumber: order.orderNumber,
        customerId: order.customerId,
        customerName: order.customer?.companyName || 'N/A',
        orderDate: order.orderDate,
        status: effectiveStatus,
        orderedQuantity: Math.round(orderedQuantity * 100) / 100,
        producedQuantity: Math.round(producedQuantity * 100) / 100,
        finishedGoodsAvailable: Math.round(fgAvailable * 100) / 100,
        deliveredQuantity: Math.round(deliveredQuantity * 100) / 100,
        remainingDeliveryQuantity: Math.round(remainingDeliveryQuantity * 100) / 100,
        fulfillmentPercentage,
        items: itemBreakdowns,
      };
    });
  }

  /**
   * Order Fulfillment period activity: what was actually packed (Daily Packing
   * Entry HAND-PACK batches, in each item's sales unit) and actually dispatched
   * (confirmed / shipped / delivered delivery notes) between the period dates,
   * in the division scope. "All Time" has no date bounds.
   */
  async getFulfillmentPeriodActivity(
    companyId: string,
    filter?: SalesAnalyticsFilterDto,
    allowedDivisionIds?: DivisionAccess,
  ) {
    const { startDate, endDate } = this.resolveDateRange(filter);
    const scope = isUnrestricted(allowedDivisionIds) ? null : toDivisionList(allowedDivisionIds);
    const manager = typeof this.orderRepo.manager?.query === 'function' ? this.orderRepo.manager : null;
    const [packRows, dispatchRows]: [any[], any[]] = manager
      ? await Promise.all([
          manager
            .query(
              `SELECT pe.remarks, pe.actual_quantity::float AS pcs, bu.code AS base_uom, su.code AS sales_uom
                 FROM public.production_entries pe
                 JOIN public.items i ON i.id = pe.item_id
                 LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
                 LEFT JOIN public.uoms su ON su.id = i.sales_uom_id
                WHERE pe.company_id = $1
                  AND pe.is_active = true
                  AND pe.machine_no ILIKE 'HAND-PACK%'
                  AND UPPER(COALESCE(i.item_type, '')) = 'FINISHED_GOOD'
                  AND ($2::text[] IS NULL OR COALESCE(pe.division_id, i.division_id)::text = ANY($2::text[]))
                  AND ($3::date IS NULL OR pe.entry_date >= $3::date)
                  AND ($4::date IS NULL OR pe.entry_date <= $4::date)`,
              [companyId, scope, startDate || null, endDate || null],
            )
            .catch(() => []),
          manager
            .query(
              `SELECT sd.id AS delivery_id, sdl.quantity::float AS qty
                 FROM erp_sales.sales_delivery_lines sdl
                 JOIN erp_sales.sales_deliveries sd ON sd.id = sdl.delivery_id
                 LEFT JOIN erp_sales.sales_orders so ON so.id = sd.sales_order_id
                 LEFT JOIN public.items i ON i.id = sdl.item_id
                WHERE sd.company_id = $1
                  AND sd.deleted_at IS NULL
                  AND sd.status IN ('CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED')
                  AND ($2::text[] IS NULL OR COALESCE(so.division_id, i.division_id)::text = ANY($2::text[]))
                  AND ($3::date IS NULL OR sd.delivery_date::date >= $3::date)
                  AND ($4::date IS NULL OR sd.delivery_date::date <= $4::date)`,
              [companyId, scope, startDate || null, endDate || null],
            )
            .catch(() => []),
        ])
      : [[], []];

    let packedQty = 0;
    let packedCartons = 0;
    for (const r of packRows) {
      const pcs = Number(r.pcs) || 0;
      const salesUom = String(r.sales_uom || r.base_uom || 'PCS').toUpperCase();
      packedQty +=
        salesUom === 'GRS' || salesUom === 'GROSS'
          ? packingGrossOf(r.remarks, pcs)
          : this.convertQty(pcs, r.base_uom || 'PCS', r.sales_uom || r.base_uom || 'PCS');
      packedCartons += packingCartonsOf(r.remarks, pcs);
    }
    const dispatchedQty = dispatchRows.reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
    return {
      period: filter?.period || null,
      startDate: startDate || null,
      endDate: endDate || null,
      packedQty: Math.round(packedQty * 100) / 100,
      packedCartons: Math.round(packedCartons),
      packingBatches: packRows.length,
      dispatchedQty: Math.round(dispatchedQty * 100) / 100,
      deliveryNotes: new Set(dispatchRows.map((r) => String(r.delivery_id))).size,
    };
  }

  /**
   * FGR Available: live ready finished goods by customer, SOC, item and packing
   * style (see `computeFgrAvailable`). Only rows with ready stock above zero.
   */
  async getFgrAvailable(
    companyId: string,
    allowedDivisionIds?: DivisionAccess,
    opts: { excludeDeliveryId?: string } = {},
  ) {
    const manager = typeof this.orderRepo.manager?.query === 'function' ? this.orderRepo.manager : null;
    if (!manager) return [];
    const rawOrders = await this.orderRepo.find({
      where: narrowWhereByDivision({ companyId }, 'divisionId', allowedDivisionIds),
      relations: ['customer', 'items'],
    });
    const openOrders = rawOrders
      .filter((o) => isCommittedOrderStatus(o.status))
      .filter((o) => !['delivered', 'closed', 'cancelled'].includes(String(o.status || '').trim().toLowerCase()))
      .map((o) => ({
        socNo: String(o.orderNumber || ''),
        customerId: o.customerId || null,
        customerName: o.customer?.companyName || 'N/A',
        unitPriceByItem: new Map(
          (o.items || [])
            .filter((it: any) => it.itemId && Number(it.unitPrice) > 0)
            .map((it: any) => [String(it.itemId), Number(it.unitPrice)] as [string, number]),
        ),
      }));

    const [entryRows, stockRows, shippedRows, balanceRows]: [any[], any[], any[], any[]] = await Promise.all([
      manager.query(
        `SELECT pe.item_id AS "itemId", i.item_code AS "itemCode", i.name AS "itemName",
                su.code AS "salesUom", bu.code AS "baseUom",
                pe.remarks, pe.packing_mode AS "packingMode", pe.actual_quantity::float AS pcs,
                COALESCE(pe.entry_date, pe.created_at) AS "packedAt",
                COALESCE(pe.division_id, i.division_id) AS "divisionId"
           FROM public.production_entries pe
           JOIN public.items i ON i.id = pe.item_id
           LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
           LEFT JOIN public.uoms su ON su.id = i.sales_uom_id
          WHERE pe.company_id = $1 AND pe.is_active = true AND pe.machine_no ILIKE 'HAND-PACK%'
            AND UPPER(COALESCE(i.item_type, '')) = 'FINISHED_GOOD'
            AND (pe.remarks ILIKE '%SOC%' OR pe.remarks ILIKE '%SAFETY%')
          ORDER BY COALESCE(pe.entry_date, pe.created_at), pe.created_at`,
        [companyId],
      ),
      manager.query(
        `SELECT sl.item_id AS "itemId", i.item_code AS "itemCode", i.name AS "itemName",
                su.code AS "salesUom", bu.code AS "baseUom",
                sl.notes AS remarks, NULL AS "packingMode", sl.quantity::float AS pcs,
                COALESCE(sl.transaction_date, sl.created_at) AS "packedAt",
                i.division_id AS "divisionId"
           FROM public.stock_ledger sl
           JOIN public.items i ON i.id = sl.item_id
           LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
           LEFT JOIN public.uoms su ON su.id = i.sales_uom_id
          WHERE sl.company_id = $1
            AND sl.reference_type IN ('PRODUCTION_ITEM_OPEN_STOCK', 'PRODUCTION_STOCK_ADJUSTMENT', 'OPENING_STOCK')
            AND COALESCE(sl.direction, 'IN') = 'IN'
            AND UPPER(COALESCE(i.item_type, '')) = 'FINISHED_GOOD'
            AND (sl.notes ILIKE '%SOC%' OR sl.notes ILIKE '%SAFETY%')`,
        [companyId],
      ),
      manager.query(
        `SELECT so.order_number AS header_soc, sdl.item_id, sdl.description, sdl.quantity::float AS qty,
                sdl.packing_style
           FROM erp_sales.sales_delivery_lines sdl
           JOIN erp_sales.sales_deliveries sd ON sd.id = sdl.delivery_id
           LEFT JOIN erp_sales.sales_orders so ON so.id = sd.sales_order_id
          WHERE sd.company_id = $1 AND sd.deleted_at IS NULL
            AND sd.status IN ('CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED')
            AND ($2::uuid IS NULL OR sd.id <> $2::uuid)`,
        [companyId, isUuidLike(opts.excludeDeliveryId) ? opts.excludeDeliveryId : null],
      ),
      manager.query(
        `SELECT b.item_id AS "itemId", i.item_code AS "itemCode", i.name AS "itemName",
                su.code AS "salesUom", bu.code AS "baseUom", i.division_id AS "divisionId",
                COALESCE(NULLIF(i.selling_price, 0), i.cost_price, 0)::float AS price,
                SUM(b.on_hand)::float AS "onHand"
           FROM public.inventory_balances b
           JOIN public.items i ON i.id = b.item_id
           LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
           LEFT JOIN public.uoms su ON su.id = i.sales_uom_id
          WHERE b.company_id = $1
            AND UPPER(COALESCE(i.item_type, '')) = 'FINISHED_GOOD'
          GROUP BY b.item_id, i.item_code, i.name, su.code, bu.code, i.division_id, i.selling_price, i.cost_price`,
        [companyId],
      ),
    ]);

    // Same SOC attribution as Order Fulfillment: the line's own [SOC: …] tag, else the header SOC.
    // Lines with a packing style are deducted from that style first; legacy lines FIFO.
    const dispatchedBySocItem = new Map<string, number>();
    const dispatchedBySocItemStyle = new Map<string, number>();
    for (const r of shippedRows) {
      const socMatch = r.description?.match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+|[0-9A-Za-z-]+)/i);
      const soc = normalizeSocNo(socMatch ? socMatch[1].trim() : r.header_soc);
      if (!soc || !r.item_id) continue;
      const style = String(r.packing_style || '').trim();
      const target = style ? dispatchedBySocItemStyle : dispatchedBySocItem;
      const key = style ? `${soc}__${r.item_id}__${packingStyleKey(style)}` : `${soc}__${r.item_id}`;
      target.set(key, (target.get(key) || 0) + (Number(r.qty) || 0));
    }

    const toBatch = (r: any): FgrPackingBatch => {
      const pcs = Number(r.pcs) || 0;
      const salesUom = String(r.salesUom || r.baseUom || 'GRS').toUpperCase();
      const isGross = salesUom === 'GRS' || salesUom === 'GROSS';
      return {
        itemId: String(r.itemId),
        itemCode: r.itemCode,
        itemName: r.itemName,
        uom: isGross ? 'GRS' : salesUom,
        remarks: String(r.remarks || ''),
        packingMode: r.packingMode,
        packedAt: r.packedAt,
        qty: isGross
          ? packingGrossOf(r.remarks, pcs)
          : this.convertQty(pcs, r.baseUom || 'PCS', r.salesUom || r.baseUom || 'PCS'),
        pcs,
        cartons: packingCartonsOf(r.remarks, pcs),
        weightKg: packingWeightKgOf(r.remarks),
        divisionId: r.divisionId ? String(r.divisionId) : null,
      };
    };

    // Live warehouse on-hand per FG item, in its sales unit: the FGR total per item equals it.
    const warehouseByItem = new Map<string, FgrWarehouseStock>();
    const itemPriceById = new Map<string, number>();
    for (const r of balanceRows) {
      if (Number(r.price) > 0) itemPriceById.set(String(r.itemId), Number(r.price));
      const pcs = Math.max(0, Number(r.onHand) || 0);
      const salesUom = String(r.salesUom || r.baseUom || 'PCS').toUpperCase();
      warehouseByItem.set(String(r.itemId), {
        itemId: String(r.itemId),
        itemCode: r.itemCode,
        itemName: r.itemName,
        uom: salesUom === 'GROSS' ? 'GRS' : salesUom,
        qty: Math.round(this.convertQty(pcs, r.baseUom || 'PCS', r.salesUom || r.baseUom || 'PCS') * 100) / 100,
        pcs,
        divisionId: r.divisionId ? String(r.divisionId) : null,
      });
    }

    const rows = computeFgrAvailable({
      openOrders,
      batches: [...stockRows, ...entryRows].map(toBatch),
      dispatchedBySocItem,
      dispatchedBySocItemStyle,
      scopeDivisionIds: isUnrestricted(allowedDivisionIds)
        ? null
        : new Set(toDivisionList(allowedDivisionIds).map(String)),
      warehouseByItem,
      itemPriceById,
    });

    // Item-master conversions with every row (coil / carton size, weight per unit), so the
    // Sales screen needs no separate /items read, which needs item.view and can be refused.
    const itemIds = Array.from(new Set(rows.map((r) => r.itemId).filter(isUuidLike)));
    const masterRows: any[] = itemIds.length
      ? await manager.query(
          `SELECT i.id, i.packaging_size::float AS "packagingSize", i.packaging_unit AS "packagingUnit",
                  i.weight_per_piece::float AS "weightPerPiece", i.weight_per_meter::float AS "weightPerMeter",
                  i.finished_weight_per_meter::float AS "finishedWeightPerMeter"
             FROM public.items i
            WHERE i.company_id = $1 AND i.id = ANY($2::uuid[])`,
          [companyId, itemIds],
        )
      : [];
    const masterById = new Map(masterRows.map((m) => [String(m.id), m]));
    return rows.map((r) => {
      const m = masterById.get(r.itemId);
      return {
        ...r,
        itemMaster: m
          ? {
              id: r.itemId,
              packagingSize: m.packagingSize ?? null,
              packagingUnit: m.packagingUnit ?? null,
              weightPerPiece: m.weightPerPiece ?? null,
              weightPerMeter: m.weightPerMeter ?? null,
              finishedWeightPerMeter: m.finishedWeightPerMeter ?? null,
            }
          : null,
      };
    });
  }

  /**
   * Ready packing styles of one SOC item, from FGR Available (all divisions):
   * what a Sales Delivery line may dispatch per style. `excludeDeliveryId`
   * leaves that delivery's own confirmed lines out of the deduction.
   */
  async getSocItemPackingStyles(
    companyId: string,
    socNo: string,
    itemId: string,
    opts: { excludeDeliveryId?: string } = {},
  ): Promise<Array<{ packingStyle: string; readyCartons: number; readyQty: number; uom: string }>> {
    const soc = normalizeSocNo(socNo);
    if (!soc || !itemId) return [];
    const rows = await this.getFgrAvailable(companyId, undefined, opts);
    return rows
      .filter((r) => !r.isSafetyStock && r.itemId === itemId && normalizeSocNo(r.socNo) === soc)
      .map((r) => ({ packingStyle: r.packingStyle, readyCartons: r.readyCartons, readyQty: r.readyQty, uom: r.uom }));
  }

  /**
   * 7. FINISHED GOODS AVAILABILITY & SAFETY STOCK PLANNING
   * Required Stock = Open Sales Orders + Safety Stock
   * Projected Balance = Available FG Stock - Required Stock
   * Status: ABOVE_REQUIREMENT, AT_REQUIREMENT, BELOW_REQUIREMENT, SHORTAGE
   */
  async getFinishedGoodsAvailability(
    companyId: string,
    filter?: SalesAnalyticsFilterDto,
    allowedDivisionIds?: DivisionAccess,
  ) {
    const rawItems = await this.itemRepo.find({
      where: { companyId, itemType: ItemType.FINISHED_GOOD },
      relations: ['baseUom', 'salesUom'],
    });

    const nonSellableTypes = [
      ItemType.RAW_MATERIAL,
      ItemType.PACKAGING_MATERIAL,
      ItemType.SPARE_PART,
      ItemType.CONSUMABLE,
      ItemType.SERVICE,
      ItemType.ASSET,
      ItemType.OTHER,
      ItemType.WORK_IN_PROGRESS,
      ItemType.SEMI_FINISHED,
    ];

    const items = rawItems.filter(item => {
      if (item.itemType === ItemType.FINISHED_GOOD) return true;
      if (item.isSellable && !nonSellableTypes.includes(item.itemType as any)) return true;
      return false;
    });

    if (items.length === 0) return [];

    const itemIds = items.map(i => i.id);

    const [balances, orderItems, orders] = await Promise.all([
      this.balanceRepo.createQueryBuilder('ib')
        .where('ib.companyId = :companyId', { companyId })
        .andWhere('ib.itemId IN (:...itemIds)', { itemIds })
        .getMany(),
      this.orderItemRepo.createQueryBuilder('soi')
        .where('soi.itemId IN (:...itemIds)', { itemIds })
        .getMany(),
      this.orderRepo.find({
        where: narrowWhereByDivision({ companyId }, 'divisionId', allowedDivisionIds),
        select: ['id', 'status', 'divisionId'],
      }),
    ]);

    // Active orders
    const activeOrderIds = new Set(
      orders.filter(o => !['Delivered', 'Cancelled', 'Closed'].includes(o.status)).map(o => o.id),
    );

    // Division scope: demand only from in-scope sales orders; list only the
    // division's items (unassigned items when they carry in-scope demand).
    const divisionRestricted = !isUnrestricted(allowedDivisionIds);
    const scopedDivisionIds = new Set(toDivisionList(allowedDivisionIds));
    const scopedOrderIds = new Set(orders.map(o => o.id));

    const openQtyByItem = new Map<string, number>();
    const totalOrdByItem = new Map<string, number>();
    orderItems.forEach(oi => {
      if (!oi.itemId) return;
      if (divisionRestricted && !scopedOrderIds.has(oi.salesOrderId)) return;
      totalOrdByItem.set(oi.itemId, (totalOrdByItem.get(oi.itemId) || 0) + (Number(oi.quantity) || 0));
      if (activeOrderIds.has(oi.salesOrderId)) {
        const remaining = Math.max(0, (Number(oi.quantity) || 0) - (Number(oi.shippedQuantity) || 0));
        openQtyByItem.set(oi.itemId, (openQtyByItem.get(oi.itemId) || 0) + remaining);
      }
    });

    const stockByItem = new Map<string, { onHand: number; reserved: number; available: number }>();
    balances.forEach(b => {
      const cur = stockByItem.get(b.itemId) || { onHand: 0, reserved: 0, available: 0 };
      cur.onHand += Number(b.onHand) || 0;
      cur.reserved += Number(b.reserved) || 0;
      cur.available += Number(b.available) || 0;
      stockByItem.set(b.itemId, cur);
    });

    const visibleItems = divisionRestricted
      ? items.filter((item: any) =>
          item.divisionId ? scopedDivisionIds.has(String(item.divisionId)) : totalOrdByItem.has(item.id),
        )
      : items;

    return visibleItems.map(item => {
      const stock = stockByItem.get(item.id) || { onHand: 0, reserved: 0, available: 0 };
      const baseUomCode = item.baseUom?.code || 'PCS';
      const salesUomCode = item.salesUom?.code || baseUomCode || 'GRS';

      const onHand = Math.round(this.convertQty(stock.onHand, baseUomCode, salesUomCode) * 100) / 100;
      const reserved = Math.round(this.convertQty(stock.reserved, baseUomCode, salesUomCode) * 100) / 100;
      const available = Math.round(this.convertQty(stock.available, baseUomCode, salesUomCode) * 100) / 100;

      const totalOrderDemand = totalOrdByItem.get(item.id) || 0;
      const openSalesOrderQuantity = openQtyByItem.get(item.id) || 0;
      const safetyStock = Number(item.safetyStockLevel) || 0;
      const requiredStock = openSalesOrderQuantity + safetyStock;
      const projectedBalance = available - requiredStock;

      // Step 1 & Step 2: Total Available Stock & Final Balance / Shortage
      const packedInCartonsFgr = reserved;
      const currentFgStock = available;
      const totalAvailableStock = Math.round((packedInCartonsFgr + currentFgStock) * 100) / 100;
      const finalBalanceShortage = Math.round((openSalesOrderQuantity - totalAvailableStock) * 100) / 100;
      const netDeficitRequired = Math.max(0, finalBalanceShortage);

      // Step 3: 3-Month Sales Forecast & Automated Safety Stock Buffer
      const rolling3MonthVolume = Math.round(Math.max(totalOrderDemand, openSalesOrderQuantity) * 100) / 100;
      const monthlyAvgConsumption = Math.round((rolling3MonthVolume / 3) * 100) / 100;
      const trendMinMonthly = Math.round(monthlyAvgConsumption * 0.85);
      const trendMaxMonthly = Math.round(monthlyAvgConsumption * 1.15);
      const threeMonthForecast = Math.round(Math.max(rolling3MonthVolume * 1.1, openSalesOrderQuantity + monthlyAvgConsumption));
      const safetyStockBuffer = Math.round(Math.max(safetyStock, monthlyAvgConsumption * 0.75, threeMonthForecast * 0.25, rolling3MonthVolume > 0 ? 500 : 0));
      const recommendedOrderQty = Math.round(netDeficitRequired + safetyStockBuffer);

      let status = 'ABOVE_REQUIREMENT';
      if (available <= 0 || onHand < openSalesOrderQuantity) {
        status = 'SHORTAGE';
      } else if (projectedBalance < 0) {
        status = 'BELOW_REQUIREMENT';
      } else if (projectedBalance === 0) {
        status = 'AT_REQUIREMENT';
      }

      return {
        itemId: item.id,
        itemCode: item.itemCode,
        itemName: item.name,
        uom: salesUomCode,
        salesUom: salesUomCode,
        baseUom: baseUomCode,
        baseQuantity: stock.available,
        currentFgStock: onHand,
        physicalStock: onHand,
        onHand,
        reservedStock: reserved,
        reserved,
        availableStock: available,
        available,
        packedInCartonsFgr,
        totalAvailableStock,
        totalOrderDemand,
        openSalesOrderQuantity,
        netPendingDemand: openSalesOrderQuantity,
        demand: openSalesOrderQuantity,
        safetyStock,
        safetyStockBuffer,
        requiredStock,
        projectedBalance,
        finalBalanceShortage,
        netDeficitRequired,
        rolling3MonthVolume,
        monthlyAvgConsumption,
        trendMinMonthly,
        trendMaxMonthly,
        threeMonthForecast,
        recommendedOrderQty,
        status,
        inventoryHealth: status,
      };
    });
  }

  /**
   * 8. CUSTOMER OUTSTANDING REPORT
   */
  async getCustomerOutstandingReport(
    companyId: string,
    filter?: { outstandingOnly?: boolean },
    allowedDivisionIds?: DivisionAccess,
  ) {
    // PROMPT #27 — an outstanding balance is money owed on an invoice, and the
    // invoice belongs to a division. Both the invoice and return sets are
    // therefore scoped through their source order; otherwise this report would
    // disclose another division's receivables in full.
    const invoiceQb = this.invoiceRepo.createQueryBuilder('si')
      .leftJoin('si.salesOrder', 'outOrder')
      .where('si.companyId = :companyId', { companyId });
    applyDivisionScopeFilter(invoiceQb as any, 'outOrder.divisionId', allowedDivisionIds);
    const returnQb = this.returnRepo.createQueryBuilder('sr')
      .leftJoin('sr.salesOrder', 'outReturnOrder')
      .where('sr.companyId = :companyId', { companyId });
    applyDivisionScopeFilter(returnQb as any, 'outReturnOrder.divisionId', allowedDivisionIds);

    const [customers, invoices, returns, masterCustomers] = await Promise.all([
      this.salesCustomerRepo.find({ where: { companyId } }),
      invoiceQb.getMany(),
      returnQb.getMany(),
      this.customerMasterRepo.find({ where: { companyId } }),
    ]);

    // Master customer lookup for real payment terms / status (name, then code)
    const masterByName = new Map<string, Customer>();
    const masterByCode = new Map<string, Customer>();
    masterCustomers.forEach(mc => {
      customerNameMatchKeys(mc.name).forEach(k => { if (!masterByName.has(k)) masterByName.set(k, mc); });
      customerNameMatchKeys(mc.legalName).forEach(k => { if (!masterByName.has(k)) masterByName.set(k, mc); });
      const code = normalizeCustomerName(mc.customerCode);
      if (code) masterByCode.set(code, mc);
    });

    // Posted credit notes reduce outstanding
    const creditByCust = new Map<string, number>();
    returns
      .filter(r => isCommittedReturnStatus(r.status) && r.creditPosted)
      .forEach(r => {
        creditByCust.set(r.customerId, (creditByCust.get(r.customerId) || 0) + (Number(r.totalAmount) || 0));
      });

    const report = customers.map(c => {
      const cInvoices = invoices.filter(i => i.customerId === c.id && i.status !== 'Cancelled');
      const invoiceCount = cInvoices.length;
      const invoiceAmount = cInvoices.reduce((sum, i) => sum + (Number(i.totalAmount) || 0), 0);
      const paidAmount = cInvoices.reduce((sum, i) => sum + (Number(i.paidAmount) || 0), 0);
      const creditAmount = creditByCust.get(c.id) || 0;
      const outstanding = Math.max(0, invoiceAmount - paidAmount - creditAmount);

      const invDates = cInvoices.map(i => i.invoiceDate).filter(Boolean).sort();
      const oldestOutstandingDate = invDates.length > 0 ? invDates[0] : null;
      const latestInvoiceDate = invDates.length > 0 ? invDates[invDates.length - 1] : null;

      const keys = customerNameMatchKeys(c.companyName);
      const master = keys.map(k => masterByName.get(k)).find(Boolean)
        || masterByCode.get(normalizeCustomerName(c.customerCode));

      return {
        customerId: c.id,
        customerCode: c.customerCode,
        customerName: c.companyName,
        invoiceCount,
        invoiceAmount,
        paidAmount,
        creditAmount,
        outstanding,
        oldestOutstandingDate,
        latestInvoiceDate,
        paymentTerms: master?.paymentTerms || null,
        customerStatus: master?.status || null,
      };
    });

    // In a division view, list only customers invoiced in that division.
    if (!isUnrestricted(allowedDivisionIds)) {
      const inDivision = report.filter(r => r.invoiceCount > 0 || r.outstanding !== 0);
      return filter?.outstandingOnly ? inDivision.filter(r => r.outstanding > 0) : inDivision;
    }

    if (filter?.outstandingOnly) {
      return report.filter(r => r.outstanding > 0);
    }

    return report;
  }

  /**
   * 8. TIME-PHASED NIPPLE IMPORT SHIPMENT PROJECTION & AUTO-REORDER MATRIX
   */
  async getNippleShipmentPlan(
    companyId: string,
    options?: {
      safetyMonths?: number;
      horizonDate?: string;
      includeFgrStock?: boolean;
      asOfDate?: string;
    },
    allowedDivisionIds?: DivisionAccess,
  ) {
    const safetyMonths = Number(options?.safetyMonths || 4);
    const includeFgrStock = Boolean(options?.includeFgrStock);
    const todayIso = options?.asOfDate
      ? String(options.asOfDate).slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    const defaultHorizon = new Date(`${todayIso}T00:00:00Z`);
    defaultHorizon.setUTCMonth(defaultHorizon.getUTCMonth() + Math.round(safetyMonths));
    const horizonDate = options?.horizonDate
      ? String(options.horizonDate).slice(0, 10)
      : defaultHorizon.toISOString().slice(0, 10);

    const dashboard = await this.getSalesDashboard(
      companyId,
      { period: SalesAnalyticsPeriod.ALL },
      allowedDivisionIds,
    );
    const nippleAnalytics: any[] = dashboard?.nippleAnalytics || dashboard?.itemSection?.nippleAnalytics || [];

    const toIsoDate = (val: any): string => {
      if (!val) return todayIso;
      if (val instanceof Date) return val.toISOString().slice(0, 10);
      return String(val).slice(0, 10);
    };

    const daysBetween = (startIso: string, endIso: string): number => {
      const d1 = new Date(`${toIsoDate(startIso)}T00:00:00Z`).getTime();
      const d2 = new Date(`${toIsoDate(endIso)}T00:00:00Z`).getTime();
      if (isNaN(d1) || isNaN(d2)) return 0;
      return Math.max(0, Math.round((d2 - d1) / (1000 * 60 * 60 * 24)));
    };

    // Build chronological open shipment milestones across all Nipple items
    const shipmentMap = new Map<
      string,
      {
        poId: string;
        poNumber: string;
        fileNumber: string;
        lcTtNumber: string | null;
        vendorName: string;
        etaDate: string;
        etdDate: string | null;
        orderDate: string | null;
        importStage: string;
        status: string;
        purchaseOrigin: string;
        vesselName: string | null;
        containerNumber: string | null;
        totalShipmentQtyGrs: number;
        itemQuantities: Record<string, number>;
      }
    >();

    for (const nItem of nippleAnalytics) {
      const code = String(nItem.itemCode || '').trim().toUpperCase();
      const pos: any[] = Array.isArray(nItem.linkedPurchaseOrders) ? nItem.linkedPurchaseOrders : [];
      for (const po of pos) {
        const pendingGrs = Number(po.pendingQuantity || 0);
        if (pendingGrs <= 0) continue;
        const poKey = String(po.poId || po.poCode);
        const etaIso = toIsoDate(po.etaDate || po.expectedDeliveryDate || po.orderDate || todayIso);
        let entry = shipmentMap.get(poKey);
        if (!entry) {
          entry = {
            poId: po.poId,
            poNumber: po.poCode,
            fileNumber: po.lcTtNumber || po.fileNumber || po.poCode,
            lcTtNumber: po.lcTtNumber || null,
            vendorName: po.supplierName || 'Overseas Supplier',
            etaDate: etaIso,
            etdDate: po.etdDate ? toIsoDate(po.etdDate) : null,
            orderDate: po.orderDate ? toIsoDate(po.orderDate) : null,
            importStage: po.importStage || 'ORDER_PLACED',
            status: po.status || 'DRAFT',
            purchaseOrigin: po.purchaseOrigin || 'IMPORT',
            vesselName: po.vesselName || null,
            containerNumber: po.containerNumber || null,
            totalShipmentQtyGrs: 0,
            itemQuantities: {},
          };
          shipmentMap.set(poKey, entry);
        }
        entry.itemQuantities[code] = Math.round(((entry.itemQuantities[code] || 0) + pendingGrs) * 100) / 100;
        entry.totalShipmentQtyGrs = Math.round((entry.totalShipmentQtyGrs + pendingGrs) * 100) / 100;
      }
    }

    const shipmentMilestones = Array.from(shipmentMap.values()).sort((a, b) => {
      const cmp = a.etaDate.localeCompare(b.etaDate);
      return cmp !== 0 ? cmp : a.poNumber.localeCompare(b.poNumber);
    });

    const rows = nippleAnalytics.map((nItem, idx) => {
      const code = String(nItem.itemCode || '').trim().toUpperCase();
      const last3MonthSales = Math.round(Number(nItem.rolling3MonthVolume ?? nItem.totalDemand ?? 0) * 100) / 100;
      const monthlyAverage =
        Math.round((Number(nItem.effectiveMonthlyUsage || 0) || last3MonthSales / 3) * 100) / 100;
      const dailyConsumptionRate = Math.round((monthlyAverage / 30) * 10000) / 10000;
      const forecastSafetyStock = Math.round(monthlyAverage * safetyMonths);

      const unpackedFgStock = Math.round(Number(nItem.currentFgStock ?? nItem.fgStock ?? 0) * 100) / 100;
      const packedInCartonsFgr = Math.round(Number(nItem.packedInCartonsFgr ?? nItem.totalPackedInSpokes ?? 0) * 100) / 100;
      const totalAvailableStock = Math.round((unpackedFgStock + packedInCartonsFgr) * 100) / 100;
      const stockInHand = includeFgrStock ? totalAvailableStock : unpackedFgStock;

      let runningStock = stockInHand;
      let prevDate = todayIso;
      let hasStockoutAlert = false;

      const milestoneProjections = shipmentMilestones.map((ms, msIdx) => {
        const shipmentQtyGrs = Number(ms.itemQuantities[code] || 0);
        const daysElapsed =
          msIdx === 0
            ? daysBetween(todayIso, ms.etaDate)
            : daysBetween(prevDate, ms.etaDate);
        const materialConsumedTillEta = Math.round(daysElapsed * dailyConsumptionRate);
        const stockBeforeShipment = Math.round(runningStock - materialConsumedTillEta);
        const isStockoutBeforeArrival = stockBeforeShipment < 0;
        if (isStockoutBeforeArrival) hasStockoutAlert = true;

        const stockAfterShipment = Math.round(stockBeforeShipment + shipmentQtyGrs);

        const nextEta =
          msIdx + 1 < shipmentMilestones.length
            ? shipmentMilestones[msIdx + 1].etaDate
            : horizonDate;
        const daysTillNextEta = daysBetween(ms.etaDate, nextEta);
        const materialConsumedTillNextEta = Math.round(daysTillNextEta * dailyConsumptionRate);

        runningStock = stockAfterShipment;
        prevDate = ms.etaDate;

        return {
          poId: ms.poId,
          poNumber: ms.poNumber,
          fileNumber: ms.fileNumber,
          vendorName: ms.vendorName,
          etaDate: ms.etaDate,
          importStage: ms.importStage,
          daysElapsed,
          materialConsumedTillEta,
          stockBeforeShipment,
          isStockoutBeforeArrival,
          shipmentQtyGrs,
          daysTillNextEta,
          materialConsumedTillNextEta,
          stockAfterShipment,
        };
      });

      const endingProjectedStock = Math.round(runningStock);
      const safeInMonths =
        monthlyAverage > 0 ? Number((endingProjectedStock / monthlyAverage).toFixed(2)) : 999;
      const recommendedOrderQty = Math.max(0, Math.round(forecastSafetyStock - endingProjectedStock));

      return {
        sNo: idx + 1,
        itemId: nItem.itemId,
        itemCode: nItem.itemCode,
        itemName: nItem.itemName,
        uom: 'GRS',
        last3MonthSales,
        monthlyAverage,
        dailyConsumptionRate,
        safetyMonths,
        forecastSafetyStock,
        unpackedFgStock,
        currentUnpackedNippleStock: unpackedFgStock,
        packedInCartonsFgr,
        packedWithNipplesFgr: packedInCartonsFgr,
        withoutNippleCartonsFgr: Number(nItem.withoutNippleCartonsFgr || 0),
        totalAvailableStock,
        stockInHand,
        totalOrderDemand: Number(nItem.totalOrderDemand ?? nItem.totalDemand ?? 0),
        totalDispatched: Number(nItem.totalDispatched || 0),
        netPendingOrder: Number(nItem.netPendingOrder || 0),
        remainingToPack: Number(nItem.remainingToPack ?? nItem.netPendingDemand ?? 0),
        packableFromStockGrs: Number(nItem.packableFromStockGrs || 0),
        netShortageOrSurplus: Number(nItem.netShortageOrSurplus ?? nItem.finalBalanceShortage ?? 0),
        netPendingDemand: Number(nItem.netPendingDemand || 0),
        openPoPendingQty: Number(nItem.openPoPendingQty || 0),
        milestoneProjections,
        endingProjectedStock,
        safeInMonths,
        recommendedOrderQty,
        hasStockoutAlert,
        manualMonthlyUsageGrs: nItem.manualMonthlyUsageGrs ?? null,
        importLeadTimeMonths: Number(nItem.importLeadTimeMonths ?? 4),
        safetyBufferMonths: Number(nItem.safetyBufferMonths ?? 1),
        effectiveMonthlyUsage: Number(nItem.effectiveMonthlyUsage ?? monthlyAverage),
        usageSource: nItem.usageSource || 'AUTO',
        totalPipelineSupply: Number(nItem.totalPipelineSupply ?? 0),
        netAvailableAfterPendingOrders: Number(nItem.netAvailableAfterPendingOrders ?? 0),
        coverageMonths: Number(nItem.coverageMonths ?? 999),
        projectedStockoutDate: nItem.projectedStockoutDate ?? null,
        targetCoverageMonths: Number(nItem.targetCoverageMonths ?? 5),
        targetStockNeeded: Number(nItem.targetStockNeeded ?? 0),
        orderTodayQty: Number(nItem.orderTodayQty ?? 0),
        reorderAlertStatus: nItem.reorderAlertStatus || 'COVERED',
        linkedSpokeSets: nItem.linkedSpokeSets || [],
        linkedPurchaseOrders: nItem.linkedPurchaseOrders || [],
      };
    });

    return {
      asOfDate: todayIso,
      horizonDate,
      safetyMonths,
      includeFgrStock,
      shipmentMilestones,
      rows,
    };
  }

  /**
   * 9. UPDATE PER-NIPPLE LEAD-TIME & MONTHLY USAGE PLANNING CONFIG
   */
  async updateNipplePlanningConfig(
    companyId: string,
    itemId: string,
    dto: {
      manualMonthlyUsageGrs?: number | null;
      importLeadTimeMonths?: number;
      safetyBufferMonths?: number;
    },
  ) {
    const manualUsage =
      dto.manualMonthlyUsageGrs === null || dto.manualMonthlyUsageGrs === undefined || dto.manualMonthlyUsageGrs === ('' as any)
        ? null
        : Math.max(0, Number(dto.manualMonthlyUsageGrs));
    const leadTime =
      dto.importLeadTimeMonths !== undefined && dto.importLeadTimeMonths !== null
        ? Math.max(0.5, Math.min(24, Number(dto.importLeadTimeMonths) || 4))
        : undefined;
    const safetyBuffer =
      dto.safetyBufferMonths !== undefined && dto.safetyBufferMonths !== null
        ? Math.max(0, Math.min(12, Number(dto.safetyBufferMonths)))
        : undefined;

    await this.orderRepo.manager.query(
      `UPDATE public.items
       SET manual_monthly_usage_grs = $1,
           import_lead_time_months = COALESCE($2, import_lead_time_months),
           safety_buffer_months = COALESCE($3, safety_buffer_months),
           updated_at = NOW()
       WHERE id = $4 AND company_id = $5`,
      [manualUsage, leadTime ?? null, safetyBuffer ?? null, itemId, companyId],
    );

    const [updated] = await this.orderRepo.manager.query(
      `SELECT id as "itemId", item_code as "itemCode", name as "itemName",
              manual_monthly_usage_grs as "manualMonthlyUsageGrs",
              import_lead_time_months as "importLeadTimeMonths",
              safety_buffer_months as "safetyBufferMonths"
       FROM public.items
       WHERE id = $1 AND company_id = $2`,
      [itemId, companyId],
    );

    return updated || {
      itemId,
      manualMonthlyUsageGrs: manualUsage,
      importLeadTimeMonths: leadTime ?? 4,
      safetyBufferMonths: safetyBuffer ?? 1,
    };
  }

  /**
   * 10. PROACTIVE NIPPLE IMPORT REORDER ALERTS (4-Month Lead-Time Coverage)
   * Runs whenever a page showing the alert opens, so it must stay read-only.
   */
  async getNippleImportAlerts(companyId: string, allowedDivisionIds?: DivisionAccess) {
    const dashboard = await this.loadSalesDashboard(
      companyId,
      { period: SalesAnalyticsPeriod.ALL },
      allowedDivisionIds,
    );
    const nippleAnalytics: any[] = dashboard?.nippleAnalytics || dashboard?.itemSection?.nippleAnalytics || [];
    return nippleAnalytics
      .filter((n) => Number(n.orderTodayQty || 0) > 0 || Number(n.coverageMonths ?? 999) < Number(n.importLeadTimeMonths ?? 4))
      .map((n) => ({
        itemId: n.itemId,
        itemCode: n.itemCode,
        itemName: n.itemName,
        coverageMonths: Number(n.coverageMonths ?? 0),
        projectedStockoutDate: n.projectedStockoutDate ?? null,
        orderTodayQty: Number(n.orderTodayQty || 0),
        openPoQty: Number(n.openPoPendingQty || 0),
        currentUnpackedNippleStock: Number(n.currentUnpackedNippleStock ?? n.currentFgStock ?? 0),
        remainingToPack: Number(n.remainingToPack || 0),
        effectiveMonthlyUsage: Number(n.effectiveMonthlyUsage || 0),
        importLeadTimeMonths: Number(n.importLeadTimeMonths ?? 4),
        safetyBufferMonths: Number(n.safetyBufferMonths ?? 1),
        usageSource: n.usageSource || 'AUTO',
        reorderAlertStatus: n.reorderAlertStatus || 'ORDER_TODAY',
      }));
  }
}
