import { ForbiddenException } from '@nestjs/common';
import { ProductionEntryService, NIPPLE_COMPLETION_REFERENCE_TYPE } from './production-entry.service';

/**
 * Daily Packing Entry — edit-mode stock and division isolation.
 *
 * The scenario the packing team hit: 54 cartons of spokes in store, an entry
 * saves 50 (store now shows 4), then the same entry is edited to 53. Only the
 * 3 extra cartons may be checked against the 4 left — never all 53.
 */

const CO = 'co-1';
const SPOKE = 'spoke-1';
const SPOKE_STORE = 'wh-spl';
const DIV_SPD = 'div-spd';
const DIV_CCD = 'div-ccd';

function makeService() {
  const svc: any = Object.create(ProductionEntryService.prototype);
  svc.logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };
  svc.itemRepo = { findOne: jest.fn(async () => ({ id: SPOKE, baseUom: { code: 'CTN' } })), find: jest.fn(async () => []) };
  svc.inventoryBalanceService = { updateBalance: jest.fn(async () => ({})), getAvailableStock: jest.fn(async () => 0) };
  svc.stockLedgerService = { create: jest.fn(async (row: any) => ({ id: 'led-1', ...row })) };
  return svc;
}

describe('packing edit: an entry\'s own consumption is not re-checked (54 / 50 / 53)', () => {
  const entry: any = { id: 'pe-1', companyId: CO, entryDate: '2026-11-20', machineNo: 'HAND-PACK-PKG-1', entryNumber: 'PE-1', inventoryReferenceId: 'x' };
  // The entry already took 50 cartons of spokes out of the store.
  const previous = () => ({
    receipts: new Map(), scraps: new Map(), uoms: new Map(), reliable: true, seen: true,
    consumptions: new Map([[`${SPOKE}|${SPOKE_STORE}`, 50]]),
    lastDates: new Map([[`${SPOKE}|${SPOKE_STORE}`, new Date('2026-11-20T00:00:00Z')]]),
  });
  const plan = (qty: number) => ({ lines: [{ itemId: SPOKE, uomId: 'uom-ctn', warehouseId: SPOKE_STORE, quantity: qty }], routingCode: null });
  const setup = (available: number) => {
    const svc = makeService();
    svc.buildProductionOutputs = () => [];
    svc.writeInputAuditLines = jest.fn();
    svc.resolveMovementUomId = jest.fn(async () => 'uom-ctn');
    svc.isHandPackingRef = () => true;
    svc.inventoryBalanceService.getAvailableStock = jest.fn(async () => available);
    return svc;
  };
  const manager: any = { getRepository: () => ({ update: jest.fn() }) };

  it('50 → 53 with 4 left: saves, and issues only the 3 extra cartons', async () => {
    const svc = setup(4);
    await svc.applyInventoryDelta(manager, CO, entry, [], 'wh-fg', null, previous(), plan(53), 'u1');
    const row = svc.stockLedgerService.create.mock.calls[0][0];
    expect(row.transactionType).toBe('PRODUCTION_CONSUMPTION');
    expect(row.quantity).toBe(3);
    expect(svc.inventoryBalanceService.updateBalance.mock.calls[0][6]).toBe(3);
  });

  it('50 → 54 with 4 left uses exactly the whole store (4 + 50 = 54)', async () => {
    const svc = setup(4);
    await svc.applyInventoryDelta(manager, CO, entry, [], 'wh-fg', null, previous(), plan(54), 'u1');
    expect(svc.stockLedgerService.create.mock.calls[0][0].quantity).toBe(4);
  });

  it('50 → 55 with 4 left is refused — spokes are no longer let through on posted entries', async () => {
    const svc = setup(4);
    await expect(svc.applyInventoryDelta({}, CO, entry, [], 'wh-fg', null, previous(), plan(55), 'u1'))
      .rejects.toThrow(/insufficient.*Required: 5.*Available: 4/);
    expect(svc.stockLedgerService.create).not.toHaveBeenCalled();
    expect(svc.logger.warn).not.toHaveBeenCalled();
  });

  it('50 → 40 returns 10 cartons to the store without any stock check', async () => {
    const svc = setup(0);
    await svc.applyInventoryDelta(manager, CO, entry, [], 'wh-fg', null, previous(), plan(40), 'u1');
    const row = svc.stockLedgerService.create.mock.calls[0][0];
    expect(row.transactionType).toBe('PRODUCTION_REVERSAL');
    expect(row.quantity).toBe(10);
  });

  it('PKG-2026-1005 shape: 28 → 31 cartons with 2,222 PCS left (< 22,320 needed) issues only the 2,160 extra', async () => {
    // 28 CTN × 5 GRS × 144 = 20,160 PCS already taken; 31 CTN needs 22,320.
    const svc = setup(2222);
    const prev = {
      receipts: new Map(), scraps: new Map(), uoms: new Map(), reliable: true, seen: true,
      consumptions: new Map([[`${SPOKE}|${SPOKE_STORE}`, 20160]]),
      lastDates: new Map([[`${SPOKE}|${SPOKE_STORE}`, new Date('2026-11-27T00:00:00Z')]]),
    };
    await svc.applyInventoryDelta(manager, CO, entry, [], 'wh-fg', null, prev, plan(22320), 'u1');
    const row = svc.stockLedgerService.create.mock.calls[0][0];
    expect(row.transactionType).toBe('PRODUCTION_CONSUMPTION');
    expect(row.quantity).toBe(2160);
    expect(svc.stockLedgerService.create).toHaveBeenCalledTimes(1); // never re-deducts the original 20,160
  });

  it('spoke consumption is posted without the allow-negative override', async () => {
    const svc = setup(1e9);
    await svc.applyInventoryDelta(manager, CO, entry, [], 'wh-fg', null, previous(), plan(53), 'u1');
    expect(svc.inventoryBalanceService.updateBalance.mock.calls[0][9]).toBe(false);
  });
});

