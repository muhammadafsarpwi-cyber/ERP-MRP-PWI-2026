import apiService from '../../../../services/api';
import { suggestedOrderQty } from '../stockLevels/stockLevelModel';

export interface Party { id: string; code: string; name: string }

export interface OpenOrder {
  type: 'MR' | 'PR' | 'PO';
  code: string;
  status: string;
  quantity: number;
  uomCode: string | null;
}

/** One low-stock item in one store, as returned by GET /procurement/store-reorder. */
export interface ReorderRow {
  key: string;
  storeId: string;
  storeCode: string;
  storeName: string;
  departmentName: string | null;
  warehouseId: string | null;
  warehouseCode: string | null;
  warehouseName: string | null;
  divisionId: string | null;
  divisionCode: string | null;
  divisionName: string | null;
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  uomId: string;
  uomCode: string;
  onHand: number;
  reserved: number;
  available: number;
  otherUnitStock: string | null;
  minimumStock: number;
  reorderLevel: number;
  /** 0 when the item has no Maximum Stock. */
  maximumStock: number;
  suggestedQuantity: number;
  preferredSupplier: Party | null;
  linkedCustomer: Party | null;
  /** Whole days from ordering to delivery. 0 when not set. */
  leadTimeDays: number;
  openOrders: OpenOrder[];
  hold: { type: 'DEFERRED' | 'CANCELLED'; until: string | null; reason: string | null } | null;
}

export interface ItemLink { itemId: string; preferredSupplier: Party | null; linkedCustomer: Party | null; leadTimeDays: number }
export interface Parties { suppliers: Party[]; customers: Party[] }

/** Filter value for items without a preferred supplier or linked customer. */
export const UNLINKED = 'NONE';

const BASE = '/procurement/store-reorder';

export const partyLabel = (p: Party) => `${p.name} · [${p.code}]`;

export const formatQty = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** Quantities in different units are never added together. */
export function totalsByUnit(entries: Array<{ quantity: number; uomCode: string }>): Array<{ uomCode: string; quantity: number }> {
  const totals = new Map<string, number>();
  for (const { quantity, uomCode } of entries) {
    if (quantity > 0) totals.set(uomCode, (totals.get(uomCode) ?? 0) + quantity);
  }
  return Array.from(totals, ([uomCode, quantity]) => ({ uomCode, quantity }));
}

export const formatTotals = (totals: ReturnType<typeof totalsByUnit>) =>
  totals.map((t) => `${formatQty(t.quantity)} ${t.uomCode}`).join(' · ') || '0';

export const describeOpenOrder = (o: OpenOrder) =>
  `${o.code}: ${formatQty(o.quantity)} ${o.uomCode || ''} ${o.type === 'PO' ? 'to receive' : 'requested'} (${o.status.replace(/_/g, ' ').toLowerCase()})`;

/** The server's own message when it sent one. */
export function errorText(error: unknown, fallback: string): string {
  const e = error as { response?: { data?: { message?: string | string[] } }; message?: string };
  const text = e?.response?.data?.message;
  return (Array.isArray(text) ? text.join(' ') : text) || e?.message || fallback;
}

export async function fetchWorkbench(params: Record<string, string | undefined>) {
  type ServerRow = Omit<ReorderRow, 'maximumStock'> & { targetStock: number; hasTarget: boolean };
  const { data } = await apiService.get<{ data: { rows: ServerRow[]; itemsWithoutLevel: number } }>(BASE, params);
  // Without a Maximum Stock the server falls back to the Reorder Level. Here the order follows the Maximum Stock only.
  const rows = data.rows.map(({ targetStock, hasTarget, ...row }): ReorderRow => {
    const maximumStock = hasTarget ? targetStock : 0;
    return { ...row, maximumStock, suggestedQuantity: suggestedOrderQty(row.available, { reorderLevel: row.reorderLevel, maximumStock }) };
  });
  return { rows, itemsWithoutLevel: data.itemsWithoutLevel };
}

export async function fetchParties(): Promise<Parties> {
  const res = await apiService.get<{ data: Parties }>(`${BASE}/parties`, undefined, { silent: true });
  return { suppliers: res?.data?.suppliers || [], customers: res?.data?.customers || [] };
}

export async function fetchItemLinks(): Promise<Map<string, ItemLink>> {
  const res = await apiService.get<{ data: ItemLink[] }>(`${BASE}/item-links`);
  if (!Array.isArray(res?.data)) throw new Error('Supplier and customer links could not be loaded.');
  return new Map(res.data.map((link) => [link.itemId, link]));
}

export async function saveItemLinks(
  itemId: string, links: { preferredSupplierId?: string | null; linkedCustomerId?: string | null; leadTimeDays?: number },
): Promise<ItemLink> {
  const res = await apiService.put<{ data: ItemLink }>(`${BASE}/item-links/${itemId}`, links);
  return res.data;
}
