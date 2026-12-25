import { CUT_TO_LENGTH_SQL, CUT_TO_LENGTH_KG_SQL } from '../../production/services/cut-to-length.util';

export const physicalUnit = (code: string) => `CASE
  WHEN ${code} IN ('PCS','PC','PIECE','PIECES','EA','NOS','NO','UNIT','GRS','GROSS') THEN 'PCS'
  WHEN ${code} IN ('M','MTR','METER','METRE','METERS','METRES') THEN 'M'
  WHEN ${code} IN ('KG','KGS','KGM','KILOGRAM','KILOGRAMS') THEN 'KG'
  ELSE COALESCE(NULLIF(${code}, ''), 'UNKNOWN') END`;

export const pieceFactor = (code: string) => `(CASE WHEN ${code} IN ('GRS','GROSS') THEN 144 ELSE 1 END)`;

// SQL SUM ignores nulls. One unweighed positive quantity invalidates the whole
// weight, including when several shifts or departments are rolled up.
export const completeSum = (expr: string) =>
  `CASE WHEN COUNT(${expr}) = COUNT(*) THEN SUM(${expr}) END`;

/**
 * Read-only projection for dashboard queries. The caller supplies the scoped
 * production_entries rows (pe.* and stage). Every output is in its recorded
 * unit, never the department's display UOM. INPUT lines are not production.
 */
