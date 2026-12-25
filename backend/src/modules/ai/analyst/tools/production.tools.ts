import { CREW_OVERTIME_SQL, loadShiftCrews, manpowerOvertime, OvertimeLine } from '../../../production/services/shift-crew.util';
import type { AnalystColumn, AnalystKpi, GroupBy, Row, ToolContext, ToolResult } from '../analyst.types';
import { addDays, day, daysBetween, divisionName, monthText, num, pct, pctText, plural, qty, round2, sumBy, table, unitTotals } from '../analyst-format';
import { likeWords, MACHINE_SQL, OVERTIME_SQL, PRODUCTION_ENTRIES_CTE, PRODUCTION_FROM } from '../analyst-sql';
import { Department, departmentsOf, emptyResult, isFinalStage, periodOf, scopeText, stageRank, tool } from './tool-kit';

const VIEW = 'manufacturing.production.entries.view';

interface Figures {
  key: string; department: string; division: string | null; unit: string; entries: number;
  actual: number; target: number; targeted: number; hours: number; downtime: number;
  rejected: number; reject_kg: number; process_kg: number; actual_kg: number;
}

const GROUPS: Partial<Record<GroupBy, { sql: string; label: string }>> = {
  department: { sql: 'department', label: 'Department' },
  machine: { sql: 'machine', label: 'Machine' },
  date: { sql: 'date', label: 'Date' },
  month: { sql: "LEFT(date, 7)", label: 'Month' },
  shift: { sql: 'shift', label: 'Shift' },
  operator: { sql: 'operator', label: 'Operator' },
};

async function loadScope(ctx: ToolContext) {
  const divisions = await ctx.divisions(VIEW);
  const departments = await departmentsOf(ctx);
  const period = periodOf(ctx);
  const { machine, item } = ctx.slots;
  const params = [ctx.companyId, period.from, period.to, divisions, departments?.map((d) => d.id) ?? null, machine ?? null, likeWords(item)];
  return { divisions, departments, period, params };
}

const figuresSql = (group: string) => `
  WITH ${PRODUCTION_ENTRIES_CTE}
  SELECT ${group} AS key, department, division, unit, COUNT(DISTINCT document)::int AS entries,
         SUM(actual)::float8 AS actual, SUM(target)::float8 AS target,
         COALESCE(SUM(actual) FILTER (WHERE full_target > 0), 0)::float8 AS targeted, SUM(hours)::float8 AS hours,
         SUM(downtime)::float8 AS downtime, SUM(rejected)::float8 AS rejected, SUM(reject_kg)::float8 AS reject_kg,
         SUM(process_kg)::float8 AS process_kg, SUM(actual_kg)::float8 AS actual_kg
    FROM e GROUP BY 1, 2, 3, 4`;

/** Output of each item. The lines of an entry say what was made; the entry itself names its main item only. */
const ITEM_SQL = `
  SELECT i.item_code, i.name AS item, dep.name AS department, u.code AS unit,
         SUM(CASE WHEN l.id IS NULL THEN pe.actual_quantity ELSE l.actual_quantity END)::float8 AS actual,
         SUM(CASE WHEN l.id IS NULL THEN pe.scrap_quantity ELSE l.scrap_quantity END)::float8 AS rejected
    FROM public.production_entries pe
    JOIN public.departments dep ON dep.id = pe.department_id
    LEFT JOIN public.machines m ON m.id = pe.machine_id
    LEFT JOIN public.production_entry_items l ON l.production_entry_id = pe.id AND l.entry_kind = 'OUTPUT'
      AND l.deleted_at IS NULL AND l.is_active AND l.line_number < 1000
    LEFT JOIN public.items i ON i.id = COALESCE(l.item_id, pe.item_id)
    LEFT JOIN public.uoms u ON u.id = COALESCE(l.uom_id, pe.uom_id)
   WHERE pe.company_id = $1 AND pe.is_active = true AND pe.deleted_at IS NULL AND pe.entry_date BETWEEN $2::date AND $3::date
     AND ($4::uuid[] IS NULL OR COALESCE(pe.division_id, dep.division_id) = ANY($4::uuid[]))
     AND ($5::uuid[] IS NULL OR pe.department_id = ANY($5::uuid[]))
     AND ($6::text IS NULL OR REPLACE(UPPER(COALESCE(m.machine_code, pe.machine_no)), ' ', '') = $6)
     AND ($7::text[] IS NULL OR LOWER(CONCAT_WS(' ', i.item_code, i.name)) LIKE ALL($7::text[]))
   GROUP BY 1, 2, 3, 4 HAVING SUM(CASE WHEN l.id IS NULL THEN pe.actual_quantity ELSE l.actual_quantity END) <> 0`;

