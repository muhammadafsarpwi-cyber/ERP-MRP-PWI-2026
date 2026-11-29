/**
 * Edit-mode stock for Daily Packing Entry.
 *
 * The live store balance already has the entry's own consumption taken out.
 * When an entry is opened for editing, that consumption is added back, so a
 * 50-carton entry with 4 cartons left in store can be raised to 53 or 54
 * (4 + 50 = 54) instead of being blocked by the 4 that remain.
 */

export interface PostedConsumptionRow {
  itemId: string;
  warehouseId: string;
  quantity: number;
  itemCode?: string;
  itemName?: string;
  /** Nipples posted by "Complete Nipple": the edit neither re-checks nor re-posts them. */
  managedByCompletion?: boolean;
}

export interface PostedConsumptionResponse {
  entryId?: string;
  entryNumber?: string;
  nippleManagedByCompletion?: boolean;
  consumption?: PostedConsumptionRow[];
}

export interface OwnConsumptionIndex {
  entryId: string;
  /** `itemId|warehouseId` → quantity this entry already consumed (base UOM, as on the balance). */
  byKey: Record<string, number>;
  /** True when the entry's nipples belong to the Complete Nipple flow. */
  nippleManagedByCompletion: boolean;
  /**
   * Set when the posted ledger could not be read: the add-back is estimated
   * from the batch's original saved cartons through the BOM instead.
   */
  estimate?: { originalCartons: number; pendingNipple: boolean };
}

const keyOf = (itemId: string, warehouseId?: string | null) => `${itemId}|${warehouseId || ''}`;

/** Unwraps `{ success, data }` and builds the per-store lookup. */
export function buildOwnConsumptionIndex(entryId: string, raw: any): OwnConsumptionIndex {
  const res: PostedConsumptionResponse = raw?.data && !Array.isArray(raw.data) && raw.data.consumption !== undefined
    ? raw.data
    : (raw || {});
  const byKey: Record<string, number> = {};
  for (const row of res.consumption || []) {
    const qty = Number(row?.quantity);
    if (!row?.itemId || !row?.warehouseId || !Number.isFinite(qty) || qty <= 0) continue;
    const k = keyOf(row.itemId, row.warehouseId);
    byKey[k] = (byKey[k] || 0) + qty;
  }
  return { entryId, byKey, nippleManagedByCompletion: !!res.nippleManagedByCompletion };
}

/** Live balance plus what this entry already took from the same store. */
export function addBackOwnConsumption(
  available: number,
  index: OwnConsumptionIndex | null | undefined,
  itemId: string,
  warehouseId?: string | null,
): { available: number; addedBack: number } {
  const base = Number.isFinite(Number(available)) ? Number(available) : 0;
  if (!index || !itemId) return { available: base, addedBack: 0 };
  const addedBack = index.byKey[keyOf(itemId, warehouseId)] || 0;
  return { available: base + addedBack, addedBack };
}

/** Company-wide total plus everything this entry consumed of the item (any store). */
export function addBackOwnConsumptionTotal(
  total: number,
  index: OwnConsumptionIndex | null | undefined,
  itemId: string,
): number {
  const base = Number.isFinite(Number(total)) ? Number(total) : 0;
  if (!index || !itemId) return base;
  const prefix = `${itemId}|`;
  return base + Object.entries(index.byKey).reduce((s, [k, v]) => (k.startsWith(prefix) ? s + v : s), 0);
}

/**
 * Store balances are kept in the component's BASE unit (PCS for every spoke
 * and nipple component). Convert by that unit — never by guessing from the
 * size of the number (62 PCS used to show as 62 GRS).
 */
export function stockToGrossPcs(raw: number, baseUomCode: string | null | undefined, pcsPerGross: number): { gross: number; pcs: number } {
  const value = Number.isFinite(Number(raw)) ? Number(raw) : 0;
  const per = pcsPerGross > 0 ? pcsPerGross : 144;
  const uom = String(baseUomCode || 'PCS').toUpperCase();
  if (uom === 'GRS' || uom === 'GROSS') {
    return { gross: Math.round(value * 10) / 10, pcs: Math.round(value * per) };
  }
  return { gross: Math.round((value / per) * 10) / 10, pcs: Math.round(value) };
}

/**
 * Last-resort edit add-back when the posted ledger cannot be read: what the
 * batch's ORIGINAL saved cartons took of this component through the BOM
 * (e.g. 28 CTN × 5 GRS = 140 GRS). Nipples of a batch still waiting for
 * nipples were never deducted.
 */
export function estimateOwnDeductionGross(
  grossPerCarton: number,
  originalCartons: number,
  opts: { isNipple?: boolean; pendingNipple?: boolean; excluded?: boolean } = {},
): number {
  if (opts.excluded || (opts.isNipple && opts.pendingNipple)) return 0;
  const g = Number(grossPerCarton) * Number(originalCartons);
  return Number.isFinite(g) && g > 0 ? Math.round(g * 100) / 100 : 0;
}

/** Builds the add-back index from Inventory → Stock Ledger report rows of one entry. */
export function buildOwnConsumptionIndexFromLedgerRows(entryId: string, rows: any[]): OwnConsumptionIndex {
  const net = new Map<string, PostedConsumptionRow>();
  for (const r of rows || []) {
    const type = String(r?.transactionType || r?.transaction_type || '');
    if (type !== 'PRODUCTION_CONSUMPTION' && type !== 'PRODUCTION_REVERSAL') continue;
    const itemId = r?.itemId || r?.item_id || r?.item?.id;
    const warehouseId = r?.warehouseId || r?.warehouse_id || r?.warehouse?.id;
    if (!itemId || !warehouseId) continue;
    const qty = Number(r?.quantity) || 0;
    const sign = String(r?.direction || '').toUpperCase() === 'OUT' ? 1 : -1;
    const k = `${itemId}|${warehouseId}`;
    const cur = net.get(k) || { itemId, warehouseId, quantity: 0 };
    cur.quantity += sign * qty;
    net.set(k, cur);
  }
  return buildOwnConsumptionIndex(entryId, { consumption: Array.from(net.values()) });
}
