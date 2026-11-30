import { mergeQtyParts, type QtyPart } from './salesAnalyticsUi';

/** Order Fulfillment row as the Sales Intelligence tab uses it (only the fields read here). */
export interface FulfillmentViewRow {
  orderNumber?: string;
  customerName?: string;
  orderDate?: string;
  status?: string;
  items?: Array<{ itemCode?: string; itemName?: string }>;
}

/** Delivered / Closed orders leave the active queue. */
export const isCompletedFulfillment = (status: unknown): boolean =>
  ['delivered', 'closed'].includes(String(status || '').trim().toLowerCase());

const norm = (v: unknown) => String(v ?? '').toLowerCase();

/** Search by SOC #, customer name or item (code or name). */
export const matchesFulfillmentSearch = (row: FulfillmentViewRow, search: string): boolean => {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  if (norm(row.orderNumber).includes(q) || norm(row.customerName).includes(q)) return true;
  return (row.items || []).some((it) => norm(it.itemCode).includes(q) || norm(it.itemName).includes(q));
};

const dateValue = (d: unknown) => {
  const t = d ? new Date(d as any).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
};

/**
 * Pending / Active orders (oldest order first: it has waited longest) and
 * Delivered orders (most recent first), both filtered by the search text.
 */
export function splitFulfillmentOrders<T extends FulfillmentViewRow>(
  rows: T[],
  search: string,
): { pending: T[]; delivered: T[] } {
  const visible = rows.filter((r) => matchesFulfillmentSearch(r, search));
  const pending = visible
    .filter((r) => !isCompletedFulfillment(r.status))
    .sort((a, b) => dateValue(a.orderDate) - dateValue(b.orderDate) || norm(a.orderNumber).localeCompare(norm(b.orderNumber)));
  const delivered = visible
    .filter((r) => isCompletedFulfillment(r.status))
    .sort((a, b) => dateValue(b.orderDate) - dateValue(a.orderDate) || norm(b.orderNumber).localeCompare(norm(a.orderNumber)));
  return { pending, delivered };
}

/** One FGR Available row from `/sales/analytics/fgr-available` (tagged per division). */
export interface FgrRow {
  customerId: string | null;
  customerName: string;
  socNo: string | null;
  isSafetyStock: boolean;
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
  packingStyle: string;
  readyCartons: number;
  readyQty: number;
  readyPcs: number;
  readyWeightKg?: number;
  readyValue?: number;
  /** Packed per Daily Packing Entry but not in the warehouse (see the backend reconciliation). */
  shortfallQty?: number;
  shortfallCartons?: number;
  batchNos: string[];
  oldestPackedAt: string | null;
  __unit?: string;
  __divisionId?: string;
  __divisionName?: string;
}

export const fgrUnitOf = (r: Pick<FgrRow, 'uom' | '__unit'>): string => r.uom || r.__unit || 'GRS';

/** Zero-hide rule: only rows with ready stock above zero. */
export const filterFgrRows = (rows: FgrRow[], search: string): FgrRow[] => {
  const q = search.trim().toLowerCase();
  return rows.filter((r) => {
    if (!(Math.round(Number(r.readyQty) || 0) > 0)) return false;
    if (!q) return true;
    return [r.customerName, r.socNo, r.itemCode, r.itemName, r.packingStyle].some((v) => norm(v).includes(q));
  });
};

export interface FgrSummary {
  total: QtyPart[];
  cartons: number;
  customers: number;
  byStyle: Array<{ style: string; total: QtyPart[]; cartons: number }>;
}

/** Total Ready FGR Stock and its breakdown by packing style (largest first). */
export const summarizeFgr = (rows: FgrRow[]): FgrSummary => {
  const styles = new Map<string, { style: string; parts: QtyPart[]; cartons: number }>();
  rows.forEach((r) => {
    const key = r.packingStyle.trim().toLowerCase();
    const cur = styles.get(key) || { style: r.packingStyle, parts: [], cartons: 0 };
    cur.parts.push({ unit: fgrUnitOf(r), qty: Number(r.readyQty) || 0 });
    cur.cartons += Number(r.readyCartons) || 0;
    styles.set(key, cur);
  });
  const sizeOf = (parts: QtyPart[]) => parts.reduce((s, p) => s + p.qty, 0);
  return {
    total: mergeQtyParts(rows.map((r) => ({ unit: fgrUnitOf(r), qty: Number(r.readyQty) || 0 }))),
    cartons: rows.reduce((s, r) => s + (Number(r.readyCartons) || 0), 0),
    customers: new Set(rows.map((r) => (r.isSafetyStock ? '__safety__' : r.customerId || r.customerName))).size,
    byStyle: Array.from(styles.values())
      .map((s) => ({ style: s.style, total: mergeQtyParts(s.parts), cartons: s.cartons }))
      .sort((a, b) => sizeOf(b.total) - sizeOf(a.total)),
  };
};
