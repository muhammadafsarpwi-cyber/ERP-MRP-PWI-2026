/** Minimum Stock (safety floor), Reorder Level (order trigger) and Maximum Stock (upper target), used on every Store screen. */
export interface StockLevels { minimumStock: number; reorderLevel: number; maximumStock: number }
export type StockLevelField = keyof StockLevels;

export const STOCK_LEVEL_FIELDS: StockLevelField[] = ['minimumStock', 'reorderLevel', 'maximumStock'];

export const STOCK_LEVEL_LABELS: Record<StockLevelField, string> = {
  minimumStock: 'Minimum Stock', reorderLevel: 'Reorder Level', maximumStock: 'Maximum Stock',
};

/** An item is ordered automatically only when both its trigger and its target are set. 0 means not set. */
export const hasOrderLevels = (levels: Pick<StockLevels, 'reorderLevel' | 'maximumStock'>) =>
  Number(levels.reorderLevel) > 0 && Number(levels.maximumStock) > 0;

/** At or below the Reorder Level, order up to the Maximum Stock. Otherwise order nothing. */
export function suggestedOrderQty(available: number, levels: Pick<StockLevels, 'reorderLevel' | 'maximumStock'>): number {
  if (!hasOrderLevels(levels) || available > levels.reorderLevel) return 0;
  return Math.round(Math.max(0, levels.maximumStock - available) * 10000) / 10000;
}

/** The rule 0 <= Minimum Stock <= Reorder Level <= Maximum Stock. The message belongs to the field it is returned for. */
export function stockLevelErrors(levels: StockLevels): Partial<Record<StockLevelField, string>> {
  const errors: Partial<Record<StockLevelField, string>> = {};
  for (const field of STOCK_LEVEL_FIELDS) {
    if (levels[field] < 0) errors[field] = `${STOCK_LEVEL_LABELS[field]} cannot be below 0.`;
  }
  if (levels.reorderLevel < levels.minimumStock) errors.reorderLevel ??= 'Reorder Level cannot be below the Minimum Stock.';
  if (levels.maximumStock < levels.reorderLevel) errors.maximumStock ??= 'Maximum Stock cannot be below the Reorder Level.';
  return errors;
}
