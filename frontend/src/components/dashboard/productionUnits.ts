import type { ProductionSummary } from '../../services/dashboardService';
import { isRawMaterialName } from '../../utils/rawMaterialName';
import { stageRank } from '../dashboard2027/dashboard2027Data';

/** Dashboard response extensions. Cached responses may predate paired quantities. */
export interface Paired {
  pcs: number;
  meters: number;
  kg: number;
  cartons: number | null;
  equivalentCoils: number | null;
  coilLengthAvailable?: boolean;
}

export interface ProductionPairs {
  actual?: Paired;
  target?: Paired;
  rejectedQty?: Paired;
  productRejectionKg?: number;
  rejectionWeightAvailable?: boolean;
}

export function pairs<T = ProductionPairs>(source: unknown): T | undefined {
  return (source as { paired?: T } | null)?.paired;
}

export function amount(q: Paired | undefined, unit: string, fallback = 0) {
  if (!q) return fallback;
  switch (unit) {
    case 'PCS': return q.pcs ?? fallback;
    case 'GRS': return q.pcs == null ? fallback : q.pcs / 144;
    case 'MTR': case 'M': return q.meters ?? fallback;
    case 'KG': return q.kg ?? fallback;
    default: return fallback;
  }
}

const formatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const packFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
export function quantityParts(value: number, code: string, q?: Paired) {
  const unit = code === 'MTR' ? 'M' : code;
  const notes: string[] = [];
  if (unit === 'PCS' || unit === 'GRS') {
    const pcs = unit === 'PCS' ? value : q?.pcs ?? value * 144;
    notes.push(unit === 'PCS' ? formatter.format(pcs / 144) + ' GRS' : formatter.format(pcs) + ' PCS');
    if (q?.cartons != null) notes.push(packFormat.format(q.cartons) + ' CTN');
    if (unit === 'GRS') value = pcs / 144;
  } else if (unit === 'M' && q?.equivalentCoils != null && q.coilLengthAvailable !== false) {
    notes.push(packFormat.format(q.equivalentCoils) + (q.equivalentCoils === 1 ? ' Coil' : ' Coils'));
  }
  return { value: formatter.format(value), unit, note: notes.join(' · ') };
}

export function dual(value: number, unit: string, q?: Paired) {
  const parts = quantityParts(value, unit, q);
  return [(parts.value + ' ' + parts.unit).trim(), parts.note].filter(Boolean).join(' · ');
}

// Combine only server-calculated equivalents. One unconvertible contribution
// makes the corresponding total unknown, including for averages and variances.
export function combine(values: (Paired | undefined)[], divisor = 1): Paired | undefined {
  const rows = values.filter((q): q is Paired => !!q);
  if (!rows.length || !divisor) return undefined;
  const sum = (key: keyof Omit<Paired, 'coilLengthAvailable'>) =>
    rows.reduce((total, q) => total + (q[key] ?? 0), 0) / divisor;
  return {
    pcs: sum('pcs'), meters: sum('meters'), kg: sum('kg'),
    cartons: rows.some(q => q.cartons != null) && !rows.some(q => q.pcs && q.cartons == null)
      ? sum('cartons') : null,
    equivalentCoils: rows.some(q => q.equivalentCoils != null) &&
      !rows.some(q => q.meters && (q.equivalentCoils == null || q.coilLengthAvailable === false))
      ? sum('equivalentCoils') : null,
  };
}

export function combineProduction(rows: (ProductionPairs | undefined)[]): ProductionPairs {
  return {
    actual: combine(rows.map(r => r?.actual)), target: combine(rows.map(r => r?.target)),
    rejectedQty: combine(rows.map(r => r?.rejectedQty)),
    rejectionWeightAvailable: !rows.some(r => r?.rejectionWeightAvailable === false),
  };
}

export function variance(actual: number, target: number, unit: string, q?: ProductionPairs) {
  const delta = q?.actual && q.target ? combine([q.actual, combine([q.target], -1)]) : undefined;
  return dual(actual - target, unit, delta);
}

