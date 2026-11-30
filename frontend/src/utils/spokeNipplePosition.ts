/**
 * CANONICAL SPOKE-SET / NIPPLE ORDER POSITION RULES
 *
 * This file is the single definition of how the ERP computes, per spoke-set item:
 *   - Pending Order    (open SOC lines minus confirmed dispatches)
 *   - Packed w/ Nipple (full-set cartons in the FG Dispatch Warehouse, i.e. the
 *                       stock-ledger balance; split into SOC Packed, Safety Stock
 *                       and Unassigned from the packing batches)
 *   - Without Nipple   (batches packed without nipples and not yet completed;
 *                       they are never received into the FG Dispatch Warehouse)
 *   - Balance to Pack  (Pending Order - Packed applied to that spoke set's orders)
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
 * True when a packing batch has no nipples yet: packing_mode = WITHOUT_NIPPLE or its
 * remarks say WITHOUT_NIPPLE / Without Nipple, and no nipple conversion is recorded.
 * Same definition the production service uses when it posts stock (a batch like this
 * is never received into the FG Dispatch Warehouse until "+ Add Nipple" completes it),
 * whether it is held in Safety Stock or was allocated to a customer SOC.
 */
export function isOpenWithoutNipplePacking(entry: { packingMode?: unknown; remarks?: unknown }): boolean {
  const mode = upper(entry?.packingMode);
  const rem = upper(entry?.remarks);
  if (NIPPLE_CONVERSION_MARKERS.some((m) => rem.includes(m))) return false;
  return mode === 'WITHOUT_NIPPLE' || rem.includes('WITHOUT_NIPPLE') || rem.includes('WITHOUT NIPPLE');
}

function remarkTag(remarks: unknown, tag: string): string {
  const m = String(remarks ?? '').match(new RegExp(`${tag}:\\s*([^|\\]\\n\u2014]+)`, 'i'));
  return m ? m[1].trim() : '';
}

/** SOC number written on a packing batch ("SOC: SOC-2026-05806"). */
export function packingSocTag(remarks: unknown): string {
  const tag = remarkTag(remarks, 'SOC');
  // Item-line remarks read "… (SOC: SOC-2026-05831) | …": the tag runs up to
  // the "|", so keep only the SOC number (never the trailing ")").
  const socNo = tag.match(/SOC-\d{4}-\d+/i);
  return socNo ? socNo[0] : tag.replace(/[)\s]+$/, '');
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

export interface SpokeSocLineInput {
  salesOrderId: string;
  orderStatus: string;
  itemKey: string;
  orderedQty: number;
}

/**
 * SOC named on a delivery line ("... [SOC: SOC-2026-05813]"). One delivery note can
 * carry lines for several SOCs of the same customer; the line's SOC wins over the
 * delivery header, exactly as delivery confirmation credits shipped quantities and
 * as Customer Analytics attributes dispatches.
 */
export function deliveryLineSocTag(description: unknown): string {
  const d = String(description ?? '');
  const m = d.match(/\[SOC:\s*([^\]]+)\]/i) || d.match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+|[0-9A-Za-z-]+)/i);
  return m ? m[1].trim() : '';
}

/** Index of orders by normalised SOC number, for resolveDeliveryLineOrderId. */
export function buildSocNoIndex(orders: Array<{ orderId: string; orderNumber: string }>): Map<string, string> {
  const idx = new Map<string, string>();
  for (const o of orders || []) {
    if (o && o.orderId && o.orderNumber) idx.set(normalizeSocNo(o.orderNumber), o.orderId);
  }
  return idx;
}

