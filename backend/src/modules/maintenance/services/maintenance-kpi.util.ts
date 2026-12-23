import { JobCardStatus, MaintenanceType } from '../enums';
import { downtimeEndMs, downtimeStartMs } from './job-card-downtime.util';

/**
 * Maintenance reliability KPIs (H1).
 *
 * A job card counts as closed only when it reached CLOSED. Legacy cards that
 * ended in the retired APPROVED status are treated as closed too, so history
 * recorded before the CLOSED status existed is not lost from the figures.
 *
 * Downtime runs from Reported At (requested_at) to the entered Work Completed /
 * Closed time, so it includes the time the machine waited for a technician, the
 * time on hold or waiting for parts, and the repair itself - the whole time the
 * machine was down, but not the wait for the supervisor's approval.
 */
export const CLOSED_JOB_CARD_STATUSES: string[] = [JobCardStatus.CLOSED, JobCardStatus.APPROVED];

/** Statuses that are finished either way (closed, cancelled, rejected) - never "open". */
export const FINISHED_JOB_CARD_STATUSES: string[] = [
  JobCardStatus.CLOSED,
  JobCardStatus.APPROVED,
  JobCardStatus.CANCELLED,
  JobCardStatus.REJECTED,
];

/** Unplanned work: the machine failed. Only these count as failures for MTBF / Availability. */
export const UNPLANNED_MAINTENANCE_TYPES: string[] = [
  MaintenanceType.BREAKDOWN,
  MaintenanceType.EMERGENCY,
  MaintenanceType.CORRECTIVE,
];

export const PLANNED_MAINTENANCE_TYPES: string[] = [MaintenanceType.PREVENTIVE, MaintenanceType.INSPECTION];

export interface KpiJobCard {
  id?: string;
  machineId: string | null;
  maintenanceType: string;
  currentStatus: string;
  requestedAt: Date | string | null;
  downtimeEnd?: Date | string | null;
  closedAt?: Date | string | null;
  completedAt?: Date | string | null;
  approvedAt?: Date | string | null;
}

const toMs = (d: Date | string | null | undefined): number | null => {
  if (!d) return null;
  const t = new Date(d).getTime();
  return Number.isNaN(t) ? null : t;
};

export const isClosedJobCard = (status: string | null | undefined): boolean =>
  CLOSED_JOB_CARD_STATUSES.includes(String(status || ''));

export const isOpenJobCard = (status: string | null | undefined): boolean =>
  !FINISHED_JOB_CARD_STATUSES.includes(String(status || ''));

/** When a closed card's machine was back in service (the entered closing time), or null when the card is not closed. */
export function jobCardClosedAtMs(card: KpiJobCard): number | null {
  return isClosedJobCard(card.currentStatus) ? downtimeEndMs(card) : null;
}

/** Downtime in minutes from Reported At to Closed At, or null when the card is not closed. */
export function jobCardDowntimeMinutes(card: KpiJobCard): number | null {
  const start = downtimeStartMs(card);
  const end = jobCardClosedAtMs(card);
  if (start === null || end === null || end < start) return null;
  return (end - start) / 60000;
}

export interface MaintenanceKpiResult {
  closedJobs: number;
  openJobs: number;
  failures: number;
  closedFailures: number;
  /** Mean Time To Repair: average Reported -> Closed minutes over closed failures. */
  mttrMinutes: number | null;
  /** Mean Time Between Failures: average running time from one failure's close to the next failure's report, per machine. */
  mtbfMinutes: number | null;
  /** MTBF / (MTBF + MTTR) x 100. */
  availabilityPercent: number | null;
  totalDowntimeMinutes: number;
  plannedDowntimeMinutes: number;
  unplannedDowntimeMinutes: number;
  averageDowntimeMinutes: number | null;
}

/**
 * Reliability KPIs over a set of job cards. Pure and deterministic, so the
 * dashboard, the trends, the reports and the machine page all agree.
 */
export function computeMaintenanceKpis(cards: KpiJobCard[]): MaintenanceKpiResult {
  let closedJobs = 0;
  let openJobs = 0;
  let failures = 0;
  let closedFailures = 0;
  let repairSum = 0;
  let totalDowntime = 0;
  let downtimeCards = 0;
  let planned = 0;
  let unplanned = 0;

  const failuresByMachine = new Map<string, Array<{ reported: number; closed: number | null }>>();

  for (const card of cards) {
    if (isClosedJobCard(card.currentStatus)) closedJobs += 1;
    else if (isOpenJobCard(card.currentStatus)) openJobs += 1;

    const isFailure = UNPLANNED_MAINTENANCE_TYPES.includes(card.maintenanceType);
    const down = jobCardDowntimeMinutes(card);
    if (down !== null) {
      totalDowntime += down;
      downtimeCards += 1;
      if (isFailure) unplanned += down;
      else if (PLANNED_MAINTENANCE_TYPES.includes(card.maintenanceType)) planned += down;
    }

    if (!isFailure || card.currentStatus === JobCardStatus.CANCELLED || card.currentStatus === JobCardStatus.REJECTED) continue;
    failures += 1;
    if (down !== null) {
      closedFailures += 1;
      repairSum += down;
    }
    const reported = toMs(card.requestedAt);
    if (reported !== null && card.machineId) {
      const arr = failuresByMachine.get(card.machineId) || [];
      arr.push({ reported, closed: jobCardClosedAtMs(card) });
      failuresByMachine.set(card.machineId, arr);
    }
  }

  let upSum = 0;
  let upN = 0;
  for (const list of failuresByMachine.values()) {
    list.sort((a, b) => a.reported - b.reported);
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      // Running time starts when the previous failure was closed (machine back in service).
      const backInService = prev.closed ?? prev.reported;
      upSum += Math.max(0, list[i].reported - backInService) / 60000;
      upN += 1;
    }
  }

  const mttr = closedFailures > 0 ? repairSum / closedFailures : null;
  const mtbf = upN > 0 ? upSum / upN : null;
  let availability: number | null = null;
  if (mtbf !== null && mttr !== null && mtbf + mttr > 0) {
    availability = Math.round((mtbf / (mtbf + mttr)) * 1000) / 10;
  }

  return {
    closedJobs,
    openJobs,
    failures,
    closedFailures,
    mttrMinutes: mttr !== null ? Math.round(mttr) : null,
    mtbfMinutes: mtbf !== null ? Math.round(mtbf) : null,
    availabilityPercent: availability,
    totalDowntimeMinutes: Math.round(totalDowntime),
    plannedDowntimeMinutes: Math.round(planned),
    unplannedDowntimeMinutes: Math.round(unplanned),
    averageDowntimeMinutes: downtimeCards > 0 ? Math.round(totalDowntime / downtimeCards) : null,
  };
}
