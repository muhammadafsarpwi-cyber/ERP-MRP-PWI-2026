import type { EntityManager } from 'typeorm';
import { deliveryLineSocTag, normalizeSoc } from './sales-delivery-packing-gate';
import { SHIPPED_DN_STATUSES, findUnpostedDispatchIds } from './soc-fulfilment.util';

/** One unit's flow for the month. Units are never added together. */
export interface SocMonthUnitActivity {
  uom: string;
  /** Still owed on earlier orders when the month began. */
  openingPending: number;
  /** Booked on orders dated this month, drafts included. */
  orderedThisMonth: number;
  /** openingPending + orderedThisMonth */
  totalLoad: number;
  /** Left on delivery notes dated this month, net of stock returned this month. */
  dispatchedThisMonth: number;
}

export interface SocMonthActivity {
  /** YYYY-MM-DD, Pakistan time. */
  monthStart: string;
  units: SocMonthUnitActivity[];
}

export interface SocMonthOrderLine {
  order_id: string;
  order_number: string;
  order_status: string | null;
  order_date: string | null;
  item_id: string | null;
  line_status: string | null;
  uom: string | null;
  ordered: number;
  shipped: number;
}

/** A movement of the month: positive for a dispatch, negative for a posted return. */
export interface SocMonthMovement {
  order_id: string | null;
  description: string | null;
  item_id: string | null;
  uom: string | null;
  qty: number;
}

const round4 = (n: number) => Math.round((Number(n) || 0) * 10000) / 10000;
const lower = (v: unknown) => String(v || '').trim().toLowerCase();
const upper = (v: unknown) => String(v || '').trim().toUpperCase();

/** First and last day of the current month in Pakistan. */
export function currentPktMonth(now: Date = new Date()): { start: string; end: string } {
  const [year, month] = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Karachi' }).format(now).split('-').map(Number);
  const mm = String(month).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { start: `${year}-${mm}-01`, end: `${year}-${mm}-${String(lastDay).padStart(2, '0')}` };
}

/**
 * What an order still owed at the start of the month is what it ordered less
 * everything dispatched before the month (all dispatches less this month's).
 * A movement belongs to the SOC named on its line, else to its document's SOC.
 */
export function buildSocMonthUnits(
  lines: SocMonthOrderLine[],
  movements: SocMonthMovement[],
  month: { start: string; end: string },
): SocMonthUnitActivity[] {
  const orderIds = new Set<string>();
  const orderBySoc = new Map<string, string>();
  const unitOf = new Map<string, string>();
  const positions = new Map<string, { orderDate: string; status: string; uom: string; ordered: number; shipped: number }>();

  for (const l of lines) {
    const orderId = String(l.order_id);
    orderIds.add(orderId);
    orderBySoc.set(normalizeSoc(l.order_number), orderId);
    const uom = upper(l.uom);
    const key = `${orderId}|${l.item_id || ''}|${uom}`;
    const itemKey = `${orderId}|${l.item_id || ''}`;
    if (!unitOf.has(itemKey)) unitOf.set(itemKey, uom);
    const ordered = Number(l.ordered) || 0;
    // Same rule as the register: a Delivered order or line is fully dispatched.
    const delivered = lower(l.order_status) === 'delivered' || lower(l.line_status) === 'delivered';
    const p = positions.get(key)
      || { orderDate: l.order_date || '', status: lower(l.order_status), uom, ordered: 0, shipped: 0 };
    p.ordered += ordered;
    p.shipped += delivered ? ordered : Number(l.shipped) || 0;
    positions.set(key, p);
  }

  const units = new Map<string, SocMonthUnitActivity>();
  const unit = (uom: string) => {
    let u = units.get(uom);
    if (!u) {
      u = { uom, openingPending: 0, orderedThisMonth: 0, totalLoad: 0, dispatchedThisMonth: 0 };
      units.set(uom, u);
    }
    return u;
  };

  const movedThisMonth = new Map<string, number>();
  for (const m of movements) {
    const tag = deliveryLineSocTag(m.description);
    const orderId = tag ? orderBySoc.get(normalizeSoc(tag)) : String(m.order_id || '');
    // Outside the filtered orders, or a cancelled order.
    if (!orderId || !orderIds.has(orderId)) continue;
    const uom = unitOf.get(`${orderId}|${m.item_id || ''}`) || upper(m.uom);
    const key = `${orderId}|${m.item_id || ''}|${uom}`;
    movedThisMonth.set(key, (movedThisMonth.get(key) || 0) + (Number(m.qty) || 0));
    unit(uom).dispatchedThisMonth += Number(m.qty) || 0;
  }

  positions.forEach((p, key) => {
    if (p.orderDate > month.end) return;
    if (p.orderDate >= month.start) {
      unit(p.uom).orderedThisMonth += p.ordered;
      return;
    }
    const shippedBefore = Math.max(0, p.shipped - (movedThisMonth.get(key) || 0));
    // The undispatched part of a Closed order is no longer owed.
    const owed = p.status === 'closed' ? Math.min(p.ordered, p.shipped) : p.ordered;
    unit(p.uom).openingPending += Math.max(0, owed - shippedBefore);
  });

  return Array.from(units.values())
    .map((u) => ({
      uom: u.uom,
      openingPending: round4(u.openingPending),
      orderedThisMonth: round4(u.orderedThisMonth),
      totalLoad: round4(u.openingPending + u.orderedThisMonth),
      dispatchedThisMonth: round4(u.dispatchedThisMonth),
    }))
    .filter((u) => u.totalLoad !== 0 || u.dispatchedThisMonth !== 0)
    .sort((a, b) => b.totalLoad - a.totalLoad);
}

