/* ─────────────────────────────────────────────────────────────────────────────
 * salesMarketingData.ts — pure date-range helpers and aggregation for the
 * Sales & Marketing Dashboard. Everything here works on rows already read from
 * the read-only list APIs (Sales Orders, Delivery Notes, Sales Invoices).
 * ──────────────────────────────────────────────────────────────────────────── */

import dayjs, { type Dayjs } from 'dayjs';
import { buildReadiness, type Readiness, type SalesLine, type SellingItem, type StockSnapshot } from './fgReadiness';
import { resolvePackConfig } from '../../pages/sales/orderCommandFilters.util';

// ===================== FILTERS =====================

export type DivisionKey = 'ALL' | 'SPI' | 'CCD';

export const DIVISION_OPTIONS: { value: DivisionKey; label: string }[] = [
  { value: 'ALL', label: 'All Divisions' },
  { value: 'SPI', label: 'DIV-001-SPI Spoke Division' },
  { value: 'CCD', label: 'DIV-002-CCD Control Cable Division' },
];

export type DatePreset = 'THIS_MONTH' | 'LAST_MONTH' | 'LAST_30' | 'THIS_QUARTER' | 'THIS_YEAR' | 'CUSTOM';

export const DATE_PRESET_OPTIONS: { value: DatePreset; label: string }[] = [
  { value: 'THIS_MONTH', label: 'This Month' },
  { value: 'LAST_MONTH', label: 'Last Month' },
  { value: 'LAST_30', label: 'Last 30 Days' },
  { value: 'THIS_QUARTER', label: 'This Quarter' },
  { value: 'THIS_YEAR', label: 'This Year' },
  { value: 'CUSTOM', label: 'Custom Range' },
];

export interface DashboardFilters {
  division: DivisionKey;
  preset: DatePreset;
  customRange: [string, string] | null;
  customerId: string | null;
}

export const DEFAULT_FILTERS: DashboardFilters = {
  division: 'ALL',
  preset: 'THIS_MONTH',
  customRange: null,
  customerId: null,
};

export interface PeriodWindow {
  start: string; // YYYY-MM-DD inclusive
  end: string; // YYYY-MM-DD inclusive
  prevStart: string;
  prevEnd: string;
  days: number;
  label: string;
}

const fmt = (d: Dayjs) => d.format('YYYY-MM-DD');

export const resolvePeriod = (filters: DashboardFilters, today: Dayjs = dayjs()): PeriodWindow => {
  let start: Dayjs;
  let end: Dayjs;
  switch (filters.preset) {
    case 'LAST_MONTH':
      start = today.subtract(1, 'month').startOf('month');
      end = start.endOf('month');
      break;
    case 'LAST_30':
      start = today.subtract(29, 'day').startOf('day');
      end = today;
      break;
    case 'THIS_QUARTER': {
      const qStartMonth = Math.floor(today.month() / 3) * 3;
      start = today.month(qStartMonth).startOf('month');
      end = today;
      break;
    }
    case 'THIS_YEAR':
      start = today.startOf('year');
      end = today;
      break;
    case 'CUSTOM':
      if (filters.customRange) {
        start = dayjs(filters.customRange[0]);
        end = dayjs(filters.customRange[1]);
        break;
      }
      start = today.startOf('month');
      end = today;
      break;
    case 'THIS_MONTH':
    default:
      start = today.startOf('month');
      end = today;
  }
  const days = Math.max(1, end.startOf('day').diff(start.startOf('day'), 'day') + 1);
  const prevEnd = start.subtract(1, 'day');
  const prevStart = prevEnd.subtract(days - 1, 'day');
  return {
    start: fmt(start),
    end: fmt(end),
    prevStart: fmt(prevStart),
    prevEnd: fmt(prevEnd),
    days,
    label: `${start.format('DD MMM YYYY')} – ${end.format('DD MMM YYYY')}`,
  };
};

// ===================== ROW HELPERS =====================

export type DivisionCode = 'SPI' | 'CCD' | 'OTHER';