export function dashboardProduction(scoped: string): string {
  return `
  SELECT pe.*, q.unit, q.actual, q.rejected, q.reject_kg, q.actual_m,
    CASE WHEN NOT q.is_header OR COALESCE(pe.target_quantity, 0) = 0 THEN 0
         WHEN NOT q.other_items THEN pe.target_quantity * q.meter_weight END AS target_kg,
    CASE WHEN NOT q.is_header OR COALESCE(pe.target_quantity, 0) = 0 THEN 0
         WHEN NOT q.other_items THEN pe.target_quantity / q.meter_weight END AS target_m,
    CASE WHEN q.is_header THEN COALESCE(pe.target_quantity, 0) * h.factor ELSE 0 END AS goal,
    CASE WHEN q.is_header THEN 1 ELSE 0 END AS entry_count,
    CASE WHEN q.is_header AND NOT h.ambiguous THEN COALESCE(pe.process_scrap_kg,0) ELSE 0 END AS cutting_kg,
    CASE WHEN q.is_header AND h.ambiguous THEN COALESCE(pe.process_scrap_kg,0) ELSE 0 END AS legacy_kg,
    CASE WHEN q.actual = 0 THEN 0
         WHEN ${CUT_TO_LENGTH_SQL} AND q.unit = 'PCS' THEN COALESCE(NULLIF(${CUT_TO_LENGTH_KG_SQL}, 0), q.actual_kg)
         ELSE q.actual_kg END AS output_kg
  FROM (${scoped}) pe
  LEFT JOIN uoms hu ON hu.id = pe.uom_id
  CROSS JOIN LATERAL (SELECT UPPER(TRIM(hu.code)) AS code) recorded
  CROSS JOIN LATERAL (
    SELECT ${physicalUnit('recorded.code')} AS unit, ${pieceFactor('recorded.code')} AS factor,
      (pe.stage ~* '(pack|plat|spiral)' AND pe.stage !~* 'cutting' AND NOT ${CUT_TO_LENGTH_SQL}) AS ambiguous
  ) h
  CROSS JOIN LATERAL (
    WITH outputs AS (
      SELECT COALESCE(l.item_id, pe.item_id) AS item_id, COALESCE(l.uom_id, pe.uom_id) AS uom_id, l.actual_quantity AS qty,
             l.scrap_quantity AS scrap
      FROM production_entry_items l
      WHERE l.production_entry_id = pe.id AND l.entry_kind = 'OUTPUT'
        AND l.deleted_at IS NULL AND l.company_id = pe.company_id
        AND (l.actual_quantity > 0 OR l.scrap_quantity > 0)
    ), sources AS (
      SELECT item_id, uom_id, qty, scrap, false AS parent FROM outputs
      UNION ALL
      SELECT pe.item_id, pe.uom_id,
        CASE WHEN EXISTS (SELECT 1 FROM outputs WHERE qty > 0) THEN 0 ELSE pe.actual_quantity END,
        -- Keep a header-only remainder in the same unit. An aggregate header
        -- spanning different units cannot identify any extra rejected pieces.
        CASE WHEN EXISTS (
          SELECT 1 FROM outputs o LEFT JOIN uoms ou ON ou.id = o.uom_id
          WHERE o.scrap > 0 AND ${physicalUnit('UPPER(TRIM(ou.code))')} <> h.unit
        ) THEN 0 ELSE pe.scrap_quantity END, true
    ), converted AS (
      SELECT s.parent, s.item_id, ${physicalUnit('u.code')} AS unit,
        COALESCE(s.qty,0) * ${pieceFactor('u.code')} AS qty,
        COALESCE(s.scrap,0) * ${pieceFactor('u.code')} AS scrap,
        CASE WHEN i.weight_per_meter > 0 THEN i.weight_per_meter END AS meter_weight,
        CASE
          WHEN ${physicalUnit('u.code')} = 'KG' THEN 1
          WHEN ${physicalUnit('u.code')} = 'M' THEN CASE WHEN i.weight_per_meter > 0 THEN i.weight_per_meter END
          WHEN ${physicalUnit('u.code')} = 'PCS' AND ${physicalUnit('UPPER(TRIM(base.code))')} = 'PCS' THEN
            CASE WHEN i.weight_per_piece > 0 THEN i.weight_per_piece
                 WHEN i.pieces_per_kg > 0 THEN 1.0 / i.pieces_per_kg END
        END AS kg_per_unit
      FROM sources s
      LEFT JOIN uoms src ON src.id = s.uom_id
      CROSS JOIN LATERAL (SELECT UPPER(TRIM(src.code)) AS code) u
      LEFT JOIN items i ON i.id = s.item_id
      LEFT JOIN uoms base ON base.id = i.base_uom_id
    ), amounts AS (
      SELECT unit, BOOL_OR(parent) AS is_header, SUM(qty) AS actual,
        CASE WHEN BOOL_AND(qty = 0 OR kg_per_unit IS NOT NULL) THEN SUM(COALESCE(qty * kg_per_unit,0)) END AS actual_kg,
        MAX(meter_weight) FILTER (WHERE parent) AS meter_weight,
        CASE WHEN BOOL_AND(qty = 0 OR meter_weight IS NOT NULL) THEN SUM(COALESCE(qty / meter_weight,0)) END AS actual_m,
        COALESCE(MAX(scrap) FILTER (WHERE parent), 0) AS parent_rej,
        COALESCE(SUM(scrap) FILTER (WHERE NOT parent), 0) AS line_rej,
        MAX(kg_per_unit) FILTER (WHERE parent) AS parent_weight,
        BOOL_OR(NOT parent AND item_id IS DISTINCT FROM pe.item_id) AS other_items,
        CASE WHEN BOOL_AND(parent OR scrap = 0 OR kg_per_unit IS NOT NULL)
          THEN SUM(CASE WHEN NOT parent AND scrap > 0 THEN scrap * kg_per_unit ELSE 0 END) END AS line_kg
      FROM converted GROUP BY unit
    )
    SELECT unit, is_header, actual, actual_kg, actual_m, meter_weight, other_items, GREATEST(parent_rej, line_rej) AS rejected,
      CASE WHEN GREATEST(parent_rej, line_rej) = 0 THEN 0
           -- Hand packing rejects are components, not finished goods. Their
           -- weight cannot be inferred from the packed item's weight.
           WHEN pe.remarks LIKE '[HAND PACKING]%' THEN NULL
           WHEN parent_rej <= line_rej THEN line_kg
           WHEN other_items THEN NULL
           ELSE line_kg + (parent_rej - line_rej) * parent_weight END AS reject_kg
    FROM amounts
  ) q`;
}