const achieved = (f: Pick<Figures, 'targeted' | 'target'>) => pct(f.targeted, f.target);
const rejectPct = (f: Pick<Figures, 'reject_kg' | 'actual_kg'>) => pct(f.reject_kg, f.actual_kg);

function addUp(rows: Figures[]): Figures {
  const total = { ...rows[0] };
  for (const key of ['entries', 'actual', 'target', 'targeted', 'hours', 'downtime', 'rejected', 'reject_kg', 'process_kg', 'actual_kg'] as const) {
    total[key] = rows.reduce((sum, r) => sum + num(r[key]), 0);
  }
  return total;
}

/** Nothing was entered for the asked days: say so and name the last day that has entries. */
async function noEntries(ctx: ToolContext, title: string, scope: string, period: { from: string; label: string }, params: unknown[], departments: Department[] | null) {
  const latestParams = [...params];
  latestParams[1] = '1900-01-01';
  latestParams[2] = ctx.today;
  const [row] = await ctx.query<{ latest: string | null }>(`SELECT MAX(pe.entry_date)::text AS latest ${PRODUCTION_FROM}`, latestParams);
  const name = departments?.length === 1 ? departments[0].name : '';
  return emptyResult(title, scope, period.label,
    row?.latest
      ? `No production entries are recorded for **${scope}** in this period (${period.label}). The latest recorded day is **${day(row.latest)}**.`
      : `No production entries are recorded for **${scope}**.`,
    row?.latest ? [`${name ? `${name} production` : 'Production by department'} on ${day(row.latest)}`] : []);
}

async function itemOutput(ctx: ToolContext, scope: string, period: { from: string; label: string }, params: unknown[], departments: Department[] | null): Promise<ToolResult> {
  const rows = await ctx.query(ITEM_SQL, params);
  const title = 'Production by item';
  if (!rows.length) return noEntries(ctx, title, scope, period, params, departments);
  const low = ctx.slots.sort === 'lowest';
  const byRejection = ctx.slots.metric === 'rejection';
  const value = (r: any) => num(byRejection ? r.rejected : r.actual);
  rows.sort((a, b) => (low ? 1 : -1) * (value(a) - value(b)));
  const units = [...new Set(rows.map((r) => r.unit))];
  const top = units.slice(0, 3).map((unit) => rows.find((r) => r.unit === unit)!);
  const data: Row[] = rows.map((r) => ({
    item: r.item, code: r.item_code, department: r.department, actual: round2(r.actual), unit: r.unit, rejected: round2(r.rejected),
  }));
  const one = new Set(rows.map((r) => r.department)).size === 1;
  return {
    title, scope, period: period.label,
    summary: top.map((r) => byRejection
      ? `**${r.item}** has the ${low ? 'lowest' : 'highest'} rejection in ${r.unit}: **${qty(r.rejected, r.unit)}** in ${r.department}.`
      : `**${r.item}** has the ${low ? 'lowest' : 'highest'} output in ${r.unit}: **${qty(r.actual, r.unit)}** in ${r.department}.`).join('\n'),
    kpis: one ? sumBy(rows, (r) => r.unit, (r) => num(r.actual)).slice(0, 3).map((t) => ({ label: 'Output', value: qty(t.total, t.unit), hint: plural(rows.length, 'item') })) : [],
    tables: [table({
      title,
      columns: [
        { key: 'item', label: 'Item' }, { key: 'code', label: 'Code' }, ...(one ? [] : [{ key: 'department', label: 'Department' }]),
        { key: 'actual', label: 'Output', kind: 'number' }, { key: 'unit', label: 'Unit' }, { key: 'rejected', label: 'Rejected', kind: 'number' },
      ],
      rows: data,
      totals: one ? unitTotals(data, 'item', 'unit', ['actual', 'rejected']) : undefined,
    })],
    notes: ['Counted from the item lines of each entry. Older entries with several items show the main item only on the entry, so their department total can be lower.'],
    followUps: ['Which machine was highest?', 'What about its rejection?', 'Top downtime reasons'],
  };
}