describe('findPostedConsumption (edit-mode add-back)', () => {
  const setup = (entry: any, rows: any[], owned = false) => {
    const svc = makeService();
    const manager: any = { query: jest.fn(async () => rows) };
    svc.entryRepo = { findOne: jest.fn(async () => entry), manager };
    svc.isNippleOwnedByCompletion = jest.fn(async () => owned);
    return { svc, manager };
  };
  const entry = { id: 'pe-1', companyId: CO, entryNumber: 'PE-1', divisionId: DIV_SPD, isActive: true };

  it('returns what the entry still holds per item and store', async () => {
    const { svc, manager } = setup(entry, [
      { itemId: SPOKE, warehouseId: SPOKE_STORE, referenceType: 'PRODUCTION_ENTRY', itemCode: 'WIP-SPL-001', itemName: 'Inner Butted', quantity: 50 },
      { itemId: 'fg-1', warehouseId: 'wh-fg', referenceType: 'PRODUCTION_ENTRY', itemCode: 'SPI-FG-SPK-001', itemName: 'Spoke set', quantity: -1000 },
    ]);
    const res = await svc.findPostedConsumption('pe-1', CO, [DIV_SPD]);
    expect(res.consumption).toEqual([
      expect.objectContaining({ itemId: SPOKE, warehouseId: SPOKE_STORE, quantity: 50, managedByCompletion: false }),
    ]);
    expect(manager.query.mock.calls[0][1]).toEqual([CO, 'pe-1', 'PRODUCTION_ENTRY', NIPPLE_COMPLETION_REFERENCE_TYPE]);
  });

  it('flags nipples that belong to the Complete Nipple flow', async () => {
    const { svc } = setup(entry, [
      { itemId: 'np-1', warehouseId: 'wh-np', referenceType: NIPPLE_COMPLETION_REFERENCE_TYPE, itemCode: 'FG-NP-001', itemName: 'Nipple', quantity: 7200 },
      { itemId: 'np-2', warehouseId: 'wh-np', referenceType: 'PRODUCTION_ENTRY', itemCode: 'FG-NP-002', itemName: 'Nipple', quantity: 100 },
    ], true);
    const res = await svc.findPostedConsumption('pe-1', CO, undefined);
    expect(res.nippleManagedByCompletion).toBe(true);
    expect(res.consumption.every((r: any) => r.managedByCompletion)).toBe(true);
  });

  it('refuses an entry of another division', async () => {
    const { svc } = setup({ ...entry, divisionId: DIV_CCD }, []);
    await expect(svc.findPostedConsumption('pe-1', CO, [DIV_SPD])).rejects.toThrow(ForbiddenException);
  });
});

