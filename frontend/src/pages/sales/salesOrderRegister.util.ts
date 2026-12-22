/**
 * Rules behind the Sales Order Confirmation (SOC) register: units, dispatched
 * quantities, totals and the export report. Quantities are only ever added
 * inside one unit, and money only inside one currency.
 */
import { formatNumber } from '../../utils/numberFormat';
import type { ReportCell, ReportColumn, ReportSection, SalesAnalyticsReport } from './salesAnalyticsExport';

export interface OrderDivision { id?: string; divisionCode?: string; name?: string }
export type DivisionOption = { id: string; divisionCode: string; name: string };

/** The part of a sales order these rules read. */
export interface RegisterOrder {
  orderNumber?: string;
  status?: string;
  currency?: string;
  orderDate?: string;
  deliveryDate?: string;
  subtotal?: number;
  discountAmount?: number;
  taxAmount?: number;
  freightAmount?: number;
  totalAmount?: number;
  divisionId?: string | null;
  division?: OrderDivision | null;
  items?: any[];
}

// ===================== UNITS =====================

export function normalizeSalesUomCode(raw?: string | null): string {
  const cleaned = String(raw || '').trim().toUpperCase();
  if (!cleaned) return '';
  if (cleaned === 'METER' || cleaned === 'METERS' || cleaned === 'MTR' || cleaned === 'MTRS') return 'M';
  if (cleaned === 'GROSS') return 'GRS';
  if (cleaned === 'KILOGRAM' || cleaned === 'KILOGRAMS' || cleaned === 'KGS') return 'KG';
  return cleaned;
}

export function resolveDivisionDefaultUom(division?: OrderDivision | null): string {
  if (!division) return '';
  const code = String(division.divisionCode || '').trim().toUpperCase();
  const name = String(division.name || '').trim().toLowerCase();
  if (code.includes('CCD') || name.includes('control cable') || name.includes('cable')) return 'M';
  if (code.includes('SPI') || name.includes('spoke')) return 'GRS';
  if (code.includes('WRD') || name.includes('wire')) return 'KG';
  return '';
}

export function resolveOrderLineUom(item: any, division?: OrderDivision | null): string {
  const fromItem = normalizeSalesUomCode(
    item?.uom?.code ||
    item?.uomCode ||
    item?.item?.salesUom?.code ||
    item?.item?.baseUom?.code,
  );
  if (fromItem) return fromItem;
  return resolveDivisionDefaultUom(division) || 'Units';
}

const divisionOf = (order: RegisterOrder, divisions: DivisionOption[]): OrderDivision | null =>
  order.division || divisions.find((d) => d.id === order.divisionId) || null;

export function resolveOrderUomLabel(
  record: Pick<RegisterOrder, 'divisionId' | 'division' | 'items'> | null | undefined,
  divisions: DivisionOption[] = [],
): string {
  if (!record) return 'Units';
  const div = divisionOf(record, divisions);
  const uoms = Array.from(new Set((record.items || []).map((it: any) => resolveOrderLineUom(it, div)).filter(Boolean)));
  return uoms.length > 0 ? uoms.join('/') : resolveDivisionDefaultUom(div) || 'Units';
}

// ===================== DISPATCHED QUANTITY =====================

const statusOf = (order?: { status?: string } | null) => String(order?.status || '').trim().toLowerCase();

export const isCancelled = (order: { status?: string }): boolean => statusOf(order) === 'cancelled';

export interface LineFulfilment {
  uom: string;
  ordered: number;
  delivered: number;
  /** Still owed to the customer. Zero once the order is closed or cancelled. */
  remaining: number;
  /** Never dispatched because the order was closed early. */
  shortClosed: number;
}

/**
 * A Delivered order or line is fully dispatched. A Closed order is not: an
 * Administrator can close one early, so its recorded shipments decide. (The
 * order detail API reports closed orders as fully delivered, hence
 * `shippedQuantity` here.)
 */
