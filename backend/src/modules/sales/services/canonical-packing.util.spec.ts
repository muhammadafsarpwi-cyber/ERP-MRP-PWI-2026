import {
  packedForItem,
  packedForSocItem,
  packingBatchSocNo,
  parsePackingBatch,
  socItemKey,
  summarizeCanonicalPacking,
} from './canonical-packing.util';
import { isSafetyStockPacking, packingSocTag } from './spoke-nipple-position.util';

const ITEM = 'item-spk-002';
const SOC = 'SOC-2026-05831';

// The two remark formats Daily Packing Entry (HandPackingEntry.tsx) writes.
const batchRemark = (batch: string, ctn: number, grs: number, soc = SOC) =>
  `[HAND PACKING] Batch: ${batch} | Division: Spoke Division | DivCode: DIV-SPD | SOC: ${soc} | Customer: CROWN FIT PAKISTAN | Style: Plain | Line: A | OT: 0h | Cartons: ${ctn} (${grs} Gross / ${grs * 144} PCS) | Weight: 10 KG`;
const itemLineRemark = (ctn: number, grs: number, soc = SOC) =>
  `${ctn} Cartons (${grs} Gross) — Customer: CROWN FIT PAKISTAN (SOC: ${soc}) | OT: 0h`;

describe('canonical packing (Daily Packing Entry rule)', () => {
  it('reads Gross / Cartons from the remarks, else derives them from PCS', () => {
    expect(parsePackingBatch({ itemId: ITEM, remarks: batchRemark('PKG-1', 20, 200), pcs: 28800 }))
      .toMatchObject({ grs: 200, ctn: 20, socNo: 'SOC-2026-5831' });
    expect(parsePackingBatch({ itemId: ITEM, remarks: itemLineRemark(8, 80), pcs: 11520 }))
      .toMatchObject({ grs: 80, ctn: 8 });
    expect(parsePackingBatch({ itemId: ITEM, remarks: `SOC: ${SOC}`, pcs: 11520 }))
      .toMatchObject({ grs: 80, ctn: 8 });
    expect(parsePackingBatch({ itemId: null, remarks: 'x', pcs: 1 })).toBeNull();
  });

  it('finds the SOC in both remark formats (item-line "(SOC: …)" used to keep the ")")', () => {
    expect(packingBatchSocNo(batchRemark('PKG-2026-0981', 20, 200))).toBe('SOC-2026-5831');
    expect(packingBatchSocNo(itemLineRemark(8, 80))).toBe('SOC-2026-5831');
    expect(packingBatchSocNo(`Opening stock for ${SOC}`)).toBe('SOC-2026-5831');
    expect(packingBatchSocNo('Batch: PKG-1 | SOC: SAFETY_STOCK | Customer: SAFETY STOCK')).toBe('');
  });

  it('packingSocTag returns the bare SOC number for the item-line format, and keeps SAFETY_STOCK', () => {
    expect(packingSocTag(itemLineRemark(8, 80))).toBe(SOC);
    expect(packingSocTag(batchRemark('PKG-1', 8, 80))).toBe(SOC);
    expect(packingSocTag('SOC: SAFETY_STOCK | Customer: SAFETY STOCK')).toBe('SAFETY_STOCK');
    expect(isSafetyStockPacking('SOC: SAFETY_STOCK | Customer: SAFETY STOCK')).toBe(true);
    expect(isSafetyStockPacking(itemLineRemark(8, 80))).toBe(false);
  });

  it('SOC-2026-05831: totals match Daily Packing Entry (1,650 / 1,500 / 5,000 GRS)', () => {
    const rows = [
      // SPI-FG-SPK-001: 1,650 GRS, all in the item-line format
      { itemId: 'spk-001', itemCode: 'SPI-FG-SPK-001', remarks: itemLineRemark(100, 1000), pcs: 144000 },
      { itemId: 'spk-001', itemCode: 'SPI-FG-SPK-001', remarks: itemLineRemark(65, 650), pcs: 93600 },
      // SPI-FG-SPK-002: 1,500 GRS = 7 batches + one 8-CTN batch; two share a batch number
      { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0901', 20, 200), pcs: 28800 },
      { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0910', 20, 200), pcs: 28800 },
      { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0950', 20, 200), pcs: 28800 },
      { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0950', 20, 200), pcs: 28800 },
      { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: itemLineRemark(22, 220), pcs: 31680 },
      { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0981', 20, 200), pcs: 28800 },
      { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0960', 20, 200), pcs: 28800 },
      { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: itemLineRemark(8, 80), pcs: 11520 },
      // SPI-FG-SPK-006: 5,000 GRS; 500 GRS were saved under a duplicate item record with the same code
      { itemId: 'spk-006', itemCode: 'SPI-FG-SPK-006', remarks: batchRemark('PKG-2026-0970', 450, 4500), pcs: 648000 },
      { itemId: 'spk-006-copy', itemCode: 'spi-fg-spk-006', remarks: itemLineRemark(50, 500), pcs: 72000 },
      // Another SOC and a Safety Stock batch must not leak in
      { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-X', 10, 100, 'SOC-2026-05999'), pcs: 14400 },
      { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: 'SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Gross: 40', pcs: 5760 },
    ];
    const totals = summarizeCanonicalPacking(rows.map((r) => parsePackingBatch(r)!));

    // Order line references the canonical item record
    expect(packedForSocItem(totals, SOC, 'spk-001', 'SPI-FG-SPK-001')).toBe(1650);
    expect(packedForSocItem(totals, SOC, 'spk-002', 'SPI-FG-SPK-002')).toBe(1500);
    expect(packedForSocItem(totals, SOC, 'spk-006', 'SPI-FG-SPK-006')).toBe(5000);
    // SOC written without the leading zero still matches
    expect(packedForSocItem(totals, 'SOC-2026-5831', 'spk-002', 'SPI-FG-SPK-002')).toBe(1500);
    // Without an item code, the id-only total is what that record holds
    expect(packedForSocItem(totals, SOC, 'spk-006')).toBe(4500);
    // Item totals include other SOCs and Safety Stock
    expect(packedForItem(totals, 'spk-002', 'SPI-FG-SPK-002')).toBe(1640);
    expect(totals.bySoc.get('SOC-2026-5831')).toBe(8150);
  });

  it('matches SOC numbers with or without leading zeros', () => {
    expect(socItemKey('SOC-2026-05831', ITEM)).toBe(socItemKey('soc-2026-5831', ITEM));
  });
});
