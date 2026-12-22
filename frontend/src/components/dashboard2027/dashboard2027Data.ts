import dayjs from 'dayjs';
import apiService from '../../services/api';
import dashboardService from '../../services/dashboardService';
import type {
  DashboardFilters, DashboardTopCustomersResponse, ExecutiveKpis, MachinePerformanceItem, ProductionSummary,
  ProductionTrendDay,
} from '../../services/dashboardService';
import { dateRangePresetToFilters, fmtQty } from '../dashboard/dashboardShared';
import type { DateRangePreset } from '../dashboard/dashboardShared';
import { joinQuantities } from '../../utils/quantityUnits';

/* ── Types ────────────────────────────────────────────────────────────── */
export interface Dashboard2027Filters {
  divisionId?: string;
  sectionId?: string;
  shiftId?: string;
  preset: DateRangePreset;
  customRange?: [string, string];
}

export interface PeriodRange { from: string; to: string; days: number }
export interface SeriesPoint {
  label: string;
  value: number;
  /** "Sunday" or the holiday name, on daily points only. */
  offDay?: string;
}
export interface TargetActualPoint { label: string; target: number; actual: number; offDay?: string }

export interface ProductionDigest {
  unit: string;
  actual: number;
  target: number;
  previousActual: number | null;
  /** Output recorded in other units: listed separately, never added in. `stages` names who records it. */
  otherUnits: Array<{ unit: string; actual: number; stages: string }>;
  series: TargetActualPoint[];
}

export type PaymentState = 'paid' | 'partial' | 'unpaid';

export interface CustomerRow {
  id: string;
  name: string;
  count: number;
  countLabel: 'order' | 'delivery';
  /** Headline figure of the row, and the supporting one under it. */
  primary: string;
  secondary: string;
  payment: PaymentState | null;
  /** Part of the period total, 0 to 1; null when it cannot be compared. */
  share: number | null;
}

/** One customer of the full ranking, in the chart unit of the division. */
export interface CustomerShare { id: string; name: string; value: number; text: string; share: number | null }

export interface MachineDowntime { id: string; code: string; stage: string; hours: number; jobCards: number }

/** Job cards reported in the period, by where they stand now. Cancelled ones are left out. */
export interface JobCardDigest { open: number; inProgress: number; closed: number }

export interface DispatchPoint { label: string; value: number; text: string; deliveries: number; offDay?: string }

export interface DispatchDigest {
  /** Unit of the charted values and of the customer ranking. */
  unit: string;
  /** Full total, e.g. "1,250 GRS / 125 CTN" or "48,000 M / 120 Coils". */
  total: string;
  /** What to print beside `quantity`: its cartons or coils, or the full total when units are mixed. */
  packages: string;
  /** Total in `unit` alone. */
  quantity: number;
  /** Value of the dispatched lines at their order prices, in PKR. */
  estimatedValue: number;
  unpricedLines: number;
  deliveryCount: number;
  /** Notes marked dispatched whose stock-out is not posted: never in the totals. */
  unposted: { total: string; deliveryCount: number } | null;
  series: DispatchPoint[];
  byCustomer: DispatchPoint[];
  customers: CustomerRow[];
  /** Every customer supplied in the period, largest first. */
  ranking: CustomerShare[];
}

