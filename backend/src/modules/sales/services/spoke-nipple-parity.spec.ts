import * as fs from 'fs';
import * as path from 'path';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { SalesAnalyticsService } from './sales-analytics.service';
import {
  SalesOrder, SalesOrderItem,
  SalesDelivery, SalesDeliveryLine,
  SalesInvoice,
  SalesQuotation,
  SalesReturn, SalesReturnLine,
  SalesCustomer,
} from '../entities';
import { ProductionOrder } from '../../production/entities/production-order.entity';
import { InventoryBalance } from '../../inventory/entities/inventory-balance.entity';
import { CustomerLedgerEntry } from '../../customer/entities/customer-ledger.entity';
import { Item, ItemType } from '../../item/entities/item.entity';
import { Customer } from '../../customer/entities/customer.entity';
import { CustomerLedgerService } from '../../customer/services/customer-ledger.service';
import {
  buildSocNoIndex,
  classifyPackingBatch,
  computeSocPositionByItem,
  deliveryLineSocTag,
  resolveDeliveryLineOrderId,
  isOpenWithoutNipplePacking,
  normalizeSocNo,
  packedAgainstOrders,
  reconcilePackedWithStock,
  socLinePendingQty,
} from './spoke-nipple-position.util';

/**
 * Cross-module parity for Spoke-Set / Nipple figures.
 *
 * The same fixture (and the same expected totals) is asserted in
 * frontend/src/utils/spokeNipplePosition.parity.test.ts against Customer
 * Analytics' reconcileCustomerSocContracts and the Nipple Demand card.
 * If either side changes a rule, one of the two suites fails.
 *
 * Fixture (GRS; packing/stock rows in PCS = GRS x 144), customer cu:
 *   SOC-2026-00101 Processing : SPK-006 ordered 1000, confirmed DN 300, DRAFT DN 200 (ignored)
 *                               SPK-001 ordered  500, confirmed DN 600 (over-delivered -> 0 pending)
 *                               SPK-010 not ordered, confirmed DN 100 (off-order -> reduces nothing)
 *   SOC-2026-00102 Delivered  : SPK-006 ordered  400, confirmed DN 350 (short-closed -> 0 pending)
 *   SOC-2026-00103 Cancelled  : SPK-006 ordered  900 (ignored)
 *   FGDW on hand (full sets)  : SPK-006 500, SPK-001 50, SPK-010 0
 *   Packing batches SPK-006:
 *     500 tagged "SOC-2026-101" (no zero padding)  -> SOC 00101
 *      60 shifted to SOC 00101 while still WITHOUT_NIPPLE (remarks rewritten) -> Without Nipple
 *     380 tagged SOC 00102 (Delivered, dispatched 400: takes 20 from SOC 00101's surplus)
 *      90 tagged SOC 00103 (Cancelled -> ignored)
 *     200 Safety full set + 100 Safety converted ("Nipple Added:") -> Safety records 300
 *     150 Safety WITHOUT_NIPPLE (15 CTN)          -> Without Nipple
 *   Packing batches SPK-001: 80 Without Nipple (8 CTN)
 *   Packing batches SPK-010: 100 Safety full set, but 0 on hand -> record excess 100
 * Expected:
 *   Pending           : SPK-006 700                                -> 700
 *   SOC Packed        : SPK-006 (500 - 20) - 300 = 180             -> 180  (== Customer Analytics Ready to Dispatch)
 *   Safety Stock      : SPK-006 300                                -> 300  (== Daily Packing Entry records)
 *   Other (unassigned): SPK-006 500-180-300 = 20, SPK-001 50       -> 70
 *   Packed w/ Nipple  : FGDW on hand 500 + 50 + 0                  -> 550  (== stock ledger)
 *   Record excess     : SPK-010 100                                -> 100
 *   Without Nipple    : SPK-006 150 + 60, SPK-001 80               -> 290  (23 CTN, 3 batches)
 *   125-S9 row: Balance to Pack = 700 - min(700, 500) = 200
 *   225X17 row: Pending 0, Packed 50 beyond orders, Balance 0
 */
export const PARITY_EXPECTED = {
  pendingTotal: 700,
  socPackedTotal: 180,
  safetyStockTotal: 300,
  unassignedTotal: 70,
  packedWithNippleTotal: 550,
  recordExcessTotal: 100,
  withoutNippleTotal: 290,
  withoutNippleCartons: 23,
  withoutNippleBatches: 3,
  s9BalanceToPack: 200,
};

