/**
 * Option rules for the job card parts grids (Issue From Store, Store Item / Material, Stock Status, Link SIN).
 *
 * - Stores: only the job card's division (by the store's warehouse division, else its code prefix such as
 *   SPI- / CCD-) plus company-wide stores, and only General / Maintenance / Main stores. Raw material,
 *   WIP and finished goods stores never appear.
 * - Items: the division's and company-wide Store Items, plus any other material stocked in the store. Never
 *   production codes (RM-, WIP-, FG-) or items that belong to another division.
 * - Every label reads name first, then the code in brackets.
 */
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { isStoreScopedItem } from '../../utils/storeItemScope';
import { unitText } from './jobCardFrame';

export type PartStore = { id: string; code?: string; name?: string; warehouseId?: string; warehouseName?: string };
export type StoreStock = Record<string, { onHand: number; available: number; unitCost?: number }>;

const ITEM_PAGE = 5000;
const ITEM_TTL_MS = 10 * 60 * 1000;
let itemCache: { at: number; items: any[] } | null = null;
let itemRequest: Promise<any[]> | null = null;

/**
 * Every active item, in the lean directory view. The shared maintenance cache holds only the newest 1,000 items,
 * which hid older Store Items from the search. Rejects when the list cannot be read in full.
 */
export const loadAllPartItems = (): Promise<any[]> => {
  if (itemCache && Date.now() - itemCache.at < ITEM_TTL_MS) return Promise.resolve(itemCache.items);
  if (itemRequest) return itemRequest;
  itemRequest = (async () => {
    const items: any[] = [];
    for (let page = 1; ; page++) {
      const res: any = await apiService.get<any>('/master-data/items', {
        view: 'directory', status: 'ACTIVE', sortField: 'itemCode', sortOrder: 'ASC', page, limit: ITEM_PAGE,
      });
      const rows = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : null;
      if (!rows) throw new Error('Invalid item list response');
      items.push(...rows);
      if (rows.length < ITEM_PAGE) break;
    }
    itemCache = { at: Date.now(), items };
    return items;
  })().finally(() => { itemRequest = null; });
  return itemRequest;
};

const tokens = (...parts: unknown[]) =>
  parts.map((p) => String(p ?? '').toUpperCase()).join(' ').split(/[^A-Z0-9]+/).filter(Boolean);

/** Store kinds a job card must never draw from. */
const PRODUCTION_STORE_TOKENS = new Set(['RM', 'RAW', 'WIP', 'FG', 'SFG', 'FINISHED', 'SEMI', 'SCRAP']);
/** Store kinds a job card may draw from. */
const GENERAL_STORE_TOKENS = new Set(['GS', 'GENERAL', 'MAINTENANCE', 'MAINT', 'MWH', 'MAIN', 'SPARE', 'SPARES']);

export const isGeneralStore = (st: PartStore): boolean => {
  const t = tokens(st.code, st.name, st.warehouseName);
  if (t.some((x) => PRODUCTION_STORE_TOKENS.has(x))) return false;
  return t.some((x) => GENERAL_STORE_TOKENS.has(x));
};

/** Short division tag from its code, e.g. DIV-001-SPI → SPI. */
export const divisionTag = (division: any): string => {
  const code = String(division?.code ?? division?.divisionCode ?? '').toUpperCase();
  const parts = code.split(/[^A-Z0-9]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
};

/**
 * The division a store belongs to: its warehouse's division when known, else the division whose tag
 * starts the store code (SPI-GS-STORE → Spoke). Null means company-wide.
 */
export const storeDivisionId = (
  st: PartStore,
  warehouseDivision: Record<string, string | null | undefined>,
  divisions: any[],
): string | null => {
  const fromWarehouse = st.warehouseId ? warehouseDivision[st.warehouseId] : undefined;
  if (fromWarehouse) return fromWarehouse;
  const lead = tokens(st.code)[0];
  if (!lead) return null;
  const match = divisions.find((d) => divisionTag(d) && divisionTag(d) === lead);
  return match?.id ?? null;
};

/** General / Maintenance / Main stores of the job card's division, plus company-wide general stores. */
export const scopeStores = (
  stores: PartStore[],
  divisionId: string | undefined,
  warehouseDivision: Record<string, string | null | undefined>,
  divisions: any[],
): PartStore[] =>
  stores
    .filter(isGeneralStore)
    .filter((st) => {
      if (!divisionId) return true;
      const owner = storeDivisionId(st, warehouseDivision, divisions);
      return !owner || owner === divisionId;
    })
    .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));

