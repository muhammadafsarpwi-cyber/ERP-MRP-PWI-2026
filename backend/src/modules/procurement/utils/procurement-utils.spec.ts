import {
  resolveExchangeRate, requireExchangeRate, toBase, maxReceivableQty, getOverReceiptTolerancePct, normalizeCurrency,
} from './procurement-fx.util';
import { derivePoReceiptStatus, recomputePoReceipts, findOverReceipts } from './po-receipt-sync.util';

describe('procurement FX utilities (C7)', () => {
  it('PKR documents always convert at 1', () => {
    expect(resolveExchangeRate('PKR', 280)).toBe(1);
    expect(resolveExchangeRate(undefined)).toBe(1);
    expect(normalizeCurrency(' cny ')).toBe('CNY');
  });

  it('a foreign currency takes the first positive rate (document, then PO)', () => {
    expect(resolveExchangeRate('CNY', null, '39.5')).toBe(39.5);
    expect(resolveExchangeRate('USD', 0, undefined, 280.25)).toBe(280.25);
    expect(resolveExchangeRate('USD', null)).toBeNull();
  });

  it('requireExchangeRate refuses a foreign document without a rate', () => {
    expect(() => requireExchangeRate('USD', 'Goods receipt GRN-1', null)).toThrow(/USD.*exchange rate to PKR/);
  });

  it('toBase converts document amounts to PKR', () => {
    expect(toBase(1000, 39.5)).toBe(39500);
  });

  describe('over-receipt tolerance', () => {
    const original = process.env.PROCUREMENT_OVER_RECEIPT_TOLERANCE_PCT;
    afterEach(() => {
      if (original === undefined) delete process.env.PROCUREMENT_OVER_RECEIPT_TOLERANCE_PCT;
      else process.env.PROCUREMENT_OVER_RECEIPT_TOLERANCE_PCT = original;
    });

    it('defaults to 5% and is configurable', () => {
      delete process.env.PROCUREMENT_OVER_RECEIPT_TOLERANCE_PCT;
      expect(getOverReceiptTolerancePct()).toBe(5);
      expect(maxReceivableQty(2000)).toBe(2100);
      process.env.PROCUREMENT_OVER_RECEIPT_TOLERANCE_PCT = '0';
      expect(maxReceivableQty(2000)).toBe(2000);
    });
  });
});

describe('PO receipt sync (C8)', () => {
  it('derivePoReceiptStatus keeps invoiced/closed POs and pre-receipt statuses', () => {
    expect(derivePoReceiptStatus('FULLY_INVOICED', null, false, false)).toBe('FULLY_INVOICED');
    expect(derivePoReceiptStatus('SUBMITTED', null, false, false)).toBe('SUBMITTED');
    expect(derivePoReceiptStatus('PARTIALLY_RECEIVED', new Date(), false, false)).toBe('APPROVED');
    expect(derivePoReceiptStatus('APPROVED', new Date(), true, false)).toBe('PARTIALLY_RECEIVED');
    expect(derivePoReceiptStatus('APPROVED', new Date(), true, true)).toBe('FULLY_RECEIVED');
  });

  const makeManager = (data: {
    po: any; lines: any[]; grn?: any[]; rm?: any[]; ret?: any[];
  }) => {
    const updates: Array<{ sql: string; params: any[] }> = [];
    const manager: any = {
      query: jest.fn(async (sql: string, params: any[]) => {
        const q = String(sql);
        if (q.includes('FROM purchase_orders WHERE id = $1 FOR UPDATE')) return [data.po];
        if (q.includes('FROM purchase_order_lines pol')) return data.lines;
        if (q.includes('FROM goods_receipt_lines gl')) return data.grn || [];
        if (q.includes('FROM raw_material_receipt_lines l')) return data.rm || [];
        if (q.includes('FROM purchase_return_lines prl')) return data.ret || [];
        if (q.startsWith('UPDATE')) updates.push({ sql: q, params });
        return [];
      }),
    };
    return { manager, updates };
  };

  it('recomputes received quantities from raw-material receipts, GRNs and returns (self-healing)', async () => {
    const { manager, updates } = makeManager({
      po: { id: 'po-1', po_code: 'PO-1', status: 'APPROVED', approved_at: new Date(), currency_code: 'PKR', exchange_rate: null },
      lines: [
        { id: 'l1', line_number: 1, item_id: 'wire-9', quantity: '16000', unit_price: '420', received_quantity: '10212', item_code: 'RM-WIRE-009' },
        { id: 'l2', line_number: 2, item_id: 'wire-11', quantity: '2000', unit_price: '400', received_quantity: '5808', item_code: 'RM-WIRE-011' },
      ],
      rm: [{ item_id: 'wire-9', qty: '9461.02' }, { item_id: 'wire-11', qty: '2212' }],
      ret: [{ po_line_id: 'l2', item_id: 'wire-11', qty: '12' }],
    });

    const result = await recomputePoReceipts(manager, 'po-1');
    expect(result!.lines.map((l) => l.after)).toEqual([9461.02, 2200]);
    expect(updates.find((u) => u.sql.includes('purchase_order_lines') && u.params[1] === 'l2')!.params[0]).toBe(2200);
    const header = updates.find((u) => u.sql.includes('UPDATE purchase_orders'))!;
    expect(header.params[0]).toBe(Math.round((9461.02 * 420 + 2200 * 400) * 100) / 100);
    expect(header.params[1]).toBe('PARTIALLY_RECEIVED');
  });

  it('fills same-item lines in line order and lets overflow land on the last line', async () => {
    const { manager } = makeManager({
      po: { id: 'po-2', po_code: 'PO-2', status: 'APPROVED', approved_at: new Date() },
      lines: [
        { id: 'a', line_number: 1, item_id: 'x', quantity: '100', unit_price: '1', received_quantity: '0' },
        { id: 'b', line_number: 2, item_id: 'x', quantity: '50', unit_price: '1', received_quantity: '0' },
      ],
      rm: [{ item_id: 'x', qty: '170' }],
    });
    const result = await recomputePoReceipts(manager, 'po-2');
    expect(result!.lines.map((l) => l.after)).toEqual([100, 70]);
  });

  it('findOverReceipts reports only lines this change pushed past the tolerance', () => {
    const over = findOverReceipts([
      { id: 'a', lineNumber: 1, itemId: 'x', itemCode: 'RM-1', ordered: 2000, unitPrice: 1, before: 2000, after: 2300 },
      { id: 'b', lineNumber: 2, itemId: 'y', ordered: 1000, unitPrice: 1, before: 1500, after: 1500 },
      { id: 'c', lineNumber: 3, itemId: 'z', ordered: 1000, unitPrice: 1, before: 900, after: 1040 },
    ], 5);
    expect(over).toEqual(['line 1 (RM-1): received 2300 of 2000 ordered']);
  });
});
