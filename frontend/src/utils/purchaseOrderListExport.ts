import dayjs from 'dayjs';
import { getCompanyAddressTaxLine } from './companyProfile';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { buildZipUint8Array } from './openingStockSpreadsheet';
import { getLogoUrl, printHtmlContent } from './printTemplates';
import { triggerDownloadBlob } from './storeIssueExport';
import { getCompanyName } from './whatsappTemplateRenderer';

export interface PurchaseOrderListExportRow {
  poCode: string;
  orderDate: string;
  expectedDeliveryDate: string;
  supplierName: string;
  divisionName: string;
  origin: string;
  status: string;
  currencyCode: string;
  totalAmount: number;
  paidAmount: number;
  dueAmount: number;
  paymentStatus: string;
}

/**
 * Effective division of a purchase order. Legacy POs were saved without a
 * division, so fall back to the target warehouse's division, then to the
 * linked purchase requisition's division.
 */
export function resolvePoDivisionId(po: any): string | undefined {
  if (!po) return undefined;
  return (
    po.divisionId ||
    po.division_id ||
    po.division?.id ||
    po.warehouse?.divisionId ||
    po.warehouse?.division_id ||
    po.warehouse?.division?.id ||
    po.requisition?.divisionId ||
    po.requisition?.division?.id ||
    po.purchaseRequisition?.divisionId ||
    po.purchaseRequisition?.division?.id ||
    undefined
  );
}

/** Display name of a PO's effective division, or '—' when none can be resolved. */
export function resolvePoDivisionName(
  po: any,
  divisions: Array<{ id: string; name: string }> = [],
): string {
  if (!po) return '—';
  const explicit = po.division?.name || po.divisionName;
  if (explicit) return String(explicit);
  const id = resolvePoDivisionId(po);
  const found = id ? divisions.find((d) => d.id === id) : undefined;
  return found?.name || po.warehouse?.division?.name || po.requisition?.division?.name || '—';
}

export interface PurchaseOrderListExportOptions {
  rows: PurchaseOrderListExportRow[];
  activeFilters: string[];
}

/** Address · NTN | STRN from Settings → Profile & Branding. */
const companySubtitle = (): string => getCompanyAddressTaxLine();

const escHtml = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const escXml = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** Wall-clock time in Pakistan, whatever the time zone of the computer is. */
export function nowPkt(): { label: string; stamp: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map((part) => [part.type, part.value]),
  );
  const local = dayjs(`${parts.day} ${parts.month.slice(0, 3)} ${parts.year} ${parts.hour}:${parts.minute}`);
  return { label: `${local.format('DD-MMM-YYYY hh:mm A')} PKT`, stamp: local.format('YYYYMMDD-HHmm') };
}

export interface CurrencyTotal {
  currencyCode: string;
  orders: number;
  total: number;
  paid: number;
  due: number;
}

/**
 * One total per currency, PKR first. Cancelled orders are listed but not
 * totalled, unless the export holds only cancelled orders.
 */
export function totalsByCurrency(rows: PurchaseOrderListExportRow[]): CurrencyTotal[] {
  const isCancelled = (row: PurchaseOrderListExportRow) => row.status.toUpperCase() === 'CANCELLED';
  const counted = rows.every(isCancelled) ? rows : rows.filter((row) => !isCancelled(row));
  const totals = new Map<string, CurrencyTotal>();
  counted.forEach((row) => {
    const sum = totals.get(row.currencyCode) || { currencyCode: row.currencyCode, orders: 0, total: 0, paid: 0, due: 0 };
    sum.orders += 1;
    sum.total += Number(row.totalAmount) || 0;
    sum.paid += Number(row.paidAmount) || 0;
    sum.due += Number(row.dueAmount) || 0;
    totals.set(row.currencyCode, sum);
  });
  return [...totals.values()].sort((a, b) =>
    Number(b.currencyCode === 'PKR') - Number(a.currencyCode === 'PKR') || a.currencyCode.localeCompare(b.currencyCode));
}

const totalLabel = (t: CurrencyTotal, rows: PurchaseOrderListExportRow[]) => {
  const cancelled = rows.filter((row) => row.status.toUpperCase() === 'CANCELLED').length;
  const note = cancelled && cancelled < rows.length ? ', cancelled excluded' : '';
  return `Total (${t.orders} ${t.orders === 1 ? 'order' : 'orders'}${note})`;
};

