import dayjs from 'dayjs';
import { datePKT, fmt, type Bucket, type Line, type Snapshot, type TimeRecord } from './model';
import { departmentKey, shiftStats, type JobWindow, type MachineCardData } from './machineData';

export function calendarRange(snapshot: Snapshot) {
  const { from, to } = snapshot.filters;
  const today = datePKT();
  const end = to < today ? to : today;
  const dates = [];
  const sundays = new Set<string>();
  for (let day = dayjs(from); day.format('YYYY-MM-DD') <= end; day = day.add(1, 'day')) {
    const date = day.format('YYYY-MM-DD');
    if (day.day() === 0) sundays.add(date);
    dates.push({ date, sunday: day.day() === 0 });
  }
  // Decide once per machine-day, before either the output bars or time totals are built.
  // Match legacy code-only slips to the same station as ID-based slips.
  const roster = new Map(snapshot.roster.map(m => [departmentKey(m) + '|' + m.code.trim().toUpperCase(), m.id]));
  const machineKey = (time: TimeRecord) => {
    const prefix = departmentKey(time) + '|';
    const code = time.machine.trim().toUpperCase();
    return prefix + (time.source.machineId || roster.get(prefix + code) || code);
  };
  const workedSundays = new Set(snapshot.machineTimes
    .filter(time => sundays.has(time.date) && Number(time.source.actualQuantity) > 0)
    .map(time => machineKey(time) + '|' + time.date));
  const excluded = new Set<string>();
  const byMachine = new Map<string, TimeRecord[]>();
  for (const time of snapshot.machineTimes) {
    const key = machineKey(time);
    if (time.date < from || time.date > end || (sundays.has(time.date) && !workedSundays.has(key + '|' + time.date))) {
      excluded.add(time.id);
      continue;
    }
    const entries = byMachine.get(key) ?? [];
    entries.push(time);
    byMachine.set(key, entries);
  }
  return { dates, byMachine, end, from, excluded };
}

export type CalendarDay = {
  date: string;
  entries: { time: TimeRecord; lines: Line[] }[];
  jobs: JobWindow[];
};

export function shiftCalendar(range: ReturnType<typeof calendarRange>, stage: Bucket,
  machine: MachineCardData, cards: JobWindow[]) {
  const prefix = departmentKey(stage) + '|';
  const keys = new Set([machine.id, machine.code.trim().toUpperCase()]);
  if (machine.id === 'department') keys.add('UNASSIGNED');
  const lines = new Map<string, Line[]>();
  for (const line of machine.logs) {
    const list = lines.get(line.entryId) ?? [];
    list.push(line);
    lines.set(line.entryId, list);
    if (line.machineKey) keys.add(line.machineKey);
  }
  const entries = new Map<string, CalendarDay['entries']>();
  const seen = new Set<string>();
  const shifts: Parameters<typeof shiftStats>[0] = [];
  let incomplete = false;
  for (const key of keys) {
    for (const time of range.byMachine.get(prefix + key) ?? []) {
      if (seen.has(time.id)) continue;
      seen.add(time.id);
      const list = entries.get(time.date) ?? [];
      const outputs = lines.get(time.id) ?? [];
      list.push({ time, lines: outputs });
      entries.set(time.date, list);
      const down = loggedDowntime(time, outputs[0]);
      if (down == null) incomplete = true;
      shifts.push({ entryId: time.id, shiftKey: time.shiftKey, overtime: time.overtime, operator: time.operator,
        running: loggedRunning(time, outputs[0]), downtime: down });
    }
  }
  const days: CalendarDay[] = [];
  const numbers = new Set<string>();
  let logged = 0, held = 0, missing = 0, loggedOnJobs = 0;
  for (const { date, sunday } of range.dates) {
    const production = entries.get(date) ?? [];
    if (sunday && !production.length) continue;
    const jobs = cards.filter(job => job.from <= date && job.to >= date);
    jobs.forEach(job => numbers.add(job.number));
    if (production.length) {
      logged++;
      // Overlap is a subset of logged downtime, counted once even for concurrent cards.
      if (jobs.length) for (const entry of production) {
        loggedOnJobs += loggedDowntime(entry.time, entry.lines[0]) ?? 0;
      }
    } else if (jobs.length) held++;
    else missing++;
    days.push({ date, entries: production, jobs });
  }
  const unit = machine.outputs[0]?.unit || stage.unit ||
    (stage.division === 'DIV-001-SPI' ? 'PCS' : /flatten/i.test(stage.stage) ? 'KG' : 'M');
  const stats = shiftStats(shifts);
  const downtime = stats.downtime ?? 0;
  return { days, logged, held, missing, downtime, loggedOnJobs, stats, incomplete, unit, jobCount: numbers.size,
    total: downtime + (held + missing) * 8, count: seen.size, from: range.from, end: range.end };
}

export type Calendar = ReturnType<typeof shiftCalendar>;
export function loggedDowntime(time: TimeRecord, line?: Line) {
  if (line?.downtime) return line.downtime;
  if (Number(time.downtimeMinutes) > 0) return Number(time.downtimeMinutes) / 60;
  if (Number(time.downtimeHours) > 0) return Number(time.downtimeHours);
  const minutes = time.downtimes?.reduce((sum, stop) => sum + (Number(stop.minutes ?? stop.downtimeMinutes) ||
    Number(stop.downtimeHours) * 60 || 0), 0);
  if (minutes && minutes > 0) return minutes / 60;
  return Number(time.source.runningHours) > 0 && time.downtimeHours != null ? 0 : null;
}
export function loggedRunning(time: TimeRecord, line?: Line) {
  if (line?.running != null) return line.running;
  const run = Number(time.source.runningHours);
  return Number.isFinite(run) && (run > 0 || loggedDowntime(time, line) != null) ? run : null;
}
export const hours = (n: number) => fmt(n) + ' h';
export const idleDays = (days: number) => fmt(days) + (days === 1 ? ' day · ' : ' days · ') + hours(days * 8);
