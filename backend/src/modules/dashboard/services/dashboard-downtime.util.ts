import type { EntityManager } from 'typeorm';

export interface StageDowntimeFilters {
  departmentId: string;
  divisionId?: string;
  sectionId?: string;
  shiftId?: string;
  dateFrom?: string;
  dateTo?: string;
  /** `undefined` = unrestricted; an empty list denies everything. */
  allowedDivisionIds?: string[];
}

export interface StageDowntime {
  /** Downtime hours on the stage's production entries; the reasons add up to it. */
  totalHours: number;
  entryCount: number;
  reasons: Array<{ reason: string; hours: number; entryCount: number }>;
  /** Machine time from job cards. Kept apart: the same stoppage is normally logged on the entry too. */
  jobCards: { count: number; openCount: number; hours: number };
}

/** The production summary folds these names into the Spoke Packing stage. */
const SPOKE_PACKING_ID = 'd3000000-0000-0000-0000-000000000008';
const SPOKE_PACKING_NAMES = ['spoke packing', 'hand packing', 'spoke packing department'];

const round2 = (value: unknown): number => Math.round((Number(value) || 0) * 100) / 100;

/**
 * Downtime of one manufacturing stage by reason. Read only.
 *
 * Hours come from an entry's downtime lines. Anything the lines do not cover
 * falls back to the reason on the entry itself, so the reasons always add up to
 * the same total as the production summary.
 */
