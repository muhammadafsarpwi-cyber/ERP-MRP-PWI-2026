import api from '../../services/api';
import { resolvePackConfig } from '../../pages/sales/orderCommandFilters.util';
import { classifyShift, masterRateOf, proRataTarget, type ReportRowSource } from '../../pages/production/entries/dailyProductionReport';
import { effectiveRunning } from '../../pages/production/entries/downtimeHours';
import { entryOvertimeHours } from '../../pages/production/entries/overtimeHours';

export const divisions = { 'DIV-001-SPI': 'Spoke Division', 'DIV-002-CCD': 'Control Cable Division' };
export type Division = keyof typeof divisions;
export type Filters = { division: Division | 'All'; shift: 'All' | 'Day' | 'Night'; from: string; to: string };
export const views = ['Overview', 'Department Targets', 'Machine Output'] as const;
export type View = typeof views[number];
export const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
export const pct = (n: number | null) => n == null ? '—' : fmt(n) + '%';
export const ratio = (a: number, b: number) => b > 0 ? a / b * 100 : null;
export const datePKT = (date = new Date()) => date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' });
export const stamp = (date: Date) => Number.isFinite(date.getTime())
  ? date.toLocaleString('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) + ' PKT' : '—';

interface Org { id: string; divisionCode?: string; code?: string }
interface Machine {
  id: string; machineCode: string; divisionId?: string; division?: ReportRowSource['division'];
  department?: ReportRowSource['department']; status?: string;
}
interface Entry extends ReportRowSource {
  id: string; divisionId: string; machineId?: string; createdAt: string;
  section?: { name?: string };
}
export interface Line {
  key: string; division: Division; unit: string; stage: string; machine: string; machineKey?: string;
  item: string; shift: string; date: string; timestamp: string; operator: string;
  actual: number; target: number; scrap: number;
}
export interface Bucket {
  key: string; division: Division; unit: string; stage: string; actual: number; scrap: number;
  target: number; plannedActual: number; days: Set<string>;
}
const orders = {
  'DIV-001-SPI': [/straight/i, /swag/i, /^(?!.*plat|.*pack).*spoke/i, /plat/i, /pack/i],
  'DIV-002-CCD': [/flatten/i, /spiral/i, /pvc/i, /^(?!.*cut).*pack/i, /cut/i],
};
const rank = (b: Bucket) => {
  const index = orders[b.division].findIndex(re => re.test(b.stage));
  return index < 0 ? 99 : index;
};

function normalizeUnit(value?: string | null) {
  const unit = value?.trim().toUpperCase() || '';
  if (/^(MTRS?|METERS?)$/.test(unit)) return 'M';
  if (/^(PC|PIECES?)$/.test(unit)) return 'PCS';
  if (/^KGS?$/.test(unit)) return 'KG';
  return unit;
}

async function pages<T extends { id: string }>(url: string, params: object, signal: AbortSignal) {
  const rows = new Map<string, T>();
  for (let page = 1; ; page++) {
    const result = await api.get<T[] | { data: T[]; total?: number; totalPages?: number }>(
      url, { ...params, page }, { signal });
    const data = Array.isArray(result) ? result : result.data;
    if (!Array.isArray(data)) throw new Error('Invalid list response');
    const before = rows.size;
    data.forEach(row => rows.set(row.id, row));
    if (Array.isArray(result) || (result.total != null ? rows.size >= result.total : page >= (result.totalPages ?? 1))) break;
    if (before === rows.size) throw new Error('Incomplete production data');
  }
  return Array.from(rows.values());
}

export async function loadProduction(filters: Filters, signal: AbortSignal) {
  const [orgs, machines, entries] = await Promise.all([
    pages<Org>('/divisions', {}, signal).catch(() => null),
    pages<Machine>('/machines', { limit: 100 }, signal).catch(() => null),
    pages<Entry>('/production/entries', { dateFrom: filters.from, dateTo: filters.to,
      status: 'COMPLETED', limit: 2000 }, signal),
  ]);
  const codes = new Map(orgs?.map(d => [d.id, d.divisionCode || d.code]));
  const equipment = new Map(machines?.map(m => [m.id, m]));
  const lines: Line[] = [];
  let excluded = 0;
  for (const row of entries) {
    const machine = equipment.get(row.machineId || '');
    const code = row.division?.divisionCode || codes.get(row.divisionId) || machine?.division?.divisionCode;
    if (code !== 'DIV-001-SPI' && code !== 'DIV-002-CCD') { excluded++; continue; }
    const shift = row.shift ? (classifyShift(row.shift) === 'NIGHT' ? 'Night' : 'Day') : 'Unassigned';
    const date = row.entryDate?.slice(0, 10) || '';
    if ((filters.division !== 'All' && code !== filters.division) ||
        (filters.shift !== 'All' && filters.shift !== shift) || date < filters.from || date > filters.to) continue;
    const stage = row.department?.name || machine?.department?.name || row.section?.name || 'Unassigned';
    const machineCode = row.machine?.machineCode || machine?.machineCode || row.machineNo || '—';
    const children = row.nestedItems || [];
    const unit = normalizeUnit(row.uom?.code || children[0]?.uomCode);
    const childUnits = children.map(item => normalizeUnit(item.uomCode) || unit);
    if (!unit || childUnits.includes('') || (code === 'DIV-002-CCD' &&
        [unit, ...childUnits].some(u => /^(CTN|CARTONS?)$/.test(u)))) { excluded++; continue; }
    const items = children.map(item => item.itemName || item.itemCode).filter(Boolean);
    const hours = effectiveRunning(Number(row.runningHours || 0), Number(row.downtimeHours || 0),
      Number(row.shift?.plannedHours || 0), entryOvertimeHours(row));
    const rate = masterRateOf(row);
    const target = proRataTarget(row.targetQuantity, hours, rate).target;
    const base = {
      date, division: code as Division, stage, shift, machine: machineCode,
      machineKey: row.machineId || (machineCode !== '—' && !/^HAND-PACK/i.test(machineCode) ? code + machineCode : undefined),
      timestamp: stamp(new Date(row.createdAt)), operator: row.operatorName || '—',
    };
    // A document target belongs only to its header unit, never to every output.
    if (childUnits.some(u => u !== unit)) {
      const outputs = new Map<string, Line>();
      children.forEach((child, index) => {
        const childUnit = childUnits[index];
        const output = outputs.get(childUnit) ?? {
          ...base, key: row.id + '/' + childUnit, unit: childUnit, item: '',
          actual: 0, scrap: 0, target: childUnit === unit ? target : 0,
        };
        output.item += (output.item ? ' · ' : '') + (child.itemName || child.itemCode || '—');
        output.actual += Number(child.actualQuantity) || 0;
        output.scrap += Number(child.scrapQuantity) || 0;
        outputs.set(childUnit, output);
      });
      lines.push(...Array.from(outputs.values()));
    } else {
      lines.push({
        ...base, key: row.id, unit, item: items.join(' · ') || row.item?.name || row.item?.itemCode || '—',
        actual: Number(row.actualQuantity) || 0, scrap: Number(row.scrapQuantity) || 0, target,
      });
    }
  }
  const warnings = [
    !machines && 'Machine details are limited to production entries.',
    !orgs && 'Division details are limited to production entries.',
    excluded > 0 && fmt(excluded) + ' entries outside the supported divisions or units were excluded.',
  ].filter(Boolean).join(' ');
  const departments = new Map<string, { division: Division; stage: string }>();
  for (const m of machines || []) {
    const division = m.division?.divisionCode || codes.get(m.divisionId || '');
    const stage = m.department?.name?.trim();
    if (!stage || m.status !== 'ACTIVE' || (division !== 'DIV-001-SPI' && division !== 'DIV-002-CCD')) continue;
    if (filters.division !== 'All' && filters.division !== division) continue;
    departments.set(division + '|' + stage, { division, stage });
  }
  return { filters, lines, departments: Array.from(departments.values()), warnings, loaded: stamp(new Date()) };
}

export type Snapshot = Awaited<ReturnType<typeof loadProduction>>;

function group(lines: Line[], byStage: boolean) {
  const groups = new Map<string, Bucket>();
  for (const row of lines) {
    const stage = byStage ? row.stage : '';
    const key = [row.division, stage, row.unit].join('|');
    const b = groups.get(key) ?? { key, division: row.division, unit: row.unit, stage, days: new Set<string>(),
      actual: 0, target: 0, plannedActual: 0, scrap: 0 };
    b.actual += row.actual;
    b.scrap += row.scrap;
    b.target += row.target;
    if (row.target > 0) b.plannedActual += row.actual;
    b.days.add(row.date);
    groups.set(key, b);
  }
  return Array.from(groups.values()).sort(compareBuckets);
}

function compareBuckets(a: Bucket, b: Bucket) {
  return a.division.localeCompare(b.division) || rank(a) - rank(b) || a.stage.localeCompare(b.stage) || a.unit.localeCompare(b.unit);
}

export function summarize(lines: Line[], departments: Snapshot['departments'] = []) {
  const units = group(lines, false);
  const stages = group(lines, true);
  for (const { division, stage } of departments) {
    if (!stages.some(b => b.division === division && b.stage === stage)) {
      stages.push({ division, stage, key: division + '|' + stage, unit: '', actual: 0, target: 0,
        plannedActual: 0, scrap: 0, days: new Set() });
    }
  }
  stages.sort(compareBuckets);
  // Average like-unit rates, never raw quantities in different dimensions.
  const mean = (values: (number | null)[]) => {
    const valid = values.filter((n): n is number => n != null);
    return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
  };
  return {
    units, stages,
    achievement: mean(units.map(b => ratio(b.plannedActual, b.target))),
    rejection: mean(units.map(b => ratio(b.scrap, b.actual + b.scrap))),
    machines: new Set(lines.filter(l => l.actual > 0 && l.machineKey).map(l => l.machineKey)).size,
  };
}
export type Summary = ReturnType<typeof summarize>;
export function secondary(b: Bucket) {
  if (b.division === 'DIV-001-SPI' && b.unit === 'GRS') return fmt(b.actual * 144) + ' PCS';
  if (b.division === 'DIV-002-CCD' && b.unit === 'M') {
    const pack = resolvePackConfig(b.unit, b.division);
    return '≈ ' + fmt(b.actual / pack.defaultPackSize) + ' ' + pack.packUnitLabel + ' at ' + fmt(pack.defaultPackSize) + ' M';
  }
  return '';
}
