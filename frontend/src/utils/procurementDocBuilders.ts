import apiService from '../services/api';
import type { ProcurementDocument } from './procurementDocExport';
import { receiptCurrency, receiptDivision, receiptPurchaseType, receiptReference, stripReceiptTags } from './goodsReceiptPrint';

/** Unwrap `{ success, data }` API bodies. */
const unwrap = (res: any) => (res && typeof res === 'object' && 'data' in res && !Array.isArray(res) ? res.data : res);

const itemCode = (l: any) => l?.item?.itemCode || l?.itemCode || '—';
const itemName = (l: any) => l?.item?.name || l?.itemName || l?.description || null;
const uom = (l: any) => l?.uom?.code || l?.uomCode || '';
const num = (v: any) => (v === null || v === undefined || v === '' ? null : Number(v));
const fxMeta = (currency?: string, rate?: any) =>
  currency && currency !== 'PKR' ? [{ label: 'Exchange Rate', value: rate ? `1 ${currency} = PKR ${Number(rate)}` : 'Not set' }] : [];

export function buildRequisitionDoc(pr: any): ProcurementDocument {
  return {
    docType: 'Purchase Requisition',
    number: pr.requisitionCode,
    date: pr.createdAt,
    status: pr.status,
    currency: pr.currencyCode || 'PKR',
    meta: [
      { label: 'Title', value: pr.title },
      { label: 'Origin', value: pr.purchaseOrigin },
      { label: 'Department', value: pr.department },
      { label: 'Required By', value: pr.requestedDeliveryDate },
    ],
    lines: (pr.lines || []).map((l: any) => ({
      item: itemCode(l),
      description: [itemName(l), l.supplier?.name ? `Preferred: ${l.supplier.name}` : null].filter(Boolean).join(' - ') || null,
      quantity: num(l.quantity),
      uom: uom(l),
      rate: num(l.estimatedUnitPrice),
      amount: num(l.estimatedTotalPrice),
    })),
    totals: [{ label: 'Estimated Total', value: (pr.lines || []).reduce((s: number, l: any) => s + Number(l.estimatedTotalPrice || 0), 0), strong: true }],
    notes: pr.notes || pr.description,
  };
}

export function buildRfqDoc(rfq: any): ProcurementDocument {
  const suppliers = (rfq.rfqSuppliers || []).map((rs: any) => rs.supplier?.name).filter(Boolean);
  return {
    docType: 'Request for Quotation',
    number: rfq.rfqCode,
    date: rfq.issueDate || rfq.createdAt,
    status: rfq.status,
    partyLabel: 'Suppliers',
    partyName: suppliers.join(', ') || rfq.supplier?.name,
    partyPhone: suppliers.length === 1 ? rfq.rfqSuppliers?.[0]?.supplier?.phone : rfq.supplier?.phone,
    meta: [
      { label: 'Title', value: rfq.title },
      { label: 'Quotation Due', value: rfq.dueDate },
      { label: 'PR #', value: rfq.requisition?.requisitionCode },
    ],
    lines: (rfq.lines || []).map((l: any) => ({ item: itemCode(l), description: itemName(l), quantity: num(l.quantity), uom: uom(l) })),
    notes: rfq.notes || rfq.description,
  };
}

export function buildQuotationDoc(q: any): ProcurementDocument {
  return {
    docType: 'Supplier Quotation',
    number: q.quotationCode,
    date: q.quotationDate || q.createdAt,
    status: q.status,
    partyName: q.supplier?.name,
    partyPhone: q.supplier?.phone,
    currency: q.currencyCode || 'PKR',
    meta: [
      { label: 'RFQ #', value: q.rfq?.rfqCode },
      { label: 'Valid Until', value: q.validUntil },
      { label: 'Payment Terms', value: q.paymentTerms },
      { label: 'Delivery Terms', value: q.deliveryTerms },
      { label: 'Lead Time (days)', value: q.deliveryLeadTimeDays },
    ],
    lines: (q.lines || []).map((l: any) => ({
      item: itemCode(l), description: itemName(l), quantity: num(l.quantity), uom: uom(l), rate: num(l.unitPrice), amount: num(l.totalPrice),
    })),
    totals: [
      ...(Number(q.discountPercent) ? [{ label: 'Discount', value: `${Number(q.discountPercent)}%` }] : []),
      ...(Number(q.taxPercent) ? [{ label: 'Tax', value: `${Number(q.taxPercent)}%` }] : []),
      { label: 'Grand Total', value: Number(q.totalAmount || 0), strong: true },
    ],
    notes: q.notes || q.evaluationNotes,
  };
}