export function lineFulfilment(item: any, order: RegisterOrder, divisions: DivisionOption[] = []): LineFulfilment {
  const uom = resolveOrderLineUom(item, divisionOf(order, divisions));
  const ordered = Number(item?.quantity || item?.orderedQuantity || 0);
  const status = statusOf(order);
  let delivered: number;
  if (status === 'delivered' || statusOf(item) === 'delivered') delivered = ordered;
  else if (status === 'closed') delivered = Number(item?.shippedQuantity ?? 0);
  else delivered = Number(item?.deliveredQuantity ?? item?.shippedQuantity ?? 0);
  const open = Math.max(0, ordered - delivered);
  if (status === 'closed') return { uom, ordered, delivered, remaining: 0, shortClosed: open };
  return { uom, ordered, delivered, remaining: status === 'cancelled' ? 0 : open, shortClosed: 0 };
}

export interface UomKpiBucket {
  uom: string;
  demand: number;
  delivered: number;
  remaining: number;
  /** Set only when some quantity was closed without being dispatched. */
  shortClosed?: number;
}

function bucketsOf(orders: RegisterOrder[], divisions: DivisionOption[]): UomKpiBucket[] {
  const map = new Map<string, UomKpiBucket>();
  orders.forEach((order) => (order.items || []).forEach((item: any) => {
    const line = lineFulfilment(item, order, divisions);
    const b = map.get(line.uom) || { uom: line.uom, demand: 0, delivered: 0, remaining: 0 };
    b.demand += line.ordered;
    b.delivered += line.delivered;
    b.remaining += line.remaining;
    if (line.shortClosed > 0) b.shortClosed = (b.shortClosed || 0) + line.shortClosed;
    map.set(line.uom, b);
  }));
  return Array.from(map.values()).sort((a, b) => b.demand - a.demand);
}

/** Quantities of one order, one entry per unit. */
export const orderQuantities = (order: RegisterOrder, divisions: DivisionOption[] = []): UomKpiBucket[] =>
  bucketsOf([order], divisions);

/** Dispatched share, 0 to 100. Rounded down so an open balance never reads as 100%. */
export const dispatchedPercent = (b: Pick<UomKpiBucket, 'demand' | 'delivered'>): number =>
  b.demand > 0 ? Math.min(100, Math.floor((b.delivered / b.demand) * 1000) / 10) : 0;

// ===================== TOTALS =====================

export interface CurrencyTotal { currency: string; amount: number }

export interface SalesOrderKpiSummary {
  totalOrdersCount: number;
  totalDemandQty: number;
  totalDeliveredQty: number;
  remainingBalanceQty: number;
  /** One total per currency, largest first. */
  amounts: CurrencyTotal[];
  primaryUom: string;
  /** When true the single-figure quantities above mix units: use `uomBuckets`. */
  isMixedUom: boolean;
  uomBuckets: UomKpiBucket[];
}

export function summarizeSalesOrderKpis(
  orders: RegisterOrder[],
  divisions: DivisionOption[] = [],
  activeDivisionId?: string,
  totalCount?: number,
): SalesOrderKpiSummary {
  const list = orders || [];
  const uomBuckets = bucketsOf(list, divisions);
  const money = new Map<string, number>();
  list.forEach((o) => {
    const currency = String(o.currency || 'PKR').toUpperCase();
    money.set(currency, (money.get(currency) || 0) + Number(o.totalAmount || 0));
  });
  const sum = (key: 'demand' | 'delivered' | 'remaining') => uomBuckets.reduce((s, b) => s + b[key], 0);
  return {
    totalOrdersCount: totalCount || list.length,
    totalDemandQty: sum('demand'),
    totalDeliveredQty: sum('delivered'),
    remainingBalanceQty: sum('remaining'),
    amounts: Array.from(money, ([currency, amount]) => ({ currency, amount })).sort((a, b) => b.amount - a.amount),
    primaryUom: uomBuckets[0]?.uom
      || resolveDivisionDefaultUom(divisions.find((d) => d.id === activeDivisionId))
      || 'Units',
    isMixedUom: uomBuckets.length > 1,
    uomBuckets,
  };
}

// ===================== DIVISION SCOPE =====================

const SPOKE_DIVISION_CODE = 'DIV-001-SPI';

export interface DivisionScope {
  /** Divisions the user may pick. */
  options: DivisionOption[];
  /** The division the register opens on. */
  defaultId?: string;
  /** One division only (or none assigned): the filter is fixed and "All divisions" is not offered. */
  locked: boolean;
}

