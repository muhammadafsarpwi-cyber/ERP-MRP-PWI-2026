import type { AnalystTable, Cell, Row } from './analyst.types';

const NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const WHOLE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
export const round2 = (value: unknown): number => Math.round(num(value) * 100) / 100;
/** `35,830 M`. Large figures are shown whole; the cents of a million say nothing. */
export const qty = (value: unknown, unit = ''): string => {
  const n = num(value);
  return `${(Math.abs(n) >= 1000 ? WHOLE : NUMBER).format(n)}${unit ? ` ${unit}` : ''}`;
};
export const pct = (part: number, whole: number): number | null => (whole > 0 ? round2((part / whole) * 100) : null);
export const pctText = (value: number | null): string => (value == null ? 'no target' : `${value}%`);
export const plural = (n: number, one: string, many = `${one}s`): string => `${WHOLE.format(n)} ${n === 1 ? one : many}`;

const dayParts = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' });
/** `24 Dec 2026` */
export const day = (iso?: string | null): string => (iso ? DAY.format(dayParts(iso)) : '—');
/** `2026-12` as `Dec 2026` */
export const monthText = (key: string): string => day(`${key}-01`).slice(3);
/** `Thu 24 Dec 2026` */
export const weekday = (iso: string): string => `${WEEKDAY.format(dayParts(iso))} ${day(iso)}`;

export const todayPkt = (): string => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Karachi' }).format(new Date());
export const nowPkt = (): string => `${new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date())} PKT`;
export const addDays = (iso: string, days: number): string =>
  new Date(dayParts(iso).getTime() + days * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string): number =>
  Math.round((dayParts(to).getTime() - dayParts(from).getTime()) / 86_400_000);

/** Sums one figure per unit (or currency): quantities in different units are never added together. */
export function sumBy<T>(rows: T[], unit: (row: T) => string, value: (row: T) => number): Array<{ unit: string; total: number }> {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(unit(row), (totals.get(unit(row)) ?? 0) + value(row));
  return [...totals].map(([u, total]) => ({ unit: u, total: round2(total) })).sort((a, b) => b.total - a.total);
}
/** `31,700 GRS · 881,750 M` */
export const sideBySide = (totals: Array<{ unit: string; total: number }>): string =>
  totals.map((t) => qty(t.total, t.unit)).join(' · ') || '0';

/** One bold total row per unit. `label` names the column that carries the word "Total". */
export function unitTotals(rows: Row[], label: string, unitKey: string, keys: string[]): Row[] {
  const byUnit = new Map<string, Row>();
  for (const row of rows) {
    const unit = String(row[unitKey] ?? '');
    const total = byUnit.get(unit) ?? { [label]: 'Total', [unitKey]: unit };
    for (const key of keys) if (row[key] != null) total[key] = round2(num(total[key]) + num(row[key]));
    byUnit.set(unit, total);
  }
  return [...byUnit.values()];
}

/** The screen folds long tables, and every export uses these rows, so a list is cut only when it is very long. */
const MAX_ROWS = 500;
/** Keeps the first `limit` rows. Totals must be worked out on all rows before this is called. */
export function table(input: AnalystTable, limit = MAX_ROWS): AnalystTable {
  const rows = input.rows.slice(0, limit);
  return { ...input, rows, ...(input.rows.length > limit ? { matched: input.rows.length } : {}) };
}

export const text = (value: unknown): Cell => {
  const s = String(value ?? '').trim();
  return s || null;
};
export const DIVISION_NAMES: Record<string, string> = {
  'DIV-001-SPI': 'Spoke', 'DIV-002-CCD': 'Control Cable', 'DIV-003-NB': 'NB', 'DIV-004-MDE51': 'Main Division E-51', 'DIV-005-WRD': 'Wire Rod',
};
export const divisionName = (code: unknown): string => DIVISION_NAMES[String(code ?? '')] ?? String(code ?? '—');
