/**
 * CANONICAL SPOKE-SET / NIPPLE ORDER POSITION RULES
 *
 * This file is the single definition of how the ERP computes, per spoke-set item:
 *   - Pending Order    (open SOC lines minus confirmed dispatches)
 *   - Packed w/ Nipple (SOC-allocated full-set cartons awaiting dispatch
 *                       + completed full-set Safety Stock batches)
 *   - Without Nipple   (batches held in Safety Stock waiting for nipples —
 *                       the same queue Daily Packing Entry shows)
 *   - Balance to Pack  (Pending Order - Packed w/ Nipple)
 *
 * It is mirrored byte-for-byte at:
 *   backend/src/modules/sales/services/spoke-nipple-position.util.ts   (Nipple Demand & Stock Balance)
 *   frontend/src/utils/spokeNipplePosition.ts                          (Customer Analytics / Daily Packing Entry)
 * `spoke-nipple-parity.spec.ts` fails the build if the two copies differ, so a rule
 * changed in one module can no longer drift away from the other.
 *
 * Keep this file dependency-free (no imports) so both runtimes can load it.
 */

/** SOC statuses whose remaining lines are no longer owed to the customer. */
export const CLOSED_SOC_STATUSES = ['DELIVERED', 'CLOSED'];

/** SOC statuses that are not a commitment yet (or never will be). */
export const UNCOMMITTED_SOC_STATUSES = ['DRAFT', 'CANCELLED', 'VOID'];

/** Delivery statuses that have NOT physically dispatched stock. */
export const NON_DISPATCH_DELIVERY_STATUSES = ['DRAFT', 'CANCELLED', 'VOID'];

/** Remarks markers written when nipples were later added to a WITHOUT_NIPPLE batch. */
export const NIPPLE_CONVERSION_MARKERS = ['STATUS: COMPLETED', 'NIPPLE ADDED:', 'NIPPLE STOCK DEDUCTED:'];

export function roundQty2(n: unknown): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) / 100;
}

function upper(s: unknown): string {
  return String(s ?? '').toUpperCase().trim();
}

export function isSocCommitted(status: unknown): boolean {
  return !UNCOMMITTED_SOC_STATUSES.includes(upper(status));
}

export function isSocClosed(status: unknown): boolean {
  return CLOSED_SOC_STATUSES.includes(upper(status));
}

export function isDispatchingDelivery(status: unknown, deleted?: boolean): boolean {
  if (deleted) return false;
  return !NON_DISPATCH_DELIVERY_STATUSES.includes(upper(status));
}

/**
 * Pending quantity still owed on one SOC line.
 * Delivered/Closed SOCs owe nothing; open SOCs owe max(0, ordered - dispatched).
 * Identical to `remainingPendingQty` produced by reconcileCustomerSocContracts.
 */
export function socLinePendingQty(orderStatus: unknown, orderedQty: unknown, dispatchedQty: unknown): number {
  if (isSocClosed(orderStatus)) return 0;
  return Math.max(0, roundQty2(Number(orderedQty || 0) - Number(dispatchedQty || 0)));
}

/**
 * True when a packing batch is in the "Without Nipple Pack — Held in Safety Stock"
 * queue of Daily Packing Entry: its remarks say WITHOUT_NIPPLE / Without Nipple and
 * record no nipple conversion yet.
 * Decided by remarks, exactly like Daily Packing Entry: packing_mode alone is not
 * enough, because a batch shifted from Safety Stock to a customer SOC keeps
 * packing_mode = WITHOUT_NIPPLE while its remarks are rewritten to the allocation.
 * (`packingMode` is accepted for call-site compatibility and intentionally ignored.)
 */
export function isOpenWithoutNipplePacking(entry: { packingMode?: unknown; remarks?: unknown }): boolean {
  const rem = upper(entry?.remarks);
  if (!(rem.includes('WITHOUT_NIPPLE') || rem.includes('WITHOUT NIPPLE'))) return false;
  return !NIPPLE_CONVERSION_MARKERS.some((m) => rem.includes(m));
}

function remarkTag(remarks: unknown, tag: string): string {
  const m = String(remarks ?? '').match(new RegExp(`${tag}:\\s*([^|\\]\\n\u2014]+)`, 'i'));
  return m ? m[1].trim() : '';
}

