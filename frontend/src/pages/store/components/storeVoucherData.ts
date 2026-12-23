import apiService from '../../../services/api';
import { formatSin } from '../../../utils/storeIssueExport';

export type Kind = 'receipt' | 'return';
export type Header = { id: string; status: string };
export type StoreRef = { id: string; storeName: string; warehouseId?: string; divisionId?: string | null };
type Item = { itemCode?: string; name?: string; uomCode?: string };
type RawLine = {
  id: string; itemId: string; item?: Item; uomId?: string; uom?: { code: string };
  quantity?: number; quantityReceived?: number; quantityAccepted?: number;
  unitPrice?: number; conditionCode?: string; description?: string; remarks?: string;
};
type Detail = Header & {
  receiptCode?: string; grnNumber?: string; receiptDate?: string; returnDate?: string; returnNumber?: string;
  warehouseId?: string; warehouseName?: string; storeId?: string; storeName?: string;
  supplierName?: string; poCode?: string; issueNumber?: string; divisionName?: string; divisionId?: string | null;
  departmentId?: string; fromDepartmentId?: string; deliveryNoteNumber?: string;
  remarks?: string; reason?: string; notes?: string; postedAt?: string; createdAt?: string;
  receivedByName?: string; inspectedByName?: string; returnedByName?: string; createdByName?: string;
  conditionCode?: string; currencyCode?: string; exchangeRate?: number;
  supplier?: { name?: string }; warehouse?: { name?: string };
  requisitionCode?: string; prCode?: string; requisition?: { requisitionCode?: string };
  po?: { poCode?: string; requisition?: { requisitionCode?: string }; requisitionCode?: string; currencyCode?: string; exchangeRate?: number }; lines?: RawLine[];
};
export type Line = {
  id: string; itemId: string; code: string; name: string; qty: number; unit: string;
  unitRate?: number; accepted?: number;
  condition: string; value: number | null; remarks?: string;
};
export type Voucher = Header & {
  number: string; date: string; stamp: string; store: string; warehouseId?: string; storeId?: string;
  party: string; reference: string; division: string; divisionId?: string; personnel: string; notes: string; reason: string;
  grn?: { code: string; number: string; pr?: string; po?: string; delivery?: string; currency: string };
  lines: Line[]; missing: boolean;
};
type Movement = { referenceId: string; itemId: string; direction: string; transactionType: string;
  totalCost?: number; item?: Item; uom?: { code: string }; uomId?: string };
type Catalog = { itemId: string; item?: Item; availableStock?: number };
export const usable = (condition: string) => ['GOOD', 'REUSABLE'].includes(condition);
const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hour12: true });
export const pktDay = (date = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Karachi' }).format(date);

export async function allPages<T extends { id: string }>(url: string, params: object, signal?: AbortSignal) {
  const rows = new Map<string, T>();
  const limit = 500;
  for (let page = 1; ; page++) {
    const result = await apiService.get<T[] | { data: T[]; total?: number }>(url, { ...params, page, limit }, { signal });
    const batch = Array.isArray(result) ? result : result.data;
    const total = Array.isArray(result) ? undefined : result.total;
    const before = rows.size;
    batch.forEach(row => rows.set(row.id, row));
    if (total != null ? rows.size >= total : batch.length < limit) break;
    if (rows.size === before) throw new Error('Incomplete voucher data');
  }
  return [...rows.values()];
}

export async function bounded<T, R>(values: T[], signal: AbortSignal, load: (value: T) => Promise<R>) {
  const result: R[] = [];
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(5, values.length) }, async () => {
    while (!signal.aborted && cursor < values.length) {
      const index = cursor++;
      result[index] = await load(values[index]);
    }
  }));
  signal.throwIfAborted();
  return result;
}

export async function storeItems(storeId: string, signal: AbortSignal) {
  const response = await apiService.get<Catalog[] | { data: Catalog[] }>(`/store/stores/${storeId}/items`, {}, { signal });
  return Array.isArray(response) ? response : response.data;
}

