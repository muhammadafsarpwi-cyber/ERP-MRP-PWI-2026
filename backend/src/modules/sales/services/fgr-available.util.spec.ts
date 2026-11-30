import { computeFgrAvailable, FgrPackingBatch, FgrWarehouseStock, SAFETY_STOCK_CUSTOMER } from './fgr-available.util';

const batch = (over: Partial<FgrPackingBatch> & { remarks: string; qty: number; cartons: number; packedAt: string }): FgrPackingBatch => ({
  itemId: 'spk004',
  itemCode: 'SPI-FG-SPK-004',
  itemName: 'Spoke 250*17',
  uom: 'GRS',
  pcs: over.qty * 144,
  divisionId: 'spoke',
  ...over,
});

const ORDERS = [
  { socNo: 'SOC-2026-05805', customerId: 'c1', customerName: 'ALI SHAH AUTOS' },
  { socNo: 'SOC-2026-05831', customerId: 'c2', customerName: 'CROWN FIT PAKISTAN' },
];

const BATCHES: FgrPackingBatch[] = [
  batch({ remarks: 'Batch: PKG-1 | SOC: SOC-2026-05805 | Style: OEM Packing | Cartons: 50 (500 Gross / 72000 PCS)', qty: 500, cartons: 50, packedAt: '2026-11-01' }),
  batch({ remarks: 'Batch: PKG-2 | SOC: SOC-2026-05805 | Style: MH Packing | Cartons: 30 (300 Gross / 43200 PCS)', qty: 300, cartons: 30, packedAt: '2026-11-20' }),
  batch({ remarks: 'Batch: PKG-3 | SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Style: Plain White Poly Bag (Without Sticker) | Cartons: 27 (270 Gross / 38880 PCS)', qty: 270, cartons: 27, packedAt: '2026-11-25' }),
  batch({ remarks: 'Batch: PKG-4 | SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Style: Plain White Poly Bag (Without Sticker) | Cartons: 79 | SpokePackingMode: WITHOUT_NIPPLE', qty: 790, cartons: 79, packedAt: '2026-11-26' }),
  batch({ remarks: 'Batch: PKG-5 | SOC: SOC-2026-05900 | Style: CS Packing | Cartons: 10 (100 Gross)', qty: 100, cartons: 10, packedAt: '2026-11-26' }),
  batch({ itemId: 'spk006', itemCode: 'SPI-FG-SPK-006', remarks: 'Batch: PKG-6 | SOC: SOC-2026-05831 | Style: Customer Branded Printed Bag | Cartons: 20 (200 Gross)', qty: 200, cartons: 20, packedAt: '2026-11-27' }),
];

