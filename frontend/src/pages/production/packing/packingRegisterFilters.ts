import { productionPresetToRange, type ProductionFilterValues } from '../../../components/production/ProductionFilterBar';
import { resolveDefaultDivisionId, readUserDefaultDivisionId, type AllowedDivision } from '../../../hooks/useAllowedDivisions';

/** Rows per page in the Daily Packing Entry register. */
export const PACKING_PAGE_SIZE = 100;

/** Status filter of the packing register (applied to the loaded rows). */
export const PACKING_STATUS_OPTIONS = [
  { id: 'COMPLETED', name: 'Completed (Full Set)' },
  { id: 'PENDING_NIPPLE', name: 'Pending Nipple' },
  { id: 'OPENING_STOCK', name: 'Opening Stock' },
];

/** Stable key of the filters that decide what the server returns. */
export function packingFilterSignature(f: ProductionFilterValues): string {
  const range = productionPresetToRange(f.datePreset, f.customRange);
  return [f.divisionId || '', f.datePreset, range.dateFrom || '', range.dateTo || '', f.shiftId || '', f.itemId || ''].join('|');
}

/** Query parameters for the three register requests (entries, open stock, activity ledger). */
export function buildPackingListQuery(f: ProductionFilterValues, page = 1) {
  const range = productionPresetToRange(f.datePreset, f.customRange);
  const allDates = f.datePreset === 'allDates';
  const entries: Record<string, any> = {
    machineNo: 'HAND-PACK',
    page,
    limit: PACKING_PAGE_SIZE,
    sortBy: 'createdAt',
    sortDir: 'DESC',
    divisionId: f.divisionId,
  };
  if (range.dateFrom) entries.dateFrom = range.dateFrom;
  if (range.dateTo) entries.dateTo = range.dateTo;
  if (allDates) entries.allDates = true;
  if (f.shiftId) entries.shiftId = f.shiftId;
  if (f.itemId) entries.itemId = f.itemId;

  const openStock: Record<string, any> = { limit: 200, divisionId: f.divisionId };
  const activity: Record<string, any> = { limit: 500, divisionId: f.divisionId };
  if (range.dateFrom) activity.dateFrom = range.dateFrom;
  if (range.dateTo) activity.dateTo = range.dateTo;
  return { entries, openStock, activity, range };
}

/** True when an opening-stock row falls inside the register's period and item filter. */
export function openStockRowMatches(
  row: { fgItemId?: string; isoDate?: string },
  f: ProductionFilterValues,
): boolean {
  if (f.itemId && row.fgItemId !== f.itemId) return false;
  const range = productionPresetToRange(f.datePreset, f.customRange);
  if (row.isoDate) {
    if (range.dateFrom && row.isoDate < range.dateFrom) return false;
    if (range.dateTo && row.isoDate > range.dateTo) return false;
  }
  return true;
}

interface OrgDivision { id: string; name?: string; divisionCode?: string | null }
interface OrgSection { id: string; name?: string; sectionCode?: string | null; divisionId?: string | null }
interface OrgDepartment {
  id: string; name?: string; departmentCode?: string | null; status?: string;
  divisionId?: string | null; sectionId?: string | null;
}

/**
 * Division → packing section → packing department for a new packing entry,
 * resolved from the master data of the chosen division. No hard-coded ids:
 * nothing is picked from another division.
 */
export function resolvePackingOrgDefaults(
  divisions: OrgDivision[],
  sections: OrgSection[],
  departments: OrgDepartment[],
  allowed: AllowedDivision[] = [],
  requestedDivisionId?: string,
): { divisionId?: string; sectionId?: string; departmentId?: string } {
  const allowedIds = new Set(allowed.map((d) => d.id));
  const pool = allowedIds.size > 0 ? divisions.filter((d) => allowedIds.has(d.id)) : divisions;
  const poolAsAllowed: AllowedDivision[] = pool.map((d) => ({ id: d.id, name: d.name || '', divisionCode: d.divisionCode ?? null }));
  const divisionId = requestedDivisionId && pool.some((d) => d.id === requestedDivisionId)
    ? requestedDivisionId
    : resolveDefaultDivisionId(poolAsAllowed, readUserDefaultDivisionId());
  if (!divisionId) return {};

  const isPack = (name?: string) => (name || '').toLowerCase().includes('pack');
  const divSections = sections.filter((s) => s.divisionId === divisionId);
  const section = divSections.find((s) => isPack(s.name) || (s.sectionCode || '').toUpperCase() === 'SEC-013') || divSections[0];

  const active = departments.filter((d) => (d.status || 'ACTIVE') === 'ACTIVE' && d.divisionId === divisionId);
  const inSection = (d: OrgDepartment) => !section || !d.sectionId || d.sectionId === section.id;
  const department =
    active.find((d) => inSection(d) && /spoke\s*pack/i.test(d.name || '')) ||
    active.find((d) => inSection(d) && isPack(d.name)) ||
    active.find((d) => isPack(d.name)) ||
    active.find(inSection) ||
    active[0];

  return { divisionId, sectionId: section?.id, departmentId: department?.id };
}
