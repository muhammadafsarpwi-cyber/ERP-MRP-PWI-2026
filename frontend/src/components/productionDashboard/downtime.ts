import { useMemo } from 'react';
import { classifyReason, reasons as categories } from '../../pages/production/entries/downtimeReasons';
import { fmt, type StopDetail, type TimeRecord } from './model';

export type LogFilters = { stage?: string; machine?: string; reason?: string; events?: boolean };
export type Incident = TimeRecord & { key: string; category: string; note: string; hours: number };
type Result = { incidents: Incident[]; fallback: number };
export const duration = (hours: number) => fmt(hours) + ' h · ' + fmt(hours * 60) + ' min';
type Department = Pick<TimeRecord, 'division' | 'stage'>;
export const stageKey = (r: Department) => r.division + '|' + r.stage.trim().toLowerCase();
const sum = (rows: Incident[]) => rows.reduce((n, row) => n + row.hours, 0);

function hours(row: StopDetail) {
  const minutes = Number(row.minutes ?? row.downtimeMinutes);
  return minutes > 0 ? minutes / 60 : Math.max(0, Number(row.downtimeHours) || 0);
}

function reason(row: StopDetail) {
  const value = row.downtimeReason;
  return row.reason?.trim() || row.downtimeReasonText?.trim() ||
    (typeof value === 'string' ? value : value?.name)?.trim();
}

function collectIncidents(times: TimeRecord[]): Result {
  const incidents: Incident[] = [];
  let fallback = 0;
  for (const entry of times) {
    const stops = entry.downtimes?.filter(d => hours(d) > 0) ?? [];
    // The header is an aggregate. Use it only when no usable child exists.
    if (!stops.length) {
      if (!hours(entry)) continue;
      fallback++;
      stops.push(entry);
    }
    stops.forEach((line, index) => {
      const text = reason(line) || reason(entry) || '';
      const remarks = line.remarks?.trim() || entry.remarks?.trim() || '';
      const category = classifyReason(text, remarks);
      const note = [text && text !== category && !remarks.includes(text) ? text : '', remarks].filter(Boolean).join(' · ');
      incidents.push({ ...entry, key: entry.id + '/' + (line.id ?? index), hours: hours(line), category, note });
    });
  }
  incidents.sort((a, b) => b.date.localeCompare(a.date));
  return { incidents, fallback };
}

function ranked(rows: Incident[], key: (r: Incident) => string) {
  const groups = new Map<string, Incident[]>();
  for (const row of rows) {
    const id = key(row);
    const list = groups.get(id) ?? [];
    list.push(row);
    groups.set(id, list);
  }
  return Array.from(groups, ([id, list]) => ({ id, first: list[0], hours: sum(list), rows: list }))
    .sort((a, b) => b.hours - a.hours || a.id.localeCompare(b.id, 'en', { numeric: true }));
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

function analyze(times: TimeRecord[], result: Result, filters: LogFilters, departments: Department[]) {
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
  const comparison = ranked(peers, machineKey).map(({ id, first, hours }) => ({
    key: id, machine: first.machine, stage: first.stage, division: first.division, hours,
  }));
  const rows = filters.machine ? peers.filter(r => r.machineKey === filters.machine) : peers;
  const machines = ranked(rows, machineKey).map(g => ({
    key: g.id, machine: g.first.machine, division: g.first.division, hours: g.hours,
    stages: Array.from(new Set(g.rows.map(r => r.stage))).join(' · '), reasons: reasons(g.rows), count: g.rows.length,
  }));
  return {
    times, pending: false, total: sum(all), scheduled, fallback: result.fallback, reasons: reasons(all, true),
    worst: ranked(all.filter(r => r.machine !== 'Unassigned' && r.machine !== '—'), machineKey)[0],
    stages: Array.from(stages.values()).sort((a, b) => b.hours - a.hours || a.stage.localeCompare(b.stage)),
    stageHours: sum(byStage), stageReasons: reasons(byStage, true),
    stations: Array.from(new Map(byStage.map(r => [r.machineKey, r])).values())
      .sort((a, b) => a.machine.localeCompare(b.machine, 'en', { numeric: true })),
    comparison, rows, machines, filteredHours: sum(rows), filteredReasons: reasons(rows), events: !!filters.events,
  };
}
export type Analysis = ReturnType<typeof analyze>;

export function useDowntime(times: TimeRecord[] | undefined, filters: LogFilters, departments?: Department[]) {
  const result = useMemo(() => times && collectIncidents(times), [times]);
  return useMemo(() => times && result ? analyze(times, result, filters, departments ?? []) : undefined, [times, result, filters, departments]);
}
