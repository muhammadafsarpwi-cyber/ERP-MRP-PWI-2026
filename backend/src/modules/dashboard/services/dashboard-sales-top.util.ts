export interface DashboardSalesOrderRow {
  order_id: string;
  order_number: string;
  customer_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  division_id: string | null;
  order_date: string | Date | null;
  order_status: string | null;
  order_item_id: string | null;
  item_id: string | null;
  uom_code: string | null;
  ordered_qty: number | string | null;
  soi_shipped_qty: number | string | null;
}

export interface DashboardSalesDeliveryRow {
  delivery_id: string;
  delivery_number: string | null;
  delivery_date: string | Date | null;
  delivery_status: string | null;
  customer_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  hdr_order_id: string | null;
  hdr_soc_number: string | null;
  hdr_division_id: string | null;
  item_id: string | null;
  item_division_id: string | null;
  uom_code: string | null;
  line_qty: number | string | null;
  line_description: string | null;
  /** The item's own pack: GRS per carton for Spoke. */
  packaging_size?: number | string | null;
  packaging_unit?: string | null;
}

/**
 * Order load of one physical unit. Piece units fold into GRS and kilometres
 * into M; units are never added to each other.
 */
export interface DashboardOrderLoadByUnit {
  unit: string;
  priorOpenPending: number;
  periodNewOrders: number;
  totalOrderLoad: number;
  totalSold: number;
  remainingBalance: number;
}

/**
 * The `*Gross` quantities below are in `unit` (GRS for Spoke, M for Control
 * Cable). The names are kept for existing API consumers.
 */
export interface DashboardTopCustomerEntry {
  id: string;
  code: string;
  name: string;
  salesGross: number;
  /** Unit of `salesGross`. */
  unit: string;
  /** Spoke cartons at each item's pack size (10 GRS when not set). Always 0 for metre and kilogram sales. */
  cartons: number;
  /** Quantities sold to this customer in any other unit. */
  otherUnits: Array<{ unit: string; quantity: number }>;
  sharePct: number;
  rank: number;
  deliveryCount: number;
}

export interface DashboardOrderLoadSummary {
  /** Unit of every `*Gross` total, or null when the scope has no orders or dispatches. */
  unit: string | null;
  /** Every unit in scope, main unit first. */
  byUnit: DashboardOrderLoadByUnit[];
  priorOpenPendingGross: number;
  priorOpenOrdersCount: number;
  periodNewOrdersGross: number;
  periodNewOrdersCount: number;
  totalOrderLoadGross: number;
  totalSoldGross: number;
  totalSoldCartons: number;
  remainingBalanceGross: number;
  remainingPct: number;
  fulfillmentPct: number;
  committedOrdersCount: number;
  dateFrom: string | null;
  dateTo: string | null;
  divisionId: string | null;
}

export interface DashboardTopCustomersResponse {
  summary: DashboardOrderLoadSummary;
  topCustomers: DashboardTopCustomerEntry[];
}

const UNCOMMITTED_ORDER_STATUSES = new Set(['DRAFT', 'CANCELLED', 'VOID']);
const CLOSED_ORDER_STATUSES = new Set(['CLOSED', 'COMPLETED', 'DELIVERED']);
const COMMITTED_DELIVERY_STATUSES = new Set(['CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED']);

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

