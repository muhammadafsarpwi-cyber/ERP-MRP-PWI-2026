import { BREAKDOWN_MAINTENANCE_TYPES, RELEASED_JOB_CARD_STATUSES } from '../../maintenance/services/machine-breakdown.util';

// Only SQL literals supplied by this module are interpolated here. User values are bound.
export function divisionCondition(column: string, position: number): string {
  return `($${position}::uuid[] IS NULL OR ${column} = ANY($${position}::uuid[]))`;
}

export const productionHistory = `
  FROM production_entries pe
  WHERE pe.company_id = $1 AND pe.is_active AND pe.deleted_at IS NULL
    AND ${divisionCondition('pe.division_id', 3)}
    AND (pe.machine_id = $2 OR (
      pe.machine_id IS NULL AND LOWER(BTRIM(pe.machine_no)) = ANY($4::text[])
      AND NOT EXISTS (
        SELECT 1 FROM machines other
        WHERE other.company_id = pe.company_id AND other.id <> $2
          AND LOWER(BTRIM(pe.machine_no)) IN (
            LOWER(BTRIM(other.machine_code)), LOWER(BTRIM(other.machine_id)), LOWER(BTRIM(other.machine_number))
          )
      )
    ))`;

const sqlList = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');
const released = sqlList(RELEASED_JOB_CARD_STATUSES);
export const openCard = `jc.current_status NOT IN (${released})`;
export const openBreakdown = `${openCard} AND jc.maintenance_type IN (${sqlList(BREAKDOWN_MAINTENANCE_TYPES)})`;
export const cardDowntimeMinutes = `GREATEST(0, COALESCE(
  jc.downtime_minutes,
  EXTRACT(EPOCH FROM (COALESCE(jc.downtime_end, jc.closed_at, jc.cancelled_at,
    CASE WHEN ${openCard} THEN CURRENT_TIMESTAMP END) - jc.downtime_start)) / 60,
  0
))`;

export const maintenanceHistory = `
  FROM maintenance_job_cards jc
  WHERE jc.company_id = $1 AND jc.machine_id = $2 AND jc.is_active AND jc.deleted_at IS NULL
    AND ${divisionCondition('jc.division_id', 3)}`;

// Mirrors the maintenance distinction between a part request and an actual issue.
const issuedPart = `(p.issued_at IS NOT NULL OR p.store_issue_line_id IS NOT NULL
  OR p.issue_source IN ('SIN', 'LINKED_SIN', 'WAREHOUSE', 'STORE')
  OR (p.issue_source IS NULL AND p.quantity > 0
    AND COALESCE(p.stock_status, '') NOT IN ('OUT_OF_STOCK', 'PENDING_PROCUREMENT')))`;

export const partHistory = `
  WITH maintenance_parts AS (
    SELECT p.id, p.store_issue_line_id, jc.division_id, jc.job_card_no AS reference,
           COALESCE(i.item_code, p.part_code) AS code, COALESCE(i.name, p.part_name) AS name,
           COALESCE(p.issued_at, p.created_at) AS event_at,
           p.quantity, COALESCE(u.code, p.uom_code) AS uom,
           CASE WHEN p.reversed_at IS NOT NULL THEN 'Reversed' ELSE 'Issued' END AS status,
           p.total_cost, 'Maintenance Job Card' AS source
    FROM maintenance_job_card_parts p
    JOIN maintenance_job_cards jc ON jc.id = p.job_card_id
    LEFT JOIN items i ON i.id = p.item_id AND i.company_id = jc.company_id
    LEFT JOIN uoms u ON u.id = p.uom_id
    WHERE jc.company_id = $1 AND jc.machine_id = $2
      AND jc.is_active AND jc.deleted_at IS NULL
      AND ((p.is_active AND p.deleted_at IS NULL) OR p.reversed_at IS NOT NULL)
      AND ${issuedPart} AND ${divisionCondition('jc.division_id', 3)}
  ), issue_lines AS (
    SELECT l.id, l.id AS store_issue_line_id, mi.division_id, mi.issue_number AS reference,
           i.item_code AS code, i.name, COALESCE(mi.posted_at, mi.issue_date::timestamptz) AS event_at,
           l.quantity, u.code AS uom,
           CASE WHEN mi.status = 'CANCELLED' THEN 'Reversed' ELSE 'Issued' END AS status,
           l.total_cost, 'Store Issue' AS source
    FROM material_issue_lines l
    JOIN material_issues mi ON mi.id = l.issue_id
    LEFT JOIN items i ON i.id = l.item_id AND i.company_id = mi.company_id
    LEFT JOIN uoms u ON u.id = l.uom_id
    WHERE mi.company_id = $1 AND mi.deleted_at IS NULL
      AND (mi.status = 'POSTED' OR (mi.status = 'CANCELLED' AND mi.posted_at IS NOT NULL))
      AND ${divisionCondition('mi.division_id', 4)}
      AND (l.machine_id = $2 OR (l.machine_id IS NULL AND (
        EXISTS (
          SELECT 1 FROM component_changes cc
          JOIN machine_components mc ON mc.id = cc.component_id AND mc.company_id = cc.company_id
          WHERE cc.company_id = mi.company_id AND cc.is_active
            AND (cc.mounting_sessions->0->>'machineId' = $2::uuid::text OR (
              cc.mounting_sessions->0 IS NULL AND cc.machine_id = $2
            ))
            AND (cc.store_issue_line_id = l.id OR (
              cc.store_issue_line_id IS NULL AND cc.store_issue_id = mi.id AND mc.item_id = l.item_id
            ))
        ) OR $2 = (
          SELECT (ARRAY_AGG(legacy.id))[1]
          FROM machines legacy
          WHERE legacy.company_id = mi.company_id AND EXISTS (
            SELECT 1 FROM UNNEST(ARRAY[legacy.machine_code, legacy.machine_number, legacy.machine_id]) ref(code)
            WHERE NULLIF(BTRIM(ref.code), '') IS NOT NULL
              AND UPPER(BTRIM(ref.code)) = ANY(REGEXP_SPLIT_TO_ARRAY(
                UPPER(CONCAT_WS(' ', mi.reference_document, mi.remarks)), '[^A-Z0-9_-]+'
              ))
          )
          HAVING COUNT(*) = 1
        )
      )))
      AND NOT EXISTS (
        SELECT 1 FROM maintenance_parts p WHERE p.store_issue_line_id = l.id
      )
  ), parts AS (
    SELECT * FROM maintenance_parts UNION ALL SELECT * FROM issue_lines
  )`;

const sessions = `CASE WHEN jsonb_typeof(cc.mounting_sessions) = 'array'
  THEN cc.mounting_sessions ELSE '[]'::jsonb END`;

export const toolingHistory = `
  FROM component_changes cc
  WHERE cc.company_id = $1 AND cc.is_active
    AND (cc.machine_id = $2 OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(${sessions}) s(value)
      WHERE s.value->>'machineId' = $2::uuid::text
    ))`;

export const toolingSessions = `
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(s.value ORDER BY s.position) AS records,
           MIN(s.value->>'mountedAt') AS first_mounted
    FROM jsonb_array_elements(${sessions}) WITH ORDINALITY s(value, position)
    WHERE s.value->>'machineId' = $2::uuid::text
  ) installed ON TRUE`;
