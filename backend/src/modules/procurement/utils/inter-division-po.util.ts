import { EntityManager } from 'typeorm';

/** Supplier name of PWI itself, reduced to letters and digits so punctuation and case do not matter. */
const INTER_DIVISION_SUPPLIER = 'pakistanwireindustriespvtltd';

/**
 * PWI supplies its own divisions on a rolling purchase order, so a newly
 * approved order replaces the open ones before it for the same items. Closes
 * every APPROVED / PARTIALLY_RECEIVED order of the same company, division and
 * supplier that shares at least one item with `poId` and is older than it, by
 * both entry time and order date, and writes one activity log per order.
 * Does nothing unless `poId` itself is APPROVED, or for any other supplier.
 * One statement, so it is all or nothing.
 */
export async function closeSupersededInterDivisionPos(
  manager: EntityManager,
  poId: string,
  userId?: string | null,
): Promise<string[]> {
  const rows: Array<{ po_code: string }> = await manager.query(
    `WITH superseded AS (
       SELECT old.id, old.status, cur.po_code AS newer_code
         FROM purchase_orders cur
         JOIN suppliers s ON s.id = cur.supplier_id
          AND regexp_replace(lower(s.name), '[^a-z0-9]', '', 'g') = $3
         JOIN purchase_orders old ON old.company_id = cur.company_id
          AND old.supplier_id = cur.supplier_id
          AND old.division_id = cur.division_id
        WHERE cur.id = $1
          AND cur.status = 'APPROVED'
          AND old.id <> cur.id
          AND old.is_active
          AND old.status IN ('APPROVED', 'PARTIALLY_RECEIVED')
          AND old.created_at < cur.created_at
          AND COALESCE(old.order_date, old.created_at) <= COALESCE(cur.order_date, cur.created_at)
          AND EXISTS (
            SELECT 1
              FROM purchase_order_lines cur_line
              JOIN items cur_item ON cur_item.id = cur_line.item_id
              JOIN purchase_order_lines old_line ON old_line.po_id = old.id
              JOIN items old_item ON old_item.id = old_line.item_id
             WHERE cur_line.po_id = cur.id
               AND (old_item.id = cur_item.id OR old_item.item_code = cur_item.item_code)
          )
          FOR UPDATE OF old
     ), closed AS (
       UPDATE purchase_orders po
          SET status = 'CLOSED', updated_by = $2::uuid, updated_at = NOW()
         FROM superseded
        WHERE po.id = superseded.id
       RETURNING po.id, po.po_code, superseded.status AS previous_status, superseded.newer_code
     ), logged AS (
       INSERT INTO activity_logs (actor_user_id, action, target_type, target_id, target_name, details)
       SELECT $2::uuid, 'PROCUREMENT_AUTO_CLOSE', 'PURCHASE_ORDER', id::text, po_code,
              'Auto-closed upon approval of newer inter-division PO ' || newer_code || ' (previous status: ' || previous_status || ')'
         FROM closed
     )
     SELECT po_code FROM closed ORDER BY po_code`,
    [poId, userId || null, INTER_DIVISION_SUPPLIER],
  );
  return (rows || []).map((row) => row.po_code);
}
