import { CUT_TO_LENGTH_KG_SQL, CUT_TO_LENGTH_SQL } from '../../production/services/cut-to-length.util';
import { PACKING_DOCUMENT_KEY_SQL } from '../../production/services/packing-consolidation.util';

/**
 * Production figures as the Production Entries page reports them.
 *
 * ProductionEntryService keeps these expressions private, so they are repeated
 * here. Keep them equivalent, or the assistant and that page would disagree.
 * Aliases: pe = production_entries, sh = shifts, mt = machine_targets,
 * uom = uoms, item = items, dep = departments, m = machines.
 */
export const OVERTIME_SQL =
  `(CASE WHEN COALESCE(pe.overtime_hours, 0) > 0 THEN pe.overtime_hours
     WHEN pe.remarks ~* 'OT:\\s*([0-9]+(?:\\.[0-9]+)?)\\s*h'
     THEN COALESCE((regexp_match(pe.remarks, 'OT:\\s*([0-9]+(?:\\.[0-9]+)?)\\s*h', 'i'))[1]::numeric, 0) ELSE 0 END)`;

const runHours = (planned: string) => {
  const available = `(CASE WHEN ${planned} >= 12 THEN GREATEST(${planned}, 8 + ${OVERTIME_SQL}) ELSE COALESCE(${planned}, 0) + ${OVERTIME_SQL} END)`;
  return `(CASE WHEN COALESCE(${planned}, 0) > 0
    THEN GREATEST(0, LEAST(${available}, ${available} - COALESCE(pe.downtime_hours, 0))) ELSE COALESCE(pe.running_hours, 0) END)`;
};
/** Hand packing works 8 hours plus recorded overtime, and a cutting entry the hours written on it. */
const RUN_HOURS_SQL = `(CASE WHEN ${CUT_TO_LENGTH_SQL} THEN COALESCE(pe.running_hours, 0)
  WHEN pe.machine_no ILIKE 'HAND-PACK%' AND sh.planned_hours >= 12 THEN GREATEST(0, 8 + ${OVERTIME_SQL} - COALESCE(pe.downtime_hours, 0))
  ELSE ${runHours('sh.planned_hours')} END)`;

const RATE = 'ROUND((mt.target_quantity / NULLIF(mt.standard_hours, 0))::numeric, 4)';
const TARGET_SQL = `(CASE WHEN ${RATE} > 0 AND ${runHours('sh.planned_hours')} > 0
  THEN ROUND(${RATE} * ${runHours('sh.planned_hours')}, 4) ELSE COALESCE(pe.target_quantity, 0) END)`;

const UOM = "UPPER(TRIM(COALESCE(uom.code, '')))";
const IS_KG = `${UOM} IN ('KG','KGS','KGM','KILOGRAM','KILOGRAMS')`;
const IS_M = `${UOM} IN ('M','MTR','METER','METRE','METERS','METRES')`;
const IS_LEN = `(${IS_M} OR COALESCE(item.weight_per_meter, 0) > 0)`;
const IS_GRS = `${UOM} IN ('GRS','GROSS')`;
const IS_PCS = `${UOM} IN ('PCS','PC','PIECE','PIECES','EA','NOS','NO','UNIT')`;
const IS_CNT = `(${IS_PCS} OR COALESCE(item.weight_per_piece, 0) > 0)`;
const UNIT_SQL = `(CASE WHEN ${IS_KG} THEN 'KG' WHEN ${IS_M} THEN 'M' WHEN ${IS_GRS} OR ${IS_PCS} THEN 'PCS' WHEN ${UOM} = '' THEN 'UNIT' ELSE ${UOM} END)`;
const FACTOR_SQL = `(CASE WHEN ${IS_GRS} THEN 144 ELSE 1 END)`;
const toKg = (col: string) => `(CASE WHEN ${IS_KG} THEN COALESCE(${col}, 0)
  WHEN ${IS_LEN} THEN COALESCE(${col}, 0) * COALESCE(item.weight_per_meter, 0)
  WHEN ${IS_GRS} THEN COALESCE(${col}, 0) * 144 * COALESCE(item.weight_per_piece, 0)
  WHEN ${IS_CNT} THEN COALESCE(${col}, 0) * COALESCE(item.weight_per_piece, 0) ELSE 0 END)`;
/** A rejection booked against another item of the entry is weighed as that item. */
const REJECT_GAP = `(CASE WHEN ${IS_KG} OR COALESCE(pe.scrap_quantity, 0) <= 0 THEN 0 ELSE COALESCE((
  SELECT SUM(line.scrap_quantity * CASE
      WHEN ${IS_LEN} THEN COALESCE(NULLIF(made.weight_per_meter, 0) - COALESCE(item.weight_per_meter, 0), 0)
      WHEN ${IS_GRS} THEN COALESCE(NULLIF(made.weight_per_piece, 0) - COALESCE(item.weight_per_piece, 0), 0) * 144
      WHEN ${IS_CNT} THEN COALESCE(NULLIF(made.weight_per_piece, 0) - COALESCE(item.weight_per_piece, 0), 0) ELSE 0 END)
    FROM public.production_entry_items line JOIN public.items made ON made.id = line.item_id
   WHERE line.production_entry_id = pe.id AND line.entry_kind = 'OUTPUT' AND line.deleted_at IS NULL
     AND line.scrap_quantity > 0 AND line.item_id <> pe.item_id AND COALESCE(line.uom_id, pe.uom_id) = pe.uom_id), 0) END)`;
