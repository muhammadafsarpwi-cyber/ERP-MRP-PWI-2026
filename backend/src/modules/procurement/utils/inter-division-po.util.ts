import { EntityManager } from 'typeorm';

/** Supplier name of PWI itself, reduced to letters and digits so punctuation and case do not matter. */
const INTER_DIVISION_SUPPLIER = 'pakistanwireindustriespvtltd';

/**
 * PWI supplies its own divisions on a rolling purchase order, so a newer order
 * replaces the open ones before it. Closes every APPROVED / PARTIALLY_RECEIVED
 * order of the same company, division and supplier that is older than `poId`,
 * by both entry time and order date, and writes one activity log per order.
 * Does nothing for any other supplier. One statement, so it is all or nothing.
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
          AND old.id <> cur.id
          AND old.is_active
          AND old.status IN ('APPROVED', 'PARTIALLY_RECEIVED')
          AND old.created_at < cur.created_at
          AND COALESCE(old.order_date, old.created_at) <= COALESCE(cur.order_date, cur.created_at)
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
              'Auto-closed upon creation of newer inter-division PO ' || newer_code || ' (previous status: ' || previous_status || ')'
         FROM closed
     )
     SELECT po_code FROM closed ORDER BY po_code`,
    [poId, userId || null, INTER_DIVISION_SUPPLIER],
  );
  return (rows || []).map((row) => row.po_code);
}