function toIsoDate(val: string | Date | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  const match = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

const PIECES_TO_GRS: Record<string, number> = {
  GRS: 1, GROSS: 1, PCS: 144, PC: 144, EA: 144, DOZ: 12, DZ: 12, PAIR: 72, PRS: 72,
};
const METRE_CODES = new Set(['M', 'MTR', 'MTRS', 'METER', 'METERS', 'METRE', 'METRES']);
const KILOGRAM_CODES = new Set(['KG', 'KGS', 'KGM', 'KILOGRAM', 'KILOGRAMS']);

/**
 * Resolves an order/delivery line quantity to its physical unit: piece units
 * become GRS, metres stay M and kilograms stay KG. An unknown code keeps its
 * own unit, so it can never be counted as GRS.
 */
export function normalizeDashboardQty(
  qty: number | string | null | undefined,
  uomCode?: string | null,
): { quantity: number; unit: string } {
  const n = Number(qty || 0) || 0;
  const code = String(uomCode || 'GRS').toUpperCase().trim() || 'GRS';
  if (PIECES_TO_GRS[code]) return { quantity: n / PIECES_TO_GRS[code], unit: 'GRS' };
  if (METRE_CODES.has(code)) return { quantity: n, unit: 'M' };
  if (code === 'KM') return { quantity: n * 1000, unit: 'M' };
  if (KILOGRAM_CODES.has(code)) return { quantity: n, unit: 'KG' };
  return { quantity: n, unit: code };
}

const DEFAULT_GRS_PER_CARTON = 10;

/** Cartons on one delivery line. Only GRS lines packed in cartons have any. */
export function lineCartons(row: Pick<DashboardSalesDeliveryRow, 'packaging_size' | 'packaging_unit'>, quantity: number, unit: string): number {
  if (unit !== 'GRS') return 0;
  if (!/^(ctn|cartons?)$/i.test(String(row.packaging_unit || 'CTN').trim())) return 0;
  const size = Number(row.packaging_size) || 0;
  return quantity / (size > 1 ? size : DEFAULT_GRS_PER_CARTON);
}

type QtyByUnit = Map<string, number>;

const addQty = (map: QtyByUnit, unit: string, quantity: number): void => {
  map.set(unit, (map.get(unit) || 0) + quantity);
};

/** The unit used on most lines. A tie goes to GRS. */
export function dominantUnit(lineCounts: Map<string, number>): string | null {
  let best: string | null = null;
  for (const [unit, count] of lineCounts) {
    const top = best === null ? -1 : lineCounts.get(best) || 0;
    if (count > top || (count === top && unit === 'GRS')) best = unit;
  }
  return best;
}

/**
 * Extracts explicit/embedded SOC tokens from a delivery line description
 * so multi-SOC delivery notes credit each SOC and its division accurately.
 */
export function extractDashboardSocTokens(text?: string | null): string[] {
  if (!text) return [];
  const raw = String(text);
  const tokens: string[] = [];
  const explicitSoc = raw.match(/\bSOC:\s*(SOC-[A-Za-z0-9-]+|SO-[A-Za-z0-9-]+)/i);
  if (explicitSoc?.[1]) tokens.push(explicitSoc[1].trim().toUpperCase());
  const bracketSoc = raw.match(/\[SOC:\s*(SOC-[A-Za-z0-9-]+|SO-[A-Za-z0-9-]+)\]/i);
  if (bracketSoc?.[1]) tokens.push(bracketSoc[1].trim().toUpperCase());
  const allMatches = raw.match(/SOC-[A-Za-z0-9-]+/gi) || [];
  for (const m of allMatches) {
    tokens.push(m.trim().toUpperCase());
  }
  return Array.from(new Set(tokens));
}

function addSocLookupAliases(map: Map<string, string>, socUpper: string, orderId: string): void {
  if (!socUpper) return;
  map.set(socUpper, orderId);
  const m = socUpper.match(/^(SOC-\d{4}-)0*(\d+)$/);
  if (m) {
    map.set(`${m[1]}${m[2].padStart(5, '0')}`, orderId);
    map.set(`${m[1]}${m[2]}`, orderId);
  }
}

function resolveLinkedOrderId(
  tokens: string[],
  hdrOrderId: string | null,
  hdrSocUpper: string,
  orderIdBySocUpper: Map<string, string>,
): string | null {
  for (const t of tokens) {
    const found = orderIdBySocUpper.get(t);
    if (found) return found;
  }
  if (hdrSocUpper) {
    const found = orderIdBySocUpper.get(hdrSocUpper);
    if (found) return found;
  }
  return hdrOrderId || null;
}

function matchesDivisionScope(
  targetDivisionId: string | null | undefined,
  filterDivisionId?: string,
  allowedDivisionIds?: string[],
): boolean {
  if (Array.isArray(allowedDivisionIds)) {
    if (allowedDivisionIds.length === 0) return false;
    if (filterDivisionId) {
      return allowedDivisionIds.includes(filterDivisionId) && targetDivisionId === filterDivisionId;
    }
    return Boolean(targetDivisionId && allowedDivisionIds.includes(targetDivisionId));
  }
  if (filterDivisionId) {
    return targetDivisionId === filterDivisionId;
  }
  return true;
}

function isSafetyStockCustomer(name?: string | null): boolean {
  return String(name || '').toUpperCase().includes('SAFETY STOCK');
}

function computeTopCustomerShares(
  sorted: Array<{
    id: string;
    code: string;
    name: string;
    salesGross: number;
    cartons: number;
    otherUnits: Array<{ unit: string; quantity: number }>;
    deliveryCount: number;
  }>,
  unit: string,
): DashboardTopCustomerEntry[] {
  const totalTop = sorted.reduce((s, c) => s + c.salesGross, 0);
  if (sorted.length === 0 || totalTop <= 0) return [];

  let remainingPct = 100;
  return sorted.map((c, idx) => {
    const isLast = idx === sorted.length - 1;
    const rawPct = Math.round((c.salesGross / totalTop) * 100);
    const sharePct =
      sorted.length === 1
        ? 100
        : isLast
          ? Math.max(0, remainingPct)
          : Math.min(remainingPct, Math.max(1, rawPct));
    remainingPct = Math.max(0, remainingPct - sharePct);

    return {
      id: c.id,
      code: c.code || `CUS-${String(idx + 1).padStart(3, '0')}`,
      name: c.name,
      salesGross: round2(c.salesGross),
      unit,
      cartons: unit === 'GRS' ? Math.round(c.cartons) : 0,
      otherUnits: c.otherUnits,
      sharePct: Math.min(100, Math.max(0, sharePct)),
      rank: idx + 1,
      deliveryCount: c.deliveryCount,
    };
  });
}

/**
 * Computes period- & division-scoped Total Order Load
 * (`priorOpenPendingGross + periodNewOrdersGross`) vs Dispatched/Sold,
 * Remaining Balance % (shown inside Card 1 ring), and Top 3 Customers.
 */
export function buildDashboardOrderLoadAndTopCustomers(params: {
  orderRows: DashboardSalesOrderRow[];
  deliveryRows: DashboardSalesDeliveryRow[];
  dateFrom?: string;
  dateTo?: string;
  divisionId?: string;
  allowedDivisionIds?: string[];
}): DashboardTopCustomersResponse {
  const dateFrom = params.dateFrom ? String(params.dateFrom).slice(0, 10) : null;
  const dateTo = params.dateTo ? String(params.dateTo).slice(0, 10) : null;
  const divisionId = params.divisionId || null;

  if (Array.isArray(params.allowedDivisionIds) && params.allowedDivisionIds.length === 0) {
    return {
      summary: {
        unit: null,
        byUnit: [],
        priorOpenPendingGross: 0,
        priorOpenOrdersCount: 0,
        periodNewOrdersGross: 0,
        periodNewOrdersCount: 0,
        totalOrderLoadGross: 0,
        totalSoldGross: 0,
        totalSoldCartons: 0,
        remainingBalanceGross: 0,
        remainingPct: 0,
        fulfillmentPct: 0,
        committedOrdersCount: 0,
        dateFrom,
        dateTo,
        divisionId,
      },
      topCustomers: [],
    };
  }

  // 1. Aggregate committed Sales Orders first so delivery lines can resolve exact division/SOC
  const ordersById = new Map<
    string,
    {
      orderId: string;
      socUpper: string;
      divisionId: string | null;
      customerName: string;
      orderDate: string | null;
      statusUpper: string;
      ordered: QtyByUnit;
      lineCounts: Map<string, number>;
    }
  >();
  const orderIdBySocUpper = new Map<string, string>();
  const seenOrderItemIds = new Set<string>();

  for (const r of params.orderRows) {
    if (!r.order_id) continue;
    const statusUpper = String(r.order_status || 'DRAFT').toUpperCase().trim();
    if (UNCOMMITTED_ORDER_STATUSES.has(statusUpper)) continue;

    let order = ordersById.get(r.order_id);
    if (!order) {
      const socUpper = String(r.order_number || '').trim().toUpperCase();
      order = {
        orderId: r.order_id,
        socUpper,
        divisionId: r.division_id ?? null,
        customerName: String(r.customer_name || '').trim(),
        orderDate: toIsoDate(r.order_date),
        statusUpper,
        ordered: new Map(),
        lineCounts: new Map(),
      };
      ordersById.set(r.order_id, order);
      addSocLookupAliases(orderIdBySocUpper, socUpper, r.order_id);
    }

    if (r.order_item_id && !seenOrderItemIds.has(r.order_item_id)) {
      seenOrderItemIds.add(r.order_item_id);
      const line = normalizeDashboardQty(r.ordered_qty, r.uom_code);
      if (line.quantity > 0) {
        addQty(order.ordered, line.unit, line.quantity);
        addQty(order.lineCounts, line.unit, 1);
      }
    }
  }

  // 2. Process committed delivery lines:
  //    - pre-period dispatches (`delivDate < dateFrom`) reduce prior open balance at period start
  //    - in-period dispatches (`dateFrom <= delivDate <= dateTo`) accumulate period Sold & Top 3 Customers
  // Keyed `orderId|unit`, so metres never settle a GRS balance.
  const dispatchedBeforeDateFromByOrder = new Map<string, number>();
  const dispatchedFromDateOnwardByOrder = new Map<string, number>();
  const soldByUnit: QtyByUnit = new Map();
  const scopedLineCounts = new Map<string, number>();

  const customerMap = new Map<
    string,
    {
      id: string;
      code: string;
      name: string;
      cartons: number;
      sold: QtyByUnit;
      deliveryIds: Set<string>;
    }
  >();

  let totalCartons = 0;

  for (const d of params.deliveryRows) {
    const delivStatus = String(d.delivery_status || '').toUpperCase().trim();
    if (!COMMITTED_DELIVERY_STATUSES.has(delivStatus)) continue;
    if (isSafetyStockCustomer(d.customer_name)) continue;

    const descTokens = extractDashboardSocTokens(d.line_description);
    const hdrSocUpper = String(d.hdr_soc_number || '').trim().toUpperCase();
    const linkedOrderId = resolveLinkedOrderId(
      descTokens,
      d.hdr_order_id ?? null,
      hdrSocUpper,
      orderIdBySocUpper,
    );
    const linkedOrder = linkedOrderId ? ordersById.get(linkedOrderId) : undefined;
    const effectiveDivisionId = linkedOrder?.divisionId ?? d.hdr_division_id ?? d.item_division_id ?? null;

    if (!matchesDivisionScope(effectiveDivisionId, divisionId ?? undefined, params.allowedDivisionIds)) {
      continue;
    }

    const { quantity: lineQty, unit: lineUnit } = normalizeDashboardQty(d.line_qty, d.uom_code);
    if (lineQty <= 0) continue;
    const orderUnitKey = `${linkedOrderId}|${lineUnit}`;

    const delivDate = toIsoDate(d.delivery_date);

    if (linkedOrderId && dateFrom && delivDate && delivDate < dateFrom) {
      addQty(dispatchedBeforeDateFromByOrder, orderUnitKey, lineQty);
    }

    if (linkedOrderId && (!dateFrom || (delivDate && delivDate >= dateFrom))) {
      addQty(dispatchedFromDateOnwardByOrder, orderUnitKey, lineQty);
    }

    const inPeriod =
      (!dateFrom || (delivDate !== null && delivDate >= dateFrom)) &&
      (!dateTo || (delivDate !== null && delivDate <= dateTo));

    if (inPeriod) {
      addQty(soldByUnit, lineUnit, lineQty);
      addQty(scopedLineCounts, lineUnit, 1);

      const custName = String(d.customer_name || '').trim() || 'Customer';
      const custCode = String(d.customer_code || '').trim();
      const custKey = d.customer_id || custCode || custName;

      let agg = customerMap.get(custKey);
      if (!agg) {
        agg = {
          id: d.customer_id || custKey,
          code: custCode,
          name: custName,
          cartons: 0,
          sold: new Map(),
          deliveryIds: new Set<string>(),
        };
        customerMap.set(custKey, agg);
      }
      addQty(agg.sold, lineUnit, lineQty);
      const cartons = lineCartons(d, lineQty, lineUnit);
      agg.cartons += cartons;
      totalCartons += cartons;
      if (d.delivery_id) agg.deliveryIds.add(d.delivery_id);
    }
  }

  // 3. Accumulate Prior Open Pending Balance (< dateFrom) + Selected Period New Orders
  const priorByUnit: QtyByUnit = new Map();
  let priorOpenOrdersCount = 0;
  const newByUnit: QtyByUnit = new Map();
  let periodNewOrdersCount = 0;

  for (const order of ordersById.values()) {
    if (isSafetyStockCustomer(order.customerName)) continue;
    if (!matchesDivisionScope(order.divisionId, divisionId ?? undefined, params.allowedDivisionIds)) {
      continue;
    }

    const od = order.orderDate;
    const isPrior = Boolean(dateFrom && od && od < dateFrom);
    const inPeriod =
      (!dateFrom || (od !== null && od >= dateFrom)) &&
      (!dateTo || (od !== null && od <= dateTo));

    if (isPrior) {
      const isClosed = CLOSED_ORDER_STATUSES.has(order.statusUpper);
      const hasActivityFromDateOnward = [...order.ordered.keys()].some(
        (unit) => (dispatchedFromDateOnwardByOrder.get(`${order.orderId}|${unit}`) || 0) > 0.01,
      );
      let isOpen = false;
      if (!isClosed || hasActivityFromDateOnward) {
        for (const [unit, ordered] of order.ordered) {
          const dnBefore = dispatchedBeforeDateFromByOrder.get(`${order.orderId}|${unit}`) || 0;
          const pending = Math.max(0, round2(ordered - dnBefore));
          if (pending <= 0.01) continue;
          addQty(priorByUnit, unit, pending);
          isOpen = true;
        }
      }
      if (isOpen) {
        priorOpenOrdersCount += 1;
        order.lineCounts.forEach((count, unit) => addQty(scopedLineCounts, unit, count));
      }
    } else if (inPeriod) {
      order.ordered.forEach((quantity, unit) => addQty(newByUnit, unit, quantity));
      order.lineCounts.forEach((count, unit) => addQty(scopedLineCounts, unit, count));
      periodNewOrdersCount += 1;
    }
  }

  const unit = dominantUnit(scopedLineCounts);
  const byUnit: DashboardOrderLoadByUnit[] = [...scopedLineCounts.keys()]
    .sort((a, b) => Number(b === unit) - Number(a === unit) || a.localeCompare(b))
    .map((u) => {
      const priorOpenPending = round2(priorByUnit.get(u) || 0);
      const periodNewOrders = round2(newByUnit.get(u) || 0);
      const totalOrderLoad = round2(priorOpenPending + periodNewOrders);
      const totalSold = round2(soldByUnit.get(u) || 0);
      return {
        unit: u,
        priorOpenPending,
        periodNewOrders,
        totalOrderLoad,
        totalSold,
        remainingBalance: round2(Math.max(0, totalOrderLoad - totalSold)),
      };
    });

  const main = byUnit[0];
  const totalOrderLoadGross = main?.totalOrderLoad ?? 0;
  const totalSoldGross = main?.totalSold ?? 0;
  const remainingBalanceGross = main?.remainingBalance ?? 0;

  const remainingPct =
    totalOrderLoadGross > 0
      ? Math.min(100, Math.max(0, Math.round((remainingBalanceGross / totalOrderLoadGross) * 100)))
      : 0;
  const fulfillmentPct =
    totalOrderLoadGross > 0
      ? Math.min(100, Math.max(0, Math.round((totalSoldGross / totalOrderLoadGross) * 100)))
      : 0;

  // 4. Rank Top 3 Customers strictly for the selected range + division, by the
  //    main unit only: GRS and metres cannot be compared with each other.
  const topSorted = Array.from(customerMap.values())
    .map((c) => ({ ...c, salesGross: (unit && c.sold.get(unit)) || 0 }))
    .filter((c) => c.salesGross > 0)
    .sort((a, b) => b.salesGross - a.salesGross)
    .slice(0, 3)
    .map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      salesGross: c.salesGross,
      cartons: c.cartons,
      otherUnits: [...c.sold]
        .filter(([u]) => u !== unit)
        .map(([u, quantity]) => ({ unit: u, quantity: round2(quantity) })),
      deliveryCount: c.deliveryIds.size,
    }));

  return {
    summary: {
      unit,
      byUnit,
      priorOpenPendingGross: main?.priorOpenPending ?? 0,
      priorOpenOrdersCount,
      periodNewOrdersGross: main?.periodNewOrders ?? 0,
      periodNewOrdersCount,
      totalOrderLoadGross,
      totalSoldGross,
      totalSoldCartons: unit === 'GRS' ? Math.round(totalCartons) : 0,
      remainingBalanceGross,
      remainingPct,
      fulfillmentPct,
      committedOrdersCount: priorOpenOrdersCount + periodNewOrdersCount,
      dateFrom,
      dateTo,
      divisionId,
    },
    topCustomers: computeTopCustomerShares(topSorted, unit ?? 'GRS'),
  };
}
