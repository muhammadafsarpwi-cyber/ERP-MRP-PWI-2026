import {
  isOpenWithoutNipplePacking,
  isSafetyStockPacking,
  normalizeSocNo,
  packingSocTag,
} from './spoke-nipple-position.util';

/**
 * FGR Available: finished goods packed and sitting ready in the FG warehouse,
 * broken down by customer, SOC, item and packing style.
 *
 * Source rows are the Daily Packing Entry batches (HAND-PACK production
 * entries and opening-stock packing rows):
 *   - a batch tagged "SOC: SOC-…" belongs to that SOC while the SOC is open;
 *   - a batch tagged "SOC: SAFETY_STOCK" / "Customer: SAFETY STOCK" is Safety Stock;
 *   - a batch still waiting for nipples (WITHOUT_NIPPLE) is never received into
 *     the FG Dispatch Warehouse, so it is not ready stock.
 * Dispatches of a SOC item are taken from its oldest batches first (first in,
 * first out), so what remains is the most recently packed cartons and their style.
 */

export const NOT_RECORDED_STYLE = 'Not recorded';
export const SAFETY_STOCK_CUSTOMER = 'Safety Stock / Unassigned';

export interface FgrOpenOrder {
  socNo: string;
  customerId?: string | null;
  customerName: string;
}

export interface FgrPackingBatch {
  itemId: string;
  itemCode?: string | null;
  itemName?: string | null;
  uom?: string | null;
  remarks: string;
  packingMode?: string | null;
  packedAt?: string | Date | null;
  /** Quantity in the item's sales unit (GRS for Spoke). */
  qty: number;
  pcs: number;
  cartons: number;
  /** Division of the batch / item; used to scope Safety Stock rows. */
  divisionId?: string | null;
}

export interface FgrAvailableRow {
  customerId: string | null;
  customerName: string;
  socNo: string | null;
  isSafetyStock: boolean;
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
  packingStyle: string;
  readyCartons: number;
  readyQty: number;
  readyPcs: number;
  batchNos: string[];
  oldestPackedAt: string | null;
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Loose nipple stock (FG-NP-… components, or a "Nipple" item that is not a
 * spoke set "Spoke__Nipple") is not ready finished goods for dispatch; same
 * rule as the Pipeline Overview nipple analytics.
 */
export function isLooseNippleItem(itemCode: unknown, itemName: unknown): boolean {
  const code = String(itemCode ?? '').toUpperCase();
  const name = String(itemName ?? '');
  return code.startsWith('FG-NP-') || (name.toLowerCase().includes('nipple') && !name.includes('_'));
}

export function packingStyleOf(remarks: unknown): string {
  const m = String(remarks ?? '').match(/Style:\s*([^|\]\n]+)/i);
  const style = m ? m[1].trim() : '';
  return style || NOT_RECORDED_STYLE;
}

export function packingBatchNoOf(remarks: unknown): string {
  const m = String(remarks ?? '').match(/Batch:\s*([^|\s\]]+)/i);
  return m ? m[1].trim() : '';
}