describe('Spoke / Nipple cross-module parity', () => {
  it('backend and frontend rule files are byte-identical (no drift)', () => {
    const backendFile = path.resolve(__dirname, 'spoke-nipple-position.util.ts');
    const frontendFile = path.resolve(__dirname, '../../../../../frontend/src/utils/spokeNipplePosition.ts');
    const norm = (s: string) => s.replace(/\r\n/g, '\n');
    expect(fs.existsSync(frontendFile)).toBe(true);
    expect(norm(fs.readFileSync(frontendFile, 'utf8'))).toBe(norm(fs.readFileSync(backendFile, 'utf8')));
  });

  describe('canonical rules', () => {
    it('owes nothing on Delivered/Closed SOCs and clamps over-delivery to 0', () => {
      expect(socLinePendingQty('Delivered', 400, 350)).toBe(0);
      expect(socLinePendingQty('CLOSED', 400, 0)).toBe(0);
      expect(socLinePendingQty('Processing', 500, 600)).toBe(0);
      expect(socLinePendingQty('Confirmed', 1000, 300)).toBe(700);
    });

    it('classifies Without Nipple like the production service posts stock (mode or remarks, minus conversions)', () => {
      expect(isOpenWithoutNipplePacking({ packingMode: 'WITHOUT_NIPPLE', remarks: 'Status: WITHOUT_NIPPLE' })).toBe(true);
      expect(isOpenWithoutNipplePacking({ packingMode: null, remarks: 'Without Nipple: FG-NP-001 (30 GRS)' })).toBe(true);
      // Shifted to a customer SOC while still without nipples: still needs nipples, never received into FGDW
      expect(
        isOpenWithoutNipplePacking({
          packingMode: 'WITHOUT_NIPPLE',
          remarks: 'Customer: CROWN FIT | SOC: SOC-2026-05819 | Allocated from Safety Stock',
        }),
      ).toBe(true);
      expect(
        isOpenWithoutNipplePacking({ packingMode: 'WITHOUT_NIPPLE', remarks: 'Status: COMPLETED | Nipple Added: FG-NP-005' }),
      ).toBe(false);
      expect(
        isOpenWithoutNipplePacking({ packingMode: 'FULL_SET', remarks: 'SpokePackingMode: WITHOUT_NIPPLE | Nipple Added: FG-NP-005' }),
      ).toBe(false);
    });

    it('puts every packed batch in exactly one bucket', () => {
      expect(classifyPackingBatch({ remarks: 'Customer: SAFETY STOCK | SOC: SAFETY_STOCK | Status: WITHOUT_NIPPLE' })).toBe('WITHOUT_NIPPLE');
      expect(classifyPackingBatch({ remarks: 'Customer: Safety Stock | SOC: SAFETY-STOCK | Cartons: 48' })).toBe('SAFETY_STOCK');
      expect(classifyPackingBatch({ remarks: 'Customer: JT-Gold | SOC: SOC-2026-05820' })).toBe('SOC');
      expect(classifyPackingBatch({ packingMode: 'FULL_SET', remarks: 'Customer: CROWN | SOC: SOC-2026-05819 | [SHIFTED FROM SAFETY STOCK]' })).toBe('SOC');
      expect(normalizeSocNo('SOC-2026-5817')).toBe(normalizeSocNo('soc-2026-05817'));
    });

    it('Packed w/ Nipple always equals FGDW stock; records beyond it are reported, never counted', () => {
      expect(reconcilePackedWithStock(180, 300, 500)).toEqual({
        socPackedQty: 180, safetyStockQty: 300, unassignedQty: 20, packedWithNippleQty: 500, recordExcessQty: 0,
      });
      expect(reconcilePackedWithStock(1770, 2000, 2960)).toEqual({
        socPackedQty: 1770, safetyStockQty: 1190, unassignedQty: 0, packedWithNippleQty: 2960, recordExcessQty: 810,
      });
      expect(reconcilePackedWithStock(0, 100, 0).recordExcessQty).toBe(100);
    });

    it('Balance to Pack = Pending - packed applied to that spoke set', () => {
      expect(packedAgainstOrders(700, 500)).toEqual({ appliedQty: 500, beyondOrdersQty: 0, balanceToPackQty: 200 });
      expect(packedAgainstOrders(0, 480)).toEqual({ appliedQty: 0, beyondOrdersQty: 480, balanceToPackQty: 0 });
    });

    it('attributes a delivery line to the SOC written on the line, not the delivery header', () => {
      const idx = buildSocNoIndex([
        { orderId: 'A', orderNumber: 'SOC-2026-05805' },
        { orderId: 'B', orderNumber: 'SOC-2026-05813' },
      ]);
      expect(deliveryLineSocTag('250X17 Spoke (5 Carton x 10 GRS) [SOC: SOC-2026-05813]')).toBe('SOC-2026-05813');
      expect(resolveDeliveryLineOrderId('A', 'Spoke (5 CTN) [SOC: SOC-2026-5813]', idx)).toBe('B');
      expect(resolveDeliveryLineOrderId('A', 'Spoke (5 CTN)', idx)).toBe('A');
      expect(resolveDeliveryLineOrderId('A', 'Spoke [SOC: SOC-2099-00001]', idx)).toBe('A');
      const pos = computeSocPositionByItem(
        [
          { salesOrderId: 'A', orderStatus: 'Processing', itemKey: 'SPK-004', orderedQty: 3930 },
          { salesOrderId: 'B', orderStatus: 'Processing', itemKey: 'SPK-001', orderedQty: 2000 },
        ],
        [
          {
            salesOrderId: resolveDeliveryLineOrderId('A', '[SOC: SOC-2026-05813]', idx),
            deliveryStatus: 'CONFIRMED',
            itemKey: 'SPK-001',
            qty: 50,
          },
        ],
      );
      expect(pos.get('SPK-001')?.pendingQty).toBe(1950);
      expect(pos.get('SPK-004')?.pendingQty).toBe(3930);
    });

    it('ignores draft deliveries, cancelled SOCs and off-order deliveries', () => {
      const pos = computeSocPositionByItem(
        [
          { salesOrderId: 'A', orderStatus: 'Processing', itemKey: 'SPK-006', orderedQty: 1000 },
          { salesOrderId: 'A', orderStatus: 'Processing', itemKey: 'SPK-001', orderedQty: 500 },
          { salesOrderId: 'B', orderStatus: 'Delivered', itemKey: 'SPK-006', orderedQty: 400 },
          { salesOrderId: 'C', orderStatus: 'Cancelled', itemKey: 'SPK-006', orderedQty: 900 },
        ],
        [
          { salesOrderId: 'A', deliveryStatus: 'CONFIRMED', itemKey: 'SPK-006', qty: 300 },
          { salesOrderId: 'A', deliveryStatus: 'DRAFT', itemKey: 'SPK-006', qty: 200 },
          { salesOrderId: 'A', deliveryStatus: 'CONFIRMED', itemKey: 'SPK-001', qty: 600 },
          { salesOrderId: 'A', deliveryStatus: 'CONFIRMED', itemKey: 'SPK-010', qty: 100 },
          { salesOrderId: 'B', deliveryStatus: 'CONFIRMED', itemKey: 'SPK-006', qty: 350 },
        ],
      );
      expect(pos.get('SPK-006')?.pendingQty).toBe(700);
      expect(pos.get('SPK-001')?.pendingQty).toBe(0);
      expect(pos.has('SPK-010')).toBe(false);
    });
  });

  describe('SalesAnalyticsService (Nipple Demand & Stock Balance source)', () => {
    let service: SalesAnalyticsService;
    const COMPANY_ID = 'c0000000-0000-0000-0000-000000000001';

    const items = [
      { id: 'i-006', itemCode: 'SPI-FG-SPK-006', name: '300X17 S9 Inn / Out Spoke Straight__125-S9 Nipple' },
      { id: 'i-001', itemCode: 'SPI-FG-SPK-001', name: '250X17 Inn / Out Spoke Butted__225X17 Nipple' },
      { id: 'i-010', itemCode: 'SPI-FG-SPK-010', name: 'DS Front Inn / Out Spoke Straight__225X17 Nipple' },
      { id: 'i-np5', itemCode: 'FG-NP-005', name: '125-S9 Nipple' },
      { id: 'i-np1', itemCode: 'FG-NP-001', name: '225X17 Front Wheel Nipple' },
    ].map((i) => ({
      ...i,
      companyId: COMPANY_ID,
      itemType: ItemType.FINISHED_GOOD,
      isSellable: true,
      baseUom: { code: 'PCS' },
      salesUom: { code: 'GRS' },
    }));

    const orders = [
      { id: 'A', orderNumber: 'SOC-2026-00101', customerId: 'cu', status: 'Processing', companyId: COMPANY_ID, orderDate: '2026-11-01' },
      { id: 'B', orderNumber: 'SOC-2026-00102', customerId: 'cu', status: 'Delivered', companyId: COMPANY_ID, orderDate: '2026-10-01' },
      { id: 'C', orderNumber: 'SOC-2026-00103', customerId: 'cu', status: 'Cancelled', companyId: COMPANY_ID, orderDate: '2026-10-05' },
    ];
    const orderItems = [
      { id: 'l1', salesOrderId: 'A', itemId: 'i-006', quantity: 1000, shippedQuantity: 0 },
      { id: 'l2', salesOrderId: 'A', itemId: 'i-001', quantity: 500, shippedQuantity: 0 },
      { id: 'l3', salesOrderId: 'B', itemId: 'i-006', quantity: 400, shippedQuantity: 0 },
      { id: 'l4', salesOrderId: 'C', itemId: 'i-006', quantity: 900, shippedQuantity: 0 },
    ];
    const deliveries = [
      { id: 'd1', salesOrderId: 'A', status: 'CONFIRMED' },
      { id: 'd2', salesOrderId: 'A', status: 'DRAFT' },
      { id: 'd3', salesOrderId: 'B', status: 'CONFIRMED' },
    ];
    const deliveryLines = [
      { id: 'x1', deliveryId: 'd1', itemId: 'i-006', quantity: 300, lineTotal: 0 },
      { id: 'x2', deliveryId: 'd2', itemId: 'i-006', quantity: 200, lineTotal: 0 },
      { id: 'x3', deliveryId: 'd1', itemId: 'i-001', quantity: 600, lineTotal: 0 },
      { id: 'x4', deliveryId: 'd1', itemId: 'i-010', quantity: 100, lineTotal: 0 },
      { id: 'x5', deliveryId: 'd3', itemId: 'i-006', quantity: 350, lineTotal: 0 },
    ];
    const balances = [
      { id: 'b1', itemId: 'i-006', onHand: 500 * 144 },
      { id: 'b4', itemId: 'i-010', onHand: 0 },
      { id: 'b2', itemId: 'i-001', onHand: 50 * 144 },
      { id: 'b3', itemId: 'i-np5', onHand: 2000 * 144 },
    ];
    const packingRows = [
      { item_id: 'i-006', packing_mode: 'FULL_SET', remarks: '[HAND PACKING] Customer: Acme | SOC: SOC-2026-101 | Cartons: 50', qty: 500 * 144 },
      {
        item_id: 'i-006',
        packing_mode: 'WITHOUT_NIPPLE',
        remarks: '[HAND PACKING] Customer: Acme | SOC: SOC-2026-00101 | [SHIFTED FROM SAFETY STOCK] | Allocated from Safety Stock',
        qty: 60 * 144,
      },
      { item_id: 'i-006', packing_mode: 'FULL_SET', remarks: '[HAND PACKING] Customer: Acme | SOC: SOC-2026-00102 | Cartons: 38', qty: 380 * 144 },
      { item_id: 'i-006', packing_mode: 'FULL_SET', remarks: '[HAND PACKING] Customer: Acme | SOC: SOC-2026-00103 | Cartons: 9', qty: 90 * 144 },
      { item_id: 'i-006', packing_mode: 'FULL_SET', remarks: '[HAND PACKING] SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Cartons: 20', qty: 200 * 144 },
      {
        item_id: 'i-006',
        packing_mode: 'FULL_SET',
        remarks: '[HAND PACKING] SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Cartons: 10 | SpokePackingMode: WITHOUT_NIPPLE | Nipple Added: FG-NP-005',
        qty: 100 * 144,
      },
      {
        item_id: 'i-006',
        packing_mode: 'WITHOUT_NIPPLE',
        remarks: '[HAND PACKING] SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Cartons: 15 (150 Gross) | Status: WITHOUT_NIPPLE',
        qty: 150 * 144,
      },
      {
        item_id: 'i-001',
        packing_mode: 'WITHOUT_NIPPLE',
        remarks: '[HAND PACKING] SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Cartons: 8 | Without Nipple: FG-NP-001 (80 GRS)',
        qty: 80 * 144,
      },
      { item_id: 'i-010', packing_mode: 'FULL_SET', remarks: '[HAND PACKING] SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Cartons: 10', qty: 100 * 144 },
    ];

    const qb = (records: any[]) => ({
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(records),
    });
    const repo = (records: any[], extra: any = {}) => ({
      find: jest.fn().mockResolvedValue(records),
      findOne: jest.fn().mockResolvedValue(records[0] || null),
      createQueryBuilder: jest.fn(() => qb(records)),
      update: jest.fn().mockResolvedValue({ affected: 0 }),
      count: jest.fn().mockResolvedValue(0),
      ...extra,
    });

    beforeEach(async () => {
      const manager = {
        query: jest.fn(async (sql: string) => (String(sql).includes('production_entries') ? packingRows : [])),
      };
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          SalesAnalyticsService,
          { provide: getRepositoryToken(SalesOrder), useValue: repo(orders, { manager }) },
          { provide: getRepositoryToken(SalesOrderItem), useValue: repo(orderItems) },
          { provide: getRepositoryToken(SalesDelivery), useValue: repo(deliveries) },
          { provide: getRepositoryToken(SalesDeliveryLine), useValue: repo(deliveryLines) },
          { provide: getRepositoryToken(SalesInvoice), useValue: repo([]) },
          { provide: getRepositoryToken(SalesQuotation), useValue: repo([]) },
          { provide: getRepositoryToken(SalesReturn), useValue: repo([]) },
          { provide: getRepositoryToken(SalesReturnLine), useValue: repo([]) },
          { provide: getRepositoryToken(SalesCustomer), useValue: repo([]) },
          { provide: getRepositoryToken(ProductionOrder), useValue: repo([]) },
          { provide: getRepositoryToken(InventoryBalance), useValue: repo(balances) },
          { provide: getRepositoryToken(CustomerLedgerEntry), useValue: repo([]) },
          { provide: getRepositoryToken(Item), useValue: repo(items) },
          { provide: getRepositoryToken(Customer), useValue: repo([]) },
          {
            provide: CustomerLedgerService,
            useValue: { getStatement: jest.fn().mockResolvedValue({ entries: [], openingBalance: 0, closingBalance: 0 }) },
          },
        ],
      }).compile();
      service = module.get(SalesAnalyticsService);
    });

    it('item analysis exposes canonical pending / FULL_SET / WITHOUT_NIPPLE per spoke set', async () => {
      const rows = await service.getItemSalesAnalysis(COMPANY_ID);
      const byCode = new Map(rows.map((r: any) => [r.itemCode, r]));
      expect(byCode.get('SPI-FG-SPK-006')).toMatchObject({
        pendingOrderQuantity: 700,
        socPackedReadyQuantity: 180,
        safetyStockFullSetQuantity: 300,
        unassignedFullSetQuantity: 20,
        packedWithNippleQuantity: 500,
        withoutNippleHeldQuantity: 210,
        withoutNippleBatchCount: 2,
        withoutNippleCartonCount: 15,
        safetyStockBatchCount: 2,
        // FGDW holds full sets only: availability is the whole on-hand balance
        withNippleFgrAvailable: 500,
        finishedGoodsAvailable: 500,
      });
      expect(byCode.get('SPI-FG-SPK-001')).toMatchObject({
        pendingOrderQuantity: 0,
        socPackedReadyQuantity: 0,
        unassignedFullSetQuantity: 50,
        packedWithNippleQuantity: 50,
        withoutNippleHeldQuantity: 80,
        withoutNippleCartonCount: 8,
        withNippleFgrAvailable: 50,
      });
      expect(byCode.get('SPI-FG-SPK-010')).toMatchObject({
        packedWithNippleQuantity: 0,
        packingRecordExcessQuantity: 100,
      });
      // Draft delivery d2 is not a sale.
      expect(byCode.get('SPI-FG-SPK-006').deliveredQuantity).toBe(650);
    });

    it('nippleAnalytics totals equal the Customer Analytics parity totals', async () => {
      const dash: any = await service.getSalesDashboard(COMPANY_ID, { period: 'all' } as any);
      const nipple: any[] = dash.nippleAnalytics || dash.itemSection?.nippleAnalytics || [];
      const sum = (k: string) =>
        Math.round(nipple.reduce((s, n) => s + Number(n[k] || 0), 0) * 100) / 100;
      expect(sum('netPendingOrder')).toBe(PARITY_EXPECTED.pendingTotal);
      expect(sum('socPackedFgr')).toBe(PARITY_EXPECTED.socPackedTotal);
      expect(sum('safetyStockFullSetFgr')).toBe(PARITY_EXPECTED.safetyStockTotal);
      expect(sum('unassignedFullSetFgr')).toBe(PARITY_EXPECTED.unassignedTotal);
      expect(sum('packedWithNipplesFgr')).toBe(PARITY_EXPECTED.packedWithNippleTotal);
      expect(sum('packingRecordExcessFgr')).toBe(PARITY_EXPECTED.recordExcessTotal);
      expect(sum('withoutNippleCartonsFgr')).toBe(PARITY_EXPECTED.withoutNippleTotal);
      // Every row reconciles: Pending - Packed applied = Balance to Pack
      for (const n of nipple) {
        expect(Math.round((n.netPendingOrder - n.packedAppliedFgr) * 100) / 100).toBe(n.remainingToPack);
        expect(Math.round((n.socPackedFgr + n.safetyStockFullSetFgr + n.unassignedFullSetFgr) * 100) / 100).toBe(
          n.packedWithNipplesFgr,
        );
      }
      const s9 = nipple.find((n) => n.itemCode === 'FG-NP-005');
      expect(s9.remainingToPack).toBe(PARITY_EXPECTED.s9BalanceToPack);
    });

    describe('dashboard memo (one computation shared by dashboard / shipment plan / alerts)', () => {
      afterEach(() => (service as any).onModuleDestroy());

      it('reuses one computation across dashboard and nipple shipment plan, and coalesces concurrent calls', async () => {
        const spy = jest.spyOn(service as any, 'computeSalesDashboard');
        await Promise.all([
          service.getSalesDashboard(COMPANY_ID, { period: 'all' } as any),
          service.getSalesDashboard(COMPANY_ID, { period: 'all', dateFrom: undefined } as any),
          service.getNippleShipmentPlan(COMPANY_ID, { safetyMonths: 4 }),
          service.getNippleShipmentPlan(COMPANY_ID, { safetyMonths: 6, includeFgrStock: true }),
        ]);
        expect(spy).toHaveBeenCalledTimes(1);
      });

      it('nipple alerts never write order statuses, and leave the sync to the dashboard', async () => {
        const update = (service as any).orderRepo.update as jest.Mock;
        const compute = jest.spyOn(service as any, 'computeSalesDashboard');
        jest.spyOn(service, 'getOrderFulfillmentAnalysis').mockResolvedValue([
          { orderId: 'so-done', fulfillmentPercentage: 100, status: 'Delivered' },
        ] as any);
        update.mockClear();

        await service.getNippleImportAlerts(COMPANY_ID);
        expect(update).not.toHaveBeenCalled();

        await service.getSalesDashboard(COMPANY_ID, { period: 'all' } as any);
        expect(compute).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: 'so-done' }), { status: 'Delivered' });
      });

      it('recomputes after a sales/inventory mutation invalidates the response cache', async () => {
        const { ResponseCacheService } = await import('../../../common/cache/response-cache.service');
        const spy = jest.spyOn(service as any, 'computeSalesDashboard');
        await service.getSalesDashboard(COMPANY_ID, { period: 'all' } as any);
        new ResponseCacheService().invalidateForMutation('/api/v1/sales/deliveries/abc/confirm');
        await service.getSalesDashboard(COMPANY_ID, { period: 'all' } as any);
        expect(spy).toHaveBeenCalledTimes(2);
      });

      it('keeps division scopes and companies apart, and never caches a failure', async () => {
        const spy = jest.spyOn(service as any, 'computeSalesDashboard');
        await service.getSalesDashboard(COMPANY_ID, { period: 'all' } as any, ['d1']);
        await service.getSalesDashboard(COMPANY_ID, { period: 'all' } as any, ['d2']);
        expect(spy).toHaveBeenCalledTimes(2);

        spy.mockRejectedValueOnce(new Error('db down'));
        await expect(service.getSalesDashboard('other-co', { period: 'all' } as any)).rejects.toThrow('db down');
        await service.getSalesDashboard('other-co', { period: 'all' } as any);
        expect(spy).toHaveBeenCalledTimes(4);
      });
    });
  });
});
