import {
  packingBatchSocNo,
  parsePackingBatch,
  socItemKey,
  summarizeCanonicalPacking,
} from './canonical-packing.util';

const ITEM = 'item-spk-002';
const SOC = 'SOC-2026-05831';

describe('canonical packing (Daily Packing Entry rule)', () => {
  it('reads Gross / Cartons from the remarks, else derives them from PCS', () => {
    expect(parsePackingBatch({ itemId: ITEM, remarks: `[HAND PACKING] SOC: ${SOC} | Cartons: 20 | Gross: 200`, pcs: 28800 }))
      .toMatchObject({ grs: 200, ctn: 20, socNo: 'SOC-2026-5831' });
    expect(parsePackingBatch({ itemId: ITEM, remarks: `SOC: ${SOC}`, pcs: 11520 }))
      .toMatchObject({ grs: 80, ctn: 8 });
    expect(parsePackingBatch({ itemId: null, remarks: 'x', pcs: 1 })).toBeNull();
  });

  it('finds the SOC from the "SOC:" tag or anywhere in the text, normalised', () => {
    expect(packingBatchSocNo(`Batch: PKG-2026-0981 | SOC: ${SOC} | Customer: CROWN FIT PAKISTAN`)).toBe('SOC-2026-5831');
    expect(packingBatchSocNo(`Opening stock for ${SOC}`)).toBe('SOC-2026-5831');
    expect(packingBatchSocNo('Safety Stock')).toBe('');
  });

  it('counts every batch, including opening-stock rows and repeated batch numbers', () => {
    const rows = [
      // 7 HAND-PACK entries = 1,420 GRS (two share batch number PKG-2026-0950)
      { itemId: ITEM, remarks: `Batch: PKG-2026-0901 | SOC: ${SOC} | Gross: 200`, pcs: 28800 },
      { itemId: ITEM, remarks: `Batch: PKG-2026-0910 | SOC: ${SOC} | Gross: 200`, pcs: 28800 },
      { itemId: ITEM, remarks: `Batch: PKG-2026-0920 | SOC: ${SOC} | Gross: 200`, pcs: 28800 },
      { itemId: ITEM, remarks: `Batch: PKG-2026-0950 | SOC: ${SOC} | Gross: 200`, pcs: 28800 },
      { itemId: ITEM, remarks: `Batch: PKG-2026-0950 | SOC: ${SOC} | Gross: 200`, pcs: 28800 },
      { itemId: ITEM, remarks: `Batch: PKG-2026-0960 | SOC: ${SOC} | Gross: 220`, pcs: 31680 },
      { itemId: ITEM, remarks: `Batch: PKG-2026-0981 | SOC: ${SOC} | Gross: 200`, pcs: 28800 },
      // Opening-stock packing row in stock_ledger: 8 CTN = 80 GRS
      { itemId: ITEM, remarks: `Batch: PKG-2026-0930 | SOC: ${SOC} | Cartons: 8 | Gross: 80`, pcs: 11520 },
    ];
    const totals = summarizeCanonicalPacking(rows.map((r) => parsePackingBatch(r)!));
    expect(totals.bySocItem.get(socItemKey(SOC, ITEM))).toBe(1500);
    expect(totals.bySoc.get('SOC-2026-5831')).toBe(1500);
    expect(totals.byItem.get(ITEM)).toBe(1500);
  });

  it('matches SOC numbers with or without leading zeros', () => {
    expect(socItemKey('SOC-2026-05831', ITEM)).toBe(socItemKey('soc-2026-5831', ITEM));
  });

  it('keeps Safety Stock batches in the item total but not under any SOC', () => {
    const totals = summarizeCanonicalPacking([
      parsePackingBatch({ itemId: ITEM, remarks: `SOC: ${SOC} | Gross: 100`, pcs: 14400 })!,
      parsePackingBatch({ itemId: ITEM, remarks: 'Safety Stock | Gross: 50', pcs: 7200 })!,
    ]);
    expect(totals.byItem.get(ITEM)).toBe(150);
    expect(totals.bySoc.get('SOC-2026-5831')).toBe(100);
    expect(totals.bySoc.size).toBe(1);
  });
});
