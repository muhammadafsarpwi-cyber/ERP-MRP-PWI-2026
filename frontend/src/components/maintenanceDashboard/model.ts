import dayjs from 'dayjs';
import apiService from '../../services/api';
import { JOB_CARD_BASE, label, rowsOf } from '../../pages/maintenance/jobCards.types';
import { isExternalTechnicianRow, jobCardTechnicianName } from '../../pages/maintenance/jobCardFrame';
import { mergeSpans, plannedHours, planOf, planText, type ShiftPlans } from '../../pages/maintenance/machineShiftPlan';
import { getCurrentFiscalYearInfo, getFiscalQuarterInfo } from '../../utils/fiscalYear';

export const divisions = { 'DIV-001-SPI': 'Spoke Division', 'DIV-002-CCD': 'Control Cable Division' } as const;
export type Division = keyof typeof divisions;
export const PERIODS = ['This Month', 'Last Month', 'This Quarter', 'This Year', 'All Records', 'Custom'] as const;
export type Period = typeof PERIODS[number];
/** `from` is empty for All Records (no lower date limit). */
export type Filters = { period: Period; from: string; to: string; division: Division | 'All' };

/** Unplanned work (CM) and planned work (PM). */
const CORRECTIVE = new Set(['BREAKDOWN', 'CORRECTIVE', 'EMERGENCY']);
const PREVENTIVE = new Set(['PREVENTIVE', 'INSPECTION']);
/** The repair is finished (closed directly, completed, or awaiting / past supervisor review). */
const REPAIRED = new Set(['COMPLETED', 'PENDING_VERIFICATION', 'VERIFIED', 'CLOSED', 'APPROVED']);
const REPORTED = ['OPEN', 'ASSIGNED'];
const STARTED = ['IN_PROGRESS', 'ON_HOLD', 'WAITING_FOR_PARTS', 'REJECTED'];
const REVIEW = ['PENDING_VERIFICATION'];
export const OPEN_STATUSES = [...REPORTED, ...STARTED, ...REVIEW];
const PRIORITY_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
const PAGE = 200;
const CAP = 4000;
/** The monthly trend always shows at least this many months, ending with the period's last month. */
const TREND_MONTHS = 6;
const MAX_TREND_MONTHS = 24;

export const fmt = (n: number, digits = 2) => n.toLocaleString('en-US', { maximumFractionDigits: digits });
export const datePKT = (date = new Date()) => date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' });
export const stamp = (date: Date) => date.toLocaleString('en-GB', {
  timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}) + ' PKT';
export const pkr = (n: number) => 'PKR ' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
export const showDate = (iso?: string | null) => (iso ? dayjs(iso).format('DD/MM/YYYY') : '—');
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const ms = (v: unknown) => { if (!v) return null; const n = new Date(v as string).getTime(); return Number.isFinite(n) ? n : null; };
/** Start / end of a PKT calendar day as epoch milliseconds. */
const pktDay = (date: string, end = false) => dayjs(date + (end ? 'T23:59:59.999+05:00' : 'T00:00:00+05:00')).valueOf();
const HOUR = 3_600_000;

/** Machine codes in natural order: SPK-2 before SPK-10. */
export const naturalCompare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

/** Date range of a preset period (fiscal quarter and year run July to June). */
export function periodRange(period: Period, today = datePKT()): { from: string; to: string } {
  const d = dayjs(today);
  switch (period) {
    case 'Last Month': {
      const m = d.subtract(1, 'month');
      return { from: m.startOf('month').format('YYYY-MM-DD'), to: m.endOf('month').format('YYYY-MM-DD') };
    }
    case 'This Quarter': {
      const q = getFiscalQuarterInfo(d.toDate());
      return { from: q.startDate, to: q.endDate };
    }
    case 'This Year': {
      const y = getCurrentFiscalYearInfo(d.toDate());
      return { from: y.startDate, to: y.endDate };
    }
    case 'All Records':
      return { from: '', to: today };
    default:
      return { from: d.startOf('month').format('YYYY-MM-DD'), to: d.endOf('month').format('YYYY-MM-DD') };
  }
}