/** SOC number written on a packing batch ("SOC: SOC-2026-05806"). */
export function packingSocTag(remarks: unknown): string {
  return remarkTag(remarks, 'SOC');
}

/** Normalises SOC numbers so "SOC-2026-5817" and "soc-2026-05817" match. */
export function normalizeSocNo(socNo: unknown): string {
  return upper(socNo).replace(/\s+/g, '').replace(/-0+(\d)/g, '-$1');
}

/**
 * True when a packing batch belongs to Safety Stock (same rule as Daily Packing Entry
 * and Customer Analytics). Batches shifted to a customer SOC are no longer Safety Stock.
 */
export function isSafetyStockPacking(remarks: unknown): boolean {
  const rem = upper(remarks);
  const cust = remarkTag(remarks, 'Customer').toUpperCase().replace(/[\s_-]+/g, '');
  const soc = packingSocTag(remarks).toUpperCase().replace(/[\s_-]+/g, '');
  return (
    cust === 'SAFETYSTOCK' ||
    soc === 'SAFETYSTOCK' ||
    rem.includes('CUSTOMER: SAFETY') ||
    rem.includes('SOC: SAFETY')
  );
}

export type PackingBatchClass = 'WITHOUT_NIPPLE' | 'SAFETY_STOCK' | 'SOC';

/**
 * Every packed spoke-set carton is in exactly one bucket:
 *   WITHOUT_NIPPLE — held in Safety Stock waiting for nipples (not in Packed w/ Nipple)
 *   SAFETY_STOCK   — completed full-set Safety Stock batch, free to allocate
 *   SOC            — full-set batch packed against a customer SOC
 */
export function classifyPackingBatch(entry: { remarks?: unknown; packingMode?: unknown }): PackingBatchClass {
  if (isOpenWithoutNipplePacking(entry)) return 'WITHOUT_NIPPLE';
  if (isSafetyStockPacking(entry?.remarks)) return 'SAFETY_STOCK';
  return 'SOC';
}

/**
 * Splits the physical FG Dispatch Warehouse balance of a spoke set into FULL_SET
 * (with nipple) and WITHOUT_NIPPLE cartons. WITHOUT_NIPPLE can never exceed what is
 * physically on hand (dispatched or written-off batches cannot reduce FULL_SET below 0).
 */
export function splitPackedStock(
  onHandQty: unknown,
  openWithoutNippleQty: unknown,
): { fullSetQty: number; withoutNippleQty: number } {
  const onHand = Math.max(0, roundQty2(onHandQty));
  const withoutNippleQty = Math.min(onHand, Math.max(0, roundQty2(openWithoutNippleQty)));
  return { fullSetQty: roundQty2(onHand - withoutNippleQty), withoutNippleQty };
}

export interface SpokeSocLineInput {
  salesOrderId: string;
  orderStatus: string;
  itemKey: string;
  orderedQty: number;
}

export interface SpokeDeliveryLineInput {
  salesOrderId: string | null;
  deliveryStatus: string;
  deleted?: boolean;
  itemKey: string;
  qty: number;
}

export interface SpokeItemOrderPosition {
  orderedQty: number;
  dispatchedQty: number;
  pendingQty: number;
}

/**
 * Per-item order position from committed SOC lines and their own confirmed deliveries.
 * A delivery only counts against the SOC it was raised on and the item it carries,
 * exactly like Customer Analytics: off-order deliveries never reduce another SOC's pending.
 */