export interface SalesDigest {
  gross: number;
  previousGross: number;
  paid: number;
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
  dispatch: DispatchDigest | null;
  /** By dispatched quantity; falls back to the order-load API without delivery access. */
  dispatchedCustomers: CustomerRow[] | null;
  ranking: CustomerShare[] | null;
  /** The five machines with the most downtime. */
  machines: MachineDowntime[] | null;
  jobCards: JobCardDigest | null;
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

interface HolidayRecord { holidayName?: string | null; holidayDate?: string | null; isRecurring?: boolean; status?: string | null }

/** Off-day name of a daily bucket. Weeks and months always contain Sundays, so they are not marked. */
const offDayOf = ({ from }: Bucket, holidays: HolidayRecord[]): string | undefined => {
  const holiday = holidays.find((h) => {
    const date = String(h.holidayDate ?? '').slice(0, 10);
    if (!date || String(h.status ?? 'ACTIVE').toUpperCase() !== 'ACTIVE') return false;
    return date === from || (Boolean(h.isRecurring) && date.slice(5) === from.slice(5));
  });
  if (holiday) return `Holiday${holiday.holidayName ? ` (${holiday.holidayName})` : ''}`;
  return dayjs(from).day() === 0 ? 'Sunday' : undefined;
};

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

export const formatShare = (share: number): string => `${(share * 100).toFixed(1)}%`;

/* ── Production ───────────────────────────────────────────────────────── */
type TrendUnit = 'PCS' | 'M' | 'KG';
const TREND_UNITS: TrendUnit[] = ['PCS', 'M', 'KG'];

const buildProduction = (
  trend: ProductionTrendDay[],
  previousTrend: ProductionTrendDay[] | null,
  range: PeriodRange,
  holidays: HolidayRecord[],
  summary: ProductionSummary | null,
  divisionId?: string,
  kind?: ExecutiveKpis['divisionKind'],
): ProductionDigest => {
  // The trend API widens a single-day request to its whole month.
  const days = trend.filter((d) => within(d.date, range));
  const activeDays = (unit: TrendUnit) => days.filter((d) => (d.byUom?.[unit]?.actual ?? 0) > 0).length;
  // Pieces, meters and kilograms are never added together: headline the unit
  // recorded on the most days and list the others beside it. Control Cable is
  // measured in meters; only its first stage records kilograms.
  const ranked = TREND_UNITS.filter((u) => activeDays(u) > 0)
    .sort((a, b) => Number(kind === 'CABLE' && b === 'M') - Number(kind === 'CABLE' && a === 'M')
      || activeDays(b) - activeDays(a));
  const stagesRecording = (u: TrendUnit) => manufacturingDepartments(summary, divisionId)
    .filter((d) => d.recordedUom === u)
    .map((d) => d.departmentName)
    .join(', ');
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
    otherUnits: ranked.slice(1).map((u) => ({
      unit: u,
      actual: days.reduce((s, d) => s + (d.byUom?.[u]?.actual ?? 0), 0),
      stages: stagesRecording(u),
    })),
    series: buildBuckets(range).map((b) => ({
      label: b.label,
      ...sum(days.filter((d) => within(d.date, b))),
      offDay: range.days <= 31 ? offDayOf(b, holidays) : undefined,
    })),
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

const MAX_PAGES = 40;
const invoiceDate = (inv: InvoiceRecord): string => String(inv.invoiceDate ?? '').slice(0, 10);

interface DatedListSource<T> {
  path: string;
  pageSize: number;
  dateField: string;
  /** Unique field, used when paging by date turns out to be unreliable. */
  numberField: string;
  dateOf: (row: T) => string;
}

/**
 * Documents dated on or after `since`. Pages run newest first and stop once
 * they pass `since`. Many documents share a date, and the server breaks those
 * ties in no fixed order, so a row repeated across pages means another one was
 * skipped: the list is then read again in full, by document number.
 */
const fetchSince = async <T extends { id: string }>(
  { path, pageSize, dateField, numberField, dateOf }: DatedListSource<T>,
  since: string,
  divisionId?: string,
): Promise<T[]> => {
  const readPages = async (sortField: string): Promise<T[] | null> => {
    const byId = new Map<string, T>();
    let received = 0;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const res = await apiService.get<{ data?: T[] }>(path, {
        page: String(page),
        limit: String(pageSize),
        sortField,
        sortOrder: 'DESC',
        ...(divisionId ? { divisionId } : {}),
      }, { silent: true }); // a role without access gets the page banner, not an error popup
      const rows = Array.isArray(res?.data) ? res.data : [];
      rows.forEach((row) => byId.set(row.id, row));
      received += rows.length;
      const byDate = sortField === dateField;
      if (byDate && byId.size < received) return null;
      if (rows.length < pageSize || (byDate && dateOf(rows[rows.length - 1]) < since)) {
        return [...byId.values()].filter((row) => dateOf(row) >= since);
      }
    }
    // Better no figure than a silently understated one.
    throw new Error('Too many documents in the selected period');
  };
  return (await readPages(dateField)) ?? (await readPages(numberField)) ?? [];
};

/**
 * Read from the invoice list on purpose. `/sales/analytics/dashboard` updates
 * order statuses as a side effect of being read, and `/customer-rankings`
 * ignores the date range, so neither is suitable for this page.
 */
const fetchInvoicesSince = (since: string, divisionId?: string): Promise<InvoiceRecord[]> =>
  fetchSince<InvoiceRecord>({
    path: '/sales/invoices', pageSize: 500, dateField: 'invoiceDate', numberField: 'invoiceNo', dateOf: invoiceDate,
  }, since, divisionId);

/**
 * 300 is the server's page limit for delivery notes: asking for more would make
 * a full page look like the last one. Not filtered by division, see `forDivision`.
 */
const fetchDeliveriesSince = (since: string): Promise<DeliveryRecord[]> =>
  fetchSince<DeliveryRecord>({
    path: '/sales/deliveries', pageSize: 300, dateField: 'deliveryDate', numberField: 'deliveryNumber', dateOf: deliveryDate,
  }, since);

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

