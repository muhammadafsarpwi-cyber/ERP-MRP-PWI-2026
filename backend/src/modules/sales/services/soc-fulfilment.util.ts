import type { EntityManager } from 'typeorm';
import { deliveryLineSocTag, normalizeSoc } from './sales-delivery-packing-gate';

/**
 * Delivery Note statuses whose lines count as dispatched against a Sales Order.
 * `DISPATCHED` is a legacy gate-exit status and is treated exactly like `SHIPPED`.
 */
export const SHIPPED_DN_STATUSES = ['CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED'] as const;

/** True when a Delivery Note in this status has left (or is leaving) the premises. */
export function isDispatchedDnStatus(status: unknown): boolean {
  return (SHIPPED_DN_STATUSES as readonly string[]).includes(String(status || '').trim().toUpperCase());
}

/** Sales Order statuses whose fulfilment is frozen and never re-derived from deliveries. */
const FROZEN_ORDER_STATUSES = new Set(['DRAFT', 'CANCELLED', 'CLOSED']);

const EPS = 0.001;
const round4 = (n: number) => Math.round((Number(n) || 0) * 10000) / 10000;

export interface SocLineFulfilment {
  id: string;
  itemId: string;
  ordered: number;
  shipped: number;
  status: 'Pending' | 'Partial' | 'Delivered';
}

/**
 * Distributes the dispatched quantity of each item across that item's order
 * lines in line order, filling each line up to its ordered quantity. Any excess
 * (over-dispatch) stays on the last matching line so totals are never lost.
 */
export function allocateShipped(
  lines: Array<{ id: string; itemId: string; quantity: number; lineNumber?: number | null }>,
  dispatchedByItem: Map<string, number>,
): SocLineFulfilment[] {
  const ordered = [...lines].sort((a, b) => Number(a.lineNumber || 0) - Number(b.lineNumber || 0));
  const remaining = new Map(dispatchedByItem);
  const lastLineOfItem = new Map<string, string>();
  ordered.forEach((l) => lastLineOfItem.set(l.itemId, l.id));

  return ordered.map((l) => {
    const qty = Number(l.quantity) || 0;
    const avail = remaining.get(l.itemId) || 0;
    const take = lastLineOfItem.get(l.itemId) === l.id ? avail : Math.min(avail, Math.max(0, qty));
    remaining.set(l.itemId, Math.max(0, avail - take));
    const shipped = round4(Math.max(0, take));
    const status: SocLineFulfilment['status'] =
      shipped <= EPS ? 'Pending' : qty > 0 && shipped >= qty - EPS ? 'Delivered' : 'Partial';
    return { id: l.id, itemId: l.itemId, ordered: qty, shipped, status };
  });
}

/** Order status implied by its line fulfilment, or null to keep the current status. */
export function deriveOrderStatus(currentStatus: string, lines: SocLineFulfilment[]): string | null {
  const cur = String(currentStatus || '').trim().toUpperCase();
  if (FROZEN_ORDER_STATUSES.has(cur) || lines.length === 0) return null;
  const allShipped = lines.every((l) => l.ordered <= 0 || l.shipped >= l.ordered - EPS);
  const anyShipped = lines.some((l) => l.shipped > EPS);
  if (allShipped && anyShipped) return 'Delivered';
  if (anyShipped) return 'Processing';
  // Nothing dispatched any more (e.g. a forced reversal): fall back from Delivered / Shipped.
  if (cur === 'DELIVERED' || cur === 'SHIPPED') return 'Confirmed';
  return null;
}

/**
 * Resolves the Sales Order ids a set of Delivery Note lines belongs to: each
 * line's `[SOC: ...]` tag (SOC numbers normalised, so SOC-2026-5810 matches
 * SOC-2026-05810), otherwise the delivery's header Sales Order.
 */
export async function resolveAffectedOrderIds(
  manager: EntityManager,
  companyId: string,
  headerOrderId: string | null | undefined,
  lines: Array<{ description?: string | null }>,
): Promise<string[]> {
  const ids = new Set<string>();
  const tags = new Set<string>();
  for (const l of lines) {
    const tag = deliveryLineSocTag(l.description);
    if (tag) tags.add(normalizeSoc(tag));
    else if (headerOrderId) ids.add(headerOrderId);
  }
  if (headerOrderId && tags.size === 0) ids.add(headerOrderId);
  if (tags.size > 0) {
    const rows: any = await manager.query(
      `SELECT id, order_number FROM erp_sales.sales_orders WHERE company_id = $1 AND deleted_at IS NULL`,
      [companyId],
    );
    for (const r of Array.isArray(rows) ? rows : []) {
      if (tags.has(normalizeSoc(r.order_number))) ids.add(String(r.id));
    }
  }
  return Array.from(ids);
}

/**
 * Re-derives `shipped_quantity` and line status of every line of the given
 * Sales Orders from their dispatched Delivery Note lines, and the order status
 * from those lines. Idempotent: it never increments, so re-running it can never
 * double count. Runs on the caller's transaction manager.
 */
export async function recomputeSocFulfilment(manager: EntityManager, orderIds: string[]): Promise<void> {
  for (const orderId of Array.from(new Set(orderIds.filter(Boolean)))) {
    const orderRows: any = await manager.query(
      `SELECT id, company_id, order_number, status FROM erp_sales.sales_orders WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    const order = Array.isArray(orderRows) ? orderRows[0] : undefined;
    if (!order) continue;

    const socKey = normalizeSoc(order.order_number);
    const suffix = (String(order.order_number || '').match(/0*(\d+)$/) || [])[1] || '';
    const dnLines: any[] = await manager.query(
      `SELECT l.item_id, l.quantity::float AS qty, l.description, d.sales_order_id
         FROM erp_sales.sales_delivery_lines l
         JOIN erp_sales.sales_deliveries d ON d.id = l.delivery_id
        WHERE d.company_id = $1 AND d.deleted_at IS NULL
          AND UPPER(COALESCE(d.status, '')) = ANY($2::text[])
          AND (d.sales_order_id = $3 OR ($4 <> '' AND l.description ILIKE '%' || $4 || '%'))`,
      [order.company_id, [...SHIPPED_DN_STATUSES], order.id, suffix],
    );
    const dispatched = new Map<string, number>();
    for (const l of Array.isArray(dnLines) ? dnLines : []) {
      if (!l.item_id) continue;
      const tag = deliveryLineSocTag(l.description);
      const belongs = tag ? normalizeSoc(tag) === socKey : l.sales_order_id === order.id;
      if (!belongs) continue;
      dispatched.set(String(l.item_id), (dispatched.get(String(l.item_id)) || 0) + (Number(l.qty) || 0));
    }

    const soLines: any[] = await manager.query(
      `SELECT id, item_id, quantity::float AS quantity, line_number
         FROM erp_sales.sales_order_items WHERE sales_order_id = $1`,
      [order.id],
    );
    const fulfilment = allocateShipped(
      (Array.isArray(soLines) ? soLines : []).map((l) => ({ id: l.id, itemId: String(l.item_id), quantity: Number(l.quantity), lineNumber: l.line_number })),
      dispatched,
    );
    for (const f of fulfilment) {
      await manager.query(
        `UPDATE erp_sales.sales_order_items SET shipped_quantity = $2, status = $3 WHERE id = $1`,
        [f.id, f.shipped, f.status],
      );
    }
    const next = deriveOrderStatus(order.status, fulfilment);
    if (next && next !== order.status) {
      await manager.query(`UPDATE erp_sales.sales_orders SET status = $2, updated_at = NOW() WHERE id = $1`, [order.id, next]);
    }
  }
}
