import dayjs from 'dayjs';
import { getCompanyAddressHtml, getCompanyNameHtml } from './companyProfile';
import { formatDecimal, formatQty } from './numberFormat';
import { getLogoUrl, printHtmlContent } from './printTemplates';

/**
 * Display helpers and inbound print documents for goods receipts. The sales /
 * dispatch gate pass lives in `printTemplates.ts`; receipts never use it, so no
 * SOC, customer or dispatch wording can appear on an inward document.
 */

const DASH = '—';
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** User notes without the `[Division: <uuid>] [Origin: X]` tags the API stores in front of them. */
export const stripReceiptTags = (notes: unknown): string =>
  String(notes ?? '').replace(/\[(Division|Origin):[^\]]*\]\s*/gi, '').trim();

/** Linked documents, e.g. "PO-CCD-2026-0001 / PR-2026-0601-204302-346" ('—' when none). */
export function receiptReference(r: any): string {
  const notes = String(r?.notes ?? '');
  const po = r?.po?.poCode || r?.poCode || notes.match(/PO #([A-Z0-9-]+)/i)?.[1];
  const pr = r?.po?.requisition?.requisitionCode || notes.match(/PR #([A-Z0-9-]+)/i)?.[1];
  return [po, pr].filter(Boolean).join(' / ') || DASH;
}

/** "Control Cable Division (DIV-002-CCD)". `divisions` resolves the id when the API sent no name. */
export function receiptDivision(r: any, divisions: Array<{ id: string; code?: string; name: string }> = []): string {
  const match = divisions.find((d) => d.id === r?.divisionId);
  const name = r?.divisionName || match?.name;
  const code = r?.divisionCode || match?.code;
  if (!name) return code || DASH;
  return code ? `${name} (${code})` : name;
}

/** IMPORT / LOCAL as derived by the API from the receipt, its PO, currency and supplier. */
export const receiptPurchaseType = (r: any): 'IMPORT' | 'LOCAL' =>
  String(r?.purchaseType || '').toUpperCase() === 'IMPORT' ? 'IMPORT' : 'LOCAL';

export const receiptCurrency = (r: any): string => r?.currencyCode || r?.po?.currencyCode || 'PKR';

const receiptSupplier = (r: any): string => r?.supplier?.name || r?.supplierName || DASH;
const receiptWarehouse = (r: any): string => r?.warehouse?.name || r?.warehouseName || DASH;
const receiptLines = (r: any): any[] => r?.lines || r?.items || [];
const receiptDate = (r: any): string => (r?.receiptDate ? dayjs(r.receiptDate).format('DD/MM/YYYY') : DASH);
const statusText = (s: unknown): string => {
  const v = String(s || 'DRAFT').replace(/_/g, ' ').toLowerCase();
  return v.charAt(0).toUpperCase() + v.slice(1);
};

/** Names may carry a nipple spec after `__`; raw ids are never printed. */
const lineNameHtml = (l: any): string => {
  const raw = [l?.item?.name, l?.itemName].find((n) => typeof n === 'string' && n.trim() && !UUID_RE.test(n.trim()));
  const [primary, ...rest] = String(raw || 'Item name unavailable').split('__').map((p) => p.trim()).filter(Boolean);
  const spec = rest.length ? `<div style="font-size: 9.5px; color: #475569;">${esc(rest.join(' '))}</div>` : '';
  return `<div style="font-weight: 700;">${esc(primary)}</div>${spec}`;
};
const lineCode = (l: any): string => l?.item?.itemCode || l?.itemCode || DASH;
const lineUom = (l: any): string => l?.uom?.code || l?.uomCode || 'PCS';

const received = (l: any): number => Number(l?.quantityReceived ?? l?.quantity ?? 0);
const accepted = (l: any): number => Number(l?.quantityAccepted ?? received(l));

/** Inspection result for one line. Never claims goods passed before they were accepted. */
function inspectionRemark(l: any, status: unknown): string {
  const rejected = Number(l?.quantityRejected || 0);
  if (rejected > 0) return `Rejected ${formatQty(rejected)} ${lineUom(l)}`;
  switch (String(status || '').toUpperCase()) {
    case 'ACCEPTED':
    case 'POSTED':
      return 'Accepted';
    case 'REJECTED':
      return 'Rejected';
    case 'CANCELLED':
      return 'Cancelled';
    case 'INSPECTION':
      return 'Under inspection';
    default:
      return 'Pending inspection';
  }
}

/** "1,060.5 KG + 20 PCS": quantities in different units are never added together. */
function totalByUom(lines: any[], pick: (l: any) => number): string {
  const totals = new Map<string, number>();
  for (const l of lines) totals.set(lineUom(l), (totals.get(lineUom(l)) || 0) + pick(l));
  return Array.from(totals, ([uom, q]) => `${formatQty(q)} ${uom}`).join(' + ') || '0';
}

const RECEIPT_STYLES = `
  <style>
    .gr-doc .info-row { gap: 10px; }
    .gr-doc .info-label { flex-shrink: 0; }
    .gr-doc .info-val, .gr-doc table.print-table th, .gr-doc table.print-table td { min-width: 0; overflow-wrap: anywhere; }
    .gr-doc table.print-table { table-layout: fixed; }
    .gr-doc table.print-table th { font-size: 8.5px; letter-spacing: 0; padding: 6px 4px; }
    .gr-doc table.print-table td { font-size: 10px; padding: 6px 4px; vertical-align: top; }
    .gr-doc table.print-table tfoot td { font-weight: 800; border-top: 2px solid #0f172a; background: #f1f5f9 !important; }
    .gr-doc table.print-table tr, .gr-doc .info-card, .gr-doc .signatures { break-inside: avoid; }
    .gr-doc .num { text-align: right; }
    .gr-doc .mid { text-align: center; }
    .gr-doc .remarks { border: 1px solid #cbd5e1; border-radius: 4px; padding: 8px 10px; white-space: pre-wrap; overflow-wrap: anywhere; }
    .gr-doc .sig-box small { color: #64748b; font-weight: 400; }
  </style>`;

const infoRow = (label: string, value: string): string =>
  `<div class="info-row"><span class="info-label">${esc(label)}:</span><span class="info-val">${esc(value || DASH)}</span></div>`;
const infoCard = (title: string, rows: Array<[string, string]>): string =>
  `<div class="info-card"><div class="info-card-title">${esc(title)}</div>${rows.map(([l, v]) => infoRow(l, v)).join('')}</div>`;
const signatures = (boxes: Array<[string, string]>): string =>
  `<div class="signatures" style="margin-top: 44px; grid-template-columns: repeat(${boxes.length}, 1fr);">${boxes
    .map(([title, note]) => `<div class="sig-box">${esc(title)}<br/><small>(${esc(note)})</small></div>`)
    .join('')}</div>`;
const remarks = (r: any, label: string): string => {
  const text = stripReceiptTags(r?.notes);
  return text ? `<div class="remarks"><strong>${esc(label)}:</strong> ${esc(text)}</div>` : '';
};
const header = (title: string, number: string, sub: string): string => `
  <div class="company-header">
    <div class="company-logo-info">
      <img class="company-logo" data-company-logo="1" src="${getLogoUrl()}" alt="Logo" onerror="this.style.display='none'" />
      <div>
        <div class="company-name">${getCompanyNameHtml()}</div>
        <div class="company-sub">${getCompanyAddressHtml()}</div>
      </div>
    </div>
    <div class="doc-badge-box" style="flex-shrink: 0; margin-left: 12px;">
      <div class="doc-badge" style="white-space: nowrap;">${esc(title)}</div>
      <div class="doc-badge-sub" style="font-size: 11px; color: #0f172a;">${esc(number)}</div>
      <div class="doc-badge-sub">${esc(sub)}</div>
    </div>
  </div>`;

/** Inward gate pass for a goods receipt (quantities only, no prices). */
export function printInwardGatePass(r: any, divisionLabel: string): void {
  if (!r) return;
  const lines = receiptLines(r);
  const reference = receiptReference(r);
  const passNo = `GP-IN-${r.receiptCode}`;
  const vehicle = String(r.notes ?? '').match(/Vehicle\s*(?:No\.?|#)?\s*:\s*([A-Za-z0-9 -]+)/i)?.[1]?.trim();
  const blank = '____________________';
  const printed = dayjs().format('DD/MM/YYYY HH:mm');

  const rows = lines
    .map(
      (l, i) => `<tr>
        <td class="mid">${i + 1}</td>
        <td style="font-weight: 700;">${esc(reference)}</td>
        <td><div style="font-family: monospace; font-weight: 700; color: #475569;">${esc(lineCode(l))}</div>${lineNameHtml(l)}</td>
        <td class="num">${formatQty(Number(l.quantityOrdered || 0))} ${esc(lineUom(l))}</td>
        <td class="num" style="font-weight: 800;">${formatQty(received(l))} ${esc(lineUom(l))}</td>
        <td>${esc(inspectionRemark(l, r.status))}</td>
      </tr>`,
    )
    .join('');

  printHtmlContent(
    esc(`Inward Gate Pass - ${passNo}`),
    `${RECEIPT_STYLES}<div class="gr-doc">
    ${header('INWARD GATE PASS', passNo, `Printed ${printed}`)}
    <div class="info-grid">
      ${infoCard('Inbound Receipt Summary', [
        ['Supplier', receiptSupplier(r)],
        ['PO / PR #', reference],
        ['GRN #', r.grnNumber || DASH],
        ['Receipt Code', r.receiptCode || DASH],
        ['Receipt Date', receiptDate(r)],
        ['Receipt Status', statusText(r.status)],
      ])}
      ${infoCard('Receiving & Transport', [
        ['Division', divisionLabel],
        ['Purchase Type', receiptPurchaseType(r)],
        ['Receiving Warehouse', receiptWarehouse(r)],
        ['Delivery Note / Challan #', r.deliveryNoteNumber || DASH],
        ['Vehicle #', vehicle || blank],
        ['Driver Name & CNIC', blank],
      ])}
    </div>
    <table class="print-table">
      <colgroup><col style="width: 5%;" /><col style="width: 21%;" /><col style="width: 35%;" /><col style="width: 12%;" /><col style="width: 13%;" /><col style="width: 14%;" /></colgroup>
      <thead><tr><th>#</th><th style="text-align: left;">PO / PR #</th><th style="text-align: left;">Material Description</th><th class="num">Ordered</th><th class="num">Received</th><th style="text-align: left;">Inspection</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="mid">No line items recorded</td></tr>'}</tbody>
      <tfoot><tr>
        <td colspan="3" class="num">TOTAL RECEIVED</td>
        <td colspan="2" class="num">${esc(totalByUom(lines, received))}</td>
        <td style="font-size: 9px;">&#9744; Security Verified</td>
      </tr></tfoot>
    </table>
    ${remarks(r, 'Remarks')}
    ${signatures([
      ['Prepared By (Store)', 'Material count checked'],
      ['QC / Inspection Verified', 'Quality and condition checked'],
      ['Gate Security Officer', 'Entry stamp and vehicle check'],
    ])}
    <div class="footer-note">Original: Gate Security | 2nd Copy: Receiving Store | 3rd Copy: Accounts</div>
    </div>`,
  );
}

/** Goods Receipt Note (GRN) slip, valued in the document currency. */
export function printGoodsReceiptSlip(r: any, divisionLabel: string): void {
  if (!r) return;
  const lines = receiptLines(r);
  const currency = receiptCurrency(r);
  const supplier = r.supplier || {};
  let totalValue = 0;

  const rows = lines
    .map((l, i) => {
      const rate = Number(l.unitPrice ?? l.rate ?? 0);
      const value = accepted(l) * rate;
      totalValue += value;
      const note = String(l.conditionNotes || l.notes || '').trim();
      // Lines are saved with "Ref: <PO>" or the item name as a filler note; neither adds anything here.
      const showNote = note && !/^Ref:/i.test(note) && !UUID_RE.test(note) && note !== l.item?.name && note !== lineCode(l);
      return `<tr>
        <td class="mid">${i + 1}</td>
        <td><div style="font-family: monospace; font-weight: 700; color: #475569;">${esc(lineCode(l))}</div>${lineNameHtml(l)}
          <div style="font-size: 9px; color: #475569;">${esc(inspectionRemark(l, r.status))}${showNote ? ` - ${esc(note)}` : ''}</div></td>
        <td class="num">${formatQty(Number(l.quantityOrdered || 0))}</td>
        <td class="num" style="font-weight: 700;">${formatQty(received(l))}</td>
        <td class="num" style="font-weight: 700;">${formatQty(accepted(l))}</td>
        <td class="num">${formatQty(Number(l.quantityRejected || 0))}</td>
        <td class="mid">${esc(lineUom(l))}</td>
        <td class="num">${formatDecimal(rate)}</td>
        <td class="num" style="font-weight: 700;">${formatDecimal(value)}</td>
      </tr>`;
    })
    .join('');

  const rate = Number(r.exchangeRate || r.po?.exchangeRate || 0);
  printHtmlContent(
    esc(`Goods Receipt Note - ${r.receiptCode}`),
    `${RECEIPT_STYLES}<div class="gr-doc">
    ${header('GOODS RECEIPT NOTE (GRN)', r.receiptCode || DASH, `GRN # ${r.grnNumber || DASH} | Date ${receiptDate(r)}`)}
    <div class="info-grid">
      ${infoCard('Supplier Details', [
        ['Supplier', receiptSupplier(r)],
        ['Address', [supplier.addressLine1 || supplier.address, supplier.city, supplier.country].filter(Boolean).join(', ')],
        ['Phone', supplier.phone || supplier.contactPhone || DASH],
        ['NTN / Tax #', supplier.taxNumber || supplier.ntn || DASH],
        ['Purchase Type', receiptPurchaseType(r)],
        ['Currency', currency === 'PKR' || !(rate > 0) ? currency : `${currency} (1 ${currency} = PKR ${formatDecimal(rate)})`],
      ])}
      ${infoCard('Receiving Details', [
        ['PO / PR #', receiptReference(r)],
        ['GRN #', r.grnNumber || DASH],
        ['Division', divisionLabel],
        ['Receiving Warehouse', receiptWarehouse(r)],
        ['Delivery Note / Challan #', r.deliveryNoteNumber || DASH],
        ['Receipt Status', statusText(r.status)],
      ])}
    </div>
    <table class="print-table">
      <colgroup><col style="width: 4%;" /><col style="width: 33%;" /><col style="width: 9%;" /><col style="width: 9%;" /><col style="width: 9%;" /><col style="width: 9%;" /><col style="width: 6%;" /><col style="width: 9%;" /><col style="width: 12%;" /></colgroup>
      <thead><tr><th>#</th><th style="text-align: left;">Material Description</th><th class="num">Ordered</th><th class="num">Received</th><th class="num">Accepted</th><th class="num">Rejected</th><th>UOM</th><th class="num">Rate</th><th class="num">Value (${esc(currency)})</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="9" class="mid">No line items recorded</td></tr>'}</tbody>
      <tfoot>
        <tr><td colspan="2" class="num">TOTAL RECEIVED</td><td colspan="7" class="num">${esc(totalByUom(lines, received))}</td></tr>
        <tr><td colspan="2" class="num">TOTAL ACCEPTED VALUE</td><td colspan="7" class="num">${esc(currency)} ${formatDecimal(totalValue)}</td></tr>
      </tfoot>
    </table>
    ${remarks(r, 'Inspection & Receiving Remarks')}
    ${signatures([
      ['Prepared By (Store)', 'Received in warehouse'],
      ['QC / Inspection Verified', 'Inspected and tested'],
      ['Store Incharge', 'Verified and approved'],
      ['Gate Security Officer', 'Vehicle and material entry'],
    ])}
    </div>`,
  );
}
