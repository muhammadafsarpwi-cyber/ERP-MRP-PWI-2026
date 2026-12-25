import type { AnalystCell, AnalystColumn, AnalystReply } from '../../services/aiAssistantService';
import { formatNumber } from '../../utils/numberFormat';

export type SpokeUnit = 'AUTO' | 'PCS' | 'Gross';
const PCS_PER_GROSS = 144;

/** Columns that hold a quantity in the row's own unit. Hours, days, counts, weights and money are left alone. */
const QUANTITY = new Set([
  'actual', 'target', 'onHand', 'available', 'in', 'out', 'incoming', 'level', 'monthly', 'ordered', 'pending',
  'quantity', 'ready', 'received', 'rejected', 'reorder', 'short', 'shipped',
]);

/** Show spokes and nipples in the unit picked on the page: 1 GRS = 144 PCS. Metres and kilograms never change. */
export function inSpokeUnit(reply: AnalystReply, unit: SpokeUnit): AnalystReply {
  if (unit !== 'PCS' && unit !== 'Gross') return reply;
  const [from, to] = unit === 'Gross' ? ['PCS', 'GRS'] : ['GRS', 'PCS'];
  const convert = (n: number) => Math.round((unit === 'Gross' ? n / PCS_PER_GROSS : n * PCS_PER_GROSS) * 100) / 100;
  const inText = (text: string) => text.replace(new RegExp(`(-?\\d[\\d,]*(?:\\.\\d+)?) ${from}\\b`, 'g'), (_, n: string) => `${formatNumber(convert(Number(n.replace(/,/g, ''))))} ${to}`);
  const row = (r: Record<string, AnalystCell>) => r.unit !== from ? r
    : Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'unit' ? to : QUANTITY.has(k) && typeof v === 'number' ? convert(v) : v]));
  return {
    ...reply,
    answer: inText(reply.answer),
    // A hint that already gives the other unit would only repeat the figure.
    kpis: reply.kpis.map((k) => ({ ...k, value: inText(k.value), hint: k.value.endsWith(` ${from}`) && k.hint?.endsWith(` ${to}`) ? undefined : k.hint && inText(k.hint) })),
    tables: reply.tables.map((t) => ({ ...t, rows: t.rows.map(row), totals: t.totals?.map(row) })),
  };
}

export const isNumeric = (c: AnalystColumn) => c.kind === 'number' || c.kind === 'percent';

export function cellText(value: AnalystCell | undefined, column: AnalystColumn): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value !== 'number') return value;
  return column.kind === 'percent' ? `${formatNumber(value)}%` : formatNumber(value);
}

/** Sorts numbers and dates by value, text by name, and keeps blanks together. */
export function compareCells(a: AnalystCell | undefined, b: AnalystCell | undefined, column: AnalystColumn): number {
  const rank = (v: AnalystCell | undefined): number | string => {
    if (v === null || v === undefined || v === '') return -Infinity;
    if (typeof v === 'number') return v;
    const time = column.kind === 'date' ? Date.parse(v) : NaN;
    return Number.isNaN(time) ? v : time;
  };
  const [x, y] = [rank(a), rank(b)];
  if (typeof x === 'number' && typeof y === 'number') return x === y ? 0 : x - y;
  return String(x === -Infinity ? '' : x).localeCompare(String(y === -Infinity ? '' : y), 'en', { numeric: true });
}
