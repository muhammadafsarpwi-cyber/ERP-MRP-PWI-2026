import { normalizeSocNo } from './spoke-nipple-position.util';

/**
 * Canonical packed quantities: the same rows and the same Gross rule that
 * Daily Packing Entry uses (`ProductionEntryService.findPackingSocSummary`):
 *
 *  - rows: active HAND-PACK production entries, plus opening-stock packing
 *    rows in `stock_ledger` (PRODUCTION_ITEM_OPEN_STOCK,
 *    PRODUCTION_STOCK_ADJUSTMENT, OPENING_STOCK);
 *  - SOC: the SOC number appears anywhere in the remarks (the summary uses
 *    `remarks ILIKE '%SOC-…%'`), in either remark format the packing screen
 *    writes: "… | SOC: SOC-2026-05831 | …" and
 *    "… — Customer: X (SOC: SOC-2026-05831) | …";
 *  - totals per item id AND per item code (the summary keys both, so a batch
 *    saved under a duplicate item record with the same code still counts);
 *  - Gross per row: "Gross: N" / "(N Gross" / "N GRS" in the remarks,
 *    otherwise PCS / 144; Cartons: "Cartons: N" / "[N CTN", otherwise PCS / 1440.
 *
 * Sales Intelligence (Items & FG, Order Fulfillment) must use this so every
 * module shows the same packed numbers.
 */

export interface PackingSourceRow {
  itemId: string | null;
  itemCode?: string | null;
  remarks: string | null;
  pcs: number | string | null;
}

export interface CanonicalPackingBatch {
  itemId: string;
  /** Upper-cased item code, or '' when unknown. */
  itemCode: string;
  /** Normalised SOC number, or '' for Safety Stock / unassigned batches. */
  socNo: string;
  grs: number;
  ctn: number;
  pcs: number;
}

const SOC_NO = /SOC-\d{4}-\d+/i;

/**
 * SOC on a packing batch. Only a real SOC number counts ("SOC-YYYY-N"); the
 * one written after "SOC:" wins, else the first SOC number in the text.
 * "SOC: SAFETY_STOCK" has no SOC number, so it is not an SOC batch.
 * (Parsing the "SOC:" tag up to the next "|" used to swallow the ")" of the
 * "(SOC: SOC-2026-05831)" item-line format, so those batches matched no SOC.)
 */
export function packingBatchSocNo(remarks: unknown): string {
  const text = String(remarks ?? '');
  const tagged = text.match(/SOC:\s*(SOC-\d{4}-\d+)/i)?.[1];
  const raw = tagged || text.match(SOC_NO)?.[0] || '';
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
    itemCode: String(row.itemCode || '').trim().toUpperCase(),
    socNo: packingBatchSocNo(text),
    ctn: ctnMatch ? Number(ctnMatch[1]) : Math.round(pcs / 1440),
    grs: grsMatch ? Number(grsMatch[1]) : Math.round(pcs / 144),
    pcs,
  };
}

export interface CanonicalPackingTotals {
  /** `${normalisedSoc}__${itemKey}` -> GRS, itemKey = item id or `code:<ITEM CODE>` */
  bySocItem: Map<string, number>;
  /** normalised SOC -> GRS */
  bySoc: Map<string, number>;
  /** itemKey -> GRS (every batch of the item: SOC, Safety Stock, unassigned) */
  byItem: Map<string, number>;
}

const codeKey = (itemCode: unknown): string => {
  const code = String(itemCode ?? '').trim().toUpperCase();
  return code ? `code:${code}` : '';
};

export function summarizeCanonicalPacking(batches: CanonicalPackingBatch[]): CanonicalPackingTotals {
  const bySocItem = new Map<string, number>();
  const bySoc = new Map<string, number>();
  const byItem = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, qty: number) => {
    if (key) map.set(key, (map.get(key) || 0) + qty);
  };
  for (const b of batches) {
    const keys = [b.itemId, codeKey(b.itemCode)].filter(Boolean);
    keys.forEach((k) => add(byItem, k, b.grs));
    if (b.socNo) {
      add(bySoc, b.socNo, b.grs);
      keys.forEach((k) => add(bySocItem, `${b.socNo}__${k}`, b.grs));
    }
  }
  return { bySocItem, bySoc, byItem };
}

export const socItemKey = (socNo: unknown, itemId: unknown): string => `${normalizeSocNo(socNo)}__${String(itemId ?? '')}`;

/**
 * Packed GRS for one SOC line. Looks up by item code first (covers every item
 * record with that code, as Daily Packing Entry does), then by item id.
 */
export function packedForSocItem(
  totals: CanonicalPackingTotals,
  socNo: unknown,
  itemId: unknown,
  itemCode?: unknown,
): number | undefined {
  const byCode = codeKey(itemCode) ? totals.bySocItem.get(socItemKey(socNo, codeKey(itemCode))) : undefined;
  return byCode ?? totals.bySocItem.get(socItemKey(socNo, itemId));
}

/** Packed GRS for an item across all batches (code first, then id). */
export function packedForItem(totals: CanonicalPackingTotals, itemId: unknown, itemCode?: unknown): number | undefined {
  const byCode = codeKey(itemCode) ? totals.byItem.get(codeKey(itemCode)) : undefined;
  return byCode ?? totals.byItem.get(String(itemId ?? ''));
}
