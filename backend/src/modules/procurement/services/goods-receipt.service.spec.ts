import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { GoodsReceiptService } from './goods-receipt.service';
import { GoodsReceipt, GoodsReceiptLine, PurchaseOrder, PurchaseOrderLine } from '../entities';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { Warehouse } from '../../organization/entities/warehouse.entity';

const cloneReceipt = (r: any) => ({
  ...r,
  lines: (r.lines || []).map((l: any) => ({ ...l, poLine: l.poLine ? { ...l.poLine } : undefined })),
});

describe('GoodsReceiptService (post → inventory + PO tracking)', () => {
  let service: GoodsReceiptService;
  let repo: any;
  let lineRepo: any;
  let poRepo: any;
  let poLineRepo: any;
  let stockLedgerService: any;
  let balanceService: any;
  let managerStub: any;
  let receiptRepoInManager: any;
  let receiptLineRepoInManager: any;
  let warehouseRepoInManager: any;
  let poRepoInManager: any;
  let poLineRepoInManager: any;

  const COMPANY = 'company-1';
  const OTHER_COMPANY = 'company-2';
  const RECEIPT = 'receipt-1';
  const PO = 'po-1';
  const PO_LINE = 'po-line-1';
  const ITEM = 'item-1';
  const UOM = 'uom-1';
  const WH = 'wh-1';

  const lineFixture = (over: any = {}) => ({
    id: 'line-1',
    receiptId: RECEIPT,
    poLineId: PO_LINE,
    itemId: ITEM,
    uomId: UOM,
    locationId: null,
    batchId: null,
    quantityAccepted: 50,
    quantityRejected: 0,
    unitPrice: 10,
    poLine: { id: PO_LINE, poId: PO, quantity: 100, receivedQuantity: 0 },
    ...over,
  });

  const receiptFixture: any = {
    id: RECEIPT,
    companyId: COMPANY,
    receiptCode: 'GRN-001',
    poId: PO,
    grnNumber: 'GRN-001',
    warehouseId: WH,
    receiptDate: new Date('2026-01-10'),
    status: 'ACCEPTED',
    postedAt: null,
    postedBy: null,
    lines: [lineFixture()],
  };

  // post() re-reads the receipt inside the transaction with a locked findOne
  // (no join: Postgres refuses FOR UPDATE on an outer join) and then loads its
  // lines separately. Point both at `receipt`.
  function mockLockedReceipt(receipt: any) {
    receiptRepoInManager.findOne = jest.fn(() => Promise.resolve(cloneReceipt(receipt)));
    receiptLineRepoInManager.find = jest.fn(() => Promise.resolve(cloneReceipt(receipt).lines));
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    stockLedgerService = { create: jest.fn().mockResolvedValue({ id: 'ledger-1' }) };
    balanceService = { updateBalance: jest.fn().mockResolvedValue({}) };

    lineRepo = { create: jest.fn(), save: jest.fn(), find: jest.fn().mockResolvedValue([]) };

    poLineRepoInManager = {
      find: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    };
    poRepoInManager = {
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
    };
    receiptRepoInManager = {
      update: jest.fn().mockResolvedValue({}),
    };
    receiptLineRepoInManager = {};
    mockLockedReceipt(receiptFixture);
    warehouseRepoInManager = {
      findOne: jest.fn().mockResolvedValue({ id: WH, companyId: COMPANY, warehouseCode: 'WH-1', status: 'ACTIVE' }),
    };

    managerStub = {
      // post() also updates the linked material request's delivery date with raw SQL.
      query: jest.fn().mockResolvedValue([]),
      getRepository: jest.fn().mockImplementation((entity: any) => {
        if (entity === PurchaseOrderLine) return poLineRepoInManager;
        if (entity === PurchaseOrder) return poRepoInManager;
        if (entity === GoodsReceipt) return receiptRepoInManager;
        if (entity === GoodsReceiptLine) return receiptLineRepoInManager;
        if (entity === Warehouse) return warehouseRepoInManager;
        return {};
      }),
    };

    repo = {
      create: jest.fn(),
      save: jest.fn().mockImplementation((r) => Promise.resolve(r)),
      findOne: jest.fn().mockImplementation(() => Promise.resolve(cloneReceipt(receiptFixture))),
      manager: { transaction: jest.fn(async (cb: any) => cb(managerStub)) },
    };

    poRepo = { findOne: jest.fn(), save: jest.fn(), update: jest.fn() };
    poLineRepo = {
      find: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      save: jest.fn(),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        GoodsReceiptService,
        { provide: getRepositoryToken(GoodsReceipt), useValue: repo },
        { provide: getRepositoryToken(GoodsReceiptLine), useValue: lineRepo },
        { provide: getRepositoryToken(PurchaseOrder), useValue: poRepo },
        { provide: getRepositoryToken(PurchaseOrderLine), useValue: poLineRepo },
        { provide: StockLedgerService, useValue: stockLedgerService },
        { provide: InventoryBalanceService, useValue: balanceService },
      ],
    }).compile();

    service = moduleRef.get(GoodsReceiptService);
  });

  // TEST 1 + 2 + 3 — successful post creates the inventory receipt, writes the
  // ledger quantity, and updates the balance.
  it('TEST 1/2/3 — posts accepted quantities to stock ledger and inventory balance', async () => {
    poLineRepoInManager.find.mockResolvedValue([{ id: PO_LINE, poId: PO, quantity: 100, receivedQuantity: 0 }]);
    poRepoInManager.findOne.mockResolvedValue({ id: PO, status: 'APPROVED' });

    await service.post(RECEIPT, 'user-1', COMPANY);

    expect(repo.manager.transaction).toHaveBeenCalled();
    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: COMPANY,
        transactionType: 'RECEIPT',
        itemId: ITEM,
        warehouseId: WH,
        quantity: 50,
        uomId: UOM,
        direction: 'IN',
        referenceType: 'GOODS_RECEIPT',
        referenceId: RECEIPT,
        referenceNumber: 'GRN-001',
      }),
      managerStub,
    );
    expect(balanceService.updateBalance).toHaveBeenCalledWith(
      COMPANY, ITEM, WH, null, null, UOM, 50, 'IN', managerStub,
    );
    // The GRN header is flipped to POSTED inside the transaction (audit fields
    // written via the manager-scoped repo), not as a post-commit save.
    expect(receiptRepoInManager.update).toHaveBeenCalledWith(
      RECEIPT,
      expect.objectContaining({ status: 'POSTED', postedBy: 'user-1', postedAt: expect.any(Date) }),
    );
  });

  it('accumulates received quantity on the purchase order line', async () => {
    poLineRepoInManager.find
      .mockResolvedValueOnce([{ id: PO_LINE, poId: PO, quantity: 100, receivedQuantity: 0 }])
      .mockResolvedValueOnce([{ id: PO_LINE, poId: PO, quantity: 100, receivedQuantity: 50 }]);
    poRepoInManager.findOne.mockResolvedValue({ id: PO, status: 'APPROVED' });

    await service.post(RECEIPT, 'user-1');

    expect(poLineRepoInManager.update).toHaveBeenCalledWith(PO_LINE, { receivedQuantity: 50 });
  });

  it('marks the PO as FULLY_RECEIVED once every line is received in full', async () => {
    poLineRepoInManager.find
      .mockResolvedValueOnce([{ id: PO_LINE, poId: PO, quantity: 50, receivedQuantity: 0 }])
      .mockResolvedValueOnce([{ id: PO_LINE, poId: PO, quantity: 50, receivedQuantity: 50 }]);
    poRepoInManager.findOne.mockResolvedValue({ id: PO, status: 'APPROVED', receivedAmount: 0 });

    await service.post(RECEIPT);

    expect(poRepoInManager.update).toHaveBeenCalledWith(PO, expect.objectContaining({ status: 'FULLY_RECEIVED' }));
  });

  it('accumulates the received VALUE on the PO from the accepted quantity', async () => {
    poLineRepoInManager.find
      .mockResolvedValueOnce([{ id: PO_LINE, poId: PO, quantity: 100, receivedQuantity: 0, unitPrice: 20 }])
      .mockResolvedValueOnce([{ id: PO_LINE, poId: PO, quantity: 100, receivedQuantity: 50, unitPrice: 20 }]);
    poRepoInManager.findOne.mockResolvedValue({ id: PO, status: 'APPROVED', receivedAmount: 0 });

    await service.post(RECEIPT);

    expect(poRepoInManager.update).toHaveBeenCalledWith(PO, expect.objectContaining({ receivedAmount: 1000 }));
  });

  it('marks the PO as PARTIALLY_RECEIVED when only some lines are received', async () => {
    poLineRepoInManager.find
      .mockResolvedValueOnce([{ id: PO_LINE, poId: PO, quantity: 100, receivedQuantity: 0 }])
      .mockResolvedValueOnce([{ id: PO_LINE, poId: PO, quantity: 100, receivedQuantity: 50 }]);
    poRepoInManager.findOne.mockResolvedValue({ id: PO, status: 'APPROVED' });

    await service.post(RECEIPT);

    expect(poRepoInManager.update).toHaveBeenCalledWith(PO, expect.objectContaining({ status: 'PARTIALLY_RECEIVED' }));
  });

  // TEST 4 + 7 — double/is-already-posted rejection: a second post must not
  // create a second inventory movement.
  it('TEST 4/7 — rejects a second post of an already-posted GRN (no double inventory)', async () => {
    // Inside the transaction the locked re-read already carries posted state.
    mockLockedReceipt({ ...receiptFixture, status: 'POSTED', postedAt: new Date(), postedBy: 'user-1' });

    await expect(service.post(RECEIPT, 'user-1', COMPANY)).rejects.toBeInstanceOf(BadRequestException);
    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(balanceService.updateBalance).not.toHaveBeenCalled();
    expect(receiptRepoInManager.update).not.toHaveBeenCalled();
  });

  // TEST 4b — even a second post BEFORE the header flip still cannot double-post
  // because the guard re-checks inside the same write-locked transaction.
  it('TEST 4b — second post attempt is rejected once the receipt already shows posted state', async () => {
    await service.post(RECEIPT, 'user-1', COMPANY);
    // Simulate the second physical call observing the posted header.
    mockLockedReceipt({ ...receiptFixture, status: 'POSTED', postedAt: new Date(), postedBy: 'user-1' });

    await expect(service.post(RECEIPT, 'user-1', COMPANY)).rejects.toBeInstanceOf(BadRequestException);
    // Only one ledger call happened (from the first post).
    expect(stockLedgerService.create).toHaveBeenCalledTimes(1);
  });

  // TEST 5 — multi-line GRN: every line posts exactly once with its own item/qty.
  it('TEST 5 — multi-line GRN posts every line exactly once to inventory', async () => {
    const multi: any = {
      ...receiptFixture,
      lines: [
        lineFixture({ id: 'l1', itemId: 'item-A', quantityAccepted: 100, poLine: { id: 'p1', poId: PO, quantity: 1000, receivedQuantity: 0 } }),
        lineFixture({ id: 'l2', itemId: 'item-B', quantityAccepted: 50, poLine: { id: 'p2', poId: PO, quantity: 1000, receivedQuantity: 0 } }),
        lineFixture({ id: 'l3', itemId: 'item-C', quantityAccepted: 25, poLine: { id: 'p3', poId: PO, quantity: 1000, receivedQuantity: 0 } }),
      ],
    };
    repo.findOne.mockResolvedValue(cloneReceipt(multi));
    mockLockedReceipt(multi);
    poLineRepoInManager.find.mockResolvedValue([
      { id: 'p1', poId: PO, quantity: 1000, receivedQuantity: 0, unitPrice: 1 },
      { id: 'p2', poId: PO, quantity: 1000, receivedQuantity: 0, unitPrice: 1 },
      { id: 'p3', poId: PO, quantity: 1000, receivedQuantity: 0, unitPrice: 1 },
    ]);
    poRepoInManager.findOne.mockResolvedValue({ id: PO, status: 'APPROVED', receivedAmount: 0 });

    await service.post(RECEIPT, 'user-1', COMPANY);

    expect(stockLedgerService.create).toHaveBeenCalledTimes(3);
    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: 'item-A', quantity: 100, warehouseId: WH }), managerStub);
    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: 'item-B', quantity: 50, warehouseId: WH }), managerStub);
    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: 'item-C', quantity: 25, warehouseId: WH }), managerStub);
    expect(balanceService.updateBalance).toHaveBeenCalledTimes(3);
    // Reference linkage traced back to the same GRN.
    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({ referenceType: 'GOODS_RECEIPT', referenceId: RECEIPT }), managerStub);
  });

  // TEST 6 — draft GRN must not affect inventory.
  it('TEST 6 — DRAFT GRN is rejected and never touches inventory', async () => {
    repo.findOne.mockResolvedValue({ ...receiptFixture, status: 'DRAFT' });
    await expect(service.post(RECEIPT)).rejects.toBeInstanceOf(BadRequestException);
    expect(poLineRepoInManager.find).not.toHaveBeenCalled();
    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(balanceService.updateBalance).not.toHaveBeenCalled();
  });

  // TEST 8 — atomic rollback: if inventory posting fails, the error propagates
  // and no GRN status/PO update is committed (transaction rolls back).
  it('TEST 8 — inventory posting failure rolls back atomically (no GRN POSTED, no partial ledger)', async () => {
    // The transaction callback throws when the ledger write fails; nothing else
    // is applied because the shared manager.transaction mock does not commit.
    stockLedgerService.create.mockRejectedValueOnce(new Error('ledger insert failed'));

    await expect(service.post(RECEIPT, 'user-1', COMPANY)).rejects.toThrow('ledger insert failed');
    expect(receiptRepoInManager.update).not.toHaveBeenCalled();
    expect(poRepoInManager.update).not.toHaveBeenCalled();
  });

  // TEST 9 — wrong-company / organisation isolation.
  it('TEST 9 — posting a receipt of another company is forbidden', async () => {
    await expect(service.post(RECEIPT, 'user-1', OTHER_COMPANY)).rejects.toBeInstanceOf(ForbiddenException);
    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(receiptRepoInManager.update).not.toHaveBeenCalled();
  });

  // TEST 10 — warehouse validation: missing / not-in-company / inactive.
  it('TEST 10a — missing warehouse on the GRN is rejected', async () => {
    repo.findOne.mockResolvedValue(cloneReceipt({ ...receiptFixture, warehouseId: null }));
    mockLockedReceipt({ ...receiptFixture, warehouseId: null });
    await expect(service.post(RECEIPT, 'user-1', COMPANY)).rejects.toBeInstanceOf(BadRequestException);
    expect(stockLedgerService.create).not.toHaveBeenCalled();
  });

  it('TEST 10b — warehouse not found in the company is rejected', async () => {
    warehouseRepoInManager.findOne.mockResolvedValue(null);
    await expect(service.post(RECEIPT, 'user-1', COMPANY)).rejects.toBeInstanceOf(BadRequestException);
    expect(stockLedgerService.create).not.toHaveBeenCalled();
  });

  it('TEST 10c — inactive warehouse is rejected', async () => {
    warehouseRepoInManager.findOne.mockResolvedValue({ id: WH, companyId: COMPANY, warehouseCode: 'WH-1', status: 'INACTIVE' });
    await expect(service.post(RECEIPT, 'user-1', COMPANY)).rejects.toBeInstanceOf(BadRequestException);
    expect(stockLedgerService.create).not.toHaveBeenCalled();
  });

  // TEST 11 — GRN stock is posted as transaction type RECEIPT (changed from
  // GOODS_RECEIPT in "Raw Material Receiving"); referenceType stays
  // GOODS_RECEIPT so the row still traces back to the GRN (TEST 12).
  it('TEST 11 — posts GRN stock with the RECEIPT transaction type', async () => {
    poLineRepoInManager.find.mockResolvedValue([]);
    await service.post(RECEIPT, 'user-1', COMPANY);
    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({ transactionType: 'RECEIPT', direction: 'IN' }), managerStub);
  });

  // TEST 12 — reference linkage to the source GRN.
  it('TEST 12 — ledger entry is traceable back to the GRN (referenceType/id/number)', async () => {
    poLineRepoInManager.find.mockResolvedValue([]);
    await service.post(RECEIPT, 'user-1', COMPANY);
    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        referenceType: 'GOODS_RECEIPT',
        referenceId: RECEIPT,
        referenceNumber: 'GRN-001',
      }),
      managerStub,
    );
  });

  // Atomicity of the header status: the POSTED flip must happen inside the
  // transaction (receiptRepoInManager.update), never as a post-commit save.
  it('atomicity — GRN header POSTED status is written inside the transaction', async () => {
    poLineRepoInManager.find.mockResolvedValue([]);
    await service.post(RECEIPT, 'user-1', COMPANY);
    expect(receiptRepoInManager.update).toHaveBeenCalledWith(
      RECEIPT,
      expect.objectContaining({ status: 'POSTED', postedBy: 'user-1', postedAt: expect.any(Date) }),
    );
  });

  it('rejects posting receipts not in ACCEPTED/PARTIALLY_ACCEPTED status', async () => {
    repo.findOne.mockResolvedValue({ ...receiptFixture, status: 'DRAFT' });
    await expect(service.post(RECEIPT)).rejects.toBeInstanceOf(BadRequestException);
    expect(stockLedgerService.create).not.toHaveBeenCalled();
  });

  // ---------------------------------------------------------------------------
  // Phase 1 - C6: unapproved POs cannot receive goods (Super Administrator override)
  // ---------------------------------------------------------------------------
  describe('C6 - receiving against unapproved purchase orders', () => {
    beforeEach(() => {
      poLineRepoInManager.find.mockResolvedValue([{ id: PO_LINE, poId: PO, quantity: 100, receivedQuantity: 0, unitPrice: 10 }]);
    });

    it('blocks posting a GRN against a DRAFT purchase order', async () => {
      poRepoInManager.findOne.mockResolvedValue({ id: PO, poCode: 'PO-1', status: 'DRAFT' });
      await expect(service.post(RECEIPT, 'user-1', COMPANY)).rejects.toThrow(/not approved/);
      expect(stockLedgerService.create).not.toHaveBeenCalled();
    });

    it('blocks a plain Administrator too - the override is Super Administrator only', async () => {
      poRepoInManager.findOne.mockResolvedValue({ id: PO, poCode: 'PO-1', status: 'SUBMITTED' });
      await expect(
        service.post(RECEIPT, 'user-1', COMPANY, { isAdmin: true, isSuperAdmin: false }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('lets a Super Administrator override and writes an activity_logs entry', async () => {
      poRepoInManager.findOne.mockResolvedValue({ id: PO, poCode: 'PO-1', status: 'DRAFT' });
      await service.post(RECEIPT, 'user-1', COMPANY, { isAdmin: true, isSuperAdmin: true, actor: { userId: null } });
      expect(stockLedgerService.create).toHaveBeenCalled();
      const auditCall = managerStub.query.mock.calls.find(([sql]: any[]) => String(sql).includes('INSERT INTO activity_logs'));
      expect(auditCall).toBeDefined();
      expect(auditCall[1][2]).toBe('SUPER_ADMIN_OVERRIDE_RECEIVE');
    });

    it('never receives against a CANCELLED purchase order, even for a Super Administrator', async () => {
      poRepoInManager.findOne.mockResolvedValue({ id: PO, poCode: 'PO-1', status: 'CANCELLED' });
      await expect(
        service.post(RECEIPT, 'user-1', COMPANY, { isAdmin: true, isSuperAdmin: true }),
      ).rejects.toThrow(/cancelled/);
    });
  });

  // ---------------------------------------------------------------------------
  // Phase 1 - C3 / C10: editing a POSTED goods receipt
  // ---------------------------------------------------------------------------
  describe('C3 / C10 - editing a posted goods receipt', () => {
    const postedReceipt = () => ({
      ...cloneReceipt(receiptFixture),
      status: 'POSTED',
      supplierId: 'sup-1',
      lines: [lineFixture({ quantityReceived: 50, quantityAccepted: 50 })],
    });
    let autoPostingStub: any;

    beforeEach(() => {
      repo.findOne.mockImplementation(async () => postedReceipt());
      receiptRepoInManager.findOne = jest.fn(async () => postedReceipt());
      receiptLineRepoInManager.find = jest.fn(async () => [lineFixture({ quantityReceived: 50, quantityAccepted: 50 })]);
      receiptLineRepoInManager.save = jest.fn(async (l: any) => l);
      poLineRepoInManager.find.mockResolvedValue([
        { id: PO_LINE, poId: PO, itemId: ITEM, quantity: 100, receivedQuantity: 50, unitPrice: 10 },
      ]);
      poRepoInManager.findOne.mockResolvedValue({ id: PO, status: 'PARTIALLY_RECEIVED', receivedAmount: 500, approvedAt: new Date() });
      managerStub.query.mockImplementation(async (sql: string) =>
        String(sql).includes('FROM finance_journals') ? [{ found: 1 }] : [],
      );
      autoPostingStub = { postGoodsReceiptAccrualAdjustment: jest.fn().mockResolvedValue({ id: 'j-1' }) };
      (service as any).autoPosting = autoPostingStub;
    });

    it('C3 - metadata edit with unchanged lines no longer throws a ReferenceError', async () => {
      await expect(
        service.update(RECEIPT, {
          grnNumber: 'GRN-001-A',
          notes: 'Updated delivery note',
          lines: [{ poLineId: PO_LINE, itemId: ITEM, uomId: UOM, quantityReceived: 50, quantityAccepted: 50, unitPrice: 10 }],
        } as any, 'user-1', COMPANY),
      ).resolves.toBeDefined();
      expect(receiptRepoInManager.update).toHaveBeenCalledWith(RECEIPT, expect.objectContaining({ grnNumber: 'GRN-001-A' }));
      expect(stockLedgerService.create).not.toHaveBeenCalled();
      expect(autoPostingStub.postGoodsReceiptAccrualAdjustment).not.toHaveBeenCalled();
    });

    it('C10 - a non-Administrator cannot change posted quantities', async () => {
      await expect(
        service.update(RECEIPT, {
          lines: [{ poLineId: PO_LINE, itemId: ITEM, uomId: UOM, quantityReceived: 30, quantityAccepted: 30 }],
        } as any, 'user-1', COMPANY, { isAdmin: false }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(stockLedgerService.create).not.toHaveBeenCalled();
    });

    it('C10 - an Administrator quantity decrease posts an OUT adjustment, PO and GL reversal (no ledger rewrite)', async () => {
      await service.update(RECEIPT, {
        lines: [{ poLineId: PO_LINE, itemId: ITEM, uomId: UOM, quantityReceived: 30, quantityAccepted: 30, unitPrice: 10 }],
      } as any, 'user-1', COMPANY, { isAdmin: true, actor: { userId: null } });

      expect(stockLedgerService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          companyId: COMPANY, transactionType: 'ADJUSTMENT_OUT', direction: 'OUT', quantity: 20,
          warehouseId: WH, referenceType: 'GOODS_RECEIPT', referenceId: RECEIPT,
        }),
        managerStub,
      );
      expect(balanceService.updateBalance).toHaveBeenCalledWith(COMPANY, ITEM, WH, null, null, UOM, 20, 'OUT', managerStub);
      expect(poLineRepoInManager.update).toHaveBeenCalledWith(PO_LINE, { receivedQuantity: 30 });
      expect(poRepoInManager.update).toHaveBeenCalledWith(PO, { receivedAmount: 300 });
      expect(autoPostingStub.postGoodsReceiptAccrualAdjustment).toHaveBeenCalledWith(
        expect.objectContaining({ grnId: RECEIPT, amount: -200, kind: 'ADJUSTMENT' }),
      );
      const sqls = managerStub.query.mock.calls.map(([sql]: any[]) => String(sql));
      expect(sqls.some((q: string) => q.includes('ledger_maintenance'))).toBe(false);
      expect(sqls.some((q: string) => q.includes('INSERT INTO activity_logs'))).toBe(true);
    });

    it('C10 - a non-Administrator cannot switch the warehouse of a posted receipt', async () => {
      await expect(
        service.update(RECEIPT, { warehouseId: 'wh-other' } as any, 'user-1', COMPANY, { isAdmin: false }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(stockLedgerService.create).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // Phase 1 - C9: cancelling a POSTED goods receipt fully reverses it
  // ---------------------------------------------------------------------------
  describe('C9 - cancelling a posted goods receipt', () => {
    let autoPostingStub: any;
    let downstreamInvoices: any[];

    beforeEach(() => {
      const posted = { ...cloneReceipt(receiptFixture), status: 'POSTED', supplierId: 'sup-1' };
      repo.findOne.mockImplementation(async () => ({ ...posted }));
      receiptRepoInManager.findOne = jest.fn(async () => ({ ...posted, lines: undefined }));
      receiptLineRepoInManager.find = jest.fn(async () => [lineFixture()]);
      poLineRepoInManager.find.mockResolvedValue([
        { id: PO_LINE, poId: PO, itemId: ITEM, quantity: 100, receivedQuantity: 50, unitPrice: 10 },
      ]);
      poRepoInManager.findOne.mockResolvedValue({ id: PO, status: 'PARTIALLY_RECEIVED', receivedAmount: 500, approvedAt: new Date() });
      downstreamInvoices = [];
      managerStub.query.mockImplementation(async (sql: string) => {
        const q = String(sql);
        if (q.includes('FROM finance_journals')) return [{ found: 1 }];
        if (q.includes('FROM purchase_invoices')) return downstreamInvoices;
        return [];
      });
      autoPostingStub = { postGoodsReceiptAccrualAdjustment: jest.fn().mockResolvedValue({ id: 'j-2' }) };
      (service as any).autoPosting = autoPostingStub;
    });

    it('reverses stock, PO receipt, PO status and the GRN accrual (DR 2010 / CR 1210)', async () => {
      await service.cancel(RECEIPT, 'user-1', COMPANY, { isAdmin: false, actor: { userId: null } });

      expect(stockLedgerService.create).toHaveBeenCalledWith(
        expect.objectContaining({ direction: 'OUT', quantity: 50, transactionType: 'ADJUSTMENT_OUT', referenceId: RECEIPT }),
        managerStub,
      );
      expect(balanceService.updateBalance).toHaveBeenCalledWith(COMPANY, ITEM, WH, null, null, UOM, 50, 'OUT', managerStub);
      expect(poLineRepoInManager.update).toHaveBeenCalledWith(PO_LINE, { receivedQuantity: 0 });
      expect(poRepoInManager.update).toHaveBeenCalledWith(PO, { receivedAmount: 0 });
      expect(poRepoInManager.update).toHaveBeenCalledWith(PO, { status: 'APPROVED' });
      expect(receiptRepoInManager.update).toHaveBeenCalledWith(RECEIPT, expect.objectContaining({ status: 'CANCELLED' }));
      expect(autoPostingStub.postGoodsReceiptAccrualAdjustment).toHaveBeenCalledWith(
        expect.objectContaining({ grnId: RECEIPT, amount: -500, kind: 'REVERSAL' }),
      );
    });

    it('is blocked when a posted invoice depends on the receipt', async () => {
      downstreamInvoices = [{ code: 'PINV-001' }];
      await expect(service.cancel(RECEIPT, 'user-1', COMPANY, { isAdmin: false })).rejects.toThrow(/Invoice PINV-001/);
      expect(stockLedgerService.create).not.toHaveBeenCalled();
    });

    it('an Administrator can override the block, and the override is audited', async () => {
      downstreamInvoices = [{ code: 'PINV-001' }];
      await service.cancel(RECEIPT, 'user-1', COMPANY, { isAdmin: true, actor: { userId: null } });
      const audit = managerStub.query.mock.calls.find(([sql]: any[]) => String(sql).includes('INSERT INTO activity_logs'));
      expect(audit[1][2]).toBe('ADMIN_OVERRIDE_CANCEL');
    });

    it('skips the GL reversal when the receipt never produced an accrual journal', async () => {
      managerStub.query.mockImplementation(async () => []);
      await service.cancel(RECEIPT, 'user-1', COMPANY, { isAdmin: false });
      expect(autoPostingStub.postGoodsReceiptAccrualAdjustment).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // Phase 2 - C7: foreign-currency receipts post in PKR; C8: over-receipt guard
  // ---------------------------------------------------------------------------
  describe('Phase 2 - FX conversion and over-receipt control on post()', () => {
    let autoPostingStub: any;

    beforeEach(() => {
      autoPostingStub = { postGoodsReceiptAccrual: jest.fn().mockResolvedValue({ id: 'j-acc' }) };
      (service as any).autoPosting = autoPostingStub;
      poLineRepoInManager.find.mockResolvedValue([{ id: PO_LINE, poId: PO, lineNumber: 1, quantity: 100, receivedQuantity: 0, unitPrice: 10 }]);
    });

    it('C7 - a CNY receipt is costed and accrued in PKR at the PO exchange rate', async () => {
      poRepoInManager.findOne.mockResolvedValue({ id: PO, poCode: 'PO-1', status: 'APPROVED', currencyCode: 'CNY', exchangeRate: 40 });
      await service.post(RECEIPT, 'user-1', COMPANY);

      expect(stockLedgerService.create).toHaveBeenCalledWith(
        expect.objectContaining({ quantity: 50, unitCost: 400, totalCost: 20000 }),
        managerStub,
      );
      expect(autoPostingStub.postGoodsReceiptAccrual).toHaveBeenCalledWith(expect.objectContaining({ amount: 20000 }));
      expect(receiptRepoInManager.update).toHaveBeenCalledWith(
        RECEIPT, expect.objectContaining({ status: 'POSTED', currencyCode: 'CNY', exchangeRate: 40 }),
      );
    });

    it('C7 - a foreign-currency receipt without an exchange rate is refused', async () => {
      poRepoInManager.findOne.mockResolvedValue({ id: PO, poCode: 'PO-1', status: 'APPROVED', currencyCode: 'USD', exchangeRate: null });
      await expect(service.post(RECEIPT, 'user-1', COMPANY)).rejects.toThrow(/exchange rate/);
      expect(stockLedgerService.create).not.toHaveBeenCalled();
    });

    it('C8 - blocks an over-receipt beyond the tolerance', async () => {
      poRepoInManager.findOne.mockResolvedValue({ id: PO, poCode: 'PO-1', status: 'APPROVED', currencyCode: 'PKR' });
      mockLockedReceipt({ ...receiptFixture, lines: [lineFixture({ quantityAccepted: 110 })] });
      await expect(service.post(RECEIPT, 'user-1', COMPANY)).rejects.toThrow(/Over-receipt beyond the 5% tolerance/);
    });

    it('C8 - a Super Administrator can accept an over-receipt, and it is audited', async () => {
      poRepoInManager.findOne.mockResolvedValue({ id: PO, poCode: 'PO-1', status: 'APPROVED', currencyCode: 'PKR' });
      mockLockedReceipt({ ...receiptFixture, lines: [lineFixture({ quantityAccepted: 110 })] });
      await service.post(RECEIPT, 'user-1', COMPANY, { isAdmin: true, isSuperAdmin: true, actor: { userId: null } });
      const audit = managerStub.query.mock.calls.find(([sql]: any[]) => String(sql).includes('INSERT INTO activity_logs'));
      expect(audit[1][2]).toBe('SUPER_ADMIN_OVERRIDE_OVER_RECEIPT');
    });

    it('C8 - a receipt within the tolerance posts normally', async () => {
      poRepoInManager.findOne.mockResolvedValue({ id: PO, poCode: 'PO-1', status: 'APPROVED', currencyCode: 'PKR' });
      mockLockedReceipt({ ...receiptFixture, lines: [lineFixture({ quantityAccepted: 104 })] });
      await expect(service.post(RECEIPT, 'user-1', COMPANY)).resolves.toBeDefined();
    });
  });
});