export async function loadStageDowntime(
  manager: Pick<EntityManager, 'query'>,
  companyId: string,
  filters: StageDowntimeFilters,
): Promise<StageDowntime> {
  const { departmentId, divisionId, sectionId, shiftId, dateFrom, dateTo, allowedDivisionIds } = filters;
  const stageNames = departmentId === SPOKE_PACKING_ID ? SPOKE_PACKING_NAMES : [];

  const [reasonRows, entryRows, jobCardRows] = await Promise.all([
    manager.query(
      `WITH scoped AS (
         SELECT pe.id, pe.downtime_hours::float AS hours,
                COALESCE(NULLIF(TRIM(dr.name), ''), NULLIF(TRIM(pe.downtime_reason), '')) AS reason
           FROM production_entries pe
           JOIN departments dep ON dep.id = pe.department_id AND dep.is_active = true AND dep.status = 'ACTIVE'
           LEFT JOIN downtime_reasons dr ON dr.id = pe.downtime_reason_id
          WHERE pe.company_id = $1 AND pe.is_active = true AND pe.downtime_hours > 0
            AND (pe.department_id = $2::uuid OR LOWER(TRIM(dep.name)) = ANY($3::text[]))
            AND ($4::uuid IS NULL OR pe.division_id = $4::uuid OR dep.division_id = $4::uuid)
            AND ($5::uuid IS NULL OR dep.section_id = $5::uuid)
            AND ($6::uuid IS NULL OR pe.shift_id = $6::uuid)
            AND ($7::date IS NULL OR pe.entry_date >= $7::date)
            AND ($8::date IS NULL OR pe.entry_date <= $8::date)
            AND ($9::uuid[] IS NULL OR pe.division_id = ANY($9::uuid[]))
       ), lines AS (
         SELECT l.production_entry_id AS id, l.downtime_hours::float AS hours,
                COALESCE(NULLIF(TRIM(dr.name), ''), NULLIF(TRIM(l.downtime_reason), '')) AS reason,
                SUM(l.downtime_hours::float) OVER (PARTITION BY l.production_entry_id) AS line_total
           FROM production_entry_downtimes l
           JOIN scoped s ON s.id = l.production_entry_id
           LEFT JOIN downtime_reasons dr ON dr.id = l.downtime_reason_id
          WHERE l.downtime_hours > 0
       ), parts AS (
         SELECT s.id, COALESCE(l.reason, s.reason, 'Not specified') AS reason,
                l.hours * LEAST(1, s.hours / l.line_total) AS hours
           FROM lines l JOIN scoped s ON s.id = l.id
         UNION ALL
         SELECT s.id, COALESCE(s.reason, 'Not specified'), s.hours - COALESCE(t.line_total, 0)
           FROM scoped s
           LEFT JOIN (SELECT id, MAX(line_total) AS line_total FROM lines GROUP BY id) t ON t.id = s.id
          WHERE s.hours - COALESCE(t.line_total, 0) > 0.005
       )
       SELECT MIN(reason) AS reason, SUM(hours)::float AS hours, COUNT(DISTINCT id)::int AS "entryCount"
         FROM parts GROUP BY LOWER(reason) ORDER BY 2 DESC, 1`,
      [
        companyId, departmentId, stageNames, divisionId || null, sectionId || null, shiftId || null,
        dateFrom || null, dateTo || null, allowedDivisionIds ?? null,
      ],
    ),
    manager.query(
      `SELECT COUNT(*)::int AS "entryCount", COALESCE(SUM(pe.downtime_hours), 0)::float AS hours
         FROM production_entries pe
         JOIN departments dep ON dep.id = pe.department_id AND dep.is_active = true AND dep.status = 'ACTIVE'
        WHERE pe.company_id = $1 AND pe.is_active = true AND pe.downtime_hours > 0
          AND (pe.department_id = $2::uuid OR LOWER(TRIM(dep.name)) = ANY($3::text[]))
          AND ($4::uuid IS NULL OR pe.division_id = $4::uuid OR dep.division_id = $4::uuid)
          AND ($5::uuid IS NULL OR dep.section_id = $5::uuid)
          AND ($6::uuid IS NULL OR pe.shift_id = $6::uuid)
          AND ($7::date IS NULL OR pe.entry_date >= $7::date)
          AND ($8::date IS NULL OR pe.entry_date <= $8::date)
          AND ($9::uuid[] IS NULL OR pe.division_id = ANY($9::uuid[]))`,
      [
        companyId, departmentId, stageNames, divisionId || null, sectionId || null, shiftId || null,
        dateFrom || null, dateTo || null, allowedDivisionIds ?? null,
      ],
    ),
    // Hours run from Reported to Closed, the same rule as the maintenance KPIs.
    manager.query(
      `SELECT COUNT(*)::int AS count,
              COUNT(*) FILTER (WHERE j.current_status NOT IN ('CLOSED', 'APPROVED'))::int AS "openCount",
              COALESCE(SUM(GREATEST(0, EXTRACT(EPOCH FROM
                COALESCE(j.closed_at, j.approved_at, j.completed_at) - j.requested_at) / 3600))
                FILTER (WHERE j.current_status IN ('CLOSED', 'APPROVED')), 0)::float AS hours
         FROM maintenance_job_cards j
         JOIN machines m ON m.id = j.machine_id
        WHERE j.company_id = $1 AND m.department_id = $2::uuid
          AND j.current_status NOT IN ('CANCELLED', 'REJECTED')
          AND ($3::date IS NULL OR (j.requested_at AT TIME ZONE 'Asia/Karachi')::date >= $3::date)
          AND ($4::date IS NULL OR (j.requested_at AT TIME ZONE 'Asia/Karachi')::date <= $4::date)
          AND ($5::uuid[] IS NULL OR m.division_id = ANY($5::uuid[]))`,
      [companyId, departmentId, dateFrom || null, dateTo || null, allowedDivisionIds ?? null],
    ),
  ]);

  return {
    totalHours: round2(entryRows[0]?.hours),
    entryCount: Number(entryRows[0]?.entryCount) || 0,
    reasons: reasonRows.map((r: { reason: string; hours: number; entryCount: number }) => ({
      reason: r.reason, hours: round2(r.hours), entryCount: Number(r.entryCount) || 0,
    })),
    jobCards: {
      count: Number(jobCardRows[0]?.count) || 0,
      openCount: Number(jobCardRows[0]?.openCount) || 0,
      hours: round2(jobCardRows[0]?.hours),
    },
  };
}
