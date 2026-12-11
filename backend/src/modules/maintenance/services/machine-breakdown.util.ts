import { EntityManager } from 'typeorm';
import { AdminAuditActor } from '../../../common/utils/admin-override.util';

/**
 * C3: Machine breakdown status, shared by Maintenance (job card lifecycle) and
 * Production (entry guard). Plain functions over an EntityManager so both
 * modules use the exact same rules without a module dependency.
 */

/** Job card types that take a machine out of production. */
export const BREAKDOWN_MAINTENANCE_TYPES = ['BREAKDOWN', 'EMERGENCY'] as const;

/** A breakdown card in any of these states no longer holds the machine. */
export const RELEASED_JOB_CARD_STATUSES = ['CLOSED', 'CANCELLED', 'APPROVED'] as const;

const sqlList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

export interface MachineStatusChange {
  machineId: string;
  machineCode: string;
  from: string;
  to: string;
}

/**
 * Job cards no longer change the machine's status.
 *
 * The Active / Inactive status in Machine Master is set by hand only.
 * Opening, editing, cancelling, reopening or closing a job card must never
 * overwrite it. An open breakdown job card is shown as a separate indicator
 * (see `openJobCards` on the machine list) and still blocks production through
 * `getMachineBreakdownState`. This function is kept so existing callers stay
 * unchanged; it only clears the legacy `holds_machine_status` marker on cards
 * that are no longer open, and never writes `machines`.
 */
export async function syncMachineMaintenanceStatus(
  manager: EntityManager,
  machineId: string | null | undefined,
  _audit: { actorId?: string | null; actor?: AdminAuditActor | null; source: string },
): Promise<MachineStatusChange | null> {
  if (!machineId || typeof manager?.query !== 'function') return null;
  await manager.query(
    `UPDATE maintenance_job_cards SET holds_machine_status = false
      WHERE machine_id = $1 AND holds_machine_status = true
        AND (deleted_at IS NOT NULL OR is_active = false
             OR current_status IN (${sqlList(RELEASED_JOB_CARD_STATUSES)}))`,
    [machineId],
  );
  return null;
}

export interface MachineBreakdownJobCard {
  id: string;
  jobCardNo: string;
  status: string;
  maintenanceType: string;
  priority: string;
  complaint: string;
  requestedAt: string;
}

export interface MachineBreakdownState {
  machineId: string;
  machineCode: string | null;
  machineStatus: string | null;
  entryDate: string;
  /** True when production must not be posted for this machine on `entryDate` without an Administrator override. */
  inBreakdown: boolean;
  jobCards: MachineBreakdownJobCard[];
  message: string | null;
}

