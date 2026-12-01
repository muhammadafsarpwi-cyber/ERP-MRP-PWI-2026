import { EntityManager } from 'typeorm';
import { maxReceivableQty, round2 } from './procurement-fx.util';

/** PO statuses whose header status must never be rewritten by receipt activity. */
export const FROZEN_PO_STATUSES = ['CANCELLED', 'CLOSED', 'FULLY_INVOICED'];
const PRE_RECEIPT_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED'];
const EPS = 0.000001;

/**
 * PO header status implied by its receipts. Invoiced / closed / cancelled POs
 * keep their status; a PO with nothing received keeps its pre-receipt status
 * (or falls back to APPROVED / DRAFT when it was previously marked received).
 */
export function derivePoReceiptStatus(
  current: string | null | undefined,
  approvedAt: Date | string | null | undefined,
  anyReceived: boolean,
  allReceived: boolean,
): string {
  const status = String(current || 'DRAFT').toUpperCase();
  if (FROZEN_PO_STATUSES.includes(status)) return status;
  if (allReceived) return 'FULLY_RECEIVED';
  if (anyReceived) return 'PARTIALLY_RECEIVED';
  if (PRE_RECEIPT_STATUSES.includes(status)) return status;
  return approvedAt ? 'APPROVED' : 'DRAFT';
}

export interface PoLineReceipt {
  id: string;
  lineNumber: number;
  itemId: string;
  itemCode?: string | null;
  ordered: number;
  unitPrice: number;
  before: number;
  after: number;
}

export interface PoReceiptSyncResult {
  poId: string;
  poCode: string;
  currencyCode: string;
  exchangeRate: number | null;
  status: string;
  lines: PoLineReceipt[];
}

/**
 * Recompute a Purchase Order's received quantities, received value and
 * receipt status from its SOURCE documents, inside the caller's transaction:
 *
 *   received(line) = POSTED goods-receipt accepted qty linked to the line
 *                  + CONFIRMED raw-material receipt qty for the PO's item
 *                    (allocated across same-item lines in line order)
 *                  - COMPLETED purchase-return qty linked to the line
 *
 * Unlike delta updates, this is idempotent and self-healing: editing or
 * deleting a raw-material receipt can never leave the PO out of step.
 * The PO row is locked (FOR UPDATE) to serialise concurrent receipts.
 */