  const gross = total(current);
  return {
    gross,
    previousGross: total(active.filter((inv) => within(invoiceDate(inv), previous))),
    paid: current.reduce((s, inv) => s + (Number(inv.paidAmount) || 0), 0),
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
        primary: `PKR ${fmtQty(Math.round(row.amount))}`,
        secondary: formatQuantities(row.quantities),
        payment: paymentState(row.amount, row.paid),
        share: gross > 0 ? row.amount / gross : null,
      })),
  };
};

/** Used when the user may see the dashboard but not delivery notes. */
const customersFromDispatch = (res: DashboardTopCustomersResponse, unit: string): CustomerRow[] =>
  res.topCustomers.map((c) => ({
    id: c.id,
    name: c.name,
    count: c.deliveryCount,
    countLabel: 'delivery' as const,
    primary: `${fmtQty(c.salesGross)} ${c.unit ?? unit}`,
    secondary: c.otherUnits?.length ? joinQuantities(c.otherUnits) : '',
    payment: null,
    share: res.summary.totalSoldGross > 0 ? c.salesGross / res.summary.totalSoldGross : null,
  }));

const rankingFromDispatch = (res: DashboardTopCustomersResponse, unit: string): CustomerShare[] =>
  customersFromDispatch(res, unit).map((c, i) => ({
    id: c.id, name: c.name, value: res.topCustomers[i].salesGross, text: c.primary, share: c.share,
  })).filter((c) => c.value > 0);

/** Unit of the order-load figures. The API states it; older responses fall back to the division. */
export const orderLoadUnit = (
  kpis: ExecutiveKpis | null,
  orderLoad?: DashboardTopCustomersResponse['summary'] | null,
): string => {
  if (orderLoad?.unit) return orderLoad.unit;
  if (kpis?.divisionKind === 'SPOKE') return 'GRS';
  return kpis?.divisionKind === 'CABLE' ? 'M' : 'units';
};

/* ── Dispatches (delivery notes) ──────────────────────────────────────── */
interface DeliveryRecord {
  id: string;
  customerId?: string | null;
  customer?: { companyName?: string | null; name?: string | null } | null;
  customerName?: string | null;
  divisionId?: string | null;
  salesOrder?: { orderNumber?: string | null } | null;
  deliveryDate?: string | null;
  createdAt?: string | null;
  status?: string | null;
  /** Server check: the note is marked dispatched but its stock-out is not posted. */
  stockPostingPending?: boolean;
  lines?: DeliveryLine[];
  /** Kept by the server on unposted notes, whose `lines` it empties. */
  itemsSummary?: Array<{
    itemId?: string | null;
    dispatchedQuantity?: number | null;
    uom?: string | null;
    packagingUnit?: string | null;
    packagingSize?: number | null;
    socNumber?: string | null;
  }>;
}

