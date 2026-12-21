import { useEffect, useMemo, useState } from 'react';
import { classifyReason, reasons as categories } from '../../pages/production/entries/downtimeReasons';
import { calendarRange, loggedDowntime } from './shiftCalendar';
import { jobWindows, type JobIndex } from './machineData';
import { fmt, type Snapshot, type StopDetail, type TimeRecord } from './model';

export type LogFilters = { stage?: string; machine?: string; reason?: string; events?: boolean };
export type Incident = TimeRecord & { key: string; category: string; note: string; hours: number };
type Result = { incidents: Incident[]; fallback: number; conflicts: number };
export const duration = (hours: number) => fmt(hours) + ' h · ' + fmt(hours * 60) + ' min';
type Department = Pick<TimeRecord, 'division' | 'stage'>;
export const stageKey = (r: Department) => r.division + '|' + r.stage.trim().toLowerCase();
const sum = (rows: Incident[]) => rows.reduce((n, row) => n + row.hours, 0);

function hours(row: StopDetail) {
  const minutes = Number(row.minutes ?? row.downtimeMinutes);
  return minutes > 0 ? minutes / 60 : Math.max(0, Number(row.downtimeHours) || 0);
}

const clean = (value: unknown) => String(value ?? '').trim();

function reason(row: StopDetail) {
  const value = row.downtimeReason;
  return clean(row.reason) || clean(row.downtimeReasonText) || clean(typeof value === 'string' ? value : value?.name);
}

function collectIncidents(snapshot: Snapshot, times: TimeRecord[]): Result {
  const incidents: Incident[] = [];
  const lines = new Map(snapshot.lines.map(line => [line.entryId, line]));
  let fallback = 0, conflicts = 0;
  for (const entry of times) {
    const logged = loggedDowntime(entry, lines.get(entry.id));
    if (!logged) continue;
    const stops = entry.downtimes?.filter(d => hours(d) > 0) ?? [];
    const detailHours = stops.reduce((sum, stop) => sum + hours(stop), 0);
    // Keep the same total as Shift Logs. Never add the aggregate to its own details.
    const conflict = stops.length > 0 && Math.abs(detailHours - logged) > 0.005;
    if (!stops.length) fallback++;
    if (conflict) conflicts++;
    const parts = !stops.length || conflict ? [entry] : stops;
    parts.forEach((line, index) => {
      const text = reason(line) || reason(entry) || (conflict && stops.length === 1 ? reason(stops[0]) : '');
      const remarks = conflict
        ? [clean(entry.remarks), ...stops.map(stop => [reason(stop), clean(stop.remarks)].filter(Boolean).join(' - '))].filter(Boolean).join(' | ')
        : clean(line.remarks) || clean(entry.remarks);
      const category = classifyReason(text, remarks);
      const note = [text && text !== category && !remarks.includes(text) ? text : '', remarks].filter(Boolean).join(' · ');
      incidents.push({ ...entry, key: entry.id + '/' + (line.id ?? index), hours: line === entry ? logged : hours(line) * logged / detailHours, category, note });
    });
  }
  incidents.sort((a, b) => b.date.localeCompare(a.date));
  return { incidents, fallback, conflicts };
}

function grouped(rows: Incident[], key: (r: Incident) => string) {
  const groups = new Map<string, Incident[]>();
  for (const row of rows) {
    const id = key(row);
    const list = groups.get(id) ?? [];
    list.push(row);
    groups.set(id, list);
  }
  return Array.from(groups, ([id, list]) => ({ id, first: list[0], hours: sum(list), rows: list }));
}

function ranked(rows: Incident[], key: (r: Incident) => string) {
  return grouped(rows, key).sort((a, b) => b.hours - a.hours || a.id.localeCompare(b.id, 'en', { numeric: true }));
}

const reasonKey = (r: Incident) => r.category.toLowerCase();
const machineKey = (r: Incident) => r.machineKey;
function reasons(rows: Incident[], includeEmpty = false) {
  const totals = new Map(ranked(rows, reasonKey).map(g => [g.id, g.hours]));
  return categories.map(name => ({
    key: name.toLowerCase(), name, hours: totals.get(name.toLowerCase()) ?? 0,
  })).filter(r => includeEmpty || r.hours > 0)
    .sort((a, b) => Number(a.name === 'Other') - Number(b.name === 'Other') || b.hours - a.hours);
}

