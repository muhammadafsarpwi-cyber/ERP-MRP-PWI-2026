/**
 * Usage-based component life alarms (H2).
 *
 * A component's target life is set in its own unit - pieces (PCS), metres
 * (MTR) or kilograms (KG) - taken from the component's UOM in Tool &
 * Component Setup. Production posted on the machine is converted into that
 * unit, and the share of the target already used drives the alarm:
 *
 *   - below 85 %   -> OK
 *   - 85 % to <100 % -> WARNING  "Due Soon"
 *   - 100 % or more -> CRITICAL "Life Reached - Replace Component"
 */
export type ComponentLifeUnit = 'PCS' | 'MTR' | 'KG';
export type ComponentLifeAlarmLevel = 'OK' | 'WARNING' | 'CRITICAL' | 'NOT_SET';

export const LIFE_WARNING_PERCENT = 85;
export const LIFE_CRITICAL_PERCENT = 100;

const KG_CODES = new Set(['KG', 'KGS', 'KILOGRAM', 'KILOGRAMS']);
const MTR_CODES = new Set(['MTR', 'MTRS', 'M', 'METER', 'METERS', 'METRE', 'METRES', 'RMT', 'RM']);

/** Life unit from a UOM code; anything that is not weight or length counts in pieces. */
export function normalizeLifeUnit(uomCode?: string | null): ComponentLifeUnit {
  const code = String(uomCode || '').trim().toUpperCase().replace(/\./g, '');
  if (KG_CODES.has(code)) return 'KG';
  if (MTR_CODES.has(code)) return 'MTR';
  return 'PCS';
}

export interface ProductionQuantityInput {
  /** Posted actual quantity of the production entry. */
  quantity: number;
  /** UOM code the entry was posted in. */
  entryUomCode?: string | null;
  weightPerPiece?: number | null;
  weightPerMeter?: number | null;
  /** Metres per piece. */
  lengthPerPiece?: number | null;
}

const pos = (n: number | null | undefined): number | null => {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? v : null;
};

/**
 * Convert one production entry's quantity into the component's life unit.
 * Returns null when the item master has no factor to make the conversion.
 */
export function convertProductionToLifeUnit(input: ProductionQuantityInput, unit: ComponentLifeUnit): number | null {
  const qty = Number(input.quantity) || 0;
  if (qty === 0) return 0;
  const from = normalizeLifeUnit(input.entryUomCode);
  if (from === unit) return qty;
  const wpp = pos(input.weightPerPiece);
  const wpm = pos(input.weightPerMeter);
  const lpp = pos(input.lengthPerPiece);

  // Bring the quantity to pieces, metres and kilograms where the factors allow.
  let pcs: number | null = null;
  let mtr: number | null = null;
  let kg: number | null = null;
  if (from === 'PCS') {
    pcs = qty;
    mtr = lpp !== null ? qty * lpp : null;
    kg = wpp !== null ? qty * wpp : mtr !== null && wpm !== null ? mtr * wpm : null;
  } else if (from === 'MTR') {
    mtr = qty;
    kg = wpm !== null ? qty * wpm : null;
    pcs = lpp !== null ? qty / lpp : null;
  } else {
    kg = qty;
    mtr = wpm !== null ? qty / wpm : null;
    pcs = wpp !== null ? qty / wpp : mtr !== null && lpp !== null ? mtr / lpp : null;
  }
  const out = unit === 'PCS' ? pcs : unit === 'MTR' ? mtr : kg;
  return out === null ? null : Number(out.toFixed(4));
}

export interface ComponentLifeAlarm {
  level: ComponentLifeAlarmLevel;
  /** Used share of the target life, one decimal; null when no target is set. */
  percent: number | null;
  label: string;
  remaining: number | null;
}

/** Alarm level for a component that has used `used` of its `target` life. */
export function componentLifeAlarm(used: number | null | undefined, target: number | null | undefined): ComponentLifeAlarm {
  const t = Number(target);
  if (!Number.isFinite(t) || t <= 0) {
    return { level: 'NOT_SET', percent: null, label: 'No Target Set', remaining: null };
  }
  const u = Math.max(0, Number(used) || 0);
  const percent = Number(((u / t) * 100).toFixed(1));
  const remaining = Math.max(0, Number((t - u).toFixed(4)));
  if (percent >= LIFE_CRITICAL_PERCENT) {
    return { level: 'CRITICAL', percent, label: 'Life Reached - Replace Component', remaining };
  }
  if (percent >= LIFE_WARNING_PERCENT) {
    return { level: 'WARNING', percent, label: 'Due Soon', remaining };
  }
  return { level: 'OK', percent, label: 'Healthy', remaining };
}

/**
 * Life used in the component's unit. Pieces come from the run's own counter
 * (which already spans every mounting session). For metres and kilograms the
 * run's piece count is scaled by the ratio observed on production since the
 * current install, so earlier sessions are converted the same way.
 */
export function usedInLifeUnit(opts: {
  unit: ComponentLifeUnit;
  usedPieces: number;
  sinceInstallPieces: number;
  sinceInstallInUnit: number | null;
}): number {
  const { unit, usedPieces, sinceInstallPieces, sinceInstallInUnit } = opts;
  if (unit === 'PCS') return Math.max(0, usedPieces);
  if (sinceInstallInUnit === null) return 0;
  if (sinceInstallPieces > 0 && usedPieces > sinceInstallPieces) {
    return Number(((usedPieces * sinceInstallInUnit) / sinceInstallPieces).toFixed(4));
  }
  return Math.max(0, Number(sinceInstallInUnit.toFixed(4)));
}