/** Cartons written on a batch ("Cartons: 31 (310 Gross / …)" or "[31 CTN …]"). */
export function packingCartonsOf(remarks: unknown, pcs: number): number {
  const text = String(remarks ?? '');
  const m = text.match(/Cartons:\s*([\d.]+)/i) || text.match(/\[([\d.]+)\s*CTN/i);
  return m ? Number(m[1]) || 0 : Math.round((Number(pcs) || 0) / 1440);
}

/** Gross written on a batch ("(310 Gross / …)", "Gross: 40", "40 GRS"), else pcs / 144. */
export function packingGrossOf(remarks: unknown, pcs: number): number {
  const text = String(remarks ?? '');
  const m = text.match(/Gross:\s*([\d.]+)/i) || text.match(/\(([\d.]+)\s*Gross/i) || text.match(/([\d.]+)\s*GRS/i);
  return m ? Number(m[1]) || 0 : Math.round((Number(pcs) || 0) / 144);
}

const time = (d: unknown) => {
  const t = d ? new Date(d as any).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
};

export interface FgrWarehouseStock {
  itemId: string;
  itemCode?: string | null;
  itemName?: string | null;
  uom?: string | null;
  /** Live on-hand in the item's sales unit. */
  qty: number;
  /** Live on-hand in pieces (base unit). */
  pcs: number;
  divisionId?: string | null;
}

interface Piece {
  groupKey: string;
  order: FgrOpenOrder | null;
  batch: FgrPackingBatch;
  left: number;
}

/**
 * Ready stock rows with a positive quantity only (zero rows are never returned).
 *
 * - `dispatchedBySocItem` is keyed `${normalizeSocNo(soc)}__${itemId}` in the item's sales unit.
 * - `scopeDivisionIds` (null = all) limits Safety Stock batches and warehouse items to the division.
 * - `warehouseByItem`, when given, reconciles every item to the live warehouse on-hand:
 *     packing batches above the warehouse figure are removed from Safety Stock first
 *     (oldest first), then from SOC batches (oldest first); warehouse stock without any
 *     packing batch is shown as Safety Stock / Unassigned with style "Not recorded".
 *   So the FGR total per item always equals the live warehouse balance.
 */
export function computeFgrAvailable(input: {
  openOrders: FgrOpenOrder[];
  batches: FgrPackingBatch[];
  dispatchedBySocItem: Map<string, number>;
  scopeDivisionIds?: Set<string> | null;
  warehouseByItem?: Map<string, FgrWarehouseStock> | null;
}): FgrAvailableRow[] {
  const inScope = (divisionId?: string | null) =>
    !input.scopeDivisionIds || (!!divisionId && input.scopeDivisionIds.has(String(divisionId)));
  const orderBySoc = new Map<string, FgrOpenOrder>();
  input.openOrders.forEach((o) => {
    const key = normalizeSocNo(o.socNo);
    if (key) orderBySoc.set(key, o);
  });

  // 1. Packing batches per SOC item / Safety Stock item (never WITHOUT_NIPPLE).
  type Group = { order: FgrOpenOrder | null; batches: FgrPackingBatch[] };
  const groups = new Map<string, Group>();
  for (const b of input.batches) {
    if (!b.itemId || !(Number(b.qty) > 0)) continue;
    if (isLooseNippleItem(b.itemCode, b.itemName)) continue;
    if (isOpenWithoutNipplePacking({ packingMode: b.packingMode, remarks: b.remarks })) continue;
    let key: string;
    let order: FgrOpenOrder | null = null;
    if (isSafetyStockPacking(b.remarks)) {
      if (!inScope(b.divisionId)) continue;
      key = `SAFETY__${b.itemId}`;
    } else {
      const soc = normalizeSocNo(packingSocTag(b.remarks));
      const hit = soc ? orderBySoc.get(soc) : undefined;
      if (!hit) continue;
      order = hit;
      key = `${soc}__${b.itemId}`;
    }
    const g = groups.get(key) || { order, batches: [] };
    g.batches.push(b);
    groups.set(key, g);
  }

  // 2. Dispatches of a SOC item come off its oldest batches first.
  const pieces: Piece[] = [];
  groups.forEach((g, groupKey) => {
    const sorted = [...g.batches].sort((a, b) => time(a.packedAt) - time(b.packedAt));
    let toConsume = g.order ? Math.max(0, Number(input.dispatchedBySocItem.get(groupKey)) || 0) : 0;
    for (const b of sorted) {
      const qty = Number(b.qty) || 0;
      const used = Math.min(qty, toConsume);
      toConsume -= used;
      const left = qty - used;
      if (left > 0.0001) pieces.push({ groupKey, order: g.order, batch: b, left });
    }
  });

  // 3. Reconcile each item to the live warehouse on-hand.
  if (input.warehouseByItem) {
    const byItem = new Map<string, Piece[]>();
    pieces.forEach((p) => {
      const list = byItem.get(p.batch.itemId) || [];
      list.push(p);
      byItem.set(p.batch.itemId, list);
    });
    const itemIds = new Set<string>([...Array.from(byItem.keys())]);
    input.warehouseByItem.forEach((w, id) => {
      if (inScope(w.divisionId) && Number(w.qty) > 0 && !isLooseNippleItem(w.itemCode, w.itemName)) itemIds.add(id);
    });
    itemIds.forEach((itemId) => {
      const list = byItem.get(itemId) || [];
      const w = input.warehouseByItem!.get(itemId);
      const onHand = Math.max(0, Number(w?.qty) || 0);
      const packed = list.reduce((s, p) => s + p.left, 0);
      if (packed > onHand + 0.0001) {
        let excess = packed - onHand;
        const order = [...list].sort(
          (a, b) => Number(!!a.order) - Number(!!b.order) || time(a.batch.packedAt) - time(b.batch.packedAt),
        );
        for (const p of order) {
          if (excess <= 0.0001) break;
          const cut = Math.min(p.left, excess);
          p.left -= cut;
          excess -= cut;
        }
      } else if (onHand - packed >= 0.5 && w) {
        const extra = onHand - packed;
        pieces.push({
          groupKey: `SAFETY__${itemId}`,
          order: null,
          left: extra,
          batch: {
            itemId,
            itemCode: w.itemCode,
            itemName: w.itemName,
            uom: w.uom,
            remarks: '',
            qty: extra,
            pcs: onHand > 0 ? (Number(w.pcs) || 0) * (extra / onHand) : 0,
            cartons: 0,
            divisionId: w.divisionId,
          },
        });
      }
    });
  }

  // 4. Group by customer / SOC / item / packing style.
  const rows = new Map<string, FgrAvailableRow>();
  for (const p of pieces) {
    if (p.left <= 0.0001) continue;
    const b = p.batch;
    const qty = Number(b.qty) || 0;
    const share = qty > 0 ? p.left / qty : 0;
    const style = packingStyleOf(b.remarks);
    const rowKey = `${p.groupKey}__${style.toLowerCase()}`;
    const row =
      rows.get(rowKey) ||
      ({
        customerId: p.order?.customerId ?? null,
        customerName: p.order?.customerName || SAFETY_STOCK_CUSTOMER,
        socNo: p.order?.socNo ?? null,
        isSafetyStock: !p.order,
        itemId: b.itemId,
        itemCode: String(b.itemCode || ''),
        itemName: String(b.itemName || ''),
        uom: String(b.uom || 'GRS'),
        packingStyle: style,
        readyCartons: 0,
        readyQty: 0,
        readyPcs: 0,
        batchNos: [],
        oldestPackedAt: null,
      } as FgrAvailableRow);
    row.readyCartons += (Number(b.cartons) || 0) * share;
    row.readyQty += p.left;
    row.readyPcs += (Number(b.pcs) || 0) * share;
    const batchNo = packingBatchNoOf(b.remarks);
    if (batchNo && !row.batchNos.includes(batchNo)) row.batchNos.push(batchNo);
    if (b.packedAt) {
      const iso = new Date(b.packedAt as any).toISOString();
      if (!row.oldestPackedAt || iso < row.oldestPackedAt) row.oldestPackedAt = iso;
    }
    rows.set(rowKey, row);
  }

  return Array.from(rows.values())
    .map((r) => ({
      ...r,
      readyCartons: Math.round(r.readyCartons),
      readyQty: round2(r.readyQty),
      readyPcs: Math.round(r.readyPcs),
    }))
    // Zero-hide: a row that rounds to 0 in the sales unit is not shown.
    .filter((r) => Math.round(r.readyQty) > 0)
    .sort(
      (a, b) =>
        Number(a.isSafetyStock) - Number(b.isSafetyStock) ||
        a.customerName.localeCompare(b.customerName) ||
        String(a.socNo || '').localeCompare(String(b.socNo || '')) ||
        a.itemCode.localeCompare(b.itemCode) ||
        b.readyQty - a.readyQty,
    );
}
