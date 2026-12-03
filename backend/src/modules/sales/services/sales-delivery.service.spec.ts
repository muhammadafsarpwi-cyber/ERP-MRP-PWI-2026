import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SalesDeliveryService } from './sales-delivery.service';
import { SalesDelivery, SalesDeliveryLine, SalesCustomer, SalesOrder, SalesOrderItem, SalesInvoice } from '../entities';
import { Item, Uom, UomConversion } from '../../item/entities';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { CustomerCreditService } from './customer-credit.service';

describe('SalesDeliveryService', () => {
  let service: SalesDeliveryService;
  let repo: jest.Mocked<Repository<SalesDelivery>>;
  let lineRepo: jest.Mocked<Repository<SalesDeliveryLine>>;
  let customerRepo: jest.Mocked<Repository<SalesCustomer>>;

  const UUID_DN = 'c0000000-0000-0000-0000-000000000001';
  const UUID_COMPANY = 'c0000000-0000-0000-0000-000000000010';
  const UUID_CUST = 'c0000000-0000-0000-0000-000000000020';
  const UUID_USER = 'c0000000-0000-0000-0000-000000000030';
  const UUID_ITEM = 'c0000000-0000-0000-0000-000000000040';
  const UUID_UOM = 'c0000000-0000-0000-0000-000000000050';
  const UUID_WH = 'c0000000-0000-0000-0000-000000000060';
  const UUID_LINE = 'c0000000-0000-0000-0000-000000000070';
  const UUID_NOT_FOUND = 'c0000000-0000-0000-0000-000000000099';
  const UUID_SO = 'c0000000-0000-0000-0000-000000000080';

  const mockCustomer: SalesCustomer = {
    id: UUID_CUST, companyId: UUID_COMPANY, customerCode: 'CUST-0001', companyName: 'Test Customer',
    contactPerson: null, email: 'test@test.com', phone: null, mobile: null,
    billingAddress: null, shippingAddress: null, city: null, state: null, country: null,
    postalCode: null, taxId: null, creditLimit: 0, creditDays: 0, currency: 'USD',
    customerType: 'B2B', status: 'Active', isActive: true,
    createdAt: new Date(), updatedAt: new Date(), createdBy: null, updatedBy: null,
  };

  const mockDelivery: SalesDelivery = {
    id: UUID_DN, companyId: UUID_COMPANY, customerId: UUID_CUST, salesOrderId: null,
    deliveryNumber: 'DN-2026-00001', deliveryDate: '2026-08-20', expectedDate: null,
    warehouseId: UUID_WH, shipToAddress: null, carrier: null, trackingNumber: null,
    gatePassNumber: null,
    customerPo: null,
    notes: null, subtotal: 1000, taxAmount: 0, totalAmount: 1000, status: 'DRAFT',
    createdBy: UUID_USER, updatedBy: UUID_USER, receivedBy: null, receivedAt: null,
    createdAt: new Date(), updatedAt: new Date(),
    customer: null as never, salesOrder: null as never, lines: [], warehouse: null as never,
    deletedAt: null, deletedBy: null,
  };

  const mockLine: SalesDeliveryLine = {
    id: UUID_LINE, deliveryId: UUID_DN, lineNumber: 1, itemId: UUID_ITEM,
    description: null, quantity: 10, uomId: UUID_UOM, warehouseId: UUID_WH,
    unitPrice: 100, taxAmount: 0, lineTotal: 1000,
    createdAt: new Date(),
    delivery: null as never, item: null as never, uom: null as never, warehouse: null as never,
  };

  const makeMockRepo = () => ({
    find: jest.fn(), findOne: jest.fn(), create: jest.fn(), save: jest.fn(),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    remove: jest.fn(), createQueryBuilder: jest.fn(() => ({
      withDeleted: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      getRawOne: jest.fn().mockResolvedValue({ maxNum: null }),
      select: jest.fn().mockReturnThis(),
    })),
  });

  let balanceService: jest.Mocked<InventoryBalanceService>;
  let ledgerService: jest.Mocked<StockLedgerService>;

  beforeEach(async () => {
    balanceService = { updateBalance: jest.fn(), getAvailableStock: jest.fn() } as any;
    ledgerService = { create: jest.fn() } as any;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SalesDeliveryService,
        { provide: getRepositoryToken(SalesDelivery), useValue: makeMockRepo() },
        { provide: getRepositoryToken(SalesDeliveryLine), useValue: makeMockRepo() },
        { provide: getRepositoryToken(SalesCustomer), useValue: makeMockRepo() },
        { provide: getRepositoryToken(SalesOrder), useValue: makeMockRepo() },
        { provide: getRepositoryToken(SalesOrderItem), useValue: makeMockRepo() },
        { provide: getRepositoryToken(SalesInvoice), useValue: makeMockRepo() },
        { provide: getRepositoryToken(Item), useValue: makeMockRepo() },
        { provide: getRepositoryToken(Uom), useValue: makeMockRepo() },
        { provide: getRepositoryToken(UomConversion), useValue: makeMockRepo() },
        { provide: InventoryBalanceService, useValue: balanceService },
        { provide: StockLedgerService, useValue: ledgerService },
      ],
    }).compile();

    service = module.get<SalesDeliveryService>(SalesDeliveryService);
    repo = module.get(getRepositoryToken(SalesDelivery));
    lineRepo = module.get(getRepositoryToken(SalesDeliveryLine));
    customerRepo = module.get(getRepositoryToken(SalesCustomer));
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it('should create a new delivery', async () => {
      customerRepo.findOne.mockResolvedValue(mockCustomer);
      repo.create.mockReturnValue(mockDelivery);
      repo.save.mockResolvedValue(mockDelivery);
      repo.findOne.mockResolvedValue(mockDelivery);
      const result = await service.create({ companyId: UUID_COMPANY, customerId: UUID_CUST, lines: [] }, UUID_USER);
      expect(result).toEqual(mockDelivery);
    });

    it('should throw if customer not found', async () => {
      customerRepo.findOne.mockResolvedValue(null);
      await expect(service.create({ companyId: UUID_COMPANY, customerId: UUID_NOT_FOUND, lines: [] })).rejects.toThrow(BadRequestException);
    });

    describe('customer credit policy on a new (draft) delivery note', () => {
      const withCreditService = (master: any) => {
        const query = jest.fn(async (sql: string) => {
          if (sql.includes('net_bal')) return [{ net_bal: 472000 }];
          if (sql.includes('FROM erp_sales.sales_invoices si')) {
            return [{ id: 'inv-1', balance: 472000, due_date: '2026-01-31', status: 'Posted', has_ledger_row: true }];
          }
          return [];
        });
        const masterRepo: any = { findOne: jest.fn().mockResolvedValue(master), manager: { query } };
        (service as any).customerCreditService = new CustomerCreditService(masterRepo);
        customerRepo.findOne.mockResolvedValue(mockCustomer);
        repo.create.mockReturnValue({ ...mockDelivery });
        repo.save.mockResolvedValue({ ...mockDelivery });
        repo.findOne.mockResolvedValue({ ...mockDelivery });
      };
      const master = { id: UUID_CUST, companyId: UUID_COMPANY, customerCode: 'CUS-ASA-005', name: 'ALI SHAH AUTOS', creditLimit: 0, creditDays: 0, creditHold: false };

      it('saves the draft when the customer has overdue invoices and returns a clear warning', async () => {
        withCreditService(master);
        const result: any = await service.create({ companyId: UUID_COMPANY, customerId: UUID_CUST, lines: [] }, UUID_USER);
        expect(result.id).toBe(UUID_DN);
        expect(result.creditPolicyWarning).toMatch(/overdue/i);
        expect(result.creditPolicyWarning).toContain('Administrator override');
      });

      it('still blocks the draft when the customer is on credit hold, with the reason and policy', async () => {
        withCreditService({ ...master, creditHold: true, creditHoldReason: 'Disputed balance' });
        let caught: any;
        try {
          await service.create({ companyId: UUID_COMPANY, customerId: UUID_CUST, lines: [] }, UUID_USER);
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(BadRequestException);
        expect(caught.getResponse()).toMatchObject({ code: 'CREDIT_POLICY_VIOLATION' });
        expect(caught.getResponse().message).toContain('credit hold');
        expect(repo.save).not.toHaveBeenCalled();
      });
    });
  });

  describe('findOne', () => {
    it('should return a delivery by id', async () => {
      repo.findOne.mockResolvedValue(mockDelivery);
      const result = await service.findOne(UUID_DN);
      expect(result).toEqual(mockDelivery);
    });

    it('should throw BadRequestException for invalid UUID format', async () => {
      await expect(service.findOne('non-existent')).rejects.toThrow(BadRequestException);
    });
  });

  describe('update', () => {
    it('should update a DRAFT delivery', async () => {
      // update() writes the header with repo.update(), then re-reads it.
      repo.findOne
        .mockResolvedValueOnce({ ...mockDelivery, status: 'DRAFT' })
        .mockResolvedValue({ ...mockDelivery, status: 'DRAFT', carrier: 'FedEx' });
      const result = await service.update(UUID_DN, { carrier: 'FedEx' }, UUID_USER);
      expect(repo.update).toHaveBeenCalledWith(UUID_DN, expect.objectContaining({ carrier: 'FedEx' }));
      expect(result.carrier).toBe('FedEx');
    });

    it('should throw if not DRAFT', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'SHIPPED' });
      await expect(service.update(UUID_DN, { carrier: 'x' })).rejects.toThrow(BadRequestException);
    });
  });

  describe('workflow transitions', () => {
    it('DRAFT -> SHIPPED', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'DRAFT' });
      repo.save.mockResolvedValue({ ...mockDelivery, status: 'SHIPPED' });
      const result = await service.ship(UUID_DN, UUID_USER);
      expect(result.status).toBe('SHIPPED');
    });

    it('SHIPPED -> DELIVERED, then auto-confirms so stock is deducted', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'SHIPPED' });
      repo.save.mockImplementation(async (row: any) => row);
      // confirm() (stock posting) has its own suite: sales-delivery-confirm-atomic.spec.ts
      const confirm = jest.spyOn(service, 'confirm').mockResolvedValue({ ...mockDelivery, status: 'CONFIRMED' } as any);
      const result = await service.deliver(UUID_DN, UUID_USER);
      expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'DELIVERED' }));
      expect(confirm).toHaveBeenCalledWith(UUID_DN, UUID_USER, undefined, undefined);
      expect(result.status).toBe('CONFIRMED');
    });

    it('should throw if ship on non-DRAFT', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'SHIPPED' });
      await expect(service.ship(UUID_DN)).rejects.toThrow(BadRequestException);
    });

    it('should throw if deliver on a delivery that is neither SHIPPED nor DRAFT', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'CONFIRMED' });
      await expect(service.deliver(UUID_DN)).rejects.toThrow(BadRequestException);
    });
  });

  describe('confirm with inventory', () => {
    // confirm() now runs its stock writes inside repo.manager.transaction with
    // the delivery row locked (C4). Minimal transaction double:
    const txManager: any = {
      queryRunner: { isTransactionActive: true },
      update: jest.fn(),
      getRepository: jest.fn((entity: any) =>
        entity === SalesDelivery
          ? {
              createQueryBuilder: () => {
                const qb: any = {
                  setLock: () => qb,
                  where: () => qb,
                  getOne: async () => ({ id: UUID_DN, status: 'DELIVERED' }),
                };
                return qb;
              },
            }
          : { count: jest.fn().mockResolvedValue(0) },
      ),
    };
    beforeEach(() => {
      (repo as any).manager = { transaction: jest.fn((cb: any) => cb(txManager)) };
    });

    it('should create ledger entry and deduct balance for each line', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'DELIVERED' });
      lineRepo.find.mockResolvedValue([mockLine]);
      repo.save.mockResolvedValue({ ...mockDelivery, status: 'CONFIRMED' });

      const result = await service.confirm(UUID_DN, UUID_USER);

      expect(ledgerService.create).toHaveBeenCalledWith(expect.objectContaining({
        companyId: UUID_COMPANY,
        transactionType: 'SALES_DELIVERY',
        direction: 'OUT',
        itemId: UUID_ITEM,
        warehouseId: UUID_WH,
        quantity: 10,
        uomId: UUID_UOM,
      }), txManager);
      expect(balanceService.updateBalance).toHaveBeenCalledWith(
        UUID_COMPANY, UUID_ITEM, UUID_WH, null, null, UUID_UOM, 10, 'OUT', txManager, false,
      );
      expect(txManager.update).toHaveBeenCalledWith(SalesDelivery, UUID_DN, expect.objectContaining({ status: 'CONFIRMED' }));
      expect(result.status).toBe('CONFIRMED');
    });

    describe('C5 stock guard and C2 in-transaction SOC update', () => {
      const adminReq = { user: { roles: [{ name: 'Administrator', roleCode: 'ADMIN' }] } };
      const withQuery = (onHand: number) => {
        const calls: string[] = [];
        txManager.query = jest.fn(async (sql: string) => {
          calls.push(sql);
          if (sql.includes('FROM inventory_balances')) return [{ on_hand: onHand }];
          if (sql.includes('SELECT item_code FROM items')) return [{ item_code: 'SPI-FG-SPK-006' }];
          return [];
        });
        return calls;
      };
      afterEach(() => {
        delete txManager.query;
      });

      it('C5: refuses to confirm when finished-goods stock is insufficient (no stock moves)', async () => {
        repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'DELIVERED' });
        lineRepo.find.mockResolvedValue([mockLine]);
        withQuery(4);
        await expect(service.confirm(UUID_DN, UUID_USER)).rejects.toThrow(/Insufficient finished-goods stock/);
        expect(ledgerService.create).not.toHaveBeenCalled();
        expect(balanceService.updateBalance).not.toHaveBeenCalled();
      });

      it('C5: only an Administrator with a reason may override; the override is audited in the transaction', async () => {
        repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'DELIVERED' });
        lineRepo.find.mockResolvedValue([mockLine]);
        await expect(
          service.confirm(UUID_DN, UUID_USER, undefined, undefined, { stockOverride: true, stockOverrideReason: 'urgent customer order' }),
        ).rejects.toThrow(ForbiddenException);

        const calls = withQuery(4);
        await service.confirm(
          UUID_DN,
          UUID_USER,
          undefined,
          undefined,
          { stockOverride: true, stockOverrideReason: 'Physical count confirms stock on the floor' },
          adminReq,
        );
        expect(balanceService.updateBalance).toHaveBeenCalledWith(
          UUID_COMPANY, UUID_ITEM, UUID_WH, null, null, UUID_UOM, 10, 'OUT', txManager, true,
        );
        expect(calls.some((q) => q.includes('INSERT INTO activity_logs'))).toBe(true);
      });

      it('C2: re-derives the SOC shipped quantities on the transaction manager (no separate save)', async () => {
        repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'DELIVERED', salesOrderId: UUID_SO });
        lineRepo.find.mockResolvedValue([mockLine]);
        const calls = withQuery(1000);
        await service.confirm(UUID_DN, UUID_USER);
        expect(calls.some((q) => q.includes('FROM erp_sales.sales_orders WHERE id = $1 FOR UPDATE'))).toBe(true);
        expect(((service as any).orderItemRepo.save as jest.Mock)).not.toHaveBeenCalled();
      });
    });

    it('should throw if delivery has no lines', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'DELIVERED' });
      lineRepo.find.mockResolvedValue([]);
      await expect(service.confirm(UUID_DN, UUID_USER)).rejects.toThrow(BadRequestException);
    });

    it('should throw if no warehouse assigned', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'DELIVERED', warehouseId: null });
      lineRepo.find.mockResolvedValue([mockLine]);
      await expect(service.confirm(UUID_DN, UUID_USER)).rejects.toThrow(BadRequestException);
    });

    it('should throw if not DELIVERED status', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'DRAFT' });
      await expect(service.confirm(UUID_DN)).rejects.toThrow(BadRequestException);
    });
  });

  describe('cancel', () => {
    // Cancel runs in repo.manager.transaction with the delivery row locked.
    const cancelTx = (status: string): any => ({
      queryRunner: { isTransactionActive: true },
      update: jest.fn(),
      query: jest.fn().mockResolvedValue([]),
      getRepository: jest.fn((entity: any) =>
        entity === SalesDelivery
          ? {
              createQueryBuilder: () => {
                const qb: any = { setLock: () => qb, where: () => qb, getOne: async () => ({ id: UUID_DN, status }) };
                return qb;
              },
            }
          : { find: jest.fn().mockResolvedValue([]) },
      ),
    });
    const adminReq = { user: { roles: [{ name: 'Administrator', roleCode: 'ADMIN' }] }, erpUser: { roles: [{ name: 'Administrator', roleCode: 'ADMIN' }] } };
    const useTx = (tx: any) => {
      (repo as any).manager = { transaction: jest.fn((cb: any) => cb(tx)), query: jest.fn().mockResolvedValue([]) };
    };

    it('cancels a DRAFT delivery with no posted stock for a regular user', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'DRAFT' });
      const tx = cancelTx('DRAFT');
      useTx(tx);
      const result = await service.cancel(UUID_DN, UUID_USER);
      expect(result.status).toBe('CANCELLED');
      expect(tx.update).toHaveBeenCalledWith(SalesDelivery, UUID_DN, expect.objectContaining({ status: 'CANCELLED' }));
    });

    it('C1: refuses a regular user cancelling a SHIPPED / DISPATCHED / CONFIRMED delivery', async () => {
      for (const status of ['SHIPPED', 'DISPATCHED', 'DELIVERED', 'CONFIRMED']) {
        repo.findOne.mockResolvedValue({ ...mockDelivery, status });
        useTx(cancelTx(status));
        await expect(service.cancel(UUID_DN, UUID_USER)).rejects.toThrow(ForbiddenException);
      }
      expect(ledgerService.create).not.toHaveBeenCalled();
    });

    it('C1: an Administrator must confirm the forced reversal and give a reason', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'SHIPPED' });
      useTx(cancelTx('SHIPPED'));
      await expect(service.cancel(UUID_DN, UUID_USER, undefined, undefined, {}, adminReq)).rejects.toThrow(/forced reversal/);
      await expect(
        service.cancel(UUID_DN, UUID_USER, undefined, undefined, { forceReversal: true, reason: 'short' }, adminReq),
      ).rejects.toThrow(/reason of at least/);
    });

    it('should throw if already CANCELLED', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'CANCELLED' });
      await expect(service.cancel(UUID_DN)).rejects.toThrow(BadRequestException);
    });

    it('C1: Administrator forced reversal returns posted stock in the same transaction and is audited', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'CONFIRMED' });
      const tx = cancelTx('CONFIRMED');
      useTx(tx);
      (ledgerService as any).findAll = jest.fn().mockResolvedValue({
        data: [
          {
            itemId: UUID_ITEM,
            warehouseId: UUID_WH,
            uomId: UUID_UOM,
            quantity: 76003.2,
            direction: 'OUT',
            transactionType: 'SALES_DELIVERY',
          },
        ],
        total: 1,
      });

      const result = await service.cancel(
        UUID_DN,
        UUID_USER,
        undefined,
        undefined,
        { forceReversal: true, reason: 'Customer refused the consignment at the gate' },
        adminReq,
      );
      expect(result.status).toBe('CANCELLED');
      expect(ledgerService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          transactionType: 'RETURN_IN',
          direction: 'IN',
          quantity: 76003.2,
          referenceType: 'SALES_DELIVERY',
          referenceId: UUID_DN,
        }),
        tx,
      );
      expect(balanceService.updateBalance).toHaveBeenCalledWith(
        UUID_COMPANY, UUID_ITEM, UUID_WH, null, null, UUID_UOM, 76003.2, 'IN', tx,
      );
      expect(tx.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO activity_logs'),
        expect.arrayContaining(['ADMIN_FORCED_REVERSAL', 'SALES_DELIVERY', UUID_DN]),
      );
    });
  });

  describe('remove (Recycle Bin)', () => {
    it('recycles a Draft gate pass and stamps who did it', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'DRAFT' });
      repo.save.mockImplementation(async (row: any) => row);

      const result = await service.remove(UUID_DN, UUID_USER, UUID_COMPANY);

      expect(result.deletedAt).toBeInstanceOf(Date);
      expect(result.deletedBy).toBe(UUID_USER);
    });

    it('REFUSES a shipped or confirmed gate pass — goods have already left', async () => {
      for (const status of ['CONFIRMED', 'SHIPPED', 'DELIVERED']) {
        repo.findOne.mockResolvedValue({ ...mockDelivery, status });
        await expect(service.remove(UUID_DN, UUID_USER)).rejects.toThrow(BadRequestException);
      }
      expect(repo.save).not.toHaveBeenCalled();
    });
  });

  describe('remove (Recycle Bin) — cancelled', () => {
    it('recycles a CANCELLED gate pass (nothing left the premises)', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'CANCELLED' });
      repo.save.mockImplementation(async (row: any) => row);
      const result = await service.remove(UUID_DN, UUID_USER, UUID_COMPANY);
      expect(result.deletedAt).toBeInstanceOf(Date);
    });
  });

  describe('computeNextGatePassNumber', () => {
    it('increments prefixed, numeric, and zero-padded Gate Pass Book serials cleanly', () => {
      expect(service.computeNextGatePassNumber('GP-1045')).toBe('GP-1046');
      expect(service.computeNextGatePassNumber('1045')).toBe('1046');
      expect(service.computeNextGatePassNumber('0045')).toBe('0046');
      expect(service.computeNextGatePassNumber('GP/2026/0099')).toBe('GP/2026/0100');
      expect(service.computeNextGatePassNumber(null)).toBe('GP-0001');
      expect(service.computeNextGatePassNumber('')).toBe('GP-0001');
    });
  });

  describe('restoreToDraft (H7)', () => {
    const reason = 'Cancelled by mistake, customer still wants it';
    function restoreTx(postedRows: number, lockedStatus = 'CANCELLED') {
      const audits: any[] = [];
      const updates: any[] = [];
      const tx: any = {
        query: jest.fn(async (sql: string, params: any[]) => {
          if (sql.includes('INSERT INTO activity_logs')) audits.push(params);
          return [];
        }),
        getRepository: jest.fn(() => ({
          createQueryBuilder: () => {
            const qb: any = { setLock: () => qb, where: () => qb, getOne: async () => ({ id: UUID_DN, status: lockedStatus }) };
            return qb;
          },
          count: jest.fn(async () => postedRows),
          update: jest.fn(async (id: string, patch: any) => updates.push({ id, patch })),
        })),
      };
      (repo as any).manager = { transaction: jest.fn((cb: any) => cb(tx)), query: jest.fn().mockResolvedValue([]) };
      return { audits, updates };
    }

    it('restores a CANCELLED delivery to DRAFT with a reason and writes SALES_DELIVERY_RESTORED in the transaction', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'CANCELLED' });
      const { audits, updates } = restoreTx(0);
      const restored = await service.restoreToDraft(UUID_DN, UUID_USER, UUID_COMPANY, undefined, { reason });
      expect(restored.status).toBe('DRAFT');
      expect(updates[0].patch).toEqual(expect.objectContaining({ status: 'DRAFT' }));
      expect(audits).toHaveLength(1);
      expect(audits[0][2]).toBe('SALES_DELIVERY_RESTORED');
      expect(audits[0][6]).toContain(reason);
    });

    it('requires a reason and refuses non-CANCELLED deliveries', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'CANCELLED' });
      restoreTx(0);
      await expect(service.restoreToDraft(UUID_DN, UUID_USER, UUID_COMPANY)).rejects.toThrow(BadRequestException);
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'CONFIRMED' });
      await expect(service.restoreToDraft(UUID_DN, UUID_USER, UUID_COMPANY, undefined, { reason })).rejects.toThrow(BadRequestException);
    });

    it('refuses to restore a delivery that posted stock and was force-reversed', async () => {
      repo.findOne.mockResolvedValue({ ...mockDelivery, status: 'CANCELLED' });
      const { updates } = restoreTx(3);
      await expect(service.restoreToDraft(UUID_DN, UUID_USER, UUID_COMPANY, undefined, { reason })).rejects.toThrow(
        /cannot be restored/,
      );
      expect(updates).toHaveLength(0);
    });
  });
});