export function machineName(m: any): string {
  if (!m) return 'Unknown machine';
  return m.name || m.machineName || m.machineNumber || m.machineCode || m.machineId || 'Unknown machine';
}
export function machineCode(m: any): string {
  return m?.machineCode || m?.machineNumber || m?.machineId || '';
}
export function machineDepartment(m: any): string {
  return m?.department?.name || m?.departmentName || m?.section?.name || 'Unassigned';
}

export type Snapshot = {
  filters: Filters;
  /** First and last PKT date the figures cover. */
  from: string;
  to: string;
  loaded: string;
  windowFrom: number;
  windowTo: number;
  trendFrom: number;
  /** Job cards reported inside the period. */
  cards: any[];
  /** Job cards reported inside the trend window (includes the period). */
  trendCards: any[];
  open: any[];
  machines: any[];
  machinesAvailable: boolean;
  /** Planned daily schedule of each machine, from its active Machine Targets. Null until loaded: every machine then uses the 8 h default. */
  plans: ShiftPlans | null;
  schedules: any[];
  failureNames: Map<string, string>;
  rootCauseNames: Map<string, string>;
  warnings: string[];
};

/** Rows of a list response; anything that is not a list counts as empty. */
const listOf = (res: any): any[] => { const rows = rowsOf(res); return Array.isArray(rows) ? rows : []; };

/** Retries once when the server was unreachable or failed (5xx). Refusals such as 403 are final. */
async function withRetry<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try { return await run(); } catch (err: any) {
    const status = Number(err?.response?.status) || 0;
    if (signal.aborted || (status && status < 500)) throw err;
    await new Promise(resolve => { setTimeout(resolve, 1500); });
    if (signal.aborted) throw err;
    return run();
  }
}

/** Reads every page of a job card list, up to CAP rows. */
export async function allJobCards(params: Record<string, any>, signal?: AbortSignal) {
  const rows: any[] = [];
  let truncated = false;
  for (let page = 1; !signal?.aborted; page++) {
    const res: any = await apiService.get<any>(JOB_CARD_BASE, { ...params, page, limit: PAGE }, { signal });
    const batch = listOf(res);
    const total = num(res?.total ?? res?.data?.total);
    rows.push(...batch);
    if (batch.length < PAGE || (total && rows.length >= total)) break;
    if (rows.length >= CAP) { truncated = true; break; }
  }
  return { rows, truncated };
}

const reportedDate = (c: any) => (c.requestedAt ? datePKT(new Date(c.requestedAt)) : '');

/**
 * Job cards are the only data the dashboard cannot do without. Machines, PM schedules and categories each need
 * their own permission, so any of them may be refused without stopping the rest. Machine Targets are slow to
 * read and are loaded separately, after this.
 */
