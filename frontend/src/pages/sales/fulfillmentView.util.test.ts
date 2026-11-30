import { filterFgrRows, splitFulfillmentOrders, summarizeFgr, type FgrRow } from './fulfillmentView.util';

const ORDERS = [
  { orderNumber: 'SOC-2026-05805', customerName: 'ALI SHAH AUTOS', orderDate: '2026-10-05', status: 'Processing', items: [{ itemCode: 'SPI-FG-SPK-004', itemName: '250*17 Spoke' }] },
  { orderNumber: 'SOC-2026-05815', customerName: 'ALI SHAH AUTOS', orderDate: '2026-10-20', status: 'Delivered', items: [{ itemCode: 'SPI-FG-SPK-006' }] },
  { orderNumber: 'SOC-2026-05831', customerName: 'CROWN FIT PAKISTAN', orderDate: '2026-09-28', status: 'Confirmed', items: [{ itemCode: 'SPI-FG-SPK-001' }] },
  { orderNumber: 'SOC-2026-05790', customerName: 'JT-Gold', orderDate: '2026-11-02', status: 'Closed', items: [] },
];

const fgr = (over: Partial<FgrRow>): FgrRow => ({
  customerId: 'c1',
  customerName: 'ALI SHAH AUTOS',
  socNo: 'SOC-2026-05805',
  isSafetyStock: false,
  itemId: 'i1',
  itemCode: 'SPI-FG-SPK-004',
  itemName: '250*17 Spoke',
  uom: 'GRS',
  packingStyle: 'MH Packing',
  readyCartons: 30,
  readyQty: 300,
  readyPcs: 43200,
  batchNos: ['PKG-2026-1011'],
  oldestPackedAt: '2026-11-29T00:00:00.000Z',
  ...over,
});

describe('Order Fulfillment view helpers', () => {
  it('splits Pending / Active (oldest first) from Delivered / Closed (newest first)', () => {
    const { pending, delivered } = splitFulfillmentOrders(ORDERS, '');
    expect(pending.map((o) => o.orderNumber)).toEqual(['SOC-2026-05831', 'SOC-2026-05805']);
    expect(delivered.map((o) => o.orderNumber)).toEqual(['SOC-2026-05790', 'SOC-2026-05815']);
  });

  it('searches by SOC #, customer name and item code', () => {
    expect(splitFulfillmentOrders(ORDERS, '05805').pending).toHaveLength(1);
    const ali = splitFulfillmentOrders(ORDERS, 'ali shah');
    expect([ali.pending.length, ali.delivered.length]).toEqual([1, 1]);
    expect(splitFulfillmentOrders(ORDERS, 'spk-006').delivered.map((o) => o.orderNumber)).toEqual(['SOC-2026-05815']);
  });
});

describe('FGR Available helpers', () => {
  const rows = [
    fgr({}),
    fgr({ customerName: 'Safety Stock / Unassigned', customerId: null, socNo: null, isSafetyStock: true, packingStyle: 'Plain White Poly Bag (Without Sticker)', readyCartons: 27, readyQty: 270 }),
    fgr({ packingStyle: 'MH Packing', socNo: 'SOC-2026-05806', readyCartons: 10, readyQty: 100 }),
    fgr({ readyQty: 0, readyCartons: 0, packingStyle: 'CS Packing' }),
    fgr({ uom: 'M', itemCode: 'CCD-FGR-001', packingStyle: 'Not recorded', readyCartons: 0, readyQty: 5000, isSafetyStock: true, socNo: null, customerId: null, customerName: 'Safety Stock / Unassigned' }),
  ];

  it('never shows zero rows and filters by customer, item or packing style', () => {
    expect(filterFgrRows(rows, '')).toHaveLength(4);
    expect(filterFgrRows(rows, 'poly bag')).toHaveLength(1);
    expect(filterFgrRows(rows, 'ccd-fgr')).toHaveLength(1);
    expect(filterFgrRows(rows, 'cs packing')).toHaveLength(0);
  });

  it('totals ready stock per unit and by packing style', () => {
    const s = summarizeFgr(filterFgrRows(rows, ''));
    expect(s.total).toEqual([
      { unit: 'GRS', qty: 670 },
      { unit: 'M', qty: 5000 },
    ]);
    expect(s.cartons).toBe(67);
    expect(s.customers).toBe(2);
    expect(s.byStyle.map((b) => [b.style, b.cartons])).toEqual([
      ['Not recorded', 0],
      ['MH Packing', 40],
      ['Plain White Poly Bag (Without Sticker)', 27],
    ]);
  });
});
