import type { EntityManager } from 'typeorm';
import { deliveryLineSocTag, normalizeSoc } from './sales-delivery-packing-gate';

/**
 * Delivery Note statuses used by dispatch workflows. Legacy gate-exit statuses
 * count toward SOC fulfilment only after verifying their stock posting.
 */
export const SHIPPED_DN_STATUSES = ['CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED'] as const;

/** True when a Delivery Note in this status has left (or is leaving) the premises. */
export function isDispatchedDnStatus(status: unknown): boolean {
  return (SHIPPED_DN_STATUSES as readonly string[]).includes(String(status || '').trim().toUpperCase());
}

export type DeliveryStockState = 'UNPOSTED' | 'COMPLETE' | 'INCOMPLETE';

interface DeliveryStockLine {
  lineId: string;
  lineNumber: number | null;
  itemId: string;
  warehouseId: string;
  uomId: string;
  quantity: number;
  rawQuantity: number;
  lineUom: string;
  baseUom: string;
}

interface StockSourceLine {
  delivery_id: string;
  line_id: string;
  line_number: number | null;
  item_id: string | null;
  warehouse_id: string | null;
  uom_id: string | null;
  base_uom_id: string | null;
  quantity: string;
  line_uom: string | null;
  base_uom: string | null;
  packaging_size: string | null;
  item_code: string | null;
  item_name: string | null;
  direct_factor: string | null;
  inverse_factor: string | null;
}

function stockLine(row: StockSourceLine): DeliveryStockLine | null {
  const rawQuantity = Number(row.quantity);
  const lineUom = row.line_uom?.toUpperCase();
  const baseUom = row.base_uom?.toUpperCase();
  if (!row.item_id || !row.warehouse_id || !row.uom_id || !row.base_uom_id
      || !lineUom || !baseUom || !Number.isFinite(rawQuantity) || rawQuantity <= 0) return null;

  let quantity = rawQuantity;
  if (row.uom_id !== row.base_uom_id && lineUom !== baseUom) {
    const packageSize = Number(row.packaging_size) || 0;
    const isCs = /SPK-01[123]/i.test(row.item_code || '') || /\(CS\)/i.test(row.item_name || '');
    const rawPieces = (packageSize > 0 ? packageSize : isCs ? 10.555556 : 10) * 144;
    const wholePieces = Math.round(rawPieces);
    const piecesPerCarton = Math.abs(rawPieces - wholePieces) <= 0.15 ? wholePieces : rawPieces;
    if (lineUom === 'GRS' && baseUom === 'PCS') {
      const cartons = packageSize > 0 ? rawQuantity / packageSize : 0;
      const wholeCartons = Math.round(cartons);
      quantity = packageSize <= 0 ? rawQuantity * 144
        : wholeCartons > 0 && Math.abs(cartons - wholeCartons) < 0.01
          ? wholeCartons * piecesPerCarton : Math.round(rawQuantity * 144);
    } else if (lineUom === 'CTN' && baseUom === 'PCS') {
      quantity = Math.round(rawQuantity * piecesPerCarton);
    } else if (lineUom === 'PCS' && baseUom === 'GRS') {
      quantity = rawQuantity / 144;
    } else if (Number(row.direct_factor) > 0) {
      quantity = rawQuantity * Number(row.direct_factor);
    } else if (Number(row.inverse_factor) > 0) {
      quantity = rawQuantity / Number(row.inverse_factor);
    } else {
      return null;
    }
  }

  quantity = round4(quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) return null;
  return {
    lineId: row.line_id, lineNumber: row.line_number,
    itemId: row.item_id, warehouseId: row.warehouse_id, uomId: row.base_uom_id,
    quantity, rawQuantity, lineUom, baseUom,
  };
}

const stockKey = (itemId: string, warehouseId: string, uomId: string) =>
  `${itemId}|${warehouseId}|${uomId}`;

/**
 * Compare every line's stock requirement with the net ledger for the delivery.
 * Older ledger rows have no line id, so match quantities by item, warehouse
 * and base UOM. Reversal rows reduce net stock-out. Quantities use ledger precision.
 */
