import { PurchaseOrderService, computePurchaseOrderTotals } from './purchase-order.service';

/**
 * C1 - Purchase Order header totals must never string-concatenate.
 * C4 - Import shipment stage must not read "Order Placed" while the PO is a DRAFT.
 */
describe('PurchaseOrderService - totals & import stage', () => {
  describe('computePurchaseOrderTotals', () => {
    it('adds numeric-string Postgres values instead of concatenating them (10x bug)', () => {
      // Exactly the stored shape that inflated PO-2026-1117 to 237,888,000.
      const t = computePurchaseOrderTotals(20160000, '18.00', '0.00', '0.000000');
      expect(t.taxAmount).toBe(3628800);
      expect(t.totalAmount).toBe(23788800);
      expect(typeof t.totalAmount).toBe('number');
    });

    it('applies discount and a non-zero string shipping cost arithmetically', () => {
      const t = computePurchaseOrderTotals('1000.000000', '18', '10', '250.500000');
      expect(t.subtotal).toBe(1000);
      expect(t.taxAmount).toBe(180);
      expect(t.discountAmount).toBe(100);
      expect(t.totalAmount).toBe(1330.5);
    });

    it('treats missing values as zero', () => {
      expect(computePurchaseOrderTotals(500, undefined, null, undefined).totalAmount).toBe(500);
    });
  });

  const makeService = (stored: any) => {
    const saved: any[] = [];
    const repo: any = {
      findOne: jest.fn(async () => ({ ...stored })),
      save: jest.fn(async (po: any) => {
        saved.push({ ...po });
        return po;
      }),
      create: jest.fn((po: any) => ({ id: 'po-new', ...po })),
      duplicate: null as any,
      createQueryBuilder: jest.fn(() => {
        const qb: any = {
          where: jest.fn(() => qb),
          andWhere: jest.fn(() => qb),
          getOne: jest.fn(async () => repo.duplicate),
        };
        return qb;
      }),
      manager: {
        query: jest.fn().mockResolvedValue([]),
        findOne: jest.fn().mockResolvedValue(null),
        save: jest.fn((_entity: any, po: any) => repo.save(po)),
        transaction: jest.fn(async (run: any) => run(repo.manager)),
      },
    };
    const lineRepo: any = {
      find: jest.fn().mockResolvedValue([
        { id: 'line-1', lineNumber: 1, itemId: 'item-1', uomId: 'uom-1', quantity: 100, unitPrice: 10, receivedQuantity: 0 },
      ]),
      create: jest.fn((l: any) => l),
      save: jest.fn(async (l: any) => ({ id: l.id || 'line-1', ...l })),
      delete: jest.fn(),
    };
    const importRepo: any = { save: jest.fn(), create: jest.fn((x: any) => x) };
    const service = new PurchaseOrderService(repo, lineRepo, importRepo);
    jest.spyOn(service, 'findOne').mockImplementation(async () => (saved[saved.length - 1] || stored) as any);
    return { service, repo, saved };
  };

  it('update() with lines stores the true total when DB numerics arrive as strings', async () => {
    const { service, saved } = makeService({
      id: 'po-1', companyId: 'c-1', poCode: 'PO-1', status: 'DRAFT', divisionId: 'd-1',
      taxPercent: '18.00', discountPercent: '0.00', shippingCost: '0.000000',
    });
    await service.update('po-1', {
      lines: [{ itemId: 'item-1', uomId: 'uom-1', quantity: 100, unitPrice: 10, lineNumber: 1 }],
    } as any);
    const final = saved[saved.length - 1];
    expect(final.subtotal).toBe(1000);
    expect(final.taxAmount).toBe(180);
    expect(final.totalAmount).toBe(1180);
  });

  it('update() re-derives totals when only shipping changes (no lines sent)', async () => {
    const { service, saved } = makeService({
      id: 'po-1', companyId: 'c-1', poCode: 'PO-1', status: 'DRAFT', divisionId: 'd-1',
      subtotal: '1000.000000', taxPercent: '18.00', discountPercent: '0.00', shippingCost: '0.000000',
    });
    await service.update('po-1', { shippingCost: 50 } as any);
    expect(saved[saved.length - 1].totalAmount).toBe(1230);
  });

  it('create() leaves an IMPORT PO without "Order Placed" while it is a DRAFT', async () => {
    const { service, repo } = makeService({});
    repo.findOne.mockResolvedValueOnce(null);
    await service.create({
      companyId: 'c-1', divisionId: 'd-1', poCode: 'PO-NEW', supplierId: 's-1', purchaseOrigin: 'IMPORT', currencyCode: 'PKR', importStage: 'ORDER_PLACED',
    } as any);
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'DRAFT', importStage: null }));
  });

  it('approve() starts import tracking at ORDER_PLACED', async () => {
    const { service, repo } = makeService({});
    (service.findOne as jest.Mock).mockResolvedValueOnce({
      id: 'po-1', status: 'SUBMITTED', purchaseOrigin: 'IMPORT', importStage: null,
    });
    await service.approve('po-1', 'user-1');
    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'APPROVED', importStage: 'ORDER_PLACED' }));
  });

  it('C7 - approve() refuses a foreign-currency PO without an exchange rate', async () => {
    const { service } = makeService({});
    (service.findOne as jest.Mock).mockResolvedValueOnce({
      id: 'po-1', poCode: 'PO-CNY', status: 'SUBMITTED', purchaseOrigin: 'IMPORT', currencyCode: 'CNY', exchangeRate: null,
    });
    await expect(service.approve('po-1', 'user-1')).rejects.toThrow(/exchange rate to PKR/);
  });

  it('C7 - item cost_price is written in PKR (converted) and never as a raw CNY figure', async () => {
    const { service, repo } = makeService({});
    repo.findOne.mockResolvedValueOnce(null);
    await service.create({
      companyId: 'c-1', divisionId: 'd-1', poCode: 'PO-CNY', supplierId: 's-1', purchaseOrigin: 'IMPORT', currencyCode: 'CNY', exchangeRate: 40,
      lines: [{ itemId: 'item-1', uomId: 'uom-1', quantity: 10, unitPrice: 3 }],
    } as any);
    expect(repo.manager.query).toHaveBeenCalledWith(expect.stringContaining('UPDATE items SET cost_price'), [120, 'item-1', 'uom-1']);

    repo.manager.query.mockClear();
    repo.findOne.mockResolvedValueOnce(null);
    await service.create({
      companyId: 'c-1', divisionId: 'd-1', poCode: 'PO-USD', supplierId: 's-1', purchaseOrigin: 'IMPORT', currencyCode: 'USD',
      lines: [{ itemId: 'item-1', uomId: 'uom-1', quantity: 10, unitPrice: 3 }],
    } as any);
    expect(repo.manager.query).not.toHaveBeenCalledWith(expect.stringContaining('UPDATE items SET cost_price'), expect.anything());
  });

  describe('PO Number (division-prefixed, editable)', () => {
    it('create() accepts a custom PO Number, trimming whitespace', async () => {
      const { service, repo } = makeService({});
      await service.create({ companyId: 'c-1', divisionId: 'd-1', poNumber: '  PO-SPD-2026-0042  ', supplierId: 's-1' } as any);
      expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ poCode: 'PO-SPD-2026-0042' }));
      expect(repo.create.mock.calls[0][0]).not.toHaveProperty('poNumber');
    });

    it('create() rejects a PO Number already used in the same company', async () => {
      const { service, repo } = makeService({});
      repo.manager.query.mockImplementation(async (sql: string) =>
        sql.includes('FROM purchase_orders') ? [{ last: 0, codeUsed: true, sequenceUsed: false }] : [],
      );
      await expect(
        service.create({ companyId: 'c-1', divisionId: 'd-1', poNumber: 'PO-SPECIAL', supplierId: 's-1' } as any),
      ).rejects.toThrow(/already in use/);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('create() generates the division-prefixed number when none is entered', async () => {
      const { service, repo } = makeService({});
      repo.manager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM divisions')) return [{ name: 'Spoke Division', division_code: 'DIV-001-SPI' }];
        if (sql.includes('FROM purchase_orders')) return [{ last: 7, codeUsed: false, sequenceUsed: false }];
        return [];
      });
      await service.create({ companyId: 'c-1', divisionId: 'd-1', supplierId: 's-1' } as any);
      expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ poCode: expect.stringMatching(/^PO-SPD-\d{8}-0008$/) }));
    });

    it('update() rejects changing to a PO Number used by another order', async () => {
      const { service, repo } = makeService({ id: 'po-1', companyId: 'c-1', poCode: 'PO-1', status: 'DRAFT' });
      repo.duplicate = { id: 'po-2', poCode: 'PO-CCD-2026-0001' };
      await expect(service.update('po-1', { poNumber: 'PO-CCD-2026-0001' } as any)).rejects.toThrow(/already used/);
    });
  });
  describe('Division is mandatory', () => {
    it('create() rejects a PO with no division and no warehouse division', async () => {
      const { service, repo } = makeService({});
      repo.findOne.mockResolvedValueOnce(null);
      await expect(service.create({ companyId: 'c-1', poCode: 'PO-X', supplierId: 's-1' } as any)).rejects.toThrow(
        /Division is required/,
      );
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('create() derives the division from the target warehouse when omitted', async () => {
      const { service, repo } = makeService({});
      repo.findOne.mockResolvedValueOnce(null);
      repo.manager.query.mockImplementation(async (sql: string) =>
        sql.includes('FROM warehouses') ? [{ division_id: 'div-wh' }] : [],
      );
      await service.create({ companyId: 'c-1', poCode: 'PO-X', supplierId: 's-1', warehouseId: 'wh-1' } as any);
      expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ divisionId: 'div-wh' }));
    });

    it('update() rejects clearing the division', async () => {
      const { service } = makeService({ id: 'po-1', companyId: 'c-1', poCode: 'PO-1', status: 'DRAFT', divisionId: 'd-1' });
      await expect(service.update('po-1', { divisionId: '' } as any)).rejects.toThrow(/Division is required/);
    });

    it('update() backfills a legacy PO division from its warehouse', async () => {
      const { service, repo, saved } = makeService({ id: 'po-1', companyId: 'c-1', poCode: 'PO-1', status: 'DRAFT', warehouseId: 'wh-1', divisionId: null });
      repo.manager.query.mockImplementation(async (sql: string) =>
        sql.includes('FROM warehouses') ? [{ division_id: 'div-wh' }] : [],
      );
      await service.update('po-1', { notes: 'x' } as any);
      expect(saved[saved.length - 1].divisionId).toBe('div-wh');
    });
  });
});