export function computeSocPositionByItem(
  lines: SpokeSocLineInput[],
  deliveries: SpokeDeliveryLineInput[],
): Map<string, SpokeItemOrderPosition> {
  const dispatchedBySocItem = new Map<string, number>();
  for (const d of deliveries || []) {
    if (!d || !d.salesOrderId || !isDispatchingDelivery(d.deliveryStatus, d.deleted)) continue;
    const k = `${d.salesOrderId}|${d.itemKey}`;
    dispatchedBySocItem.set(k, (dispatchedBySocItem.get(k) || 0) + (Number(d.qty) || 0));
  }

  // Merge duplicate lines of the same item on the same SOC before applying the clamp.
  const merged = new Map<string, { salesOrderId: string; orderStatus: string; itemKey: string; orderedQty: number }>();
  for (const l of lines || []) {
    if (!l || !isSocCommitted(l.orderStatus)) continue;
    const k = `${l.salesOrderId}|${l.itemKey}`;
    const prev = merged.get(k);
    if (prev) prev.orderedQty += Number(l.orderedQty) || 0;
    else merged.set(k, { ...l, orderedQty: Number(l.orderedQty) || 0 });
  }

  const out = new Map<string, SpokeItemOrderPosition>();
  for (const [k, l] of merged) {
    const dispatched = dispatchedBySocItem.get(k) || 0;
    const pos = out.get(l.itemKey) || { orderedQty: 0, dispatchedQty: 0, pendingQty: 0 };
    pos.orderedQty = roundQty2(pos.orderedQty + l.orderedQty);
    pos.dispatchedQty = roundQty2(pos.dispatchedQty + dispatched);
    pos.pendingQty = roundQty2(pos.pendingQty + socLinePendingQty(l.orderStatus, l.orderedQty, dispatched));
    out.set(l.itemKey, pos);
  }
  return out;
}

/** Balance still to be packed (needs nipples) for one spoke set. */
export function balanceToPackQty(pendingQty: unknown, fullSetPackedQty: unknown): number {
  return Math.max(0, roundQty2(Number(pendingQty || 0) - Number(fullSetPackedQty || 0)));
}

export interface SocOrderInput {
  orderId: string;
  orderNumber: string;
  customerKey: string;
  status: string;
}

export interface SocPackedBatchInput {
  socNo: string;
  itemKey: string;
  qty: number;
}

/**
 * Full-set cartons packed against customer SOCs and still awaiting dispatch, per item —
 * the "Ready to Dispatch" of Customer Analytics' reconcileCustomerSocContracts:
 *   - batches count against the SOC named on them, only for items ordered on that SOC;
 *   - batches tagged to a draft / cancelled / void SOC are ignored;
 *   - within one customer and item, a SOC dispatched beyond what was packed for it
 *     takes the surplus packed on the customer's other SOCs (Delivered SOCs first);
 *   - Delivered / Closed SOCs hold nothing ready; open SOCs hold max(0, packed - dispatched);
 *   - batches naming a SOC that does not exist are still physical stock: counted ready.
 */
export function computeSocReadyToDispatchByItem(
  orders: SocOrderInput[],
  lines: SpokeSocLineInput[],
  deliveries: SpokeDeliveryLineInput[],
  packed: SocPackedBatchInput[],
): Map<string, number> {
  const orderById = new Map<string, SocOrderInput>();
  const orderBySocNo = new Map<string, SocOrderInput>();
  const knownSocNos = new Set<string>();
  for (const o of orders || []) {
    knownSocNos.add(normalizeSocNo(o.orderNumber));
    if (!isSocCommitted(o.status)) continue;
    orderById.set(o.orderId, o);
    orderBySocNo.set(normalizeSocNo(o.orderNumber), o);
  }

  type Cell = { order: SocOrderInput; itemKey: string; ordered: number; packed: number; dispatched: number };
  const cells = new Map<string, Cell>();
  for (const l of lines || []) {
    const order = orderById.get(l.salesOrderId);
    if (!order) continue;
    const k = `${order.orderId}|${l.itemKey}`;
    const c = cells.get(k) || { order, itemKey: l.itemKey, ordered: 0, packed: 0, dispatched: 0 };
    c.ordered += Number(l.orderedQty) || 0;
    cells.set(k, c);
  }
  for (const d of deliveries || []) {
    if (!d || !d.salesOrderId || !isDispatchingDelivery(d.deliveryStatus, d.deleted)) continue;
    const c = cells.get(`${d.salesOrderId}|${d.itemKey}`);
    if (c) c.dispatched += Number(d.qty) || 0;
  }

  const out = new Map<string, number>();
  const addOut = (itemKey: string, qty: number) => {
    if (qty > 0) out.set(itemKey, roundQty2((out.get(itemKey) || 0) + qty));
  };

  for (const b of packed || []) {
    const socKey = normalizeSocNo(b.socNo);
    const order = orderBySocNo.get(socKey);
    if (!order) {
      // Unknown SOC (never a real order): physical cartons with no dispatch against them.
      if (!knownSocNos.has(socKey)) addOut(b.itemKey, Number(b.qty) || 0);
      continue;
    }
    const c = cells.get(`${order.orderId}|${b.itemKey}`);
    if (c) c.packed += Number(b.qty) || 0;
  }

  // Delivered / Closed SOCs are treated as fully dispatched against their order.
  for (const c of cells.values()) {
    if (isSocClosed(c.order.status)) c.dispatched = Math.max(c.dispatched, c.ordered);
  }

  // Cross-SOC shortfall reallocation within one customer + item.
  const groups = new Map<string, Cell[]>();
  for (const c of cells.values()) {
    const g = `${c.order.customerKey}|${c.itemKey}`;
    const list = groups.get(g) || [];
    list.push(c);
    groups.set(g, list);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const needers = list
      .filter((c) => c.dispatched > c.packed)
      .sort((a, b) => Number(isSocClosed(b.order.status)) - Number(isSocClosed(a.order.status)));
    for (const needer of needers) {
      let deficit = needer.dispatched - needer.packed;
      for (const donor of list) {
        if (donor === needer || deficit <= 0) continue;
        const surplus = Math.max(0, donor.packed - donor.dispatched);
        if (surplus <= 0) continue;
        const take = Math.min(deficit, surplus);
        donor.packed -= take;
        needer.packed += take;
        deficit -= take;
      }
    }
  }

  for (const c of cells.values()) {
    if (isSocClosed(c.order.status)) continue;
    addOut(c.itemKey, Math.max(0, c.packed - c.dispatched));
  }
  return out;
}