export async function inspectDeliveryStock(
  manager: EntityManager,
  deliveryIds: string[],
): Promise<Map<string, { state: DeliveryStockState; lines: DeliveryStockLine[]; invalidLines: Array<number | null> }>> {
  const byId = new Map<string, {
    state: DeliveryStockState;
    lines: DeliveryStockLine[];
    invalidLines: Array<number | null>;
  }>(deliveryIds.map((id) => [id, { state: 'UNPOSTED', lines: [], invalidLines: [] }]));
  if (!byId.size) return byId;

  const sourceRows: StockSourceLine[] = await manager.query(
    `SELECT d.id AS delivery_id, l.id AS line_id, l.line_number, i.id AS item_id,
            COALESCE(l.warehouse_id, d.warehouse_id) AS warehouse_id,
            l.uom_id, COALESCE(i.base_uom_id, l.uom_id) AS base_uom_id, l.quantity,
            lu.code AS line_uom, bu.code AS base_uom, i.packaging_size, i.item_code, i.name AS item_name,
            direct.factor AS direct_factor, inverse.factor AS inverse_factor
       FROM erp_sales.sales_deliveries d
       JOIN erp_sales.sales_delivery_lines l ON l.delivery_id = d.id
       LEFT JOIN public.items i ON i.id = l.item_id AND i.company_id = d.company_id
       LEFT JOIN public.uoms lu ON lu.id = l.uom_id
       LEFT JOIN public.uoms bu ON bu.id = COALESCE(i.base_uom_id, l.uom_id)
       LEFT JOIN LATERAL (
         SELECT c.conversion_factor AS factor FROM public.uom_conversions c
          WHERE c.from_uom_id = l.uom_id AND c.to_uom_id = i.base_uom_id AND c.conversion_factor > 0
          ORDER BY c.is_active DESC, c.updated_at DESC, c.id LIMIT 1
       ) direct ON lu.code <> bu.code
       LEFT JOIN LATERAL (
         SELECT c.conversion_factor AS factor FROM public.uom_conversions c
          WHERE c.from_uom_id = i.base_uom_id AND c.to_uom_id = l.uom_id AND c.conversion_factor > 0
          ORDER BY c.is_active DESC, c.updated_at DESC, c.id LIMIT 1
       ) inverse ON lu.code <> bu.code AND direct.factor IS NULL
      WHERE d.id = ANY($1::uuid[]) AND d.deleted_at IS NULL
      ORDER BY d.id, l.line_number, l.id`,
    [Array.from(byId.keys())],
  );
  for (const row of sourceRows) {
    const document = byId.get(row.delivery_id)!;
    const line = stockLine(row);
    if (line) document.lines.push(line);
    else document.invalidLines.push(row.line_number);
  }

  const ledgerRows: Array<{ delivery_id: string; item_id: string; warehouse_id: string; uom_id: string; quantity: string }> =
    await manager.query(
      `SELECT d.id AS delivery_id, sl.item_id, sl.warehouse_id, sl.uom_id,
              SUM(CASE WHEN UPPER(sl.direction) = 'OUT' THEN sl.quantity ELSE -sl.quantity END) AS quantity
         FROM erp_sales.sales_deliveries d
         JOIN public.stock_ledger sl ON sl.company_id = d.company_id AND sl.reference_id = d.id
        WHERE d.id = ANY($1::uuid[]) AND sl.reference_type = 'SALES_DELIVERY'
        GROUP BY d.id, sl.item_id, sl.warehouse_id, sl.uom_id`,
      [Array.from(byId.keys())],
    );
  const actual = new Map<string, Map<string, number>>();
  for (const row of ledgerRows) {
    const quantities = actual.get(row.delivery_id) ?? new Map<string, number>();
    quantities.set(stockKey(row.item_id, row.warehouse_id, row.uom_id), Math.round(Number(row.quantity) * 10000));
    actual.set(row.delivery_id, quantities);
  }
  for (const [id, document] of byId) {
    const movements = actual.get(id);
    if (!movements) continue;
    // A fully reversed item nets to zero: it is not stock-out, so it must not count as a mismatch.
    const posted = new Map([...movements].filter(([, quantity]) => quantity !== 0));
    const expected = new Map<string, number>();
    for (const line of document.lines) {
      const key = stockKey(line.itemId, line.warehouseId, line.uomId);
      expected.set(key, (expected.get(key) ?? 0) + Math.round(line.quantity * 10000));
    }
    document.state = !document.invalidLines.length && expected.size > 0 && expected.size === posted.size
      && [...expected].every(([key, quantity]) => posted.get(key) === quantity) ? 'COMPLETE' : 'INCOMPLETE';
  }
  return byId;
}

