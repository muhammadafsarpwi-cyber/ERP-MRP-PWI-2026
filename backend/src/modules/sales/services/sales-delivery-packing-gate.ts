/**
 * SOC Packing Checkpoint for Sales Delivery.
 *
 * A delivery line for a SOC may only dispatch what Daily Packing Entry has
 * packed for that SOC and item and that has not already been dispatched:
 *
 *   Available = max(0, Packed for SOC - Already Dispatched for SOC)
 *
 * Packed comes from `ProductionEntryService.findPackingSocSummaries` (the same
 * figure Daily Packing Entry and Sales Intelligence show). Already Dispatched
 * is every other confirmed / shipped / delivered delivery line of the SOC
 * (the line's own [SOC: ...] tag, else the delivery header's SOC).
 *
 * Only packing-governed items are checked: finished goods that have Daily
 * Packing Entry (HAND-PACK) history, i.e. Spoke sets. Items of divisions that
 * never pack through Daily Packing Entry, and loose nipples, are not gated.
 */

export const SOC_PACKING_SHORTFALL = 'SOC_PACKING_SHORTFALL';
export const MIN_OVERRIDE_REASON_LENGTH = 10;

export interface PackingGateLine {
  lineNumber?: number;
  socNo: string;
  itemId: string;
  itemCode: string;
  /** Requested quantity in GRS. */
  requestedGrs: number;
}

export interface SocItemPackingPosition {
  packedGrs: number;
  dispatchedGrs: number;
  availableGrs: number;
}

export interface PackingShortfall extends SocItemPackingPosition {
  socNo: string;
  itemId: string;
  itemCode: string;
  requestedGrs: number;
  message: string;
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export const socItemKey = (socNo: string, itemId: string) => `${normalizeSoc(socNo)}__${itemId}`;

/** "SOC-2026-5826" and "soc-2026-05826" are the same SOC. */
export function normalizeSoc(socNo: unknown): string {
  return String(socNo ?? '')
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/-0+(\d)/g, '-$1');
}

/** SOC named on a delivery line ("... [SOC: SOC-2026-05826]"), else ''. */
export function deliveryLineSocTag(description: unknown): string {
  const m = String(description ?? '').match(/\[SOC:\s*([^\]]+)\]/i) || String(description ?? '').match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+)/i);
  return m ? m[1].trim() : '';
}

/**
 * Quantity in GRS for a line unit: GRS as is, PCS / 144, CTN x gross per carton.
 * Returns null for any other unit (not a packed Spoke unit, so not gated).
 */
export function toGrs(qty: unknown, uomCode: unknown, grossPerCarton?: unknown): number | null {
  const n = Number(qty) || 0;
  const unit = String(uomCode ?? '').trim().toUpperCase();
  if (unit === 'GRS' || unit === 'GROSS') return n;
  if (unit === 'PCS' || unit === 'PC' || unit === 'EA') return n / 144;
  if (unit === 'CTN' || unit === 'CARTON') return n * (Number(grossPerCarton) > 0 ? Number(grossPerCarton) : 10);
  return null;
}

const fmt = (n: number) => round2(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

export function shortfallMessage(s: Omit<PackingShortfall, 'message'>): string {
  return (
    `Insufficient packed stock for SOC ${s.socNo}, item ${s.itemCode}: ` +
    `Packed ${fmt(s.packedGrs)} GRS, Already Dispatched ${fmt(s.dispatchedGrs)} GRS, ` +
    `Available ${fmt(s.availableGrs)} GRS (Requested ${fmt(s.requestedGrs)} GRS).`
  );
}

/**
 * Lines of one delivery whose SOC + item request more than the available packed
 * balance. Several lines for the same SOC + item are added together.
 */
export function findPackingShortfalls(
  lines: PackingGateLine[],
  positionOf: (socNo: string, itemId: string, itemCode: string) => SocItemPackingPosition,
): PackingShortfall[] {
  const requested = new Map<string, { line: PackingGateLine; qty: number }>();
  lines.forEach((l) => {
    if (!l.socNo || !l.itemId) return;
    const key = socItemKey(l.socNo, l.itemId);
    const cur = requested.get(key) || { line: l, qty: 0 };
    cur.qty += Number(l.requestedGrs) || 0;
    requested.set(key, cur);
  });
  const out: PackingShortfall[] = [];
  requested.forEach(({ line, qty }) => {
    const pos = positionOf(line.socNo, line.itemId, line.itemCode);
    // 0.01 GRS tolerance for rounding of carton / piece conversions.
    if (round2(qty) <= round2(pos.availableGrs) + 0.01) return;
    const s = {
      socNo: line.socNo,
      itemId: line.itemId,
      itemCode: line.itemCode,
      packedGrs: round2(pos.packedGrs),
      dispatchedGrs: round2(pos.dispatchedGrs),
      availableGrs: round2(pos.availableGrs),
      requestedGrs: round2(qty),
    };
    out.push({ ...s, message: shortfallMessage(s) });
  });
  return out;
}

export function positionFrom(packedGrs: number, dispatchedGrs: number): SocItemPackingPosition {
  const packed = Math.max(0, Number(packedGrs) || 0);
  const dispatched = Math.max(0, Number(dispatchedGrs) || 0);
  return { packedGrs: round2(packed), dispatchedGrs: round2(dispatched), availableGrs: round2(Math.max(0, packed - dispatched)) };
}

/** Loose nipple components are not packed through Daily Packing Entry. */
export function isLooseNippleItem(itemCode: unknown, itemName: unknown): boolean {
  const code = String(itemCode ?? '').toUpperCase();
  const name = String(itemName ?? '');
  return code.startsWith('FG-NP-') || (name.toLowerCase().includes('nipple') && !name.includes('_'));
}