export async function loadMaintenance(filters: Filters, divisionId: string | undefined, scopeIds: string[], signal: AbortSignal): Promise<Snapshot> {
  const base = divisionId ? { divisionId } : {};
  const today = datePKT();
  const to = filters.to || today;
  // Load enough months for the trend even when the period is a single month.
  const trendStart = dayjs(to).startOf('month').subtract(TREND_MONTHS - 1, 'month').format('YYYY-MM-DD');
  const loadFrom = filters.from && filters.from < trendStart ? filters.from : filters.from ? trendStart : '';
  const [rangeRes, openRes, machinesRes, schedulesRes, failureRes, rootRes] = await Promise.allSettled([
    withRetry(() => allJobCards({ ...base, ...(loadFrom ? { dateFrom: loadFrom } : {}), dateTo: to }, signal), signal),
    withRetry(() => allJobCards({ ...base, statuses: OPEN_STATUSES.join(',') }, signal), signal),
    apiService.get<any>('/machines', { ...base, limit: 1000 }, { signal }),
    apiService.get<any>('/master-data/maintenance/pm/schedules', undefined, { signal }),
    apiService.get<any>('/master-data/maintenance/categories/failure', undefined, { signal }),
    apiService.get<any>('/master-data/maintenance/categories/root-cause', undefined, { signal }),
  ]);
  if (rangeRes.status === 'rejected') throw rangeRes.reason;
  const range = rangeRes.value;
  // Without the open list, fall back to the open cards among those already loaded.
  const open = openRes.status === 'fulfilled' ? openRes.value
    : { rows: range.rows.filter((c: any) => OPEN_STATUSES.includes(c.currentStatus)), truncated: false };
  const optional = (r: PromiseSettledResult<any>) => (r.status === 'fulfilled' ? listOf(r.value) : []);
  const machinesAvailable = machinesRes.status === 'fulfilled';
  const allowed = new Set(divisionId ? [divisionId] : scopeIds);
  const inScope = (m: any) => {
    const id = m?.divisionId ?? m?.division?.id;
    return !id || allowed.has(id);
  };
  const machines = optional(machinesRes).filter((m: any) => m?.id && m.isActive !== false && inScope(m));
  const machineIds = new Set(machines.map((m: any) => m.id));
  const schedules = optional(schedulesRes).filter((s: any) => s && (machineIds.has(s.machineId) || (s.machine && inScope(s.machine) && !!(s.machine.divisionId ?? s.machine.division?.id))));
  const names = (res: PromiseSettledResult<any>) => new Map<string, string>(optional(res).map((r: any) => [String(r.id), r.name || r.code || 'Unnamed']));
  const trendCards = range.rows.filter((c: any) => c.currentStatus !== 'CANCELLED');
  // All Records starts at the first job card on file.
  const earliest = trendCards.reduce((min: string, c: any) => { const d = reportedDate(c); return d && (!min || d < min) ? d : min; }, '');
  const from = filters.from || earliest || dayjs(today).startOf('month').format('YYYY-MM-DD');
  const cards = trendCards.filter((c: any) => { const d = reportedDate(c); return !d || d >= from; });
  const warnings: string[] = [];
  if (openRes.status === 'rejected') warnings.push('The full list of open job cards could not be loaded. Only open cards reported in the loaded period are shown.');
  if (!machinesAvailable) warnings.push('The machine list could not be loaded, so MTBF and Fleet Availability cannot be calculated.');
  if (range.truncated || open.truncated) warnings.push(`Only the first ${fmt(CAP, 0)} job cards were loaded. Narrow the date range for complete figures.`);
  const now = Date.now();
  const trendFirst = dayjs(to).startOf('month').subtract(MAX_TREND_MONTHS - 1, 'month').format('YYYY-MM-DD');
  const trendFrom = [from < trendStart ? from : trendStart, trendFirst].sort().reverse()[0];
  return {
    filters, from, to,
    loaded: stamp(new Date()),
    windowFrom: pktDay(from),
    windowTo: Math.min(now, pktDay(to, true)),
    trendFrom: pktDay(trendFrom),
    cards,
    trendCards,
    open: open.rows,
    machines,
    machinesAvailable,
    plans: null,
    schedules,
    failureNames: names(failureRes),
    rootCauseNames: names(rootRes),
    warnings,
  };
}

export const isCorrective = (c: any) => CORRECTIVE.has(String(c.maintenanceType || 'BREAKDOWN').toUpperCase());
export const isPreventive = (c: any) => PREVENTIVE.has(String(c.maintenanceType || '').toUpperCase());
export const isRepaired = (c: any) => REPAIRED.has(String(c.currentStatus || '').toUpperCase());

const breakdownStart = (c: any) => ms(c.downtimeStart) ?? ms(c.requestedAt) ?? ms(c.startedAt);
/** When the machine was back: downtime end, completion, or — for cards closed directly — closure / approval. */
export const repairEnd = (c: any) =>
  ms(c.downtimeEnd) ?? ms(c.completedAt) ?? ms(c.closedAt) ?? ms(c.approvedAt) ?? ms(c.verifiedAt);

