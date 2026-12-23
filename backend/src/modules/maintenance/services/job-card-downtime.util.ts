import { JobCardStatus } from '../enums';

/**
 * Machine downtime of a job card - the one definition used by the list, the
 * detail view, the KPIs and the reports.
 *
 *  - Start: when the breakdown was reported (requested_at, else created_at).
 *  - End  : the Work Completed / Closed time the user entered. Never the moment
 *           the form was saved, and never the supervisor's approval time.
 */
export interface DowntimeCard {
  currentStatus?: string | null;
  requestedAt?: Date | string | null;
  createdAt?: Date | string | null;
  completedAt?: Date | string | null;
  closedAt?: Date | string | null;
  approvedAt?: Date | string | null;
  downtimeStart?: Date | string | null;
  downtimeEnd?: Date | string | null;
  downtimeMinutes?: number | null;
}

/** The repair is finished in these statuses, so the downtime clock has stopped. */
export const WORK_FINISHED_STATUSES: string[] = [
  JobCardStatus.PENDING_VERIFICATION,
  JobCardStatus.COMPLETED,
  JobCardStatus.VERIFIED,
  JobCardStatus.CLOSED,
  JobCardStatus.APPROVED,
];

export const isWorkFinished = (status: string | null | undefined): boolean =>
  WORK_FINISHED_STATUSES.includes(String(status || '').toUpperCase());

const toMs = (v: Date | string | null | undefined): number | null => {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
};

export const downtimeStartMs = (card: DowntimeCard): number | null => toMs(card.requestedAt) ?? toMs(card.createdAt);

/**
 * When the machine was back in service, or null while the clock still runs.
 * downtime_end comes first: cards closed before closed_at followed the entered
 * time hold the supervisor's approval time in closed_at.
 */
export function downtimeEndMs(card: DowntimeCard): number | null {
  if (!isWorkFinished(card.currentStatus)) return null;
  return toMs(card.downtimeEnd) ?? toMs(card.closedAt) ?? toMs(card.approvedAt) ?? toMs(card.completedAt);
}

/** Locks the card's recorded downtime to the entered closing time. */
export function recordDowntime(card: DowntimeCard, closedAt: Date): void {
  const start = downtimeStartMs(card) ?? closedAt.getTime();
  card.downtimeStart = new Date(start);
  card.downtimeEnd = closedAt;
  card.downtimeMinutes = Math.max(0, Math.round((closedAt.getTime() - start) / 60000));
}

/** SQL form of the same rule for a query builder alias; NULL while the clock still runs. */
export const downtimeMinutesSql = (alias: string): string =>
  `CASE WHEN ${alias}.currentStatus IN (${WORK_FINISHED_STATUSES.map((s) => `'${s}'`).join(', ')}) THEN ` +
  `GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(${alias}.downtimeEnd, ${alias}.closedAt, ${alias}.approvedAt, ${alias}.completedAt) - ${alias}.requestedAt)) / 60) END`;

/** A date & time without a UTC offset is Pakistan time, whatever time zone the server runs in. */
export function parsePktDateTime(raw: string): Date {
  const text = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return new Date(`${text}T00:00:00+05:00`);
  return new Date(/^\d{4}-\d{2}-\d{2}[T ][\d:.]+$/.test(text) ? `${text.replace(' ', 'T')}+05:00` : text);
}