const productionSummary = tool({
  name: 'production_summary',
  permissions: [VIEW],
  description: 'Production output, target, achievement %, running hours, downtime hours and rejection/scrap for any dates, '
    + 'grouped by department, machine, date, month, item, shift or operator. Use metric "rejection" for scrap and rejection questions, '
    + 'and sort "highest" or "lowest" with a groupBy for "which machine was lowest".',
  async run(ctx) {
    const { departments, period, params } = await loadScope(ctx);
    const { slots } = ctx;
    const scope = scopeText(slots, departments);
    if (departments && !departments.length) {
      return emptyResult('Production', scope, period.label, `I could not find a department called **${slots.departments!.join(', ').replace(/_/g, ' ')}** in your divisions.`, ['Production by department yesterday']);
    }
    if (slots.groupBy === 'item' || slots.item) return itemOutput(ctx, scope, period, params, departments);

    const oneDepartment = departments?.length === 1 || Boolean(slots.machine);
    const days = daysBetween(period.from, period.to) + 1;
    const wanted = slots.groupBy && GROUPS[slots.groupBy] ? slots.groupBy : undefined;
    const groupBy: GroupBy = wanted
      ?? (slots.sort ? 'machine' : !oneDepartment ? 'department' : days === 1 && !slots.machine ? 'machine' : days > 62 ? 'month' : 'date');
    const rows = await ctx.query<Figures>(figuresSql(GROUPS[groupBy]!.sql), params);
    if (!rows.length) return noEntries(ctx, 'Production', scope, period, params, departments);

    const keyText = (f: Figures) => (groupBy === 'date' ? day(f.key) : groupBy === 'month' ? monthText(f.key) : f.key);
    const metric = slots.metric;
    const rejection = metric === 'rejection';
    const measure = (f: Figures): number => rejection ? (rejectPct(f) ?? -1)
      : metric === 'downtime' ? f.downtime : metric === 'hours' ? f.hours : metric === 'achievement' ? (achieved(f) ?? -1) : f.actual;
    const measureText = (f: Figures): string => rejection ? `${rejectPct(f) ?? 0}% of weight rejected (${qty(f.reject_kg, 'KG')})`
      : metric === 'downtime' ? `${qty(f.downtime, 'h')} downtime` : metric === 'hours' ? `${qty(f.hours, 'running hours')}`
        : metric === 'achievement' ? `${pctText(achieved(f))} of target` : `${qty(f.actual, f.unit)}`;
    const direction = slots.sort === 'lowest' ? 1 : -1;
    const stage = (a: Figures, b: Figures) => stageRank(a.department) - stageRank(b.department) || a.unit.localeCompare(b.unit);
    // Metres cannot be ranked against pieces, so an output ranking is kept within each stage.
    const oneScale = rejection || metric === 'downtime' || metric === 'hours' || metric === 'achievement' || new Set(rows.map((r) => r.unit)).size === 1;
    if (slots.sort) rows.sort((a, b) => (oneScale ? 0 : stage(a, b)) || direction * (measure(a) - measure(b)));
    else if (groupBy === 'date' || groupBy === 'month') rows.sort((a, b) => b.key.localeCompare(a.key) || stage(a, b));
    else rows.sort((a, b) => stage(a, b) || (rejection ? measure(b) - measure(a) : num(b.actual) - num(a.actual)));

    const names = [...new Set(rows.map((r) => r.department))];
    const perStage = names.map((name) => addUp(rows.filter((r) => r.department === name && r.unit === mainUnit(rows, name))))
      .sort(stage);
    const all = addUp(rows);
    const kpis: AnalystKpi[] = [];
    let summary: string;
    if (names.length === 1) {
      const f = perStage[0];
      const rate = achieved(f);
      const who = slots.machine ? `${names[0]} ${slots.machine}` : names[0];
      kpis.push(
        { label: `${names[0]} output`, value: qty(f.actual, f.unit), hint: f.unit === 'PCS' ? qty(f.actual / 144, 'GRS') : plural(f.entries, 'entry', 'entries') },
        { label: 'Target', value: f.target > 0 ? qty(f.target, f.unit) : 'Not set', hint: rate == null ? undefined : `${rate}% achieved`, tone: rate == null ? undefined : rate >= 90 ? 'good' : rate >= 70 ? 'warn' : 'bad' },
        rejection
          ? { label: 'Rejection', value: qty(f.reject_kg, 'KG'), hint: `${rejectPct(f) ?? 0}% of produced weight` }
          : { label: 'Running hours', value: qty(f.hours, 'h'), hint: `${qty(f.downtime, 'h')} downtime` },
      );
      if (rejection) kpis.unshift(kpis.pop()!);
      summary = rejection
        ? `**${who} rejected ${qty(f.reject_kg, 'KG')}** (${qty(f.rejected, f.unit)}), which is ${rejectPct(f) ?? 0}% of the weight it produced.${f.process_kg > 0 ? ` Process scrap was a further ${qty(f.process_kg, 'KG')}.` : ''}`
        : metric === 'downtime' ? `**${who} lost ${qty(f.downtime, 'hours')}** to downtime and ran ${qty(f.hours, 'hours')}.`
          : `**${who} produced ${qty(f.actual, f.unit)}**${f.target > 0 ? `, ${rate}% of its ${qty(f.target, f.unit)} target` : ''}.`;
    } else {
      const finals = perStage.filter((f) => isFinalStage(f.department)).slice(0, 2);
      if (rejection) {
        kpis.push({ label: 'Rejection', value: qty(all.reject_kg, 'KG'), hint: 'All stages' }, { label: 'Process scrap', value: qty(all.process_kg, 'KG') });
      } else {
        for (const f of finals) kpis.push({ label: `${f.department} output`, value: qty(f.actual, f.unit), hint: `${divisionName(f.division)} · ${pctText(achieved(f))}${achieved(f) == null ? '' : ' of target'}` });
        kpis.push({ label: 'Downtime', value: qty(all.downtime, 'h'), hint: `${qty(all.hours, 'h')} running` });
      }
      const lines = perStage.map((f) => rejection
        ? `- **${f.department}**: ${qty(f.reject_kg, 'KG')} rejected, ${rejectPct(f) ?? 0}% of weight`
        : `- **${f.department}**: ${qty(f.actual, f.unit)}${achieved(f) == null ? '' : `, ${achieved(f)}% of target`}`);
      summary = groupBy === 'department'
        ? rejection ? `**${qty(all.reject_kg, 'KG')} was rejected** across ${plural(names.length, 'stage')}. ${[...perStage].sort((a, b) => b.reject_kg - a.reject_kg)[0].department} is the largest part.`
          : `**${plural(names.length, 'stage')} reported production.**${spread(perStage)}`
        : lines.join('\n');
    }
    if ((slots.sort || groupBy === 'machine') && groupBy !== 'department' && rows.length > 1) {
      const ranked = [...rows].filter((r) => measure(r) >= 0 && r.key !== 'Not recorded').sort((a, b) => measure(b) - measure(a));
      const label = (f: Figures) => keyText(f) + (names.length > 1 ? ` (${f.department})` : '');
      if (!oneScale && slots.sort) {
        const firsts = names.sort((a, b) => stageRank(a) - stageRank(b)).map((name) => rows.find((r) => r.department === name && r.key !== 'Not recorded')).filter((r): r is Figures => Boolean(r));
        summary = `**${slots.sort === 'lowest' ? 'Lowest' : 'Highest'} ${GROUPS[groupBy]!.label.toLowerCase()} in each stage**\n${firsts.map((r) => `- **${r.department}**: ${keyText(r)}, ${measureText(r)}`).join('\n')}`;
      } else if (ranked.length > 1 && oneScale) {
        const best = ranked[0];
        const worst = ranked[ranked.length - 1];
        const line = slots.sort === 'lowest'
          ? `**${label(worst)} was lowest** at ${measureText(worst)}. ${label(best)} was highest at ${measureText(best)}.`
          : `**${label(best)} was highest** at ${measureText(best)}. ${label(worst)} was lowest at ${measureText(worst)}.`;
        summary = slots.sort ? `${line}\n${summary}` : `${summary}\n${line}`;
      }
    }

    const showDepartment = groupBy !== 'department' && names.length > 1;
    const columns: AnalystColumn[] = [
      { key: 'key', label: GROUPS[groupBy]!.label, kind: groupBy === 'date' ? 'date' : 'text' },
      ...(showDepartment ? [{ key: 'department', label: 'Department' }] : []),
      { key: 'actual', label: 'Output', kind: 'number' }, { key: 'unit', label: 'Unit' },
      ...(rejection
        ? [{ key: 'rejected', label: 'Rejected', kind: 'number' }, { key: 'rejectKg', label: 'Rejected KG', kind: 'number' }, { key: 'rejectPct', label: 'Rejection %', kind: 'percent' }, { key: 'processKg', label: 'Process scrap KG', kind: 'number' }]
        : [{ key: 'target', label: 'Target', kind: 'number' }, { key: 'achievement', label: 'Achieved', kind: 'percent' }, { key: 'hours', label: 'Running h', kind: 'number' }, { key: 'downtime', label: 'Downtime h', kind: 'number' }, { key: 'rejectKg', label: 'Rejected KG', kind: 'number' }]) as AnalystColumn[],
    ];
    const toRow = (f: Figures): Row => ({
      key: keyText(f), department: f.department, actual: round2(f.actual), unit: f.unit,
      target: f.target > 0 ? round2(f.target) : null, achievement: achieved(f), hours: round2(f.hours), downtime: round2(f.downtime),
      rejected: round2(f.rejected), rejectKg: round2(f.reject_kg), rejectPct: rejectPct(f), processKg: round2(f.process_kg),
    });
    const units = [...new Set(rows.map((r) => r.unit))];
    const totals = names.length === 1 && rows.length > 1
      ? units.map((unit) => ({ ...toRow(addUp(rows.filter((r) => r.unit === unit))), key: 'Total' })) : undefined;
    const notes = names.length > 1 && !rejection ? ['Stage outputs are not added together, because the same material passes from one stage to the next.'] : [];
    const second = rows.filter((r) => r.unit !== mainUnit(rows, r.department) && r.actual > 0);
    if (second.length && !rejection) {
      notes.push(`Also produced, and not in the headline because the unit differs: ${names.flatMap((name) => sumBy(second.filter((r) => r.department === name), (r) => r.unit, (r) => r.actual).map((t) => `${name} ${qty(t.total, t.unit)}`)).join(', ')}.`);
    }
    if (!period.explicit) notes.push('No dates were given, so this covers the current month to date.');
    if (days === 1 && groupBy === 'department' && !departments) {
      // A stage that works most days but has no entry yet would otherwise be missed in silence.
      const recent = await ctx.query<{ name: string }>(`SELECT DISTINCT dep.name ${PRODUCTION_FROM}`, [params[0], addDays(period.from, -7), ...params.slice(2)]);
      const missing = recent.map((r) => r.name).filter((name) => !names.includes(name)).sort((a, b) => stageRank(a) - stageRank(b));
      if (missing.length) notes.unshift(`No entries are recorded for ${missing.join(' and ')} on this day.`);
    }
    const here = names.length === 1 ? names[0] : '';
    return {
      title: rejection ? 'Rejection and scrap' : `Production by ${GROUPS[groupBy]!.label.toLowerCase()}`,
      scope, period: period.label, summary, kpis, notes,
      headline: names.length !== 1 ? undefined : rejection ? { value: perStage[0].reject_kg, unit: 'KG', what: 'Rejection' } : { value: perStage[0].actual, unit: perStage[0].unit, what: 'Output' },
      tables: [table({ title: `${here ? `${here} by` : 'By'} ${GROUPS[groupBy]!.label.toLowerCase()}`, columns, rows: rows.map(toRow), totals }, slots.limit)],
      followUps: [
        rejection ? 'Which machine was highest?' : 'What about its rejection?',
        groupBy === 'machine' ? 'Show it by item' : 'Which machine was lowest?',
        here ? `Top downtime reasons in ${here} this month` : 'Top downtime reasons this week',
      ],
    };
  },
});

