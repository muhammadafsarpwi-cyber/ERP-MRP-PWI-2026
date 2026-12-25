import { departmentKey } from '../../utils/department-match.util';
import type { AnalystTool, Slots, ToolContext, ToolResult } from '../analyst.types';
import { day, divisionName, weekday } from '../analyst-format';

/** The caller may use the tool, but holds no division it can read. */
export class AccessDenied extends Error {}

export const tool = (definition: AnalystTool): AnalystTool => definition;

/** The asked dates, else this month to date. The answer always says which one it used. */
export function periodOf(ctx: ToolContext, fallback: 'month' | 'all' = 'month'): { from: string; to: string; label: string; explicit: boolean } {
  const { from, to, periodLabel } = ctx.slots;
  if (from && to) return { from, to, label: periodText(from, to, periodLabel), explicit: true };
  if (fallback === 'all') return { from: '1900-01-01', to: '2999-12-31', label: 'All dates', explicit: false };
  const start = `${ctx.today.slice(0, 8)}01`;
  return { from: start, to: ctx.today, label: periodText(start, ctx.today, 'This month to date'), explicit: false };
}

export function periodText(from: string, to: string, name?: string): string {
  const dates = from === to ? weekday(from) : `${day(from)} – ${day(to)}`;
  return name ? `${name}, ${dates}` : dates;
}

export interface Department { id: string; name: string; division: string | null; key: string | null }

/** Manufacturing order of the stages, as fixed in the PWI working standards. */
const STAGES = ['straightener', 'swagging', 'spoke', 'spoke plating', 'spoke packing', 'flattening', 'spiral', 'pvc', 'packing', 'cutting & packing'];
export const stageRank = (name: string): number => {
  const i = STAGES.indexOf(name.trim().toLowerCase());
  return i < 0 ? STAGES.length : i;
};
export const isFinalStage = (name: string): boolean => /pack/i.test(name);

/** Departments named in the question. `null` = none was named, `[]` = named but not found. */
export async function departmentsOf(ctx: ToolContext): Promise<Department[] | null> {
  const keys = ctx.slots.departments;
  if (!keys?.length) return null;
  const rows = await ctx.query<{ id: string; name: string; division: string | null }>(
    `SELECT d.id, d.name, v.division_code AS division FROM public.departments d
       LEFT JOIN public.divisions v ON v.id = d.division_id
      WHERE d.company_id = $1 AND ($2::text IS NULL OR v.division_code = $2)`,
    [ctx.companyId, ctx.slots.division ?? null],
  );
  return rows.map((r) => ({ ...r, key: departmentKey(r.name) })).filter((r) => (r.key && keys.includes(r.key)) || keys.includes(r.name.trim().toLowerCase()));
}

/** `Spiral, machine SP-05, item "WIP-CS-002"`. */
export function scopeText(slots: Slots, departments?: Department[] | null): string {
  const parts = [
    departments?.length ? [...new Set(departments.map((d) => d.name))].join(' and ')
      : slots.departments?.length ? slots.departments.join(' and ').replace(/_/g, ' ')
        : slots.division ? `${divisionName(slots.division)} division` : 'All divisions',
    slots.machine && `machine ${slots.machine}`,
    slots.item && `item “${slots.item}”`,
    slots.customer && `customer “${slots.customer}”`,
    slots.supplier && `supplier “${slots.supplier}”`,
    slots.warehouse && `warehouse “${slots.warehouse}”`,
    slots.document,
  ];
  return parts.filter(Boolean).join(', ');
}

export function emptyResult(title: string, scope: string, period: string, summary: string, followUps: string[] = []): ToolResult {
  return { title, scope, period, summary, kpis: [], tables: [], notes: [], followUps, empty: true };
}
