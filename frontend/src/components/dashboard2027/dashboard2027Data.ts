import dayjs from 'dayjs';
import apiService from '../../services/api';
import dashboardService from '../../services/dashboardService';
import type {
  DashboardFilters, DashboardTopCustomersResponse, ExecutiveKpis, ProductionSummary, ProductionTrendDay,
} from '../../services/dashboardService';
import { dateRangePresetToFilters, fmtQty } from '../dashboard/dashboardShared';
import type { DateRangePreset } from '../dashboard/dashboardShared';

/* ── Types ────────────────────────────────────────────────────────────── */
export interface Dashboard2027Filters {
  divisionId?: string;
  sectionId?: string;
  shiftId?: string;
  preset: DateRangePreset;
  customRange?: [string, string];
}

export interface PeriodRange { from: string; to: string; days: number }
export interface SeriesPoint { label: string; value: number }
export interface TargetActualPoint { label: string; target: number; actual: number }

export interface ProductionDigest {
  unit: string;
  actual: number;
  target: number;
  previousActual: number | null;
  /** Output recorded in other units: listed separately, never added in. */
  otherUnits: string[];
  series: TargetActualPoint[];
}

export type PaymentState = 'paid' | 'partial' | 'unpaid';

export interface CustomerRow {
  id: string;
  name: string;
  count: number;
  countLabel: 'order' | 'dispatch';
  quantity: string;
  amount: number | null;
  payment: PaymentState | null;
}

export interface SalesDigest {
  gross: number;
  previousGross: number;
  invoiceCount: number;
  series: SeriesPoint[];
  customers: CustomerRow[];
}

export interface Dashboard2027Data {
  range: PeriodRange;
  production: ProductionDigest | null;
  productionSummary: ProductionSummary | null;
  kpis: ExecutiveKpis | null;
  orderLoad: DashboardTopCustomersResponse['summary'] | null;
  sales: SalesDigest | null;
  customers: CustomerRow[] | null;
  /** Sources that could not be loaded, for the warning banner. */
  failed: string[];
}

/* ── Period helpers ───────────────────────────────────────────────────── */
const ISO = 'YYYY-MM-DD';

/** Concrete period for a selection. Fiscal presets end in the future: stop at today. */
export const resolveRange = (filters: Dashboard2027Filters): PeriodRange => {
  const today = dayjs().format(ISO);
  const { dateFrom, dateTo } = dateRangePresetToFilters(filters.preset, null, filters.customRange);
  const from = dateFrom ?? dayjs().startOf('month').format(ISO);
  const capped = dateTo && dateTo < today ? dateTo : today;
  const to = capped < from ? from : capped;
  return { from, to, days: dayjs(to).diff(dayjs(from), 'day') + 1 };
};

const previousRange = ({ from, days }: PeriodRange): PeriodRange => ({
  from: dayjs(from).subtract(days, 'day').format(ISO),
  to: dayjs(from).subtract(1, 'day').format(ISO),
  days,
});

interface Bucket { label: string; from: string; to: string }

/** Days up to a month, weeks up to four months, calendar months beyond that. */
const buildBuckets = ({ from, to, days }: PeriodRange): Bucket[] => {
  const buckets: Bucket[] = [];
  let cursor = dayjs(from);
  while (cursor.format(ISO) <= to) {
    let end = cursor;
    let format = 'MMM D';
    if (days > 120) {
      end = cursor.endOf('month');
      format = 'MMM YYYY';
    } else if (days > 31) {
      end = cursor.add(6, 'day');
    }
    const endIso = end.format(ISO) > to ? to : end.format(ISO);
    buckets.push({ label: cursor.format(format), from: cursor.format(ISO), to: endIso });
    cursor = dayjs(endIso).add(1, 'day');
  }
  return buckets;
};

const within = (date: string, range: { from: string; to: string }): boolean =>
  date >= range.from && date <= range.to;

/** Signed % change, or null when there is no earlier figure to compare with. */
export const percentChange = (current: number, previous: number | null): number | null =>
  previous && previous > 0 ? ((current - previous) / previous) * 100 : null;

/* ── Production ───────────────────────────────────────────────────────── */
type TrendUnit = 'PCS' | 'M' | 'KG';
const TREND_UNITS: TrendUnit[] = ['PCS', 'M', 'KG'];

