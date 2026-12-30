import {
  allocateShipped,
  deriveOrderStatus,
  isDispatchedDnStatus,
  loadNetDispatchedByItem,
  loadPostedReturnsByItem,
  recomputeSocFulfilment,
  resolveAffectedOrderIds,
  socLineTaxRate,
} from './soc-fulfilment.util';

describe('soc-fulfilment.util (C1 / C2)', () => {
  it('C1: treats DISPATCHED exactly like SHIPPED, and DRAFT / CANCELLED as not dispatched', () => {
    for (const s of ['CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED', 'dispatched']) expect(isDispatchedDnStatus(s)).toBe(true);
    for (const s of ['DRAFT', 'CANCELLED', '', null]) expect(isDispatchedDnStatus(s)).toBe(false);
  });

  it('distributes an item across its order lines in line order, excess stays on the last line', () => {
    const out = allocateShipped(
      [
        { id: 'a', itemId: 'i1', quantity: 100, lineNumber: 1 },
        { id: 'b', itemId: 'i1', quantity: 50, lineNumber: 2 },
        { id: 'c', itemId: 'i2', quantity: 10, lineNumber: 3 },
      ],
      new Map([['i1', 170]]),
    );
    expect(out.find((l) => l.id === 'a')).toEqual(expect.objectContaining({ shipped: 100, status: 'Delivered' }));
    expect(out.find((l) => l.id === 'b')).toEqual(expect.objectContaining({ shipped: 70, status: 'Delivered' }));
    expect(out.find((l) => l.id === 'c')).toEqual(expect.objectContaining({ shipped: 0, status: 'Pending' }));
  });

  it('sets Partial for a partly dispatched line (no more lines stuck on Pending)', () => {
    const [l] = allocateShipped([{ id: 'a', itemId: 'i1', quantity: 3930 }], new Map([['i1', 2710]]));
    expect(l).toEqual(expect.objectContaining({ shipped: 2710, status: 'Partial' }));
  });

  it('advances Draft and Confirmed orders only with dispatch and preserves Cancelled / Closed', () => {
    const full = allocateShipped([{ id: 'a', itemId: 'i1', quantity: 10 }], new Map([['i1', 10]]));
    const part = allocateShipped([{ id: 'a', itemId: 'i1', quantity: 10 }], new Map([['i1', 4]]));
    const none = allocateShipped([{ id: 'a', itemId: 'i1', quantity: 10 }], new Map());
    expect(deriveOrderStatus('Processing', full)).toBe('Delivered');
    expect(deriveOrderStatus('Delivered', part)).toBe('Processing');
    expect(deriveOrderStatus('Delivered', none)).toBe('Confirmed');
    for (const status of ['Draft', 'DRAFT', 'Confirmed']) {
      expect(deriveOrderStatus(status, none)).toBeNull();
      expect(deriveOrderStatus(status, part)).toBe('Processing');
      expect(deriveOrderStatus(status, full)).toBe('Delivered');
    }
    for (const frozen of ['Cancelled', 'Closed']) expect(deriveOrderStatus(frozen, full)).toBeNull();
  });

  it('C2: resolves SOC tags with normalised numbers (SOC-2026-5810 === SOC-2026-05810)', async () => {
    const manager: any = {
      query: jest.fn().mockResolvedValue([
        { id: 'so-5810', order_number: 'SOC-2026-05810' },
        { id: 'so-5817', order_number: 'SOC-2026-05817' },
      ]),
    };
    const ids = await resolveAffectedOrderIds(manager, 'co', 'so-header', [
      { description: 'Spoke 12G [SOC: SOC-2026-5810]' },
      { description: 'Spoke 13G [SOC: SOC-2026-05817]' },
    ]);
    expect(ids.sort()).toEqual(['so-5810', 'so-5817']);
  });

  it('H3: tax rate is taken on the tax-exclusive base (18% stays 18%, not 15.25%)', () => {
    // Live SOC line: 2500 x 24 = 60,000 net, tax 10,800, line_total 70,800 (tax-inclusive).
    expect(socLineTaxRate({ taxAmount: 10800, lineTotal: 70800 })).toBe(0.18);
    expect(socLineTaxRate({ taxAmount: 0, lineTotal: 500 })).toBe(0);
    expect(socLineTaxRate({ taxAmount: 10, lineTotal: 10 })).toBe(0);
  });

  it('H5: posted Sales Returns give quantity back to the SOC (by delivery line SOC, else return order)', async () => {
    const manager: any = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM erp_sales.sales_return_lines')) {
          return [
            // Returns a line of a DN tagged for this SOC (no leading zero in the tag).
            { item_id: 'i1', qty: 30, sales_delivery_line_id: 'dl-1', dn_description: 'x [SOC: SOC-2026-5827]', dn_order_id: 'other' },
            // Returns a line tagged for another SOC: not ours.
            { item_id: 'i1', qty: 5, sales_delivery_line_id: 'dl-2', dn_description: 'y [SOC: SOC-2026-05831]', dn_order_id: 'so-1' },
            // No delivery line: belongs to the return's own Sales Order.
            { item_id: 'i2', qty: 4, sales_delivery_line_id: null, return_order_id: 'so-1' },
          ];
        }
        if (sql.includes('FROM erp_sales.sales_delivery_lines')) {
          return [
            { item_id: 'i1', qty: 100, description: 'x [SOC: SOC-2026-05827]', sales_order_id: 'so-1' },
            { item_id: 'i2', qty: 10, description: 'z', sales_order_id: 'so-1' },
          ];
        }
        return [];
      }),
    };
    const order = { id: 'so-1', company_id: 'co', order_number: 'SOC-2026-05827' };
    const returned = await loadPostedReturnsByItem(manager, order);
    expect(Object.fromEntries(returned)).toEqual({ i1: 30, i2: 4 });
    const net = await loadNetDispatchedByItem(manager, order);
    expect(Object.fromEntries(net)).toEqual({ i1: 70, i2: 6 });
    // Recompute then shows the line as Partial again.
    const [line] = allocateShipped([{ id: 'a', itemId: 'i1', quantity: 100 }], net);
    expect(line).toEqual(expect.objectContaining({ shipped: 70, status: 'Partial' }));
  });

  it('C2: recompute is idempotent — running it twice never double counts (SOC-2026-05827 regression)', async () => {
    const items = new Map<string, any>([
      ['soi-1', { id: 'soi-1', item_id: 'spk-001', quantity: 50, line_number: 1, shipped: 100 }],
      ['soi-2', { id: 'soi-2', item_id: 'spk-006', quantity: 500, line_number: 2, shipped: 1000 }],
    ]);
    let orderStatus = 'Delivered';
    const manager: any = {
      query: jest.fn(async (sql: string, params: any[]) => {
        if (sql.includes('FOR UPDATE')) return [{ id: 'so-1', company_id: 'co', order_number: 'SOC-2026-05827', status: orderStatus }];
        if (sql.includes('FROM erp_sales.sales_delivery_lines')) {
          return [
            { item_id: 'spk-001', qty: 50, description: 'x [SOC: SOC-2026-05827]', sales_order_id: 'so-1' },
            { item_id: 'spk-006', qty: 500, description: 'y', sales_order_id: 'so-1' },
            { item_id: 'spk-006', qty: 999, description: 'z [SOC: SOC-2026-05831]', sales_order_id: 'so-1' },
          ];
        }
        if (sql.includes('FROM erp_sales.sales_order_items')) return Array.from(items.values());
        if (sql.startsWith('UPDATE erp_sales.sales_order_items')) {
          items.get(params[0]).shipped = params[1];
          return [];
        }
        if (sql.startsWith('UPDATE erp_sales.sales_orders')) {
          orderStatus = params[1];
          return [];
        }
        return [];
      }),
    };
    await recomputeSocFulfilment(manager, ['so-1']);
    await recomputeSocFulfilment(manager, ['so-1']);
    expect(items.get('soi-1').shipped).toBe(50);
    expect(items.get('soi-2').shipped).toBe(500); // the line tagged for SOC-05831 is not counted here
    expect(orderStatus).toBe('Delivered');
  });
});
