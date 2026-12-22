import React, { useEffect, useSyncExternalStore } from 'react';
import { Tooltip, theme } from 'antd';
import { ClockCircleOutlined } from '@ant-design/icons';
import apiService from '../../services/api';
import { rowsOf } from './jobCards.types';

/** Total hours and minutes, never days: 30m, 6h 19m, 45h, 118h. */
export function formatHoursMinutes(minutes: number | null | undefined): string {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

const DAY_MIN = 1440;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** Shift times are PKT (UTC+5, no daylight saving). */
const PKT_MS = 5 * HOUR_MS;
/** Planned hours of a machine with no active Machine Target: one General Day shift. */
const DEFAULT_HOURS = 8;
const DEFAULT_WINDOW: Span = [510, 1050]; // 08:30 - 17:30

/** [start, end] in minutes of the PKT day, or in epoch milliseconds. */
type Span = [number, number];

/** A machine's planned daily schedule, from its active Machine Targets. */
export type ShiftPlan = {
  /** Planned running hours per day. */
  hours: number;
  /** When those hours fall, as separate clock windows in minutes of the PKT day. */
  windows: Span[];
  /** Planned hours per clock hour inside the windows (below 1 when a shift includes a break). */
  rate: number;
  shifts: string;
  configured: boolean;
};

export function mergeSpans(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
const length = (spans: Span[]) => spans.reduce((s, [a, b]) => s + b - a, 0);

const DEFAULT_PLAN: ShiftPlan = {
  hours: DEFAULT_HOURS, windows: [DEFAULT_WINDOW],
  rate: DEFAULT_HOURS * 60 / (DEFAULT_WINDOW[1] - DEFAULT_WINDOW[0]), shifts: '', configured: false,
};

const clock = (v: unknown) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v ?? ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** A shift's window inside one day; a night shift wraps past midnight. Unknown times count as the whole day. */
function shiftWindows(shift: any): Span[] {
  const a = clock(shift?.startTime);
  const b = clock(shift?.endTime);
  if (a == null || b == null || a === b) return [[0, DAY_MIN]];
  return a < b ? [[a, b]] : [[a, DAY_MIN], [0, b]];
}

type ShiftRow = { code: string; letter: boolean; hours: number; windows: Span[]; start: number };

/** Short shift name: A / B / C, General Day or General Night. */
function shiftName(shift: any): { code: string; letter: boolean } {
  const code = String(shift?.shiftCode || shift?.name || '').trim();
  const letter = /^(?:SHIFT[\s-]*)?([A-Z])$/i.exec(code);
  if (letter) return { code: letter[1].toUpperCase(), letter: true };
  if (/general/i.test(code)) return { code: /night|\(\s*n\s*\)/i.test(code) ? 'General Night' : 'General Day', letter: false };
  return { code: code || 'Shift', letter: false };
}

function shiftLabel(shifts: ShiftRow[]): string {
  const total = length(mergeSpans(shifts.flatMap(s => s.windows)));
  // A machine may hold A/B/C and General targets for the same clock hours: name one set that covers them all.
  const covers = (set: ShiftRow[]) => set.length > 0 && length(mergeSpans(set.flatMap(s => s.windows))) === total;
  const letters = shifts.filter(s => s.letter);
  const general = shifts.filter(s => !s.letter);
  const set = covers(letters) ? letters : covers(general) ? general : shifts;
  const names = [...new Set(set
    .sort((a, b) => Number(b.letter) - Number(a.letter) || (a.letter ? a.code.localeCompare(b.code) : a.start - b.start))
    .map(s => s.code))];
  if (names.length === 1) return set[0].letter ? `Shift ${names[0]}` : names[0];
  return names.join('/').replace('General Day/General Night', 'General Day + Night');
}

/**
 * One machine's plan from its active targets. Targets repeat per item, so each shift counts once, and shifts
 * that share clock hours (A/B/C plus General Day) never add up to more than the hours they cover.
 */
function buildPlan(targets: any[]): ShiftPlan {
  const byShift = new Map<string, ShiftRow>();
  for (const t of targets) {
    const hours = Number(t.standardHours) || Number(t.shift?.plannedHours) || 0;
    if (hours <= 0) continue;
    const key = String(t.shiftId || t.shift?.id);
    const row = byShift.get(key);
    if (row) row.hours = Math.max(row.hours, hours);
    else byShift.set(key, { ...shiftName(t.shift), hours, windows: shiftWindows(t.shift), start: clock(t.shift?.startTime) ?? 0 });
  }
  const shifts = [...byShift.values()];
  if (!shifts.length) return DEFAULT_PLAN;
  const windows = mergeSpans(shifts.flatMap(s => s.windows.map(([a, b]) => [a, b] as Span)));
  const covered = length(windows) / 60;
  const hours = Math.min(24, covered, shifts.reduce((s, r) => s + r.hours, 0));
  return { hours, windows, rate: hours / covered, shifts: shiftLabel(shifts), configured: true };
}

/** Planned hours from the start of day 0 to an instant. */
function plannedUntil(plan: ShiftPlan, at: number) {
  const local = at + PKT_MS;
  const day = Math.floor(local / DAY_MS);
  const minute = (local - day * DAY_MS) / 60000;
  const today = plan.windows.reduce((s, [a, b]) => s + Math.max(0, Math.min(minute, b) - a), 0);
  return day * plan.hours + today / 60 * plan.rate;
}
/** Planned running hours between two instants. */
export function plannedHours(plan: ShiftPlan, from: number, to: number) {
  const hours = to > from ? plannedUntil(plan, to) - plannedUntil(plan, from) : 0;
  return hours > 1e-6 ? hours : 0; // drop floating-point residue when nothing was planned
}

const hoursText = (h: number) => `${Math.round(h * 100) / 100}h/day`;
export const planText = (plan: ShiftPlan) => `Plan: ${hoursText(plan.hours)} · ${plan.configured ? plan.shifts : 'Default'}`;

// Machine Targets are read once and shared by every job card on screen.
export type ShiftPlans = Map<string, ShiftPlan>;
export const planOf = (plans: ShiftPlans | null | undefined, machineId?: string | null): ShiftPlan =>
  (machineId && plans?.get(machineId)) || DEFAULT_PLAN;

const TTL = 10 * 60_000;
const RETRY = 60_000;
const LIMIT = 5000;
let plans: ShiftPlans | null = null;
let triedAt = 0;
let inflight: Promise<ShiftPlans | null> | null = null;
const listeners = new Set<() => void>();

/** Active Machine Targets as shift plans by machine ID; null when they cannot be read. */
export function loadShiftPlans(force = false): Promise<ShiftPlans | null> {
  if (inflight) return inflight;
  if (!force && Date.now() - triedAt < (plans ? TTL : RETRY)) return Promise.resolve(plans);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' });
  inflight = apiService.get<any>('/production/machine-targets', { status: 'ACTIVE', effectiveOn: today, page: 1, limit: LIMIT })
    .then(res => {
      const byMachine = new Map<string, any[]>();
      for (const t of rowsOf(res)) {
        const id = t?.machineId || t?.machine?.id;
        if (!id) continue;
        const list = byMachine.get(id);
        if (list) list.push(t); else byMachine.set(id, [t]);
      }
      plans = new Map([...byMachine].map(([id, list]) => [id, buildPlan(list)]));
      return plans;
    })
    // Machine Targets need their own permission; job cards still work without them.
    .catch(() => { plans = null; return null; })
    .finally(() => { triedAt = Date.now(); inflight = null; listeners.forEach(l => l()); });
  return inflight;
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** Subtle planned-schedule hint for a machine, e.g. "Plan: 8h/day · Shift A". Hidden when targets cannot be read. */
export function ShiftPlanHint({ machineId, style }: { machineId?: string | null; style?: React.CSSProperties }) {
  const { token } = theme.useToken();
  const all = useSyncExternalStore(subscribe, () => plans);
  useEffect(() => { void loadShiftPlans(); }, []);
  if (!all || !machineId) return null;
  const plan = planOf(all, machineId);
  return (
    <Tooltip title={plan.configured ? "Planned daily hours from this machine's active Machine Targets. Durations are total clock hours."
      : 'No active Machine Target for this machine, so the default 8h day applies.'}>
      <span style={{
        display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 400, lineHeight: 1.4,
        letterSpacing: 'normal', textTransform: 'none', whiteSpace: 'normal',
        color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums', ...style,
      }}>
        <ClockCircleOutlined aria-hidden style={{ fontSize: 10 }} />{planText(plan)}
      </span>
    </Tooltip>
  );
}
