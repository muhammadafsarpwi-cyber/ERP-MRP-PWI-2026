import dayjs from 'dayjs';
import { datePKT, fmt, type Bucket, type Line, type Snapshot, type TimeRecord } from './model';
import { departmentKey, shiftStats, type JobWindow, type MachineCardData } from './machineData';
import { STANDARD_SHIFT_HOURS } from '../../pages/production/entries/dailyProductionReport';

function configuredHours(time: TimeRecord) {
  return [Number(time.source.shift?.plannedHours), Number(time.source.targetStandardHours)]
    .find(value => Number.isFinite(value) && value > 0);
}

const shiftId = (time: TimeRecord) => time.source.shift?.id || time.shift;

// A plan is repeated on batch slips. Count each shift once, without overtime.
function shiftPlans(times: TimeRecord[], department: Map<string, number>) {
  const planned = new Map<string, number>();
  const known = new Map<string, number>();
  const ordered = [...times].sort((a, b) => a.date.localeCompare(b.date));
  for (const time of ordered) {
    const value = configuredHours(time);
    if (!value) continue;
    planned.set(time.shiftKey, Math.max(planned.get(time.shiftKey) ?? 0, value));
    if (!known.has(shiftId(time))) known.set(shiftId(time), value);
  }
  for (const time of ordered) {
    const id = shiftId(time);
    const value = planned.get(time.shiftKey) ?? known.get(id) ?? department.get(id);
    if (value) {
      known.set(id, value);
      planned.set(time.shiftKey, value);
    }
  }
  return planned;
}

function dailyPlans(times: TimeRecord[], planned: Map<string, number>) {
  const dates = new Map<string, number>();
  const seen = new Set<string>();
  for (const time of times) {
    if (seen.has(time.shiftKey)) continue;
    seen.add(time.shiftKey);
    const value = planned.get(time.shiftKey);
    dates.set(time.date, (dates.get(time.date) ?? 0) + (value ?? STANDARD_SHIFT_HOURS));
  }
  return dates;
}

export function calendarRange(snapshot: Snapshot, today = datePKT()) {
  const { from, to } = snapshot.filters;
  const end = to < today ? to : today;
  const dates = [];
  const sundays = new Set<string>();
  for (let day = dayjs(from); day.format('YYYY-MM-DD') <= end; day = day.add(1, 'day')) {
    const date = day.format('YYYY-MM-DD');
    if (day.day() === 0) sundays.add(date);
    dates.push({ date, today: date === today, sunday: day.day() === 0 });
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
  // Use the longest observed station plan in a department, never the sum of parallel machines.
  const departmentPlans = new Map<string, Map<string, number>>();
  const departmentShifts = new Map<string, Map<string, number>>();
  for (const times of byMachine.values()) {
    const key = departmentKey(times[0]);
    const shifts = departmentShifts.get(key) ?? new Map<string, number>();
    for (const time of times) {
      const value = configuredHours(time);
      if (value && !shifts.has(shiftId(time))) shifts.set(shiftId(time), value);
    }
    departmentShifts.set(key, shifts);
  }
  for (const times of byMachine.values()) {
    const key = departmentKey(times[0]);
    const plans = departmentPlans.get(key) ?? new Map<string, number>();
    for (const [date, value] of dailyPlans(times, shiftPlans(times, departmentShifts.get(key)!))) {
      plans.set(date, Math.max(plans.get(date) ?? 0, value));
    }
    departmentPlans.set(key, plans);
  }
  return { dates, byMachine, departmentPlans, departmentShifts, end, from, excluded };
}

export type CalendarDay = {
  date: string;
  pending: boolean;
  plannedHours: number;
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
  const times = Array.from(entries.values()).flat().map(entry => entry.time);
  const planned = shiftPlans(times, range.departmentShifts.get(departmentKey(stage)) ?? new Map());
  const machinePlans = dailyPlans(times, planned);
  const departmentPlans = range.departmentPlans.get(departmentKey(stage));
  // Carry the last known plan forward. For gaps before the first slip, use the first known plan.
  const first = (plans?: Map<string, number>) => plans?.get(Array.from(plans.keys()).sort()[0]);
  let machinePlan = first(machinePlans);
  let departmentPlan = first(departmentPlans);
  let plannedTime = 0, logged = 0, jobIdle = 0, missingHours = 0, loggedOnJobs = 0;
  for (const { date, sunday, today } of range.dates) {
    const production = entries.get(date) ?? [];
    if (sunday && !production.length) continue;
    machinePlan = machinePlans.get(date) ?? machinePlan;
    departmentPlan = departmentPlans?.get(date) ?? departmentPlan;
    const plannedHours = machinePlan ?? departmentPlan ?? STANDARD_SHIFT_HOURS;
    const jobs = cards.filter(job => job.from <= date && job.to >= date);
    jobs.forEach(job => numbers.add(job.number));
    // Submitted shifts count immediately. An open date cannot accrue idle time.
    const pending = today && !production.length;
    days.push({ date, pending, plannedHours, entries: production, jobs });
    if (pending) continue;
    plannedTime += plannedHours;
    if (production.length) {
      logged++;
      // Overlap is a subset of logged downtime, counted once even for concurrent cards.
      if (jobs.length) for (const entry of production) {
        loggedOnJobs += loggedDowntime(entry.time, entry.lines[0]) ?? 0;
      }
    } else if (jobs.length) jobIdle += plannedHours;
    else missingHours += plannedHours;
  }
  const unit = machine.outputs[0]?.unit || stage.unit ||
    (stage.division === 'DIV-001-SPI' ? 'PCS' : /flatten/i.test(stage.stage) ? 'KG' : 'M');
  const stats = shiftStats(shifts, planned);
  const downtime = stats.downtime ?? 0;
  const available = plannedTime + stats.overtime;
  const jobHours = loggedOnJobs + jobIdle;
  const floorLogged = Math.max(0, downtime - loggedOnJobs);
  // The job-card detail includes idle coverage. Only entered maintenance is
  // a separate time share; all past unlogged hours belong to the floor share.
  const idleHours = jobIdle + missingHours;
  const floorHours = floorLogged + idleHours;
  const total = loggedOnJobs + floorHours;
  const difference = available - (stats.running ?? 0) - total;
  return { days, logged, jobIdle, missingHours, downtime, loggedOnJobs, stats, planned, incomplete, unit,
    jobCount: numbers.size, jobHours, idleHours, floorLogged, floorHours, total, plannedTime, available, difference,
    count: seen.size, from: range.from, end: range.end };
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
