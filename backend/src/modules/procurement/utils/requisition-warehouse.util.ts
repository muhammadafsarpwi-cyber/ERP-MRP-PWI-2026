import { EntityManager } from 'typeorm';

/**
 * Target warehouse of a purchase requisition. Requisitions keep it on their lines.
 * Older ones name it only in a "[Store: CODE - Name]" note, where the code may have
 * been renamed since, so the name is matched first.
 * Null when the lines go to different warehouses, or when the warehouse does not receive goods
 * or belongs to another division.
 */
export async function requisitionWarehouseId(
  manager: EntityManager,
  requisitionId?: string | null,
  divisionId?: string | null,
): Promise<string | null> {
  if (!requisitionId || typeof manager?.query !== 'function') return null;
  const [requisition] = await manager.query(
    `SELECT pr.company_id, pr.notes,
            ARRAY(SELECT DISTINCT l.warehouse_id::text FROM purchase_requisition_lines l
                   WHERE l.requisition_id = pr.id AND l.warehouse_id IS NOT NULL) AS stores
       FROM purchase_requisitions pr WHERE pr.id = $1`,
    [requisitionId],
  );
  const stores: string[] = requisition?.stores ?? [];
  const [code, ...name] = (requisition?.notes?.match(/\[Store:\s*([^\]]+)\]/i)?.[1] ?? '').trim().split(' - ');
  if (stores.length > 1 || (!stores.length && !code)) return null;
  const [warehouse] = await manager.query(
    `SELECT id FROM warehouses
      WHERE company_id = $1 AND status = 'ACTIVE' AND warehouse_type NOT IN ('WORK_IN_PROGRESS', 'SCRAP')
        AND ($2::uuid IS NULL OR division_id IS NULL OR division_id = $2::uuid)
        AND CASE WHEN $3::text IS NOT NULL THEN id::text = $3::text
                 ELSE LOWER(name) = LOWER($4::text) OR LOWER(warehouse_code) = LOWER($5::text) END
      ORDER BY (LOWER(name) = LOWER($4::text)) DESC
      LIMIT 1`,
    [requisition.company_id, divisionId || null, stores[0] ?? null, name.join(' - ') || code, code],
  );
  return warehouse?.id ?? null;
}
