import { RawMaterialReceivingService } from './raw-material-receiving.service';

/**
 * Procurement Phase 2 - C8: raw-material receipts keep the PO aligned and
 * enforce the over-receipt tolerance, scoped to the items on the receipt.
 */
describe('RawMaterialReceivingService - PO sync and over-receipt control (C8)', () => {
  const service: any = Object.create(RawMaterialReceivingService.prototype);

  const managerFor = (lines: any[], rmQty: Record<string, number>) => ({
    query: jest.fn(async (sql: string) => {
      const q = String(sql);
      if (q.includes('FOR UPDATE')) return [{ id: 'po-1', po_code: 'PO-2026-7646', status: 'PARTIALLY_RECEIVED', approved_at: null }];
      if (q.includes('FROM purchase_order_lines pol')) return lines;
      if (q.includes('FROM raw_material_receipt_lines l')) return Object.entries(rmQty).map(([item_id, qty]) => ({ item_id, qty }));
      if (q.includes('INSERT INTO activity_logs')) return [];
      return [];
    }),
  });

  const lines = [
    { id: 'l1', line_number: 1, item_id: 'wire-1', item_code: 'RM-WIRE-001', quantity: '8000', unit_price: '1', received_quantity: '3397' },
    { id: 'l5', line_number: 5, item_id: 'wire-5', item_code: 'RM-WIRE-005', quantity: '2000', unit_price: '1', received_quantity: '1155' },
  ];

  it('does not block a delivery because OTHER lines are re-synced above the tolerance', async () => {
    // Re-sync lifts wire-5 from 1,155 to 2,525 (126%), but this receipt only carries wire-1.
    const manager = managerFor(lines, { 'wire-1': 5677, 'wire-5': 2525 });
    await expect(service.syncPurchaseOrder(manager, 'po-1', 'RMR-1', 'rmr-1', undefined, ['wire-1'])).resolves.toBeUndefined();
  });

  it('blocks an over-receipt on an item that is on this receipt', async () => {
    const manager = managerFor(lines, { 'wire-1': 5677, 'wire-5': 2525 });
    await expect(service.syncPurchaseOrder(manager, 'po-1', 'RMR-2', 'rmr-2', undefined, ['wire-5']))
      .rejects.toThrow(/Over-receipt on purchase order PO-2026-7646.*RM-WIRE-005/);
  });

  it('lets a Super Administrator override, with an activity_logs entry', async () => {
    const manager = managerFor(lines, { 'wire-1': 5677, 'wire-5': 2525 });
    await service.syncPurchaseOrder(manager, 'po-1', 'RMR-3', 'rmr-3', { isSuperAdmin: true, actor: { userId: null } }, ['wire-5']);
    const audit: any[] | undefined = (manager.query.mock.calls as any[]).find(([sql]: any[]) => String(sql).includes('INSERT INTO activity_logs'));
    expect(audit?.[1]?.[2]).toBe('SUPER_ADMIN_OVERRIDE_OVER_RECEIPT');
  });

  it('posts the first accrual in PKR and later edits as exact deltas', async () => {
    const autoPosting = {
      postGoodsReceiptAccrual: jest.fn().mockResolvedValue({}),
      postGoodsReceiptAccrualAdjustment: jest.fn().mockResolvedValue({}),
    };
    service.autoPosting = autoPosting;
    const header = { id: 'rmr-1', companyId: 'c-1', receiptCode: 'RMR-1', receiptDate: '2026-12-01' };
    const meta = { supplierId: 'sup-1', divisionId: null };

    await service.syncReceiptAccrual({} as any, header, 0, 420000, meta, 'u-1', 'POST');
    expect(autoPosting.postGoodsReceiptAccrual).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 420000, referenceType: 'MATERIAL_RECEIPT', supplierId: 'sup-1' }),
    );

    await service.syncReceiptAccrual({} as any, header, 420000, 400000, meta, 'u-1', 'POST');
    expect(autoPosting.postGoodsReceiptAccrualAdjustment).toHaveBeenCalledWith(
      expect.objectContaining({ amount: -20000, kind: 'ADJUSTMENT', sourceType: 'MATERIAL_RECEIPT' }),
    );

    await service.syncReceiptAccrual({} as any, header, 400000, 0, meta, 'u-1', 'REVERSE');
    expect(autoPosting.postGoodsReceiptAccrualAdjustment).toHaveBeenLastCalledWith(
      expect.objectContaining({ amount: -400000, kind: 'REVERSAL' }),
    );
  });

  it('values a receipt at the PO line price converted to PKR', async () => {
    const manager: any = {
      query: jest.fn(async (sql: string) => {
        const q = String(sql);
        if (q.includes('FROM purchase_orders')) return [{ supplier_id: 'sup-1', currency_code: 'CNY', exchange_rate: '40', division_id: null }];
        if (q.includes('FROM purchase_order_lines')) return [{ item_id: 'wire-1', unit_price: '10' }];
        return [];
      }),
    };
    const v = await service.receiptAccrualValue(manager, 'po-1', 'RMR-1', [{ itemId: 'wire-1', receivedQuantity: 100 }]);
    expect(v).toEqual({ amount: 40000, supplierId: 'sup-1', divisionId: null });
  });
});