/** Order a delivery line dispatches against: the SOC on the line if it exists, else the delivery header. */
export function resolveDeliveryLineOrderId(
  headerOrderId: string | null | undefined,
  description: unknown,
  socNoIndex: Map<string, string>,
): string | null {
  const tag = deliveryLineSocTag(description);
  if (tag) {
    const id = socNoIndex.get(normalizeSocNo(tag));
    if (id) return id;
  }
  return headerOrderId || null;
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

/**
 * Reconciles the packing records with the FG Dispatch Warehouse stock ledger.
 * Full-set cartons on hand are the only physical truth, so:
 *   Packed w/ Nipple = FGDW on hand
 *                    = SOC Packed (records, up to on hand)
 *                    + Safety Stock (records, up to what is left)
 *                    + Unassigned (on hand that no open SOC / Safety batch accounts for)
 *   Record excess    = packing records with no cartons left behind them
 *                      (e.g. dispatched against another SOC or item) — reported, never counted.
 */
export function reconcilePackedWithStock(
  socRecordQty: unknown,
  safetyRecordQty: unknown,
  fullSetOnHandQty: unknown,
): { socPackedQty: number; safetyStockQty: number; unassignedQty: number; packedWithNippleQty: number; recordExcessQty: number } {
  const onHand = Math.max(0, roundQty2(fullSetOnHandQty));
  const socRec = Math.max(0, roundQty2(socRecordQty));
  const safetyRec = Math.max(0, roundQty2(safetyRecordQty));
  const socPackedQty = Math.min(socRec, onHand);
  const safetyStockQty = Math.min(safetyRec, roundQty2(onHand - socPackedQty));
  return {
    socPackedQty,
    safetyStockQty,
    unassignedQty: roundQty2(onHand - socPackedQty - safetyStockQty),
    packedWithNippleQty: onHand,
    recordExcessQty: Math.max(0, roundQty2(socRec + safetyRec - onHand)),
  };
}

/**
 * Balance still to pack for one spoke set and the part of its packed stock that
 * covers its own orders. Cartons of one spoke set never fill another one's orders.
 */
export function packedAgainstOrders(pendingQty: unknown, packedQty: unknown): { appliedQty: number; beyondOrdersQty: number; balanceToPackQty: number } {
  const pending = Math.max(0, roundQty2(pendingQty));
  const packed = Math.max(0, roundQty2(packedQty));
  const appliedQty = Math.min(pending, packed);
  return {
    appliedQty,
    beyondOrdersQty: roundQty2(packed - appliedQty),
    balanceToPackQty: roundQty2(pending - appliedQty),
  };
}

export interface SpokePackedPosition {
  socRecordQty: number;
  safetyRecordQty: number;
  socPackedQty: number;
  safetyStockQty: number;
  unassignedQty: number;
  recordExcessQty: number;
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
 * Per-item packed position: packing batches give the SOC / Safety Stock / Without Nipple
 * records; `fullSetOnHandByItem` (FG Dispatch Warehouse ledger balance) caps them so
 * Packed w/ Nipple always equals physical stock (see reconcilePackedWithStock).
 */
export function computeSpokePackedPositionByItem(
  batches: Array<{ itemKey: string; remarks: unknown; packingMode?: unknown; qty: number }>,
  socReadyByItem: Map<string, number>,
  fullSetOnHandByItem: Map<string, number>,
): Map<string, SpokePackedPosition> {
  const out = new Map<string, SpokePackedPosition>();
  const get = (k: string) => {
    let p = out.get(k);
    if (!p) {
      p = {
        socRecordQty: 0,
        safetyRecordQty: 0,
        socPackedQty: 0,
        safetyStockQty: 0,
        unassignedQty: 0,
        recordExcessQty: 0,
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
      p.safetyRecordQty = roundQty2(p.safetyRecordQty + (Number(b.qty) || 0));
      p.safetyStockBatches += 1;
      p.safetyStockCartons = roundQty2(p.safetyStockCartons + packingCartons(b.remarks));
    }
  }
  for (const [k, qty] of socReadyByItem || new Map<string, number>()) {
    get(k).socRecordQty = roundQty2(qty);
  }
  for (const k of (fullSetOnHandByItem || new Map<string, number>()).keys()) get(k);
  for (const [k, p] of out) {
    const r = reconcilePackedWithStock(p.socRecordQty, p.safetyRecordQty, fullSetOnHandByItem?.get(k) || 0);
    p.socPackedQty = r.socPackedQty;
    p.safetyStockQty = r.safetyStockQty;
    p.unassignedQty = r.unassignedQty;
    p.recordExcessQty = r.recordExcessQty;
    p.packedWithNippleQty = r.packedWithNippleQty;
  }
  return out;
}