const buildProduction = (
  trend: ProductionTrendDay[],
  previousTrend: ProductionTrendDay[] | null,
  range: PeriodRange,
): ProductionDigest => {
  // The trend API widens a single-day request to its whole month.
  const days = trend.filter((d) => within(d.date, range));
  const activeDays = (unit: TrendUnit) => days.filter((d) => (d.byUom?.[unit]?.actual ?? 0) > 0).length;
  // Pieces, meters and kilograms are never added together: headline the unit
  // recorded on the most days and list the others beside it.
  const ranked = TREND_UNITS.filter((u) => activeDays(u) > 0).sort((a, b) => activeDays(b) - activeDays(a));
  const unit = ranked[0] as TrendUnit | undefined;

  const read = (d: ProductionTrendDay) => (unit
    ? { target: d.byUom?.[unit]?.target ?? 0, actual: d.byUom?.[unit]?.actual ?? 0 }
    : { target: d.targetQuantity, actual: d.actualQuantity });
  const sum = (rows: ProductionTrendDay[]) => rows.reduce(
    (acc, d) => {
      const v = read(d);
      return { target: acc.target + v.target, actual: acc.actual + v.actual };
    },
    { target: 0, actual: 0 },
  );

  const previous = previousRange(range);
  return {
    unit: unit ?? 'units',
    ...sum(days),
    previousActual: previousTrend ? sum(previousTrend.filter((d) => within(d.date, previous))).actual : null,
    otherUnits: ranked.slice(1).map(
      (u) => `${fmtQty(Math.round(days.reduce((s, d) => s + (d.byUom?.[u]?.actual ?? 0), 0)))} ${u}`,
    ),
    series: buildBuckets(range).map((b) => ({ label: b.label, ...sum(days.filter((d) => within(d.date, b))) })),
  };
};

/* ── Sales (invoices) ─────────────────────────────────────────────────── */
interface InvoiceRecord {
  id: string;
  customerId?: string | null;
  customer?: { companyName?: string | null } | null;
  salesOrderId?: string | null;
  salesOrder?: { id?: string } | null;
  invoiceDate?: string | null;
  totalAmount?: number | string | null;
  paidAmount?: number | string | null;
  status?: string | null;
  lines?: Array<{ quantity?: number | string | null; uomCode?: string | null; uom?: { code?: string } | null }>;
}

const INVOICE_PAGE_SIZE = 500;
const MAX_INVOICE_PAGES = 40;
const invoiceDate = (inv: InvoiceRecord): string => String(inv.invoiceDate ?? '').slice(0, 10);

/**
 * Invoices dated on or after `since`, newest first.
 *
 * Read from the invoice list on purpose. `/sales/analytics/dashboard` updates
 * order statuses as a side effect of being read, and `/customer-rankings`
 * ignores the date range, so neither is suitable for this page.
 */
const fetchInvoicesSince = async (since: string, divisionId?: string): Promise<InvoiceRecord[]> => {
  const byId = new Map<string, InvoiceRecord>();
  for (let page = 1; page <= MAX_INVOICE_PAGES; page += 1) {
    const res = await apiService.get<{ data?: InvoiceRecord[] }>('/sales/invoices', {
      page: String(page),
      limit: String(INVOICE_PAGE_SIZE),
      sortField: 'invoiceDate',
      sortOrder: 'DESC',
      ...(divisionId ? { divisionId } : {}),
    }, { silent: true }); // a role without invoice access gets the page banner, not an error popup
    const rows = Array.isArray(res?.data) ? res.data : [];
    rows.forEach((row) => byId.set(row.id, row));
    if (rows.length < INVOICE_PAGE_SIZE || invoiceDate(rows[rows.length - 1]) < since) {
      return [...byId.values()].filter((inv) => invoiceDate(inv) >= since);
    }
  }
  // Better no figure than a silently understated one.
  throw new Error('Too many invoices in the selected period');
};

const PIECES_PER_GROSS = 144;
const GRS_FACTORS: Record<string, number> = {
  GRS: 1, GROSS: 1,
  PCS: 1 / PIECES_PER_GROSS, PC: 1 / PIECES_PER_GROSS, EA: 1 / PIECES_PER_GROSS,
  DOZ: 1 / 12, DZ: 1 / 12,
  PAIR: 1 / 72, PRS: 1 / 72,
};

/** Piece-type units fold into GRS; meters, kilograms and coils stay as they are. */
const addQuantity = (totals: Map<string, number>, quantity: number, uom?: string | null): void => {
  const code = String(uom || 'GRS').trim().toUpperCase();
  const factor = GRS_FACTORS[code];
  const unit = factor ? 'GRS' : code;
  totals.set(unit, (totals.get(unit) ?? 0) + quantity * (factor ?? 1));
};

const formatQuantities = (totals: Map<string, number>): string =>
  [...totals.entries()]
    .filter(([, value]) => value > 0)
    .map(([unit, value]) => `${fmtQty(Math.round(value * 10) / 10)} ${unit}`)
    .join(' + ');

const TOP_CUSTOMER_COUNT = 5;