/** Opens on Spoke Division where the user has it, otherwise on the first division by code. */
export function resolveDivisionScope(opts: {
  unrestricted: boolean;
  allowed: DivisionOption[];
  /** The division master, used when an unrestricted user has no list of their own. */
  master: DivisionOption[];
  /** Divisions the user's role limits this screen to, if it does. */
  roleDivisionIds?: string[];
}): DivisionScope {
  const own = opts.unrestricted && opts.allowed.length === 0 ? opts.master : opts.allowed;
  const options = own
    .filter((d) => !opts.roleDivisionIds || opts.roleDivisionIds.includes(d.id))
    .sort((a, b) => (a.divisionCode || '').localeCompare(b.divisionCode || ''));
  const spoke = options.find((d) => (d.divisionCode || '').toUpperCase() === SPOKE_DIVISION_CODE)
    || options.find((d) => /spoke/i.test(d.name || ''));
  return { options, defaultId: (spoke || options[0])?.id, locked: options.length === 1 || (options.length === 0 && !opts.unrestricted) };
}

// ===================== AMOUNT ACCESS =====================

/**
 * Permissions that open sales amounts to a role other than Administrator or
 * Director. `finance.journal.view` and `finance.account.view` are left out on
 * purpose: shop-floor roles hold them too.
 */
const AMOUNT_PERMISSIONS = ['sales.orders.view_amounts', 'finance.report.ar'];
const DIRECTOR_ROLE = /^(managing[ _])?director$/i;

export function canViewSalesAmounts(user: any, permissions: string[], isAdmin: boolean): boolean {
  if (isAdmin || AMOUNT_PERMISSIONS.some((code) => permissions.includes(code))) return true;
  const links = [user?.role, ...(Array.isArray(user?.roles) ? user.roles : []), ...(Array.isArray(user?.userRoles) ? user.userRoles : [])];
  return links.some((link: any) => {
    if (!link) return false;
    if (typeof link === 'string') return DIRECTOR_ROLE.test(link.trim());
    if (link.isActive === false || (link.status && String(link.status).toUpperCase() !== 'ACTIVE')) return false;
    return [link, link.role].some((r: any) => r && [r.name, r.code, r.roleCode].some((v) => DIRECTOR_ROLE.test(String(v || '').trim())));
  });
}

// ===================== THIS MONTH =====================

export interface MonthUnitActivity {
  uom: string;
  openingPending: number;
  orderedThisMonth: number;
  totalLoad: number;
  dispatchedThisMonth: number;
}

export interface MonthActivity {
  /** YYYY-MM-DD, Pakistan time. */
  monthStart: string;
  units: MonthUnitActivity[];
}

/**
 * One complete row per unit: missing figures count as 0, total load is always
 * opening + ordered, and a unit the register holds but the month did not touch
 * still gets its row of zeros.
 */
export function monthActivityRows(activity: MonthActivity | null, registerUnits: string[] = []): MonthUnitActivity[] {
  const rows = new Map<string, MonthUnitActivity>();
  const row = (unit: string) => {
    const uom = normalizeSalesUomCode(unit) || 'Units';
    let r = rows.get(uom);
    if (!r) {
      r = { uom, openingPending: 0, orderedThisMonth: 0, totalLoad: 0, dispatchedThisMonth: 0 };
      rows.set(uom, r);
    }
    return r;
  };
  (activity?.units || []).forEach((u) => {
    const r = row(u.uom);
    r.openingPending += Number(u.openingPending) || 0;
    r.orderedThisMonth += Number(u.orderedThisMonth) || 0;
    r.totalLoad = r.openingPending + r.orderedThisMonth;
    r.dispatchedThisMonth += Number(u.dispatchedThisMonth) || 0;
  });
  registerUnits.forEach(row);
  return Array.from(rows.values());
}

// ===================== STATUS VIEWS =====================

export type StatusView = 'ALL' | 'DRAFT' | 'PROCESSING' | 'DELIVERED' | 'CLOSED' | 'CANCELLED';

export const STATUS_VIEWS: { key: StatusView; label: string; statuses: string[] }[] = [
  { key: 'ALL', label: 'All', statuses: [] },
  { key: 'DRAFT', label: 'Draft', statuses: ['Draft'] },
  { key: 'PROCESSING', label: 'In progress', statuses: ['Confirmed', 'Processing'] },
  { key: 'DELIVERED', label: 'Delivered', statuses: ['Shipped', 'Delivered'] },
  { key: 'CLOSED', label: 'Closed', statuses: ['Closed'] },
  { key: 'CANCELLED', label: 'Cancelled', statuses: ['Cancelled'] },
];