/** Which stage came closest to its target and which fell furthest short. */
function spread(stages: Figures[]): string {
  const rated = stages.filter((f) => achieved(f) != null).sort((a, b) => achieved(b)! - achieved(a)!);
  if (rated.length < 2) return '';
  const [best, worst] = [rated[0], rated[rated.length - 1]];
  return ` ${best.department} did best against its target at ${achieved(best)}%, and ${worst.department} was lowest at ${achieved(worst)}%.`;
}

function mainUnit(rows: Figures[], department: string): string {
  const own = rows.filter((r) => r.department === department);
  return [...own].sort((a, b) => own.filter((r) => r.unit === b.unit).length - own.filter((r) => r.unit === a.unit).length)[0].unit;
}

const DOWNTIME_GROUPS: Partial<Record<GroupBy, { sql: string; label: string }>> = {
  reason: { sql: 'reason', label: 'Reason' }, machine: { sql: 'machine', label: 'Machine' },
  department: { sql: 'department', label: 'Department' }, date: { sql: 'date', label: 'Date' }, shift: { sql: 'shift', label: 'Shift' },
};

const downtimeReasons = tool({
  name: 'downtime_reasons',
  permissions: [VIEW],
  description: 'Production downtime hours by reason (default), machine, department, shift or date for any dates.',
  async run(ctx) {
    const { departments, period, params } = await loadScope(ctx);
    const { slots } = ctx;
    const scope = scopeText(slots, departments);
    const groupBy: GroupBy = slots.groupBy && DOWNTIME_GROUPS[slots.groupBy] ? slots.groupBy : 'reason';
    // The lines of an entry give the reasons; what they leave uncovered falls back to the reason on the entry.
    const rows = departments && !departments.length ? [] : await ctx.query<{ reason: string; machine: string; department: string; date: string; shift: string; hours: number; entry: string }>(`
      WITH scoped AS (
        SELECT pe.id, pe.downtime_hours::float8 AS hours, pe.downtime_reason_id, pe.downtime_reason, pe.entry_date::text AS date,
               dep.name AS department, COALESCE(sh.name, 'Not recorded') AS shift, ${MACHINE_SQL} AS machine
        ${PRODUCTION_FROM} AND pe.downtime_hours > 0
      ), named AS (
        SELECT s.*, COALESCE(NULLIF(TRIM(r.name), ''), NULLIF(TRIM(s.downtime_reason), '')) AS own
          FROM scoped s LEFT JOIN public.downtime_reasons r ON r.id = s.downtime_reason_id
      ), lines AS (
        SELECT l.production_entry_id AS id, l.downtime_hours::float8 AS hours,
               COALESCE(NULLIF(TRIM(r.name), ''), NULLIF(TRIM(l.downtime_reason), '')) AS reason,
               SUM(l.downtime_hours::float8) OVER (PARTITION BY l.production_entry_id) AS total
          FROM public.production_entry_downtimes l JOIN scoped s ON s.id = l.production_entry_id
          LEFT JOIN public.downtime_reasons r ON r.id = l.downtime_reason_id WHERE l.downtime_hours > 0
      )
      SELECT n.id AS entry, n.machine, n.department, n.date, n.shift, COALESCE(l.reason, n.own, 'Not specified') AS reason,
             l.hours * LEAST(1, n.hours / l.total) AS hours
        FROM lines l JOIN named n ON n.id = l.id
      UNION ALL
      SELECT n.id, n.machine, n.department, n.date, n.shift, COALESCE(n.own, 'Not specified'), n.hours - COALESCE(t.total, 0)
        FROM named n LEFT JOIN (SELECT id, MAX(total) AS total FROM lines GROUP BY id) t ON t.id = n.id
       WHERE n.hours - COALESCE(t.total, 0) > 0.005`, params);
    if (!rows.length) {
      return emptyResult('Downtime', scope, period.label, `No downtime is recorded on the production entries of **${scope}** (${period.label}).`, ['Open breakdown job cards', 'Top downtime reasons this month']);
    }
    const groups = new Map<string, { name: string; hours: number; entries: Set<string>; machines: Map<string, number>; reasons: Map<string, number> }>();
    for (const r of rows) {
      const name = String(r[groupBy as 'reason']);
      const id = name.toLowerCase();
      const g = groups.get(id) ?? { name, hours: 0, entries: new Set<string>(), machines: new Map<string, number>(), reasons: new Map<string, number>() };
      g.hours += r.hours;
      g.entries.add(r.entry);
      g.machines.set(r.machine, (g.machines.get(r.machine) ?? 0) + r.hours);
      g.reasons.set(r.reason, (g.reasons.get(r.reason) ?? 0) + r.hours);
      groups.set(id, g);
    }
    const total = rows.reduce((sum, r) => sum + r.hours, 0);
    const lead = (map: Map<string, number>) => [...map].sort((a, b) => b[1] - a[1])[0][0];
    const list = [...groups.values()].sort((a, b) => (slots.sort === 'lowest' ? a.hours - b.hours : b.hours - a.hours));
    const label = DOWNTIME_GROUPS[groupBy]!.label;
    const name = (g: { name: string }) => (groupBy === 'date' ? day(g.name) : g.name);
    const byReason = groupBy === 'reason';
    const mainOf = (field: 'machine' | 'reason') => lead(rows.reduce((map, r) => map.set(r[field], (map.get(r[field]) ?? 0) + r.hours), new Map<string, number>()));
    const top = list.slice(0, 3);
    return {
      title: `Downtime by ${label.toLowerCase()}`, scope, period: period.label,
      summary: `**${qty(total, 'hours')} were lost** on ${plural(new Set(rows.map((r) => r.entry)).size, 'entry', 'entries')}.\n`
        + top.map((g) => `- **${name(g)}**: ${qty(g.hours, 'h')}, ${pct(g.hours, total)}% of the total`).join('\n'),
      kpis: [
        { label: 'Total downtime', value: qty(total, 'h') },
        { label: slots.sort === 'lowest' ? 'Least downtime' : byReason ? 'Main reason' : 'Most downtime', value: name(list[0]), hint: qty(list[0].hours, 'h') },
        groupBy === 'machine' ? { label: 'Main reason', value: mainOf('reason') } : { label: 'Most affected machine', value: mainOf('machine') },
      ],
      tables: [table({
        title: `Downtime by ${label.toLowerCase()}`,
        columns: [
          { key: 'name', label }, { key: 'hours', label: 'Hours', kind: 'number' }, { key: 'share', label: 'Share', kind: 'percent' },
          { key: 'entries', label: 'Entries', kind: 'number' }, { key: 'lead', label: byReason ? 'Most affected machine' : 'Main reason' },
        ],
        rows: list.map((g) => ({ name: name(g), hours: round2(g.hours), share: pct(g.hours, total), entries: g.entries.size, lead: lead(byReason ? g.machines : g.reasons) })),
        totals: [{ name: 'Total', hours: round2(total), share: 100, entries: new Set(rows.map((r) => r.entry)).size }],
      }, slots.limit)],
      notes: period.explicit ? [] : ['No dates were given, so this covers the current month to date.'],
      followUps: [byReason ? 'Show downtime by machine' : 'Show downtime by reason', 'Open breakdown job cards', 'Maintenance cost this month'],
    };
  },
});

