import apiService from '../../services/api';
import { allPages, bounded } from '../../pages/store/components/storeVoucherData';
import { isLow, money, type Snapshot } from './snapshot';

type Line = {
  itemId: string; uomId?: string; warehouseId?: string; status?: string; quantity: number;
  receivedQuantity?: number; convertedQuantity?: number; uom?: { code: string }; uomCode?: string;
};
type Document = {
  id: string; status: string; divisionId?: string; warehouseId?: string; lines?: Line[];
  poCode?: string; requisitionCode?: string; requisitionId?: string; requisition?: { id: string };
};
export type ProcurementStatus = { kind: 'po' | 'pr'; labels: string[] } | { kind: 'required' | 'unknown' | 'ok' };
export type ProcurementMap = Map<string, ProcurementStatus>;

const active = new Set(['DRAFT', 'SUBMITTED', 'PENDING', 'APPROVED', 'OPEN', 'PARTIAL', 'PARTIALLY_RECEIVED']);
const inactive = new Set(['CANCELLED', 'CANCELED', 'REJECTED', 'VOID', 'DELETED']);
const requisitions = '/procurement/requisitions';
const orders = '/procurement/orders';

async function withLines(path: string, docs: Document[], signal: AbortSignal) {
  return bounded(docs, signal, async doc => {
    if (Array.isArray(doc.lines)) return doc;
    try {
      const result = await apiService.get<Document | { data: Document }>(path + '/' + encodeURIComponent(doc.id), {}, { signal });
      return { ...doc, ...('data' in result ? result.data : result) };
    } catch {
      signal.throwIfAborted();
      return doc;
    }
  });
}

// Procurement is current across all dates, independent of the stock activity period.
export async function readProcurement(snapshot: Snapshot, signal: AbortSignal,
  can: (permission: string, division?: string) => boolean): Promise<ProcurementMap> {
  const result: ProcurementMap = new Map();
  const stores = new Map(snapshot.stores.map(s => [s.id, s]));
  const rows = snapshot.watch;
  for (const row of snapshot.watch) result.set(row.key, { kind: isLow(row) ? 'unknown' : 'ok' });
  if (!rows.length) return result;

  const readOrders = (id?: string) => can('procurement.order.view', id);
  const readRequests = (id?: string) => can('procurement.requisition.view', id) || can('store.view', id)
    || can('inventory.store.view', id);
  const [poHeaders, prHeaders] = await Promise.all([
    readOrders() ? allPages<Document>(orders, {}, signal).catch(() => null) : null,
    readRequests() ? allPages<Document>(requisitions, {}, signal).catch(() => null) : null,
  ]);
  signal.throwIfAborted();
  const inScope = (doc: Document) => rows.some(row => {
    const store = stores.get(row.storeId);
    return store && (!doc.divisionId || doc.divisionId === store.divisionId);
  });
  // Completed orders still establish which PR items have already been converted.
  const linked = (doc: Document) => doc.requisitionId || doc.requisition?.id;
  const [pos, prs] = await Promise.all([
    withLines(orders, (poHeaders || []).filter(d => inScope(d) && !inactive.has(d.status)
      && (active.has(d.status) || linked(d))), signal),
    withLines(requisitions, (prHeaders || []).filter(d => inScope(d) && active.has(d.status)), signal),
  ]);

  for (const row of rows) {
    const store = stores.get(row.storeId);
    if (!store) continue;
    const eligible = (doc: Document) => !doc.divisionId || doc.divisionId === store.divisionId;
    const matches = (doc: Document, line: Line) => line.itemId === row.itemId
      && (!(line.warehouseId || doc.warehouseId) || (line.warehouseId || doc.warehouseId) === store.warehouseId)
      && !inactive.has(line.status || '');
    // Compare the requested and ordered quantities per PR and unit for this item.
    // A linked order can cover only part of a requisition, even after full receipt.
    const unitKey = (line: Line) => line.uomId || line.uom?.code || line.uomCode;
    const ordered = new Map<string, number>();
    const openOrders: string[] = [];
    const openRequests = new Set<string>();
    let complete = !!poHeaders && !!prHeaders && readOrders(store.divisionId) && readRequests(store.divisionId);
    if (readOrders(store.divisionId)) for (const doc of pos) {
      if (!eligible(doc) || inactive.has(doc.status)) continue;
      if (!doc.lines) { complete = false; continue; }
      const quantities = new Map<string, number>();
      for (const line of doc.lines) {
        if (!matches(doc, line)) continue;
        const pr = linked(doc);
        const unitId = unitKey(line);
        if (pr && unitId) {
          const key = pr + '/' + unitId;
          ordered.set(key, (ordered.get(key) ?? 0) + Number(line.quantity));
        }
        if (!active.has(doc.status)) continue;
        const open = Number(line.quantity) - Number(line.receivedQuantity ?? 0);
        if (!Number.isFinite(open) || !doc.poCode) { complete = false; continue; }
        if (open <= 0) continue;
        const unit = line.uom?.code || line.uomCode || '';
        quantities.set(unit, (quantities.get(unit) || 0) + open);
      }
      const qty = Array.from(quantities, ([unit, n]) => (money(n) + ' ' + unit).trim()).join(' · ');
      if (qty) openOrders.push('PO Raised · ' + doc.poCode + ' (' + qty + ')');
    }
    if (readRequests(store.divisionId)) for (const doc of prs) {
      if (!eligible(doc) || !active.has(doc.status)) continue;
      if (!doc.lines) { complete = false; continue; }
      const requested = new Map<string, { total: number; converted: number }>();
      for (const line of doc.lines) {
        if (!matches(doc, line)) continue;
        const total = Number(line.quantity);
        const closed = ['CONVERTED', 'CLOSED', 'ORDERED', 'FULFILLED'].includes(line.status || '');
        const converted = closed ? total : Math.min(total, Number(line.convertedQuantity ?? 0));
        const unitId = unitKey(line);
        if (!Number.isFinite(total - converted) || !doc.requisitionCode) { complete = false; continue; }
        if (!unitId) {
          if (total > converted) openRequests.add('PR Raised · ' + doc.requisitionCode);
          continue;
        }
        const group = requested.get(unitId) || { total: 0, converted: 0 };
        group.total += total;
        group.converted += converted;
        requested.set(unitId, group);
      }
      for (const [unit, group] of requested) {
        // The API conversion field and linked POs may represent the same units.
        const covered = Math.max(group.converted, ordered.get(doc.id + '/' + unit) ?? 0);
        if (!Number.isFinite(covered)) complete = false;
        else if (group.total - covered > 0.00001) openRequests.add('PR Raised · ' + doc.requisitionCode);
      }
    }
    if (openOrders.length) result.set(row.key, { kind: 'po', labels: openOrders });
    else if (openRequests.size) result.set(row.key, { kind: 'pr', labels: [...openRequests] });
    else if (complete && row.available < row.threshold) result.set(row.key, { kind: 'required' });
  }
  return result;
}