export async function recomputePoReceipts(manager: EntityManager, poId: string): Promise<PoReceiptSyncResult | null> {
  const poRows: any[] = await manager.query(
    `SELECT id, po_code, status, approved_at, currency_code, exchange_rate
       FROM purchase_orders WHERE id = $1 FOR UPDATE`,
    [poId],
  );
  const po = poRows?.[0];
  if (!po) return null;

  const lineRows: any[] = await manager.query(
    `SELECT pol.id, pol.line_number, pol.item_id, pol.quantity, pol.unit_price, pol.received_quantity, i.item_code
       FROM purchase_order_lines pol
       LEFT JOIN items i ON i.id = pol.item_id
      WHERE pol.po_id = $1
      ORDER BY pol.line_number ASC, pol.created_at ASC`,
    [poId],
  );
  if (!lineRows?.length) return null;

  const grnRows: any[] = await manager.query(
    `SELECT gl.po_line_id, gl.item_id, COALESCE(SUM(gl.quantity_accepted), 0) AS qty
       FROM goods_receipt_lines gl
       JOIN goods_receipts g ON g.id = gl.receipt_id
      WHERE g.po_id = $1 AND g.status = 'POSTED'
      GROUP BY gl.po_line_id, gl.item_id`,
    [poId],
  );
  const rmRows: any[] = await manager.query(
    `SELECT l.item_id, COALESCE(SUM(l.received_quantity), 0) AS qty
       FROM raw_material_receipt_lines l
       JOIN raw_material_receipts r ON r.id = l.receipt_id
      WHERE r.purchase_order_id = $1 AND r.status <> 'CANCELLED'
      GROUP BY l.item_id`,
    [poId],
  );
  const retRows: any[] = await manager.query(
    `SELECT prl.po_line_id, prl.item_id, COALESCE(SUM(prl.quantity), 0) AS qty
       FROM purchase_return_lines prl
       JOIN purchase_returns pr ON pr.id = prl.return_id
      WHERE pr.po_id = $1 AND pr.status = 'COMPLETED'
      GROUP BY prl.po_line_id, prl.item_id`,
    [poId],
  );

  const lines: PoLineReceipt[] = lineRows.map((r) => ({
    id: r.id,
    lineNumber: Number(r.line_number || 0),
    itemId: r.item_id,
    itemCode: r.item_code || null,
    ordered: Number(r.quantity || 0),
    unitPrice: Number(r.unit_price || 0),
    before: Number(r.received_quantity || 0),
    after: 0,
  }));
  const byId = new Map(lines.map((l) => [l.id, l]));

  // Item-level quantities (no PO line link) are filled into same-item lines
  // in line order up to each line's ordered quantity; overflow lands on the
  // last same-item line so nothing received is ever lost.
  const allocateByItem = (itemId: string, qty: number, sign: 1 | -1) => {
    const candidates = lines.filter((l) => l.itemId === itemId);
    if (!candidates.length || qty <= EPS) return;
    let remaining = qty;
    for (let i = 0; i < candidates.length && remaining > EPS; i++) {
      const l = candidates[i];
      const isLast = i === candidates.length - 1;
      const room = sign > 0 ? Math.max(0, l.ordered - l.after) : l.after;
      const take = isLast ? remaining : Math.min(room, remaining);
      l.after += sign * take;
      remaining -= take;
    }
  };

  for (const r of grnRows || []) {
    const qty = Number(r.qty || 0);
    const linked = r.po_line_id ? byId.get(r.po_line_id) : undefined;
    if (linked) linked.after += qty;
    else allocateByItem(r.item_id, qty, 1);
  }
  for (const r of rmRows || []) allocateByItem(r.item_id, Number(r.qty || 0), 1);
  for (const r of retRows || []) {
    const qty = Number(r.qty || 0);
    const linked = r.po_line_id ? byId.get(r.po_line_id) : undefined;
    if (linked) linked.after -= qty;
    else allocateByItem(r.item_id, qty, -1);
  }

  let receivedAmount = 0;
  for (const l of lines) {
    l.after = Math.max(0, Math.round(l.after * 10000) / 10000);
    receivedAmount += l.after * l.unitPrice;
    if (Math.abs(l.after - l.before) > EPS) {
      await manager.query(
        `UPDATE purchase_order_lines SET received_quantity = $1, updated_at = NOW() WHERE id = $2`,
        [l.after, l.id],
      );
    }
  }

  const anyReceived = lines.some((l) => l.after > EPS);
  const allReceived = lines.every((l) => l.after >= l.ordered - EPS);
  const nextStatus = derivePoReceiptStatus(po.status, po.approved_at, anyReceived, allReceived);
  await manager.query(
    `UPDATE purchase_orders SET received_amount = $1, status = $2, updated_at = NOW() WHERE id = $3`,
    [round2(receivedAmount), nextStatus, poId],
  );

  return {
    poId,
    poCode: po.po_code,
    currencyCode: po.currency_code || 'PKR',
    exchangeRate: po.exchange_rate !== null && po.exchange_rate !== undefined ? Number(po.exchange_rate) : null,
    status: nextStatus,
    lines,
  };
}

/**
 * PO lines that this change pushed above the over-receipt tolerance. A line
 * that was already over and did not grow is not reported again.
 */
export function findOverReceipts(lines: PoLineReceipt[], tolerancePct?: number): string[] {
  return lines
    .filter((l) => l.after > maxReceivableQty(l.ordered, tolerancePct) + EPS && l.after > l.before + EPS)
    .map(
      (l) =>
        `line ${l.lineNumber}${l.itemCode ? ` (${l.itemCode})` : ''}: received ${l.after} of ${l.ordered} ordered`,
    );
}