interface DeliveryLine {
  itemId?: string | null;
  quantity?: number | string | null;
  uomCode?: string | null;
  packagingUnit?: string | null;
  packagingSize?: number | string | null;
  socNumber?: string | null;
  unitPrice?: number | string | null;
  taxAmount?: number | string | null;
  lineTotal?: number | string | null;
}

const DISPATCHED_STATUSES = new Set(['CONFIRMED', 'SHIPPED', 'DISPATCHED', 'DELIVERED']);
const DEFAULT_GRS_PER_CARTON = 10;
const CHART_CUSTOMER_COUNT = 10;

const deliveryDate = (d: DeliveryRecord): string => String(d.deliveryDate || d.createdAt || '').slice(0, 10);

const customerName = (d: DeliveryRecord): string =>
  (d.customer?.companyName || d.customerName || d.customer?.name || '').trim() || 'Customer';

/** Same figure an invoice raised from the delivery note would carry for the line. */
const lineValue = (line: DeliveryLine): number =>
  Number(line.lineTotal)
  || (Number(line.quantity) || 0) * (Number(line.unitPrice) || 0) + (Number(line.taxAmount) || 0);

/**
 * Delivery notes reduced to the lines of one division. The API can only filter
 * by a note's main order, which misses notes without one and lines that belong
 * to another order, so lines are matched here as the order-load API does it: by
 * their own order, then the note's. Lines with no order are told by their unit.
 */
const forDivision = (
  records: DeliveryRecord[],
  unpackaged: Set<string>,
  divisionId: string | undefined,
  kind: ExecutiveKpis['divisionKind'] | undefined,
): DeliveryRecord[] => {
  const divisionBySoc = new Map<string, string>();
  records.forEach((d) => {
    if (d.salesOrder?.orderNumber && d.divisionId) {
      divisionBySoc.set(d.salesOrder.orderNumber.trim().toUpperCase(), d.divisionId);
    }
  });
  const belongs = (d: DeliveryRecord, line: DeliveryLine): boolean => {
    if (!divisionId) return true;
    const owner = divisionBySoc.get(String(line.socNumber ?? '').trim().toUpperCase()) ?? d.divisionId;
    if (owner) return owner === divisionId;
    const code = String(line.uomCode || 'GRS').trim().toUpperCase();
    return (kind === 'CABLE' && code === 'M') || (kind === 'SPOKE' && Boolean(GRS_FACTORS[code]));
  };
  return records
    .map((d) => {
      const lines: DeliveryLine[] = d.stockPostingPending
        ? (d.itemsSummary ?? []).map((i) => ({ ...i, quantity: i.dispatchedQuantity, uomCode: i.uom }))
        : d.lines ?? [];
      return {
        ...d,
        lines: lines.filter((line) => belongs(d, line)).map((line) => (
          line.uomCode === 'M' && line.itemId && unpackaged.has(line.itemId) ? { ...line, packagingSize: null } : line)),
      };
    })
    .filter((d) => d.lines.length > 0);
};

interface DispatchTotals { quantities: Map<string, number>; cartons: number; coils: number; deliveries: number }

