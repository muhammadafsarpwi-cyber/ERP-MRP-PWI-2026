import dayjs from 'dayjs';
import apiService from '../../services/api';
import { JOB_CARD_BASE, label, rowsOf } from '../../pages/maintenance/jobCards.types';
import { isExternalTechnicianRow, jobCardTechnicianName } from '../../pages/maintenance/jobCardFrame';

export const divisions = { 'DIV-001-SPI': 'Spoke Division', 'DIV-002-CCD': 'Control Cable Division' } as const;
export type Division = keyof typeof divisions;
export type Filters = { from: string; to: string; division: Division | 'All' };

/** Unplanned work (CM) and planned work (PM). */
const CORRECTIVE = new Set(['BREAKDOWN', 'CORRECTIVE', 'EMERGENCY']);
const PREVENTIVE = new Set(['PREVENTIVE', 'INSPECTION']);
/** Technician has finished the repair (it may still await supervisor review). */
const REPAIRED = new Set(['COMPLETED', 'PENDING_VERIFICATION', 'VERIFIED', 'CLOSED', 'APPROVED']);
const REPORTED = ['OPEN', 'ASSIGNED'];
const STARTED = ['IN_PROGRESS', 'ON_HOLD', 'WAITING_FOR_PARTS', 'REJECTED'];
const REVIEW = ['PENDING_VERIFICATION'];
export const OPEN_STATUSES = [...REPORTED, ...STARTED, ...REVIEW];
const PRIORITY_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
const PAGE = 200;
const CAP = 4000;

export const fmt = (n: number, digits = 2) => n.toLocaleString('en-US', { maximumFractionDigits: digits });
export const datePKT = (date = new Date()) => date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' });
export const stamp = (date: Date) => date.toLocaleString('en-GB', {
  timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}) + ' PKT';
export const pkr = (n: number) => 'PKR ' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const ms = (v: unknown) => { if (!v) return null; const n = new Date(v as string).getTime(); return Number.isFinite(n) ? n : null; };
/** Start / end of a PKT calendar day as epoch milliseconds. */
const pktDay = (date: string, end = false) => dayjs(date + (end ? 'T23:59:59.999+05:00' : 'T00:00:00+05:00')).valueOf();

export function machineName(m: any): string {
  if (!m) return 'Unknown machine';
  return m.name || m.machineName || m.machineNumber || m.machineCode || m.machineId || 'Unknown machine';
}
export function machineCode(m: any): string {
  return m?.machineCode || m?.machineNumber || m?.machineId || '';
}

export type Snapshot = {
  filters: Filters;
  loaded: string;
  windowFrom: number;
  windowTo: number;
  cards: any[];
  open: any[];
  machines: any[];
  schedules: any[];
  failureNames: Map<string, string>;
  rootCauseNames: Map<string, string>;
  warnings: string[];
};

/** Reads every page of a job card list, up to CAP rows. */
async function allJobCards(params: Record<string, any>, signal: AbortSignal) {
  const rows: any[] = [];
  let truncated = false;
  for (let page = 1; !signal.aborted; page++) {
    const res: any = await apiService.get<any>(JOB_CARD_BASE, { ...params, page, limit: PAGE }, { signal });
    const batch = rowsOf(res);
    const total = num(res?.total ?? res?.data?.total);
    rows.push(...batch);
    if (batch.length < PAGE || (total && rows.length >= total)) break;
    if (rows.length >= CAP) { truncated = true; break; }
  }
  return { rows, truncated };
}