describe('computeFgrAvailable (Sales Intelligence: FGR Available)', () => {
  it('takes dispatches off the oldest batches, keeps Safety Stock and drops WITHOUT_NIPPLE, closed SOCs and zero rows', () => {
    const rows = computeFgrAvailable({
      openOrders: ORDERS,
      batches: BATCHES,
      // 05805 packed 800, dispatched 600 -> 200 left of the newest (MH Packing) batch.
      // 05831 dispatched everything -> no row at all.
      dispatchedBySocItem: new Map([
        ['SOC-2026-5805__spk004', 600],
        ['SOC-2026-5831__spk006', 200],
      ]),
    });
    expect(rows).toEqual([
      expect.objectContaining({
        customerName: 'ALI SHAH AUTOS',
        socNo: 'SOC-2026-05805',
        packingStyle: 'MH Packing',
        readyQty: 200,
        readyCartons: 20,
        batchNos: ['PKG-2'],
      }),
      expect.objectContaining({
        customerName: SAFETY_STOCK_CUSTOMER,
        socNo: null,
        isSafetyStock: true,
        packingStyle: 'Plain White Poly Bag (Without Sticker)',
        readyQty: 270,
        readyCartons: 27,
      }),
    ]);
  });

  it('reconciles each item to the live warehouse on-hand (excess off Safety Stock first, shortfall as Not recorded)', () => {
    const warehouse = new Map<string, FgrWarehouseStock>([
      ['spk004', { itemId: 'spk004', itemCode: 'SPI-FG-SPK-004', uom: 'GRS', qty: 300, pcs: 43200, divisionId: 'spoke' }],
      ['spk006', { itemId: 'spk006', itemCode: 'SPI-FG-SPK-006', uom: 'GRS', qty: 150, pcs: 21600, divisionId: 'spoke' }],
      ['ccd', { itemId: 'ccd', itemCode: 'CCD-FGR-001', uom: 'M', qty: 5000, pcs: 5000, divisionId: 'cable' }],
    ]);
    const rows = computeFgrAvailable({
      openOrders: ORDERS,
      batches: BATCHES,
      dispatchedBySocItem: new Map([['SOC-2026-5805__spk004', 600]]),
      scopeDivisionIds: new Set(['spoke']),
      warehouseByItem: warehouse,
    });
    // SPK-004: 200 (SOC) + 270 (Safety) = 470 packed vs 300 on hand -> Safety Stock cut to 100.
    const spk004 = rows.filter((r) => r.itemId === 'spk004');
    expect(spk004.map((r) => [r.socNo, r.readyQty, r.readyCartons])).toEqual([
      ['SOC-2026-05805', 200, 20],
      [null, 100, 10],
    ]);
    // SPK-006: SOC 05831 packed 200, on hand only 150 -> cut to 150.
    expect(rows.filter((r) => r.itemId === 'spk006').map((r) => r.readyQty)).toEqual([150]);
    // Out-of-division warehouse stock is not shown.
    expect(rows.some((r) => r.itemId === 'ccd')).toBe(false);
    expect(rows.reduce((s, r) => s + r.readyQty, 0)).toBe(450);

    const short = computeFgrAvailable({
      openOrders: [],
      batches: [],
      dispatchedBySocItem: new Map(),
      warehouseByItem: new Map([['ccd', warehouse.get('ccd')!]]),
    });
    expect(short).toEqual([
      expect.objectContaining({ customerName: SAFETY_STOCK_CUSTOMER, packingStyle: 'Not recorded', readyQty: 5000, uom: 'M' }),
    ]);
  });

  it('leaves out loose nipple stock and rounding left-overs below one unit', () => {
    const rows = computeFgrAvailable({
      openOrders: [],
      batches: [],
      dispatchedBySocItem: new Map(),
      warehouseByItem: new Map<string, FgrWarehouseStock>([
        ['np', { itemId: 'np', itemCode: 'FG-NP-005', itemName: '125-S9 Nipple', uom: 'GRS', qty: 16824, pcs: 2422656 }],
        ['spk012', { itemId: 'spk012', itemCode: 'SPI-FG-SPK-012', itemName: 'RM Spoke (CS)__RM-250*17 Nipple', uom: 'GRS', qty: 0.44, pcs: 64 }],
        ['spk001', { itemId: 'spk001', itemCode: 'SPI-FG-SPK-001', itemName: '250X17 Spoke__225X17 Nipple', uom: 'GRS', qty: 1850, pcs: 266400 }],
      ]),
    });
    expect(rows.map((r) => [r.itemCode, r.readyQty])).toEqual([['SPI-FG-SPK-001', 1850]]);
  });

  it('merges "Customer Branded Printed Bag (Poly Bag)" into one style and reports the warehouse shortfall, weight and value', () => {
    const b = (no: string, style: string, qty: number, at: string) =>
      batch({
        itemId: 'spk002',
        itemCode: 'SPI-FG-SPK-002',
        remarks: `Batch: ${no} | SOC: SOC-2026-05831 | Style: ${style} | Cartons: ${qty / 10} (${qty} Gross) | Weight: ${qty} KG`,
        qty,
        cartons: qty / 10,
        weightKg: qty,
        packedAt: at,
      });
    const rows = computeFgrAvailable({
      openOrders: [
        { socNo: 'SOC-2026-05831', customerName: 'CROWN FIT PAKISTAN', unitPriceByItem: new Map([['spk002', 1000]]) },
      ],
      batches: [
        b('PKG-A', 'Customer Branded Printed Bag (Poly Bag)', 530, '2026-10-10'),
        b('PKG-B', 'Customer Branded Printed Bag', 750, '2026-11-20'),
        b('PKG-C', 'Plain White Poly Bag (Without Sticker)', 220, '2026-11-27'),
      ],
      dispatchedBySocItem: new Map(),
      // 1,500 GRS packed, 1,450 GRS on hand: 5 CTN went out on another SOC's delivery.
      warehouseByItem: new Map([['spk002', { itemId: 'spk002', itemCode: 'SPI-FG-SPK-002', uom: 'GRS', qty: 1450, pcs: 208800 }]]),
    });
    expect(rows.map((r) => [r.packingStyle, r.readyCartons, r.readyQty, r.shortfallCartons])).toEqual([
      ['Customer Branded Printed Bag', 123, 1230, 5],
      ['Plain White Poly Bag (Without Sticker)', 22, 220, 0],
    ]);
    expect(rows[0].readyWeightKg).toBe(1230);
    expect(rows[0].readyValue).toBe(1230000);
    expect(rows[0].batchNos).toEqual(['PKG-A', 'PKG-B']);
  });
});