const sumDeliveries = (deliveries: DeliveryRecord[]): DispatchTotals => {
  const totals: DispatchTotals = { quantities: new Map(), cartons: 0, coils: 0, deliveries: deliveries.length };
  deliveries.forEach((delivery) => (delivery.lines ?? []).forEach((line) => {
    const code = String(line.uomCode || 'GRS').trim().toUpperCase();
    const quantity = Number(line.quantity) || 0;
    addQuantity(totals.quantities, quantity, code);
    const size = Number(line.packagingSize) || 0;
    if (code === 'M' && size > 0 && /^coils?$/i.test(line.packagingUnit ?? '')) totals.coils += quantity / size;
    if (GRS_FACTORS[code] && String(line.packagingUnit || 'CTN').toUpperCase() === 'CTN') {
      totals.cartons += (quantity * GRS_FACTORS[code]) / (size > 1 ? size : DEFAULT_GRS_PER_CARTON);
    }
  }));
  return totals;
};

/** Cartons of the GRS total or coils of the M total; empty when nothing converts. */
const formatPackages = ({ cartons, coils }: DispatchTotals, unit: string): string => {
  const text = (count: number, label: string) => (count > 0 ? `${fmtQty(Math.round(count * 10) / 10)} ${label}` : '');
  if (unit === 'GRS') return text(cartons, 'CTN');
  return unit === 'M' ? text(coils, 'Coils') : '';
};

/** "1,250 GRS / 125 CTN" for Spoke, "48,000 M / 120 Coils" for Control Cable, both joined for all divisions. */
const formatDispatch = (totals: DispatchTotals): string =>
  [...totals.quantities.entries()]
    .filter(([, value]) => value > 0)
    .map(([unit, value]) => [`${fmtQty(Math.round(value * 10) / 10)} ${unit}`, formatPackages(totals, unit)]
      .filter(Boolean).join(' / '))
    .join(' + ');

/**
 * Dispatched totals from posted delivery notes only. Invoices and payments play
 * no part, so goods that left the factory count from the day they left.
 */
const buildDispatch = (
  records: DeliveryRecord[],
  range: PeriodRange,
  holidays: HolidayRecord[],
  /** Items whose master has no package size. */
  unpackaged: Set<string>,
  divisionId?: string,
  kind?: ExecutiveKpis['divisionKind'],
): DispatchDigest => {
  const dispatched = forDivision(records, unpackaged, divisionId, kind).filter((d) =>
    DISPATCHED_STATUSES.has(String(d.status ?? '').trim().toUpperCase())
    && within(deliveryDate(d), range)
    // Internal stock transfers, left out by the existing dashboard as well.
    && !customerName(d).toUpperCase().includes('SAFETY STOCK'));
  const posted = dispatched.filter((d) => !d.stockPostingPending);
  const unposted = dispatched.filter((d) => d.stockPostingPending);
  const values = posted.flatMap((d) => d.lines ?? []).filter((l) => Number(l.quantity) > 0).map(lineValue);

  const total = sumDeliveries(posted);
  // One unit per chart: the division's own, else the first one recorded.
  const recorded = [...total.quantities.keys()];
  const preferred = kind === 'CABLE' ? 'M' : 'GRS';
  const unit = recorded.length === 0 || recorded.includes(preferred) ? preferred : recorded[0];

  const toPoint = (label: string, deliveries: DeliveryRecord[]): DispatchPoint => {
    const totals = sumDeliveries(deliveries);
    return {
      label,
      value: Math.round((totals.quantities.get(unit) ?? 0) * 10) / 10,
      text: formatDispatch(totals) || `0 ${unit}`,
      deliveries: totals.deliveries,
    };
  };

  const groups = new Map<string, { name: string; deliveries: DeliveryRecord[] }>();
  posted.forEach((d) => {
    const name = customerName(d);
    const key = d.customerId || name;
    const group = groups.get(key) ?? { name, deliveries: [] };
    group.deliveries.push(d);
    groups.set(key, group);
  });
  const ranked = [...groups.entries()]
    .map(([id, group]) => ({ id, ...toPoint(group.name, group.deliveries) }))
    .sort((a, b) => b.value - a.value || b.deliveries - a.deliveries);

  const quantity = total.quantities.get(unit) ?? 0;
  const shareOf = (value: number): number | null => (value > 0 && quantity > 0 ? value / quantity : null);

  return {
    unit,
    total: formatDispatch(total) || `0 ${unit}`,
    packages: recorded.length > 1 ? formatDispatch(total) : formatPackages(total, unit),
    quantity,
    estimatedValue: values.reduce((s, v) => s + v, 0),
    unpricedLines: values.filter((v) => v <= 0).length,
    deliveryCount: posted.length,
    unposted: unposted.length
      ? { total: formatDispatch(sumDeliveries(unposted)), deliveryCount: unposted.length }
      : null,
    series: buildBuckets(range).map((b) => ({
      ...toPoint(b.label, posted.filter((d) => within(deliveryDate(d), b))),
      offDay: range.days <= 31 ? offDayOf(b, holidays) : undefined,
    })),
    byCustomer: ranked.filter((c) => c.value > 0).slice(0, CHART_CUSTOMER_COUNT)
      .map(({ label, value, text, deliveries }) => ({ label, value, text, deliveries })),
    customers: ranked.slice(0, TOP_CUSTOMER_COUNT).map((c) => ({
      id: c.id,
      name: c.label,
      count: c.deliveries,
      countLabel: 'delivery' as const,
      primary: c.text,
      secondary: '',
      payment: null,
      share: shareOf(c.value),
    })),
    ranking: ranked.filter((c) => c.text !== `0 ${unit}`).map((c) => ({
      id: c.id,
      name: c.label,
      value: c.value,
      // Across all divisions a customer may have goods in another unit only.
      text: c.value > 0 ? `${fmtQty(c.value)} ${unit}` : c.text,
      share: shareOf(c.value),
    })),
  };
};