export const inStatuses = (order: { status?: string }, statuses: string[]): boolean =>
  statuses.length === 0 || statuses.some((s) => s.toLowerCase() === statusOf(order));

// ===================== EXPORT =====================

export function buildSalesOrderReport(
  orders: RegisterOrder[],
  opts: {
    divisions: DivisionOption[];
    customerName: (order: any) => string;
    division: string;
    period: string;
    /** False leaves every money column and value total out of the report. */
    includeAmounts: boolean;
    filters?: string[];
  },
): SalesAnalyticsReport {
  // Cancelled orders and each currency get their own section, so no total mixes them.
  const groups = new Map<string, { title: string; cancelled: boolean; currency: string; orders: RegisterOrder[] }>();
  orders.forEach((o) => {
    const currency = String(o.currency || 'PKR').toUpperCase();
    const cancelled = isCancelled(o);
    const key = `${cancelled ? 1 : 0}${currency}`;
    const group = groups.get(key)
      || { title: `${cancelled ? 'Cancelled orders' : 'Orders'} in ${currency}`, cancelled, currency, orders: [] };
    group.orders.push(o);
    groups.set(key, group);
  });

  const hasShortClosed = orders.some((o) => orderQuantities(o, opts.divisions).some((b) => b.shortClosed));
  const sections: ReportSection[] = Array.from(groups.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, { title, currency, orders: list }]) => {
      const head: ReportColumn[] = [
        { title: 'Sales Order Confirmation (SOC)' }, { title: 'Customer' }, { title: 'Division' },
        { title: 'Order Date' }, { title: 'Delivery Date' }, { title: 'Status' }, { title: 'Unit' },
      ];
      const qty = (name: string): ReportColumn => ({ title: name, format: 'qty', total: 'unit', unitColumn: 6 });
      const money = (name: string): ReportColumn => ({ title: `${name} (${currency})`, format: 'money', total: 'sum' });
      const columns = [
        ...head, qty('Ordered'), qty('Dispatched'), qty('Balance'), ...(hasShortClosed ? [qty('Closed early')] : []),
        ...(opts.includeAmounts ? ['Subtotal', 'Discount', 'Tax', 'Freight', 'Total'].map(money) : []),
      ];
      const rows = list.flatMap((o) => {
        const parts = orderQuantities(o, opts.divisions);
        const perUnit = parts.length > 0
          ? parts
          : [{ uom: resolveOrderUomLabel(o, opts.divisions), demand: 0, delivered: 0, remaining: 0, shortClosed: 0 }];
        // One row per unit; money sits on the first so it is counted once.
        return perUnit.map((b, i): ReportCell[] => [
          o.orderNumber, opts.customerName(o), divisionOf(o, opts.divisions)?.name || '', o.orderDate, o.deliveryDate,
          o.status, b.uom, b.demand, b.delivered, b.remaining, ...(hasShortClosed ? [b.shortClosed || 0] : []),
          ...(opts.includeAmounts ? [o.subtotal, o.discountAmount, o.taxAmount, o.freightAmount, o.totalAmount] : [])
            .map((v) => (i === 0 ? Number(v || 0) : '')),
        ]);
      });
      return { title, columns, rows };
    });

  const live = summarizeSalesOrderKpis(orders.filter((o) => !isCancelled(o)), opts.divisions);
  return {
    reportGroup: 'Sales Order Confirmation (SOC)',
    tabTitle: 'Order Register',
    division: opts.division,
    period: opts.period,
    summary: [
      `Orders: ${formatNumber(orders.length, 0)}`,
      ...live.uomBuckets.map((b) =>
        `${b.uom}: ${formatNumber(b.demand)} ordered, ${formatNumber(b.delivered)} dispatched, ${formatNumber(b.remaining)} balance${b.shortClosed ? `, ${formatNumber(b.shortClosed)} closed early` : ''}`),
      ...(opts.includeAmounts
        ? live.amounts.map((a) => `Order value: ${a.currency} ${formatNumber(a.amount)}`)
        : ['Amounts: hidden']),
      ...(opts.filters || []),
    ],
    sections,
  };
}
