import { ProductionEntryService } from './production-entry.service';
import { isSafetyStockPacking, packingSocTag } from '../../sales/services/spoke-nipple-position.util';

/**
 * `findPackingSocSummaries` is the single implementation behind Daily Packing
 * Entry's `findPackingSocSummary` and Sales Intelligence (Order Fulfillment,
 * Items & FG). These tests feed it the two remark formats the packing screen
 * writes and check SOC-2026-05831 comes out as 1,650 / 1,500 / 5,000 GRS.
 */

const SOC = 'SOC-2026-05831';
const batchRemark = (batch: string, ctn: number, grs: number, soc = SOC) =>
  `[HAND PACKING] Batch: ${batch} | Division: Spoke Division | DivCode: DIV-SPD | SOC: ${soc} | Customer: CROWN FIT PAKISTAN | Style: Plain | Line: A | OT: 0h | Cartons: ${ctn} (${grs} Gross / ${grs * 144} PCS) | Weight: 10 KG`;
const itemLineRemark = (ctn: number, grs: number, soc = SOC) =>
  `${ctn} Cartons (${grs} Gross) — Customer: CROWN FIT PAKISTAN (SOC: ${soc}) | OT: 0h`;

const entryRows = [
  // SPI-FG-SPK-001: 1,650 GRS in the item-line format
  { itemId: 'spk-001', itemCode: 'SPI-FG-SPK-001', remarks: itemLineRemark(100, 1000), pcs: 144000 },
  { itemId: 'spk-001', itemCode: 'SPI-FG-SPK-001', remarks: itemLineRemark(65, 650), pcs: 93600 },
  // SPI-FG-SPK-002: 1,420 GRS in 7 entries (two share a batch number)...
  { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0901', 20, 200), pcs: 28800 },
  { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0910', 20, 200), pcs: 28800 },
  { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0950', 20, 200), pcs: 28800 },
  { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0950', 20, 200), pcs: 28800 },
  { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: itemLineRemark(22, 220), pcs: 31680 },
  { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0981', 20, 200), pcs: 28800 },
  { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-2026-0960', 20, 200), pcs: 28800 },
  // SPI-FG-SPK-006: 4,500 GRS here, 500 more under a duplicate item record
  { itemId: 'spk-006', itemCode: 'SPI-FG-SPK-006', remarks: batchRemark('PKG-2026-0970', 450, 4500), pcs: 648000 },
  { itemId: 'spk-006-copy', itemCode: 'SPI-FG-SPK-006', remarks: itemLineRemark(50, 500), pcs: 72000 },
  // Another SOC must not leak in
  { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: batchRemark('PKG-X', 10, 100, 'SOC-2026-05999'), pcs: 14400 },
];
// ...plus the 8-CTN (80 GRS) batch recorded as opening stock in stock_ledger
const openStockRows = [
  { itemId: 'spk-002', itemCode: 'SPI-FG-SPK-002', remarks: `Opening stock | Batch: PKG-2026-0930 | SOC: ${SOC} | Cartons: 8 | Gross: 80`, pcs: 11520 },
];

const makeService = () => {
  const query = jest.fn(async (sql: string, params: any[]) => {
    const likes: string[] = params[1];
    const matches = (text: string) =>
      likes.some((like) => text.toLowerCase().includes(like.replace(/^%|%$/g, '').replace(/\\(.)/g, '$1').toLowerCase()));
    const rows = sql.includes('FROM stock_ledger') ? openStockRows : entryRows;
    return rows.filter((r) => matches(r.remarks));
  });
  const service = Object.create(ProductionEntryService.prototype) as ProductionEntryService;
  (service as any).entryRepo = { manager: { query } };
  return { service, query };
};

describe('ProductionEntryService.findPackingSocSummaries (Daily Packing Entry = Sales Intelligence)', () => {
  it('SOC-2026-05831: 1,650 / 1,500 / 5,000 GRS, keyed by item code and item id', async () => {
    const { service } = makeService();
    const bySoc = await service.findPackingSocSummaries('company-1', [SOC, 'SOC-2026-05999']);
    const stats = bySoc[SOC];
    expect(stats['SPI-FG-SPK-001'].packedGross).toBe(1650);
    expect(stats['SPI-FG-SPK-002'].packedGross).toBe(1500);
    expect(stats['SPI-FG-SPK-002'].packedCartons).toBe(150);
    expect(stats['SPI-FG-SPK-006'].packedGross).toBe(5000);
    // by item id only the rows saved under that record
    expect(stats['spk-006'].packedGross).toBe(4500);
    expect(bySoc['SOC-2026-05999']['SPI-FG-SPK-002'].packedGross).toBe(100);
  });

  it('findPackingSocSummary (one SOC) returns exactly the same numbers', async () => {
    const { service } = makeService();
    const single = await service.findPackingSocSummary('company-1', SOC);
    const multi = (await service.findPackingSocSummaries('company-1', [SOC, 'SOC-2026-05999']))[SOC];
    expect(single).toEqual(multi);
  });

  it('runs one pair of queries for many SOCs, on the same rows and filters', async () => {
    const { service, query } = makeService();
    await service.findPackingSocSummaries('company-1', [SOC, 'SOC-2026-05999', SOC, '']);
    expect(query).toHaveBeenCalledTimes(2);
    const [entriesSql, entriesParams] = query.mock.calls[0];
    expect(entriesSql).toContain("pe.is_active = true AND pe.machine_no ILIKE 'HAND-PACK%'");
    expect(entriesSql).toContain('pe.remarks ILIKE ANY($2::text[])');
    expect(entriesParams[0]).toBe('company-1');
    expect(entriesParams[1]).toEqual([`%${SOC}%`, '%SOC-2026-05999%']);
    expect(query.mock.calls[1][0]).toContain('sl.notes ILIKE ANY($2::text[])');
  });

  it('finds entries saved with batch-specific machine numbers (HAND-PACK-PKG-…), not only "HAND-PACK"', async () => {
    // Live SOC-2026-05831: all 22 entries use machine numbers like these.
    const machines = ['HAND-PACK', 'HAND-PACK-PKG-2026-0001-1796015245012', 'HAND-PACK-PKG-2026-0983-A-918866', 'HAND-PACK-NP-1795000000000'];
    const { service, query } = makeService();
    await service.findPackingSocSummaries('company-1', [SOC]);
    const entriesSql: string = query.mock.calls[0][0];
    expect(entriesSql).not.toMatch(/machine_no\s*=\s*'HAND-PACK'/);
    // The SQL pattern 'HAND-PACK%' (ILIKE, so case-insensitive) matches each of them.
    const pattern = entriesSql.match(/machine_no ILIKE '([^']+)'/)![1];
    const asRegex = new RegExp(`^${pattern.replace(/%/g, '.*')}$`, 'i');
    machines.forEach((m) => expect(m).toMatch(asRegex));
    expect('MACHINE-07').not.toMatch(asRegex);
  });

  it('returns nothing and runs no query for an empty SOC list', async () => {
    const { service, query } = makeService();
    expect(await service.findPackingSocSummaries('company-1', [])).toEqual({});
    expect(await service.findPackingSocSummary('company-1', '')).toEqual({});
    expect(query).not.toHaveBeenCalled();
  });
});

describe('ProductionEntryService.findPackingSocStyles (packing style for Sales Delivery)', () => {
  it('groups the packed batches of a SOC by Style, and the totals equal findPackingSocSummaries', async () => {
    const { service } = makeService();
    const styles = (await service.findPackingSocStyles('company-1', [SOC]))[SOC];
    const summary = (await service.findPackingSocSummaries('company-1', [SOC]))[SOC];
    for (const code of ['SPI-FG-SPK-001', 'SPI-FG-SPK-002', 'SPI-FG-SPK-006']) {
      const total = styles[code].reduce((a, s) => a + s.gross, 0);
      expect(total).toBe(summary[code].packedGross);
    }
    // SPK-002: six "Style: Plain" batch entries (1,200 GRS) + item-line / opening-stock rows with no style (300 GRS)
    expect(styles['SPI-FG-SPK-002']).toEqual([
      { style: 'Plain', cartons: 120, gross: 1200, pcs: 172800, batchNos: ['PKG-2026-0901', 'PKG-2026-0910', 'PKG-2026-0950', 'PKG-2026-0981', 'PKG-2026-0960'] },
      { style: 'Not recorded', cartons: 30, gross: 300, pcs: 43200, batchNos: ['PKG-2026-0930'] },
    ]);
  });

  it('reads multi-word styles up to the next field separator', async () => {
    const remarks = '[HAND PACKING] Batch: PKG-2026-0809 | SOC: SOC-2026-05805 | Customer: ALI SHAH AUTOS | Style: Plain White Poly Bag (Without Sticker) | Line: A | Cartons: 38 (380 Gross / 54720 PCS)';
    const query = jest.fn(async (sql: string) =>
      sql.includes('FROM stock_ledger') ? [] : [{ itemId: 'spk-004', itemCode: 'SPI-FG-SPK-004', remarks, pcs: 54720 }],
    );
    const service = Object.create(ProductionEntryService.prototype) as ProductionEntryService;
    (service as any).entryRepo = { manager: { query } };
    const styles = await service.findPackingSocStyles('company-1', ['SOC-2026-05805']);
    expect(styles['SOC-2026-05805']['SPI-FG-SPK-004']).toEqual([
      { style: 'Plain White Poly Bag (Without Sticker)', cartons: 38, gross: 380, pcs: 54720, batchNos: ['PKG-2026-0809'] },
    ]);
    expect(await service.findPackingSocStyles('company-1', [])).toEqual({});
  });
});

describe('packingSocTag (Items & FG packed / ready-to-dispatch positions)', () => {
  it('returns the bare SOC number for the item-line format and keeps SAFETY_STOCK', () => {
    expect(packingSocTag(itemLineRemark(8, 80))).toBe(SOC);
    expect(packingSocTag(batchRemark('PKG-1', 8, 80))).toBe(SOC);
    expect(packingSocTag('SOC: SAFETY_STOCK | Customer: SAFETY STOCK')).toBe('SAFETY_STOCK');
    expect(isSafetyStockPacking('SOC: SAFETY_STOCK | Customer: SAFETY STOCK')).toBe(true);
    expect(isSafetyStockPacking(itemLineRemark(8, 80))).toBe(false);
  });
});
