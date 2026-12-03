import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import dayjs from 'dayjs';
import { formatDecimal } from './numberFormat';
import { getLogoUrl, printHtmlContent } from './printTemplates';
import {
  DEFAULT_COMPANY_NAME,
  renderWhatsAppTemplate,
  buildWhatsAppShareUrl,
  type WhatsAppTemplateKey,
} from './whatsappTemplateRenderer';

/**
 * One procurement document (PR, RFQ, Quotation, PO, GRN, Return, Invoice,
 * Supplier) normalised for Print / PDF / WhatsApp, so all eight screens
 * export the same complete, untruncated layout.
 */
export interface ProcurementDocument {
  /** e.g. "Purchase Requisition", "Goods Receipt Note". */
  docType: string;
  /** Full document number (never truncated), e.g. "PR-2026-0014". */
  number: string;
  date?: string | null;
  status?: string | null;
  partyLabel?: string;
  partyName?: string | null;
  partyPhone?: string | null;
  currency?: string | null;
  /** Header facts shown under the title, e.g. PO #, Warehouse, Exchange rate. */
  meta?: Array<{ label: string; value: string | number | null | undefined }>;
  lines?: Array<{
    item: string;
    description?: string | null;
    quantity?: number | string | null;
    uom?: string | null;
    rate?: number | string | null;
    amount?: number | string | null;
  }>;
  totals?: Array<{ label: string; value: number | string | null | undefined; strong?: boolean }>;
  notes?: string | null;
}

const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const fmtDate = (d?: string | null) => (d ? dayjs(d).format('DD MMM YYYY') : '—');
const fmtQty = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : formatDecimal(Number(v)));
const fmtMoney = (currency: string | null | undefined, v: unknown) =>
  v === null || v === undefined || v === '' ? '—' : `${currency || 'PKR'} ${formatDecimal(Number(v))}`;
