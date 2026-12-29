import { Item, ItemPriorityTier } from '../../item/entities/item.entity';
import type { InventoryBalance } from '../../inventory/entities/inventory-balance.entity';

function storeTier(item: Item): ItemPriorityTier | null {
  const code = item.itemCode.trim().toUpperCase();
  const type = item.itemType.trim().toUpperCase();
  if (/^(RM-WIRE-|WIP-|FLAT-STRIP-|CCD-FGR-|FGR-)/.test(code) ||
      ['WIP', 'WORK_IN_PROGRESS', 'SEMI_FINISHED', 'SERVICE', 'ASSET'].includes(type)) return null;

  // Imported nipple components carry the finished-good type in the item master.
  if (code.startsWith('FG-NP-')) return ItemPriorityTier.HIGH_CRITICAL;
  if (code.startsWith('FG-') || ['FINISHED_GOOD', 'FINISHED_GOODS', 'FGR'].includes(type)) return null;

  if (item.origin === 'IMPORTED' || item.importCategory === 'PE_LINER' || item.importCategory === 'TOOLING' ||
      /\b(pe liner|pvc (granules?|dana|compound|black bedding)|zinc( ingots?)?$|wire rods?|high carbon (steel )?wire)\b/i.test(item.name) ||
      (/\b(import(ed)?|imp)\b/i.test(item.name) && /\b(dies?|tools?|tooling|jaws?|punch(es)?)\b/i.test(item.name))) {
    return ItemPriorityTier.HIGH_CRITICAL;
  }
  return item.priorityTier ?? ItemPriorityTier.GENERAL_STORE;
}

type Stock = { itemId: string; itemCode: string; name: string; uom: string; onHand: number };

export function inventoryCardRows(balances: InventoryBalance[]) {
  const warehouse = new Map<string, Stock & { warehouseId: string }>();
  const store = new Map<string, Stock & { minimumStockLevel: number; priorityTier: ItemPriorityTier }>();

  for (const { item, itemId, warehouseId, warehouse: source, uom, uomId, onHand } of balances) {
    const key = itemId + '/' + uomId;
    const warehouseKey = warehouseId + '/' + key;
    const stock = { itemId, itemCode: item.itemCode, name: item.name, uom: uom.code };
    // Sum locations and batches in ten-thousandths, matching the balance column scale.
    const quantity = Math.round(Number(onHand) * 10000);
    const row = warehouse.get(warehouseKey) ?? { ...stock, warehouseId, onHand: 0 };
    row.onHand += quantity;
    warehouse.set(warehouseKey, row);

    // The dashboard query already scopes warehouses by division. Include every
    // location in a main store, before combining quantities for the minimum check.
    if (!/^(?:(?:SPI|CCD)\s+)?Main\s+(?:Warehouse|Store(?:\s+Warehouse)?)$/i.test(source.name.trim())) continue;
    if (item.minimumStockLevel == null || uomId !== item.baseUomId) continue;
    const priorityTier = storeTier(item);
    if (!priorityTier) continue;
    const watch = store.get(key) ?? {
      ...stock, priorityTier, minimumStockLevel: Number(item.minimumStockLevel), onHand: 0,
    };
    watch.onHand += quantity;
    store.set(key, watch);
  }

  const toUnits = <T extends Stock>(row: T) => ({ ...row, onHand: row.onHand / 10000 });
  return {
    warehouseItems: [...warehouse.values()].filter(row => row.onHand !== 0).map(toUnits),
    lowStockItems: [...store.values()].map(toUnits).filter(row => row.onHand <= row.minimumStockLevel),
  };
}
