import { BadRequestException } from '@nestjs/common';
import {
  ProductionEntryService,
  NIPPLE_COMPLETION_REFERENCE_TYPE,
  isNippleComponentItem,
} from './production-entry.service';
import { ProductionEntry, ProductionEntryItem } from '../entities';

/**
 * Nipple-completion fix (FG-NP-001 / PE-2026-01856 incident):
 *  - completion runs in ONE locked transaction;
 *  - nipples are issued against the entry that holds the completed pieces,
 *    under their own reference type, from a real nipple store;
 *  - the edit engine never reverses or re-posts a completion-owned nipple;
 *  - reversals are never dated before what they undo; nipples never go negative.
 */

const CO = 'co-1';
const NIPPLE = { id: 'np-1', itemCode: 'FG-NP-001', name: '225X17 Front Wheel Nipple', baseUomId: 'uom-pcs', weightPerPiece: 0.0017 };
const FG = { id: 'fg-1', itemCode: 'SPI-FG-SPK-001', name: '250X17 Spoke Butted__225X17 Nipple', baseUomId: 'uom-pcs' };
const NIPPLE_STORE = 'wh-nipple';
const SPL = 'wh-spl';

function makeService() {
  const svc: any = Object.create(ProductionEntryService.prototype);
  svc.logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };
  svc.itemRepo = {
    findOne: jest.fn(async ({ where }: any) => {
      const w = Array.isArray(where) ? where : [where];
      if (w.some((x: any) => x.itemCode === 'FG-NP-001')) return NIPPLE;
      if (w.some((x: any) => x.id === 'fg-1')) return FG;
      return null;
    }),
    find: jest.fn(async () => [NIPPLE]),
  };
  svc.inventoryBalanceService = { updateBalance: jest.fn(async () => ({})), getAvailableStock: jest.fn(async () => 0) };
  svc.stockLedgerService = { create: jest.fn(async (row: any) => ({ id: `led-${svc.stockLedgerService.create.mock.calls.length}`, ...row })) };
  return svc;
}

describe('isNippleComponentItem', () => {
  it('treats nipple components as nipples, packed spoke sets and spokes as not', () => {
    expect(isNippleComponentItem({ itemCode: 'FG-NP-001', name: '225X17 Front Wheel Nipple' })).toBe(true);
    expect(isNippleComponentItem({ itemCode: 'X-1', name: 'CD-250X17 Nipple' })).toBe(true);
    expect(isNippleComponentItem({ itemCode: 'SPI-FG-SPK-001', name: '250X17 Spoke Butted__225X17 Nipple' })).toBe(false);
    expect(isNippleComponentItem({ itemCode: 'WIP-SPL-001', name: 'CD-250*17 Inner Butted' })).toBe(false);
    expect(isNippleComponentItem({ itemCode: 'INP-01', name: 'Input Coil' })).toBe(false);
  });
});

describe('resolveNippleStore', () => {
  const run = (queries: Array<any[]>, requested: string | null, strict: boolean) => {
    const svc = makeService();
    const manager: any = { query: jest.fn(async () => queries.shift() ?? []) };
    return { promise: svc.resolveNippleStore(manager, CO, NIPPLE.id, 'div-spd', requested, strict), svc, manager };
  };

  it('keeps a requested store that is a nipple store', async () => {
    await expect(run([[{ id: NIPPLE_STORE }]], NIPPLE_STORE, true).promise).resolves.toBe(NIPPLE_STORE);
  });

  it('refuses an explicitly chosen non-nipple store (strict)', async () => {
    await expect(run([[]], SPL, true).promise).rejects.toThrow(BadRequestException);
  });

  it('overrides a pre-filled non-nipple store (e.g. SPL Spoke Plating) with the nipple store', async () => {
    const { promise, svc } = run([[], [{ id: NIPPLE_STORE, same_div: true }]], SPL, false);
    await expect(promise).resolves.toBe(NIPPLE_STORE);
    expect(svc.logger.warn).toHaveBeenCalled();
  });

  it('fails clearly when there is no nipple store at all', async () => {
    await expect(run([[]], null, false).promise).rejects.toThrow(/No nipple store/);
  });
});