/** Packing and plating cut nothing, so what they book as process scrap is rejected parts. */
const NO_CUTTING = `((dep.name ILIKE '%pack%' OR dep.name ILIKE '%plat%') AND NOT ${CUT_TO_LENGTH_SQL})`;

/** `$1` company, `$2` from, `$3` to, `$4` divisions or null, `$5` departments or null, `$6` machine or null, `$7` item words or null. */
export const PRODUCTION_FROM = `
  FROM public.production_entries pe
  JOIN public.departments dep ON dep.id = pe.department_id
  LEFT JOIN public.divisions dv ON dv.id = COALESCE(pe.division_id, dep.division_id)
  LEFT JOIN public.shifts sh ON sh.id = pe.shift_id
  LEFT JOIN public.machine_targets mt ON mt.id = pe.machine_target_id
  LEFT JOIN public.uoms uom ON uom.id = pe.uom_id
  LEFT JOIN public.items item ON item.id = pe.item_id
  LEFT JOIN public.machines m ON m.id = pe.machine_id
 WHERE pe.company_id = $1 AND pe.is_active = true AND pe.deleted_at IS NULL
   AND pe.entry_date BETWEEN $2::date AND $3::date
   AND ($4::uuid[] IS NULL OR COALESCE(pe.division_id, dep.division_id) = ANY($4::uuid[]))
   AND ($5::uuid[] IS NULL OR pe.department_id = ANY($5::uuid[]))
   AND ($6::text IS NULL OR REPLACE(UPPER(COALESCE(m.machine_code, pe.machine_no)), ' ', '') = $6)
   AND ($7::text[] IS NULL OR LOWER(CONCAT_WS(' ', item.item_code, item.name)) LIKE ALL($7::text[])
        OR EXISTS (SELECT 1 FROM public.production_entry_items x JOIN public.items xi ON xi.id = x.item_id
                    WHERE x.production_entry_id = pe.id AND x.entry_kind = 'OUTPUT' AND x.deleted_at IS NULL AND x.is_active
                      AND LOWER(CONCAT_WS(' ', xi.item_code, xi.name)) LIKE ALL($7::text[])))`;

/** Hand-packing batches are numbered HAND-PACK…; they are batches, not machines. */
export const MACHINE_SQL = `(CASE WHEN pe.machine_no ILIKE 'HAND-PACK%' THEN 'Hand packing' ELSE COALESCE(m.machine_code, NULLIF(TRIM(pe.machine_no), ''), 'Not recorded') END)`;

/** One row per entry. The target and hours of a hand-packing shift are counted once, not per batch. */
export const PRODUCTION_ENTRIES_CTE = `
  raw AS (
    SELECT pe.id, pe.entry_date::text AS date, dep.id AS department_id, dep.name AS department, dv.division_code AS division,
           COALESCE(sh.name, 'Not recorded') AS shift, ${MACHINE_SQL} AS machine,
           COALESCE(NULLIF(REGEXP_REPLACE(TRIM(pe.operator_name), '\\s+', ' ', 'g'), ''), 'Not recorded') AS operator,
           ${UNIT_SQL} AS unit, ${FACTOR_SQL} AS factor,
           COALESCE(pe.actual_quantity, 0) * ${FACTOR_SQL} AS actual, ${TARGET_SQL} * ${FACTOR_SQL} AS full_target, ${RUN_HOURS_SQL} AS full_hours,
           COALESCE(pe.downtime_hours, 0) AS downtime, COALESCE(pe.scrap_quantity, 0) * ${FACTOR_SQL} AS rejected,
           ${toKg('pe.scrap_quantity')} + ${REJECT_GAP} + CASE WHEN ${NO_CUTTING} THEN COALESCE(pe.process_scrap_kg, 0) ELSE 0 END AS reject_kg,
           CASE WHEN ${NO_CUTTING} THEN 0 ELSE COALESCE(pe.process_scrap_kg, 0) END AS process_kg,
           CASE WHEN ${CUT_TO_LENGTH_SQL} THEN ${CUT_TO_LENGTH_KG_SQL} ELSE ${toKg('pe.actual_quantity')} END AS actual_kg,
           ${PACKING_DOCUMENT_KEY_SQL} AS document
    ${PRODUCTION_FROM}
  ), e AS (
    SELECT raw.*,
           CASE WHEN ROW_NUMBER() OVER (PARTITION BY document ORDER BY full_target DESC, id) = 1 THEN full_target ELSE 0 END AS target,
           CASE WHEN ROW_NUMBER() OVER (PARTITION BY document ORDER BY full_hours DESC, id) = 1 THEN full_hours ELSE 0 END AS hours
      FROM raw
  )`;

/** `%word%` patterns for `LIKE ALL`, with LIKE wildcards of the user's text escaped. */
export const likeWords = (term?: string): string[] | null => {
  const words = (term ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  return words.length ? words.map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`) : null;
};