/** Today's calendar date (YYYY-MM-DD) in the server's local time. */
function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Is `machineId` under breakdown on `entryDate`? True when a BREAKDOWN /
 * EMERGENCY job card was reported on or before that day and was not closed by
 * the end of the previous day (a card closed on the same day still allows
 * that day's production), or — for today and later — when the machine's
 * current status is MAINTENANCE.
 */
export async function getMachineBreakdownState(
  manager: EntityManager,
  companyId: string,
  machineId: string,
  entryDate: string,
): Promise<MachineBreakdownState> {
  const date = String(entryDate || '').slice(0, 10);
  const machines: Array<{ id: string; status: string; machine_code: string }> = await manager.query(
    `SELECT id, status, machine_code FROM machines WHERE id = $1 AND company_id = $2`,
    [machineId, companyId],
  );
  const machine = machines?.[0];
  const rows: Array<any> = machine
    ? await manager.query(
        `SELECT id, job_card_no, current_status, maintenance_type, priority, complaint, requested_at
           FROM maintenance_job_cards
          WHERE company_id = $1 AND machine_id = $2 AND deleted_at IS NULL AND is_active = true
            AND maintenance_type IN (${sqlList(BREAKDOWN_MAINTENANCE_TYPES)})
            AND current_status <> 'CANCELLED'
            AND requested_at::date <= $3::date
            AND NOT (current_status IN ('CLOSED', 'APPROVED') AND COALESCE(closed_at, approved_at) IS NULL)
            AND (COALESCE(closed_at, approved_at) IS NULL OR COALESCE(closed_at, approved_at)::date > $3::date)
          ORDER BY requested_at ASC`,
        [companyId, machineId, date],
      )
    : [];
  const jobCards: MachineBreakdownJobCard[] = (rows || []).map((r) => ({
    id: r.id,
    jobCardNo: r.job_card_no,
    status: r.current_status,
    maintenanceType: r.maintenance_type,
    priority: r.priority,
    complaint: r.complaint,
    requestedAt: r.requested_at instanceof Date ? r.requested_at.toISOString() : String(r.requested_at),
  }));
  const statusBlocks = machine?.status === 'MAINTENANCE' && date >= todayLocal();
  const inBreakdown = jobCards.length > 0 || statusBlocks;
  const code = machine?.machine_code ?? null;
  let message: string | null = null;
  if (inBreakdown) {
    message = jobCards.length
      ? `Machine ${code} is under breakdown maintenance on ${date} (Job Card ${jobCards.map((c) => `${c.jobCardNo} - ${c.status.replace(/_/g, ' ')}`).join(', ')}).`
      : `Machine ${code} is in MAINTENANCE status.`;
  }
  return {
    machineId,
    machineCode: code,
    machineStatus: machine?.status ?? null,
    entryDate: date,
    inBreakdown,
    jobCards,
    message,
  };
}

export interface AreaBreakdownMachine {
  machineId: string;
  machineCode: string;
  machineName: string | null;
  jobCardNos: string[];
}

/**
 * Machines in a division / section / department that are under breakdown on
 * `entryDate` (same rule as getMachineBreakdownState: an open BREAKDOWN /
 * EMERGENCY job card reported on or before that day). Used by screens that
 * post production without a machine, such as Hand Packing Entry, to warn the
 * operator about machines down in the same area.
 */
export async function listMachinesUnderBreakdown(
  manager: EntityManager,
  companyId: string,
  area: { divisionId?: string | null; sectionId?: string | null; departmentId?: string | null },
  entryDate: string,
): Promise<AreaBreakdownMachine[]> {
  const date = String(entryDate || '').slice(0, 10) || todayLocal();
  const params: any[] = [companyId, date];
  const filters: string[] = [];
  const uuid = /^[0-9a-f-]{36}$/i;
  if (area.divisionId && uuid.test(area.divisionId)) { params.push(area.divisionId); filters.push(`m.division_id = $${params.length}`); }
  if (area.sectionId && uuid.test(area.sectionId)) { params.push(area.sectionId); filters.push(`m.section_id = $${params.length}`); }
  if (area.departmentId && uuid.test(area.departmentId)) { params.push(area.departmentId); filters.push(`m.department_id = $${params.length}`); }
  const rows: Array<any> = await manager.query(
    `SELECT m.id AS machine_id, m.machine_code, m.machine_name AS machine_name,
            ARRAY_AGG(jc.job_card_no ORDER BY jc.requested_at) AS job_card_nos
       FROM maintenance_job_cards jc
       JOIN machines m ON m.id = jc.machine_id
      WHERE jc.company_id = $1 AND jc.deleted_at IS NULL AND jc.is_active = true
        AND jc.maintenance_type IN (${sqlList(BREAKDOWN_MAINTENANCE_TYPES)})
        AND jc.current_status <> 'CANCELLED'
        AND jc.requested_at::date <= $2::date
        AND NOT (jc.current_status IN ('CLOSED', 'APPROVED') AND COALESCE(jc.closed_at, jc.approved_at) IS NULL)
        AND (COALESCE(jc.closed_at, jc.approved_at) IS NULL OR COALESCE(jc.closed_at, jc.approved_at)::date > $2::date)
        ${filters.length ? 'AND ' + filters.join(' AND ') : ''}
      GROUP BY m.id, m.machine_code, m.machine_name
      ORDER BY m.machine_code`,
    params,
  );
  return (rows || []).map((r) => ({
    machineId: r.machine_id,
    machineCode: r.machine_code,
    machineName: r.machine_name ?? null,
    jobCardNos: Array.isArray(r.job_card_nos) ? r.job_card_nos : [],
  }));
}
