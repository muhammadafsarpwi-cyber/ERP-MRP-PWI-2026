/**
 * CANONICAL SPOKE-SET / NIPPLE ORDER POSITION RULES
 *
 * This file is the single definition of how the ERP computes, per spoke-set item:
 *   - Pending Order   (open SOC lines minus confirmed dispatches)
 *   - Packed w/ Nipple (FULL_SET cartons physically in stock)
 *   - Without Nipple   (cartons packed WITHOUT_NIPPLE and not yet converted)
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
 * True when a packing entry is a WITHOUT_NIPPLE carton batch that still has no nipples.
 * The stored packing_mode wins; remarks are only consulted for legacy rows without a mode.
 * Batches whose remarks record a nipple conversion are FULL_SET again.
 */
export function isOpenWithoutNipplePacking(entry: { packingMode?: unknown; remarks?: unknown }): boolean {
  const mode = upper(entry?.packingMode);
  const rem = upper(entry?.remarks);
  const flagged = mode
    ? mode === 'WITHOUT_NIPPLE'
    : rem.includes('WITHOUT_NIPPLE') || rem.includes('WITHOUT NIPPLE');
  if (!flagged) return false;
  return !NIPPLE_CONVERSION_MARKERS.some((m) => rem.includes(m));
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