export const storeLabel = (st: PartStore): string => {
  const name = st.name || st.warehouseName || 'Store';
  return st.code ? `${name} · [${st.code}]` : name;
};

/** Stock per item, summed over the given inventory balances. */
export const toStoreStock = (balances: any[]): StoreStock => {
  const out: StoreStock = {};
  for (const b of balances) {
    const id = b?.itemId ?? b?.item?.id;
    if (!id) continue;
    const onHand = Number(b.onHand ?? b.quantityOnHand ?? 0) || 0;
    const available = Number(b.available ?? b.availableQuantity ?? onHand) || 0;
    const prev: StoreStock[string] = out[id] ?? { onHand: 0, available: 0 };
    const unitCost = Number(b.averageCost) || Number(b.unitCost) || prev.unitCost;
    out[id] = { onHand: prev.onHand + onHand, available: prev.available + available, unitCost };
  }
  return out;
};

const PRODUCTION_CODE = /^(RM|WIP|FG|SFG)[-_]/i;

/**
 * Items a job card may take: the division's own and company-wide Store Items, plus anything else in stock.
 * Production codes and items of another division are never offered. Stocked items come first.
 */
export const scopeItems = (items: any[], divisionId: string | undefined, stock: StoreStock | null): any[] => {
  const inStore = (i: any) => (stock?.[i.id]?.onHand ?? 0) > 0;
  return items
    .filter((i) => {
      if (divisionId && i.divisionId && i.divisionId !== divisionId) return false;
      if (PRODUCTION_CODE.test(String(i.itemCode ?? i.code ?? ''))) return false;
      return inStore(i) || isStoreScopedItem(i);
    })
    .sort((a, b) => Number(inStore(b)) - Number(inStore(a))
      || String(a.name ?? a.itemName ?? '').localeCompare(String(b.name ?? b.itemName ?? '')));
};

const qty = (n: number) => Number(n.toFixed(2)).toLocaleString('en-PK');

/** `Item Name · [Code] — Stock: 12 PCS`: the selected store's stock, or the total of the division's stores when none is selected. */
export const itemLabel = (i: any, stock: StoreStock | null): string => {
  const name = i.name || i.itemName || 'Item';
  const code = i.itemCode || i.code;
  const head = code ? `${name} · [${code}]` : name;
  if (!stock) return head;
  const s = stock[i.id];
  const uom = i.baseUom?.code || unitText(i.baseUom) || unitText(i.uom);
  return s && s.available > 0 ? `${head} — Stock: ${qty(s.available)}${uom ? ` ${uom}` : ''}` : `${head} — Out of stock`;
};

/** `Item Name · [Code] · Qty 2 Pcs · 12-Dec-2026 · PKR 1,200 · [SIN-…]`. */
export const sinLineLabel = (l: any): string => {
  const item = l.itemCode ? `${l.itemName || 'Item'} · [${l.itemCode}]` : (l.itemName || 'Item');
  const parts = [
    item,
    `Qty ${qty(Number(l.quantity) || 0)}${l.uomCode ? ` ${unitText(l.uomCode)}` : ''}`,
    l.issueDate ? dayjs(l.issueDate).format('DD-MMM-YYYY') : '',
    `PKR ${Number(l.totalCost || 0).toLocaleString('en-PK', { maximumFractionDigits: 2 })}`,
    l.issueNumber ? `[${l.issueNumber}]` : '',
  ];
  return parts.filter(Boolean).join(' · ');
};

export const STOCK_STATUS_OPTIONS = [
  { value: 'IN_STOCK', label: 'Issue from Stock' },
  { value: 'OUT_OF_STOCK', label: 'Out of Stock (Hold)' },
  { value: 'PENDING_PROCUREMENT', label: 'To Be Procured (Hold)' },
];

/** Shared Select props so option text is never truncated. */
export const widePopup = (minWidth: number) => ({
  popupMatchSelectWidth: false as const,
  styles: { popup: { root: { minWidth, maxWidth: 'min(720px, 92vw)' } } },
});