describe('isNippleOwnedByCompletion', () => {
  const entry = (over: any = {}) => ({
    id: 'pe-1', companyId: CO, entryDate: '2026-11-04', actualQuantity: 1000, machineNo: 'HAND-PACK-1',
    remarks: '[HAND PACKING] Batch: PKG-2026-0954', packingMode: 'FULL_SET', ...over,
  });

  it('a batch still waiting for nipples is completion-owned without a query', async () => {
    const svc = makeService();
    const manager: any = { query: jest.fn() };
    await expect(svc.isNippleOwnedByCompletion(manager, entry({ packingMode: 'WITHOUT_NIPPLE' }))).resolves.toBe(true);
    expect(manager.query).not.toHaveBeenCalled();
  });

  it('completion markers count', async () => {
    const svc = makeService();
    const manager: any = { query: jest.fn() };
    await expect(svc.isNippleOwnedByCompletion(manager, entry({ remarks: '[HAND PACKING] | Nipple Stock Deducted: 2026-11-14' }))).resolves.toBe(true);
  });

  it('otherwise the ledger decides (off-date nipple rows, completion rows, excess nipples)', async () => {
    const svc = makeService();
    const yes: any = { query: jest.fn(async () => [{ owned: true }]) };
    const no: any = { query: jest.fn(async () => [{ owned: false }]) };
    await expect(svc.isNippleOwnedByCompletion(yes, entry())).resolves.toBe(true);
    await expect(svc.isNippleOwnedByCompletion(no, entry())).resolves.toBe(false);
    expect(yes.query.mock.calls[0][1]).toEqual([CO, 'pe-1', NIPPLE_COMPLETION_REFERENCE_TYPE, 'PRODUCTION_ENTRY', '2026-11-04', 1000]);
  });

  it('machine production entries are never completion-owned', async () => {
    const svc = makeService();
    await expect(svc.isNippleOwnedByCompletion({ query: jest.fn() }, entry({ machineNo: 'ST-01', remarks: '' }))).resolves.toBe(false);
  });
});