export const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const dateOf = (v: unknown): string => String(v ?? '').slice(0, 10);

export const divisionCodeOf = (division: any): DivisionCode => {
  const s = `${division?.divisionCode || division?.code || ''} ${division?.name || ''}`.toUpperCase();
  if (s.includes('CCD') || s.includes('CONTROL CABLE')) return 'CCD';
  if (s.includes('SPI') || s.includes('SPD') || s.includes('SPOKE')) return 'SPI';
  return 'OTHER';
};

export const unitOfDivision = (code: DivisionCode): 'GRS' | 'M' => (code === 'CCD' ? 'M' : 'GRS');

export const packOfDivision = (code: DivisionCode): { label: string; size: number } => {
  const cfg = resolvePackConfig(unitOfDivision(code), code);
  return { label: cfg.packUnitLabel || (code === 'CCD' ? 'Coils' : 'CTN'), size: cfg.defaultPackSize || 1 };
};

const customerNameOf = (row: any): string =>
  String(row?.customer?.companyName || row?.customer?.name || row?.customerName || 'Unknown Customer').trim();

const customerIdOf = (row: any): string => String(row?.customerId || row?.customer?.id || customerNameOf(row));

/** Quantity of one line in its division's selling unit (lines in other units are skipped). */
export const lineQty = (line: any, code: DivisionCode): number => {
  const uom = String(line?.uomCode || line?.uom?.code || line?.uom?.name || '').trim().toUpperCase();
  const unit = unitOfDivision(code);
  if (!uom) return num(line?.quantity);
  if (unit === 'M' && ['M', 'MTR', 'MTRS', 'METER', 'METERS', 'METRE', 'METRES'].includes(uom)) return num(line?.quantity);
  if (code === 'SPI' && ['PCS', 'PC', 'PIECES'].includes(uom)) return num(line?.quantity) / 144;
  if (unit === 'GRS' && ['GRS', 'GROSS'].includes(uom)) return num(line?.quantity);
  return 0;
};

export interface QtyByDivision {
  SPI: number; // GRS
  CCD: number; // M
}

export const emptyQty = (): QtyByDivision => ({ SPI: 0, CCD: 0 });

export const addQty = (target: QtyByDivision, code: DivisionCode, qty: number) => {
  if (code === 'SPI' || code === 'CCD') target[code] += qty;
};

// ===================== NORMALISED RECORDS =====================

const salesLine = (line: any, division: DivisionCode): SalesLine => ({
  id: String(line.itemId || line.item?.id || ''),
  code: String(line.item?.itemCode || line.itemCode || '').trim(),
  name: String(line.item?.name || line.itemName || line.description || 'Unnamed item').trim(),
  baseUnit: String(line.item?.baseUom?.code || ''),
  unitId: String(line.item?.baseUomId || line.item?.baseUom?.id || ''),
  packSize: num(line.packagingSize || line.item?.packagingSize),
  qty: lineQty(line, division),
  shipped: lineQty({ ...line, quantity: line.shippedQuantity }, division),
  soc: String(line.socNumber || '').trim(),
});

export interface OrderRec {
  lines?: SalesLine[];
  id: string;
  number: string;
  date: string;
  status: string;
  customerId: string;
  customerName: string;
  division: DivisionCode;
  value: number;
  qty: number;
  /** Quantity already shipped against this order (order lines' shipped quantity). */
  shippedQty: number;
}

export interface DeliveryRec {
  lines?: SalesLine[];
  id: string;
  number: string;
  orderId: string | null;
  date: string;
  customerId: string;
  customerName: string;
  division: DivisionCode;
  value: number;
  qty: number;
}

export interface InvoiceRec {
  id: string;
  orderId: string | null;
  date: string;
  dueDate: string | null;
  customerId: string;
  customerName: string;
  division: DivisionCode;
  total: number;
  paid: number;
  balance: number;
}

