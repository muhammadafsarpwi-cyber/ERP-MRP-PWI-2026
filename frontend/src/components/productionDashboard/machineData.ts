import { pages, pct, ratio, datePKT, type Summary, type Bucket, type Line, type Snapshot } from './model';
import { STANDARD_SHIFT_HOURS } from '../../pages/production/entries/dailyProductionReport';

export interface MachineProps {
  stage: Bucket;
  snapshot: Snapshot;
  slots: Line[];
}

export function machineData({ stage, snapshot, slots }: MachineProps) {
  const matches = (r: { division: string; stage: string }) =>
    r.division === stage.division && r.stage.trim().toLowerCase() === stage.stage.trim().toLowerCase();
  const machines = new Map<string, { id: string; name?: string; logs: Line[]; scrap: number; code: string; actual: number; target: number; shared: boolean }>();
  const byCode = new Map<string, string>();
  for (const machine of snapshot.roster.filter(matches)) {
    const code = machine.code || machine.id;
    machines.set(machine.id, { id: machine.id, name: machine.name, logs: [], scrap: 0, code, actual: 0, target: 0, shared: false });
    byCode.set(code.trim().toUpperCase(), machine.id);
  }

  // The consolidated slot carries the authoritative target, but its first batch
  // cannot identify every machine that contributed to a shared department plan.
  const plans = new Map(slots.filter(s => matches(s) && s.unit === stage.unit)
    .map(s => [s.slot, { target: s.target, contributors: new Set<string>() }]));
  for (const row of snapshot.lines) {
    const plan = plans.get(row.slot);
    if (!plan || !matches(row)) continue;
    const grossToPieces = row.unit === 'GRS' && stage.unit === 'PCS';
    if (row.unit !== stage.unit && !grossToPieces) continue;
    const id = byCode.get(row.machine.trim().toUpperCase()) || row.machineKey || 'department';
    const machine = machines.get(id) ?? {
      id, name: row.machineName, logs: [], scrap: 0, code: id === 'department' ? 'Department' : row.machine, actual: 0, target: 0, shared: false,
    };
    machine.logs.push(row);
    machine.scrap += row.scrap * (grossToPieces ? 144 : 1);
    machine.actual += row.actual * (grossToPieces ? 144 : 1);
    machines.set(id, machine);
    plan.contributors.add(id);
  }
  let sharedTarget = 0;
  for (const { target, contributors } of plans.values()) {
    if (!target) continue;
    if (contributors.size > 1) sharedTarget += target;
    for (const id of contributors) {
      const machine = machines.get(id)!;
      if (contributors.size > 1) machine.shared = true;
      else machine.target += target;
    }
  }
  const rows = Array.from(machines.values())
    .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }))
    .map(m => ({
      ...m, unit: stage.unit, target: m.target || null,
      completion: m.shared ? 'Shared' : pct(ratio(m.actual, m.target)),
    }));
  return { rows, sharedTarget };
}


type Output = ReturnType<typeof machineData>['rows'][number];
export type MachineCardData = {
  id: string; code: string; name?: string; outputs: Output[]; logs: Line[];
};
export const departmentKey = (row: Pick<Line, 'division' | 'stage'>) =>
  row.division + '|' + row.stage.trim().toLowerCase();

export function machineGroups(snapshot: Snapshot, summary: Summary) {
  const groups = new Map<string, { stage: Bucket; machines: Map<string, MachineCardData> }>();
  const visited = new Set<string>();
  for (const stage of summary.stages) {
    const key = departmentKey(stage);
    if (visited.has(key + '|' + stage.unit)) continue;
    visited.add(key + '|' + stage.unit);
    const group = groups.get(key) ?? { stage, machines: new Map<string, MachineCardData>() };
    groups.set(key, group);
    for (const row of machineData({ stage, snapshot, slots: summary.slots }).rows) {
      const machine = group.machines.get(row.id) ?? {
        id: row.id, code: row.code, name: row.name, outputs: [] as Output[], logs: [] as Line[],
      };
      if (row.logs.length) {
        machine.outputs.push(row);
        machine.logs.push(...row.logs);
      }
      group.machines.set(row.id, machine);
    }
  }
  // A saved all-downtime shift can have no output line and no active roster row.
  for (const time of snapshot.machineTimes) {
    const key = departmentKey(time);
    const id = time.source.machineId || (time.machine === 'Unassigned' ? 'department' : time.division + time.machine);
    let group = groups.get(key);
    if (!group) {
      group = { stage: { division: time.division, stage: time.stage, key, unit: '', days: new Set(),
        actual: 0, target: 0, scrap: 0 }, machines: new Map() };
      groups.set(key, group);
    }
    if (group.machines.has(id)) continue;
    if (!time.source.machineId && Array.from(group.machines.values()).some(m =>
      m.code.trim().toUpperCase() === time.machine.trim().toUpperCase())) continue;
    group.machines.set(id, { id, code: id === 'department' ? 'Department' : time.machine,
      name: time.source.machine?.name, outputs: [], logs: [] });
  }
  for (const group of groups.values()) {
    for (const machine of group.machines.values()) machine.logs.sort((a, b) => b.date.localeCompare(a.date));
  }
  const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  return Array.from(groups, ([key, { stage, machines }]) => ({
    key, stage, machines: Array.from(machines.values()).sort((a, b) => order.compare(a.code, b.code)),
  }));
}

