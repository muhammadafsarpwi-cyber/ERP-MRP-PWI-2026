import { isStoreItemType, isStoreScopedItem, STORE_ITEM_TYPE_OPTIONS } from './storeItemScope';
import { ITEM_TYPES } from '../services/storeDashboard';

describe('Store item scope (frontend)', () => {
  it('never offers Raw Material, Semi Finished, WIP or Finished Good in the Store item type filter', () => {
    const values = STORE_ITEM_TYPE_OPTIONS.map((o) => o.value as string);
    for (const t of ['RAW_MATERIAL', 'SEMI_FINISHED', 'WORK_IN_PROGRESS', 'FINISHED_GOOD']) {
      expect(values).not.toContain(t);
    }
    expect(values[0]).toBe('ALL');
    expect(values).toEqual(expect.arrayContaining(['CONSUMABLE', 'SPARE_PART', 'PACKAGING_MATERIAL', 'TOOLS']));
  });

  it('uses the Store-only list on the Store Dashboard', () => {
    expect(ITEM_TYPES).toBe(STORE_ITEM_TYPE_OPTIONS);
  });

  it('classifies item types and items', () => {
    expect(isStoreItemType('Consumable')).toBe(true);
    expect(isStoreItemType('raw material')).toBe(false);
    expect(isStoreItemType('Work-In-Progress')).toBe(false);
    expect(isStoreScopedItem({ isStoreItem: true, itemType: 'SPARE_PART' })).toBe(true);
    expect(isStoreScopedItem({ isStoreItem: false, itemType: 'SPARE_PART' })).toBe(false);
    expect(isStoreScopedItem({ isStoreItem: true, itemType: 'FINISHED_GOOD' })).toBe(false);
    expect(isStoreScopedItem({ item_type: 'SEMI_FINISHED' })).toBe(false);
    expect(isStoreScopedItem(null)).toBe(false);
  });
});