/** Confirmed is the established posting status; verify legacy status-only records. */
export async function findUnpostedDispatchIds(
  manager: EntityManager,
  deliveries: Array<{ id: string; status: string }>,
): Promise<Set<string>> {
  const legacy = deliveries.filter(({ status }) => isDispatchedDnStatus(status) && status.trim().toUpperCase() !== 'CONFIRMED');
  const posting = await inspectDeliveryStock(manager, [...new Set(legacy.map(({ id }) => id))]);
  return new Set([...posting].filter(([, record]) => record.state !== 'COMPLETE').map(([id]) => id));
}

/** Sales Order statuses whose fulfilment is frozen and never re-derived from deliveries. */
const FROZEN_ORDER_STATUSES = new Set(['CANCELLED', 'CLOSED']);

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

/**
 * H3: tax rate of a Sales Order line. `line_total` is tax-INCLUSIVE, so the
 * rate is tax / (line_total - tax): 18% stays 18% (the old tax / line_total
 * gave about 15.25%). Rounded to 4 decimals; 0 when there is no taxable base.
 */
export function socLineTaxRate(item: { taxAmount?: unknown; lineTotal?: unknown }): number {
  const tax = Number(item?.taxAmount) || 0;
  const taxable = (Number(item?.lineTotal) || 0) - tax;
  if (tax <= 0 || taxable <= 0) return 0;
  return Math.round((tax / taxable) * 10000) / 10000;
}