const EXCLUDED_ORDER = new Set(['cancelled', 'canceled', 'rejected', 'void']);
/** Posted (verified) Delivery Notes only: drafts, pending and cancelled notes are left out. */
const POSTED_DELIVERY = new Set(['confirmed', 'shipped', 'delivered', 'complete', 'completed', 'posted', 'dispatched']);
const EXCLUDED_INVOICE = new Set(['draft', 'cancelled', 'canceled', 'void', 'reversed']);

export const normaliseOrders = (rows: any[]): OrderRec[] =>
  rows
    .filter((r) => !EXCLUDED_ORDER.has(String(r?.status || '').toLowerCase()))
    .map((r) => {
      const division = divisionCodeOf(r?.division);
      const items: any[] = Array.isArray(r?.items) ? r.items : [];
      return {
        id: String(r.id),
        number: String(r.orderNumber || ''),
        lines: items.map(it => salesLine(it, division)),
        date: dateOf(r.orderDate || r.createdAt),
        status: String(r.status || 'Draft'),
        customerId: customerIdOf(r),
        customerName: customerNameOf(r),
        division,
        value: num(r.totalAmount),
        qty: items.reduce((s, it) => s + lineQty(it, division), 0),
        shippedQty: items.reduce((s, it) => s + lineQty({ ...it, quantity: it?.shippedQuantity }, division), 0),
      };
    });

export const normaliseDeliveries = (rows: any[]): DeliveryRec[] =>
  rows
    .filter((r) => POSTED_DELIVERY.has(String(r?.status || '').toLowerCase()))
    .map((r) => {
      const division = divisionCodeOf(r?.salesOrder?.division);
      const lines: any[] = Array.isArray(r?.lines) ? r.lines : [];
      return {
        id: String(r.id),
        number: String(r.deliveryNumber || r.gatePassNumber || ''),
        lines: lines.map(line => salesLine(line, division)),
        orderId: r.salesOrderId ? String(r.salesOrderId) : null,
        date: dateOf(r.deliveryDate || r.createdAt),
        customerId: customerIdOf(r),
        customerName: customerNameOf(r),
        division,
        value: num(r.totalAmount),
        qty: lines.reduce((s, l) => s + lineQty(l, division), 0),
      };
    });

export const normaliseInvoices = (rows: any[]): InvoiceRec[] =>
  rows
    .filter((r) => !EXCLUDED_INVOICE.has(String(r?.status || '').toLowerCase()))
    .map((r) => {
      const total = num(r.totalAmount);
      const paid = num(r.paidAmount);
      return {
        id: String(r.id),
        orderId: r.salesOrderId ? String(r.salesOrderId) : null,
        date: dateOf(r.invoiceDate || r.createdAt),
        dueDate: r.dueDate ? dateOf(r.dueDate) : null,
        customerId: customerIdOf(r),
        customerName: customerNameOf(r),
        division: divisionCodeOf(r?.division || r?.salesOrder?.division),
        total,
        paid,
        balance: r.balance !== undefined && r.balance !== null ? num(r.balance) : Math.max(0, total - paid),
      };
    });

// ===================== AGGREGATES =====================

export type PaymentStatus = 'Paid' | 'Part Paid' | 'Unpaid' | 'Not Invoiced';

export interface DayPoint {
  date: string;
  dayIndex: number;
  label: string;
  current: number;
  previous: number;
  dispatched: number;
  /** Daily quantities per division (GRS for Spoke, M for Control Cable). */
  currentQty: QtyByDivision;
  previousQty: QtyByDivision;
  dispatchedQty: QtyByDivision;
  fulfillmentPct: number | null;
  collectionPct: number | null;
  offDay: 'SUN' | 'HOLIDAY' | null;
  offDayName?: string;
}

export interface PipelineStage {
  key: string;
  title: string;
  count: number;
  value: number;
  customers: { name: string; value: number; count: number }[];
}

export interface CustomerRank {
  customerId: string;
  name: string;
  dispatchedValue: number;
  invoicedValue: number;
  dispatchedQty: QtyByDivision;
  paymentStatus: PaymentStatus;
}