/** The part of a card's breakdown that falls inside [from, to]. Open breakdowns run until `to`. */
function downtimeSpan(c: any, from: number, to: number): [number, number] | null {
  const start = breakdownStart(c);
  if (start == null) return null;
  const end = isRepaired(c) ? repairEnd(c) ?? start : to;
  const a = Math.max(start, from);
  const b = Math.min(end, to);
  return b > a ? [a, b] : null;
}
/** Breakdown downtime of a card inside [from, to], in clock minutes. */
export function downtimeIn(c: any, from: number, to: number) {
  const span = downtimeSpan(c, from, to);
  return span ? (span[1] - span[0]) / 60000 : 0;
}

const machineIdOf = (c: any): string => c.machineId || c.machine?.id || 'unknown';

/** Planned hours each machine lost to breakdowns inside [from, to]. Overlapping job cards count once. */
function lostByMachine(s: Snapshot, cards: any[], from: number, to: number) {
  const spans = new Map<string, [number, number][]>();
  for (const c of cards) {
    const span = isCorrective(c) ? downtimeSpan(c, from, to) : null;
    if (!span) continue;
    const id = machineIdOf(c);
    const list = spans.get(id);
    if (list) list.push(span); else spans.set(id, [span]);
  }
  return new Map([...spans].map(([id, list]) => [id,
    mergeSpans(list).reduce((sum, [a, b]) => sum + plannedHours(planOf(s.plans, id), a, b), 0)]));
}

/** Planned and lost hours of the active machines inside [from, to]. */
function fleetTime(s: Snapshot, cards: any[], from: number, to: number) {
  const lost = lostByMachine(s, cards, from, to);
  const total = { hours: 0, lost: 0 };
  if (s.machinesAvailable) for (const m of s.machines) {
    total.hours += plannedHours(planOf(s.plans, m.id), from, to);
    total.lost += lost.get(m.id) ?? 0;
  }
  return total;
}

/** Repair time of a finished breakdown, reported to repaired, in minutes. */
export function repairMinutes(c: any) {
  if (!isRepaired(c)) return null;
  if (c.downtimeEnd && num(c.downtimeMinutes) > 0) return num(c.downtimeMinutes);
  const start = breakdownStart(c);
  const end = repairEnd(c);
  return start != null && end != null && end > start ? (end - start) / 60000 : null;
}

export function partCost(p: any) {
  if (p.totalCost != null) return num(p.totalCost);
  return num(p.unitCost) * num(p.quantity ?? p.quantityConsumed);
}
export function cardCost(c: any) {
  const parts = (Array.isArray(c.parts) ? c.parts : []).reduce((s: number, p: any) => s + partCost(p), 0);
  return {
    total: c.confirmedTotalCost != null ? num(c.confirmedTotalCost) : parts,
    parts: c.confirmedPartsCost != null ? num(c.confirmedPartsCost) : parts,
  };
}
export const partUnit = (p: any) => String(p.uom?.code || p.uomCode || 'Pcs').toUpperCase();
export const partName = (p: any) => p.item?.name || p.item?.itemName || p.partName || 'Spare Part';
export const partCode = (p: any) => p.item?.itemCode || p.item?.code || p.partCode || '';

export type MachineRow = { id: string; name: string; code: string; hours: number; count: number };
export type CategoryRow = { name: string; count: number; hours: number };
export type WorkloadRow = { key: string; name: string; external: boolean; assigned: number; completed: number; open: number; workHours: number };
export type PartRow = { key: string; name: string; code: string; unit: string; quantity: number; cost: number; cards: number };
export type PmRow = { id: string; machine: string; machineId?: string; plan: string; date: string; status: 'Overdue' | 'Due Today' | 'Upcoming'; days: number };
export type QueueRow = { id: string; jobCardNo: string; machine: string; machineId?: string; priority: string; status: string; type: string; ageHours: number };
export type TrendRow = {
  key: string; month: string; breakdowns: number; repairs: number;
  mttr: number | null; mtbf: number | null; availability: number | null; downtime: number; lost: number;
};
/** One row of the reliability matrix: a machine, or a department roll-up when `machines` is set. */
export type ReliabilityRow = {
  key: string; machineId?: string; code: string; name: string; department: string;
  breakdowns: number;
  /** Breakdown downtime in clock hours. */
  downtime: number;
  /** Planned hours lost to breakdowns, out of `hours` planned in the period. */
  lost: number;
  repairs: number; repairHours: number; hours: number; partsCost: number;
  /** Planned daily schedule, e.g. "Plan: 8h/day · Shift A". */
  plan?: string;
  mttr: number | null; mtbf: number | null; availability: number | null; machines?: number;
};