export function rejectedAmount(d: ProductionDepartment, unit: ProductionUnit) {
  const legacy = unit === 'PCS' ? d.productRejectionPieces : undefined;
  return amount(pairs(d)?.rejectedQty, unit, Number(legacy ?? d.scrapQuantity ?? d.productRejection) || 0);
}

export type ProductionUnit = 'PCS' | 'M' | 'KG';
export type ProductionDepartment = ProductionSummary['departments'][number];

export const PRODUCTION_UNITS: ProductionUnit[] = ['PCS', 'M', 'KG'];
export const SPOKE_DIVISION_ID = 'd1000000-0000-0000-0000-000000000001';

const METRE_UOMS = ['M', 'MTR', 'METER', 'METRE'];
/** Fallback piece weight used across the production reports, in KG. */
const DEFAULT_PIECE_KG = 0.008;

export const isSpokeScope = (divisionId?: string, divisionCode?: string): boolean => {
  const code = (divisionCode ?? '').toUpperCase();
  return divisionId === SPOKE_DIVISION_ID || code.includes('SPD') || code.includes('SPI');
};

/** Raw material rows are store receipts, not production output. */
export const isStoreDepartment = (name?: string | null): boolean =>
  isRawMaterialName(name) || /\bstores?\b/i.test(name ?? '');

/** Physical unit of a department's target and actual figures (GRS folds into PCS). */
export const departmentUnit = (
  d: Pick<ProductionDepartment, 'reportingUom' | 'recordedUom' | 'departmentName'>,
): ProductionUnit => {
  const master = (d.reportingUom ?? 'PCS').toUpperCase();
  if (master === 'GRS') return 'PCS';
  const recorded = (d.recordedUom ?? '').toUpperCase() as ProductionUnit;
  if (PRODUCTION_UNITS.includes(recorded)) return recorded;
  if (master === 'KG') return 'KG';
  // Spiral, PVC and both cable packing stages run in metres even before their first entry.
  const rank = stageRank(d.departmentName ?? '');
  return METRE_UOMS.includes(master) || (rank >= 6 && rank <= 9) ? 'M' : 'PCS';
};

export const percentOf = (actual: number, target: number): number =>
  target > 0 ? Math.round((actual / target) * 1000) / 10 : 0;

