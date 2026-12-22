import {
  spokePackingModeLabel,
  spokePackingModeOf,
} from '../../production/services/packing-consolidation.util';
import {
  isLooseNippleItem,
  packingBatchNoOf,
  packingCartonsOf,
  packingGrossOf,
  packingStyleKey,
  packingStyleOf,
  packingWeightKgOf,
} from './fgr-available.util';
import { deliveryLineSocTag, normalizeSoc, socItemKey, toGrs } from './sales-delivery-packing-gate';
import { findUnpostedDispatchIds } from './soc-fulfilment.util';
import { isOpenWithoutNipplePacking, isSafetyStockPacking, packingSocTag } from './spoke-nipple-position.util';

/**
 * Packed batches of a SOC for the Delivery Note.
 *
 * One row per packing batch record. A batch NUMBER is not unique (outer-only
 * and inner-only cartons of one SOC can both be PKG-2026-0001), so a batch is
 * identified by its Production Entry number, or by its ledger row for opening
 * stock.
 *
 * A delivery line names the batch it loads in its description, next to the
 * existing [SOC: …] tag:
 *   [Batch: PKG-2026-0001 | PE-2026-06210 | Only Outer Packing]
 */

export interface SocPackedBatch {
  key: string;
  batchNo: string;
  entryNumber: string | null;
  socNo: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  /** Packing date, YYYY-MM-DD. */
  packedAt: string | null;
  packingMode: string;
  packingModeLabel: string;
  packingStyle: string;
  /** Packed for Safety Stock, then allocated to this SOC. */
  shiftedFromSafetyStock: boolean;
  /** Not in the dispatch warehouse until its nipples are added. */
  awaitingNipples: boolean;
  packedCartons: number;
  packedGrs: number;
  packedPcs: number;
  packedNetKg: number;
  dispatchedCartons: number;
  dispatchedGrs: number;
  remainingCartons: number;
  remainingGrs: number;
  remainingPcs: number;
  remainingNetKg: number;
}

export interface PackedBatchDispatch {
  socNo: string;
  itemId: string;
  grs: number;
  batchKey: string;
  packingStyle: string;
}

type Queryable = { query: (sql: string, params?: any[]) => Promise<any> };

const EPS = 0.0001;
const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** Batch key named on a delivery line, else ''. */
export function deliveryLineBatchKey(description: unknown): string {
  const m = String(description ?? '').match(/\[Batch:\s*[^|\]]*\|\s*([^|\]]+?)\s*(?:\||\])/i);
  return m ? m[1].trim().toUpperCase() : '';
}

/**
 * Takes dispatches off the batches: a line that names its batch comes off that
 * batch, a line that names only a packing style comes off that style oldest
 * first, and everything else (lines saved before batches were recorded) comes
 * off the oldest batches first. Batches awaiting nipples cannot have left.
 */
export function allocateDispatches(batches: SocPackedBatch[], dispatches: PackedBatchDispatch[]): SocPackedBatch[] {
  const left = new Map(batches.map((b) => [b.key, b.awaitingNipples ? 0 : b.packedGrs] as [string, number]));
  const byAge = batches
    .filter((b) => !b.awaitingNipples)
    .sort((a, b) => String(a.packedAt || '').localeCompare(String(b.packedAt || '')));
  const take = (d: PackedBatchDispatch, qty: number, matches: (b: SocPackedBatch) => boolean): number => {
    let rest = qty;
    for (const b of byAge) {
      if (rest <= EPS) break;
      if (socItemKey(b.socNo, b.itemId) !== socItemKey(d.socNo, d.itemId) || !matches(b)) continue;
      const used = Math.min(left.get(b.key) || 0, rest);
      left.set(b.key, (left.get(b.key) || 0) - used);
      rest -= used;
    }
    return rest;
  };
  const afterBatch = dispatches.map((d) => ({
    d, rest: d.batchKey ? take(d, d.grs, (b) => b.key === d.batchKey) : d.grs,
  }));
  const afterStyle = afterBatch.map(({ d, rest }) => ({
    d,
    rest: d.packingStyle ? take(d, rest, (b) => packingStyleKey(b.packingStyle) === packingStyleKey(d.packingStyle)) : rest,
  }));
  afterStyle.forEach(({ d, rest }) => take(d, rest, () => true));

  return batches.map((b) => {
    if (b.awaitingNipples) return b;
    const remaining = left.get(b.key) || 0;
    const share = b.packedGrs > 0 ? remaining / b.packedGrs : 0;
    return {
      ...b,
      dispatchedCartons: round2(b.packedCartons * (1 - share)),
      dispatchedGrs: round2(b.packedGrs - remaining),
      remainingCartons: round2(b.packedCartons * share),
      remainingGrs: round2(remaining),
      remainingPcs: Math.round(b.packedPcs * share),
      remainingNetKg: round2(b.packedNetKg * share),
    };
  });
}