export type Summary = {
  mttr: number | null; repairs: number;
  mtbf: number | null; breakdowns: number;
  availability: number | null;
  /** Planned hours of the active machines, and how many of them breakdowns took. */
  fleetHours: number; lostHours: number;
  /** Average planned hours per machine per day. */
  dailyHours: number; machineCount: number;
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
  trend: TrendRow[];
  reliability: ReliabilityRow[];
  departments: ReliabilityRow[];
};

const ratios = (r: { breakdowns: number; lost: number; repairs: number; repairHours: number; hours: number }) => {
  const uptime = Math.max(0, r.hours - r.lost);
  return {
    mttr: r.repairs ? r.repairHours / r.repairs : null,
    mtbf: r.breakdowns && r.hours > 0 ? uptime / r.breakdowns : null,
    availability: r.hours > 0 ? uptime / r.hours * 100 : null,
  };
};

function monthlyTrend(s: Snapshot): TrendRow[] {
  const cm = s.trendCards.filter(isCorrective);
  const rows: TrendRow[] = [];
  for (let m = dayjs(s.trendFrom).startOf('month'); m.valueOf() <= s.windowTo; m = m.add(1, 'month')) {
    const from = Math.max(pktDay(m.format('YYYY-MM-DD')), s.trendFrom);
    const to = Math.min(pktDay(m.endOf('month').format('YYYY-MM-DD'), true), s.windowTo);
    if (to <= from) continue;
    const { hours, lost } = fleetTime(s, cm, from, to);
    let downtime = 0; let breakdowns = 0; let repairs = 0; let repairHours = 0;
    for (const c of cm) {
      downtime += downtimeIn(c, from, to) / 60;
      const reported = ms(c.requestedAt);
      if (reported != null && reported >= from && reported <= to) breakdowns += 1;
      const end = repairEnd(c);
      const r = repairMinutes(c);
      if (r != null && end != null && end >= from && end <= to) { repairs += 1; repairHours += r / 60; }
    }
    rows.push({ key: m.format('YYYY-MM'), month: m.format('MMM YY'), breakdowns, repairs, downtime, lost,
      ...ratios({ breakdowns, lost, repairs, repairHours, hours }) });
  }
  return rows;
}

function reliability(s: Snapshot): { machines: ReliabilityRow[]; departments: ReliabilityRow[] } {
  const lost = lostByMachine(s, s.cards, s.windowFrom, s.windowTo);
  const rows = new Map<string, ReliabilityRow>();
  const row = (id: string, m: any, fleet: boolean) => {
    let r = rows.get(id);
    if (!r) {
      r = { key: id, machineId: id === 'unknown' ? undefined : id, code: machineCode(m), name: machineName(m), department: machineDepartment(m),
        plan: s.plans && id !== 'unknown' ? planText(planOf(s.plans, id)) : undefined,
        breakdowns: 0, downtime: 0, lost: fleet ? lost.get(id) ?? 0 : 0, repairs: 0, repairHours: 0,
        hours: fleet ? plannedHours(planOf(s.plans, id), s.windowFrom, s.windowTo) : 0, partsCost: 0, mttr: null, mtbf: null, availability: null };
      rows.set(id, r);
    }
    return r;
  };
  for (const m of s.machines) row(m.id, m, true);
  for (const c of s.cards) {
    const id = machineIdOf(c);
    const r = row(id, c.machine, false);
    if (r.department === 'Unassigned' && c.machine) r.department = machineDepartment(c.machine);
    r.partsCost += cardCost(c).parts;
    if (!isCorrective(c)) continue;
    r.breakdowns += 1;
    r.downtime += downtimeIn(c, s.windowFrom, s.windowTo) / 60;
    const rep = repairMinutes(c);
    if (rep != null) { r.repairs += 1; r.repairHours += rep / 60; }
  }
  const machines = [...rows.values()].map(r => ({ ...r, ...ratios(r) }))
    .sort((a, b) => naturalCompare(a.code || a.name, b.code || b.name));
  const depts = new Map<string, ReliabilityRow>();
  for (const r of machines) {
    const d = depts.get(r.department) ?? { key: 'dept:' + r.department, code: '', name: r.department, department: r.department,
      breakdowns: 0, downtime: 0, lost: 0, repairs: 0, repairHours: 0, hours: 0, partsCost: 0, mttr: null, mtbf: null, availability: null, machines: 0 };
    d.breakdowns += r.breakdowns; d.downtime += r.downtime; d.lost += r.lost; d.repairs += r.repairs; d.repairHours += r.repairHours;
    d.hours += r.hours; d.partsCost += r.partsCost; d.machines = (d.machines ?? 0) + 1;
    depts.set(r.department, d);
  }
  return {
    machines,
    departments: [...depts.values()].map(d => ({ ...d, ...ratios(d) })).sort((a, b) => naturalCompare(a.name, b.name)),
  };
}

