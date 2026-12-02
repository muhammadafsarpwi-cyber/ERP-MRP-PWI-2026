import { NON_STORE_ITEM_TYPES, isStoreItemRecord, storeItemCondition } from './store-item-scope.util';

describe('Store item scope (is_store_item + type exclusion)', () => {
  it('builds one SQL condition that needs the Store Item flag and excludes production / sales types', () => {
    const sql = storeItemCondition();
    expect(sql).toContain('COALESCE(i.is_store_item, false) = true');
    for (const t of ['RAW_MATERIAL', 'SEMI_FINISHED', 'WORK_IN_PROGRESS', 'FINISHED_GOOD']) {
      expect(sql).toContain(`'${t}'`);
    }
    expect(sql).toMatch(/UPPER\(REPLACE\(COALESCE\(i\.item_type, ''\), ' ', '_'\)\) NOT IN/);
  });

  it('accepts query-builder column expressions', () => {
    const sql = storeItemCondition('item.isStoreItem', 'item.itemType');
    expect(sql).toContain('COALESCE(item.isStoreItem, false) = true');
    expect(sql).toContain("COALESCE(item.itemType, '')");
  });

  it('keeps Store types (consumables, spares, packaging, tools) and drops RM / SFG / WIP / FG', () => {
    expect(isStoreItemRecord({ isStoreItem: true, itemType: 'CONSUMABLE' })).toBe(true);
    expect(isStoreItemRecord({ isStoreItem: true, itemType: 'SPARE_PART' })).toBe(true);
    expect(isStoreItemRecord({ is_store_item: true, item_type: 'PACKAGING_MATERIAL' })).toBe(true);
    expect(isStoreItemRecord({ isStoreItem: true, itemType: 'TOOLS' })).toBe(true);

    expect(isStoreItemRecord({ isStoreItem: true, itemType: 'RAW_MATERIAL' })).toBe(false);
    expect(isStoreItemRecord({ isStoreItem: true, itemType: 'Semi Finished' })).toBe(false);
    expect(isStoreItemRecord({ isStoreItem: true, itemType: 'work-in-progress' })).toBe(false);
    expect(isStoreItemRecord({ isStoreItem: true, itemType: 'FINISHED_GOOD' })).toBe(false);
  });

  it('rejects an item whose Store Item flag is off, whatever its type', () => {
    expect(isStoreItemRecord({ isStoreItem: false, itemType: 'CONSUMABLE' })).toBe(false);
    expect(isStoreItemRecord({ itemType: 'SPARE_PART' })).toBe(false);
  });

  it('lists every production / sales type alias', () => {
    expect(NON_STORE_ITEM_TYPES).toEqual(expect.arrayContaining(['RM', 'SFG', 'WIP', 'FG', 'FINISHED_GOODS', 'WORK_IN_PROCESS']));
  });
});