// Receipt lists carry headers only, and return lists carry lines when asked. Limit detail concurrency and cancel work when the list changes.
export async function loadVouchers(headers: Header[], endpoint: string, kind: Kind, signal: AbortSignal,
  stores: StoreRef[], departments: { id: string; name: string }[],
  permissions: { costs: boolean; catalog: boolean; master: boolean; uoms: boolean }) {
  const receipt = kind === 'receipt';
  const storeIds = [...new Set((headers as Detail[]).map(h => h.storeId).filter((id): id is string => !!id))];
  const [details, movements, catalogs, units, master] = await Promise.all([
    bounded(headers, signal, async header => {
      if (!receipt && Array.isArray((header as Detail).lines)) return header as Detail;
      try {
        const result = await apiService.get<Detail | { data: Detail }>(endpoint + '/' + header.id, {}, { signal });
        const detail = 'data' in result ? result.data : result;
        const list = header as Detail;
        if (!receipt) return { ...list, ...detail };
        return {
          ...list, ...detail,
          supplierName: detail.supplierName || detail.supplier?.name || list.supplierName || list.supplier?.name,
          warehouseName: detail.warehouseName || detail.warehouse?.name || list.warehouseName,
          po: { ...list.po, ...detail.po, requisition: detail.po?.requisition?.requisitionCode
            ? detail.po.requisition : list.po?.requisition },
        };
      } catch { return header as Detail; }
    }),
    !receipt && permissions.costs && headers.some(h => h.status === 'POSTED')
      ? allPages<Movement & { id: string }>('/inventory/reports/ledger', { referenceType: 'MATERIAL_RETURN' }, signal).catch(() => []) : [],
    !receipt && permissions.catalog && !permissions.master ? bounded(storeIds, signal, id => storeItems(id, signal).catch(() => [])) : [],
    !receipt && headers.length && permissions.uoms ? apiService.get<{ data: { id: string; code: string }[] } | { id: string; code: string }[]>(
      '/master-data/uom', { limit: 500 }, { signal, useEtag: true }).then(r => Array.isArray(r) ? r : r.data).catch(() => []) : [],
    !receipt && headers.length && permissions.master
      ? apiService.get<{ data: Array<Item & { id: string; baseUomId: string; baseUomCode: string }> }>(
        '/master-data/items/lookup', {}, { signal, useEtag: true }).then(r => r.data || []).catch(() => []) : [],
  ]);
  const uoms = new Map(units.map(u => [u.id, u.code]));
  const items = new Map(catalogs.flat().map(row => [row.itemId, row.item]));
  for (const item of master) {
    items.set(item.id, item);
    if (item.baseUomId && item.baseUomCode) uoms.set(item.baseUomId, item.baseUomCode);
  }
  const costs = new Map<string, number>();
  // Include reversal movements so edited returns are counted only once.
  for (const movement of movements) {
    if (movement.transactionType === 'MATERIAL_RETURN_SCRAP') continue;
    if (movement.item && !items.get(movement.itemId)) items.set(movement.itemId, movement.item);
    if (movement.uomId && movement.uom) uoms.set(movement.uomId, movement.uom.code);
    const key = movement.referenceId + '/' + movement.itemId;
    costs.set(key, (costs.get(key) ?? 0) + (movement.totalCost == null ? NaN
      : Number(movement.totalCost) * (movement.direction === 'OUT' ? -1 : 1)));
  }
  return details.map((d): Voucher => {
    const store = stores.find(s => s.id === d.storeId);
    const instant = new Date(d.postedAt || d.createdAt || '');
    const valid = Number.isFinite(instant.getTime());
    const date = (d.receiptDate || d.returnDate)?.slice(0, 10) || (valid ? pktDay(instant) : '—');
    const currency = (d.currencyCode || d.po?.currencyCode || 'PKR').toUpperCase();
    const grn = receipt ? {
      code: d.receiptCode || '—', number: d.grnNumber || '—', currency, delivery: d.deliveryNoteNumber,
      pr: d.po?.requisition?.requisitionCode || d.po?.requisitionCode || d.requisition?.requisitionCode
        || d.requisitionCode || d.prCode || d.notes?.match(/PR #([A-Z0-9-]+)/i)?.[1],
      po: d.po?.poCode || d.poCode || d.notes?.match(/PO #([A-Z0-9-]+)/i)?.[1],
    } : undefined;
    const rate = currency === 'PKR'
      ? 1 : Number(d.exchangeRate || d.po?.exchangeRate);
    const lines = (d.lines || []).map((l): Line => {
      const item = l.item || items.get(l.itemId);
      const qty = Number(receipt ? l.quantityReceived : l.quantity);
      const accepted = Number(l.quantityAccepted ?? qty);
      const condition = receipt ? '' : (l.conditionCode || d.conditionCode || '').toUpperCase();
      const value = receipt
        ? rate > 0 && l.unitPrice != null ? accepted * Number(l.unitPrice) * rate : null
        : condition && !usable(condition) ? 0 : null;
      return { id: l.id, itemId: l.itemId, code: item?.itemCode || '—', name: item?.name || l.description || 'Unlisted item',
        qty, unit: l.uom?.code || uoms.get(l.uomId || '') || item?.uomCode || '—',
        ...(receipt && { accepted, unitRate: l.unitPrice == null ? undefined : Number(l.unitPrice) }),
        condition, value, remarks: l.remarks };
    });
    if (!receipt && d.status === 'POSTED') {
      const groups = new Map<string, Line[]>();
      for (const line of lines.filter(l => usable(l.condition))) {
        const group = groups.get(line.itemId) || [];
        group.push(line);
        groups.set(line.itemId, group);
      }
      for (const [id, group] of groups) {
        const cost = costs.get(d.id + '/' + id);
        if (cost == null || !Number.isFinite(cost) || new Set(group.map(l => l.unit)).size > 1) continue;
        const total = group.reduce((n, l) => n + l.qty, 0);
        if (total > 0) group.forEach(l => { l.value = cost * l.qty / total; });
      }
    }
    return {
      id: d.id, status: d.status, number: d.grnNumber || d.receiptCode || d.returnNumber || '—', date,
      stamp: valid ? date + ' · ' + clock.format(instant) + ' PKT' : date,
      storeId: d.storeId, warehouseId: d.warehouseId || store?.warehouseId, store: d.warehouseName || store?.storeName || d.storeName || '—',
      party: (receipt ? d.supplierName : departments.find(p => p.id === (d.fromDepartmentId || d.departmentId))?.name) || '—',
      division: d.divisionName || '—', divisionId: d.divisionId || store?.divisionId || undefined, grn, reference: grn ? [grn.pr, grn.po].filter(Boolean).join(' → ') : d.issueNumber || '',
      personnel: (receipt ? d.receivedByName : d.returnedByName) || d.createdByName || '—',
      reason: (receipt ? d.inspectedByName : d.reason) || '—', notes: d.notes || d.remarks || '—',
      lines, missing: !Array.isArray(d.lines),
    };
  });
}

export function valueOf(lines: Line[]) {
  if (!lines.length || lines.some(line => line.value == null || !Number.isFinite(line.value))) return null;
  return lines.reduce((sum, line) => sum + (line.value ?? 0), 0);
}
export const amount = (value: number | null) => value == null ? 'Unavailable' : formatSin(value);

export function quantities(lines: Line[]) {
  const totals = new Map<string, number>();
  for (const l of lines) {
    if (l.unit === '—') return 'Unknown unit';
    totals.set(l.unit, (totals.get(l.unit) ?? 0) + l.qty);
  }
  return Array.from(totals, ([unit, qty]) => formatSin(qty) + ' ' + unit).join(' · ') || '—';
}

export function summarize(rows: Voucher[]) {
  const groups = new Map<string, { key: string; code: string; name: string; unit: string; qty: number; lines: Line[]; ids: Set<string> }>();
  for (const row of rows) for (const line of row.lines) {
    const key = line.itemId + '/' + (line.unit === '—' ? line.id : line.unit);
    const item = groups.get(key) || { key, code: line.code, name: line.name, unit: line.unit, qty: 0, lines: [] as Line[], ids: new Set<string>() };
    item.qty += line.qty;
    item.lines.push(line);
    item.ids.add(row.id);
    groups.set(key, item);
  }
  return [...groups.values()].map(({ lines, ids, ...item }) => ({ ...item, value: valueOf(lines), count: ids.size }));
}
