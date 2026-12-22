/**
 * Physical units of order, dispatch and production quantities.
 *
 * Mirrors `normalizeDashboardQty` / `dominantUnit` in the backend
 * (`dashboard-sales-top.util.ts`): piece units fold into GRS, metres stay M and
 * kilograms stay KG. Different units are shown side by side, never added.
 */
const PIECES_TO_GRS: Record<string, number> = {
  GRS: 1, GROSS: 1, PCS: 144, PC: 144, EA: 144, DOZ: 12, DZ: 12, PAIR: 72, PRS: 72,
};
const METRE_CODES = new Set(['M', 'MTR', 'MTRS', 'METER', 'METERS', 'METRE', 'METRES']);
const KILOGRAM_CODES = new Set(['KG', 'KGS', 'KGM', 'KILOGRAM', 'KILOGRAMS']);

export const normalizeQty = (
  qty: number | string | null | undefined,
  uomCode?: string | null,
): { quantity: number; unit: string } => {
  const n = Number(qty || 0) || 0;
  const code = String(uomCode || 'GRS').toUpperCase().trim() || 'GRS';
  if (PIECES_TO_GRS[code]) return { quantity: n / PIECES_TO_GRS[code], unit: 'GRS' };
  if (METRE_CODES.has(code)) return { quantity: n, unit: 'M' };
  if (code === 'KM') return { quantity: n * 1000, unit: 'M' };
  if (KILOGRAM_CODES.has(code)) return { quantity: n, unit: 'KG' };
  return { quantity: n, unit: code };
};

/** The unit used on most lines. A tie goes to GRS. */
export const dominantUnit = (lineCounts: Map<string, number>): string | null => {
  let best: string | null = null;
  lineCounts.forEach((count, unit) => {
    const top = best === null ? -1 : lineCounts.get(best) || 0;
    if (count > top || (count === top && unit === 'GRS')) best = unit;
  });
  return best;
};

/** Side-by-side quantities, e.g. `31,700 GRS · 881,750 M`. */
export const joinQuantities = (rows: Array<{ unit: string; quantity: number }>, maximumFractionDigits = 0): string =>
  rows
    .map((r) => `${(Number(r.quantity) || 0).toLocaleString('en-US', { maximumFractionDigits })} ${r.unit}`)
    .join(' · ');
