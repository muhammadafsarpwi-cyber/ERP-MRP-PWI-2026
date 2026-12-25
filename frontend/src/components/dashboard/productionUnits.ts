import type { ProductionSummary } from '../../services/dashboardService';
import { isRawMaterialName } from '../../utils/rawMaterialName';
import { stageRank } from '../dashboard2027/dashboard2027Data';

export type ProductionUnit = 'PCS' | 'M' | 'KG';
export type ProductionDepartment = ProductionSummary['departments'][number];

export const PRODUCTION_UNITS: ProductionUnit[] = ['PCS', 'M', 'KG'];
export const SPOKE_DIVISION_ID = 'd1000000-0000-0000-0000-000000000001';

const METRE_UOMS = ['M', 'MTR', 'METER', 'METRE'];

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
  const recorded = (d.recordedUom ?? '').toUpperCase() as ProductionUnit;
  if (PRODUCTION_UNITS.includes(recorded)) return recorded;
  if (master === 'GRS') return 'PCS';
  if (master === 'KG') return 'KG';
  // Spiral, PVC and both cable packing stages run in metres even before their first entry.
  const rank = stageRank(d.departmentName ?? '');
  return METRE_UOMS.includes(master) || (rank >= 6 && rank <= 9) ? 'M' : 'PCS';
};

export const percentOf = (actual: number, target: number): number =>
  target > 0 ? Math.round((actual / target) * 1000) / 10 : 0;

export interface UnitOutput { unit: ProductionUnit; target: number; actual: number; pct: number }

/** Output per unit. Falls back to the department rows when the API has no `byUom`. */
export const productionByUnit = (data: ProductionSummary | null): UnitOutput[] => {
  const totals = new Map<ProductionUnit, { target: number; actual: number }>();
  const byUom = data?.summary.byUom;
  if (byUom) {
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
  id: string;
  name: string;
  spoke: boolean;
  unit: ProductionUnit;
  target: number;
  actual: number;
  pct: number;
  /** Rejected quantity in `unit`. */
  rejected: number;
  rejectedKg: number | null;
  cuttingKg: number;
  entries: number;
}

/** A missing weight must not be silently skipped or treated as zero. */
export const sumKg = (weights: (number | null | undefined)[]): number | null =>
  weights.reduce<number | null>((sum, w) =>
    sum == null || w == null || !Number.isFinite(w) ? null : sum + w, 0);

export const rejectedQuantity = (d: ProductionDepartment): number =>
  Number(d.scrapQuantity ?? d.productRejection ?? d.productRejectionPieces ?? 0);

export const rejectionKg = (d: ProductionDepartment): number | null => {
  const qty = rejectedQuantity(d);
  if (!qty || departmentUnit(d) === 'KG') return qty;
  return d.outputKg === undefined ? null : d.productRejectionKg ?? null;
};

export const lossMetrics = (data: ProductionSummary, units = productionByUnit(data)) => {
  const departments = data.departments.filter(d => !isStoreDepartment(d.departmentName));
  const losses = PRODUCTION_UNITS.map(unit => {
    const rows = departments.filter(d => departmentUnit(d) === unit);
    const actual = units.find(u => u.unit === unit)?.actual ?? 0;
    const rejected = rows.reduce((sum, d) => sum + rejectedQuantity(d), 0);
    return { unit, actual, rejected, rejectedKg: sumKg(rows.map(rejectionKg)) };
  }).filter(row => row.rejected > 0 || units.some(u => u.unit === row.unit));
  return { losses, outputKg: data.summary.outputKg ?? null };
};

const toRow = (d: ProductionDepartment, spokeScope: boolean, scoped: boolean): ProductionRow => {
  const unit = departmentUnit(d);
  const target = Number(d.targetQuantity) || 0;
  const actual = Number(d.actualQuantity) || 0;
  const rejected = rejectedQuantity(d);
  return {
    id: d.departmentId,
    name: d.departmentName || 'Unknown',
    spoke: spokeScope || (!scoped && (d.divisionId ? d.divisionId === SPOKE_DIVISION_ID : stageRank(d.departmentName ?? '') < 5)),
    unit,
    target,
    actual,
    pct: percentOf(actual, target),
    rejected,
    rejectedKg: rejectionKg(d),
    cuttingKg: Number(d.processCuttingScrap ?? d.processScrapKg) || 0,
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
        packing.actual += row.actual;
        packing.pct = percentOf(packing.actual, packing.target);
        packing.rejected += row.rejected;
        packing.rejectedKg = sumKg([packing.rejectedKg, row.rejectedKg]);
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
