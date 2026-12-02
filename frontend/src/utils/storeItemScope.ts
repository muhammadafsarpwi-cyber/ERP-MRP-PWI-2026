/**
 * Store Department item scope (mirrors backend common/store-item-scope.util.ts).
 *
 * Store screens show ONLY Item Master Store Items (is_store_item = true).
 * Raw Material, Semi Finished, Work In Progress and Finished Good belong to
 * Products & Items, Production, the RM Store and Sales - never to the Store.
 */
export const NON_STORE_ITEM_TYPES: ReadonlySet<string> = new Set([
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
]);

export const normalizeItemType = (t?: string | null): string =>
  String(t || '').trim().toUpperCase().replace(/[-\s]+/g, '_');

/** True when the item type may appear in Store screens. */
export const isStoreItemType = (t?: string | null): boolean => !NON_STORE_ITEM_TYPES.has(normalizeItemType(t));

/** True when an item (flag + type) belongs to the Store Department. A missing flag is treated as unknown (type check only). */
export const isStoreScopedItem = (item: any): boolean => {
  if (!item) return false;
  const flag = item.isStoreItem ?? item.is_store_item;
  if (flag === false) return false;
  return isStoreItemType(item.itemType ?? item.item_type);
};

/** Item type filter for Store screens - Store types only, no production / sales types. */
export const STORE_ITEM_TYPE_OPTIONS = [
  { value: 'ALL', label: 'All Item Types' },
  { value: 'CONSUMABLE', label: 'Consumable' },
  { value: 'SPARE_PART', label: 'Spare Part' },
  { value: 'MECH_SPARE', label: 'Mechanical Spare' },
  { value: 'PACKAGING_MATERIAL', label: 'Packaging Material' },
  { value: 'TOOLS', label: 'Tooling' },
  { value: 'BEARING', label: 'Bearing' },
  { value: 'BELT', label: 'Belt' },
  { value: 'BOBBIN', label: 'Bobbin' },
  { value: 'CHAIN', label: 'Chain' },
  { value: 'SEAL', label: 'Seal' },
  { value: 'ELECTRICAL', label: 'Electrical' },
  { value: 'MECH_FITTINGS', label: 'Mechanical Fittings' },
  { value: 'SANITARY_FITTING', label: 'Sanitary Fitting' },
  { value: 'CHEMICAL', label: 'Chemical' },
  { value: 'EQUIPMENT', label: 'Equipment' },
  { value: 'STATIONERY', label: 'Stationery' },
  { value: 'OTHER', label: 'Other' },
] as const;

/** Item types a Maintenance job card may draw from a Store besides Store Items (raw / fabricated material). */
export const MAINTENANCE_MATERIAL_ITEM_TYPES: ReadonlySet<string> = new Set(['RAW_MATERIAL', 'RM', 'SEMI_FINISHED', 'SFG']);

/** Store Items plus raw material and semi-finished (fabricated) material - what a job card may consume. */
export const isMaintenanceMaterialItem = (item: any): boolean =>
  isStoreScopedItem(item) || MAINTENANCE_MATERIAL_ITEM_TYPES.has(normalizeItemType(item?.itemType ?? item?.item_type));