describe('edit engine', () => {
  const ledgerRows = [
    { transaction_type: 'PRODUCTION_RECEIPT', item_id: 'fg-1', warehouse_id: 'wh-fg', uom_id: 'u', quantity: '1000', direction: 'IN', notes: '', transaction_date: '2026-11-04T00:00:00Z', item_code: FG.itemCode, item_name: FG.name },
    { transaction_type: 'PRODUCTION_CONSUMPTION', item_id: 'np-1', warehouse_id: NIPPLE_STORE, uom_id: 'u', quantity: '216000', direction: 'OUT', notes: '', transaction_date: '2026-11-14T00:00:00Z', item_code: NIPPLE.itemCode, item_name: NIPPLE.name },
    { transaction_type: 'PRODUCTION_CONSUMPTION', item_id: 'spoke-1', warehouse_id: SPL, uom_id: 'u', quantity: '1000', direction: 'OUT', notes: '', transaction_date: '2026-11-04T00:00:00Z', item_code: 'WIP-SPL-001', item_name: 'Inner Butted' },
  ];

  it('readPostedMovements drops a completion-owned entry\'s nipple rows, keeps everything else', async () => {
    const svc = makeService();
    const manager: any = { query: jest.fn(async () => ledgerRows.map((r) => ({ ...r }))) };
    const all = await svc.readPostedMovements(manager, CO, 'pe-1');
    const owned = await svc.readPostedMovements(manager, CO, 'pe-1', { skipNippleConsumption: true });
    expect(all.consumptions.get(`np-1|${NIPPLE_STORE}`)).toBe(216000);
    expect(owned.consumptions.has(`np-1|${NIPPLE_STORE}`)).toBe(false);
    expect(owned.consumptions.get(`spoke-1|${SPL}`)).toBe(1000);
    expect(owned.receipts.get('fg-1|wh-fg')).toBe(1000);
  });

  it('readPostedMovements remembers the latest posting date per item/store', async () => {
    const svc = makeService();
    const manager: any = { query: jest.fn(async () => ledgerRows.map((r) => ({ ...r }))) };
    const m = await svc.readPostedMovements(manager, CO, 'pe-1');
    expect(m.lastDates.get(`np-1|${NIPPLE_STORE}`).toISOString().slice(0, 10)).toBe('2026-11-14');
  });

  describe('reverseInventoryPostings', () => {
    const entry: any = { id: 'pe-1', companyId: CO, entryDate: '2026-11-04', machineNo: 'HAND-PACK-1', entryNumber: 'PE-2026-01856' };
    const rows = () => [
      { ...ledgerRows[1], reference_type: NIPPLE_COMPLETION_REFERENCE_TYPE, _item_code: NIPPLE.itemCode, _item_name: NIPPLE.name, quantity: '136800' },
      { ...ledgerRows[1], reference_type: 'PRODUCTION_ENTRY', _item_code: NIPPLE.itemCode, _item_name: NIPPLE.name, quantity: '79200', transaction_date: '2026-11-16T00:00:00Z' },
      { ...ledgerRows[2], reference_type: 'PRODUCTION_ENTRY', _item_code: 'WIP-SPL-001', _item_name: 'Inner Butted' },
    ];

    it('delete gives back completion nipples too, in their own reference family, dated no earlier than the postings', async () => {
      const svc = makeService();
      const manager: any = { query: jest.fn(async () => rows()) };
      await svc.reverseInventoryPostings(manager, entry, CO, 'u1', { includeNippleCompletion: true });
      expect(manager.query.mock.calls[0][1][1]).toEqual(['PRODUCTION_ENTRY', NIPPLE_COMPLETION_REFERENCE_TYPE]);
      const created = svc.stockLedgerService.create.mock.calls.map((c: any[]) => c[0]);
      const nipple = created.filter((r: any) => r.itemId === 'np-1');
      expect(nipple.map((r: any) => [r.referenceType, r.quantity])).toEqual(
        expect.arrayContaining([[NIPPLE_COMPLETION_REFERENCE_TYPE, 136800], ['PRODUCTION_ENTRY', 79200]]),
      );
      for (const r of nipple) expect(new Date(r.transactionDate) >= new Date('2026-11-14')).toBe(true);
    });

    it('edit restate of a completion-owned entry leaves nipples alone', async () => {
      const svc = makeService();
      const manager: any = { query: jest.fn(async () => rows()) };
      await svc.reverseInventoryPostings(manager, entry, CO, 'u1', { skipNippleConsumption: true });
      const created = svc.stockLedgerService.create.mock.calls.map((c: any[]) => c[0]);
      expect(created.some((r: any) => r.itemId === 'np-1')).toBe(false);
      expect(created.some((r: any) => r.itemId === 'spoke-1')).toBe(true);
    });

    it('delete of a completion-owned parent gives back at most its own pieces of nipple', async () => {
      const svc = makeService();
      const manager: any = { query: jest.fn(async () => rows()) };
      await svc.reverseInventoryPostings(manager, entry, CO, 'u1', { includeNippleCompletion: true, nippleReversalCapPcs: 11520 });
      const nippleBack = svc.stockLedgerService.create.mock.calls
        .map((c: any[]) => c[0]).filter((r: any) => r.itemId === 'np-1')
        .reduce((s: number, r: any) => s + r.quantity, 0);
      expect(nippleBack).toBe(11520);
    });
  });

  describe('applyInventoryDelta', () => {
    const entry: any = { id: 'pe-1', companyId: CO, entryDate: '2026-11-04', machineNo: 'ST-01', entryNumber: 'PE-1', inventoryReferenceId: 'x' };
    const previous = (nippleQty: number) => ({
      receipts: new Map(), scraps: new Map(), uoms: new Map(), reliable: true, seen: true,
      consumptions: new Map([[`np-1|${NIPPLE_STORE}`, nippleQty]]),
      lastDates: new Map([[`np-1|${NIPPLE_STORE}`, new Date('2026-11-16T00:00:00Z')]]),
    });
    const setup = () => {
      const svc = makeService();
      svc.buildProductionOutputs = () => [];
      svc.writeInputAuditLines = jest.fn();
      svc.resolveMovementUomId = jest.fn(async () => 'uom-pcs');
      svc.isHandPackingRef = () => false;
      return svc;
    };

    it('a reversal is dated at the latest posting it undoes, not the (earlier) entry date', async () => {
      const svc = setup();
      await svc.applyInventoryDelta({ getRepository: () => ({ update: jest.fn() }) }, CO, entry, [], 'wh-fg', null, previous(216000), { lines: [], routingCode: null }, 'u1');
      const rev = svc.stockLedgerService.create.mock.calls[0][0];
      expect(rev.transactionType).toBe('PRODUCTION_REVERSAL');
      expect(new Date(rev.transactionDate).toISOString().slice(0, 10)).toBe('2026-11-16');
    });

    it('extra nipple consumption with too little stock is refused, even on an already-posted entry', async () => {
      const svc = setup();
      svc.inventoryBalanceService.getAvailableStock = jest.fn(async () => 100);
      await expect(
        svc.applyInventoryDelta({}, CO, entry, [], 'wh-fg', null, previous(1000), {
          lines: [{ itemId: 'np-1', uomId: 'uom-pcs', warehouseId: NIPPLE_STORE, quantity: 5000 }], routingCode: null,
        }, 'u1'),
      ).rejects.toThrow(/insufficient/);
      expect(svc.stockLedgerService.create).not.toHaveBeenCalled();
    });

    it('nipple consumption is posted without the allow-negative override', async () => {
      const svc = setup();
      svc.inventoryBalanceService.getAvailableStock = jest.fn(async () => 1e9);
      await svc.applyInventoryDelta({ getRepository: () => ({ update: jest.fn() }) }, CO, entry, [], 'wh-fg', null, previous(1000), {
        lines: [{ itemId: 'np-1', uomId: 'uom-pcs', warehouseId: NIPPLE_STORE, quantity: 5000 }], routingCode: null,
      }, 'u1');
      const call = svc.inventoryBalanceService.updateBalance.mock.calls[0];
      expect(call[1]).toBe('np-1');
      expect(call[9]).toBe(false);
    });
  });
});

