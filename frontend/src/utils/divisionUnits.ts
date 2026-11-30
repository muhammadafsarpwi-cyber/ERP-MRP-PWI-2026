/**
 * Division ⇄ unit helpers shared by list pages that carry a Division filter.
 *
 * Each sales division sells in its own unit: Spoke in GRS, Control Cable in M,
 * Wire Rope (WRD) in KG. Stores divisions (Main Division E-51, NB Division)
 * have no finished goods and therefore no selling unit.
 *
 * Mirrors `sellingUnitOf` / `divisionUnit` in
 * `pages/sales/salesAnalyticsUi.tsx` (Sales Analytics), so the two must stay
 * in step.
 */
export interface DivisionLike {
  id?: string;
  divisionCode?: string;
  name?: string;
}

/** Selling unit of a division, or null when the division sells no finished goods. */
export const sellingUnitOf = (division?: DivisionLike | null): string | null => {
  const s = `${division?.divisionCode || ''} ${division?.name || ''}`.toUpperCase();
  if (s.includes('CCD') || s.includes('CONTROL CABLE')) return 'M';
  if (s.includes('WRD') || s.includes('WIRE ROPE')) return 'KG';
  if (s.includes('SPI') || s.includes('SPD') || s.includes('SPOKE')) return 'GRS';
  return null;
};

/** Selling unit of a division already known to be a sales division. */
export const divisionUnit = (division?: DivisionLike | null): string => sellingUnitOf(division) || 'GRS';

export const divisionLabel = (division: DivisionLike): string =>
  division.divisionCode ? `${division.name || ''} (${division.divisionCode})` : division.name || '';