const fmtNum = (n: number, decimals = 2): string =>
  Number(n || 0).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

export async function loadLogoAsDataUrl(): Promise<string | null> {
  try {
    const logoUrl = getLogoUrl();
    if (!logoUrl) return null;
    const res = await fetch(logoUrl);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Logo read error'));
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/* ── 1. Print View ──────────────────────────────────────────────────────── */
export function printPurchaseOrdersReport(opts: PurchaseOrderListExportOptions): void {
  const logoUrl = getLogoUrl();
  const generatedAt = nowPkt().label;
  const filterText =
    opts.activeFilters.length > 0
      ? opts.activeFilters.join('  |  ')
      : 'All Purchase Orders (No Active Filters)';

  const totals = totalsByCurrency(opts.rows);

  const rowsHtml = opts.rows
    .map(
      (r, idx) => `
      <tr>
        <td style="text-align:center;">${idx + 1}</td>
        <td style="font-family:monospace;font-weight:700;">${escHtml(r.poCode)}</td>
        <td>${escHtml(r.orderDate)}</td>
        <td>${escHtml(r.supplierName)}</td>
        <td>${escHtml(r.divisionName)}</td>
        <td style="text-align:center;">${escHtml(r.origin)}</td>
        <td style="text-align:center;font-weight:600;">${escHtml(r.status)}</td>
        <td style="text-align:center;">${escHtml(r.currencyCode)}</td>
        <td style="text-align:right;font-weight:700;">${fmtNum(r.totalAmount)}</td>
        <td style="text-align:right;">${fmtNum(r.paidAmount)}</td>
        <td style="text-align:right;font-weight:600;">${fmtNum(r.dueAmount)}</td>
        <td style="text-align:center;">${escHtml(r.paymentStatus)}</td>
      </tr>`,
    )
    .join('');

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Purchase Orders Register</title>
  <style>
    @page { size: A4 landscape; margin: 10mm; }
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #0f172a; margin: 0; padding: 0; font-size: 10.5px; }
    .hdr { display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 10px; }
    .hdr-left { display: flex; align-items: center; gap: 12px; }
    .hdr-logo { height: 42px; width: auto; object-fit: contain; }
    .co-name { font-size: 16px; font-weight: 800; letter-spacing: 0.4px; }
    .co-sub { font-size: 9.5px; color: #475569; margin-top: 2px; }
    .doc-title { text-align: right; }
    .doc-title h2 { margin: 0; font-size: 14px; font-weight: 800; color: #0f172a; }
    .doc-meta { font-size: 9.5px; color: #475569; margin-top: 3px; }
    .filters-box { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px 10px; margin-bottom: 10px; font-size: 10px; }
    .kpi-row { display: flex; gap: 10px; margin-bottom: 10px; flex-wrap: wrap; }
    .kpi-pill { border: 1px solid #cbd5e1; border-radius: 6px; padding: 5px 10px; font-size: 10px; background: #ffffff; }
    table { width: 100%; border-collapse: collapse; }
    th { background: #0f172a; color: #ffffff; font-weight: 700; text-align: left; padding: 6px 7px; font-size: 9.5px; border: 1px solid #0f172a; }
    td { padding: 5px 7px; border: 1px solid #cbd5e1; vertical-align: middle; }
    tr:nth-child(even) td { background: #f8fafc; }
    td { font-variant-numeric: tabular-nums; }
    tr.total td { font-weight: 700; background: #e2e8f0; border-top: 2px solid #0f172a; }
    .ftr { margin-top: 10px; font-size: 9px; color: #64748b; display: flex; justify-content: space-between; }
  </style>
</head>
<body>
  <div class="hdr">
    <div class="hdr-left">
      ${logoUrl ? `<img class="hdr-logo" src="${escHtml(logoUrl)}" alt="Company Logo" />` : ''}
      <div>
        <div class="co-name">${escHtml(getCompanyName().toUpperCase())}</div>
        <div class="co-sub">${escHtml(companySubtitle())}</div>
      </div>
    </div>
    <div class="doc-title">
      <h2>PURCHASE ORDERS REGISTER</h2>
      <div class="doc-meta">Generated: ${escHtml(generatedAt)} &nbsp;|&nbsp; Records: ${opts.rows.length}</div>
    </div>
  </div>
  <div class="filters-box"><strong>Active Filters:</strong> ${escHtml(filterText)}</div>
  <div class="kpi-row">
    <div class="kpi-pill"><strong>Total Orders:</strong> ${opts.rows.length}</div>
    ${totals.map((t) => `<div class="kpi-pill"><strong>${escHtml(t.currencyCode)}:</strong> Value ${fmtNum(t.total)} &nbsp;|&nbsp; Paid ${fmtNum(t.paid)} &nbsp;|&nbsp; Due ${fmtNum(t.due)}</div>`).join('')}
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:28px;text-align:center;">#</th>
        <th style="width:118px;">PO Number</th>
        <th style="width:76px;">Order Date</th>
        <th>Supplier</th>
        <th style="width:125px;">Division</th>
        <th style="width:55px;text-align:center;">Origin</th>
        <th style="width:92px;text-align:center;">Status</th>
        <th style="width:52px;text-align:center;">Currency</th>
        <th style="width:100px;text-align:right;">Total Amount</th>
        <th style="width:88px;text-align:right;">Paid</th>
        <th style="width:88px;text-align:right;">Due</th>
        <th style="width:72px;text-align:center;">Settlement</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}${totals
      .map(
        (t) => `
      <tr class="total">
        <td colspan="7" style="text-align:right;">${escHtml(totalLabel(t, opts.rows))}</td>
        <td style="text-align:center;">${escHtml(t.currencyCode)}</td>
        <td style="text-align:right;">${fmtNum(t.total)}</td>
        <td style="text-align:right;">${fmtNum(t.paid)}</td>
        <td style="text-align:right;">${fmtNum(t.due)}</td>
        <td></td>
      </tr>`,
      )
      .join('')}</tbody>
  </table>
  <div class="ftr">
    <span>Procurement Department · PWI ERP System</span>
    <span>Printed on ${escHtml(generatedAt)}</span>
  </div>
</body>
</html>`;

  printHtmlContent('Purchase Orders Register', html);
}

/* ── 2. Professional PDF (jsPDF + Company Logo) ─────────────────────────── */
export async function downloadPurchaseOrdersPdf(opts: PurchaseOrderListExportOptions): Promise<void> {
  const generated = nowPkt();
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const logoDataUrl = await loadLogoAsDataUrl();

  let textX = 12;
  if (logoDataUrl) {
    try {
      doc.addImage(logoDataUrl, 'PNG', 12, 8, 22, 13);
      textX = 37;
    } catch {
      textX = 12;
    }
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(15, 23, 42);
  doc.text(getCompanyName().toUpperCase(), textX, 13);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(companySubtitle(), textX, 18);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text('PURCHASE ORDERS REGISTER', pageWidth - 12, 13, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Generated: ${generated.label}  |  Records: ${opts.rows.length}`,
    pageWidth - 12,
    18,
    { align: 'right' },
  );

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.5);
  doc.line(12, 23, pageWidth - 12, 23);

  const filterText = `Filters: ${opts.activeFilters.length > 0 ? opts.activeFilters.join(' | ') : 'All Purchase Orders'}`;
  const filterLines = doc.splitTextToSize(filterText, pageWidth - 24);
  doc.setFontSize(8);
  doc.setTextColor(51, 65, 85);
  doc.text(filterLines, 12, 28);

  const startY = 28 + filterLines.length * 4 + 3;
  autoTable(doc, {
    startY,
    head: [
      ['#', 'PO Number', 'Date', 'Supplier', 'Division', 'Origin', 'Status', 'Currency', 'Total Amount', 'Paid', 'Due', 'Settlement'],
    ],
    body: opts.rows.map((r, i) => [
      String(i + 1),
      r.poCode,
      r.orderDate,
      r.supplierName,
      r.divisionName,
      r.origin,
      r.status,
      r.currencyCode,
      fmtNum(r.totalAmount),
      fmtNum(r.paidAmount),
      fmtNum(r.dueAmount),
      r.paymentStatus,
    ]),
    foot: totalsByCurrency(opts.rows).map((t) => [
      { content: totalLabel(t, opts.rows), colSpan: 7, styles: { halign: 'right' as const } },
      { content: t.currencyCode, styles: { halign: 'center' as const } },
      { content: fmtNum(t.total), styles: { halign: 'right' as const } },
      { content: fmtNum(t.paid), styles: { halign: 'right' as const } },
      { content: fmtNum(t.due), styles: { halign: 'right' as const } },
      '',
    ]),
    showFoot: 'lastPage',
    footStyles: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: 'bold' },
    styles: { fontSize: 7.5, cellPadding: 1.8, textColor: [15, 23, 42] },
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      0: { halign: 'center', cellWidth: 9 },
      5: { halign: 'center' },
      6: { halign: 'center' },
      7: { halign: 'center' },
      8: { halign: 'right' },
      9: { halign: 'right' },
      10: { halign: 'right' },
      11: { halign: 'center' },
    },
    margin: { left: 12, right: 12 },
  });

  doc.save(`Purchase-Orders-Register-${generated.stamp}.pdf`);
}

/* ── 3. Formatted Excel (.xlsx) ─────────────────────────────────────────── */
export function colLetters(idx: number): string {
  let n = idx + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function downloadPurchaseOrdersXlsx(opts: PurchaseOrderListExportOptions): void {
  const headers = [
    '#',
    'PO Number',
    'Order Date',
    'Expected Delivery',
    'Supplier',
    'Division',
    'Origin',
    'Status',
    'Currency',
    'Total Amount',
    'Paid Amount',
    'Due Amount',
    'Settlement',
  ];

  const filterSummary =
    opts.activeFilters.length > 0 ? opts.activeFilters.join(' | ') : 'All Purchase Orders';
  const generated = nowPkt();

  const sheetRows: string[] = [];
  const addTextRow = (rowNum: number, values: string[], styleIdx: number) => {
    const cells = values
      .map(
        (v, c) =>
          `<c r="${colLetters(c)}${rowNum}" t="inlineStr" s="${styleIdx}"><is><t>${escXml(v)}</t></is></c>`,
      )
      .join('');
    sheetRows.push(`<row r="${rowNum}">${cells}</row>`);
  };

  addTextRow(1, [`${getCompanyName().toUpperCase()} — PURCHASE ORDERS REGISTER`], 1);
  addTextRow(2, [companySubtitle()], 2);
  addTextRow(3, [`Generated: ${generated.label} | Records: ${opts.rows.length} | Filters: ${filterSummary}`], 2);
  addTextRow(4, [''], 0);
  addTextRow(5, headers, 3);

  opts.rows.forEach((r, idx) => {
    const rowNum = 6 + idx;
    const vals: Array<{ type: 'str' | 'num'; val: string | number }> = [
      { type: 'num', val: idx + 1 },
      { type: 'str', val: r.poCode },
      { type: 'str', val: r.orderDate },
      { type: 'str', val: r.expectedDeliveryDate },
      { type: 'str', val: r.supplierName },
      { type: 'str', val: r.divisionName },
      { type: 'str', val: r.origin },
      { type: 'str', val: r.status },
      { type: 'str', val: r.currencyCode },
      { type: 'num', val: r.totalAmount },
      { type: 'num', val: r.paidAmount },
      { type: 'num', val: r.dueAmount },
      { type: 'str', val: r.paymentStatus },
    ];
    const cells = vals
      .map((cell, c) => {
        const ref = `${colLetters(c)}${rowNum}`;
        if (cell.type === 'num') {
          return `<c r="${ref}" s="4"><v>${Number.isFinite(Number(cell.val)) ? Number(cell.val) : 0}</v></c>`;
        }
        return `<c r="${ref}" t="inlineStr" s="5"><is><t>${escXml(cell.val)}</t></is></c>`;
      })
      .join('');
    sheetRows.push(`<row r="${rowNum}">${cells}</row>`);
  });

  // Bold total row per currency, directly under the data.
  totalsByCurrency(opts.rows).forEach((t, idx) => {
    const rowNum = 6 + opts.rows.length + idx;
    const values: Array<string | number> = ['', totalLabel(t, opts.rows), '', '', '', '', '', '', t.currencyCode, t.total, t.paid, t.due, ''];
    const cells = values
      .map((v, c) => {
        const ref = `${colLetters(c)}${rowNum}`;
        return typeof v === 'number'
          ? `<c r="${ref}" s="6"><v>${Math.round(v * 100) / 100}</v></c>`
          : `<c r="${ref}" t="inlineStr" s="7"><is><t>${escXml(v)}</t></is></c>`;
      })
      .join('');
    sheetRows.push(`<row r="${rowNum}">${cells}</row>`);
  });

  // Fit every column to its longest value.
  const fitted = (header: string, values: string[]) =>
    Math.min(48, Math.max(header.length, ...values.map((v) => v.length)) + 3);
  const totalsForWidth = totalsByCurrency(opts.rows);
  const colWidths = [
    6,
    fitted(headers[1], opts.rows.map((r) => r.poCode)),
    fitted(headers[2], opts.rows.map((r) => r.orderDate)),
    fitted(headers[3], opts.rows.map((r) => r.expectedDeliveryDate)),
    fitted(headers[4], opts.rows.map((r) => r.supplierName)),
    fitted(headers[5], opts.rows.map((r) => r.divisionName)),
    fitted(headers[6], opts.rows.map((r) => r.origin)),
    fitted(headers[7], opts.rows.map((r) => r.status)),
    fitted(headers[8], opts.rows.map((r) => r.currencyCode)),
    fitted(headers[9], [...opts.rows.map((r) => fmtNum(r.totalAmount)), ...totalsForWidth.map((t) => fmtNum(t.total))]),
    fitted(headers[10], [...opts.rows.map((r) => fmtNum(r.paidAmount)), ...totalsForWidth.map((t) => fmtNum(t.paid))]),
    fitted(headers[11], [...opts.rows.map((r) => fmtNum(r.dueAmount)), ...totalsForWidth.map((t) => fmtNum(t.due))]),
    fitted(headers[12], opts.rows.map((r) => r.paymentStatus)),
  ];
  const colsXml = colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const lastCol = colLetters(headers.length - 1);
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>${colsXml}</cols>
  <sheetData>${sheetRows.join('')}</sheetData>
  <mergeCells count="${3 + totalsForWidth.length}">
    <mergeCell ref="A1:${lastCol}1"/>
    <mergeCell ref="A2:${lastCol}2"/>
    <mergeCell ref="A3:${lastCol}3"/>
    ${totalsForWidth.map((_, i) => `<mergeCell ref="B${6 + opts.rows.length + i}:H${6 + opts.rows.length + i}"/>`).join('')}
  </mergeCells>
</worksheet>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="5">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="13"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><sz val="9"/><color rgb="FF475569"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="8">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
    <xf numFmtId="4" fontId="4" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="4" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
  </cellXfs>
</styleSheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Purchase Orders" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const zipBytes = buildZipUint8Array([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: relsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: wbRelsXml },
    { name: 'xl/styles.xml', content: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
  ]);

  const blob = new Blob([zipBytes as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerDownloadBlob(blob, `Purchase-Orders-Register-${generated.stamp}.xlsx`);
}

/* ── 4. Download CSV ────────────────────────────────────────────────────── */
export function downloadPurchaseOrdersCsv(opts: PurchaseOrderListExportOptions): void {
  const headers = [
    'PO Number',
    'Order Date',
    'Expected Delivery',
    'Supplier',
    'Division',
    'Origin',
    'Status',
    'Currency',
    'Total Amount',
    'Paid Amount',
    'Due Amount',
    'Settlement',
  ];
  const csvEsc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    headers.map(csvEsc).join(','),
    ...opts.rows.map((r) =>
      [
        r.poCode,
        r.orderDate,
        r.expectedDeliveryDate,
        r.supplierName,
        r.divisionName,
        r.origin,
        r.status,
        r.currencyCode,
        r.totalAmount.toFixed(2),
        r.paidAmount.toFixed(2),
        r.dueAmount.toFixed(2),
        r.paymentStatus,
      ]
        .map(csvEsc)
        .join(','),
    ),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownloadBlob(blob, `Purchase-Orders-Register-${nowPkt().stamp}.csv`);
}