function toBatch(r: any): SocPackedBatch {
  const pcs = Number(r.pcs) || 0;
  const awaiting = isOpenWithoutNipplePacking({ packingMode: r.packingMode, remarks: r.remarks });
  const recorded = spokePackingModeOf(r);
  // Nipples added later: the cartons are full sets now.
  const mode = awaiting ? 'WITHOUT_NIPPLE' : recorded === 'WITHOUT_NIPPLE' ? 'FULL_SET' : recorded;
  const cartons = packingCartonsOf(r.remarks, pcs);
  const grs = packingGrossOf(r.remarks, pcs);
  const netKg = packingWeightKgOf(r.remarks) || (pcs * (Number(r.weightPerPiece) || 0));
  return {
    key: String(r.entryNumber || `OS-${String(r.id).slice(0, 8)}`).toUpperCase(),
    batchNo: packingBatchNoOf(r.remarks) || String(r.entryNumber || 'Opening stock'),
    entryNumber: r.entryNumber || null,
    socNo: packingSocTag(r.remarks),
    itemId: String(r.itemId),
    itemCode: String(r.itemCode || ''),
    itemName: String(r.itemName || ''),
    packedAt: r.packedAt || null,
    packingMode: mode,
    packingModeLabel: spokePackingModeLabel(mode),
    packingStyle: packingStyleOf(r.remarks),
    shiftedFromSafetyStock: /(?:SHIFTED|ALLOCATED) FROM SAFETY STOCK/i.test(String(r.remarks || '')),
    awaitingNipples: awaiting,
    packedCartons: round2(cartons),
    packedGrs: round2(grs),
    packedPcs: pcs,
    packedNetKg: round2(netKg),
    dispatchedCartons: 0,
    dispatchedGrs: 0,
    remainingCartons: round2(cartons),
    remainingGrs: round2(grs),
    remainingPcs: pcs,
    remainingNetKg: round2(netKg),
  };
}

/** Packed batches of the given SOCs with dispatched and remaining quantities (read only). */
export async function loadSocPackedBatches(
  manager: Queryable,
  companyId: string,
  socNos: string[],
  opts: { excludeDeliveryId?: string; allowedDivisionIds?: string[] } = {},
): Promise<SocPackedBatch[]> {
  const wanted = new Set(socNos.map(normalizeSoc).filter(Boolean));
  // SOC numbers are written with and without leading zeros: match on the
  // trailing digits here, then exactly on the normalised number below.
  const likes = [...wanted].map((s) => s.match(/(\d+)$/)?.[1]).filter((d): d is string => !!d).map((d) => `%${d}%`);
  if (likes.length === 0) return [];

  const divisions = Array.isArray(opts.allowedDivisionIds) ? opts.allowedDivisionIds : null;
  const columns = `i.item_code AS "itemCode", i.name AS "itemName", i.weight_per_piece::float AS "weightPerPiece"`;
  const batchRows = await manager.query(
    `SELECT pe.id, pe.entry_number AS "entryNumber", pe.item_id AS "itemId", ${columns},
            pe.remarks, pe.packing_mode AS "packingMode", pe.actual_quantity::float AS pcs,
            COALESCE(pe.entry_date::date, pe.created_at::date)::text AS "packedAt", pe.created_at AS "createdAt"
       FROM public.production_entries pe
       JOIN public.items i ON i.id = pe.item_id
      WHERE pe.company_id = $1 AND pe.is_active = true AND pe.machine_no ILIKE 'HAND-PACK%'
        AND UPPER(COALESCE(i.item_type, '')) = 'FINISHED_GOOD'
        AND pe.remarks ILIKE ANY($2::text[])
        AND ($3::uuid[] IS NULL OR pe.division_id = ANY($3::uuid[]))
      UNION ALL
     SELECT sl.id, NULL, sl.item_id, ${columns}, sl.notes, NULL, sl.quantity::float,
            COALESCE(sl.transaction_date::date, sl.created_at::date)::text, sl.created_at
       FROM public.stock_ledger sl
       JOIN public.items i ON i.id = sl.item_id
      WHERE sl.company_id = $1
        AND sl.reference_type IN ('PRODUCTION_ITEM_OPEN_STOCK', 'PRODUCTION_STOCK_ADJUSTMENT', 'OPENING_STOCK')
        AND COALESCE(sl.direction, 'IN') = 'IN'
        AND UPPER(COALESCE(i.item_type, '')) = 'FINISHED_GOOD'
        AND sl.notes ILIKE ANY($2::text[])
        AND ($3::uuid[] IS NULL OR i.division_id = ANY($3::uuid[]))
      ORDER BY "packedAt", "createdAt"`,
    [companyId, likes, divisions],
  );
  if (!Array.isArray(batchRows)) return [];
  const batches = batchRows
    .filter((r) => !isLooseNippleItem(r.itemCode, r.itemName) && !isSafetyStockPacking(r.remarks))
    .map(toBatch)
    .filter((b) => wanted.has(normalizeSoc(b.socNo)) && b.packedGrs > 0);
  if (batches.length === 0) return [];

  const lineRows = await manager.query(
    `SELECT sd.id AS "deliveryId", sd.status, so.order_number AS "headerSoc", sdl.item_id AS "itemId",
            sdl.description, sdl.packing_style AS "packingStyle", sdl.quantity::float AS qty,
            u.code AS "uomCode", i.packaging_size::float AS "packagingSize"
       FROM erp_sales.sales_delivery_lines sdl
       JOIN erp_sales.sales_deliveries sd ON sd.id = sdl.delivery_id
       LEFT JOIN erp_sales.sales_orders so ON so.id = sd.sales_order_id
       LEFT JOIN public.uoms u ON u.id = sdl.uom_id
       LEFT JOIN public.items i ON i.id = sdl.item_id
      WHERE sd.company_id = $1 AND sd.deleted_at IS NULL
        AND sd.status IN ('CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED')
        AND sdl.item_id = ANY($2::uuid[])
        AND ($3::uuid IS NULL OR sd.id <> $3::uuid)
      ORDER BY sd.created_at`,
    [companyId, [...new Set(batches.map((b) => b.itemId))], opts.excludeDeliveryId || null],
  );
  const lines: any[] = Array.isArray(lineRows) ? lineRows : [];
  const unposted = await findUnpostedDispatchIds(
    manager as any,
    lines.map((l) => ({ id: l.deliveryId, status: l.status })),
  );
  const dispatches = lines
    .filter((l) => !unposted.has(l.deliveryId))
    .map((l) => ({
      socNo: deliveryLineSocTag(l.description) || String(l.headerSoc || ''),
      itemId: String(l.itemId),
      grs: toGrs(l.qty, l.uomCode || 'GRS', l.packagingSize) ?? 0,
      batchKey: deliveryLineBatchKey(l.description),
      packingStyle: String(l.packingStyle || '').trim(),
    }))
    .filter((d) => d.grs > 0 && wanted.has(normalizeSoc(d.socNo)));
  return allocateDispatches(batches, dispatches);
}