/** Process order of the two lines. The first match wins; unknown stages follow in the API's order. */
const STAGE_ORDER = [
  /straighten/i, /swagg?ing/i, /^spoke( \(header\)| heading)?$/i, /^(spoke )?plating/i, /(spoke|hand) packing/i,
  /flattening/i, /spiral/i, /pvc/i, /^packing/i, /cutting/i,
];

export const stageRank = (name: string): number => {
  const rank = STAGE_ORDER.findIndex((stage) => stage.test(name.trim()));
  return rank === -1 ? STAGE_ORDER.length : rank;
};

const STORE_STAGE = /raw material|\brm\b|\bstores?\b|warehouse/i;

/**
 * Manufacturing departments of the applied division that have entries. Store
 * stages are left out: the API reports their purchase receipts as "entries".
 * Sorted in process order.
 */
export const manufacturingDepartments = (
  summary: ProductionSummary | null,
  divisionId?: string,
): ProductionSummary['departments'] =>
  (summary?.departments ?? []).filter((d) =>
    d.entryCount > 0
    && !STORE_STAGE.test(d.departmentName)
    && (!divisionId || !d.divisionId || d.divisionId === divisionId))
    .sort((a, b) => stageRank(a.departmentName) - stageRank(b.departmentName));

/* ── Stage output ─────────────────────────────────────────────────────── */
export interface StageOutput {
  id: string;
  /** Position in the process and name, matching the Department Breakdown. */
  label: string;
  unit: string;
  target: number;
  actual: number;
  /** Output in pieces, for stages shown in GRS. */
  pieces: number | null;
}

/**
 * Target and actual of each stage in process order. Stages recorded in another
 * unit, such as Flattening in KG, cannot share the axis: they go to `others`.
 */
