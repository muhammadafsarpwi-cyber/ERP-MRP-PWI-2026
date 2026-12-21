import dayjs from 'dayjs';
import { datePKT, fmt, type Bucket, type Line, type Snapshot, type TimeRecord } from './model';
import { departmentKey, type JobWindow, type MachineCardData } from './machineData';

export function calendarRange(snapshot: Snapshot) {
  const { from, to } = snapshot.filters;
  const today = datePKT();
  const end = to < today ? to : today;
  const dates = [];
  for (let day = dayjs(from); day.format('YYYY-MM-DD') <= end; day = day.add(1, 'day')) {
    dates.push({ date: day.format('YYYY-MM-DD'), sunday: day.day() === 0 });
  }
  const byMachine = new Map<string, TimeRecord[]>();
  for (const time of snapshot.times) {
    if (time.date < from || time.date > end) continue;
    const key = departmentKey(time) + '|' + (time.source.machineId || time.machine.trim().toUpperCase());
    const entries = byMachine.get(key) ?? [];
    entries.push(time);
    byMachine.set(key, entries);
  }
  return { dates, byMachine, end, from };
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
  let downtime = 0;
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
      else downtime += down;
    }
  }
  const days: CalendarDay[] = [];
  const numbers = new Set<string>();
  let logged = 0, held = 0, missing = 0;
  for (const { date, sunday } of range.dates) {
    const production = entries.get(date) ?? [];
    const jobs = cards.filter(job => job.from <= date && job.to >= date);
    jobs.forEach(job => numbers.add(job.number));
    if (production.length) logged++;
    else if (jobs.length) held++;
    else if (sunday) continue;
    else missing++;
    days.push({ date, entries: production, jobs });
  }
  const unit = machine.outputs[0]?.unit || stage.unit ||
    (stage.division === 'DIV-001-SPI' ? 'PCS' : /flatten/i.test(stage.stage) ? 'KG' : 'M');
  return { days, logged, held, missing, downtime, incomplete, unit, jobCount: numbers.size,
    total: downtime + (held + missing) * 8, count: seen.size, from: range.from, end: range.end };
}

export type Calendar = ReturnType<typeof shiftCalendar>;
export function loggedDowntime(time: TimeRecord, line?: Line) {
  if (line?.downtime != null) return line.downtime;
  if (Number(time.downtimeMinutes) > 0) return Number(time.downtimeMinutes) / 60;
  if (Number(time.downtimeHours) > 0) return Number(time.downtimeHours);
  return Number(time.source.runningHours) > 0 && time.downtimeHours != null ? 0 : null;
}
export const hours = (n: number) => fmt(n) + ' h';
