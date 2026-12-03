import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SalesOrderService } from './sales-order.service';
import { SalesOrder, SalesOrderItem, SalesCustomer, SalesQuotation, SalesDelivery, SalesDeliveryLine, SalesInvoice } from '../entities';
import { ProductionOrder } from '../../production/entities/production-order.entity';
import { ProductionOrderService } from '../../production/services/production-order.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { NotificationsService } from '../../notification/notifications.service';
import { NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';

describe('SalesOrderService', () => {
  let service: SalesOrderService;
  let repo: jest.Mocked<Repository<SalesOrder>>;
  let customerRepo: jest.Mocked<Repository<SalesCustomer>>;

  const UUID_SO = 'b0000000-0000-0000-0000-000000000001';
  const UUID_COMPANY = 'b0000000-0000-0000-0000-000000000010';
  const UUID_CUST = 'b0000000-0000-0000-0000-000000000020';
  const UUID_USER = 'b0000000-0000-0000-0000-000000000030';
  const UUID_NOT_FOUND = 'b0000000-0000-0000-0000-000000000099';

  const mockCustomer: SalesCustomer = {
    id: UUID_CUST, companyId: UUID_COMPANY, customerCode: 'CUST-0001', companyName: 'Test Customer',
    contactPerson: null, email: 'test@test.com', phone: null, mobile: null,
    billingAddress: null, shippingAddress: null, city: null, state: null, country: null,
    postalCode: null, taxId: null, creditLimit: 0, creditDays: 0, currency: 'USD',
    customerType: 'B2B', status: 'Active', isActive: true,
    createdAt: new Date(), updatedAt: new Date(), createdBy: null, updatedBy: null,
  };

  const mockOrder: SalesOrder = {
    id: UUID_SO, companyId: UUID_COMPANY, customerId: UUID_CUST, orderNumber: 'SO-2026-00001',
    quotationId: null, orderDate: '2026-08-20', deliveryDate: null,
    customerPo: null, customerPoDate: null,
    shipToAddress: null, billToAddress: null, currency: 'USD',
    subtotal: 5000, discountAmount: 0, taxAmount: 500, freightAmount: 0,
    totalAmount: 5500, notes: null, status: 'Draft', createdBy: UUID_USER,
    updatedBy: UUID_USER, createdAt: new Date(), updatedAt: new Date(),
    paymentTermId: null, salesRepId: null,
    divisionId: null, division: null as never, sectionId: null, section: null as never,
    customer: null as never, items: [],
    deletedAt: null, deletedBy: null,
  };

  const makeMockRepo = () => ({
    find: jest.fn(), findOne: jest.fn(), create: jest.fn(), save: jest.fn(),
    remove: jest.fn(), createQueryBuilder: jest.fn(() => ({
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

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SalesOrderService,
        { provide: getRepositoryToken(SalesOrder), useValue: makeMockRepo() },
        { provide: getRepositoryToken(SalesOrderItem), useValue: makeMockRepo() },
        { provide: getRepositoryToken(SalesCustomer), useValue: makeMockRepo() },
        { provide: getRepositoryToken(SalesQuotation), useValue: makeMockRepo() },
        { provide: getRepositoryToken(SalesDelivery), useValue: makeMockRepo() },
        { provide: getRepositoryToken(SalesDeliveryLine), useValue: makeMockRepo() },
        { provide: getRepositoryToken(SalesInvoice), useValue: makeMockRepo() },
        { provide: getRepositoryToken(ProductionOrder), useValue: makeMockRepo() },
        { provide: ProductionOrderService, useValue: { create: jest.fn() } },
        { provide: InventoryBalanceService, useValue: { getAvailableStock: jest.fn().mockResolvedValue(100) } },
        { provide: NotificationsService, useValue: { notifyActiveUsers: jest.fn() } },
      ],
    }).compile();

    service = module.get<SalesOrderService>(SalesOrderService);
    repo = module.get(getRepositoryToken(SalesOrder));
    customerRepo = module.get(getRepositoryToken(SalesCustomer));
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it('should create a new order and persist customerPo and customerPoDate', async () => {
      customerRepo.findOne.mockResolvedValue(mockCustomer);
      const orderWithPo: SalesOrder = { ...mockOrder, customerPo: 'PO-2026-0412', customerPoDate: '2026-11-20' };
      repo.create.mockReturnValue(orderWithPo);
      repo.save.mockResolvedValue(orderWithPo);
      repo.findOne.mockResolvedValueOnce(null).mockResolvedValue(orderWithPo);
      const result = await service.create(
        {
          companyId: UUID_COMPANY,
          customerId: UUID_CUST,
          customerPo: '  PO-2026-0412  ',
          customerPoDate: '2026-11-20',
          items: [],
        },
        UUID_USER,
      );
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          customerPo: 'PO-2026-0412',
          customerPoDate: '2026-11-20',
        }),
      );
      expect(result).toEqual(orderWithPo);
    });

    it('should throw if customer not found', async () => {
      customerRepo.findOne.mockResolvedValue(null);
      await expect(service.create({ companyId: UUID_COMPANY, customerId: UUID_NOT_FOUND, items: [] })).rejects.toThrow(BadRequestException);
    });
  });

  describe('findOne', () => {
    it('should return an order by id', async () => {
      repo.findOne.mockResolvedValue(mockOrder);
      const result = await service.findOne(UUID_SO);
      expect(result).toEqual(mockOrder);
    });

    it('should throw BadRequestException for invalid UUID format', async () => {
      await expect(service.findOne('non-existent')).rejects.toThrow(BadRequestException);
    });
  });

  describe('update', () => {
    it('should update a Draft order', async () => {
      repo.findOne.mockResolvedValue(mockOrder);
      repo.save.mockResolvedValue({ ...mockOrder, notes: 'updated' });
      const result = await service.update(UUID_SO, { notes: 'updated' }, UUID_USER);
      expect(result.notes).toBe('updated');
    });

    it('should throw if not Draft', async () => {
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Confirmed' });
      await expect(service.update(UUID_SO, { notes: 'x' })).rejects.toThrow(BadRequestException);
    });

    it('H7: an Administrator override edit of a non-draft order requires a reason', async () => {
      const adminReq = { user: { roles: [{ name: 'Administrator', roleCode: 'ADMIN' }] } };
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Confirmed' });
      await expect(service.update(UUID_SO, { notes: 'x' }, UUID_USER, undefined, undefined, adminReq)).rejects.toThrow(
        /reason of at least 10 characters/,
      );
      await expect(
        service.update(UUID_SO, { notes: 'x', adminOverrideReason: 'short' }, UUID_USER, undefined, undefined, adminReq),
      ).rejects.toThrow(/reason of at least 10 characters/);
      expect(repo.save).not.toHaveBeenCalled();
    });
  });

  describe('workflow transitions', () => {
    it('Draft -> Confirmed', async () => {
      repo.findOne.mockResolvedValue(mockOrder);
      repo.save.mockResolvedValue({ ...mockOrder, status: 'Confirmed' });
      const result = await service.confirm(UUID_SO, UUID_USER);
      expect(result.status).toBe('Confirmed');
    });

    it('Confirmed -> Processing', async () => {
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Confirmed' });
      repo.save.mockResolvedValue({ ...mockOrder, status: 'Processing' });
      const result = await service.process(UUID_SO, UUID_USER);
      expect(result.status).toBe('Processing');
    });

    it('blocks Processing -> Shipped when no confirmed Sales Deliveries exist', async () => {
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Processing', items: [] });
      await expect(service.ship(UUID_SO, UUID_USER)).rejects.toThrow(BadRequestException);
    });

    it('allows Processing -> Shipped when a confirmed Sales Delivery exists', async () => {
      const deliveryRepo = (service as any).deliveryRepo as jest.Mocked<Repository<SalesDelivery>>;
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Processing', items: [] });
      deliveryRepo.find.mockResolvedValue([
        {
          id: 'd0000000-0000-0000-0000-000000000001',
          salesOrderId: UUID_SO,
          status: 'CONFIRMED',
          lines: [],
        } as any,
      ]);
      repo.save.mockResolvedValue({ ...mockOrder, status: 'Shipped' });
      const result = await service.ship(UUID_SO, UUID_USER);
      expect(result.status).toBe('Shipped');
    });

    it('blocks Shipped -> Delivered when ordered items are not 100% covered by confirmed deliveries', async () => {
      const deliveryRepo = (service as any).deliveryRepo as jest.Mocked<Repository<SalesDelivery>>;
      const itemRepo = (service as any).itemRepo as jest.Mocked<Repository<SalesOrderItem>>;
      const item1: any = { id: 'i-1', itemId: 'prod-1', quantity: 144500, shippedQuantity: 25500, status: 'Partial' };
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Shipped', items: [item1] });
      deliveryRepo.find.mockResolvedValue([
        {
          id: 'd0000000-0000-0000-0000-000000000002',
          salesOrderId: UUID_SO,
          status: 'CONFIRMED',
          lines: [{ id: 'dl-1', itemId: 'prod-1', quantity: 25500, description: '[SOC: SO-2026-00001]' }],
        } as any,
      ]);

      await expect(service.deliver(UUID_SO, UUID_USER)).rejects.toThrow(BadRequestException);
      expect(itemRepo.save).not.toHaveBeenCalled();
    });

    it('allows Shipped -> Delivered when confirmed Sales Deliveries fulfill 100% of ordered items', async () => {
      const deliveryRepo = (service as any).deliveryRepo as jest.Mocked<Repository<SalesDelivery>>;
      const itemRepo = (service as any).itemRepo as jest.Mocked<Repository<SalesOrderItem>>;
      const item1: any = { id: 'i-1', itemId: 'prod-1', quantity: 24500, shippedQuantity: 24500, status: 'Partial' };
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Shipped', items: [item1] });
      deliveryRepo.find.mockResolvedValue([
        {
          id: 'd0000000-0000-0000-0000-000000000003',
          salesOrderId: UUID_SO,
          status: 'CONFIRMED',
          lines: [{ id: 'dl-1', itemId: 'prod-1', quantity: 24500, description: '[SOC: SO-2026-00001]' }],
        } as any,
      ]);
      repo.save.mockResolvedValue({ ...mockOrder, status: 'Delivered' });
      const result = await service.deliver(UUID_SO, UUID_USER);
      expect(result.status).toBe('Delivered');
      expect(itemRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'i-1', shippedQuantity: 24500, status: 'Delivered' }),
      );
    });

    it('should throw when canceling Closed order', async () => {
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Closed' });
      await expect(service.cancel(UUID_SO)).rejects.toThrow(BadRequestException);
    });

    it('should throw when confirming non-Draft order', async () => {
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Confirmed' });
      await expect(service.confirm(UUID_SO)).rejects.toThrow(BadRequestException);
    });

    it('should throw when processing non-Confirmed order', async () => {
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Draft' });
      await expect(service.process(UUID_SO)).rejects.toThrow(BadRequestException);
    });

    it('should throw when shipping non-Processing order', async () => {
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Draft' });
      await expect(service.ship(UUID_SO)).rejects.toThrow(BadRequestException);
    });

    it('should throw when delivering non-Shipped order', async () => {
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Draft' });
      await expect(service.deliver(UUID_SO)).rejects.toThrow(BadRequestException);
    });

    it('should throw when closing non-Delivered order', async () => {
      repo.findOne.mockResolvedValue({ ...mockOrder, status: 'Draft' });
      await expect(service.close(UUID_SO)).rejects.toThrow(BadRequestException);
    });
  });

  describe('C3 / C4 — audited Sales Order lifecycle', () => {
    const REASON = 'Customer withdrew the order in writing';
    const adminReq = { user: { roles: [{ name: 'Administrator', roleCode: 'ADMIN' }] } };
    const userReq = { user: { roles: [{ name: 'Sales Officer', roleCode: 'SALES' }] } };

    /** In-memory stand-in for the SQL the lifecycle and fulfilment code runs. */
    const setup = (opts: {
      order: any;
      dnLines?: any[];
      productionOrders?: any[];
      packingEntries?: number;
      invoices?: string[];
      deliveries?: any[];
    }) => {
      const writes: Array<{ sql: string; params: any[] }> = [];
      const audits: any[][] = [];
      const db = { status: opts.order.status, items: new Map<string, any>() };
      (opts.order.items || []).forEach((it: any) => db.items.set(it.id, { ...it }));
      const query = jest.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes('INSERT INTO activity_logs')) { audits.push(params); return []; }
        if (sql.startsWith('UPDATE erp_sales.sales_order_items')) { db.items.get(params[0]).shippedQuantity = params[1]; db.items.get(params[0]).status = params[2]; return []; }
        if (sql.includes('UPDATE erp_sales.sales_orders SET status')) {
          const m = sql.match(/status = '([A-Za-z]+)'/);
          db.status = m ? m[1] : params[1];
          writes.push({ sql, params });
          return [];
        }
        if (sql.startsWith('UPDATE') ) { writes.push({ sql, params }); return []; }
        if (sql.includes('FROM erp_sales.sales_orders WHERE id = $1 FOR UPDATE')) {
          return [{ id: opts.order.id, company_id: opts.order.companyId, order_number: opts.order.orderNumber, status: db.status }];
        }
        if (sql.includes('FROM erp_sales.sales_delivery_lines l')) return opts.dnLines || [];
        if (sql.includes('FROM erp_sales.sales_order_items WHERE sales_order_id')) {
          return Array.from(db.items.values()).map((it: any, i: number) => ({ id: it.id, item_id: it.itemId, quantity: it.quantity, line_number: i + 1 }));
        }
        if (sql.includes('FROM production_orders')) return opts.productionOrders || [];
        if (sql.includes('FROM production_entries')) return [{ n: opts.packingEntries || 0 }];
        if (sql.includes('FROM erp_sales.sales_invoices')) return (opts.invoices || []).map((n) => ({ invoice_no: n }));
        return [];
      });
      const manager: any = { query, queryRunner: { isTransactionActive: true } };
      (repo as any).manager = { query, transaction: jest.fn(async (cb: any) => cb(manager)) };
      repo.findOne.mockImplementation(async () => ({ ...opts.order, status: db.status, items: Array.from(db.items.values()) }));
      ((service as any).deliveryRepo.find as jest.Mock).mockResolvedValue(opts.deliveries || []);
      return { db, writes, audits };
    };
    const confirmedDn = { id: 'dn-1', deliveryNumber: 'DN-2026-00001', salesOrderId: UUID_SO, status: 'CONFIRMED', lines: [] };

    it('cancel requires a reason', async () => {
      setup({ order: { ...mockOrder, status: 'Confirmed' } });
      await expect(service.cancel(UUID_SO, UUID_USER)).rejects.toThrow(/reason of at least/);
    });

    it('a regular user cancels an order with no downstream links; status and audit are written together', async () => {
      const { db, audits } = setup({ order: { ...mockOrder, status: 'Confirmed' } });
      const result = await service.cancel(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, userReq);
      expect(result.status).toBe('Cancelled');
      expect(db.status).toBe('Cancelled');
      expect(audits[0]).toEqual(expect.arrayContaining(['SALES_ORDER_CANCELLED', 'SALES_ORDER', UUID_SO]));
    });

    it('blocks a regular user from cancelling an order with dispatched deliveries or active production / packing', async () => {
      setup({ order: { ...mockOrder, status: 'Processing' }, deliveries: [confirmedDn] });
      await expect(service.cancel(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, userReq)).rejects.toThrow(ForbiddenException);
      setup({ order: { ...mockOrder, status: 'Processing', items: [{ id: 'soi-1', itemId: 'it-1', quantity: 10 }] }, productionOrders: [{ id: 'po-1', order_number: 'PRD-1', status: 'IN_PROGRESS' }] });
      await expect(service.cancel(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, userReq)).rejects.toThrow(ForbiddenException);
      setup({ order: { ...mockOrder, status: 'Processing' }, packingEntries: 3 });
      await expect(service.cancel(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, userReq)).rejects.toThrow(ForbiddenException);
    });

    it('an Administrator must confirm the forced action, then cancels and cascades draft documents in one transaction', async () => {
      const draftDn = { id: 'dn-2', deliveryNumber: 'DN-2026-00002', salesOrderId: UUID_SO, status: 'DRAFT', lines: [] };
      setup({ order: { ...mockOrder, status: 'Processing' }, deliveries: [confirmedDn, draftDn] });
      await expect(service.cancel(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, adminReq)).rejects.toThrow(/Confirm the forced action/);

      const { db, writes, audits } = setup({ order: { ...mockOrder, status: 'Processing' }, deliveries: [confirmedDn, draftDn] });
      await service.cancel(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON, forceCascade: true }, adminReq);
      expect(db.status).toBe('Cancelled');
      expect(writes.some((w) => w.sql.includes('erp_sales.sales_deliveries') && w.params[0] === 'dn-2')).toBe(true);
      expect(audits[0]).toEqual(expect.arrayContaining(['ADMIN_SALES_ORDER_CANCELLED']));
      expect(String(audits[0][6])).toContain('DN-2026-00001');
    });

    it('refuses to cancel an invoiced order', async () => {
      setup({ order: { ...mockOrder, status: 'Processing' }, invoices: ['SI-2026-0001'] });
      await expect(service.cancel(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON, forceCascade: true }, adminReq)).rejects.toThrow(/invoiced/);
    });

    it('Delivered -> Closed for any user; short-close of an open order is Administrator only with a reason', async () => {
      let ctx = setup({ order: { ...mockOrder, status: 'Delivered' } });
      await service.close(UUID_SO, UUID_USER, undefined, undefined, {}, userReq);
      expect(ctx.db.status).toBe('Closed');

      setup({ order: { ...mockOrder, status: 'Processing' } });
      await expect(service.close(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, userReq)).rejects.toThrow(ForbiddenException);
      ctx = setup({ order: { ...mockOrder, status: 'Processing' } });
      await service.close(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, adminReq);
      expect(ctx.db.status).toBe('Closed');
      expect(ctx.audits[0]).toEqual(expect.arrayContaining(['SALES_ORDER_CLOSED']));
    });

    it('reopen is Administrator only and re-derives the status from dispatched deliveries', async () => {
      const items = [{ id: 'soi-1', itemId: 'it-1', quantity: 100, shippedQuantity: 0 }];
      setup({ order: { ...mockOrder, status: 'Cancelled', items } });
      await expect(service.reopen(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, userReq)).rejects.toThrow(ForbiddenException);

      const { db, audits } = setup({
        order: { ...mockOrder, orderNumber: 'SOC-2026-05810', status: 'Cancelled', items },
        dnLines: [{ item_id: 'it-1', qty: 40, description: 'Spoke [SOC: SOC-2026-5810]', sales_order_id: null }],
      });
      await service.reopen(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, adminReq);
      expect(db.status).toBe('Processing');
      expect(db.items.get('soi-1')).toEqual(expect.objectContaining({ shippedQuantity: 40, status: 'Partial' }));
      expect(audits[0]).toEqual(expect.arrayContaining(['ADMIN_SALES_ORDER_REOPENED']));
    });

    it('revert re-derives shipped quantities from dispatched deliveries (SOC numbers normalised)', async () => {
      const items = [
        { id: 'soi-1', itemId: 'ccd-fgr-001', quantity: 24500, shippedQuantity: 24500, status: 'Delivered' },
        { id: 'soi-2', itemId: 'ccd-fgr-011', quantity: 144500, shippedQuantity: 144500, status: 'Delivered' },
      ];
      const { db } = setup({
        order: { ...mockOrder, orderNumber: 'SOC-2026-05298', status: 'Delivered', items },
        deliveries: [confirmedDn],
        dnLines: [
          { item_id: 'ccd-fgr-001', qty: 24500, description: '5 MM PVC [SOC: SOC-2026-05298]', sales_order_id: UUID_SO },
          { item_id: 'ccd-fgr-001', qty: 5500, description: '5 MM PVC [SOC: SOC-2026-05555]', sales_order_id: UUID_SO },
          { item_id: 'ccd-fgr-011', qty: 25500, description: '7 MM PVC [SOC: SOC-2026-5298]', sales_order_id: UUID_SO },
        ],
      });
      await service.revertDeliveredOrder(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON, forceCascade: true }, adminReq);
      expect(db.status).toBe('Processing');
      expect(db.items.get('soi-1')).toEqual(expect.objectContaining({ shippedQuantity: 24500, status: 'Delivered' }));
      expect(db.items.get('soi-2')).toEqual(expect.objectContaining({ shippedQuantity: 25500, status: 'Partial' }));
    });

    it('recycles a Draft order and stamps who did it', async () => {
      const { writes } = setup({ order: { ...mockOrder, status: 'Draft' } });
      const result = await service.remove(UUID_SO, UUID_USER, UUID_COMPANY);
      expect(result.deletedAt).toBeInstanceOf(Date);
      expect(result.deletedBy).toBe(UUID_USER);
      expect(writes.some((w) => w.sql.includes('deleted_at = NOW()'))).toBe(true);
    });

    it('a regular user cannot recycle a committed order; an Administrator can, once nothing is dispatched', async () => {
      for (const status of ['Confirmed', 'Processing', 'Delivered', 'Closed', 'Cancelled']) {
        setup({ order: { ...mockOrder, status } });
        await expect(service.remove(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, userReq)).rejects.toThrow(BadRequestException);
      }
      setup({ order: { ...mockOrder, status: 'Processing' }, deliveries: [confirmedDn] });
      await expect(service.remove(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, adminReq)).rejects.toThrow(/dispatched delivery notes/);
      const { audits } = setup({ order: { ...mockOrder, status: 'Cancelled' } });
      await service.remove(UUID_SO, UUID_USER, undefined, undefined, { reason: REASON }, adminReq);
      expect(audits[0]).toEqual(expect.arrayContaining(['ADMIN_SALES_ORDER_DELETED']));
    });
  });

  describe('findAll — global multi-page server-side sorting', () => {
    it('applies ORDER BY across all filtered rows BEFORE LIMIT/OFFSET and preserves hydrated ID order', async () => {
      const sqlCalls: Array<{ sql: string; params: any[] }> = [];
      const orderHigh: SalesOrder = { ...mockOrder, id: 'b0000000-0000-0000-0000-000000000002', orderNumber: 'SOC-2026-05900', totalAmount: 16254500 };
      const orderLow: SalesOrder = { ...mockOrder, id: 'b0000000-0000-0000-0000-000000000003', orderNumber: 'SOC-2026-05801', totalAmount: 120000 };

      (repo as any).manager = {
        query: jest.fn(async (sql: string, params: any[]) => {
          sqlCalls.push({ sql, params });
          if (sql.includes('COUNT(so.id)')) return [{ total: 42 }];
          return [{ id: orderHigh.id }, { id: orderLow.id }];
        }),
      };
      // Return hydrated rows in reverse order to verify ID-order preservation
      repo.find.mockResolvedValue([orderLow, orderHigh]);

      const res = await service.findAll({
        companyId: UUID_COMPANY,
        page: 1,
        limit: 20,
        sortBy: 'totalAmount',
        sortOrder: 'DESC',
      });

      expect(res.total).toBe(42);
      expect(res.data.map((r) => r.id)).toEqual([orderHigh.id, orderLow.id]);
      const pageQuery = sqlCalls.find((c) => c.sql.includes('ORDER BY'));
      expect(pageQuery).toBeDefined();
      expect(pageQuery!.sql).toContain('COALESCE(so.total_amount, 0) DESC');
      expect(pageQuery!.sql).toMatch(/ORDER BY[\s\S]+LIMIT \$2 OFFSET \$3/);
      expect(pageQuery!.params).toEqual([UUID_COMPANY, 20, 0]);
    });

    it('supports sorting by orderDate, orderNumber (natural), division, customer, and totalQty', async () => {
      const executedSql: string[] = [];
      (repo as any).manager = {
        query: jest.fn(async (sql: string) => {
          executedSql.push(sql);
          if (sql.includes('COUNT(so.id)')) return [{ total: 1 }];
          return [{ id: mockOrder.id }];
        }),
      };
      repo.find.mockResolvedValue([mockOrder]);

      for (const [sortBy, expectedFragment] of [
        ['orderDate', 'so.order_date ASC NULLS LAST'],
        ['orderNumber', "SUBSTRING(so.order_number FROM '([0-9]+)$')"],
        ['division', "LOWER(COALESCE(division.name, '')) ASC"],
        ['customer', "LOWER(COALESCE(customer.company_name, '')) ASC"],
        ['totalQty', 'SELECT SUM(soi.quantity) FROM erp_sales.sales_order_items soi'],
      ] as const) {
        executedSql.length = 0;
        await service.findAll({ companyId: UUID_COMPANY, page: 2, limit: 20, sortBy, sortOrder: 'ASC' });
        const pageSql = executedSql.find((s) => s.includes('ORDER BY')) || '';
        expect(pageSql).toContain(expectedFragment);
      }
    });
  });
});