export function summarize(s: Snapshot): Summary {
  const time = fleetTime(s, s.cards, s.windowFrom, s.windowTo);
  const cm = s.cards.filter(isCorrective);
  const pmCards = s.cards.filter(isPreventive);
  const machines = new Map<string, MachineRow>();
  const failures = new Map<string, CategoryRow>();
  const roots = new Map<string, CategoryRow>();
  let repairs = 0; let repairHours = 0;
  for (const c of cm) {
    const hours = downtimeIn(c, s.windowFrom, s.windowTo) / 60;
    const id = machineIdOf(c);
    const m = machines.get(id) ?? { id, name: machineName(c.machine), code: machineCode(c.machine), hours: 0, count: 0 };
    m.hours += hours; m.count += 1; machines.set(id, m);
    const add = (map: Map<string, CategoryRow>, name: string) => {
      const row = map.get(name) ?? { name, count: 0, hours: 0 };
      row.count += 1; row.hours += hours; map.set(name, row);
    };
    add(failures, (c.failureCategoryId && s.failureNames.get(c.failureCategoryId)) || c.failureCategory?.name || 'Not Categorised');
    add(roots, (c.rootCauseCategoryId && s.rootCauseNames.get(c.rootCauseCategoryId)) || c.rootCauseCategory?.name || 'Not Categorised');
    const r = repairMinutes(c);
    if (r != null) { repairs += 1; repairHours += r / 60; }
  }
  const fleet = ratios({ breakdowns: cm.length, lost: time.lost, repairs, repairHours, hours: time.hours });

  // Workload and costs over every job card in the period.
  const work = new Map<string, WorkloadRow>();
  const parts = new Map<string, PartRow>();
  let cost = 0; let partsCost = 0; let costed = 0;
  let cmHours = 0; let pmHours = 0;
  for (const c of s.cards) {
    const done = isRepaired(c);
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
      const unit = partUnit(p);
      const name = partName(p);
      const code = partCode(p);
      // Units are never added together: the same part in another unit is its own row.
      const key = (p.itemId || code || name.toLowerCase()) + '|' + unit;
      const row = parts.get(key) ?? { key, name, code, unit, quantity: 0, cost: 0, cards: 0 };
      row.quantity += num(p.quantity ?? p.quantityConsumed); row.cost += partCost(p); row.cards += 1;
      parts.set(key, row);
    }
  }

  // Preventive maintenance compliance inside the period (scheduled up to today).
  const today = datePKT();
  const last = s.to < today ? s.to : today;
  let onTime = 0; let late = 0; let overdue = 0;
  for (const sc of s.schedules) {
    const date = String(sc.scheduledDate || '').slice(0, 10);
    const status = String(sc.status || '').toUpperCase();
    if (!date || date < s.from || date > last || ['CANCELLED', 'SKIPPED'].includes(status)) continue;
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
        id: sc.id, date, days, machineId: sc.machineId || sc.machine?.id,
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
      ageHours: Math.max(0, (now - (ms(c.requestedAt) ?? now)) / HOUR),
    }))
    .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || b.ageHours - a.ageHours);

  const byStatus = (list: string[]) => s.open.filter(c => list.includes(c.currentStatus)).length;
  const sortRows = <T extends { hours: number; count: number }>(rows: Iterable<T>) => [...rows].sort((a, b) => b.hours - a.hours || b.count - a.count);
  const matrix = reliability(s);
  return {
    mttr: fleet.mttr, repairs,
    mtbf: fleet.mtbf, breakdowns: cm.length,
    availability: fleet.availability,
    fleetHours: time.hours, lostHours: time.lost,
    dailyHours: s.machines.length ? s.machines.reduce((sum, m) => sum + planOf(s.plans, m.id).hours, 0) / s.machines.length : 0,
    machineCount: s.machinesAvailable ? s.machines.length : 0,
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
    trend: monthlyTrend(s),
    reliability: matrix.machines,
    departments: matrix.departments,
  };
}

