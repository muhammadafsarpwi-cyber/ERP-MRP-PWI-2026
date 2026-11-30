import { normalizeSocNo, packingSocTag } from './spoke-nipple-position.util';

/**
 * Canonical packed quantities: the same rows and the same Gross rule that
 * Daily Packing Entry uses (`ProductionEntryService.findPackingSocSummary`):
 *
 *  - rows: active HAND-PACK production entries, plus opening-stock packing
 *    rows in `stock_ledger` (PRODUCTION_ITEM_OPEN_STOCK,
 *    PRODUCTION_STOCK_ADJUSTMENT, OPENING_STOCK);
 *  - Gross per row: "Gross: N" / "(N Gross" / "N GRS" in the remarks,
 *    otherwise PCS / 144; Cartons: "Cartons: N" / "[N CTN", otherwise PCS / 1440.
 *
 * Sales Intelligence (Items & FG, Order Fulfillment) must use this so every
 * module shows the same packed numbers.
 */

export interface PackingSourceRow {
  itemId: string | null;
  remarks: string | null;
  pcs: number | string | null;
}

export interface CanonicalPackingBatch {
  itemId: string;
  /** Normalised SOC number, or '' for Safety Stock / unassigned batches. */
  socNo: string;
  grs: number;
  ctn: number;
  pcs: number;
}

/** SOC on a packing batch: the "SOC:" tag, else any SOC number in the text. */
export function packingBatchSocNo(remarks: unknown): string {
  const text = String(remarks ?? '');
  const tagged = packingSocTag(text);
  const raw = tagged || (text.match(/SOC-\d{4}-\d+/i)?.[0] ?? '');
  return raw ? normalizeSocNo(raw) : '';
}

/** One row -> one batch, using Daily Packing Entry's Gross / Carton rule. */
export function parsePackingBatch(row: PackingSourceRow): CanonicalPackingBatch | null {
  if (!row || !row.itemId) return null;
  const text = String(row.remarks || '');
  const pcs = Number(row.pcs || 0);
  const ctnMatch = text.match(/Cartons:\s*([\d.]+)/i) || text.match(/\[([\d.]+)\s*CTN/i);
  const grsMatch = text.match(/Gross:\s*([\d.]+)/i) || text.match(/\(([\d.]+)\s*Gross/i) || text.match(/([\d.]+)\s*GRS/i);
  return {
    itemId: String(row.itemId),
    socNo: packingBatchSocNo(text),
    ctn: ctnMatch ? Number(ctnMatch[1]) : Math.round(pcs / 1440),
    grs: grsMatch ? Number(grsMatch[1]) : Math.round(pcs / 144),
    pcs,
  };
}

export interface CanonicalPackingTotals {
  /** `${normalisedSoc}__${itemId}` -> GRS */
  bySocItem: Map<string, number>;
  /** normalised SOC -> GRS */
  bySoc: Map<string, number>;
  /** itemId -> GRS (every batch of the item: SOC, Safety Stock, unassigned) */
  byItem: Map<string, number>;
}

export function summarizeCanonicalPacking(batches: CanonicalPackingBatch[]): CanonicalPackingTotals {
  const bySocItem = new Map<string, number>();
  const bySoc = new Map<string, number>();
  const byItem = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, qty: number) => map.set(key, (map.get(key) || 0) + qty);
  for (const b of batches) {
    add(byItem, b.itemId, b.grs);
    if (b.socNo) {
      add(bySoc, b.socNo, b.grs);
      add(bySocItem, `${b.socNo}__${b.itemId}`, b.grs);
    }
  }
  return { bySocItem, bySoc, byItem };
}

export const socItemKey = (socNo: unknown, itemId: unknown): string => `${normalizeSocNo(socNo)}__${String(itemId ?? '')}`;
