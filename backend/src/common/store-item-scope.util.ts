/**
 * Store Department item scope.
 *
 * A Store item is an Item Master item marked "Store Item" (is_store_item = true)
 * that is NOT a production / sales type. Raw Material, Semi Finished, Work In
 * Progress and Finished Good stay in Products & Items, Production, the RM Store
 * and Sales, and never appear in any Store screen, list, dropdown or document.
 */
export const NON_STORE_ITEM_TYPES: readonly string[] = [
  'RAW_MATERIAL',
  'RM',
  'SEMI_FINISHED',
  'SFG',
  'WORK_IN_PROGRESS',
  'WORK_IN_PROCESS',
  'WIP',
  'FINISHED_GOOD',
  'FINISHED_GOODS',
  'FG',
];

const typeList = NON_STORE_ITEM_TYPES.map((t) => `'${t}'`).join(', ');

/**
 * SQL condition for "is a Store item".
 * @param flagExpr  column expression of is_store_item (e.g. `i.is_store_item`, or `item.isStoreItem` in a query builder)
 * @param typeExpr  column expression of item_type     (e.g. `i.item_type`,     or `item.itemType`)
 */
export function storeItemCondition(flagExpr = 'i.is_store_item', typeExpr = 'i.item_type'): string {
  return `(COALESCE(${flagExpr}, false) = true AND UPPER(REPLACE(COALESCE(${typeExpr}, ''), ' ', '_')) NOT IN (${typeList}))`;
}

/** True when an item (flag + type) belongs to the Store Department. */
export function isStoreItemRecord(item: { isStoreItem?: boolean | null; is_store_item?: boolean | null; itemType?: string | null; item_type?: string | null }): boolean {
  const flag = Boolean(item.isStoreItem ?? item.is_store_item);
  const type = String(item.itemType ?? item.item_type ?? '').trim().toUpperCase().replace(/[-\s]+/g, '_');
  return flag && !NON_STORE_ITEM_TYPES.includes(type);
}

/**
 * Item types a Maintenance job card may draw from a Store besides Store Items:
 * raw material and semi-finished stock used to fabricate a repair part
 * (plates, rods, pipes, fabricated brackets).
 */
export const MAINTENANCE_MATERIAL_ITEM_TYPES: readonly string[] = ['RAW_MATERIAL', 'RM', 'SEMI_FINISHED', 'SFG'];

/** SQL condition: a Store Item, or raw material / fabricated material a job card may consume. */
export function maintenanceMaterialCondition(flagExpr = 'i.is_store_item', typeExpr = 'i.item_type'): string {
  const materials = MAINTENANCE_MATERIAL_ITEM_TYPES.map((t) => `'${t}'`).join(', ');
  return `(${storeItemCondition(flagExpr, typeExpr)} OR UPPER(REPLACE(COALESCE(${typeExpr}, ''), ' ', '_')) IN (${materials}))`;
}
