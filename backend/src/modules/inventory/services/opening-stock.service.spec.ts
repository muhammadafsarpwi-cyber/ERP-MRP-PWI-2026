import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { OpeningStockService } from './opening-stock.service';

describe('OpeningStockService — bulk posting, safe reversal & restore', () => {
  const COMPANY = 'company-1';
  const WH = 'wh-1';
  const ITEM_1 = 'item-1';
  const ITEM_2 = 'item-2';
  const UOM_KG = 'uom-kg';
  const USER_ID = 'user-admin-1';
  const ADMIN = { userId: USER_ID, isAdmin: true };
  const REASON = 'Physical count correction';

  let mockManager: any;
  let dataSource: any;
  let ledgerService: any;
  let balanceService: any;
  let batchService: any;
  let service: OpeningStockService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockManager = {
      query: jest.fn(),
    };
    dataSource = {
      query: jest.fn(),
      transaction: jest.fn(async (cb: (m: any) => Promise<any>) => cb(mockManager)),
    };
    ledgerService = {
      create: jest.fn().mockImplementation(async (payload: any) => ({
        id: `ledger-${payload.itemId}-${payload.direction}`,
        ...payload,
      })),
    };
    balanceService = {
      updateBalance: jest.fn().mockResolvedValue({}),
      updateWeightedAverageCost: jest.fn().mockResolvedValue({ unitCost: 100, averageCost: 100 }),
    };
    batchService = {
      create: jest.fn().mockResolvedValue({ id: 'batch-created-1' }),
    };
    service = new OpeningStockService(dataSource, ledgerService, balanceService, batchService);
  });

  it('postOpeningStock: posts bulk batch atomically inside a transaction with batch metadata and weighted avg cost', async () => {
    mockManager.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp_users')) return [{ id: USER_ID }];
      if (sql.includes('FROM warehouses')) return [{ id: WH, name: 'Main Warehouse', division_id: 'div-ccd' }];
      if (sql.includes('FROM opening_stock_batches')) return [];
      if (sql.includes('FROM inventory_balances')) return [{ item_id: ITEM_1, prev_qty: '10' }];
      return [];
    });

    const result = await service.postOpeningStock(
      {
        companyId: COMPANY,
        warehouseId: WH,
        referenceNumber: 'OPN-20261127-101',
        source: 'IMPORT',
        lines: [
          { itemId: ITEM_1, uomId: UOM_KG, quantity: 50, unitCost: 200, notes: 'Wire lot' },
          { itemId: ITEM_2, uomId: UOM_KG, quantity: 25, unitCost: 400 },
        ],
      },
      USER_ID,
    );

    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      referenceNumber: 'OPN-20261127-101',
      warehouseId: WH,
      status: 'POSTED',
      posted: 2,
      totalQuantity: 75,
      totalValue: 20000,
    });
    expect(ledgerService.create).toHaveBeenCalledTimes(2);
    expect(ledgerService.create.mock.calls[0][0]).toMatchObject({
      transactionType: 'OPENING',
      direction: 'IN',
      referenceType: 'OPENING_STOCK',
      referenceNumber: 'OPN-20261127-101',
      divisionId: 'div-ccd',
      quantity: 50,
    });
    expect(balanceService.updateBalance).toHaveBeenCalledWith(
      COMPANY,
      ITEM_1,
      WH,
      null,
      null,
      UOM_KG,
      50,
      'IN',
      mockManager,
    );
    expect(balanceService.updateWeightedAverageCost).toHaveBeenCalledWith(
      COMPANY,
      ITEM_1,
      WH,
      50,
      200,
      10,
      mockManager,
    );
  });

  it('reverseBatch: prevents negative stock and rolls back if any item balance is already consumed', async () => {
    const batchRow = {
      id: 'batch-row-1',
      company_id: COMPANY,
      reference_number: 'OPN-20261127-200',
      warehouse_id: WH,
      division_id: 'div-ccd',
      status: 'POSTED',
      total_quantity: 100,
      total_value: 15000,
    };

    mockManager.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp_users')) return [{ id: USER_ID }];
      if (sql.includes('FROM opening_stock_batches')) return [batchRow];
      if (sql.includes('FROM opening_stock_batch_lines')) {
        return [
          {
            id: 'bl-1',
            item_id: ITEM_1,
            uom_id: UOM_KG,
            quantity: '100',
            unit_cost: '150',
            total_cost: '15000',
            batch_id: null,
            item_code: 'RM-WIRE-001',
            item_name: 'Copper Wire',
          },
        ];
      }
      if (sql.includes('FROM warehouses')) return [{ name: 'Main Warehouse' }];
      if (sql.includes('FROM inventory_policies')) return [];
      if (sql.includes('FROM inventory_balances')) return [{ on_hand: '40' }];
      return [];
    });

    await expect(
      service.reverseBatch(COMPANY, 'OPN-20261127-200', WH, USER_ID, ADMIN, REASON),
    ).rejects.toThrow(BadRequestException);

    expect(balanceService.updateBalance).not.toHaveBeenCalled();
    expect(ledgerService.create).not.toHaveBeenCalled();
  });

  it('reverseBatch: posts exact reversing OUT ledger rows, deducts inventory, and sets batch status to REVERSED', async () => {
    const batchRow = {
      id: 'batch-row-1',
      company_id: COMPANY,
      reference_number: 'OPN-20261127-201',
      warehouse_id: WH,
      division_id: 'div-ccd',
      status: 'POSTED',
      total_quantity: 100,
      total_value: 15000,
    };

    mockManager.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp_users')) return [{ id: USER_ID }];
      if (sql.includes('FROM opening_stock_batches')) return [batchRow];
      if (sql.includes('FROM opening_stock_batch_lines')) {
        return [
          {
            id: 'bl-1',
            item_id: ITEM_1,
            uom_id: UOM_KG,
            quantity: '100',
            unit_cost: '150',
            total_cost: '15000',
            batch_id: null,
            item_code: 'RM-WIRE-001',
            item_name: 'Copper Wire',
          },
        ];
      }
      if (sql.includes('FROM warehouses')) return [{ name: 'Main Warehouse' }];
      if (sql.includes('FROM inventory_policies')) return [];
      if (sql.includes('FROM inventory_balances')) return [{ on_hand: '120' }];
      return [];
    });

    const res = await service.reverseBatch(COMPANY, 'OPN-20261127-201', WH, USER_ID, ADMIN, REASON);

    expect(res).toMatchObject({
      reversed: true,
      referenceNumber: 'OPN-20261127-201',
      status: 'REVERSED',
      lineCount: 1,
    });
    expect(balanceService.updateBalance).toHaveBeenCalledWith(
      COMPANY,
      ITEM_1,
      WH,
      null,
      null,
      UOM_KG,
      100,
      'OUT',
      mockManager,
      false,
    );
    expect(ledgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        transactionType: 'OPENING',
        direction: 'OUT',
        referenceType: 'OPENING_REVERSAL',
        referenceNumber: 'OPN-20261127-201',
        quantity: 100,
      }),
      mockManager,
    );
    expect(mockManager.query).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'REVERSED'"),
      expect.arrayContaining([USER_ID, 'batch-row-1']),
    );
  });

  it('restoreBatch: re-posts previously REVERSED lines as IN and flips status back to POSTED', async () => {
    const batchRow = {
      id: 'batch-row-1',
      company_id: COMPANY,
      reference_number: 'OPN-20261127-201',
      warehouse_id: WH,
      division_id: 'div-ccd',
      status: 'REVERSED',
      total_quantity: 100,
      total_value: 15000,
    };

    mockManager.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp_users')) return [{ id: USER_ID }];
      if (sql.includes('FROM opening_stock_batches')) return [batchRow];
      if (sql.includes('FROM opening_stock_batch_lines')) {
        return [
          {
            id: 'bl-1',
            item_id: ITEM_1,
            uom_id: UOM_KG,
            quantity: '100',
            unit_cost: '150',
            total_cost: '15000',
            batch_id: null,
            batch_number: null,
            serial_number: null,
            notes: 'Restored note',
          },
        ];
      }
      if (sql.includes('FROM inventory_balances')) return [{ item_id: ITEM_1, prev_qty: '20' }];
      return [];
    });

    const res = await service.restoreBatch(COMPANY, 'OPN-20261127-201', WH, USER_ID, ADMIN, REASON);

    expect(res).toMatchObject({
      restored: true,
      referenceNumber: 'OPN-20261127-201',
      status: 'POSTED',
      lineCount: 1,
    });
    expect(ledgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        transactionType: 'OPENING',
        direction: 'IN',
        referenceType: 'OPENING_RESTORE',
        referenceNumber: 'OPN-20261127-201',
        quantity: 100,
      }),
      mockManager,
    );
    expect(balanceService.updateBalance).toHaveBeenCalledWith(
      COMPANY,
      ITEM_1,
      WH,
      null,
      null,
      UOM_KG,
      100,
      'IN',
      mockManager,
    );
    expect(mockManager.query).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'POSTED'"),
      expect.arrayContaining([USER_ID, 'batch-row-1']),
    );
  });

  it('M5 restoreBatch: re-posts on the original document date, needs a reason and writes an audit row', async () => {
    const batchRow = {
      id: 'batch-row-2',
      company_id: COMPANY,
      reference_number: 'OPN-20260701-001',
      warehouse_id: WH,
      division_id: 'div-ccd',
      status: 'REVERSED',
      transaction_date: '2026-07-01T07:00:00.000Z',
      total_quantity: 5,
      total_value: 500,
    };
    mockManager.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp_users')) return [{ id: USER_ID }];
      if (sql.includes('FROM opening_stock_batches')) return [batchRow];
      if (sql.includes('FROM opening_stock_batch_lines')) {
        return [{ id: 'bl-9', item_id: ITEM_1, uom_id: UOM_KG, quantity: '5', unit_cost: '100', total_cost: '500', batch_id: null, batch_number: null, serial_number: null, notes: null }];
      }
      if (sql.includes('FROM inventory_balances')) return [];
      return [];
    });

    await expect(service.restoreBatch(COMPANY, 'OPN-20260701-001', WH, USER_ID, ADMIN, 'no')).rejects.toThrow(/at least/);

    await service.restoreBatch(COMPANY, 'OPN-20260701-001', WH, USER_ID, ADMIN, REASON);
    const entry = ledgerService.create.mock.calls.find((c: any[]) => c[0].referenceType === 'OPENING_RESTORE')[0];
    expect(new Date(entry.transactionDate).toISOString()).toBe('2026-07-01T07:00:00.000Z');
    const auditCall = mockManager.query.mock.calls.find((c: any[]) => String(c[0]).includes('INSERT INTO activity_logs'));
    expect(auditCall).toBeDefined();
    expect(auditCall[1]).toEqual(expect.arrayContaining(['ADMIN_OVERRIDE_REOPEN']));
    expect(String(auditCall[1][6])).toContain(`Reason: ${REASON}`);
  });

  it('restoreBatch: throws NotFoundException when batch does not exist and BadRequestException when already POSTED', async () => {
    mockManager.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp_users')) return [{ id: USER_ID }];
      if (sql.includes('FROM opening_stock_batches')) return [];
      return [];
    });
    await expect(service.restoreBatch(COMPANY, 'OPN-MISSING', WH, USER_ID, ADMIN, REASON)).rejects.toThrow(NotFoundException);

    mockManager.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM erp_users')) return [{ id: USER_ID }];
      if (sql.includes('FROM opening_stock_batches')) return [{ id: 'b1', status: 'POSTED' }];
      return [];
    });
    await expect(service.restoreBatch(COMPANY, 'OPN-ACTIVE', WH, USER_ID, ADMIN, REASON)).rejects.toThrow(BadRequestException);
  });

  describe('C3 - Administrator authority over posted opening stock', () => {
    it('refuses reverse, restore, edit and delete for a regular user', async () => {
      const user = { userId: 'u-2', isAdmin: false };
      await expect(service.reverseBatch(COMPANY, 'OPN-1', WH, 'u-2', user, REASON)).rejects.toThrow(ForbiddenException);
      await expect(service.restoreBatch(COMPANY, 'OPN-1', WH, 'u-2', user, REASON)).rejects.toThrow(ForbiddenException);
      await expect(service.updateLine(COMPANY, 'l-1', { quantity: 5, reason: REASON }, user)).rejects.toThrow(ForbiddenException);
      await expect(service.deleteLine(COMPANY, 'l-1', user, REASON)).rejects.toThrow(ForbiddenException);
      await expect(service.deleteBatch(COMPANY, 'OPN-1', user, REASON)).rejects.toThrow(ForbiddenException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('requires a reason of at least 5 characters even for an Administrator', async () => {
      await expect(service.reverseBatch(COMPANY, 'OPN-1', WH, USER_ID, ADMIN, '  ')).rejects.toThrow(BadRequestException);
      await expect(service.deleteBatch(COMPANY, 'OPN-1', ADMIN, 'abc')).rejects.toThrow(BadRequestException);
    });

    it('writes an activity_logs row with the reason inside the reversal transaction', async () => {
      mockManager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM erp_users')) return [{ id: USER_ID }];
        if (sql.includes('SELECT * FROM opening_stock_batches'))
          return [{ id: 'b-9', company_id: COMPANY, reference_number: 'OPN-9', warehouse_id: WH, status: 'POSTED', total_quantity: 5, total_value: 500 }];
        if (sql.includes('FROM opening_stock_batch_lines'))
          return [{ id: 'bl-1', item_id: ITEM_1, uom_id: UOM_KG, quantity: '5', unit_cost: '100', batch_id: null }];
        if (sql.includes('FROM inventory_balances')) return [{ on_hand: '50' }];
        return [];
      });
      (service as any).resolveOrSnapshotBatch = jest.fn().mockResolvedValue({
        id: 'b-9', company_id: COMPANY, reference_number: 'OPN-9', warehouse_id: WH, status: 'POSTED', total_quantity: 5, total_value: 500,
      });
      await service.reverseBatch(COMPANY, 'OPN-9', WH, USER_ID, ADMIN, REASON);
      const audit = mockManager.query.mock.calls.find(([sql]: [string]) => sql.includes('INSERT INTO activity_logs'));
      expect(audit).toBeDefined();
      expect(audit[1][2]).toBe('ADMIN_OVERRIDE_CANCEL');
      expect(audit[1][3]).toBe('OPENING_STOCK_BATCH');
      expect(audit[1][6]).toContain(REASON);
    });
  });

  describe('C1 - Opening Stock GL journal', () => {
    it('books DR 1210 / CR 3900 for the batch value inside the posting transaction', async () => {
      const autoPosting = { syncInventoryDocumentJournal: jest.fn().mockResolvedValue(null) };
      service = new OpeningStockService(dataSource, ledgerService, balanceService, batchService, autoPosting as any);
      mockManager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM erp_users')) return [{ id: USER_ID }];
        if (sql.includes('FROM warehouses')) return [{ id: WH, name: 'Main Warehouse', code: 'WH-01', division_id: 'div-1' }];
        if (sql.includes('FROM opening_stock_batches')) return [];
        if (sql.includes('AS value')) return [{ value: '1500' }];
        return [];
      });
      await service.postOpeningStock(
        { companyId: COMPANY, warehouseId: WH, referenceNumber: 'OPN-GL-1', lines: [{ itemId: ITEM_1, uomId: UOM_KG, quantity: 15, unitCost: 100 }] } as any,
        USER_ID,
      );
      expect(autoPosting.syncInventoryDocumentJournal).toHaveBeenCalledTimes(1);
      const call = autoPosting.syncInventoryDocumentJournal.mock.calls[0][0];
      expect(call.manager).toBe(mockManager);
      expect(call.referenceType).toBe('OPENING_STOCK');
      expect(call.offsetAccountCode).toBe('3900');
      expect(call.targetInventoryChange).toBe(1500);
      expect(call.divisionId).toBe('div-1');
      expect(call.memo).toContain('Main Warehouse');
    });
  });

  describe('C2 - deleteBatch reverses only the net stock of the batch', () => {
    it('does not take an already REVERSED batch out of stock a second time', async () => {
      mockManager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT * FROM opening_stock_batches'))
          return [{ id: 'b-1', company_id: COMPANY, reference_number: 'OPN-R', warehouse_id: WH, status: 'REVERSED' }];
        if (sql.includes('GROUP BY item_id, warehouse_id, location_id, batch_id, uom_id'))
          return [
            { item_id: ITEM_1, warehouse_id: WH, location_id: null, batch_id: null, uom_id: UOM_KG, net_qty: '0', row_count: '2' },
            { item_id: ITEM_2, warehouse_id: WH, location_id: null, batch_id: null, uom_id: UOM_KG, net_qty: '30', row_count: '1' },
          ];
        return [];
      });
      const res = await service.deleteBatch(COMPANY, 'OPN-R', ADMIN, REASON);
      expect(balanceService.updateBalance).toHaveBeenCalledTimes(1);
      expect(balanceService.updateBalance).toHaveBeenCalledWith(COMPANY, ITEM_2, WH, null, null, UOM_KG, 30, 'OUT', mockManager);
      expect(res.deletedLines).toBe(3);
    });
  });
});
