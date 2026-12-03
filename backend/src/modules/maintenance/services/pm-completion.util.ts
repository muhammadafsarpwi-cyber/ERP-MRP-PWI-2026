import { EntityManager } from 'typeorm';

/** Next PM date after `current` for a plan's frequency. */
export function nextPmDate(current: Date, frequencyType: string, frequencyValue: number): Date {
  const next = new Date(current);
  const v = Math.max(1, Number(frequencyValue) || 1);
  switch (String(frequencyType || '').toUpperCase()) {
    case 'DAILY':
      next.setDate(next.getDate() + v);
      break;
    case 'WEEKLY':
      next.setDate(next.getDate() + v * 7);
      break;
    case 'MONTHLY':
      next.setMonth(next.getMonth() + v);
      break;
    case 'QUARTERLY':
      next.setMonth(next.getMonth() + v * 3);
      break;
    case 'SEMI_ANNUAL':
      next.setMonth(next.getMonth() + v * 6);
      break;
    case 'ANNUAL':
      next.setFullYear(next.getFullYear() + v);
      break;
    case 'HOURS':
      next.setDate(next.getDate() + Math.ceil(v / 24));
      break;
    default:
      next.setMonth(next.getMonth() + v);
  }
  return next;
}

export const toDateOnly = (d: Date): string => d.toISOString().split('T')[0];

/**
 * When a job card is closed, every PM schedule that raised it is marked
 * COMPLETED and its plan's next_due_date moves forward one frequency step
 * from the completion date. Runs inside the caller's transaction.
 */
export async function completePmForClosedJobCardTx(
  manager: EntityManager,
  jobCardId: string,
  now: Date = new Date(),
): Promise<{ schedulesCompleted: number; nextDueDates: string[] }> {
  if (!manager || typeof (manager as any).query !== 'function') return { schedulesCompleted: 0, nextDueDates: [] };
  const rows: Array<{ id: string; pm_plan_id: string; frequency_type: string; frequency_value: number }> = await manager.query(
    `SELECT s.id, s.pm_plan_id, p.frequency_type, p.frequency_value
       FROM maintenance_pm_schedules s
       JOIN maintenance_pm_plans p ON p.id = s.pm_plan_id
      WHERE s.generated_job_card_id = $1
        AND s.deleted_at IS NULL
        AND s.status NOT IN ('COMPLETED', 'CANCELLED')`,
    [jobCardId],
  );
  const nextDueDates: string[] = [];
  for (const r of rows || []) {
    const next = toDateOnly(nextPmDate(now, r.frequency_type, r.frequency_value));
    await manager.query(`UPDATE maintenance_pm_schedules SET status = 'COMPLETED', completed_at = $2 WHERE id = $1`, [r.id, now]);
    await manager.query(`UPDATE maintenance_pm_plans SET next_due_date = $2, updated_at = NOW() WHERE id = $1`, [r.pm_plan_id, next]);
    nextDueDates.push(next);
  }
  return { schedulesCompleted: (rows || []).length, nextDueDates };
}
