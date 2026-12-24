import { formatNumber } from '../../../utils/numberFormat';
import { calcActualKg, COUNT_UOMS, KG_UOMS, LENGTH_UOMS } from '../../../utils/productionWeight';
import { directorStageRank } from './dailyProductionReport';

export const visibilityOptions = ['Production Activity', 'All Configured Items', 'No Activity'] as const;
export type Visibility = typeof visibilityOptions[number];
export const headers = ['Item Name · [Code]', 'UOM', 'Target', 'Actual', 'Actual KG', 'Achv. %', 'Eff. %', 'Run h', 'Down h', 'Scrap KG'];

interface Item {
  itemId: string;
  itemCode: string;
  itemName: string;
  uomCode: string;
  targetQuantity: number;
  actualQuantity: number;
  actualKg?: number | null;
  weightPerPiece?: number | null;
  weightPerMeter?: number | null;
  rejectWeightGapKg?: number;
  processScrapKg?: number;
  runningHours: number;
  downtimeHours: number;
  plannedHours: number;
  scrapQuantity: number;
  entryCount: number;
  efficiencyPercentage: number | null;
}

export interface ReportResponse {
  filters?: { dateFrom?: string; dateTo?: string; shiftId?: string; machineNo?: string };
  departments: {
    departmentId: string;
    departmentName: string;
    divisionName: string;
    sectionName: string;
    items: Item[];
  }[];
}

export type Cell = string | number | null;
export type ReportLine = { kind: 'item' | 'subtotal' | 'grand'; cells: Cell[] };
const percent = (value: number, base: number) => base > 0 ? value / base * 100 : null;
function unit(item: Item) {
  const code = item.uomCode?.trim().toUpperCase();
  if (KG_UOMS.has(code)) return 'KG';
  if (LENGTH_UOMS.has(code)) return 'M';
  if (COUNT_UOMS.has(code)) return 'PCS';
  return code === 'GROSS' ? 'GRS' : code || '—';
}

function convertedKg(item: Item, quantity: number) {
  const code = unit(item);
  const piece = item.weightPerPiece && item.weightPerPiece > 0 ? item.weightPerPiece : null;
  const meter = item.weightPerMeter && item.weightPerMeter > 0 ? item.weightPerMeter : null;
  return code === 'GRS' ? calcActualKg('PCS', quantity * 144, piece)
    : calcActualKg(code, quantity, piece, meter);
}

function weight(item: Item) {
  if (unit(item) === 'KG' || unit(item) === 'GRS') return convertedKg(item, item.actualQuantity);
  // Cutting and packing can supply a measured weight instead of a unit conversion.
  if (item.actualKg != null && item.actualKg > 0) return item.actualKg;
  return convertedKg(item, item.actualQuantity);
}

function scrapKg(item: Item) {
  const rejected = item.scrapQuantity ? convertedKg(item, item.scrapQuantity) : 0;
  return rejected == null ? null : rejected + (item.rejectWeightGapKg ?? 0) + (item.processScrapKg ?? 0);
}

function detail(item: Item): ReportLine {
  const name = [item.itemName, item.itemCode && '[' + item.itemCode + ']'].filter(Boolean).join(' · ');
  return { kind: 'item', cells: [
    name, unit(item), item.targetQuantity, item.actualQuantity, weight(item),
    percent(item.actualQuantity, item.targetQuantity), item.efficiencyPercentage,
    item.runningHours, item.downtimeHours, scrapKg(item),
  ] };
}

function totals(items: Item[], kind: 'subtotal' | 'grand'): ReportLine[] {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = unit(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  return Array.from(groups, ([uom, rows]) => {
    const sum = (field: 'targetQuantity' | 'actualQuantity' | 'runningHours' | 'plannedHours' | 'downtimeHours') =>
      rows.reduce((value, item) => value + Number(item[field] ?? 0), 0);
    const target = sum('targetQuantity');
    const actual = sum('actualQuantity');
    const running = sum('runningHours');
    // A missing conversion on positive output makes a complete KG total unavailable.
    const incomplete = rows.some(item => item.actualQuantity !== 0 && weight(item) == null);
    const kg = incomplete || rows.every(item => weight(item) == null) ? null
      : rows.reduce((value, item) => value + (weight(item) ?? 0), 0);
    const scrap = rows.reduce<number | null>((acc, row) => {
      const value = scrapKg(row);
      return acc == null || value == null ? null : acc + value;
    }, 0);
    return { kind, cells: [
      kind === 'grand' ? 'Grand Total' : 'Department Subtotal', uom, target, actual, kg,
      percent(actual, target), percent(running, sum('plannedHours')), running, sum('downtimeHours'), scrap,
    ] };
  });
}

export function buildDepartmentReport(report: ReportResponse, visibility: Visibility) {
  const included: Item[] = [];
  const departments = [...report.departments].sort((a, b) =>
    (a.divisionName || '').localeCompare(b.divisionName || '') || directorStageRank(a.departmentName) - directorStageRank(b.departmentName)
  ).flatMap(dept => {
    const items = dept.items.filter(item => visibility === 'All Configured Items'
      || (visibility === 'Production Activity' ? item.entryCount > 0 : item.entryCount === 0));
    if (!items.length) return [];
    included.push(...items);
    return [{
      id: dept.departmentId,
      name: dept.departmentName || 'Unassigned',
      context: [dept.divisionName, dept.sectionName].filter(Boolean).join(' / '),
      lines: items.map(detail),
      subtotals: totals(items, 'subtotal'),
    }];
  });
  return {
    departments,
    grand: totals(included, 'grand'),
    rows: included.length,
    missing: included.filter(item => (item.actualQuantity > 0 && weight(item) == null) || scrapKg(item) == null).length,
  };
}

export type DepartmentReportModel = ReturnType<typeof buildDepartmentReport>;
export const displayCell = (cell: Cell) => cell == null ? '—' : typeof cell === 'number' ? formatNumber(cell, 2) : cell;
