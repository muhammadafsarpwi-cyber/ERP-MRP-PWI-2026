import type { ProductionEntryRow } from '../../pages/production/entries/EntryList';
import api from '../../services/api';
import { computeLockedPackingTarget } from '../../pages/production/packing/packingTargetConfig';
import { classifyShift, masterRateOf, STANDARD_SHIFT_HOURS, type ReportRowSource } from '../../pages/production/entries/dailyProductionReport';
import { effectiveRunning } from '../../pages/production/entries/downtimeHours';

export const divisions = { 'DIV-001-SPI': 'Spoke Division', 'DIV-002-CCD': 'Control Cable Division' };
export type Division = keyof typeof divisions;
export function stageLabel(division: Division, stage: string) {
  return division === 'DIV-002-CCD' && /^(?:(?:spoke|hand)\s+)?packing$/i.test(stage.trim())
    ? 'Packing' : stage;
}
export type Filters = { division: Division | 'All'; shift: 'All' | 'Day' | 'Night'; from: string; to: string };
export const views = ['Overview', 'Department Targets', 'Machine Output', 'Downtime Analysis'] as const;
export type View = typeof views[number];
export const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
export const pct = (n: number | null) => n == null ? '—' : fmt(n) + '%';
export const ratio = (a: number, b: number) => b > 0 ? a / b * 100 : null;
export const datePKT = (date = new Date()) => date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' });
export const stamp = (date: Date) => Number.isFinite(date.getTime())
  ? date.toLocaleString('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) + ' PKT' : '—';

interface Machine {
  id: string; name?: string; machineCode: string; divisionId?: string; division?: ReportRowSource['division'];
  department?: ReportRowSource['department']; status?: string;
}
type Rate = number | string | null;
type Weights = {
  weightPerPiece?: Rate; weightPerGross?: Rate;
  weightPerMeter?: Rate; finishedWeightPerMeter?: Rate;
};
export interface StopDetail {
  id?: string;
  reason?: string | null;
  minutes?: number | string;
  downtimeMinutes?: number | string;
  downtimeHours?: number | string;
  downtimeReason?: { name?: string } | string | null;
  downtimeReasonText?: string | null;
  remarks?: string | null;
}
export interface TimeRecord extends StopDetail {
  // Keep the original list row for the register's date tree, once per entry.
  source: ProductionEntryRow;
  range: Pick<Filters, 'from' | 'to'>;
  id: string; division: Division; stage: string; machine: string; machineKey: string;
  shift: string; shiftKey: string; date: string; operator: string; overtime: number;
  downtimes?: StopDetail[];
}
interface Entry extends ReportRowSource {
  downtimeMinutes?: number | string;
  downtimeReason?: StopDetail['downtimeReason'];
  downtimes?: StopDetail[];
  item?: (NonNullable<ReportRowSource['item']> & Weights) | null;
  nestedItems?: (NonNullable<ReportRowSource['nestedItems']>[number] & Weights)[] | null;
  id: string; entryNumber?: string; divisionId: string; machineId?: string; shiftId?: string; createdAt: string;
  section?: { name?: string };
}
export interface Line {
  key: string; division: Division; unit: string; stage: string; machine: string; machineKey?: string;
  item: string; shift: string; date: string; timestamp: string; operator: string;
  actual: number; target: number; scrap: number;
  entryId: string; entryNumber?: string; shiftKey: string; machineName?: string;
  running: number | null; downtime: number | null; overtime: number;
  convertedKg: number | null;
  partialWeight?: boolean;
  kgRate?: number | null;
  slot: string;
  baseTarget: number;
  overtimeTarget: number;
  overtimeFraction: number;
}

function positive(value?: Rate) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function convertedKg(qty: number, unit: string, item?: Weights | null): number | null {
  if (!qty) return 0;
  if (unit === 'PCS' || unit === 'GRS') {
    const kgPerPiece = positive(item?.weightPerPiece) || positive(item?.weightPerGross) / 144;
    return kgPerPiece ? qty * (unit === 'GRS' ? 144 : 1) * kgPerPiece : null;
  }
  const kgPerMeter = positive(item?.weightPerMeter) || positive(item?.finishedWeightPerMeter);
  return unit === 'M' && kgPerMeter ? qty * kgPerMeter : null;
}
export interface Bucket {
  key: string; division: Division; unit: string; stage: string; actual: number; scrap: number;
  target: number; days: Set<string>;
}
const orders = {
  'DIV-001-SPI': [/straight/i, /swag/i, /^(?!.*plat|.*pack|.*thread).*spoke/i, /thread/i, /plat/i, /pack/i],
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
  if (/^(GROSS|GRS)$/.test(unit)) return 'GRS';
  if (/^KGS?$/.test(unit)) return 'KG';
  return unit;
}

export async function pages<T extends { id: string }>(url: string, params: { limit: number } & Record<string, unknown>, signal: AbortSignal, silent = false) {
  const rows = new Map<string, T>();
  for (let page = 1; ; page++) {
    const result = await api.get<T[] | { data: T[]; total?: number; totalPages?: number }>(
      url, { ...params, page }, { signal, silent });
    const data = Array.isArray(result) ? result : result.data;
    if (!Array.isArray(data)) throw new Error('Invalid list response');
    const before = rows.size;
    data.forEach(row => rows.set(row.id, row));
    const complete = Array.isArray(result) ? data.length < params.limit
      : result.total != null ? rows.size >= result.total : page >= (result.totalPages ?? 1);
    if (complete) break;
    if (before === rows.size) throw new Error('Incomplete production data');
  }
  return Array.from(rows.values());
}

export async function loadProduction(filters: Filters, signal: AbortSignal, divisionId?: string) {
  const scope = divisionId ? { divisionId } : {};
  const [machines, entries] = await Promise.all([
    pages<Machine>('/machines', { ...scope, limit: 100 }, signal).catch(() => null),
    pages<Entry & ProductionEntryRow>('/production/entries', { ...scope, dateFrom: filters.from, dateTo: filters.to,
      limit: 2000 }, signal),
  ]);
  const codes = new Map<string, string>();
  if (divisionId && filters.division !== 'All') codes.set(divisionId, filters.division);
  for (const record of [...(machines ?? []), ...entries]) {
    if (record.divisionId && record.division?.divisionCode) codes.set(record.divisionId, record.division.divisionCode);
  }
  const equipment = new Map(machines?.map(m => [m.id, m]));
  const lines: Line[] = [];
  const times: TimeRecord[] = [];
  const machineTimes: TimeRecord[] = [];
  const spokePackingShifts = new Map<string, { hours: number; batches: Line[] }>();
  let excluded = 0;
  for (const row of entries) {
    const machine = equipment.get(row.machineId || '');
    const code = row.division?.divisionCode || codes.get(row.divisionId) || machine?.division?.divisionCode;
    if (code !== 'DIV-001-SPI' && code !== 'DIV-002-CCD') { excluded++; continue; }
    const shift = row.shift ? (classifyShift(row.shift) === 'NIGHT' ? 'Night' : 'Day') : 'Unassigned';
    const date = row.entryDate?.slice(0, 10) || '';
    if ((filters.division !== 'All' && code !== filters.division) ||
        (filters.shift !== 'All' && filters.shift !== shift) || date < filters.from || date > filters.to) continue;
    const stage = stageLabel(code, row.department?.name || machine?.department?.name || row.section?.name || 'Unassigned');
    const machineCode = row.machine?.machineCode || machine?.machineCode || row.machineNo || '—';
    // Time belongs to the entry, independent of the number or units of its outputs.
    const overtime = positive(row.overtimeHours);
    const shiftKey = date + '|' + (row.shiftId || shift);
    const station = !row.machineId && (machineCode === '—' || /^HAND-PACK/i.test(machineCode))
      ? 'Unassigned' : machineCode;
    const time: TimeRecord = {
      source: row,
      range: filters, id: row.id, division: code, stage, date, shift, shiftKey, overtime, operator: row.operatorName || '—',
      machine: station, machineKey: code + '|' + (station === 'Unassigned' ? stage + '|unassigned'
        : station === '—' ? row.machineId : station.trim().toUpperCase()),
      downtimeHours: row.downtimeHours, downtimeMinutes: row.downtimeMinutes,
      downtimeReasonText: row.downtimeReasonText,
      downtimeReason: row.downtimeReason, downtimes: row.downtimes, remarks: row.remarks,
    };
    machineTimes.push(time);
    // Only the machine calendar includes unposted zero-output slips. Preserve
    // the list API's COMPLETED predicate for the existing production aggregates.
    if (row.inventoryReferenceId == null && !(Number(row.actualQuantity) > 0)) continue;
    times.push(time);
    const children = row.nestedItems || [];
    const unit = normalizeUnit(row.uom?.code || children[0]?.uomCode);
    const childUnits = children.map(item => normalizeUnit(item.uomCode) || unit);
    if (!unit || childUnits.includes('') || (code === 'DIV-002-CCD' &&
        [unit, ...childUnits].some(u => /^(CTN|CARTONS?)$/.test(u)))) { excluded++; continue; }
    const rate = masterRateOf(row);
    const stored = positive(row.targetQuantity);
    const packing = /^HAND-PACK/i.test(machineCode);
    const shiftHours = packing ? STANDARD_SHIFT_HOURS
      : positive(row.shift?.plannedHours) || positive(rate?.standardHours) || STANDARD_SHIFT_HOURS;
    // Hand packing saves the full plan including OT. Strip it before combining batches.
    const regularHours = effectiveRunning(Math.max(0, positive(row.runningHours) - overtime),
      positive(row.downtimeHours), positive(row.shift?.plannedHours), 0);
    const baseTarget = packing ? stored * shiftHours / (shiftHours + overtime)
      : rate && regularHours > 0 ? rate.perHour * regularHours : stored;
    // Use the locked hourly rate when available. Otherwise apply the recorded hours
    // to the shared base, including when only a sibling batch carries the shift plan.
    const overtimeTarget = rate ? overtime * rate.perHour : 0;
    const overtimeFraction = rate ? 0 : overtime / shiftHours;
    const target = baseTarget * (1 + overtimeFraction) + overtimeTarget;
    // Legacy records default both time fields to zero when no time was logged.
    const timed = positive(row.runningHours) || positive(row.downtimeHours);
    const base = {
      entryId: row.id, entryNumber: row.entryNumber, shiftKey,
      machineName: machine?.name || row.machine?.name, overtime,
      running: timed && row.runningHours != null ? positive(row.runningHours) : null,
      downtime: timed && row.downtimeHours != null ? positive(row.downtimeHours) : null,
      date, division: code as Division, stage, shift, machine: machineCode,
      slot: JSON.stringify([code, date, stage.trim().toLowerCase(), row.shiftId || shift, row.machineId || 'DEPT']),
      baseTarget, overtimeTarget, overtimeFraction,
      machineKey: row.machineId || (machineCode !== '—' && !/^HAND-PACK/i.test(machineCode) ? code + machineCode : undefined),
      timestamp: stamp(new Date(row.createdAt)), operator: row.operatorName || '—',
    };
    // Weight is item-specific. Preserve the register's header quantity for single-unit documents.
    const weightFor = (uom: string, qty: number) => {
      if (children.length < 2) {
        const kgRate = convertedKg(1, uom, children[0]) ?? convertedKg(1, uom, row.item);
        return { kgRate, convertedKg: !qty ? 0 : kgRate == null ? null : qty * kgRate };
      }
      let kg: number | null = null;
      let partialWeight = false;
      children.forEach((child, index) => {
        if (childUnits[index] !== uom || !Number(child.actualQuantity)) return;
        const value = convertedKg(Number(child.actualQuantity), uom, child);
        if (value == null) partialWeight = true;
        else kg = (kg ?? 0) + value;
      });
      return { convertedKg: kg, partialWeight };
    };
    const firstLine = lines.length;
    // A document target belongs only to its header unit, never to every output.
    if (childUnits.some(u => u !== unit)) {
      const outputs = new Map<string, Omit<Line, 'convertedKg'>>();
      children.forEach((child, index) => {
        const childUnit = childUnits[index];
        const output = outputs.get(childUnit) ?? {
          ...base, key: row.id + '/' + childUnit, unit: childUnit, item: '',
          actual: 0, scrap: 0, target: childUnit === unit ? target : 0,
          overtimeFraction: childUnit === unit ? overtimeFraction : 0,
          baseTarget: childUnit === unit ? baseTarget : 0, overtimeTarget: childUnit === unit ? overtimeTarget : 0,
        };
        output.item += (output.item ? ' · ' : '') + (child.itemName || child.itemCode || '—');
        output.actual += Number(child.actualQuantity) || 0;
        output.scrap += Number(child.scrapQuantity) || 0;
        outputs.set(childUnit, output);
      });
      outputs.forEach(output => lines.push({ ...output, ...weightFor(output.unit, output.actual) }));
    } else {
      const actual = Number(row.actualQuantity) || 0;
      const items = children.map(item => item.itemName || item.itemCode).filter(Boolean);
      lines.push({
        ...base, key: row.id, unit, item: items.join(' · ') || row.item?.name || row.item?.itemCode || '—',
        ...weightFor(unit, actual),
        actual, scrap: Number(row.scrapQuantity) || 0, target,
      });
    }
    // Spoke Packing uses one department plan, regardless of machine or batch.
    if (code === 'DIV-001-SPI' && /^spoke\s+packing$/i.test(stage.trim())) {
      const key = JSON.stringify([code, date, 'Spoke Packing', row.shiftId || shift]);
      const plan = spokePackingShifts.get(key) ?? { hours: 0, batches: [] as Line[] };
      // Like Daily Packing Entry, repeated OT values describe the same shift.
      plan.hours = Math.max(plan.hours, overtime);
      for (const line of lines.slice(firstLine)) {
        if (line.unit !== 'PCS' && line.unit !== 'GRS') continue;
        line.slot = key;
        plan.batches.push(line);
      }
      spokePackingShifts.set(key, plan);
    }
  }
  for (const { hours, batches } of spokePackingShifts.values()) {
    const plan = computeLockedPackingTarget(hours);
    for (const batch of batches) {
      // The locked plan already includes OT. combineSlots takes it once via max.
      batch.target = batch.baseTarget = batch.unit === 'GRS' ? plan.totalGross : plan.totalPcs;
      batch.overtimeTarget = 0;
      batch.overtimeFraction = 0;
    }
  }
  const warnings = [
    !machines && 'Machine details are limited to production entries.',
    excluded > 0 && fmt(excluded) + ' entries outside the supported divisions or units were excluded.',
  ].filter(Boolean).join(' ');
  const departments = new Map<string, { division: Division; stage: string }>();
  const roster: { division: Division; stage: string; id: string; code: string; name?: string }[] = [];
  for (const m of machines || []) {
    const division = m.division?.divisionCode || codes.get(m.divisionId || '');
    if (!m.department?.name?.trim() || m.status !== 'ACTIVE' || (division !== 'DIV-001-SPI' && division !== 'DIV-002-CCD')) continue;
    const stage = stageLabel(division, m.department.name.trim());
    if (filters.division !== 'All' && filters.division !== division) continue;
    departments.set(division + '|' + stage, { division, stage });
    roster.push({ division, stage, id: m.id, code: m.machineCode, name: m.name });
  }
  return { filters, lines, times, machineTimes, roster, codes, departments: Array.from(departments.values()), warnings, loaded: stamp(new Date()) };
}

export type Snapshot = Awaited<ReturnType<typeof loadProduction>>;

// Keep individual register rows intact. All aggregate views use one plan per shift and machine.
// A machine number may identify a packing batch, so only the persisted machine ID defines a slot.
function combineSlots(lines: Line[]) {
  const slots = new Map<string, Line>();
  // Reconcile mixed count units before comparing plans. Never combine KG and length.
  const pieceSlots = new Set(lines.filter(l => l.unit === 'PCS').map(l => l.slot));
  for (const source of lines) {
    const line = source.unit === 'GRS' && pieceSlots.has(source.slot) ? {
      ...source, unit: 'PCS', actual: source.actual * 144, scrap: source.scrap * 144,
      target: source.target * 144, baseTarget: source.baseTarget * 144,
      overtimeTarget: source.overtimeTarget * 144, kgRate: source.kgRate == null ? null : source.kgRate / 144,
    } : source;
    const key = line.slot + '|' + line.unit;
    const slot = slots.get(key);
    if (!slot) {
      slots.set(key, { ...line });
      continue;
    }
    slot.actual += line.actual;
    slot.scrap += line.scrap;
    // Prefer the largest recorded base if a batch has a missing or reduced target.
    slot.baseTarget = Math.max(slot.baseTarget, line.baseTarget);
    slot.overtimeTarget += line.overtimeTarget;
    slot.overtimeFraction += line.overtimeFraction;
    slot.target = slot.baseTarget * (1 + slot.overtimeFraction) + slot.overtimeTarget;
    if (slot.kgRate !== line.kgRate) slot.kgRate = null;
    slot.partialWeight = slot.partialWeight || line.partialWeight || slot.convertedKg == null || line.convertedKg == null;
    if (line.convertedKg != null) slot.convertedKg = (slot.convertedKg ?? 0) + line.convertedKg;
  }
  return Array.from(slots.values());
}

function group(lines: Line[], byStage: boolean) {
  const groups = new Map<string, Bucket>();
  for (const row of lines) {
    const stage = byStage ? row.stage : '';
    const key = [row.division, stage, row.unit].join('|');
    const b = groups.get(key) ?? { key, division: row.division, unit: row.unit, stage, days: new Set<string>(),
      actual: 0, target: 0, scrap: 0 };
    b.actual += row.actual;
    b.scrap += row.scrap;
    b.target += row.target;
    b.days.add(row.date);
    groups.set(key, b);
  }
  return Array.from(groups.values()).sort(compareBuckets);
}

function compareBuckets(a: Bucket, b: Bucket) {
  return a.division.localeCompare(b.division) || rank(a) - rank(b) || a.stage.localeCompare(b.stage) || a.unit.localeCompare(b.unit);
}

function heroTotals(lines: Line[]) {
  const totals = new Map<Division, {
    division: Division; actual: number; kg: number; missing: boolean; known: boolean; flattening: number;
  }>();
  for (const line of lines) {
    const { division, unit, actual, stage } = line;
    const total = totals.get(division) ?? { division, actual: 0, kg: 0, missing: false, known: false, flattening: 0 };
    totals.set(division, total);
    if (division === 'DIV-001-SPI') {
      if (unit !== 'PCS' && unit !== 'GRS') continue;
      total.actual += unit === 'GRS' ? actual * 144 : actual;
    } else if (/flatten/i.test(stage)) {
      if (unit === 'KG') total.flattening += actual;
      continue;
    } else {
      if (unit !== 'M') continue;
      total.actual += actual;
    }
    if (line.convertedKg == null || line.partialWeight) total.missing = true;
    if (line.convertedKg != null && actual > 0) {
      total.known = true;
      total.kg += line.convertedKg;
    }
  }
  return Array.from(totals.values()).sort((a, b) => a.division.localeCompare(b.division));
}

export function summarize(lines: Line[], departments: Snapshot['departments'] = []) {
  const slots = combineSlots(lines);
  const units = group(slots, false);
  const stages = group(slots, true);
  for (const { division, stage } of departments) {
    if (!stages.some(b => b.division === division && b.stage === stage)) {
      stages.push({ division, stage, key: division + '|' + stage, unit: '', actual: 0, target: 0,
        scrap: 0, days: new Set() });
    }
  }
  stages.sort(compareBuckets);
  // Average like-unit rates, never raw quantities in different dimensions.
  const mean = (values: (number | null)[]) => {
    const valid = values.filter((n): n is number => n != null);
    return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
  };
  return {
    slots, units, stages, hero: heroTotals(lines),
    achievement: mean(units.map(b => ratio(b.actual, b.target))),
    rejection: mean(units.map(b => ratio(b.scrap, b.actual + b.scrap))),
    machines: new Set(lines.filter(l => l.actual > 0 && l.machineKey).map(l => l.machineKey)).size,
  };
}
export type Summary = ReturnType<typeof summarize>;