/** One Sales Order (SOC) with its ordered, dispatched and remaining quantity. */
export interface OrderBalanceRec {
  readiness: Readiness;
  id: string;
  number: string;
  date: string;
  status: string;
  customerId: string;
  customerName: string;
  division: DivisionCode;
  value: number;
  orderedQty: number;
  dispatchedQty: number;
  balanceQty: number;
  fulfilledPct: number;
  completed: boolean;
}

export interface DashboardSummary {
  sellingItems: SellingItem[];
  period: PeriodWindow;
  divisionKey: DivisionKey;
  /** Division whose unit the Quantity view uses; null when the data mixes GRS and M. */
  quantityDivision: 'SPI' | 'CCD' | null;
  orderValue: number;
  orderCount: number;
  orderQty: QtyByDivision;
  dispatchedValue: number;
  dispatchedQty: QtyByDivision;
  deliveryCount: number;
  fulfillmentPct: number;
  /** Orders placed in the period: quantity dispatched against them (capped at the ordered quantity). */
  fulfilledQty: QtyByDivision;
  /** Orders placed in the period: quantity still to dispatch. */
  balanceQty: QtyByDivision;
  pendingOrderCount: number;
  orderBalances: OrderBalanceRec[];
  invoicedValue: number;
  paidValue: number;
  collectionPct: number;
  overdueBalance: number;
  overdueCount: number;
  previousOrderValue: number;
  orderGrowthPct: number | null;
  divisionShare: { SPI: number; CCD: number; OTHER: number };
  days: DayPoint[];
  pipeline: PipelineStage[];
  customers: CustomerRank[];
}

export interface HolidayLike {
  holidayName?: string | null;
  holidayDate?: string | null;
  isRecurring?: boolean;
  status?: string | null;
}

const PIPELINE_DEF: { key: string; title: string; statuses: string[] }[] = [
  { key: 'pending', title: 'Pending / New', statuses: ['draft', 'pending', 'new', 'open', 'submitted', 'on hold'] },
  { key: 'confirmed', title: 'Confirmed', statuses: ['confirmed', 'approved', 'processing', 'in production', 'in progress', 'ready'] },
  { key: 'dispatched', title: 'Dispatched', statuses: ['shipped', 'dispatched', 'partially shipped', 'partially delivered', 'partial'] },
  { key: 'delivered', title: 'Delivered', statuses: ['delivered', 'completed', 'complete', 'closed', 'fulfilled'] },
  { key: 'invoiced', title: 'Invoiced', statuses: ['invoiced', 'billed', 'paid'] },
];

const CLOSED_ORDER = new Set(['delivered', 'completed', 'complete', 'closed', 'fulfilled', 'shipped']);

const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

const inRange = (date: string, start: string, end: string) => date >= start && date <= end;

export const offDayOf = (date: string, holidays: HolidayLike[]): { kind: 'SUN' | 'HOLIDAY' | null; name?: string } => {
  const holiday = holidays.find((h) => {
    const d = dateOf(h.holidayDate);
    if (!d || String(h.status ?? 'ACTIVE').toUpperCase() !== 'ACTIVE') return false;
    return d === date || (Boolean(h.isRecurring) && d.slice(5) === date.slice(5));
  });
  if (holiday) return { kind: 'HOLIDAY', name: holiday.holidayName || 'Holiday' };
  if (dayjs(date).day() === 0) return { kind: 'SUN', name: 'Sunday' };
  return { kind: null };
};