describe('findPackingSocSummary', () => {
  it('sums cartons per FG item, leaves out the entry being edited and stays in the caller\'s divisions', async () => {
    const svc = makeService();
    const query = jest.fn()
      .mockResolvedValueOnce([
        { itemId: 'fg-1', itemCode: 'SPI-FG-SPK-001', remarks: 'SOC: SOC-9 | Cartons: 20 (200 Gross / 28800 PCS)', pcs: 28800 },
        { itemId: 'fg-1', itemCode: 'SPI-FG-SPK-001', remarks: 'SOC: SOC-9 | Cartons: 5 (50 Gross)', pcs: 7200 },
      ])
      .mockResolvedValueOnce([{ itemId: 'fg-1', itemCode: 'SPI-FG-SPK-001', remarks: 'SOC: SOC-9 [10 CTN / 100 GRS]', pcs: 14400 }]);
    svc.entryRepo = { manager: { query } };
    const stats = await svc.findPackingSocSummary(CO, ' SOC-9 ', { allowedDivisionIds: [DIV_SPD], excludeEntryId: 'pe-edit' });
    expect(stats['fg-1']).toEqual({ packedCartons: 35, packedGross: 350, packedPcs: 50400 });
    expect(stats['SPI-FG-SPK-001'].packedCartons).toBe(35);
    expect(query.mock.calls[0][1]).toEqual([CO, ['%SOC-9%'], [DIV_SPD], 'pe-edit']);
    expect(query.mock.calls[0][0]).toContain('pe.remarks ILIKE ANY($2::text[])');
    expect(query.mock.calls[0][0]).toMatch(/pe\.id <> \$4/);
    expect(query.mock.calls[1][0]).toMatch(/i\.division_id = ANY/);
  });

  it('an empty SOC asks nothing', async () => {
    const svc = makeService();
    svc.entryRepo = { manager: { query: jest.fn() } };
    await expect(svc.findPackingSocSummary(CO, '  ')).resolves.toEqual({});
    expect(svc.entryRepo.manager.query).not.toHaveBeenCalled();
  });
});

describe('findPackingActivityLedger division isolation', () => {
  it('filters by the batch\'s division, the visible entries and the date window', async () => {
    const svc = makeService();
    const query = jest.fn(async () => []);
    svc.entryRepo = { manager: { query } };
    await svc.findPackingActivityLedger(CO, 100, {
      allowedDivisionIds: [DIV_SPD], divisionId: DIV_SPD, entryIds: ['pe-1'], dateFrom: '2026-11-01', dateTo: '2026-11-30',
    });
    const [sql, params] = (query.mock.calls[0] as any[]);
    expect(sql).toMatch(/COALESCE\(pe\.division_id, src\.division_id\) = ANY\(\$3::uuid\[\]\)/);
    expect(sql).toMatch(/production_entry_id = ANY\(\$5::uuid\[\]\)/);
    expect(params).toEqual([CO, 100, [DIV_SPD], DIV_SPD, ['pe-1'], '2026-11-01', '2026-11-30']);
  });

  it('an unrestricted caller still gets every division', async () => {
    const svc = makeService();
    const query = jest.fn(async () => []);
    svc.entryRepo = { manager: { query } };
    await svc.findPackingActivityLedger(CO, 50);
    const [sql, params] = (query.mock.calls[0] as any[]);
    expect(sql).not.toMatch(/division_id/);
    expect(params).toEqual([CO, 50]);
  });
});

describe('completePendingNippleBatch division isolation', () => {
  it('refuses a batch of another division before touching stock', async () => {
    const svc = makeService();
    const batch = { id: 'pe-1', companyId: CO, divisionId: DIV_CCD, packingMode: 'WITHOUT_NIPPLE', remarks: '' };
    const qb: any = { setLock: () => qb, where: () => qb, getOne: async () => batch };
    const manager: any = { getRepository: () => ({ createQueryBuilder: () => qb }) };
    svc.entryRepo = { manager: { transaction: (fn: any) => fn(manager) } };
    await expect(svc.completePendingNippleBatch('pe-1', {}, CO, 'u1', [DIV_SPD])).rejects.toThrow(ForbiddenException);
    expect(svc.inventoryBalanceService.updateBalance).not.toHaveBeenCalled();
  });
});
