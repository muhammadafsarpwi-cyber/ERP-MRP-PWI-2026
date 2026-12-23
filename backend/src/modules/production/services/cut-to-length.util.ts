import type { ProductionEntry } from '../entities';

/**
 * Daily Production Entries written by CCD Cutting & Packing. They start with this tag, which is how
 * the daily module knows their KG and that they are edited from the cutting register only.
 */
export const CUT_TO_LENGTH_TAG = '[CUT TO LENGTH]';

/** Alias `pe`. */
export const CUT_TO_LENGTH_SQL = `(COALESCE(pe.remarks, '') LIKE '${CUT_TO_LENGTH_TAG}%')`;
/** Net KG of a cut-to-length row, from the "Weight: 56.7 KG" the cutting register writes. Alias `pe`. */
export const CUT_TO_LENGTH_KG_SQL =
  `COALESCE((regexp_match(pe.remarks, 'Weight: ([0-9]+(\\.[0-9]+)?) KG'))[1]::numeric, 0)`;

export const isCutToLengthEntry = (entry: { remarks?: unknown } | null | undefined): boolean =>
  String(entry?.remarks ?? '').startsWith(CUT_TO_LENGTH_TAG);

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * A cut-to-length row as every daily screen reads it. For reading only, never saved.
 * - KG uses the weight recorded on the cut, so a piece without an Item Master weight still counts.
 * - Running hours are the recorded ones. Other rows derive them from the full shift, which would
 *   report a two hour cut as eight hours.
 */
export function withCutToLengthFigures<T extends ProductionEntry>(entry: T): T {
  if (!isCutToLengthEntry(entry)) return entry;
  const kg = num(String(entry.remarks).match(/Weight: ([\d.]+) KG/)?.[1]);
  const pcs = num(entry.actualQuantity);
  const weight = { weightPerPiece: kg > 0 && pcs > 0 ? kg / pcs : null, weightPerMeter: null };
  // Item and shift objects can be shared between entries, so they are replaced, not changed.
  if (entry.item) entry.item = { ...entry.item, ...weight } as T['item'];
  if (entry.shift) {
    entry.shift = {
      ...entry.shift,
      // Never 0: the grid reads 0 as "unknown" and looks up the full shift.
      plannedHours: Math.max(0.01, num(entry.runningHours) - num(entry.overtimeHours)),
    } as T['shift'];
  }
  entry.nestedItems = entry.nestedItems?.map((line) => ({ ...line, ...weight }));
  return entry;
}