export function buildSummary(
  period: PeriodWindow,
  divisionKey: DivisionKey,
  ordersAll: OrderRec[],
  deliveriesAll: DeliveryRec[],
  invoicesAll: InvoiceRec[],
  holidays: HolidayLike[],
  today: string = dayjs().format('YYYY-MM-DD'),
  stock?: StockSnapshot,
): DashboardSummary {
  const orders = ordersAll.filter((o) => inRange(o.date, period.start, period.end));
  const prevOrders = ordersAll.filter((o) => inRange(o.date, period.prevStart, period.prevEnd));
  const deliveries = deliveriesAll.filter((d) => inRange(d.date, period.start, period.end));
  const invoices = invoicesAll.filter((i) => inRange(i.date, period.start, period.end));

  const orderQty = emptyQty();
  orders.forEach((o) => addQty(orderQty, o.division, o.qty));
  const dispatchedQty = emptyQty();
  deliveries.forEach((d) => addQty(dispatchedQty, d.division, d.qty));

  const orderValue = orders.reduce((s, o) => s + o.value, 0);
  const previousOrderValue = prevOrders.reduce((s, o) => s + o.value, 0);
  const dispatchedValue = deliveries.reduce((s, d) => s + d.value, 0);
  const invoicedValue = invoices.reduce((s, i) => s + i.total, 0);
  const paidValue = invoices.reduce((s, i) => s + i.paid, 0);
  const overdue = invoicesAll.filter((i) => i.balance > 0.5 && i.dueDate && i.dueDate < today);

  // Division share of order demand (PKR).
  const shareBase = { SPI: 0, CCD: 0, OTHER: 0 };
  orders.forEach((o) => {
    shareBase[o.division] += o.value;
  });
  const divisionShare = {
    SPI: pct(shareBase.SPI, orderValue),
    CCD: pct(shareBase.CCD, orderValue),
    OTHER: pct(shareBase.OTHER, orderValue),
  };

  // Daily series, previous period aligned by day index.
  const days: DayPoint[] = [];
  let cumOrder = 0;
  let cumDispatch = 0;
  let cumInvoiced = 0;
  let cumPaid = 0;
  for (let i = 0; i < period.days; i += 1) {
    const date = dayjs(period.start).add(i, 'day').format('YYYY-MM-DD');
    const prevDate = dayjs(period.prevStart).add(i, 'day').format('YYYY-MM-DD');
    const current = orders.filter((o) => o.date === date).reduce((s, o) => s + o.value, 0);
    const previous = prevOrders.filter((o) => o.date === prevDate).reduce((s, o) => s + o.value, 0);
    const dispatched = deliveries.filter((d) => d.date === date).reduce((s, d) => s + d.value, 0);
    const dayInv = invoices.filter((inv) => inv.date === date);
    const currentQty = emptyQty();
    orders.filter((o) => o.date === date).forEach((o) => addQty(currentQty, o.division, o.qty));
    const previousQty = emptyQty();
    prevOrders.filter((o) => o.date === prevDate).forEach((o) => addQty(previousQty, o.division, o.qty));
    const dayDispatchedQty = emptyQty();
    deliveries.filter((d) => d.date === date).forEach((d) => addQty(dayDispatchedQty, d.division, d.qty));
    cumOrder += current;
    cumDispatch += dispatched;
    cumInvoiced += dayInv.reduce((s, inv) => s + inv.total, 0);
    cumPaid += dayInv.reduce((s, inv) => s + inv.paid, 0);
    const future = date > today;
    const off = offDayOf(date, holidays);
    days.push({
      date,
      dayIndex: i + 1,
      label: dayjs(date).format('DD MMM'),
      current,
      previous,
      dispatched,
      currentQty,
      previousQty,
      dispatchedQty: dayDispatchedQty,
      fulfillmentPct: future ? null : cumOrder > 0 ? Math.min(100, pct(cumDispatch, cumOrder)) : null,
      collectionPct: future ? null : cumInvoiced > 0 ? Math.min(100, pct(cumPaid, cumInvoiced)) : null,
      offDay: off.kind,
      offDayName: off.name,
    });
  }

  // Pipeline: orders with an invoice sit in Invoiced; the rest by status.
  const invoicedOrderIds = new Set(invoicesAll.map((i) => i.orderId).filter(Boolean) as string[]);
  const pipeline: PipelineStage[] = PIPELINE_DEF.map((def) => ({ key: def.key, title: def.title, count: 0, value: 0, customers: [] }));
  const stageCustomers = pipeline.map(() => new Map<string, { name: string; value: number; count: number }>());
  orders.forEach((o) => {
    const status = o.status.toLowerCase();
    let idx = invoicedOrderIds.has(o.id) ? 4 : PIPELINE_DEF.findIndex((d) => d.statuses.includes(status));
    if (idx < 0) idx = 0;
    pipeline[idx].count += 1;
    pipeline[idx].value += o.value;
    const m = stageCustomers[idx];
    const c = m.get(o.customerId) || { name: o.customerName, value: 0, count: 0 };
    c.value += o.value;
    c.count += 1;
    m.set(o.customerId, c);
  });
  pipeline.forEach((stage, idx) => {
    stage.customers = Array.from(stageCustomers[idx].values()).sort((a, b) => b.value - a.value).slice(0, 4);
  });

  // Customer ranking.
  const custMap = new Map<string, CustomerRank & { _paid: number }>();
  const touch = (id: string, name: string) => {
    let c = custMap.get(id);
    if (!c) {
      c = { customerId: id, name, dispatchedValue: 0, invoicedValue: 0, dispatchedQty: emptyQty(), paymentStatus: 'Not Invoiced', _paid: 0 };
      custMap.set(id, c);
    }
    return c;
  };
  deliveries.forEach((d) => {
    const c = touch(d.customerId, d.customerName);
    c.dispatchedValue += d.value;
    addQty(c.dispatchedQty, d.division, d.qty);
  });
  invoices.forEach((i) => {
    const c = touch(i.customerId, i.customerName);
    c.invoicedValue += i.total;
    c._paid += i.paid;
  });
  const customers: CustomerRank[] = Array.from(custMap.values()).map(({ _paid, ...c }) => {
    let paymentStatus: PaymentStatus = 'Not Invoiced';
    if (c.invoicedValue > 0) {
      if (_paid >= c.invoicedValue - 0.5) paymentStatus = 'Paid';
      else if (_paid > 0) paymentStatus = 'Part Paid';
      else paymentStatus = 'Unpaid';
    }
    return { ...c, paymentStatus };
  });

  // Sales Order (SOC) balances: ordered minus dispatched for each order placed in the period.
  const fg = buildReadiness(orders, deliveriesAll, period.start, period.end, stock);
  const deliveredByOrder = new Map<string, number>();
  deliveriesAll.forEach((d) => {
    if (d.orderId) deliveredByOrder.set(d.orderId, (deliveredByOrder.get(d.orderId) || 0) + d.qty);
  });
  const fulfilledQty = emptyQty();
  const balanceQty = emptyQty();
  const orderBalances: OrderBalanceRec[] = orders
    .map((o) => {
      const allocation = fg.results.get(o.id);
      const dispatched = allocation?.dispatched ?? Math.max(o.shippedQty, deliveredByOrder.get(o.id) || 0);
      const balance = Math.max(0, o.qty - dispatched);
      addQty(fulfilledQty, o.division, Math.min(o.qty, dispatched));
      addQty(balanceQty, o.division, balance);
      const completed = o.qty > 0 ? balance < 0.001 : CLOSED_ORDER.has(o.status.toLowerCase());
      return {
        id: o.id,
        number: o.number,
        date: o.date,
        status: o.status,
        customerId: o.customerId,
        customerName: o.customerName,
        division: o.division,
        value: o.value,
        orderedQty: o.qty,
        readiness: completed ? 'No balance' : allocation?.readiness ?? 'Unavailable',
        dispatchedQty: dispatched,
        balanceQty: balance,
        fulfilledPct: o.qty > 0 ? Math.min(100, pct(dispatched, o.qty)) : completed ? 100 : 0,
        completed,
      };
    })
    .sort((a, b) => Number(a.completed) - Number(b.completed) || b.balanceQty - a.balanceQty || b.date.localeCompare(a.date));

  const seen = new Set<DivisionCode>([...orders, ...prevOrders, ...deliveries].map((r) => r.division));
  let quantityDivision: 'SPI' | 'CCD' | null = divisionKey === 'ALL' ? null : divisionKey;
  if (divisionKey === 'ALL' && seen.size === 1) {
    const only = Array.from(seen)[0];
    if (only === 'SPI' || only === 'CCD') quantityDivision = only;
  }

  return {
    period,
    divisionKey,
    quantityDivision,
    orderValue,
    orderCount: orders.length,
    orderQty,
    dispatchedValue,
    dispatchedQty,
    deliveryCount: deliveries.length,
    fulfillmentPct: Math.min(100, pct(dispatchedValue, orderValue)),
    fulfilledQty,
    balanceQty,
    pendingOrderCount: orderBalances.filter((b) => !b.completed).length,
    orderBalances,
    sellingItems: fg.items,
    invoicedValue,
    paidValue,
    collectionPct: Math.min(100, pct(paidValue, invoicedValue)),
    overdueBalance: overdue.reduce((s, i) => s + i.balance, 0),
    overdueCount: overdue.length,
    previousOrderValue,
    orderGrowthPct: previousOrderValue > 0 ? ((orderValue - previousOrderValue) / previousOrderValue) * 100 : null,
    divisionShare,
    days,
    pipeline,
    customers,
  };
}

