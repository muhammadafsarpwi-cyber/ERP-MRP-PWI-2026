import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { SalesDeliveryService } from './sales-delivery.service';
import { findPackingShortfalls, positionFrom, toGrs } from './sales-delivery-packing-gate';

/**
 * SOC Packing Checkpoint (hard gate) on Sales Delivery create / confirm.
 * Case from the field: DN-2026-00038 shipped 50 GRS of SPI-FG-SPK-002 for
 * Swabi Autos SOC-2026-05826 while 0 cartons were packed for that SOC.
 */
describe('SalesDeliveryService - SOC packing checkpoint', () => {
  const COMPANY = '22222222-2222-2222-2222-222222222222';
  const CUSTOMER = '44444444-4444-4444-4444-444444444444';
  const ORDER = '55555555-5555-5555-5555-555555555555';
  const ITEM = '66666666-6666-6666-6666-666666666666';
  const UOM_GRS = '77777777-7777-7777-7777-777777777777';
  const DN_ID = '11111111-1111-1111-1111-111111111111';
  const SOC = 'SOC-2026-05826';

  const regularUser = { user: { id: 'u-1' }, erpUser: { id: 'u-1', roles: [{ name: 'Dispatch Officer' }] } };
  const plainAdmin = { user: { id: 'u-2' }, erpUser: { id: 'u-2', roles: [{ name: 'Administrator', code: 'ADMIN' }] } };
  const superAdmin = { user: { id: 'u-3' }, erpUser: { id: 'u-3', roles: [{ name: 'Super Administrator', code: 'SUPER_ADMIN' }] } };

  function setup(opts: { packedGrs: number; dispatchedGrs?: number }) {
    const audit: any[] = [];
    const query = jest.fn(async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO activity_logs')) {
        audit.push(params);
        return [];
      }
      if (sql.includes('erp_sales.sales_delivery_lines')) {
        return opts.dispatchedGrs
          ? [{ header_soc: SOC, item_id: ITEM, description: 'Spoke', qty: opts.dispatchedGrs, uom_code: 'GRS', pkg_size: 10 }]
          : [];
      }
      if (sql.includes('HAND-PACK')) {
        return [{ id: ITEM, item_code: 'SPI-FG-SPK-002', name: '250X17 Inn / Out Spoke Butted__CD-250X17 Nipple', packed_item: true }];
      }
      return [];
    });
    const repo: any = {
      manager: { query, transaction: jest.fn(async () => true) },
      create: jest.fn((v: any) => ({ ...v })),
      save: jest.fn(async (v: any) => ({ id: DN_ID, ...v })),
    };
    const lineRepo: any = {
      create: jest.fn((v: any) => ({ ...v })),
      save: jest.fn(async (v: any) => v),
      find: jest.fn(async () => [
        { id: 'l-1', lineNumber: 1, itemId: ITEM, uomId: UOM_GRS, quantity: 50, description: `Spoke (5 Carton x 10 GRS) [SOC: ${SOC}]` },
      ]),
    };
    const orderRepo: any = { findOne: jest.fn(async () => ({ id: ORDER, orderNumber: SOC, status: 'Processing' })), save: jest.fn() };
    const itemRepo: any = {
      find: jest.fn(async () => [
        { id: ITEM, itemCode: 'SPI-FG-SPK-002', name: '250X17 Inn / Out Spoke Butted__CD-250X17 Nipple', packagingSize: 10, salesUom: { code: 'GRS' } },
      ]),
    };
    const uomRepo: any = { find: jest.fn(async () => [{ id: UOM_GRS, code: 'GRS' }]) };
    const productionEntryService: any = {
      findPackingSocSummaries: jest.fn(async () =>
        opts.packedGrs > 0
          ? { [SOC]: { [ITEM]: { packedCartons: opts.packedGrs / 10, packedGross: opts.packedGrs, packedPcs: opts.packedGrs * 144 } } }
          : {},
      ),
    };
    const service = new SalesDeliveryService(
      repo,
      lineRepo,
      { findOne: jest.fn(async () => ({ id: CUSTOMER })) } as any,
      orderRepo,
      { find: jest.fn(async () => []), save: jest.fn() } as any,
      {} as any,
      itemRepo,
      uomRepo,
      {} as any,
      {} as any,
      {} as any,
      undefined,
      undefined,
      undefined,
      productionEntryService,
    );
    jest.spyOn(service as any, 'generateDeliveryNumber').mockResolvedValue('DN-2026-09999');
    jest.spyOn(service, 'findOne').mockImplementation(async () => ({
      id: DN_ID,
      companyId: COMPANY,
      customerId: CUSTOMER,
      salesOrderId: ORDER,
      deliveryNumber: 'DN-2026-09999',
      status: 'DELIVERED',
      warehouseId: '88888888-8888-8888-8888-888888888888',
      totalAmount: 0,
    }) as any);
    const dto = {
      companyId: COMPANY,
      customerId: CUSTOMER,
      salesOrderId: ORDER,
      lines: [{ itemId: ITEM, uomId: UOM_GRS, quantity: 50, unitPrice: 100, description: `Spoke (5 Carton x 10 GRS) [SOC: ${SOC}]` }],
    };
    return { service, dto, audit, repo, productionEntryService };
  }

  it('blocks a regular user from creating a delivery when the SOC has 0 packed', async () => {
    const { service, dto, repo } = setup({ packedGrs: 0 });
    const err = await service.create(dto, 'u-1', regularUser).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toEqual(
      expect.objectContaining({
        code: 'SOC_PACKING_SHORTFALL',
        message:
          'Insufficient packed stock for SOC SOC-2026-05826, item SPI-FG-SPK-002: Packed 0 GRS, Already Dispatched 0 GRS, Available 0 GRS (Requested 50 GRS).',
      }),
    );
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('blocks a regular user from confirming when packed minus already dispatched is too low', async () => {
    // 60 GRS packed, 20 GRS already dispatched on another DN -> 40 available, 50 requested.
    const { service, repo } = setup({ packedGrs: 60, dispatchedGrs: 20 });
    const err = await service.confirm(DN_ID, 'u-1', COMPANY, undefined, undefined, regularUser).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse().message).toBe(
      'Insufficient packed stock for SOC SOC-2026-05826, item SPI-FG-SPK-002: Packed 60 GRS, Already Dispatched 20 GRS, Available 40 GRS (Requested 50 GRS).',
    );
    expect(repo.manager.transaction).not.toHaveBeenCalled();
  });

  it('lets a regular user deliver when the SOC has enough packed stock', async () => {
    const { service, dto, repo, audit } = setup({ packedGrs: 150 });
    await expect(service.create(dto, 'u-1', regularUser)).resolves.toBeDefined();
    expect(repo.save).toHaveBeenCalled();

    const confirmCase = setup({ packedGrs: 150, dispatchedGrs: 100 });
    await expect(confirmCase.service.confirm(DN_ID, 'u-1', COMPANY, undefined, undefined, regularUser)).resolves.toBeDefined();
    expect(confirmCase.repo.manager.transaction).toHaveBeenCalled();
    expect(audit).toHaveLength(0);
  });

  it('never lets a regular user or a plain Administrator bypass, even with an override reason', async () => {
    const reason = { packingOverride: true, packingOverrideReason: 'Customer truck waiting at the gate' };
    const a = setup({ packedGrs: 0 });
    await expect(a.service.create({ ...a.dto, ...reason }, 'u-1', regularUser)).rejects.toBeInstanceOf(ForbiddenException);
    const b = setup({ packedGrs: 0 });
    await expect(b.service.create({ ...b.dto, ...reason }, 'u-2', plainAdmin)).rejects.toBeInstanceOf(ForbiddenException);
    const c = setup({ packedGrs: 0 });
    await expect(c.service.confirm(DN_ID, 'u-2', COMPANY, undefined, reason, plainAdmin)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(c.repo.manager.transaction).not.toHaveBeenCalled();
  });

  it('lets only a Super Administrator with an explicit reason bypass, logging ADMIN_OVERRIDE_DISPATCH', async () => {
    const noReason = setup({ packedGrs: 0 });
    await expect(
      noReason.service.create({ ...noReason.dto, packingOverride: true, packingOverrideReason: 'urgent' }, 'u-3', superAdmin),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(noReason.repo.save).not.toHaveBeenCalled();

    const reason = 'Emergency: SOC-2026-05826 packing entry to be posted by the packing supervisor today';
    const onCreate = setup({ packedGrs: 0 });
    await onCreate.service.create({ ...onCreate.dto, packingOverride: true, packingOverrideReason: reason }, 'u-3', superAdmin);
    expect(onCreate.repo.save).toHaveBeenCalled();
    expect(onCreate.audit).toHaveLength(1);
    const [, , action, targetType, targetId, targetName, details] = onCreate.audit[0];
    expect([action, targetType, targetId, targetName]).toEqual(['ADMIN_OVERRIDE_DISPATCH', 'SALES_DELIVERY', DN_ID, 'DN-2026-09999']);
    expect(details).toContain(reason);
    expect(details).toContain('Packed 0 GRS');

    const onConfirm = setup({ packedGrs: 0 });
    await onConfirm.service.confirm(
      DN_ID,
      'u-3',
      COMPANY,
      undefined,
      { packingOverride: true, packingOverrideReason: reason },
      superAdmin,
    );
    expect(onConfirm.repo.manager.transaction).toHaveBeenCalled();
    expect(onConfirm.audit.map((p) => p[2])).toEqual(['ADMIN_OVERRIDE_DISPATCH']);
  });

  it('does not gate items that are not packed through Daily Packing Entry', async () => {
    const { service, dto, repo } = setup({ packedGrs: 0 });
    (repo.manager.query as jest.Mock).mockImplementation(async (sql: string) =>
      sql.includes('HAND-PACK') ? [{ id: ITEM, item_code: 'CCD-FGR-001', name: '5 MM Control Cable', packed_item: false }] : [],
    );
    await expect(service.create(dto, 'u-1', regularUser)).resolves.toBeDefined();
  });
});

describe('SOC packing checkpoint helpers', () => {
  it('converts line units to GRS and adds several lines of the same SOC and item', () => {
    expect(toGrs(50, 'GRS')).toBe(50);
    expect(toGrs(7200, 'PCS')).toBe(50);
    expect(toGrs(5, 'CTN', 10)).toBe(50);
    expect(toGrs(100, 'M')).toBeNull();
    const shortfalls = findPackingShortfalls(
      [
        { socNo: 'SOC-2026-05831', itemId: 'i', itemCode: 'SPI-FG-SPK-002', requestedGrs: 1000 },
        { socNo: 'SOC-2026-5831', itemId: 'i', itemCode: 'SPI-FG-SPK-002', requestedGrs: 500 },
      ],
      () => positionFrom(1450, 0),
    );
    expect(shortfalls.map((s) => [s.requestedGrs, s.availableGrs])).toEqual([[1500, 1450]]);
    expect(findPackingShortfalls([{ socNo: 'S', itemId: 'i', itemCode: 'X', requestedGrs: 1450 }], () => positionFrom(1450, 0))).toEqual([]);
  });
});