/** Order status implied by its line fulfilment, or null to keep the current status. */
export function deriveOrderStatus(currentStatus: string, lines: SocLineFulfilment[]): string | null {
  const cur = String(currentStatus || '').trim().toUpperCase();
  if (FROZEN_ORDER_STATUSES.has(cur) || lines.length === 0) return null;
  // A posted dispatch advances even a Draft. Keep balances separate by line
  // so excess delivery of one item cannot fulfil another item.
  if (lines.some((l) => l.shipped > 0)) {
    return lines.every((l) => l.shipped >= l.ordered) ? 'Delivered' : 'Processing';
  }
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
 * Net dispatched quantity per item for one Sales Order: dispatched Delivery
 * Note lines (SOC numbers normalised; untagged lines belong to the DN header
 * SOC) minus Sales Return lines whose stock has been posted (H5). A return line
 * belongs to the SOC of the delivery line it returns, else to the return's own
 * Sales Order. `excludeDeliveryId` leaves one delivery note out.
 */
export async function loadNetDispatchedByItem(
  manager: EntityManager,
  order: { id: string; company_id: string; order_number: string },
  opts: { excludeDeliveryId?: string } = {},
): Promise<Map<string, number>> {
  const socKey = normalizeSoc(order.order_number);
  const suffix = (String(order.order_number || '').match(/0*(\d+)$/) || [])[1] || '';
  const belongs = (description: unknown, headerOrderId: unknown) => {
    const tag = deliveryLineSocTag(description);
    return tag ? normalizeSoc(tag) === socKey : String(headerOrderId || '') === String(order.id);
  };

  const dnParams: any[] = [order.company_id, [...SHIPPED_DN_STATUSES], order.id, suffix];
  let exclude = '';
  if (opts.excludeDeliveryId) {
    dnParams.push(opts.excludeDeliveryId);
    exclude = ` AND d.id <> $${dnParams.length}::uuid`;
  }
  const dnLines: any = await manager.query(
    `SELECT l.item_id, l.quantity::float AS qty, l.description, d.sales_order_id, d.id AS delivery_id, d.status
       FROM erp_sales.sales_delivery_lines l
       JOIN erp_sales.sales_deliveries d ON d.id = l.delivery_id
      WHERE d.company_id = $1 AND d.deleted_at IS NULL
        AND UPPER(COALESCE(d.status, '')) = ANY($2::text[])
        AND (d.sales_order_id = $3 OR ($4 <> '' AND l.description ILIKE '%' || $4 || '%'))${exclude}`,
    dnParams,
  );
  const candidateLines = Array.isArray(dnLines) ? dnLines : [];
  const unposted = await findUnpostedDispatchIds(manager, candidateLines.map((line) => ({
    id: line.delivery_id, status: line.status,
  })));
  const net = new Map<string, number>();
  for (const l of candidateLines) {
    if (unposted.has(l.delivery_id) || !l.item_id || !belongs(l.description, l.sales_order_id)) continue;
    net.set(String(l.item_id), (net.get(String(l.item_id)) || 0) + (Number(l.qty) || 0));
  }

  const returned = await loadPostedReturnsByItem(manager, order);
  for (const [itemId, qty] of Array.from(returned.entries())) {
    net.set(itemId, (net.get(itemId) || 0) - qty);
  }
  for (const [k, v] of Array.from(net.entries())) net.set(k, Math.max(0, round4(v)));
  return net;
}

/**
 * H5: quantity per item that posted Sales Returns (stock received) gave back
 * to one Sales Order. A return line belongs to the SOC of the delivery line it
 * returns (tag normalised, else that delivery's header SOC), otherwise to the
 * return's own Sales Order.
 */
export async function loadPostedReturnsByItem(
  manager: EntityManager,
  order: { id: string; company_id: string; order_number: string },
): Promise<Map<string, number>> {
  const socKey = normalizeSoc(order.order_number);
  const suffix = (String(order.order_number || '').match(/0*(\d+)$/) || [])[1] || '';
  const belongs = (description: unknown, headerOrderId: unknown) => {
    const tag = deliveryLineSocTag(description);
    return tag ? normalizeSoc(tag) === socKey : String(headerOrderId || '') === String(order.id);
  };
  const out = new Map<string, number>();
  const returnLines: any = await manager.query(
    `SELECT rl.item_id, rl.quantity::float AS qty, r.sales_order_id AS return_order_id,
            rl.sales_delivery_line_id, dl.description AS dn_description, dd.sales_order_id AS dn_order_id
       FROM erp_sales.sales_return_lines rl
       JOIN erp_sales.sales_returns r ON r.id = rl.return_id
       LEFT JOIN erp_sales.sales_delivery_lines dl ON dl.id = rl.sales_delivery_line_id
       LEFT JOIN erp_sales.sales_deliveries dd ON dd.id = dl.delivery_id
      WHERE r.company_id = $1 AND r.stock_posted = true
        AND UPPER(COALESCE(r.status, '')) NOT IN ('CANCELLED', 'REJECTED')
        AND (r.sales_order_id = $2 OR dd.sales_order_id = $2 OR ($3 <> '' AND dl.description ILIKE '%' || $3 || '%'))`,
    [order.company_id, order.id, suffix],
  );
  for (const r of Array.isArray(returnLines) ? returnLines : []) {
    if (!r.item_id) continue;
    const mine = r.sales_delivery_line_id
      ? belongs(r.dn_description, r.dn_order_id)
      : String(r.return_order_id || '') === String(order.id);
    if (!mine) continue;
    out.set(String(r.item_id), round4((out.get(String(r.item_id)) || 0) + (Number(r.qty) || 0)));
  }
  return out;
}

export const SOC_OVER_DISPATCH = 'SOC_OVER_DISPATCH';

export interface SocOverDispatch {
  orderId: string;
  socNo: string;
  itemId: string;
  ordered: number;
  alreadyDispatched: number;
  requested: number;
  remaining: number;
  message: string;
}

/**
 * H1: lines of one delivery note that would dispatch more than a Sales Order
 * ordered for an item (net of earlier dispatches and posted returns). Covers
 * every SOC item, not only packing-governed ones. Locks the Sales Orders
 * (FOR UPDATE, in id order) so concurrent confirmations of the same SOC are
 * serialised: call it inside the confirm transaction.
 */
export async function findSocOverDispatch(
  manager: EntityManager,
  companyId: string,
  headerOrderId: string | null | undefined,
  deliveryId: string,
  lines: Array<{ itemId?: string | null; quantity?: any; description?: string | null }>,
): Promise<SocOverDispatch[]> {
  const orderIds = (await resolveAffectedOrderIds(manager, companyId, headerOrderId, lines)).sort();
  if (orderIds.length === 0) return [];
  const orders: any = await manager.query(
    `SELECT id, company_id, order_number, status FROM erp_sales.sales_orders
      WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
    [orderIds],
  );
  const out: SocOverDispatch[] = [];
  for (const order of Array.isArray(orders) ? orders : []) {
    const socKey = normalizeSoc(order.order_number);
    const requested = new Map<string, number>();
    for (const l of lines) {
      if (!l.itemId || !(Number(l.quantity) > 0)) continue;
      const tag = deliveryLineSocTag(l.description);
      const mine = tag ? normalizeSoc(tag) === socKey : String(headerOrderId || '') === String(order.id);
      if (mine) requested.set(String(l.itemId), (requested.get(String(l.itemId)) || 0) + Number(l.quantity));
    }
    if (requested.size === 0) continue;
    const orderedRows: any = await manager.query(
      `SELECT soi.item_id, SUM(soi.quantity)::float AS ordered, MAX(i.item_code) AS item_code
         FROM erp_sales.sales_order_items soi LEFT JOIN public.items i ON i.id = soi.item_id
        WHERE soi.sales_order_id = $1 GROUP BY soi.item_id`,
      [order.id],
    );
    const ordered = new Map<string, { qty: number; code: string }>();
    for (const r of Array.isArray(orderedRows) ? orderedRows : []) {
      ordered.set(String(r.item_id), { qty: Number(r.ordered) || 0, code: String(r.item_code || '') });
    }
    const already = await loadNetDispatchedByItem(manager, order, { excludeDeliveryId: deliveryId });
    for (const [itemId, qty] of Array.from(requested.entries())) {
      const o = ordered.get(itemId);
      if (!o) continue; // not an item of this SOC: nothing to measure against
      const done = already.get(itemId) || 0;
      const remaining = round4(Math.max(0, o.qty - done));
      if (round4(qty) <= remaining + EPS) continue;
      out.push({
        orderId: String(order.id),
        socNo: String(order.order_number),
        itemId,
        ordered: round4(o.qty),
        alreadyDispatched: round4(done),
        requested: round4(qty),
        remaining,
        message:
          `Over-dispatch on SOC ${order.order_number}, item ${o.code || itemId}: ` +
          `Ordered ${round4(o.qty)}, Already Dispatched ${round4(done)}, Remaining ${remaining} (Requested ${round4(qty)}).`,
      });
    }
  }
  return out;
}

/**
 * Re-derives `shipped_quantity` and line status of every line of the given
 * Sales Orders from their dispatched Delivery Note lines net of posted Sales
 * Returns (H5), and the order status from those lines (H6). Idempotent: it never
 * increments, so re-running it can never double count. Runs on the caller's
 * transaction manager.
 */
export async function recomputeSocFulfilment(manager: EntityManager, orderIds: string[]): Promise<void> {
  for (const orderId of Array.from(new Set(orderIds.filter(Boolean)))) {
    const orderRows: any = await manager.query(
      `SELECT id, company_id, order_number, status FROM erp_sales.sales_orders WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    const order = Array.isArray(orderRows) ? orderRows[0] : undefined;
    if (!order) continue;

    const dispatched = await loadNetDispatchedByItem(manager, order);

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