const buildSales = (invoices: InvoiceRecord[], range: PeriodRange): SalesDigest => {
  // Same rule as Sales Analytics: gross sales is every invoice not cancelled.
  const active = invoices.filter((inv) => String(inv.status ?? '').toUpperCase() !== 'CANCELLED');
  const current = active.filter((inv) => within(invoiceDate(inv), range));
  const previous = previousRange(range);
  const total = (rows: InvoiceRecord[]) => rows.reduce((s, inv) => s + (Number(inv.totalAmount) || 0), 0);

  const byCustomer = new Map<string, {
    name: string; amount: number; paid: number; orders: Set<string>; quantities: Map<string, number>;
  }>();
  current.forEach((inv) => {
    const name = inv.customer?.companyName?.trim() || 'Customer';
    const key = inv.customerId || name;
    const row = byCustomer.get(key)
      ?? { name, amount: 0, paid: 0, orders: new Set<string>(), quantities: new Map<string, number>() };
    row.amount += Number(inv.totalAmount) || 0;
    row.paid += Number(inv.paidAmount) || 0;
    // An invoice without a linked order still counts as one sale.
    row.orders.add(inv.salesOrderId || inv.salesOrder?.id || inv.id);
    (inv.lines ?? []).forEach((l) => addQuantity(row.quantities, Number(l.quantity) || 0, l.uomCode || l.uom?.code));
    byCustomer.set(key, row);
  });

  const paymentState = (amount: number, paid: number): PaymentState => {
    if (paid <= 0) return 'unpaid';
    return paid >= amount - 1 ? 'paid' : 'partial';
  };

  return {
    gross: total(current),
    previousGross: total(active.filter((inv) => within(invoiceDate(inv), previous))),
    invoiceCount: current.length,
    series: buildBuckets(range).map((b) => ({
      label: b.label,
      value: total(current.filter((inv) => within(invoiceDate(inv), b))),
    })),
    customers: [...byCustomer.entries()]
      .sort(([, a], [, b]) => b.amount - a.amount)
      .slice(0, TOP_CUSTOMER_COUNT)
      .map(([id, row]) => ({
        id,
        name: row.name,
        count: row.orders.size,
        countLabel: 'order' as const,
        quantity: formatQuantities(row.quantities),
        amount: row.amount,
        payment: paymentState(row.amount, row.paid),
      })),
  };
};

/** Used when the user may see the dashboard but not invoices. */
const customersFromDispatch = (res: DashboardTopCustomersResponse, unit: string): CustomerRow[] =>
  res.topCustomers.map((c) => ({
    id: c.id,
    name: c.name,
    count: c.deliveryCount,
    countLabel: 'dispatch' as const,
    quantity: `${fmtQty(c.salesGross)} ${unit}`,
    amount: null,
    payment: null,
  }));

/** The order-load API only converts piece units, so other divisions are not in GRS. */
export const orderLoadUnit = (kpis: ExecutiveKpis | null): string =>
  (kpis?.divisionKind === 'SPOKE' ? 'GRS' : 'units');

const STORE_STAGE = /raw material|\brm\b|\bstores?\b|warehouse/i;

/**
 * Manufacturing departments of the applied division that have entries. Store
 * stages are left out: the API reports their purchase receipts as "entries".
 */
export const manufacturingDepartments = (
  summary: ProductionSummary | null,
  divisionId?: string,
): ProductionSummary['departments'] =>
  (summary?.departments ?? []).filter((d) =>
    d.entryCount > 0
    && !STORE_STAGE.test(d.departmentName)
    && (!divisionId || !d.divisionId || d.divisionId === divisionId));

/* ── Loader ───────────────────────────────────────────────────────────── */
export const loadDashboard2027 = async (filters: Dashboard2027Filters): Promise<Dashboard2027Data> => {
  const range = resolveRange(filters);
  const previous = previousRange(range);
  const { divisionId, sectionId, shiftId } = filters;
  const sales: DashboardFilters = { divisionId, dateFrom: range.from, dateTo: range.to };
  const production: DashboardFilters = { ...sales, sectionId, shiftId };

  const failed: string[] = [];
  const take = async <T,>(source: string, request: Promise<T>): Promise<T | null> => {
    try {
      return await request;
    } catch {
      if (source) failed.push(source);
      return null;
    }
  };
  const unwrap = <T,>(request: Promise<{ success: boolean; data: T }>): Promise<T> =>
    request.then((res) => {
      if (!res?.success) throw new Error('Request failed');
      return res.data;
    });

  const [trend, previousTrend, productionSummary, kpis, topCustomers, salesDigest] = await Promise.all([
    take('Production trend', unwrap(dashboardService.getProductionTrend(range.days, production))),
    take('', unwrap(dashboardService.getProductionTrend(range.days, {
      ...production, dateFrom: previous.from, dateTo: previous.to,
    }))),
    take('Production summary', unwrap(dashboardService.getProduction(production))),
    take('Operations', unwrap(dashboardService.getExecutiveKpis(sales))),
    take('Order fulfillment', unwrap(dashboardService.getSalesTopCustomers(sales))),
    take('Invoices', fetchInvoicesSince(previous.from, divisionId).then((rows) => buildSales(rows, range))),
  ]);

  return {
    range,
    production: trend ? buildProduction(trend, previousTrend, range) : null,
    productionSummary,
    kpis,
    orderLoad: topCustomers?.summary ?? null,
    sales: salesDigest,
    customers: salesDigest?.customers
      ?? (topCustomers ? customersFromDispatch(topCustomers, orderLoadUnit(kpis)) : null),
    failed,
  };
};