export function buildPurchaseOrderDoc(po: any): ProcurementDocument {
  const currency = po.currencyCode || 'PKR';
  return {
    docType: 'Purchase Order',
    number: po.poCode,
    date: po.orderDate,
    status: po.status,
    partyName: po.supplier?.name || po.supplierName,
    partyPhone: po.supplier?.phone,
    currency,
    meta: [
      { label: 'PR #', value: po.requisition?.requisitionCode },
      { label: 'Quotation #', value: po.quotation?.quotationCode },
      {
        label: 'Division',
        value: (() => {
          const d = po.division || po.warehouse?.division;
          const name = d?.name || po.divisionName;
          const code = d?.code || d?.divisionCode || po.divisionCode;
          if (name) return code && code !== name ? `${name} (${code})` : name;
          return code || null;
        })(),
      },
      { label: 'Warehouse', value: po.warehouse?.name },
      { label: 'Supplier Ref / Bill #', value: po.supplierBillNo || po.supplierRefNo || po.supplierReference },
      { label: 'Expected Delivery', value: po.expectedDeliveryDate },
      { label: 'Origin', value: po.purchaseOrigin },
      ...fxMeta(currency, po.exchangeRate),
      { label: 'Payment Terms', value: po.paymentTerms },
    ],
    lines: (po.lines || []).map((l: any) => ({
      item: itemCode(l),
      description: [itemName(l), Number(l.receivedQuantity) ? `Received ${Number(l.receivedQuantity)}` : null].filter(Boolean).join(' - ') || null,
      quantity: num(l.quantity), uom: uom(l), rate: num(l.unitPrice), amount: num(l.totalPrice),
    })),
    totals: [
      { label: 'Subtotal', value: Number(po.subtotal || 0) },
      ...(Number(po.discountAmount) ? [{ label: 'Discount', value: -Number(po.discountAmount) }] : []),
      { label: 'Tax', value: Number(po.taxAmount || 0) },
      ...(Number(po.shippingCost) ? [{ label: 'Shipping', value: Number(po.shippingCost) }] : []),
      { label: 'Grand Total', value: Number(po.totalAmount || 0), strong: true },
    ],
    notes: po.notes,
  };
}

export function buildGoodsReceiptDoc(g: any): ProcurementDocument {
  return {
    docType: 'Goods Receipt Note',
    number: g.grnNumber && g.grnNumber !== g.receiptCode ? `${g.receiptCode} (GRN ${g.grnNumber})` : g.receiptCode,
    date: g.receiptDate,
    status: g.status,
    partyName: g.supplier?.name || g.supplierName,
    partyPhone: g.supplier?.phone,
    currency: receiptCurrency(g),
    meta: [
      { label: 'PO / PR #', value: receiptReference(g) },
      { label: 'Division', value: receiptDivision(g) },
      { label: 'Purchase Type', value: receiptPurchaseType(g) },
      { label: 'Receiving Warehouse', value: g.warehouse?.name || g.warehouseName },
      { label: 'Delivery Note', value: g.deliveryNoteNumber },
      ...fxMeta(receiptCurrency(g), g.exchangeRate || g.po?.exchangeRate),
    ],
    lines: (g.lines || []).map((l: any) => ({
      item: itemCode(l),
      description: [
        itemName(l),
        `Ordered ${Number(l.quantityOrdered || 0)}`,
        `Received ${Number(l.quantityReceived || 0)}`,
        Number(l.quantityRejected) ? `Rejected ${Number(l.quantityRejected)}` : null,
      ].filter(Boolean).join(' | '),
      quantity: num(l.quantityAccepted),
      uom: uom(l),
      rate: num(l.unitPrice),
      amount: l.unitPrice != null ? Number(l.quantityAccepted || 0) * Number(l.unitPrice || 0) : null,
    })),
    notes: stripReceiptTags(g.notes) || null,
  };
}

export function buildPurchaseReturnDoc(r: any): ProcurementDocument {
  return {
    docType: 'Purchase Return',
    number: r.returnCode,
    date: r.returnDate,
    status: r.status,
    partyName: r.supplier?.name,
    partyPhone: r.supplier?.phone,
    currency: r.currencyCode || r.po?.currencyCode || 'PKR',
    meta: [
      { label: 'PO #', value: r.po?.poCode },
      { label: 'Warehouse', value: r.warehouse?.name },
      { label: 'Reason', value: r.reason },
      ...fxMeta(r.currencyCode, r.exchangeRate),
    ],
    lines: (r.lines || []).map((l: any) => ({
      item: itemCode(l), description: itemName(l), quantity: num(l.quantity), uom: uom(l),
      rate: num(l.unitPrice), amount: Number(l.quantity || 0) * Number(l.unitPrice || 0),
    })),
    totals: [{ label: 'Return Total', value: Number(r.totalAmount || 0), strong: true }],
    notes: r.notes,
  };
}