const overtime = tool({
  name: 'overtime_manhours',
  permissions: [VIEW],
  description: 'Overtime in Man-Hours of people (each person once per day, crews once per shift), by operator, plus the extra machine hours.',
  async run(ctx) {
    const { departments, period, params } = await loadScope(ctx);
    const scope = scopeText(ctx.slots, departments);
    const rows = departments && !departments.length ? [] : await ctx.query<OvertimeLine & { department: string }>(`
      SELECT pe.id, pe.entry_date::text AS date, pe.shift_id AS "shiftId", pe.department_id AS "departmentId", dep.name AS department,
             pe.operator_name AS "operatorName",
             CASE WHEN pe.machine_no ILIKE 'HAND-PACK%' THEN NULL ELSE COALESCE(pe.machine_id::text, NULLIF(LOWER(TRIM(pe.machine_no)), '')) END AS machine,
             (${OVERTIME_SQL})::float8 AS hours
      ${PRODUCTION_FROM} AND (${OVERTIME_SQL} > 0 OR ${CREW_OVERTIME_SQL})`, params);
    if (!rows.length) {
      return emptyResult('Overtime', scope, period.label, `No overtime is recorded for **${scope}** (${period.label}).`, ['Overtime this month', 'Production by department yesterday']);
    }
    const crews = await loadShiftCrews({ query: ctx.query }, ctx.companyId, rows);
    const all = manpowerOvertime(rows, crews);
    const people = [...all.people].sort((a, b) => b.hours - a.hours);
    const stages = [...new Set(rows.map((r) => r.department))].sort((a, b) => stageRank(a) - stageRank(b))
      .map((name) => ({ name, ...manpowerOvertime(rows.filter((r) => r.department === name), crews) }));
    const tables = [table({
      title: 'Overtime by person',
      columns: [{ key: 'name', label: 'Operator' }, { key: 'hours', label: 'Man-Hours', kind: 'number' }, { key: 'days', label: 'Days', kind: 'number' }],
      rows: people.map((p) => ({ name: p.name, hours: p.hours, days: p.days })),
      totals: [{ name: 'Total', hours: all.manHours }],
    }, ctx.slots.limit)];
    if (stages.length > 1) {
      tables.unshift(table({
        title: 'Overtime by department',
        columns: [{ key: 'name', label: 'Department' }, { key: 'hours', label: 'Man-Hours', kind: 'number' }, { key: 'people', label: 'People', kind: 'number' }, { key: 'machine', label: 'Extra machine h', kind: 'number' }],
        rows: stages.map((s) => ({ name: s.name, hours: s.manHours, people: s.operators, machine: s.machineHours })),
      }));
    }
    return {
      title: 'Overtime Man-Hours', scope, period: period.label,
      summary: `**${qty(all.manHours, 'Man-Hours')} of overtime** by ${plural(all.operators, 'person', 'people')}.`
        + (people[0] ? ` ${people[0].name} worked the most, ${qty(people[0].hours, 'h')} over ${plural(people[0].days, 'day')}.` : ''),
      kpis: [
        { label: 'Overtime', value: qty(all.manHours, 'Man-Hours'), hint: 'Each person once per day' },
        { label: 'People', value: String(all.operators) },
        { label: 'Extra machine run', value: qty(all.machineHours, 'h'), hint: plural(all.machines, 'machine') },
      ],
      tables,
      notes: ['An operator who ran several machines on one day is counted once, so Man-Hours are not the sum of the machine hours.',
        ...(stages.length > 1 ? ['Someone who worked in two departments on one day appears in both, so department figures can add up to more than the total.'] : [])],
      followUps: ['Overtime last month', 'Production by operator', 'Top downtime reasons this week'],
    };
  },
});

export const productionTools = [productionSummary, downtimeReasons, overtime];
