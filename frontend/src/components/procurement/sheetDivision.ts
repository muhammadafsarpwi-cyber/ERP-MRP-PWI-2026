import { divisionIdFromSupplierCode } from './SupplierSheetForm';

type Division = { id: string; name: string; code?: string };
type Source = {
  divisionId?: string; division_id?: string; division?: Division; divisionName?: string;
  warehouseId?: string; warehouse?: Source; warehouseCode?: string;
  supplierCode?: string; supplier?: Source; itemCode?: string;
  rfq?: Source; lines?: { item?: Source; itemCode?: string }[];
  requisitionCode?: string; notes?: string; purchaseOrder?: Source;
};

/** Purchased goods go to active stores, not to production departments or scrap. */
export const isReceivingStore = (store: { status?: string; warehouseType?: string }) =>
  (store.status ?? 'ACTIVE') === 'ACTIVE' && !['WORK_IN_PROGRESS', 'SCRAP'].includes(store.warehouseType ?? '');

/** Evaluate source records before reducing them to Select labels. Legacy documents
 * can carry their assignment only on the store or in a requisition note. */
export function inDivision(record: unknown, id: string | undefined, divisions: Division[], stores: { id: string }[] = []): boolean {
  if (!id || !record) return true;
  const row = record as Source;
  const assigned = row.divisionId || row.division_id || row.division?.id;
  if (assigned) return assigned === id;

  const tag = row.divisionName || row.notes?.match(/\[Division:\s*([^\]]+)\]/i)?.[1];
  if (tag) {
    const key = tag.trim().toLowerCase();
    const found = divisions.find(d => d.name?.toLowerCase() === key || d.code?.toLowerCase() === key);
    if (found) return found.id === id;
  }
  const store = stores.find(w => w.id === row.warehouseId) || row.warehouse;
  if (store && !inDivision(store, id, divisions)) return false;
  if (row.purchaseOrder && !inDivision(row.purchaseOrder, id, divisions, stores)) return false;
  if (row.rfq && !inDivision(row.rfq, id, divisions, stores)) return false;
  if (Array.isArray(row.lines) && row.lines.some(line => !inDivision(line.item || { itemCode: line.itemCode }, id, divisions))) return false;
  if (row.supplier && !inDivision(row.supplier, id, divisions)) return false;

  const code = row.supplierCode || row.itemCode || row.warehouseCode || row.requisitionCode?.replace(/^PR-/i, '');
  const owner = divisionIdFromSupplierCode(code, divisions);
  if (owner) return owner === id;
  // A restricted division list may omit the owner of a prefixed record.
  if (/^(SPD|SPI|CCD|WRD|OCD)-/i.test(code || '')) return false;
  return !row.warehouseCode;
}
