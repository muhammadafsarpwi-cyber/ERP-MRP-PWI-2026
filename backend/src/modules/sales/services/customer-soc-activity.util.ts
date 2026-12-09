import type { EntityManager } from 'typeorm';
import { exactPackingSocPatterns, packingSoc, resolveHandPackingUom } from '../../production/services/production-open-stock.service';
import { deliveryLineSocTag, normalizeSoc, toGrs } from './sales-delivery-packing-gate';
import { inspectDeliveryStock, SHIPPED_DN_STATUSES } from './soc-fulfilment.util';
import { isOpenWithoutNipplePacking } from './spoke-nipple-position.util';

export interface Quantity {
  cartons: number;
  pcs: number;
  grs: number;
  qty: number;
}

export interface Activity extends Quantity {
  id: string;
  date: string;
  reference: string;
  postedDate?: string;
  batch?: string;
  activity?: string;
  excluded?: boolean;
  gatePass?: string;
}

export interface ItemActivityTotals {
  uom: string;
  packed: Quantity;
  dispatched: Quantity;
}

export interface ItemActivity extends ItemActivityTotals {
  itemId: string;
  pcsPerCarton: number;
  packingRows: Activity[];
  dispatchRows: Activity[];
}

interface Order {
  id: string;
  order_number: string;
  customer_id: string;
}

interface OrderItem {
  order_id: string;
  item_id: string;
  uom: string;
  gross_per_carton: number | null;
}

interface Packing {
  id: string;
  item_id: string;
  reference: string;
  date: string;
  posted_date: string;
  remarks: string;
  mode: string;
  qty: string;
  uom: string;
  direction: string | null;
}

interface Dispatch {
  id: string;
  delivery_id: string;
  item_id: string;
  reference: string;
  date: string;
  gate_pass: string | null;
  sales_order_id: string | null;
  customer_id: string;
  description: string;
}

interface Movement {
  production_entry_id: string;
  batch: string;
  type: string;
  date: string;
  posted_date: string;
  original_date: string | null;
  note: string | null;
}

const PIECES_PER_GROSS = 144;
const DEFAULT_PIECES_PER_CARTON = 1440;

function resolvePiecesPerCarton(grossPerCarton: number | null): number {
  // Item Master stores gross per carton to three decimals and displays whole pieces per carton.
  const pieces = Math.round(Number(grossPerCarton) * PIECES_PER_GROSS);
  return Number.isFinite(pieces) && pieces > 0 ? pieces : DEFAULT_PIECES_PER_CARTON;
}

const zero = (): Quantity => ({ cartons: 0, pcs: 0, grs: 0, qty: 0 });
const round2 = (qty: number) => Math.round(qty * 100) / 100;
const aliases: Record<string, string> = { GROSS: 'GRS', PC: 'PCS', EA: 'PCS', CARTON: 'CTN' };
const normalizeUom = (unit: string) => aliases[unit] || unit;
const pairKey = (orderId: string, itemId: string) => orderId + '|' + itemId;

function accumulate(total: Quantity, row: Quantity) {
  total.cartons += row.cartons;
  total.pcs += row.pcs;
  total.grs += row.grs;
  total.qty += row.qty;
}

function packingQuantity(row: Packing, item: ItemActivity): Quantity {
  const raw = Number(row.qty) * (row.direction === 'OUT' ? -1 : 1);
  const unit = normalizeUom(resolveHandPackingUom(row.qty, row.uom, row.remarks).trim().toUpperCase());
  const grs = toGrs(raw, unit, item.pcsPerCarton / PIECES_PER_GROSS) ?? 0;
  const pcs = unit === 'PCS' ? raw : unit === 'CTN' ? raw * item.pcsPerCarton : grs * PIECES_PER_GROSS;
  const cartons = pcs / item.pcsPerCarton;
  const qty = item.uom === unit ? raw : item.uom === 'GRS' ? grs : item.uom === 'PCS' ? pcs : item.uom === 'CTN' ? cartons : 0;
  return { cartons, pcs, grs, qty };
}

