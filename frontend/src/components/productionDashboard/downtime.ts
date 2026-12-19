import { useEffect, useMemo, useState } from 'react';
import api from '../../services/api';
import { classifyReason, reasons as categories } from '../../pages/production/entries/downtimeReasons';
import { fmt, type StopDetail, type TimeRecord } from './model';

export type LogFilters = { stage?: string; machine?: string; reason?: string; events?: boolean };
export type Incident = TimeRecord & { key: string; category: string; note: string; hours: number };
type Detail = StopDetail & { downtimes?: StopDetail[] };
type Result = { incidents: Incident[]; fallback: number };
export const duration = (hours: number) => fmt(hours) + ' h · ' + fmt(hours * 60) + ' min';
export const stageKey = (r: TimeRecord) => r.division + '|' + r.stage;
const hours = (r: StopDetail) => Math.max(0, Number(r.downtimeHours) || 0);
const sum = (rows: Incident[]) => rows.reduce((n, row) => n + row.hours, 0);

function reason(row: StopDetail) {
  const value = row.downtimeReason;
  return row.downtimeReasonText?.trim() || (typeof value === 'string' ? value : value?.name)?.trim();
}

function incidents(entry: TimeRecord, detail: Detail): Incident[] {
  const children = detail.downtimes?.filter(d => hours(d) > 0) ?? [];
  const lines = children.length ? children : [entry];
  return lines.map((line, index) => {
    const text = reason(line) || (!children.length && reason(detail)) || '';
    const remarks = line.remarks?.trim() || entry.remarks?.trim() || '';
    const category = classifyReason(text, remarks);
    const note = [text && text !== category && !remarks.includes(text) ? text : '', remarks].filter(Boolean).join(' · ');
    return { ...entry, key: entry.id + '/' + index, hours: hours(line), category, note };
  });
}

// Only the read-only entry detail includes the individual downtime lines.
// Limit concurrency and reuse the result until the next Apply Filters.
const resolved = new WeakMap<TimeRecord, Incident[]>();
const hasDowntime = (t: TimeRecord) => hours(t) > 0 || t.downtimes?.some(d => hours(d) > 0);
async function loadIncidents(times: TimeRecord[], signal: AbortSignal): Promise<Result> {
  const entries = times.filter(hasDowntime);
  const results: Incident[][] = [];
  let next = 0, fallback = 0, denied = false;
  async function worker() {
    while (!signal.aborted && next < entries.length) {
      const index = next++;
      const entry = entries[index];
      const cached = resolved.get(entry);
      if (cached) {
        results[index] = cached;
        continue;
      }
      let detail: Detail = entry;
      if (!entry.downtimes && !denied) {
        try {
          const response = await api.get<{ data: Detail }>('/production/entries/' + encodeURIComponent(entry.id),
            undefined, { signal, silent: true });
          detail = response.data ?? entry;
        } catch (error) {
          const status = (error as { response?: { status?: number } }).response?.status;
          if (!status || [401, 403, 429, 503].includes(status)) denied = true;
        }
      }
      const rows = incidents(entry, detail);
      // A later edit must not change totals in the already applied snapshot.
      if (hours(entry) && Math.abs(sum(rows) - hours(entry)) > 0.005) {
        results[index] = incidents(entry, { ...entry, downtimes: [] });
        fallback++;
      } else {
        results[index] = rows;
        if (!detail.downtimes) fallback++;
        else resolved.set(entry, rows);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, entries.length) }, worker));
  return { incidents: results.flat().sort((a, b) => b.date.localeCompare(a.date)), fallback };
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

function analyze(times: TimeRecord[], result: Result, filters: LogFilters, pending: boolean) {
  const shifts = new Map<string, number>();
  for (const row of times) {
    const key = row.machineKey + '|' + row.shiftKey;
    shifts.set(key, Math.max(shifts.get(key) ?? 0, 8 + row.overtime));
  }
  const scheduled = Array.from(shifts.values()).reduce((a, b) => a + b, 0);
  const all = result.incidents;
  const byStage = filters.stage ? all.filter(r => stageKey(r) === filters.stage) : all;
  const rows = byStage.filter(r => (!filters.machine || r.machineKey === filters.machine) &&
    (!filters.reason || reasonKey(r) === filters.reason));
  const machines = ranked(rows, machineKey).map(g => ({
    key: g.id, machine: g.first.machine, division: g.first.division, hours: g.hours,
    stages: Array.from(new Set(g.rows.map(r => r.stage))).join(' · '), reasons: reasons(g.rows), count: g.rows.length,
  }));
  return {
    pending, total: sum(all), scheduled, fallback: result.fallback, reasons: reasons(all, true),
    worst: ranked(all.filter(r => r.machine !== 'Unassigned' && r.machine !== '—'), machineKey)[0],
    stages: Array.from(new Map(all.map(r => [stageKey(r), r])).values()),
    stations: Array.from(new Map(byStage.map(r => [r.machineKey, r])).values())
      .sort((a, b) => a.machine.localeCompare(b.machine, 'en', { numeric: true })),
    rows, machines, filteredHours: sum(rows), filteredReasons: reasons(rows), events: !!filters.events,
  };
}
export type Analysis = ReturnType<typeof analyze>;

export function useDowntime(times: TimeRecord[] | undefined, filters: LogFilters) {
  const [loaded, setLoaded] = useState<{ times: TimeRecord[]; result: Result }>();
  const result = times && loaded?.times === times ? loaded.result : undefined;
  useEffect(() => {
    if (!times || result) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const details = await loadIncidents(times, controller.signal);
      if (!controller.signal.aborted) setLoaded({ times, result: details });
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [times, result]);
  return useMemo(() => {
    if (!times) return undefined;
    const data = result ?? { incidents: times.filter(hasDowntime).flatMap(t => incidents(t, t)), fallback: 0 };
    return analyze(times, data, filters, !result && data.incidents.length > 0);
  }, [times, filters, result]);
}
