import { buildProcurementDocumentHtml, buildProcurementWhatsAppText } from './procurementDocExport';
import { buildGoodsReceiptDoc, buildPurchaseInvoiceDoc, buildPurchaseOrderDoc, buildRequisitionDoc } from './procurementDocBuilders';

const po = {
  poCode: 'PO-2026-4607',
  orderDate: '2026-11-29',
  status: 'APPROVED',
  currencyCode: 'CNY',
  exchangeRate: 39.5,
  supplier: { name: 'Ningbo Fasteners Co.', phone: '0300-1234567' },
  requisition: { requisitionCode: 'PR-2026-0014' },
  warehouse: { name: 'SPI Main Store' },
  subtotal: 16800000,
  taxAmount: 3024000,
  totalAmount: 19824000,
  lines: [{ item: { itemCode: 'FG-NP-001', name: 'Spoke Nipple 14G' }, uom: { code: 'GRS' }, quantity: 2625, unitPrice: 300, totalPrice: 787500 }],
};

describe('procurement document export', () => {
  it('keeps full document numbers and the source PR reference (never truncated)', () => {
    const html = buildProcurementDocumentHtml(buildPurchaseOrderDoc(po));
    expect(html).toContain('No. PO-2026-4607');
    expect(html).toContain('PR-2026-0014');
    expect(html).toContain('1 CNY = PKR 39.5');
    expect(html).toContain('PURCHASE ORDER');
  });

  it('builds a professional English WhatsApp summary with items and totals in the document currency', () => {
    const text = buildProcurementWhatsAppText(buildPurchaseOrderDoc({ ...po, paymentTerms: 'Net 30', supplierBillNo: 'INV-77', division: { name: 'Spokes Division', code: 'SPK' } }), { includeRates: true });
    expect(text).toContain('*PURCHASE ORDER*');
    expect(text).toContain('*Division:* Spokes Division (SPK)');
    expect(text).toContain('*Payment Terms:* Net 30');
    expect(text).toContain('*Supplier Ref / Bill #:* INV-77');
    expect(text).toContain('*PO Number:* PO-2026-4607');
    expect(text).toContain('*Supplier:* Ningbo Fasteners Co.');
    expect(text).toContain('1. *FG-NP-001 — Spoke Nipple 14G* : 2,625 GRS');
    expect(text).toMatch(/Total PO Value:\* CNY 19,824,000/);
  });

  it('omits rates and total value from WhatsApp summary by default', () => {
    const text = buildProcurementWhatsAppText(buildPurchaseOrderDoc(po));
    expect(text).toContain('1. *FG-NP-001 — Spoke Nipple 14G* : 2,625 GRS');
    expect(text).not.toContain('See Purchase Order line items');
    expect(text).not.toContain('Total PO Value');
    expect(text).not.toContain('19,824,000');
  });

  it('escapes HTML in user-entered text', () => {
    const html = buildProcurementDocumentHtml({ ...buildRequisitionDoc({ requisitionCode: 'PR-1', lines: [] }), notes: '<script>alert(1)</script>' });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('GRN export shows ordered / received / rejected and the accepted quantity', () => {
    const doc = buildGoodsReceiptDoc({
      receiptCode: 'CGR-2026-0005', grnNumber: '3333', status: 'POSTED', po: { poCode: 'PO-2026-4298' },
      lines: [{ item: { itemCode: 'FG-NP-004' }, uom: { code: 'GRS' }, quantityOrdered: 3150, quantityReceived: 3150, quantityAccepted: 3150, quantityRejected: 0, unitPrice: 400 }],
    });
    expect(doc.number).toBe('CGR-2026-0005 (GRN 3333)');
    expect(doc.lines?.[0]).toEqual(expect.objectContaining({ quantity: 3150, amount: 1260000 }));
    expect(String(doc.lines?.[0].description)).toContain('Ordered 3150');
  });

  it('invoice export includes paid and balance due', () => {
    const doc = buildPurchaseInvoiceDoc({ invoiceCode: 'PINV-1', totalAmount: 1298, paidAmount: 400, subtotal: 1100, taxAmount: 198, lines: [] });
    expect(doc.totals).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Paid', value: 400 }),
      expect.objectContaining({ label: 'Balance Due', value: 898 }),
    ]));
  });
});