export interface SpokePackedPosition {
  socPackedQty: number;
  safetyStockQty: number;
  packedWithNippleQty: number;
  withoutNippleQty: number;
  withoutNippleBatches: number;
  safetyStockBatches: number;
  withoutNippleCartons: number;
  safetyStockCartons: number;
}

/** Cartons written on a packing batch ("Cartons: 35 (350 Gross ..."), 0 when absent. */
export function packingCartons(remarks: unknown): number {
  const m = String(remarks ?? '').match(/Cartons:\s*([\d.]+)/i);
  return m ? Number(m[1]) || 0 : 0;
}

/**
 * Per-item packed position from packing batches:
 * Packed w/ Nipple = SOC-allocated ready to dispatch + completed Safety Stock full sets.
 */
export function computeSpokePackedPositionByItem(
  batches: Array<{ itemKey: string; remarks: unknown; packingMode?: unknown; qty: number }>,
  socReadyByItem: Map<string, number>,
): Map<string, SpokePackedPosition> {
  const out = new Map<string, SpokePackedPosition>();
  const get = (k: string) => {
    let p = out.get(k);
    if (!p) {
      p = {
        socPackedQty: 0,
        safetyStockQty: 0,
        packedWithNippleQty: 0,
        withoutNippleQty: 0,
        withoutNippleBatches: 0,
        safetyStockBatches: 0,
        withoutNippleCartons: 0,
        safetyStockCartons: 0,
      };
      out.set(k, p);
    }
    return p;
  };
  for (const b of batches || []) {
    const cls = classifyPackingBatch(b);
    if (cls === 'SOC') continue;
    const p = get(b.itemKey);
    if (cls === 'WITHOUT_NIPPLE') {
      p.withoutNippleQty = roundQty2(p.withoutNippleQty + (Number(b.qty) || 0));
      p.withoutNippleBatches += 1;
      p.withoutNippleCartons = roundQty2(p.withoutNippleCartons + packingCartons(b.remarks));
    } else {
      p.safetyStockQty = roundQty2(p.safetyStockQty + (Number(b.qty) || 0));
      p.safetyStockBatches += 1;
      p.safetyStockCartons = roundQty2(p.safetyStockCartons + packingCartons(b.remarks));
    }
  }
  for (const [k, qty] of socReadyByItem || new Map<string, number>()) {
    get(k).socPackedQty = roundQty2(qty);
  }
  for (const p of out.values()) {
    p.packedWithNippleQty = roundQty2(p.socPackedQty + p.safetyStockQty);
  }
  return out;
}