export interface SocMonthFilter {
  companyId?: string;
  divisionId?: string;
  customerId?: string;
  currency?: string;
  search?: string;
  /** undefined = unrestricted, [] = none. */
  allowedDivisionIds?: string[];
}

/** Read-only: this month's order and dispatch flow for the filtered Sales Orders. */
export async function loadSocMonthActivity(
  manager: EntityManager,
  filter: SocMonthFilter,
  now: Date = new Date(),
): Promise<SocMonthActivity> {
  const month = currentPktMonth(now);
  if (filter.allowedDivisionIds && filter.allowedDivisionIds.length === 0) return { monthStart: month.start, units: [] };

  const params: any[] = [];
  const p = (value: any) => { params.push(value); return `$${params.length}`; };
  const where = [`so.deleted_at IS NULL`, `LOWER(COALESCE(so.status, '')) <> 'cancelled'`];
  if (filter.companyId) where.push(`so.company_id = ${p(filter.companyId)}`);
  if (filter.divisionId) where.push(`so.division_id = ${p(filter.divisionId)}`);
  if (filter.allowedDivisionIds) where.push(`so.division_id = ANY(${p(filter.allowedDivisionIds)}::uuid[])`);
  if (filter.customerId) where.push(`so.customer_id = ${p(filter.customerId)}`);
  if (filter.currency) where.push(`UPPER(COALESCE(so.currency, 'PKR')) = UPPER(${p(filter.currency.trim())})`);
  if (filter.search?.trim()) {
    const like = p(`%${filter.search.trim()}%`);
    where.push(`(so.order_number ILIKE ${like} OR c.company_name ILIKE ${like} OR c.customer_code ILIKE ${like} OR so.customer_po ILIKE ${like})`);
  }

  const dated: any[] = [month.start, month.end, ...(filter.companyId ? [filter.companyId] : [])];
  const company = (alias: string) => (filter.companyId ? `AND ${alias}.company_id = $3` : '');

  const [lines, dispatches, returns] = await Promise.all([
    manager.query(
      `SELECT so.id AS order_id, so.order_number, so.status AS order_status,
              TO_CHAR(so.order_date, 'YYYY-MM-DD') AS order_date,
              soi.item_id, soi.status AS line_status, COALESCE(ou.code, su.code, bu.code) AS uom,
              COALESCE(soi.quantity, 0)::float AS ordered, COALESCE(soi.shipped_quantity, 0)::float AS shipped
         FROM erp_sales.sales_orders so
         JOIN erp_sales.sales_order_items soi ON soi.sales_order_id = so.id
         LEFT JOIN erp_sales.customers c ON c.id = so.customer_id
         LEFT JOIN public.items i ON i.id = soi.item_id
         LEFT JOIN public.uoms ou ON ou.id = soi.uom_id
         LEFT JOIN public.uoms su ON su.id = i.sales_uom_id
         LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
        WHERE ${where.join(' AND ')}`,
      params,
    ),
    manager.query(
      `SELECT d.id AS delivery_id, d.status, d.sales_order_id AS order_id, l.description, l.item_id,
              u.code AS uom, COALESCE(l.quantity, 0)::float AS qty
         FROM erp_sales.sales_delivery_lines l
         JOIN erp_sales.sales_deliveries d ON d.id = l.delivery_id
         LEFT JOIN public.uoms u ON u.id = l.uom_id
        WHERE d.deleted_at IS NULL AND d.delivery_date BETWEEN $1::date AND $2::date ${company('d')}
          AND UPPER(COALESCE(d.status, '')) = ANY($${dated.length + 1}::text[])`,
      [...dated, [...SHIPPED_DN_STATUSES]],
    ),
    manager.query(
      `SELECT CASE WHEN dl.id IS NULL THEN r.sales_order_id ELSE d.sales_order_id END AS order_id,
              dl.description, rl.item_id, u.code AS uom, -COALESCE(rl.quantity, 0)::float AS qty
         FROM erp_sales.sales_return_lines rl
         JOIN erp_sales.sales_returns r ON r.id = rl.return_id
         LEFT JOIN erp_sales.sales_delivery_lines dl ON dl.id = rl.sales_delivery_line_id
         LEFT JOIN erp_sales.sales_deliveries d ON d.id = dl.delivery_id
         LEFT JOIN public.uoms u ON u.id = rl.uom_id
        WHERE r.stock_posted = true AND UPPER(COALESCE(r.status, '')) NOT IN ('CANCELLED', 'REJECTED')
          AND r.return_date BETWEEN $1::date AND $2::date ${company('r')}`,
      dated,
    ),
  ]);

  // A gate-exit note whose stock was never posted has not been dispatched.
  const unposted = await findUnpostedDispatchIds(
    manager,
    dispatches.map((d: any) => ({ id: d.delivery_id, status: d.status })),
  );
  const movements = [...dispatches.filter((d: any) => !unposted.has(d.delivery_id)), ...returns];
  return { monthStart: month.start, units: buildSocMonthUnits(lines, movements, month) };
}