function analyze(times: TimeRecord[], result: Result, filters: LogFilters, departments: Department[], maintenance: Set<string> | null | undefined) {
  const shifts = new Map<string, number>();
  for (const row of times) {
    const key = row.machineKey + '|' + row.shiftKey;
    shifts.set(key, Math.max(shifts.get(key) ?? 0, 8 + row.overtime));
  }
  const scheduled = Array.from(shifts.values()).reduce((a, b) => a + b, 0);
  const all = result.incidents;
  // The roster includes idle departments. Include historical stages even if no machine remains active.
  const stages = new Map<string, Department & { hours: number }>();
  for (const { division, stage } of [...departments, ...times]) {
    const key = stageKey({ division, stage });
    if (!stages.has(key)) stages.set(key, { division, stage: stage.trim(), hours: 0 });
  }
  for (const row of all) stages.get(stageKey(row))!.hours += row.hours;
  const byStage = filters.stage ? all.filter(r => stageKey(r) === filters.stage) : all;
  // Keep peer bars available when a machine is selected in the log.
  const peers = filters.reason ? byStage.filter(r => reasonKey(r) === filters.reason) : byStage;
  const machineGroups = grouped(peers, machineKey).sort((a, b) =>
    a.first.machine.localeCompare(b.first.machine, undefined, { numeric: true, sensitivity: 'base' }) ||
    a.id.localeCompare(b.id));
  const comparison = machineGroups.map(({ id, first, hours }) => ({
    key: id, machine: first.machine, stage: first.stage, division: first.division, hours,
  }));
  const rows = filters.machine ? peers.filter(r => r.machineKey === filters.machine) : peers;
  const machines = machineGroups.filter(g => !filters.machine || g.id === filters.machine).map(g => {
    const groups = maintenance ? [
      { name: 'Shop-Floor', rows: g.rows.filter(row => !maintenance.has(row.id)), job: false },
      { name: 'Job Card', rows: g.rows.filter(row => maintenance.has(row.id)), job: true },
    ] : [{ name: 'Logged Downtime', rows: g.rows, job: false }];
    return {
      key: g.id, machine: g.first.machine, division: g.first.division, hours: g.hours,
      stages: Array.from(new Set(g.rows.map(r => r.stage))).join(' · '), reasons: reasons(g.rows), count: g.rows.length,
      breakdown: groups.map(group => ({ name: group.name, job: group.job, hours: sum(group.rows), reasons: reasons(group.rows) })),
    };
  });
  return {
    times, maintenance, conflicts: result.conflicts, pending: false, total: sum(all), scheduled, fallback: result.fallback, reasons: reasons(all, true),
    worst: ranked(all.filter(r => r.machine !== 'Unassigned' && r.machine !== '—'), machineKey)[0],
    stages: Array.from(stages.values()).sort((a, b) => b.hours - a.hours || a.stage.localeCompare(b.stage)),
    stageHours: sum(byStage), stageReasons: reasons(byStage, true),
    stations: Array.from(new Map(byStage.map(r => [r.machineKey, r])).values())
      .sort((a, b) => a.machine.localeCompare(b.machine, 'en', { numeric: true })),
    comparison, rows, machines, filteredHours: sum(rows), filteredReasons: reasons(rows), events: !!filters.events,
  };
}
export type Analysis = ReturnType<typeof analyze>;

// Use the same maintenance windows as Machine Output, including cards opened before the range.
const cache = new WeakMap<Snapshot, JobIndex>();
export function useDowntime(snapshot: Snapshot | undefined, filters: LogFilters) {
  const [lookup, setLookup] = useState<{ snapshot: Snapshot; jobs: JobIndex | null }>();
  useEffect(() => {
    if (!snapshot || cache.has(snapshot)) return;
    const controller = new AbortController();
    jobWindows(snapshot, controller.signal).catch(() => null).then(jobs => {
      if (controller.signal.aborted) return;
      if (jobs) cache.set(snapshot, jobs);
      setLookup({ snapshot, jobs });
    });
    return () => controller.abort();
  }, [snapshot]);
  const jobs = snapshot && (cache.get(snapshot) ?? (lookup?.snapshot === snapshot ? lookup.jobs : undefined));
  const source = useMemo(() => {
    if (!snapshot) return;
    const { byMachine } = calendarRange(snapshot);
    const times = Array.from(byMachine.values()).flat();
    return { times, result: collectIncidents(snapshot, times) };
  }, [snapshot]);
  const maintenance = useMemo(() => {
    if (!snapshot || !source || !jobs) return jobs === null ? null : undefined;
    const roster = new Map(snapshot.roster.map(m => [stageKey(m) + '|' + m.code.trim().toUpperCase(), m.id]));
    const ids = new Set<string>();
    for (const row of source.times) {
      const id = row.source.machineId || roster.get(stageKey(row) + '|' + row.machine.trim().toUpperCase());
      if (id && jobs.get(id)?.some(job => job.from <= row.date && row.date <= job.to)) ids.add(row.id);
    }
    return ids;
  }, [snapshot, source, jobs]);
  return useMemo(() => snapshot && source
    ? analyze(source.times, source.result, filters, snapshot.departments, maintenance) : undefined,
  [snapshot, source, filters, maintenance]);
}
