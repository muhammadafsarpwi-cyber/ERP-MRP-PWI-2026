import { addPacks, formatQuantity, packCount } from './salesPackaging';
import type { DeliveryRec, DivisionKey, OrderRec } from './salesMarketingData';

type Division = Exclude<DivisionKey, 'ALL'>;
export type Ranking = 'dispatched' | 'ordered';
export type Readiness = 'Ready in FG' | 'Partial FG' | 'Short in FG' | 'Unavailable' | 'No balance';
export interface StockSnapshot {
  units: Map<string, string>;
  balances: Partial<Record<Division, Map<string, number>>>;
}
export interface SalesLine {
  id: string;
  name: string;
  code: string;
  baseUnit: string;
  unitId: string;
  packSize: number | null;
  qty: number;
  shipped: number;
  soc: string;
}
export interface SellingItem {
  id: string;
  name: string;
  code: string;
  division: Division;
  ordered: number;
  dispatched: number;
  pending: number;
  stock: number | null;
  packSize: number | null;
}

function readyStock(line: SalesLine, division: Division, stock?: StockSnapshot) {
  const balances = stock?.balances[division];
  if (!balances || !line.id) return null;
  const balance = Math.max(0, balances.get(line.id) ?? 0);
  if (!balance) return 0;
  const unit = (line.baseUnit || stock?.units.get(line.unitId) || '').trim().toUpperCase();
  if (division === 'CCD') return ['M', 'MTR', 'MTRS', 'METER', 'METERS', 'METRE', 'METRES'].includes(unit) ? balance : null;
  if (['PCS', 'PC', 'PIECE', 'PIECES'].includes(unit)) return balance / 144;
  return ['GRS', 'GROSS'].includes(unit) ? balance : null;
}

export const fgNote = 'FG coverage uses stock after reservations, oldest order first within the selection. Estimates only.';

export function buildReadiness(orders: OrderRec[], deliveries: DeliveryRec[], start: string, end: string, stock?: StockSnapshot) {
  const items = new Map<string, SellingItem>();
  const shipped = new Map<string, number>();
  const byNumber = new Map(orders.map(o => [o.number, o.id]));
  const results = new Map<string, { dispatched: number; sentPacks: number | null; pendingPacks: number | null; readiness: Readiness }>();
  const remaining = new Map<string, number>();

  function itemFor(line: SalesLine, division: Division) {
    const key = division + ':' + line.id;
    let item = items.get(key);
    if (!item) {
      item = {
        id: key, name: line.name, code: line.code, division, packSize: line.packSize,
        ordered: 0, dispatched: 0, pending: 0, stock: readyStock(line, division, stock),
      };
      items.set(key, item);
    } else {
      if (item.stock === null) item.stock = readyStock(line, division, stock);
      if (!item.packSize) item.packSize = line.packSize;
    }
    return item;
  }

  // A single delivery can cover multiple SOCs. Period volume and lifetime
  // fulfilment of the selected orders have different date boundaries.
  for (const d of deliveries) {
    if (d.division === 'OTHER') continue;
    for (const line of d.lines ?? []) {
      if (line.qty <= 0 || !line.id) continue;
      if (d.date >= start && d.date <= end) itemFor(line, d.division).dispatched += line.qty;
      const orderId = line.soc ? byNumber.get(line.soc) : d.orderId;
      if (orderId) {
        const key = orderId + ':' + line.id;
        shipped.set(key, (shipped.get(key) ?? 0) + line.qty);
      }
    }
  }

  for (const order of [...orders].sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number))) {
    if (order.division === 'OTHER' || !order.lines?.length) continue;
    const grouped = new Map<string, SalesLine>();
    for (const line of order.lines) {
      if (line.qty <= 0) continue;
      const group = grouped.get(line.id);
      if (!group) grouped.set(line.id, { ...line });
      else {
        group.qty += line.qty;
        group.shipped += line.shipped;
      }
    }
    let dispatched = 0;
    let sentPacks: number | null = 0;
    let pendingPacks: number | null = 0;
    let covered = 0;
    let unknown = false;
    for (const line of grouped.values()) {
      // The shipped counter and posted notes can represent the same dispatch.
      const sent = Math.min(line.qty, Math.max(line.shipped, shipped.get(order.id + ':' + line.id) ?? 0));
      dispatched += sent;
      const pending = line.qty - sent;
      if (sent > 0) sentPacks = addPacks(sentPacks, packCount(sent, line.packSize));
      if (pending > 0) pendingPacks = addPacks(pendingPacks, packCount(pending, line.packSize));
      if (!line.id) {
        if (pending > 0) unknown = true;
        continue;
      }
      const item = itemFor(line, order.division);
      item.ordered += line.qty;
      item.pending += pending;
      if (pending <= 0) continue;
      const available = remaining.get(item.id) ?? item.stock;
      if (available === null) {
        unknown = true;
        continue;
      }
      const used = Math.min(available, pending);
      covered += used;
      remaining.set(item.id, available - used);
    }
    const due = order.qty - dispatched;
    const readiness = due < 0.001 ? 'No balance' : unknown ? 'Unavailable'
      : covered + 1e-8 >= due ? 'Ready in FG' : covered > 0 ? 'Partial FG' : 'Short in FG';
    results.set(order.id, { dispatched, sentPacks, pendingPacks, readiness });
  }
  return { results, items: Array.from(items.values()) };
}

export const rankItems = (items: SellingItem[], division: Division, by: Ranking) =>
  items.filter(item => item.division === division && item[by] > 0)
    .sort((a, b) => b[by] - a[by] || a.code.localeCompare(b.code)).slice(0, 8);

export function volume(item: SellingItem, qty: number | null) {
  return qty === null ? 'Unavailable' : formatQuantity(qty, item.division, packCount(qty, item.packSize));
}

export function itemLabel(item: SellingItem) {
  return item.division === 'CCD' && item.packSize ? item.code + ' · ' + item.packSize + ' M/coil' : item.code;
}

export function coverage(item: SellingItem) {
  if (!item.pending || item.stock === null) return null;
  return item.stock >= item.pending ? 100 : Math.min(99.99, Math.round(item.stock / item.pending * 10000) / 100);
}
