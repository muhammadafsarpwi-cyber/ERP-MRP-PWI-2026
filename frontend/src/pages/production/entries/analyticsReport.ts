import dayjs from 'dayjs';
import { formatNumber } from '../../../utils/numberFormat';
import { directorStageRank } from './dailyProductionReport';
import type { ProductionEntryRow } from './EntryList';

export type Entry = ProductionEntryRow;
export interface AnalyticsProps {
  seed: Entry[];
  buildFilters: () => Record<string, unknown>;
  active: boolean;
}
export type Cell = string | number;
export type Point = { name: string; value: number };
export type Line = { cells: Cell[]; total?: boolean };
export interface Report {
  metrics: Point[];
  unit: string;
  trendTitle: string;
  daily: Map<string, number>;
  barsTitle: string;
  bars: Point[];
  donutTitle: string;
  donut: Point[];
  headers: string[];
  numeric: number[];
  lines: Line[];
  note?: string;
}

export const day = (row: Entry) => row.entryDate.slice(0, 10);
export const dateLabel = (date: string) => dayjs(date).format('DD/MM/YYYY');
export const dept = (row: Entry) => row.department?.name || row.department?.departmentCode || 'Unassigned';
export const org = (row: Entry) => [row.division?.name, dept(row)].filter(Boolean).join(' / ');
export const machine = (row: Entry) => {
  const code = row.machine?.machineCode || row.machineNo;
  return [row.machine?.name, code && '[' + code + ']'].filter(Boolean).join(' · ') || 'Unassigned';
};
export const display = (v: Cell) => typeof v === 'number' ? formatNumber(v, 2) : v;
export const point = (name: string, value: number): Point => ({ name, value });
export const sum = <T,>(rows: T[], value: (r: T) => number) => rows.reduce((acc, r) => acc + value(r), 0);

export function groups<T>(rows: T[], key: (row: T) => string) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const list = map.get(id);
    if (list) list.push(row);
    else map.set(id, [row]);
  }
  return Array.from(map.values());
}

export function departments<T>(rows: T[], entry: (r: T) => Entry) {
  return groups(rows, r => {
    const e = entry(r);
    return JSON.stringify([e.divisionId, e.departmentId || dept(e)]);
  }).sort((a, b) => directorStageRank(dept(entry(a[0]))) - directorStageRank(dept(entry(b[0]))));
}

export function breakdown<T>(rows: T[], key: (r: T) => string, value: (r: T) => number) {
  return groups(rows, key).map(g => point(key(g[0]), sum(g, value)))
    .filter(p => p.value > 0).sort((a, b) => b.value - a.value);
}

export function windowOf(filters: Record<string, unknown>) {
  const start = typeof filters.dateFrom === 'string' ? dayjs(filters.dateFrom) : null;
  const end = typeof filters.dateTo === 'string' ? dayjs(filters.dateTo) : null;
  const days = start && end ? end.diff(start, 'day') + 1 : 0;
  return {
    from: start?.format('YYYY-MM-DD'), to: end?.format('YYYY-MM-DD'),
    previous: days > 0 ? start?.subtract(days, 'day').format('YYYY-MM-DD') : undefined,
    days,
  };
}