export async function loadMaintenance(filters: Filters, divisionId: string | undefined, scopeIds: string[], signal: AbortSignal): Promise<Snapshot> {
  const base = divisionId ? { divisionId } : {};
  const [range, open, machinesRes, schedulesRes, failureRes, rootRes] = await Promise.all([
    allJobCards({ ...base, dateFrom: filters.from, dateTo: filters.to }, signal),
    allJobCards({ ...base, statuses: OPEN_STATUSES.join(',') }, signal),
    // Machine master needs its own permission; without it the job card figures still load.
    apiService.get<any>('/machines', { ...base, limit: 1000 }, { signal }).catch(() => null),
    apiService.get<any>('/master-data/maintenance/pm/schedules', undefined, { signal }).catch(() => []),
    apiService.get<any>('/master-data/maintenance/categories/failure', undefined, { signal }).catch(() => []),
    apiService.get<any>('/master-data/maintenance/categories/root-cause', undefined, { signal }).catch(() => []),
  ]);
  const allowed = new Set(divisionId ? [divisionId] : scopeIds);
  const inScope = (m: any) => {
    const id = m?.divisionId ?? m?.division?.id;
    return !id || allowed.has(id);
  };
  const machines = rowsOf(machinesRes).filter((m: any) => m?.id && m.isActive !== false && inScope(m));
  const machineIds = new Set(machines.map((m: any) => m.id));
  const schedules = rowsOf(schedulesRes).filter((s: any) => s && (machineIds.has(s.machineId) || (s.machine && inScope(s.machine) && !!(s.machine.divisionId ?? s.machine.division?.id))));
  const names = (rows: any[]) => new Map<string, string>(rowsOf(rows).map((r: any) => [String(r.id), r.name || r.code || 'Unnamed']));
  const warnings: string[] = [];
  if (machinesRes == null) warnings.push('Machine list is unavailable for your account, so MTBF and Fleet Availability cannot be calculated.');
  if (range.truncated || open.truncated) warnings.push(`Only the first ${fmt(CAP, 0)} job cards were loaded. Narrow the date range for complete figures.`);
  const now = Date.now();
  return {
    filters,
    loaded: stamp(new Date()),
    windowFrom: pktDay(filters.from),
    windowTo: Math.min(now, pktDay(filters.to, true)),
    cards: range.rows.filter((c: any) => c.currentStatus !== 'CANCELLED'),
    open: open.rows,
    machines,
    schedules,
    failureNames: names(failureRes),
    rootCauseNames: names(rootRes),
    warnings,
  };
}

export const isCorrective = (c: any) => CORRECTIVE.has(String(c.maintenanceType || 'BREAKDOWN').toUpperCase());
export const isPreventive = (c: any) => PREVENTIVE.has(String(c.maintenanceType || '').toUpperCase());

/** Breakdown downtime of a card inside the dashboard window, in minutes. */
function downtimeMinutes(c: any, windowTo: number) {
  const start = ms(c.downtimeStart) ?? ms(c.requestedAt);
  const ended = ms(c.downtimeEnd) ?? (REPAIRED.has(c.currentStatus) ? ms(c.completedAt) : null);
  // Still-open breakdowns count until now (or the end of the window).
  const end = Math.min(ended ?? windowTo, windowTo);
  return start != null && end > start ? (end - start) / 60000 : 0;
}

/** Repair time of a finished breakdown (reported to repaired), in minutes. */
function repairMinutes(c: any) {
  const start = ms(c.downtimeStart) ?? ms(c.requestedAt);
  const end = ms(c.downtimeEnd) ?? ms(c.completedAt);
  if (c.downtimeMinutes != null && num(c.downtimeMinutes) > 0 && c.downtimeEnd) return num(c.downtimeMinutes);
  return start != null && end != null && end > start ? (end - start) / 60000 : null;
}

function partCost(p: any) {
  if (p.totalCost != null) return num(p.totalCost);
  return num(p.unitCost) * num(p.quantity ?? p.quantityConsumed);
}
function cardCost(c: any) {
  const parts = (Array.isArray(c.parts) ? c.parts : []).reduce((s: number, p: any) => s + partCost(p), 0);
  return {
    total: c.confirmedTotalCost != null ? num(c.confirmedTotalCost) : parts,
    parts: c.confirmedPartsCost != null ? num(c.confirmedPartsCost) : parts,
  };
}

export type MachineRow = { id: string; name: string; code: string; hours: number; count: number };
export type CategoryRow = { name: string; count: number; hours: number };
export type WorkloadRow = { key: string; name: string; external: boolean; assigned: number; completed: number; open: number; workHours: number };
export type PartRow = { key: string; name: string; code: string; unit: string; quantity: number; cost: number; cards: number };
export type PmRow = { id: string; machine: string; plan: string; date: string; status: 'Overdue' | 'Due Today' | 'Upcoming'; days: number };
export type QueueRow = { id: string; jobCardNo: string; machine: string; machineId?: string; priority: string; status: string; type: string; ageHours: number };