export function buildPurchaseInvoiceDoc(i: any): ProcurementDocument {
  const currency = i.currencyCode || 'PKR';
  return {
    docType: 'Purchase Invoice',
    number: i.invoiceCode,
    date: i.invoiceDate,
    status: i.status,
    partyName: i.supplier?.name,
    partyPhone: i.supplier?.phone,
    currency,
    meta: [
      { label: 'Supplier Invoice #', value: i.supplierInvoiceNumber },
      { label: 'PO #', value: i.po?.poCode },
      { label: 'Due Date', value: i.dueDate },
      { label: '3-Way Match', value: String(i.matchingStatus || '').replace(/_/g, ' ') },
      { label: 'Payment Status', value: i.paymentStatus },
      ...fxMeta(currency, i.exchangeRate),
    ],
    lines: (i.lines || []).map((l: any) => ({
      item: itemCode(l), description: itemName(l), quantity: num(l.quantity), uom: uom(l), rate: num(l.unitPrice), amount: num(l.totalPrice),
    })),
    totals: [
      { label: 'Subtotal', value: Number(i.subtotal || 0) },
      { label: 'Tax', value: Number(i.taxAmount || 0) },
      ...(Number(i.discountAmount) ? [{ label: 'Discount', value: -Number(i.discountAmount) }] : []),
      { label: 'Invoice Total', value: Number(i.totalAmount || 0), strong: true },
      { label: 'Paid', value: Number(i.paidAmount || 0) },
      { label: 'Balance Due', value: Math.max(0, Number(i.totalAmount || 0) - Number(i.paidAmount || 0)), strong: true },
    ],
    notes: i.notes || i.varianceNotes,
  };
}

export function buildSupplierDoc(s: any, ledger?: any): ProcurementDocument {
  return {
    docType: 'Supplier Profile',
    number: s.supplierCode,
    date: s.createdAt,
    status: s.status,
    partyName: s.name,
    partyPhone: s.phone,
    currency: s.currencyCode || 'PKR',
    meta: [
      { label: 'Contact', value: s.contactPerson },
      { label: 'Phone', value: s.phone },
      { label: 'Email', value: s.email },
      { label: 'Address', value: [s.addressLine1, s.city, s.state, s.country].filter(Boolean).join(', ') },
      { label: 'Tax Number', value: s.taxNumber },
      { label: 'Payment Terms', value: s.paymentTerms },
      ...(ledger?.summary
        ? [
            { label: 'Balance Due (PKR)', value: Number(ledger.summary.balanceDue || 0).toFixed(2) },
            { label: 'Unbilled Receipts (PKR)', value: Number(ledger.summary.unbilledReceipts || 0).toFixed(2) },
          ]
        : []),
    ],
    lines: (s.items || []).map((si: any) => ({
      item: si.item?.itemCode || si.itemCode || '—',
      description: si.item?.name || si.itemName || null,
      quantity: si.minOrderQuantity ?? null,
      uom: si.uom?.code || '',
      rate: num(si.unitPrice),
      amount: null,
    })),
    notes: s.notes,
  };
}

/** Fetch a document's detail record and build its export model. */
export async function loadProcurementDoc(
  kind: 'requisitions' | 'rfqs' | 'quotations' | 'orders' | 'receipts' | 'returns' | 'invoices' | 'suppliers',
  id: string,
): Promise<ProcurementDocument> {
  const rec = unwrap(await apiService.get<any>(`/procurement/${kind}/${id}`));
  switch (kind) {
    case 'requisitions': return buildRequisitionDoc(rec);
    case 'rfqs': return buildRfqDoc(rec);
    case 'quotations': return buildQuotationDoc(rec);
    case 'orders': return buildPurchaseOrderDoc(rec);
    case 'receipts': return buildGoodsReceiptDoc(rec);
    case 'returns': return buildPurchaseReturnDoc(rec);
    case 'invoices': return buildPurchaseInvoiceDoc(rec);
    default: {
      let ledger: any = null;
      try {
        ledger = unwrap(await apiService.get<any>(`/procurement/suppliers/${id}/ledger`));
      } catch {
        ledger = null;
      }
      return buildSupplierDoc(rec, ledger);
    }
  }
}