export interface PackedBatchLine {
  lineNumber: number;
  socNo: string;
  itemId: string;
  itemCode: string;
  grs: number;
  batchKey: string;
}

const fmt = (n: number) => round2(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

/**
 * Problems with the batches named on the lines of one delivery:
 *   - `blocking`: a batch of another SOC or item, or one still awaiting nipples;
 *   - `overridable`: more than the batch has left, or no batch named although
 *     the SOC item is ready in two or more packing modes.
 */
export function findPackedBatchIssues(
  lines: PackedBatchLine[],
  batches: SocPackedBatch[],
): { blocking: string[]; overridable: string[] } {
  const blocking: string[] = [];
  const overridable: string[] = [];
  const byKey = new Map(batches.map((b) => [b.key, b]));
  const requested = new Map<string, { grs: number; lineNumbers: number[] }>();
  for (const l of lines) {
    const own = batches.filter((b) => socItemKey(b.socNo, b.itemId) === socItemKey(l.socNo, l.itemId));
    const where = `Line ${l.lineNumber} (SOC ${l.socNo}, item ${l.itemCode})`;
    if (!l.batchKey) {
      const ready = own.filter((b) => b.remainingGrs > EPS);
      const modes = [...new Set(ready.map((b) => b.packingModeLabel))];
      if (modes.length > 1) {
        const list = modes.map((m) => `${m} (${fmt(ready.filter((b) => b.packingModeLabel === m).reduce((s, b) => s + b.remainingCartons, 0))} CTN)`);
        overridable.push(`${where}: select the packed batch to load. Ready: ${list.join(', ')}.`);
      }
      continue;
    }
    const batch = byKey.get(l.batchKey);
    if (!batch || !own.includes(batch)) {
      blocking.push(`${where}: packed batch ${l.batchKey} does not belong to this SOC and item. Select the batch again.`);
      continue;
    }
    if (batch.awaitingNipples) {
      blocking.push(`${where}: batch ${batch.batchNo} (${batch.entryNumber || batch.key}) is packed without nipples. Add its nipples in Daily Packing Entry before dispatch.`);
      continue;
    }
    const cur = requested.get(batch.key) || { grs: 0, lineNumbers: [] };
    cur.grs += l.grs;
    cur.lineNumbers.push(l.lineNumber);
    requested.set(batch.key, cur);
  }
  requested.forEach(({ grs, lineNumbers }, key) => {
    const b = byKey.get(key)!;
    if (round2(grs) <= b.remainingGrs + 0.01) return;
    overridable.push(
      `Line ${lineNumbers.join(', ')}: ${fmt(grs)} GRS requested from batch ${b.batchNo} (${b.packingModeLabel}), ` +
        `but only ${fmt(b.remainingGrs)} GRS (${fmt(b.remainingCartons)} CTN) is left.`,
    );
  });
  return { blocking, overridable };
}