// ===================== FORMATTING =====================

export const formatPkr = (n: number, compact = false): string => {
  const v = Number(n) || 0;
  if (compact) {
    const abs = Math.abs(v);
    if (abs >= 1e7) return `PKR ${(v / 1e7).toFixed(2)} Cr`;
    if (abs >= 1e5) return `PKR ${(v / 1e5).toFixed(2)} Lac`;
  }
  return `PKR ${v.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
};

export const formatInt = (n: number): string => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

export const formatPct = (n: number | null | undefined, digits = 1): string =>
  n === null || n === undefined || !Number.isFinite(n) ? '—' : `${n.toFixed(digits)}%`;

/** "1,250 GRS / 125 CTN" for Spoke, "8,000 M / 32 Coils" for Control Cable; both joined for All Divisions. */
export const formatDivisionQty = (qty: QtyByDivision, divisionKey: DivisionKey): string => {
  const parts: string[] = [];
  const codes: ('SPI' | 'CCD')[] = divisionKey === 'ALL' ? ['SPI', 'CCD'] : [divisionKey];
  codes.forEach((code) => {
    const q = qty[code];
    if (divisionKey === 'ALL' && Math.round(q) === 0) return;
    const pack = packOfDivision(code);
    parts.push(`${formatInt(q)} ${unitOfDivision(code)} / ${formatInt(q / pack.size)} ${pack.label}`);
  });
  return parts.length ? parts.join(' · ') : '0';
};

/** Divisions whose quantities a card shows: both for All Divisions, else the active one. */
export const divisionsOf = (divisionKey: DivisionKey): ('SPI' | 'CCD')[] => (divisionKey === 'ALL' ? ['SPI', 'CCD'] : [divisionKey]);

/** "1,250 GRS" / "8,000 M" with the pack count, e.g. "125 CTN" / "32 Coils". */
export const qtyParts = (qty: number, code: 'SPI' | 'CCD'): { qty: string; unit: string; pack: string } => {
  const pack = packOfDivision(code);
  return { qty: formatInt(qty), unit: unitOfDivision(code), pack: `${formatInt(qty / pack.size)} ${pack.label}` };
};

/** Ticker quantity: GRS for Spoke, M for Control Cable. */
export const formatTickerQty = (qty: QtyByDivision, divisionKey: DivisionKey): string => {
  if (divisionKey === 'SPI') return `${formatInt(qty.SPI)} GRS`;
  if (divisionKey === 'CCD') return `${formatInt(qty.CCD)} M`;
  const parts: string[] = [];
  if (Math.round(qty.SPI) !== 0) parts.push(`${formatInt(qty.SPI)} GRS`);
  if (Math.round(qty.CCD) !== 0) parts.push(`${formatInt(qty.CCD)} M`);
  return parts.length ? parts.join(' · ') : '0';
};
