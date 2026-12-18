import dayjs from 'dayjs';
import apiService from '../../services/api';
import { allPages, bounded } from '../../pages/store/components/storeVoucherData';
import { isStoreScopedItem } from '../../utils/storeItemScope';
import { formatSin, sinTimestamp } from '../../utils/storeIssueExport';

export interface Filters { division: string; store: string; from: string; to: string }
export interface Store {
  id: string; divisionId: string; warehouseId: string; storeName: string; storeCode: string; warehouseName?: string;
}
interface Item {
  itemCode: string; name: string; isActive?: boolean; status?: string; uomCode?: string;
  reorderLevel?: number; minimumStockLevel?: number;
}
interface Balance {
  id: string; warehouseId: string; warehouse?: { name: string }; itemId: string; item: Item;
  uomId: string; uom?: { code: string }; available: number; onHand: number;
  averageCost?: number; unitCost?: number; status: string;
}
interface StoreItem {
  itemId: string; item: Item; minimumStock?: number; reorderLevel?: number; status?: string;
}
interface Line {
  itemId: string; itemName?: string; itemCode?: string; quantity: number; uomId: string; uomCode?: string;
  unitCost?: number; totalCost?: number; oldItemReturnCondition?: string; oldItemReturnedQty?: number; conditionCode?: string;
}
interface Document {
  id: string; storeId: string; divisionId: string; status: string; lines?: Line[];
  issueDate?: string; returnDate?: string; conditionCode?: string; lineCount?: number;
  issuedToDepartmentId?: string; departmentId?: string; departmentName?: string; issuedToDepartmentName?: string;
}
interface Receipt {
  id: string; divisionId: string; warehouseId: string; receiptDate: string; status: string;
  totalAmount?: number; currencyCode?: string; exchangeRate?: number; po?: { currencyCode?: string; exchangeRate?: number };
}
interface Movement {
  id: string; department?: { id: string; name: string };
}
export interface WatchRow {
  key: string; storeId: string; itemId: string; code: string; name: string; warehouse: string; unit: string;
  onHand: number; available: number; threshold: number; holding: number; latest: string;
}
export type Bucket = { name: string; value: number; count: number };
export type Point = { day: string; receipts: number; issues: number };
export type Snapshot = {
  stores: Store[]; scope: string; timestamp: string; warnings: string[];
  stock: number; skus: number; issues: number; issueCount: number; receipts: number; receiptCount: number;
  holding: number; scrap: number; low: number; trend: Point[]; departments: Bucket[]; parts: Bucket[]; watch: WatchRow[];
};
export const isLow = (r: WatchRow) => r.available <= 0 || r.available < r.threshold;
export const money = (value: number) => Number.isFinite(value) ? formatSin(value) : 'Unavailable';
const rateOf = (b: Balance) => Number(b.averageCost) > 0 ? Number(b.averageCost) : Number(b.unitCost) || 0;
export const storeLabel = (s: Store) => [...new Set([s.storeCode, s.storeName, s.warehouseName].filter(Boolean))].join(' · ');

export function storeMatches(store: Store, filter: Filters) {
  return (!filter.division || filter.division === store.divisionId)
    && (!filter.store || storeLabel(store).toLowerCase().includes(filter.store.trim().toLowerCase())
      || [store.storeCode, store.storeName].filter(Boolean).join(' · ') === filter.store);
}

function rank(groups: Map<string, Bucket>, key: string, name: string, value: number) {
  const group = groups.get(key) ?? { name, count: 0, value: 0 };
  group.value += value;
  group.count++;
  groups.set(key, group);
}
const ranked = (groups: Map<string, Bucket>) => [...groups.values()].sort((a, b) =>
  Number(Number.isFinite(b.value)) - Number(Number.isFinite(a.value)) || b.value - a.value || b.count - a.count);