/** Loss as a share of good output in the same unit. Always 2 decimals, so cards can be compared. */
export const lossRate = (loss: number, output: number | null): string =>
  output != null && output > 0
    ? `${(100 * loss / output).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
    : '—';

/** Process scrap stays in kilograms, separate from rejected output. */
export const cuttingScrapKg = (d: Pick<ProductionDepartment, 'processScrapKg' | 'processCuttingScrap'>): number =>
  Number(d.processScrapKg ?? d.processCuttingScrap) || 0;

export interface UnitOutput { unit: ProductionUnit; target: number; actual: number; pct: number }

/** Output per unit. Falls back to the department rows when the API has no `byUom`. */
export const productionByUnit = (data: ProductionSummary | null): UnitOutput[] => {
  const totals = new Map<ProductionUnit, { target: number; actual: number }>();
  const byUom = data?.summary.byUom;
  const paired = pairs(data?.summary);
  if (paired?.actual && paired.target) {
    PRODUCTION_UNITS.forEach(unit => totals.set(unit, {
      target: amount(paired.target, unit), actual: amount(paired.actual, unit),
    }));
  } else if (byUom) {
    PRODUCTION_UNITS.forEach((unit) => {
      const row = byUom[unit];
      if (row) totals.set(unit, { target: Number(row.target) || 0, actual: Number(row.actual) || 0 });
    });
  } else {
    (data?.departments ?? []).filter((d) => !isStoreDepartment(d.departmentName)).forEach((d) => {
      const unit = departmentUnit(d);
      const row = totals.get(unit) ?? { target: 0, actual: 0 };
      row.target += Number(d.targetQuantity) || 0;
      row.actual += Number(d.actualQuantity) || 0;
      totals.set(unit, row);
    });
  }
  return PRODUCTION_UNITS.flatMap((unit) => {
    const row = totals.get(unit);
    return row && (row.target > 0 || row.actual > 0) ? [{ unit, ...row, pct: percentOf(row.actual, row.target) }] : [];
  });
};

export interface ProductionRow {
  paired?: ProductionPairs;
  id: string;
  name: string;
  spoke: boolean;
  unit: ProductionUnit;
  target: number;
  actual: number;
  pct: number;
  /** Rejected quantity in `unit`. */
  rejected: number;
  rejectedKg: number;
  cuttingKg: number;
  entries: number;
}

/** Weight of rejected parts: per piece for pieces, per metre for metres. */
const rejectionKg = (d: ProductionDepartment, unit: ProductionUnit, rejected: number): number => {
  if (unit === 'KG') return rejected;
  if (unit === 'M') return rejected * (Number(d.rejectedWeightPerMeter) || Number(d.avgWeightPerMeter) || 0);
  return Number(d.productRejectionKg ?? rejected * (Number(d.avgWeightPerPiece) || DEFAULT_PIECE_KG)) || 0;
};

const toRow = (d: ProductionDepartment, spokeScope: boolean, scoped: boolean): ProductionRow => {
  const unit = departmentUnit(d);
  const paired = pairs(d);
  const target = amount(paired?.target, unit, Number(d.targetQuantity) || 0);
  const actual = amount(paired?.actual, unit, Number(d.actualQuantity) || 0);
  const rejected = rejectedAmount(d, unit);
  return {
    paired,
    id: d.departmentId,
    name: d.departmentName || 'Unknown',
    spoke: spokeScope || (!scoped && (d.divisionId ? d.divisionId === SPOKE_DIVISION_ID : stageRank(d.departmentName ?? '') < 5)),
    unit,
    target,
    actual,
    pct: percentOf(actual, target),
    rejected,
    rejectedKg: paired?.productRejectionKg ?? rejectionKg(d, unit, rejected),
    cuttingKg: cuttingScrapKg(d),
    entries: Number(d.entryCount) || 0,
  };
};

const SPOKE_STAGES = ['Straightener', 'Swagging', 'Spoke', 'Spoke Plating', 'Spoke Packing'];

/**
 * One row per production department, Spoke line first, each line in floor order.
 * The Spoke packing variants (hand, spoke, nipple) are one stage. Control Cable
 * packing is a different line in a different unit and is never merged into it.
 */
export const productionRows = (
  data: ProductionSummary | null,
  divisionId?: string,
  divisionCode?: string,
): ProductionRow[] => {
  const spokeScope = isSpokeScope(divisionId, divisionCode);
  const rows: ProductionRow[] = [];
  let packing: ProductionRow | undefined;

  (data?.departments ?? [])
    .filter((d) => !isStoreDepartment(d.departmentName) && (!divisionId || !d.divisionId || d.divisionId === divisionId))
    .map((d) => toRow(d, spokeScope, Boolean(divisionId)))
    .forEach((row) => {
      if (!row.spoke || !/pack/i.test(row.name)) {
        rows.push(row);
        return;
      }
      if (packing && packing.unit === row.unit) {
        packing.target += row.target;
        packing.paired = combineProduction([packing.paired, row.paired]);
        packing.actual += row.actual;
        packing.pct = percentOf(packing.actual, packing.target);
        packing.rejected += row.rejected;
        packing.rejectedKg += row.rejectedKg;
        packing.cuttingKg += row.cuttingKg;
        packing.entries += row.entries;
        return;
      }
      packing = { ...row, name: 'Spoke Packing' };
      rows.push(packing);
    });

  if (spokeScope && data) {
    SPOKE_STAGES.filter((name) => !rows.some((r) => stageRank(r.name) === stageRank(name))).forEach((name) => {
      rows.push({
        id: name, name, spoke: true, unit: 'PCS', target: 0, actual: 0, pct: 0, rejected: 0, rejectedKg: 0, cuttingKg: 0, entries: 0,
      });
    });
  }

  return rows.sort((a, b) =>
    Number(b.spoke) - Number(a.spoke) || stageRank(a.name) - stageRank(b.name) || a.name.localeCompare(b.name));
};