export const buildStageOutput = (
  summary: ProductionSummary | null,
  divisionId?: string,
  kind?: ExecutiveKpis['divisionKind'],
): { unit: string; stages: StageOutput[]; others: StageOutput[] } => {
  const all = manufacturingDepartments(summary, divisionId).map((d, index): StageOutput => {
    const recorded = d.recordedUom ?? (kind === 'CABLE' ? 'M' : 'PCS');
    const factor = recorded === 'PCS' ? 1 / PIECES_PER_GROSS : 1;
    const actual = Number(d.actualQuantity) || 0;
    return {
      id: d.departmentId,
      label: `${index + 1}. ${d.departmentName}`,
      unit: recorded === 'PCS' ? 'GRS' : recorded,
      target: (Number(d.targetQuantity) || 0) * factor,
      actual: actual * factor,
      pieces: recorded === 'PCS' ? actual : null,
    };
  });
  const preferred = kind === 'CABLE' ? 'M' : 'GRS';
  const unit = all.some((s) => s.unit === preferred) ? preferred : all[0]?.unit ?? preferred;
  return { unit, stages: all.filter((s) => s.unit === unit), others: all.filter((s) => s.unit !== unit) };
};

/* ── Maintenance ──────────────────────────────────────────────────────── */
interface JobCardRecord { id: string; currentStatus?: string | null; machineId?: string | null; machine?: { id?: string } | null }

/** Same finished states as the maintenance KPIs. */
const DONE_JOB_CARDS = new Set(['COMPLETED', 'PENDING_VERIFICATION', 'VERIFIED', 'APPROVED', 'CLOSED']);
const JOB_CARD_PAGE = 200;
const TOP_MACHINE_COUNT = 5;

const fetchJobCards = async (range: PeriodRange, divisionId?: string, sectionId?: string): Promise<JobCardRecord[]> => {
  const cards: JobCardRecord[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const res = await apiService.get<{ data?: JobCardRecord[] }>('/master-data/maintenance/job-cards', {
      page: String(page),
      limit: String(JOB_CARD_PAGE),
      dateFrom: range.from,
      dateTo: range.to,
      ...(divisionId ? { divisionId } : {}),
      ...(sectionId ? { sectionId } : {}),
    }, { silent: true });
    const rows = Array.isArray(res?.data) ? res.data : [];
    cards.push(...rows);
    if (rows.length < JOB_CARD_PAGE) return cards;
  }
  throw new Error('Too many job cards in the selected period');
};

const statusOf = (card: JobCardRecord): string => String(card.currentStatus ?? '').toUpperCase();

const buildJobCards = (cards: JobCardRecord[]): JobCardDigest => {
  const active = cards.filter((c) => statusOf(c) !== 'CANCELLED');
  const open = active.filter((c) => ['OPEN', 'ASSIGNED'].includes(statusOf(c))).length;
  const closed = active.filter((c) => DONE_JOB_CARDS.has(statusOf(c))).length;
  // On hold, waiting for parts and sent back for rework are all still being worked on.
  return { open, closed, inProgress: active.length - open - closed };
};

const buildMachines = (machines: MachinePerformanceItem[], cards: JobCardRecord[]): MachineDowntime[] =>
  machines
    .filter((m) => m.downtimeHours > 0)
    .sort((a, b) => b.downtimeHours - a.downtimeHours)
    .slice(0, TOP_MACHINE_COUNT)
    .map((m) => ({
      id: m.id,
      code: m.machineCode || m.machineName,
      stage: m.departmentName ?? '',
      hours: Math.round(m.downtimeHours * 10) / 10,
      jobCards: cards.filter((c) => statusOf(c) !== 'CANCELLED' && (c.machineId ?? c.machine?.id) === m.id).length,
    }));

/* ── Stage downtime (loaded when a stage is opened) ───────────────────── */
export interface DowntimeReasonRow { reason: string; hours: number; entryCount: number }

export interface StageDowntime {
  totalHours: number;
  entryCount: number;
  reasons: DowntimeReasonRow[];
  jobCards: { count: number; openCount: number; hours: number };
}

