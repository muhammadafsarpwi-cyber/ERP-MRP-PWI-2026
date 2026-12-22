import apiService from '../../../../services/api';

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
  divisionId: string | null;
  divisionName: string | null;
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  uomCode: string;
  onHand: number;
  reserved: number;
  available: number;
  otherUnitStock: string | null;
  minimumStock: number;
  reorderLevel: number;
  targetStock: number;
  hasTarget: boolean;
  suggestedQuantity: number;
  preferredSupplier: Party | null;
  linkedCustomer: Party | null;
  openOrders: OpenOrder[];
  hold: { type: 'DEFERRED' | 'CANCELLED'; until: string | null; reason: string | null } | null;
}

export interface ItemLink { itemId: string; preferredSupplier: Party | null; linkedCustomer: Party | null }
export interface Parties { suppliers: Party[]; customers: Party[] }
export interface CreatedRequisition { id: string; requisitionCode: string; status: string; storeName: string; lineCount: number }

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
  const res = await apiService.get<{ data: { rows: ReorderRow[]; itemsWithoutLevel: number } }>(BASE, params);
  return res.data;
}

export async function fetchParties(): Promise<Parties> {
  const res = await apiService.get<{ data: Parties }>(`${BASE}/parties`);
  return { suppliers: res?.data?.suppliers || [], customers: res?.data?.customers || [] };
}

export async function fetchItemLinks(): Promise<Map<string, ItemLink>> {
  const res = await apiService.get<{ data: ItemLink[] }>(`${BASE}/item-links`);
  if (!Array.isArray(res?.data)) throw new Error('Supplier and customer links could not be loaded.');
  return new Map(res.data.map((link) => [link.itemId, link]));
}

export async function saveItemLinks(
  itemId: string, links: { preferredSupplierId?: string | null; linkedCustomerId?: string | null },
): Promise<ItemLink> {
  const res = await apiService.put<{ data: ItemLink }>(`${BASE}/item-links/${itemId}`, links);
  return res.data;
}

export async function createRequisitions(payload: {
  requiredDate: string;
  requestType: string;
  submit: boolean;
  notes?: string;
  lines: Array<{ storeId: string; itemId: string; quantity: number; supplierId?: string; acknowledgeOpenOrders?: boolean }>;
}): Promise<CreatedRequisition[]> {
  const res = await apiService.post<{ data: CreatedRequisition[] }>(`${BASE}/requisitions`, payload);
  return res.data;
}