export function shiftStats(logs: Pick<Line, 'entryId' | 'shiftKey' | 'overtime' | 'operator' | 'running' | 'downtime'>[],
  planned: ReadonlyMap<string, number>) {
  const entries = new Map(logs.map(line => [line.entryId, line]));
  const shifts = new Map<string, number>();
  const operators = new Set<string>();
  let running = 0, downtime = 0, runningCount = 0, downtimeCount = 0;
  for (const line of entries.values()) {
    // Multiple batch rows can repeat the same shift overtime.
    shifts.set(line.shiftKey, Math.max(shifts.get(line.shiftKey) ?? 0, line.overtime));
    if (line.operator !== '—') operators.add(line.operator.trim());
    if (line.running != null) { running += line.running; runningCount++; }
    if (line.downtime != null) { downtime += line.downtime; downtimeCount++; }
  }
  const scheduled = Array.from(shifts).reduce((total, [key, ot]) => total + (planned.get(key) ?? STANDARD_SHIFT_HOURS) + ot, 0);
  const overtime = Array.from(shifts.values()).reduce((sum, value) => sum + value, 0);
  return { scheduled, overtime,
    downtimePercent: downtimeCount === entries.size ? ratio(downtime, scheduled) : null,
    runningFraction: runningCount === entries.size && scheduled > 0 && running <= scheduled ? running / scheduled : null,
    running: runningCount ? running : null, downtime: downtimeCount ? downtime : null,
    partial: (runningCount > 0 && runningCount < entries.size) || (downtimeCount > 0 && downtimeCount < entries.size),
    operators: Array.from(operators), count: entries.size };
}

type Job = {
  id: string; machineId: string; jobCardNo: string; currentStatus: string;
  requestedAt?: string; createdAt?: string; downtimeStart?: string; downtimeEnd?: string;
  completedAt?: string; closedAt?: string; approvedAt?: string; verifiedAt?: string;
  cancelledAt?: string; reopenedAt?: string; complaint?: string; remarks?: string; description?: string;
};
export type JobWindow = { from: string; to: string; number: string; note: string };
export type JobIndex = Map<string, JobWindow[]>;
type Issue = {
  id: string; status: string; issueDate: string; machineId?: string; referenceDocument?: string; divisionId?: string;
  lines?: { toolTrackingEligible?: boolean; itemType?: string; itemTypeName?: string; categoryName?: string }[];
};
export type Counts = Map<string, number>;
function increment(counts: Counts, key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function jobDate(value?: string) {
  const date = new Date(value || '');
  return Number.isFinite(date.getTime()) ? datePKT(date) : '';
}

export async function jobWindows({ filters, codes }: Snapshot, signal: AbortSignal) {
  const index: JobIndex = new Map();
  // dateFrom filters request dates, which would exclude ongoing work raised before this period.
  const divisionId = Array.from(codes).find(([, code]) => code === filters.division)?.[0];
  const params = { divisionId, dateTo: filters.to, limit: 100 };
  const jobs = await pages<Job>('/master-data/maintenance/job-cards', params, signal, true);
  for (const job of jobs) {
    if (!job.machineId || job.currentStatus === 'CANCELLED' || job.cancelledAt) continue;
    // A machine can be waiting for a technician before work starts.
    const raised = jobDate(job.requestedAt || job.createdAt || job.downtimeStart);
    if (!raised) throw new Error('Incomplete job card');
    const closed = jobDate(job.closedAt || job.approvedAt || job.downtimeEnd || job.completedAt || job.verifiedAt);
    const reopened = jobDate(job.reopenedAt);
    const terminal = ['COMPLETED', 'PENDING_VERIFICATION', 'VERIFIED', 'CLOSED', 'APPROVED'].includes(job.currentStatus);
    const add = (from: string, to: string) => {
      if (from > filters.to || to < filters.from || to < from) return;
      const list = index.get(job.machineId) ?? [];
      const notes = [job.complaint, job.remarks, job.description].map(v => String(v ?? '').trim()).filter(Boolean);
      list.push({ from, to, number: job.jobCardNo || job.id, note: [...new Set(notes)].join(' · ') });
      index.set(job.machineId, list);
    };
    add(raised, closed || (terminal ? raised : filters.to));
    if (reopened && closed && reopened > closed && !terminal) add(reopened, filters.to);
  }
  return index;
}

export async function issueCounts(snapshot: Snapshot, signal: AbortSignal) {
  const counts: Counts = new Map();
  const issues = await pages<Issue>('/store/issues', {
    status: 'POSTED', limit: 500,
    issueDateFrom: snapshot.filters.from, issueDateTo: snapshot.filters.to,
  }, signal, true);
  // Keep the local check for deployments that still ignore the new filters.
  for (const issue of issues) {
    if (issue.status !== 'POSTED') continue;
    const date = issue.issueDate?.slice(0, 10);
    if (!date || date < snapshot.filters.from || date > snapshot.filters.to) continue;
    const code = issue.referenceDocument?.match(/^Machine:\s*(.+?)(?:\s+[—–-]\s+|$)/i)?.[1].trim().toUpperCase();
    if (!issue.machineId && !code) continue;
    const division = snapshot.codes.get(issue.divisionId || '');
    if (division && snapshot.filters.division !== 'All' && division !== snapshot.filters.division) continue;
    const key = issue.machineId || (division || '') + '|' + code;
    // Missing line metadata makes this machine's count unknown, even if other notes matched.
    if (!issue.lines?.length) { counts.set(key, NaN); continue; }
    if (issue.lines.some(l => l.toolTrackingEligible ||
      /\b(tool(?:s|ing)?|spares?)\b/i.test([l.itemType, l.itemTypeName, l.categoryName].join(' ').replace(/_/g, ' ')))) {
      increment(counts, key);
    }
  }
  return counts;
}
