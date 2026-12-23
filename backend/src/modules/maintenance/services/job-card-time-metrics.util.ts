/**
 * Job card time breakdown, derived from the status history.
 *
 *  - Reported at       : requested_at (or created_at)
 *  - Waiting / response: reported -> first IN_PROGRESS
 *  - Waiting for parts : total time spent in WAITING_FOR_PARTS
 *  - On hold           : total time spent in ON_HOLD
 *  - Active working    : total time spent in IN_PROGRESS
 *  - Total closure     : reported -> entered closing time / cancelled (or now while work is still open)
 *
 * All durations are whole minutes. Pure function so it can be unit tested.
 */

import { downtimeEndMs, isWorkFinished } from './job-card-downtime.util';

export interface JobCardTimeMetrics {
  reportedAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  /** True while the work is still open: durations run until "now". */
  ongoing: boolean;
  waitingMinutes: number;
  partsHoldMinutes: number;
  onHoldMinutes: number;
  activeWorkMinutes: number;
  totalClosureMinutes: number;
}

export interface TimeMetricsCard {
  requestedAt?: Date | string | null;
  createdAt?: Date | string | null;
  startedAt?: Date | string | null;
  completedAt?: Date | string | null;
  closedAt?: Date | string | null;
  approvedAt?: Date | string | null;
  cancelledAt?: Date | string | null;
  downtimeEnd?: Date | string | null;
  currentStatus?: string | null;
}

export interface TimeMetricsHistoryRow {
  toStatus: string;
  createdAt: Date | string;
}

const ms = (v: Date | string | null | undefined): number | null => {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
};
const iso = (t: number | null): string | null => (t === null ? null : new Date(t).toISOString());
const mins = (a: number, b: number): number => Math.max(0, Math.round((b - a) / 60000));

export function computeJobCardTimeMetrics(
  card: TimeMetricsCard,
  history: TimeMetricsHistoryRow[],
  now: Date = new Date(),
): JobCardTimeMetrics {
  const reported = ms(card.requestedAt) ?? ms(card.createdAt);
  const status = String(card.currentStatus || '').toUpperCase();
  const endTs = status === 'CANCELLED' ? ms(card.cancelledAt) : isWorkFinished(status) ? downtimeEndMs(card) : null;
  const ongoing = endTs === null;
  const horizon = endTs ?? now.getTime();

  const rows = (history || [])
    .map((h) => ({ status: String(h.toStatus || '').toUpperCase(), at: ms(h.createdAt) }))
    .filter((h): h is { status: string; at: number } => h.at !== null)
    .sort((a, b) => a.at - b.at);

  const firstStart = rows.find((r) => r.status === 'IN_PROGRESS')?.at ?? ms(card.startedAt);

  const totals: Record<string, number> = {};
  rows.forEach((row, i) => {
    const until = Math.min(i + 1 < rows.length ? rows[i + 1].at : horizon, horizon);
    if (until > row.at) totals[row.status] = (totals[row.status] || 0) + (until - row.at);
  });
  const total = (s: string) => Math.round((totals[s] || 0) / 60000);

  let waiting = 0;
  if (reported !== null) waiting = mins(reported, firstStart ?? horizon);

  return {
    reportedAt: iso(reported),
    startedAt: iso(firstStart ?? null),
    endedAt: iso(endTs),
    ongoing,
    waitingMinutes: waiting,
    partsHoldMinutes: total('WAITING_FOR_PARTS'),
    onHoldMinutes: total('ON_HOLD'),
    // Legacy cards without status history: started -> completed.
    activeWorkMinutes:
      rows.length === 0 && firstStart != null
        ? mins(firstStart, ms(card.completedAt) ?? horizon)
        : total('IN_PROGRESS'),
    totalClosureMinutes: reported !== null ? mins(reported, horizon) : 0,
  };
}