const statusLabel = (s?: string | null) =>
  (s || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

export function hasPricing(doc: ProcurementDocument): boolean {
  return (doc.lines || []).some((l) => l.rate !== undefined && l.rate !== null && l.rate !== '');
}

/** Print-ready HTML body (uses the shared ERP print stylesheet). */
export function buildProcurementDocumentHtml(doc: ProcurementDocument): string {
  const priced = hasPricing(doc);
  const metaHtml = [
    { label: 'Date', value: fmtDate(doc.date) },
    { label: 'Status', value: statusLabel(doc.status) || '—' },
    ...(doc.partyName ? [{ label: doc.partyLabel || 'Supplier', value: doc.partyName }] : []),
    ...(doc.meta || []),
  ]
    .filter((m) => m.value !== undefined && m.value !== null && m.value !== '')
    .map((m) => `<tr><td style="width: 34%; font-weight: 700;">${esc(m.label)}</td><td>${esc(m.value)}</td></tr>`)
    .join('');

  const headers = ['#', 'Item', 'Description', 'Quantity', 'Unit', ...(priced ? ['Rate', 'Amount'] : [])];
  const rows = (doc.lines || [])
    .map(
      (l, i) => `<tr>
        <td style="text-align:center;">${i + 1}</td>
        <td style="white-space: nowrap; font-weight: 600;">${esc(l.item)}</td>
        <td>${esc(l.description || '')}</td>
        <td style="text-align:right;">${fmtQty(l.quantity)}</td>
        <td>${esc(l.uom || '')}</td>
        ${priced ? `<td style="text-align:right;">${fmtMoney(doc.currency, l.rate)}</td><td style="text-align:right;">${fmtMoney(doc.currency, l.amount)}</td>` : ''}
      </tr>`,
    )
    .join('');
  const totals = (doc.totals || [])
    .map(
      (t) => `<tr><td style="text-align:right; ${t.strong ? 'font-weight:800;' : ''}">${esc(t.label)}</td>
        <td style="text-align:right; width: 180px; ${t.strong ? 'font-weight:800;' : ''}">${typeof t.value === 'number' ? fmtMoney(doc.currency, t.value) : esc(t.value ?? '—')}</td></tr>`,
    )
    .join('');

  return `
    <div class="company-header">
      <div class="company-logo-info">
        <img class="company-logo" src="${getLogoUrl()}" alt="Logo" onerror="this.style.display='none'" />
        <div>
          <div class="company-name">${esc(DEFAULT_COMPANY_NAME)}</div>
          <div class="company-sub">Procurement | Printed on ${esc(dayjs().format('DD MMM YYYY HH:mm'))}</div>
        </div>
      </div>
      <div class="doc-badge-box">
        <div class="doc-badge">${esc(doc.docType.toUpperCase())}</div>
        <div class="doc-badge-sub" style="white-space: nowrap;">No. ${esc(doc.number)}</div>
      </div>
    </div>
    <table class="print-table" style="margin-bottom: 12px;"><tbody>${metaHtml}</tbody></table>
    <table class="print-table">
      <thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${rows || `<tr><td colspan="${headers.length}" style="text-align:center; padding: 14px;">No line items</td></tr>`}</tbody>
    </table>
    ${totals ? `<table class="print-table" style="margin-top: 10px; width: auto; margin-left: auto;"><tbody>${totals}</tbody></table>` : ''}
    ${doc.notes ? `<div style="margin-top: 12px; font-size: 11px;"><strong>Notes:</strong> ${esc(doc.notes)}</div>` : ''}
    <div style="display:flex; justify-content: space-between; margin-top: 48px; font-size: 11px;">
      <div style="border-top: 1px solid #334155; width: 30%; text-align:center; padding-top: 4px;">Prepared by</div>
      <div style="border-top: 1px solid #334155; width: 30%; text-align:center; padding-top: 4px;">Checked by</div>
      <div style="border-top: 1px solid #334155; width: 30%; text-align:center; padding-top: 4px;">Approved by</div>
    </div>
    <div class="footer-note">Printed from PWI ERP System on ${esc(new Date().toLocaleString())}</div>
  `;
}

export function printProcurementDocument(doc: ProcurementDocument): void {
  printHtmlContent(`${doc.docType} ${doc.number}`, buildProcurementDocumentHtml(doc));
}

/** A4 PDF with the same content, saved as "<Type>-<Number>.pdf". */
export function downloadProcurementPdf(doc: ProcurementDocument): void {
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const left = 14;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(13);
  pdf.text(DEFAULT_COMPANY_NAME, left, 16);
  pdf.setFontSize(11);
  pdf.text(doc.docType.toUpperCase(), 196, 16, { align: 'right' });
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9);
  pdf.text(`No. ${doc.number}`, 196, 22, { align: 'right' });
  pdf.text(`Printed on ${dayjs().format('DD MMM YYYY HH:mm')}`, left, 22);

  const meta = [
    ['Date', fmtDate(doc.date)],
    ['Status', statusLabel(doc.status) || '—'],
    ...(doc.partyName ? [[doc.partyLabel || 'Supplier', doc.partyName]] : []),
    ...(doc.meta || []).filter((m) => m.value !== undefined && m.value !== null && m.value !== '').map((m) => [m.label, String(m.value)]),
  ];
  autoTable(pdf, {
    startY: 27,
    body: meta,
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 1.8 },
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 55 } },
  });

  const priced = hasPricing(doc);
  autoTable(pdf, {
    startY: ((pdf as any).lastAutoTable?.finalY || 40) + 5,
    head: [['#', 'Item', 'Description', 'Quantity', 'Unit', ...(priced ? ['Rate', 'Amount'] : [])]],
    body: (doc.lines || []).map((l, i) => [
      String(i + 1),
      l.item,
      l.description || '',
      fmtQty(l.quantity),
      l.uom || '',
      ...(priced ? [fmtMoney(doc.currency, l.rate), fmtMoney(doc.currency, l.amount)] : []),
    ]),
    theme: 'striped',
    headStyles: { fillColor: [30, 41, 59] },
    styles: { fontSize: 8, cellPadding: 1.6, overflow: 'linebreak' },
    columnStyles: { 0: { cellWidth: 8 }, 1: { cellWidth: 32 }, 3: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
  });

  if (doc.totals?.length) {
    autoTable(pdf, {
      startY: ((pdf as any).lastAutoTable?.finalY || 60) + 3,
      body: doc.totals.map((t) => [t.label, typeof t.value === 'number' ? fmtMoney(doc.currency, t.value) : String(t.value ?? '—')]),
      theme: 'plain',
      margin: { left: 110 },
      styles: { fontSize: 9, halign: 'right' },
      columnStyles: { 0: { fontStyle: 'bold' } },
    });
  }
  let y = ((pdf as any).lastAutoTable?.finalY || 80) + 8;
  if (doc.notes) {
    pdf.setFontSize(8.5);
    const wrapped = pdf.splitTextToSize(`Notes: ${doc.notes}`, 182);
    pdf.text(wrapped, left, y);
    y += wrapped.length * 4 + 4;
  }
  y = Math.min(Math.max(y + 18, 250), 280);
  pdf.setFontSize(8.5);
  ['Prepared by', 'Checked by', 'Approved by'].forEach((label, i) => {
    const x = left + i * 63;
    pdf.line(x, y, x + 55, y);
    pdf.text(label, x + 27.5, y + 4, { align: 'center' });
  });
  pdf.save(`${doc.docType.replace(/\s+/g, '-')}-${doc.number}.pdf`);
}

