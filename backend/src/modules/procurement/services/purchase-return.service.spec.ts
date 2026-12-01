import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException } from '@nestjs/common';
import { PurchaseReturnService } from './purchase-return.service';
import { PurchaseReturn, PurchaseReturnLine, PurchaseOrder, PurchaseOrderLine, GoodsReceipt } from '../entities';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { FinanceAutoPostingService } from '../../finance/services/finance-auto-posting.service';
import { Item, UomConversion } from '../../item/entities';

/**
 * Phase 2 - C11 / C12: Purchase Return completion.
 *  - quantities are converted from the purchase unit (GRS) to the stock unit (PCS)
 *  - the debit note credits 1210 Inventory, debits AP only for the invoiced part
 *    (GRN Clearing 2010 for the rest) and carries the supplier
 *  - foreign-currency returns are converted to PKR
 *  - complete() locks the return row and refuses a second completion
 */
describe('PurchaseReturnService - complete()', () => {
  let service: PurchaseReturnService;
  let repo: any;
  let stockLedgerService: any;
  let balanceService: any;
  let autoPosting: any;
  let managerStub: any;
  let returnRow: any;
  let returnLines: any[];
  let po: any;
  let poLines: any[];
  let itemRow: any;
  let conversion: any;
  let returnRepoInManager: any;
  let poRepoInManager: any;
  let poLineRepoInManager: any;

  const COMPANY = 'company-1';
  const RETURN = 'return-1';
  const ITEM = 'item-1';
  const GRS = 'uom-grs';
  const PCS = 'uom-pcs';
  const WH = 'wh-1';
  const PO = 'po-1';
  const PO_LINE = 'po-line-1';

  beforeEach(async () => {
    jest.clearAllMocks();
    returnRow = {
      id: RETURN,
      companyId: COMPANY,
      returnCode: 'RET-001',
      poId: PO,
      grnId: null,
      supplierId: 'supplier-1',
      warehouseId: WH,
      returnDate: new Date('2026-12-01'),
      status: 'SHIPPED',
      currencyCode: null,
      exchangeRate: null,
    };
    returnLines = [{ id: 'rl-1', returnId: RETURN, poLineId: PO_LINE, itemId: ITEM, uomId: GRS, quantity: 10, unitPrice: 15 }];
    po = { id: PO, status: 'FULLY_RECEIVED', currencyCode: 'PKR', exchangeRate: null, receivedAmount: 1500, approvedAt: new Date() };
    poLines = [{ id: PO_LINE, poId: PO, itemId: ITEM, quantity: 100, receivedQuantity: 100, invoicedQuantity: 100, unitPrice: 15 }];
    itemRow = { id: ITEM, baseUomId: PCS };
    conversion = { fromUomId: GRS, toUomId: PCS, conversionFactor: 144 };

    stockLedgerService = { create: jest.fn().mockResolvedValue({ id: 'ledger-1' }) };
    balanceService = { updateBalance: jest.fn().mockResolvedValue({}) };
    autoPosting = { postPurchaseReturnDebitNote: jest.fn().mockResolvedValue({ id: 'journal-1' }) };

    returnRepoInManager = { findOne: jest.fn(async () => ({ ...returnRow })), update: jest.fn().mockResolvedValue({}) };
    poRepoInManager = { findOne: jest.fn(async () => ({ ...po })), update: jest.fn().mockResolvedValue({}) };
    poLineRepoInManager = { find: jest.fn(async () => poLines.map((l) => ({ ...l }))), update: jest.fn().mockResolvedValue({}) };
    managerStub = {
      getRepository: jest.fn((entity: any) => {
        if (entity === PurchaseReturn) return returnRepoInManager;
        if (entity === PurchaseReturnLine) return { find: jest.fn(async () => returnLines.map((l) => ({ ...l }))) };
        if (entity === PurchaseOrder) return poRepoInManager;
        if (entity === PurchaseOrderLine) return poLineRepoInManager;
        if (entity === GoodsReceipt) return { findOne: jest.fn().mockResolvedValue(null) };
        if (entity === Item) return { findOne: jest.fn(async () => itemRow) };
        if (entity === UomConversion) return { findOne: jest.fn(async () => conversion) };
        return {};
      }),
    };

    repo = {
      create: jest.fn((r: any) => r),
      save: jest.fn().mockImplementation((r) => Promise.resolve({ id: RETURN, ...r })),
      findOne: jest.fn(async () => ({ ...returnRow, status: 'COMPLETED', lines: returnLines })),
      manager: { transaction: jest.fn(async (cb: any) => cb(managerStub)) },
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        PurchaseReturnService,
        { provide: getRepositoryToken(PurchaseReturn), useValue: repo },
        { provide: getRepositoryToken(PurchaseReturnLine), useValue: { create: jest.fn((l: any) => l), save: jest.fn() } },
        { provide: StockLedgerService, useValue: stockLedgerService },
        { provide: InventoryBalanceService, useValue: balanceService },
        { provide: FinanceAutoPostingService, useValue: autoPosting },
      ],
    }).compile();
    service = moduleRef.get(PurchaseReturnService);
  });

  it('C11 - converts GRS to the PCS stock unit before deducting stock (no 144x under-deduction)', async () => {
    await service.complete(RETURN, 'user-1');

    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        transactionType: 'PURCHASE_RETURN',
        direction: 'OUT',
        quantity: 1440,
        uomId: PCS,
        referenceId: RETURN,
        unitCost: Math.round((150 / 1440) * 10000) / 10000,
      }),
      managerStub,
    );
    expect(balanceService.updateBalance).toHaveBeenCalledWith(COMPANY, ITEM, WH, null, null, PCS, 1440, 'OUT', managerStub);
    // PO line received quantity stays in the purchase unit (GRS).
    expect(poLineRepoInManager.update).toHaveBeenCalledWith(PO_LINE, { receivedQuantity: 90 });
  });

  it('C12 - debit note credits 1210 Inventory, carries the supplier, and debits AP for invoiced goods', async () => {
    await service.complete(RETURN, 'user-1');
    expect(autoPosting.postPurchaseReturnDebitNote).toHaveBeenCalledWith(
      COMPANY, 'RET-001', RETURN, 150, 'user-1', managerStub,
      expect.objectContaining({ supplierId: 'supplier-1', useInventoryAsset: true, grnClearingAmount: 0 }),
    );
  });

  it('C12 - goods not yet invoiced are cleared against GRN Clearing (2010), not AP', async () => {
    poLines = [{ ...poLines[0], invoicedQuantity: 94 }]; // 6 received but not invoiced
    await service.complete(RETURN, 'user-1');
    expect(autoPosting.postPurchaseReturnDebitNote).toHaveBeenCalledWith(
      COMPANY, 'RET-001', RETURN, 150, 'user-1', managerStub,
      expect.objectContaining({ grnClearingAmount: 90 }),
    );
  });

  it('C7 - a CNY return is converted to PKR at the purchase order rate', async () => {
    po = { ...po, currencyCode: 'CNY', exchangeRate: 39.5 };
    await service.complete(RETURN, 'user-1');
    expect(autoPosting.postPurchaseReturnDebitNote).toHaveBeenCalledWith(
      COMPANY, 'RET-001', RETURN, 5925, 'user-1', managerStub, expect.anything(),
    );
    expect(returnRepoInManager.update).toHaveBeenCalledWith(
      RETURN, expect.objectContaining({ status: 'COMPLETED', currencyCode: 'CNY', exchangeRate: 39.5, totalAmount: 150 }),
    );
  });

  it('C7 - refuses a foreign-currency return without an exchange rate', async () => {
    po = { ...po, currencyCode: 'USD', exchangeRate: null };
    await expect(service.complete(RETURN, 'user-1')).rejects.toThrow(/exchange rate/);
    expect(stockLedgerService.create).not.toHaveBeenCalled();
  });

  it('C12 - locks the return row and refuses a second completion (double click)', async () => {
    returnRow = { ...returnRow, status: 'COMPLETED' };
    await expect(service.complete(RETURN, 'user-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(returnRepoInManager.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
    );
    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(autoPosting.postPurchaseReturnDebitNote).not.toHaveBeenCalled();
  });

  it('refuses to return more than is still received on the PO line', async () => {
    returnLines = [{ ...returnLines[0], quantity: 150 }];
    await expect(service.complete(RETURN, 'user-1')).rejects.toThrow(/exceeds/);
  });

  it('reduces the PO received value and re-derives the PO status', async () => {
    await service.complete(RETURN, 'user-1');
    expect(poRepoInManager.update).toHaveBeenCalledWith(PO, { receivedAmount: 1350, status: 'PARTIALLY_RECEIVED' });
  });

  it('skips zero-quantity lines without a ledger entry', async () => {
    returnLines = [{ ...returnLines[0], quantity: 0 }];
    await service.complete(RETURN, 'user-1');
    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(autoPosting.postPurchaseReturnDebitNote).not.toHaveBeenCalled();
  });
});