/** Everything the machine history modal shows, from all of a machine's job cards. */
export type MachineHistory = {
  cards: any[];
  breakdowns: number; downtime: number; mttr: number | null; repairs: number; cost: number; partsCost: number;
  rootCauses: CategoryRow[];
  technicians: { name: string; external: boolean; cards: number }[];
  parts: PartRow[];
  truncated: boolean;
};

export async function loadMachineHistory(machineId: string, rootNames: Map<string, string>, failureNames: Map<string, string>, signal?: AbortSignal): Promise<MachineHistory> {
  const { rows, truncated } = await allJobCards({ machineId }, signal);
  const cards = rows.filter((c: any) => c.currentStatus !== 'CANCELLED')
    .sort((a: any, b: any) => (ms(b.requestedAt) ?? 0) - (ms(a.requestedAt) ?? 0));
  const now = Date.now();
  let downtime = 0; let repairs = 0; let repairHours = 0; let cost = 0; let partsCost = 0; let breakdowns = 0;
  const roots = new Map<string, CategoryRow>();
  const techs = new Map<string, { name: string; external: boolean; cards: number }>();
  const parts = new Map<string, PartRow>();
  for (const c of cards) {
    const value = cardCost(c);
    cost += value.total; partsCost += value.parts;
    for (const t of Array.isArray(c.technicians) ? c.technicians : []) {
      const name = jobCardTechnicianName(t);
      const key = name.toLowerCase();
      const row = techs.get(key) ?? { name, external: isExternalTechnicianRow(t), cards: 0 };
      row.cards += 1; techs.set(key, row);
    }
    for (const p of Array.isArray(c.parts) ? c.parts : []) {
      const unit = partUnit(p); const name = partName(p); const code = partCode(p);
      const key = (p.itemId || code || name.toLowerCase()) + '|' + unit;
      const row = parts.get(key) ?? { key, name, code, unit, quantity: 0, cost: 0, cards: 0 };
      row.quantity += num(p.quantity ?? p.quantityConsumed); row.cost += partCost(p); row.cards += 1;
      parts.set(key, row);
    }
    if (!isCorrective(c)) continue;
    breakdowns += 1;
    const hours = downtimeIn(c, 0, now) / 60;
    downtime += hours;
    const r = repairMinutes(c);
    if (r != null) { repairs += 1; repairHours += r / 60; }
    const cause = (c.rootCauseCategoryId && rootNames.get(c.rootCauseCategoryId)) || c.rootCauseCategory?.name
      || (c.failureCategoryId && failureNames.get(c.failureCategoryId)) || 'Not Categorised';
    const row = roots.get(cause) ?? { name: cause, count: 0, hours: 0 };
    row.count += 1; row.hours += hours; roots.set(cause, row);
  }
  return {
    cards, breakdowns, downtime, repairs, mttr: repairs ? repairHours / repairs : null, cost, partsCost, truncated,
    rootCauses: [...roots.values()].sort((a, b) => b.count - a.count || b.hours - a.hours),
    technicians: [...techs.values()].sort((a, b) => b.cards - a.cards),
    parts: [...parts.values()].sort((a, b) => b.cost - a.cost || b.quantity - a.quantity),
  };
}