function resolveProcurementTemplateKey(docType: string): WhatsAppTemplateKey {
  const t = String(docType || '').toLowerCase();
  if (t.includes('requisition') || t === 'pr') return 'PURCHASE_REQUISITION';
  if (t.includes('rfq') || t.includes('request for quotation')) return 'PURCHASE_RFQ';
  if (t.includes('quotation')) return 'PURCHASE_QUOTATION';
  if (t.includes('receipt') || t.includes('grn')) return 'GOODS_RECEIPT';
  if (t.includes('return')) return 'PURCHASE_RETURN';
  if (t.includes('invoice')) return 'PURCHASE_INVOICE';
  return 'purchaseOrder';
}

/**
 * WhatsApp summary text rendered through Settings -> WhatsApp Messages
 * (`whatsappTemplateRenderer.ts`) so admin header/footer/signature overrides apply.
 */
export function buildProcurementWhatsAppText(
  doc: ProcurementDocument,
  opts?: { includeRates?: boolean },
): string {
  // Quantities-only by default; unit rates and totals are opt-in.
  const includeRates = opts?.includeRates === true;
  const templateKey = resolveProcurementTemplateKey(doc.docType);
  const isPurchaseOrder = templateKey === 'purchaseOrder';
  const lines = (doc.lines || []).slice(0, 20).map((l, i) => {
    const qty = `${fmtQty(l.quantity)}${l.uom ? ` ${l.uom}` : ''}`;
    const ratePart =
      includeRates && l.rate !== undefined && l.rate !== null && l.rate !== '' && Number(l.rate) > 0
        ? ` @ ${fmtMoney(doc.currency, l.rate)}`
        : '';
    const amountPart =
      includeRates && l.amount !== undefined && l.amount !== null && l.amount !== ''
        ? ` - ${fmtMoney(doc.currency, l.amount)}`
        : '';
    if (isPurchaseOrder) {
      const label = l.description ? `${l.item} — ${l.description}` : l.item;
      return `${i + 1}. *${label}* : ${qty}${ratePart}${amountPart}`;
    }
    const descPart = l.description ? ` (${l.description})` : '';
    return `${i + 1}. *${l.item}*${descPart}: ${qty}${ratePart}${amountPart}`;
  });
  const more = (doc.lines || []).length > 20 ? `\n_...and ${(doc.lines || []).length - 20} more item(s)_` : '';
  const itemsText = lines.length > 0 ? `${lines.join('\n')}${more}` : 'No line items recorded.';

  const metaEntries = (doc.meta || []).filter(
    (m) => m.value !== undefined && m.value !== null && String(m.value).trim() !== '',
  );
  const metaLines = metaEntries.length > 0
    ? `${metaEntries.map((m) => `*${m.label}:* ${m.value}`).join('\n')}\n`
    : '';
  const partyLine = doc.partyName ? `*${doc.partyLabel || 'Supplier'}:* ${doc.partyName}\n` : '';
  const totalsText = includeRates && (doc.totals || []).length > 0
    ? `\n${(doc.totals || [])
        .map((t) => `*${t.label}:* ${typeof t.value === 'number' ? fmtMoney(doc.currency, t.value) : t.value ?? '—'}`)
        .join('\n')}\n`
    : '';
  const notesBlock = doc.notes ? `\n*Notes:* ${doc.notes}\n` : '';

  if (templateKey === 'purchaseOrder') {
    const findMeta = (labelPrefix: string) =>
      metaEntries.find((m) => m.label.toLowerCase().includes(labelPrefix))?.value;
    const grandTotalEntry =
      (doc.totals || []).find((t) => t.strong) ??
      (doc.totals || []).find((t) => t.label.toLowerCase().includes('grand')) ??
      (doc.totals || []).find((t) => t.label.toLowerCase().includes('total') && !t.label.toLowerCase().includes('sub')) ??
      (doc.totals || [])[(doc.totals || []).length - 1];
    const grandTotalStr = grandTotalEntry
      ? (typeof grandTotalEntry.value === 'number' ? fmtMoney(doc.currency, grandTotalEntry.value) : String(grandTotalEntry.value ?? '—'))
      : '—';
    const supplierRef = findMeta('supplier ref') || findMeta('bill');
    const deliveryRaw = findMeta('delivery') || findMeta('expected');
    return renderWhatsAppTemplate(
      'purchaseOrder',
      {
        company: DEFAULT_COMPANY_NAME,
        supplier: doc.partyName || 'Supplier',
        doc_no: doc.number || '',
        date: fmtDate(doc.date),
        delivery_date: deliveryRaw ? fmtDate(String(deliveryRaw)) : '—',
        division: String(findMeta('division') || 'Not assigned'),
        warehouse: String(findMeta('warehouse') || findMeta('store') || '—'),
        payment_terms: String(findMeta('payment') || 'Standard'),
        supplier_ref_line: supplierRef ? `*Supplier Ref / Bill #:* ${supplierRef}\n` : '',
        status: statusLabel(doc.status) || '—',
        amount_line: includeRates ? `*Total PO Value:* ${grandTotalStr}\n` : '',
        amount: includeRates ? grandTotalStr : 'Hidden',
        items: itemsText,
      },
      false,
      { signature: true },
    );
  }

  return renderWhatsAppTemplate(
    templateKey,
    {
      company: DEFAULT_COMPANY_NAME,
      doc_no: doc.number || '',
      date: fmtDate(doc.date),
      status: statusLabel(doc.status) || '—',
      party_line: partyLine,
      meta_lines: metaLines,
      items: itemsText,
      totals_block: totalsText,
      notes_block: notesBlock,
    },
    false,
    { signature: true },
  );
}

export function shareProcurementWhatsApp(
  doc: ProcurementDocument,
  opts?: { includeRates?: boolean; customText?: string },
): void {
  const text = opts?.customText ?? buildProcurementWhatsAppText(doc, { includeRates: opts?.includeRates });
  const url = buildWhatsAppShareUrl(text, doc.partyPhone || undefined);
  try {
    navigator.clipboard?.writeText(text).catch(() => undefined);
  } catch {
    /* clipboard is optional */
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