export type Summary = {
  mttr: number | null; repairs: number;
  mtbf: number | null; breakdowns: number;
  availability: number | null; downtimeHours: number; fleetHours: number; machineCount: number;
  open: { total: number; reported: number; started: number; review: number; critical: number };
  pm: { compliance: number | null; due: number; onTime: number; late: number; overdue: number };
  cost: { total: number; parts: number; cards: number };
  mix: { cm: number; pm: number; other: number; cmHours: number; pmHours: number };
  machines: MachineRow[];
  failures: CategoryRow[];
  rootCauses: CategoryRow[];
  workload: WorkloadRow[];
  parts: PartRow[];
  queue: QueueRow[];
  watchlist: PmRow[];
};

export function summarize(s: Snapshot): Summary {
  const fleetHours = s.machines.length * Math.max(0, s.windowTo - s.windowFrom) / 3_600_000;
  const cm = s.cards.filter(isCorrective);
  const pmCards = s.cards.filter(isPreventive);
  let downtimeMin = 0;
  const machines = new Map<string, MachineRow>();
  const failures = new Map<string, CategoryRow>();
  const roots = new Map<string, CategoryRow>();
  const repairs: number[] = [];
  for (const c of cm) {
    const minutes = downtimeMinutes(c, s.windowTo);
    downtimeMin += minutes;
    const id = c.machineId || c.machine?.id || 'unknown';
    const m = machines.get(id) ?? { id, name: machineName(c.machine), code: machineCode(c.machine), hours: 0, count: 0 };
    m.hours += minutes / 60; m.count += 1; machines.set(id, m);
    const add = (map: Map<string, CategoryRow>, name: string) => {
      const row = map.get(name) ?? { name, count: 0, hours: 0 };
      row.count += 1; row.hours += minutes / 60; map.set(name, row);
    };
    add(failures, (c.failureCategoryId && s.failureNames.get(c.failureCategoryId)) || c.failureCategory?.name || 'Not Categorised');
    add(roots, (c.rootCauseCategoryId && s.rootCauseNames.get(c.rootCauseCategoryId)) || c.rootCauseCategory?.name || 'Not Categorised');
    if (REPAIRED.has(c.currentStatus)) { const r = repairMinutes(c); if (r != null) repairs.push(r); }
  }
  const downtimeHours = downtimeMin / 60;
  const uptime = Math.max(0, fleetHours - downtimeHours);

  // Workload and costs over every job card in the window.
  const work = new Map<string, WorkloadRow>();
  const parts = new Map<string, PartRow>();
  let cost = 0; let partsCost = 0; let costed = 0;
  let cmHours = 0; let pmHours = 0;
  for (const c of s.cards) {
    const done = REPAIRED.has(c.currentStatus);
    const active = num(c.timeMetrics?.activeWorkMinutes) / 60;
    if (isCorrective(c)) cmHours += active; else if (isPreventive(c)) pmHours += active;
    const seen = new Set<string>();
    for (const t of Array.isArray(c.technicians) ? c.technicians : []) {
      const external = isExternalTechnicianRow(t);
      const name = jobCardTechnicianName(t);
      const key = external ? 'ext:' + name.toLowerCase() : String(t.technicianId || t.technician?.id || t.technicianUserId || name.toLowerCase());
      if (seen.has(key)) continue;
      seen.add(key);
      const row = work.get(key) ?? { key, name, external, assigned: 0, completed: 0, open: 0, workHours: 0 };
      row.assigned += 1; row[done ? 'completed' : 'open'] += 1; row.workHours += active;
      work.set(key, row);
    }
    const value = cardCost(c);
    if (value.total > 0) costed += 1;
    cost += value.total; partsCost += value.parts;
    for (const p of Array.isArray(c.parts) ? c.parts : []) {
      const unit = String(p.uom?.code || p.uomCode || 'Pcs').toUpperCase();
      const name = p.item?.name || p.item?.itemName || p.partName || 'Spare Part';
      const code = p.item?.itemCode || p.item?.code || p.partCode || '';
      // Units are never added together: the same part in another unit is its own row.
      const key = (p.itemId || code || name.toLowerCase()) + '|' + unit;
      const row = parts.get(key) ?? { key, name, code, unit, quantity: 0, cost: 0, cards: 0 };
      row.quantity += num(p.quantity ?? p.quantityConsumed); row.cost += partCost(p); row.cards += 1;
      parts.set(key, row);
    }
  }

  // Preventive maintenance compliance inside the window (scheduled up to today).
  const today = datePKT();
  const last = s.filters.to < today ? s.filters.to : today;
  let onTime = 0; let late = 0; let overdue = 0;
  for (const sc of s.schedules) {
    const date = String(sc.scheduledDate || '').slice(0, 10);
    const status = String(sc.status || '').toUpperCase();
    if (!date || date < s.filters.from || date > last || ['CANCELLED', 'SKIPPED'].includes(status)) continue;
    const doneOn = sc.completedAt ? datePKT(new Date(sc.completedAt)) : null;
    if (status === 'COMPLETED' || doneOn) { if (doneOn && doneOn > date) late += 1; else onTime += 1; }
    else if (date < today) overdue += 1;
  }
  const due = onTime + late + overdue;

  const watchlist: PmRow[] = s.schedules
    .filter(sc => !['COMPLETED', 'CANCELLED', 'SKIPPED'].includes(String(sc.status || '').toUpperCase()) && !sc.completedAt)
    .map(sc => {
      const date = String(sc.scheduledDate || '').slice(0, 10);
      const days = dayjs(date).diff(dayjs(today), 'day');
      return {
        id: sc.id, date, days,
        machine: machineName(sc.machine), plan: sc.pmPlan?.name || sc.pmPlan?.title || 'PM Plan',
        status: days < 0 ? 'Overdue' : days === 0 ? 'Due Today' : 'Upcoming',
      } as PmRow;
    })
    .filter(r => r.date && r.days <= 14)
    .sort((a, b) => a.days - b.days);

  const now = Date.now();
  const queue: QueueRow[] = s.open
    .map(c => ({
      id: c.id, jobCardNo: c.jobCardNo || '—', machine: machineName(c.machine), machineId: c.machineId || c.machine?.id,
      priority: String(c.priority || 'MEDIUM').toUpperCase(), status: c.currentStatus, type: label(c.maintenanceType),
      ageHours: Math.max(0, (now - (ms(c.requestedAt) ?? now)) / 3_600_000),
    }))
    .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || b.ageHours - a.ageHours);

  const byStatus = (list: string[]) => s.open.filter(c => list.includes(c.currentStatus)).length;
  const sortRows = <T extends { hours: number; count: number }>(rows: Iterable<T>) => [...rows].sort((a, b) => b.hours - a.hours || b.count - a.count);
  return {
    mttr: repairs.length ? repairs.reduce((a, b) => a + b, 0) / repairs.length / 60 : null,
    repairs: repairs.length,
    mtbf: cm.length && fleetHours > 0 ? uptime / cm.length : null,
    breakdowns: cm.length,
    availability: fleetHours > 0 ? uptime / fleetHours * 100 : null,
    downtimeHours, fleetHours, machineCount: s.machines.length,
    open: { total: s.open.length, reported: byStatus(REPORTED), started: byStatus(STARTED), review: byStatus(REVIEW),
      critical: s.open.filter(c => ['CRITICAL', 'HIGH'].includes(String(c.priority || '').toUpperCase())).length },
    pm: { compliance: due ? onTime / due * 100 : null, due, onTime, late, overdue },
    cost: { total: cost, parts: partsCost, cards: costed },
    mix: { cm: cm.length, pm: pmCards.length, other: s.cards.length - cm.length - pmCards.length, cmHours, pmHours },
    machines: sortRows(machines.values()).slice(0, 8),
    failures: sortRows(failures.values()),
    rootCauses: sortRows(roots.values()),
    workload: [...work.values()].sort((a, b) => b.assigned - a.assigned || b.completed - a.completed).slice(0, 12),
    parts: [...parts.values()].sort((a, b) => b.cost - a.cost || b.quantity - a.quantity).slice(0, 10),
    queue,
    watchlist,
  };
}