export async function loadSnapshot(filters: Filters, divisionName: string, signal: AbortSignal,
  access: { can: (permission: string, division?: string) => boolean; divisions: string[]; unrestricted: boolean }) {
  const { can } = access;
  const warnings = new Set<string>();
  const pages = async <T extends { id: string }>(permission: string, path: string, params: object, label: string) => {
    if (can(permission)) {
      try { return await allPages<T>(path, params, signal); }
      catch { signal.throwIfAborted(); }
    }
    warnings.add(label + ' unavailable.');
    return null;
  };
  const [result, balances] = await Promise.all([
    apiService.get<Store[] | { data: Store[] }>('/store/stores', { status: 'ACTIVE' }, { signal }),
    pages<Balance>('inventory.view', '/inventory/balances', {
      storeItemsOnly: true, divisionId: filters.division || undefined,
    }, 'Warehouse balances'),
  ]);
  const warehouseNames = new Map((balances || []).map(b => [b.warehouseId, b.warehouse?.name]));
  const stores = (Array.isArray(result) ? result : result.data).filter(s =>
    (access.unrestricted || access.divisions.includes(s.divisionId)) && can('store.view', s.divisionId))
    .map(s => ({ ...s, warehouseName: can('inventory.view', s.divisionId) ? warehouseNames.get(s.warehouseId) : undefined }));
  const matching = stores.filter(s => storeMatches(s, filters));
  const exact = matching.filter(s => storeLabel(s) === filters.store);
  const selected = exact.length ? exact : matching;
  if (!selected.length) throw new Error('No matching stores');
  const storeIds = new Set(selected.map(s => s.id));
  const warehouses = new Map(selected.filter(s => s.warehouseId).map(s => [s.warehouseId, s]));
  const inPeriod = (date?: string) => !!date && date.slice(0, 10) >= filters.from && date.slice(0, 10) <= filters.to;
  const docFilter = (d: Document) => d.status === 'POSTED' && storeIds.has(d.storeId)
    && (!filters.division || d.divisionId === filters.division)
    && (access.unrestricted || access.divisions.includes(d.divisionId))
    && inPeriod(d.issueDate || d.returnDate);
  if (selected.some(s => !s.warehouseId)) warnings.add('Stores without a linked warehouse are excluded from stock and GRN figures.');
  const inventoryInScope = !!balances && selected.some(s => s.warehouseId && can('inventory.view', s.divisionId));
  if (balances && !inventoryInScope) warnings.add('No accessible warehouse balances in this selection.');
  const receiptPermission = can('store.receive.view') ? 'store.receive.view' : 'procurement.receipt.view';
  const range = { dateFrom: filters.from + 'T00:00:00+05:00', dateTo: filters.to + 'T23:59:59.999+05:00' };
  const [issues, returns, receipts, movements, catalogs] = await Promise.all([
    pages<Document>('store.issue.view', '/store/material-issues', { allDates: true, status: 'POSTED' }, 'Issue notes'),
    pages<Document>('store.return.view', '/store/material-returns', { allDates: true, status: 'POSTED' }, 'Material returns'),
    pages<Receipt>(receiptPermission, receiptPermission === 'store.receive.view' ? '/store/receipts' : '/procurement/receipts',
      { status: 'POSTED' }, 'Goods receipts'),
    can('inventory.reports.view') && can('store.issue.view')
      ? pages<Movement>('inventory.reports.view', '/inventory/reports/ledger',
        { ...range, transactionType: 'MATERIAL_ISSUE', divisionId: filters.division || undefined }, 'Department names') : [],
    bounded(selected.filter(s => s.warehouseId && can('store.item.view', s.divisionId)), signal, async store => {
      try {
        const entries = await apiService.get<StoreItem[]>('/store/stores/' + store.id + '/items', {}, { signal });
        return { store, entries };
      } catch {
        warnings.add('Some store thresholds are unavailable. Item minimums are used where available.');
        return { store, entries: [] };
      }
    }),
  ]);
  signal.throwIfAborted();
  const posted = issues?.filter(d => docFilter(d) && can('store.issue.view', d.divisionId)) || [];
  const returned = returns?.filter(d => docFilter(d) && can('store.return.view', d.divisionId)) || [];
  const details = await bounded(returned, signal, async row => {
    if (row.lines) return row;
    try {
      const res = await apiService.get<Document | { data: Document }>('/store/material-returns/' + row.id, {}, { signal });
      return 'data' in res ? res.data : res;
    } catch { return row; }
  });
  const grns = receipts?.filter(r => {
    const store = warehouses.get(r.warehouseId);
    const division = r.divisionId || store?.divisionId;
    return store && r.status === 'POSTED' && inPeriod(r.receiptDate) && can(receiptPermission, division)
      && (access.unrestricted || (!!division && access.divisions.includes(division)))
      && (!filters.division || division === filters.division);
  }) || [];

  const stockRows = new Map<string, WatchRow>();
  const prices = new Map<string, { qty: number; cost: number }>();
  const active = new Set<string>();
  const stockKey = (warehouse: string, item: string, unit: string) => [warehouse, item, unit].join('/');
  let stock = inventoryInScope ? 0 : NaN;
  for (const b of balances || []) {
    const store = warehouses.get(b.warehouseId);
    if (!store || !can('inventory.view', store.divisionId) || b.status !== 'ACTIVE' || !isStoreScopedItem(b.item)) continue;
    const unit = b.uom?.code || b.uomId;
    const key = stockKey(b.warehouseId, b.itemId, unit);
    const qty = Number(b.onHand);
    const price = rateOf(b);
    const cost = !qty || price > 0 ? qty * price : NaN;
    stock += cost;
    const priceKey = stockKey(b.warehouseId, b.itemId, b.uomId);
    const totals = prices.get(priceKey) || { qty: 0, cost: 0 };
    totals.qty += qty;
    totals.cost += cost;
    prices.set(priceKey, totals);
    if (b.item.isActive === false || b.item.status === 'INACTIVE') continue;
    active.add(b.itemId);
    const line = stockRows.get(key) || {
      key, storeId: store.id, itemId: b.itemId, name: b.item.name, code: b.item.itemCode, warehouse: store.warehouseName || store.storeName,
      unit: b.uom?.code || '—', onHand: 0, available: 0, holding: 0, latest: '',
      threshold: Math.max(Number(b.item.minimumStockLevel || 0), Number(b.item.reorderLevel || 0)),
    };
    line.onHand += qty;
    line.available += Number(b.available);
    stockRows.set(key, line);
  }
  if (inventoryInScope && !Number.isFinite(stock)) warnings.add('Some stock has no unit cost. Total valuation is unavailable.');
  for (const { store, entries } of catalogs) {
    if (!balances || !can('inventory.view', store.divisionId)) continue;
    for (const entry of entries) {
      if (entry.status === 'INACTIVE' || !isStoreScopedItem(entry.item) || !entry.item.uomCode) continue;
      const key = stockKey(store.warehouseId, entry.itemId, entry.item.uomCode);
      const threshold = Math.max(Number(entry.minimumStock || 0), Number(entry.reorderLevel || 0));
      const existing = stockRows.get(key);
      if (existing) existing.threshold = Math.max(existing.threshold, threshold);
      else if (threshold > 0) stockRows.set(key, { key, storeId: store.id, itemId: entry.itemId, code: entry.item.itemCode,
        name: entry.item.name, warehouse: store.warehouseName || store.storeName,
        unit: entry.item.uomCode, onHand: 0, available: 0, threshold, holding: 0, latest: '' });
      active.add(entry.itemId);
    }
  }
  const points = new Map<string, Point>();
  for (let current = dayjs(filters.from); current.format('YYYY-MM-DD') <= filters.to; current = current.add(1, 'day')) {
    const day = current.format('YYYY-MM-DD');
    points.set(day, { day, receipts: receipts ? 0 : NaN, issues: issues ? 0 : NaN });
  }
  for (const r of grns) {
    const currency = (r.currencyCode || r.po?.currencyCode || 'PKR').toUpperCase();
    const rate = currency === 'PKR' ? 1 : Number(r.exchangeRate || r.po?.exchangeRate);
    const point = points.get(r.receiptDate.slice(0, 10))!;
    point.receipts += rate > 0 && r.totalAmount != null ? Number(r.totalAmount) * rate : NaN;
    if (!Number.isFinite(point.receipts)) warnings.add('A receipt lacks an amount or exchange rate. Its PKR total is unavailable.');
  }

  const departments = new Map<string, Bucket>();
  const parts = new Map<string, Bucket>();
  const deptNames = new Map((movements || []).filter(m => m.department).map(m => [m.department!.id, m.department!.name]));
  let holding = issues && returns ? 0 : NaN;
  let scrap = holding;
  const unitCodes = new Map((balances || []).map(b => [b.uomId, b.uom?.code]));
  const addReturn = (doc: Document, line: Line, qty: number, reusable: boolean, date: string) => {
    if (!(qty > 0)) return;
    const warehouse = selected.find(s => s.id === doc.storeId)?.warehouseId;
    const balance = warehouse && prices.get(stockKey(warehouse, line.itemId, line.uomId));
    const issueRate = Number(line.unitCost) || Number(line.totalCost) / Number(line.quantity);
    const price = issueRate > 0 ? issueRate
      : balance && balance.qty > 0 ? balance.cost / balance.qty : NaN;
    if (!Number.isFinite(price)) warnings.add('Some returns lack a matching unit cost. Affected totals are unavailable.');
    if (!reusable) { scrap += qty * price; return; }
    holding += qty * price;
    if (!warehouse) return;
    const entry = stockRows.get(stockKey(warehouse, line.itemId, line.uomCode || unitCodes.get(line.uomId) || ''));
    if (entry) {
      entry.holding += qty;
      if (entry.latest < date) entry.latest = date;
    }
  };
  for (const doc of posted) {
    const date = doc.issueDate!.slice(0, 10);
    const point = points.get(date)!;
    const id = doc.issuedToDepartmentId || doc.departmentId || '';
    const dept = doc.issuedToDepartmentName || doc.departmentName || deptNames.get(id);
    let value = doc.lines?.length ? 0 : NaN;
    for (const line of doc.lines || []) {
      const cost = line.totalCost != null ? Number(line.totalCost)
        : line.unitCost != null ? Number(line.unitCost) * Number(line.quantity) : NaN;
      value += cost;
      rank(parts, line.itemId, [line.itemCode, line.itemName].filter(Boolean).join(' · ') || 'Unnamed item', cost);
      addReturn(doc, line, Number(line.oldItemReturnedQty || 0), line.oldItemReturnCondition === 'HOLDING', date);
    }
    if (!doc.lines?.length) holding = scrap = NaN;
    point.issues += value;
    rank(departments, dept ? id || dept : '', dept || 'Department unavailable', value);
  }
  if (posted.length && !deptNames.size && !posted.some(d => d.departmentName || d.issuedToDepartmentName))
    warnings.add('Department names are unavailable for this selection.');
  for (const doc of details) {
    if (!doc.lines?.length) {
      warnings.add('Some material return lines could not be loaded.');
      holding = scrap = NaN;
    }
    for (const line of doc.lines || []) {
      const condition = line.conditionCode || doc.conditionCode || '';
      addReturn(doc, line, Number(line.quantity), ['GOOD', 'HOLDING', 'REUSABLE'].includes(condition), doc.returnDate!.slice(0, 10));
    }
  }
  const trend = [...points.values()];
  const issued = trend.reduce((n, p) => n + p.issues, 0);
  if (issues && !Number.isFinite(issued)) warnings.add('Some issue lines lack recorded costs. Total consumption is unavailable.');
  const watch = [...stockRows.values()].filter(r => isLow(r) || (r.holding > 0 && r.available > 0))
    .sort((a, b) => Number(isLow(b)) - Number(isLow(a)) || b.latest.localeCompare(a.latest) || a.name.localeCompare(b.name));
  return {
    stores, timestamp: sinTimestamp(), scope: [divisionName, filters.store || 'All stores', filters.from + ' to ' + filters.to].join(' · '),
    warnings: [...warnings], stock, skus: inventoryInScope ? active.size : NaN,
    issues: issued, issueCount: issues ? posted.length : NaN,
    receipts: trend.reduce((n, p) => n + p.receipts, 0), receiptCount: receipts ? grns.length : NaN,
    holding, scrap, low: inventoryInScope ? watch.filter(isLow).length : NaN,
    trend, departments: ranked(departments), parts: ranked(parts), watch,
  } satisfies Snapshot;
}