describe('completePendingNippleBatch', () => {
  const baseRemarks =
    '[HAND PACKING] Batch: PKG-2026-0954 | Customer: Uni-Bear | SOC: SOC-1 | Cartons: 150 (1500 Gross / 216000 PCS) | Status: WITHOUT_NIPPLE | Pending Nipple: FG-NP-001 (1500 GRS / 216000 PCS)';

  function setup(entryOver: any = {}, storeRows: any[] = [{ id: NIPPLE_STORE, same_div: true }]) {
    const svc = makeService();
    const parent: any = {
      id: 'pe-parent', companyId: CO, entryNumber: 'PE-2026-01856', entryDate: '2026-11-04', divisionId: 'div-spd',
      machineNo: 'HAND-PACK-PKG-2026-0954', itemId: 'fg-1', uomId: 'uom-pcs', actualQuantity: 216000, targetQuantity: 216000,
      packingMode: 'WITHOUT_NIPPLE', warehouseId: 'wh-fg', remarks: baseRemarks, overtimeHours: 0, ...entryOver,
    };
    const lockQb: any = { setLock: jest.fn(() => lockQb), where: jest.fn(() => lockQb), getOne: jest.fn(async () => parent) };
    let seq = 0;
    const txEntryRepo: any = {
      createQueryBuilder: jest.fn(() => lockQb),
      create: jest.fn((x: any) => ({ ...x })),
      save: jest.fn(async (x: any) => { if (!x.id) x.id = `pe-child-${++seq}`; return x; }),
      update: jest.fn(),
    };
    const updQb: any = { update: () => updQb, set: () => updQb, where: () => updQb, execute: jest.fn(), delete: () => updQb };
    const txItemRepo: any = { createQueryBuilder: jest.fn(() => updQb), create: jest.fn((x: any) => x), save: jest.fn(async (x: any) => x) };
    const queries: string[] = [];
    const manager: any = {
      getRepository: (e: any) => (e === ProductionEntry ? txEntryRepo : e === ProductionEntryItem ? txItemRepo : null),
      query: jest.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM warehouses w') && sql.includes('w.id = $3')) return storeRows.slice(0, 1).map((r) => ({ id: r.id }));
        if (sql.includes('FROM warehouses w')) return storeRows;
        if (sql.includes('net_pcs')) return [{ net_pcs: 0 }];
        if (sql.includes('SUM(CASE WHEN direction')) return [];
        return [];
      }),
    };
    svc.entryRepo = { manager: { transaction: jest.fn(async (cb: any) => cb(manager)) }, query: jest.fn(async () => []) };
    svc.generateEntryNumber = jest.fn(async () => 'PE-2026-09999');
    return { svc, parent, lockQb, manager, txEntryRepo };
  }

  const nippleRows = (svc: any) =>
    svc.stockLedgerService.create.mock.calls.map((c: any[]) => c[0]).filter((r: any) => r.itemId === NIPPLE.id);

  it('runs in one transaction with the batch row locked', async () => {
    const { svc, lockQb } = setup();
    await svc.completePendingNippleBatch('pe-parent', {}, CO, 'u1');
    expect(svc.entryRepo.manager.transaction).toHaveBeenCalledTimes(1);
    expect(lockQb.setLock).toHaveBeenCalledWith('pessimistic_write');
    for (const call of svc.stockLedgerService.create.mock.calls) expect(call[1]).toBeDefined();
    for (const call of svc.inventoryBalanceService.updateBalance.mock.calls) expect(call[8]).toBeDefined();
  });

  it('partial completion: nipples are issued against the NEW split-off entry, under the completion reference type', async () => {
    const { svc } = setup();
    const res = await svc.completePendingNippleBatch('pe-parent', { completedCartons: 95 }, CO, 'u1');
    const rows = nippleRows(svc);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({
      referenceId: res.completedEntryId, referenceType: NIPPLE_COMPLETION_REFERENCE_TYPE, warehouseId: NIPPLE_STORE, quantity: 136800,
    }));
    expect(rows[0].referenceId).not.toBe('pe-parent');
  });

  it('full completion: nipples are issued against the entry itself', async () => {
    const { svc } = setup();
    await svc.completePendingNippleBatch('pe-parent', {}, CO, 'u1');
    const rows = nippleRows(svc);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({ referenceId: 'pe-parent', referenceType: NIPPLE_COMPLETION_REFERENCE_TYPE, quantity: 216000 }));
  });

  it('a second (double-click) request finds the batch completed and changes nothing', async () => {
    const { svc } = setup({ packingMode: 'FULL_SET', remarks: baseRemarks.replace('Status: WITHOUT_NIPPLE', 'Status: COMPLETED') });
    await expect(svc.completePendingNippleBatch('pe-parent', {}, CO, 'u1')).rejects.toThrow(/already completed/);
    expect(svc.stockLedgerService.create).not.toHaveBeenCalled();
  });

  it('an explicitly chosen non-nipple store is refused', async () => {
    const { svc } = setup({}, []);
    await expect(svc.completePendingNippleBatch('pe-parent', { warehouseId: SPL }, CO, 'u1')).rejects.toThrow(BadRequestException);
    expect(svc.stockLedgerService.create).not.toHaveBeenCalled();
  });

  it('an unknown nipple item stops the completion instead of skipping the deduction', async () => {
    const { svc } = setup({ remarks: baseRemarks.replace(/FG-NP-001/g, 'FG-NP-404') });
    await expect(svc.completePendingNippleBatch('pe-parent', {}, CO, 'u1')).rejects.toThrow(/FG-NP-404 was not found/);
  });
});