export const loadStageDowntime = async (
  departmentId: string,
  range: PeriodRange,
  { divisionId, sectionId, shiftId }: Pick<Dashboard2027Filters, 'divisionId' | 'sectionId' | 'shiftId'>,
): Promise<StageDowntime> => {
  const res = await apiService.get<{ success: boolean; data: StageDowntime }>('/dashboard/production/downtime-reasons', {
    departmentId,
    dateFrom: range.from,
    dateTo: range.to,
    ...(divisionId ? { divisionId } : {}),
    ...(sectionId ? { sectionId } : {}),
    ...(shiftId ? { shiftId } : {}),
  }, { silent: true });
  if (!res?.success) throw new Error('Request failed');
  return res.data;
};

const TOP_REASON_COUNT = 6;

/** The largest reasons, then one `Other` row for the rest and for hours logged simply as "Other". */
export const groupReasons = (reasons: DowntimeReasonRow[]): { top: DowntimeReasonRow[]; other: DowntimeReasonRow[] } => {
  const isOther = (r: DowntimeReasonRow) => /^others?$/i.test(r.reason.trim());
  const named = reasons.filter((r) => !isOther(r)).sort((a, b) => b.hours - a.hours);
  return { top: named.slice(0, TOP_REASON_COUNT), other: [...reasons.filter(isOther), ...named.slice(TOP_REASON_COUNT)] };
};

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

  const [
    trend, previousTrend, productionSummary, kpis, topCustomers, salesDigest, deliveries, holidays, items, machines, jobCards,
  ] = await Promise.all([
    take('Production trend', unwrap(dashboardService.getProductionTrend(range.days, production))),
    take('', unwrap(dashboardService.getProductionTrend(range.days, {
      ...production, dateFrom: previous.from, dateTo: previous.to,
    }))),
    take('Production summary', unwrap(dashboardService.getProduction(production))),
    take('Operations', unwrap(dashboardService.getExecutiveKpis(sales))),
    take('Order fulfillment', unwrap(dashboardService.getSalesTopCustomers(sales))),
    take('Invoices', fetchInvoicesSince(previous.from, divisionId).then((rows) => buildSales(rows, range))),
    take('Delivery notes', fetchDeliveriesSince(range.from)),
    // Optional: without HR access only Sundays are marked.
    take('', apiService.get<{ data?: HolidayRecord[] }>('/hr/holidays', undefined, { silent: true })
      .then((res) => (Array.isArray(res?.data) ? res.data : []))),
    // Optional: the delivery API assumes a coil size for items that have none.
    take('', apiService.get<{ data?: Array<{ id: string; packagingSize?: number | string | null }> }>('/items', {
      view: 'directory', itemTypes: 'FINISHED_GOOD', limit: '5000', ...(divisionId ? { divisionId } : {}),
    }, { silent: true }).then((res) => (Array.isArray(res?.data) ? res.data : []))),
    take('Machine downtime', unwrap(dashboardService.getMachinePerformance({ ...sales, sectionId }))),
    // Optional: the card itself says when job cards cannot be shown.
    take('', fetchJobCards(range, divisionId, sectionId)),
  ]);

  const unpackaged = new Set((items ?? []).filter((i) => !(Number(i.packagingSize) > 0)).map((i) => i.id));
  const dispatch = deliveries ? buildDispatch(deliveries, range, holidays ?? [], unpackaged, divisionId, kpis?.divisionKind) : null;

  return {
    range,
    production: trend ? buildProduction(
      trend, previousTrend, range, holidays ?? [], productionSummary, divisionId, kpis?.divisionKind,
    ) : null,
    productionSummary,
    kpis,
    orderLoad: topCustomers?.summary ?? null,
    sales: salesDigest,
    dispatch,
    dispatchedCustomers: dispatch?.customers
      ?? (topCustomers ? customersFromDispatch(topCustomers, orderLoadUnit(kpis, topCustomers.summary)) : null),
    ranking: dispatch?.ranking ?? (topCustomers ? rankingFromDispatch(topCustomers, orderLoadUnit(kpis, topCustomers.summary)) : null),
    machines: machines ? buildMachines(machines, jobCards ?? []) : null,
    jobCards: jobCards ? buildJobCards(jobCards) : null,
    failed,
  };
};