export async function loadCustomerSocActivity(
  manager: EntityManager, companyId: string, orderIds: string[], divisionIds?: string[], itemId?: string,
) {
  const orders: Order[] = await manager.query(
    `SELECT id, order_number, customer_id FROM erp_sales.sales_orders
      WHERE company_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL
        AND ($3::uuid[] IS NULL OR division_id = ANY($3))
        AND UPPER(TRIM(COALESCE(status, ''))) NOT IN ('DRAFT', 'CANCELLED', 'CANCELED', 'VOID')`,
    [companyId, orderIds, divisionIds ?? null],
  );
  const byOrder = new Map(orders.map((order) => [order.id, order]));
  const bySoc = new Map(orders.map((order) => [normalizeSoc(order.order_number), order]));
  const orderKeys = [...byOrder.keys()];
  const items: OrderItem[] = await manager.query(
    `SELECT DISTINCT ON (l.sales_order_id, l.item_id) l.sales_order_id AS order_id, l.item_id,
            UPPER(COALESCE(u.code, su.code, bu.code, 'PCS')) AS uom,
            i.packaging_size::float AS gross_per_carton
       FROM erp_sales.sales_order_items l JOIN public.items i ON i.id = l.item_id AND i.company_id = $1
       LEFT JOIN public.uoms u ON u.id = l.uom_id
       LEFT JOIN public.uoms su ON su.id = i.sales_uom_id
       LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
      WHERE l.sales_order_id = ANY($2::uuid[]) AND ($3::uuid IS NULL OR l.item_id = $3)
      ORDER BY l.sales_order_id, l.item_id, l.id`,
    [companyId, orderKeys, itemId ?? null],
  );
  const pairs = new Map<string, ItemActivity>();
  for (const item of items) {
    pairs.set(pairKey(item.order_id, item.item_id), {
      itemId: item.item_id, uom: normalizeUom(item.uom), pcsPerCarton: resolvePiecesPerCarton(item.gross_per_carton),
      packed: zero(), dispatched: zero(), packingRows: [], dispatchRows: [],
    });
  }
  if (!pairs.size) return { pairs };
  const itemIds = [...new Set(items.map((item) => item.item_id))];
  const tags = orders.map((order) => exactPackingSocPatterns(order.order_number)?.tag).filter(Boolean);
  const needles = orders.map((order) => normalizeSoc(order.order_number).match(/\d+$/)?.[0]).filter(Boolean).map((serial) => '%' + serial + '%');
  const [packing, deliveries, moves]: [Packing[], Dispatch[], Movement[]] = await Promise.all([
    manager.query(
      `SELECT pe.id, pe.item_id, pe.entry_number AS reference, TO_CHAR(pe.entry_date, 'YYYY-MM-DD') AS date,
              TO_CHAR(pe.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS posted_date,
              pe.remarks, pe.packing_mode::text AS mode, pe.actual_quantity AS qty,
              COALESCE(u.code, 'PCS') AS uom, NULL AS direction
         FROM production_entries pe LEFT JOIN uoms u ON u.id = pe.uom_id
        WHERE pe.company_id = $1 AND pe.item_id = ANY($2::uuid[]) AND pe.deleted_at IS NULL
          AND pe.is_active AND pe.machine_no ILIKE 'HAND-PACK%' AND pe.remarks ~* ANY($3::text[])
        UNION ALL
       SELECT sl.id, sl.item_id, sl.reference_number,
              TO_CHAR(sl.transaction_date AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD'),
              TO_CHAR(sl.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI'),
              sl.notes, sl.reference_type, sl.quantity, COALESCE(u.code, 'PCS'), sl.direction
         FROM stock_ledger sl LEFT JOIN uoms u ON u.id = sl.uom_id
        WHERE sl.company_id = $1 AND sl.item_id = ANY($2::uuid[]) AND sl.notes ~* ANY($3::text[])
          AND sl.reference_type IN ('PRODUCTION_ITEM_OPEN_STOCK', 'PRODUCTION_STOCK_ADJUSTMENT', 'OPENING_STOCK')`,
      [companyId, itemIds, tags],
    ),
    manager.query(
      `SELECT l.id, d.id AS delivery_id, l.item_id, d.delivery_number AS reference,
              TO_CHAR(d.delivery_date, 'YYYY-MM-DD') AS date, d.gate_pass_number AS gate_pass,
              d.sales_order_id, d.customer_id, l.description
         FROM erp_sales.sales_delivery_lines l JOIN erp_sales.sales_deliveries d ON d.id = l.delivery_id
        WHERE d.company_id = $1 AND d.deleted_at IS NULL AND UPPER(TRIM(d.status)) = ANY($2::text[])
          AND l.item_id = ANY($3::uuid[]) AND (d.sales_order_id = ANY($4::uuid[]) OR l.description ILIKE ANY($5::text[]))`,
      [companyId, [...SHIPPED_DN_STATUSES], itemIds, orderKeys, needles],
    ),
    itemId ? manager.query(
      `SELECT pal.production_entry_id, pal.batch_no AS batch, pal.activity_type AS type, pal.notes AS note,
              TO_CHAR(pal.activity_date, 'YYYY-MM-DD') AS date,
              TO_CHAR(pal.original_packed_date, 'YYYY-MM-DD') AS original_date,
              TO_CHAR(pal.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS posted_date
         FROM packing_activity_logs pal
         JOIN production_entries pe ON pe.id = pal.production_entry_id AND pe.company_id = pal.company_id
        WHERE pal.company_id = $1 AND pal.item_id = $2 AND pe.is_active AND pe.deleted_at IS NULL
          AND pal.activity_type IN ('NIPPLE_COMPLETED', 'SHIFTED_TO_SOC') AND pe.remarks ~* ANY($3::text[])
        ORDER BY pal.created_at DESC, pal.id`,
      [companyId, itemId, tags],
    ) : Promise.resolve([]),
  ]);

  // Only the current active batch contributes to totals. Activity logs supply its event date
  // and allow the pre-completion batch to be shown separately as excluded.
  const movesByEntry = new Map<string, Movement>();
  for (const move of moves) {
    if (!movesByEntry.has(move.production_entry_id)) movesByEntry.set(move.production_entry_id, move);
  }
  const originals = new Map<string, Activity>();
  for (const row of packing) {
    const order = bySoc.get(normalizeSoc(packingSoc(row.remarks)));
    if (!order) continue;
    const key = pairKey(order.id, row.item_id);
    const item = pairs.get(key);
    if (!item) continue;
    const quantity = packingQuantity(row, item);
    const pending = !row.direction && isOpenWithoutNipplePacking({ packingMode: row.mode, remarks: row.remarks });
    if (!pending) accumulate(item.packed, quantity);
    if (!itemId) continue;

    const move = movesByEntry.get(row.id);
    const nippleDate = row.remarks.match(/Nipple Stock Deducted:\s*(\d{4}-\d{2}-\d{2})/i)?.[1];
    const shiftDate = row.remarks.match(/Shifted From Safety Stock on\s*(\d{4}-\d{2}-\d{2})/i)?.[1];
    const batch = row.remarks.match(/Batch:\s*([^|\]\r\n]+)/i)?.[1]?.trim() || move?.batch || '';
    const type = move?.type || (nippleDate ? 'NIPPLE_COMPLETED' : shiftDate ? 'SHIFTED_TO_SOC' : '');
    const activity = pending ? 'Packed Without Nipple' : type === 'NIPPLE_COMPLETED' ? 'Nipple Completed'
      : type === 'SHIFTED_TO_SOC' ? 'Shifted to SOC' : row.direction
        ? row.mode === 'PRODUCTION_STOCK_ADJUSTMENT' ? 'Stock Adjustment' : 'Opening Stock' : 'Full Set Packed';
    item.packingRows.push({ ...quantity, id: row.id, date: move?.date || nippleDate || shiftDate || row.date,
      postedDate: move?.posted_date || (type ? undefined : row.posted_date),
      reference: row.reference, batch, activity, excluded: pending });
    if (type !== 'NIPPLE_COMPLETED' || pending) continue;
    const reference = row.remarks.match(/Partial Completion from (PE-[\d-]+)/i)?.[1]
      || move?.note?.match(/Partial completion from (PE-[\d-]+)/i)?.[1] || row.reference;
    const originalKey = key + '|' + reference;
    const original = originals.get(originalKey) || {
      ...zero(), id: 'original-' + row.id, date: move?.original_date || row.date,
      reference, batch, activity: 'Packed Without Nipple', excluded: true,
    };
    if (reference === row.reference) original.postedDate = row.posted_date;
    accumulate(original, quantity);
    originals.set(originalKey, original);
  }
  for (const [key, row] of originals) {
    const item = pairs.get(key.slice(0, key.lastIndexOf('|')));
    const pending = item?.packingRows.find((entry) => entry.excluded && entry.reference === row.reference);
    if (pending) accumulate(pending, row);
    else item?.packingRows.push(row);
  }

  const applicable = deliveries.flatMap((row) => {
    const tag = deliveryLineSocTag(row.description);
    const order = tag ? bySoc.get(normalizeSoc(tag)) : byOrder.get(row.sales_order_id || '');
    const item = order && row.customer_id === order.customer_id && pairs.get(pairKey(order.id, row.item_id));
    return item ? [{ row, item }] : [];
  });
  const posting = await inspectDeliveryStock(manager, [...new Set(applicable.map(({ row }) => row.delivery_id))]);
  const postedLines = new Map([...posting.values()].filter((doc) => doc.state === 'COMPLETE')
    .flatMap((doc) => doc.lines.map((line) => [line.lineId, line] as const)));
  for (const { row, item } of applicable) {
    const line = postedLines.get(row.id);
    if (!line) continue;
    const unit = normalizeUom(line.lineUom);
    const baseUom = normalizeUom(line.baseUom);
    const gross = toGrs(line.rawQuantity, unit, item.pcsPerCarton / PIECES_PER_GROSS);
    const grs = gross ?? 0;
    const pcs = baseUom === 'PCS' ? line.quantity : grs * PIECES_PER_GROSS;
    const cartons = unit === 'CTN' ? line.rawQuantity : pcs / item.pcsPerCarton;
    const qty = item.uom === unit ? line.rawQuantity : item.uom === baseUom ? line.quantity
      : item.uom === 'GRS' ? grs : item.uom === 'PCS' ? pcs : item.uom === 'CTN' ? cartons : 0;
    const amount = { cartons, pcs, grs, qty };
    accumulate(item.dispatched, amount);
    if (itemId) item.dispatchRows.push({ ...amount, id: row.id, date: row.date, reference: row.reference, gatePass: row.gate_pass ?? '' });
  }

  const chronological = (a: Activity, b: Activity) =>
    a.date.localeCompare(b.date) || (a.postedDate || '').localeCompare(b.postedDate || '') || a.reference.localeCompare(b.reference);
  for (const item of pairs.values()) {
    for (const total of [item.packed, item.dispatched]) {
      total.cartons = round2(total.cartons);
      total.pcs = round2(total.pcs);
      total.grs = round2(total.grs);
      total.qty = round2(total.qty);
    }
    item.packingRows.sort(chronological);
    item.dispatchRows.sort(chronological);
  }
  return { pairs };
}
