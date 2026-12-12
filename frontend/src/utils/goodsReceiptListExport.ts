import dayjs from 'dayjs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { getCompanyAddressTaxLine } from './companyProfile';
import { receiptCurrency, receiptDivision, receiptPurchaseType, receiptReference } from './goodsReceiptPrint';
import { buildZipUint8Array } from './openingStockSpreadsheet';
import { getLogoUrl } from './printTemplates';
import { colLetters, loadLogoAsDataUrl } from './purchaseOrderListExport';
import { triggerDownloadBlob } from './storeIssueExport';
import { getCompanyName } from './whatsappTemplateRenderer';

/** Goods Receipts register: one set of rows shared by Excel, PDF and Print View. */

interface RegisterColumn {
  title: string;
  /** Share of the printed table width, in percent. */
  width: number;
  align?: 'right' | 'center';
}

const COLUMNS: RegisterColumn[] = [
  { title: '#', width: 3, align: 'center' },
  { title: 'Receipt Code', width: 10 },
  { title: 'PO / PR #', width: 16 },
  { title: 'Supplier', width: 17 },
  { title: 'Division', width: 14 },
  { title: 'Purchase Type', width: 7, align: 'center' },
  { title: 'Date', width: 7, align: 'center' },
  { title: 'GRN #', width: 7 },
  { title: 'Status', width: 7, align: 'center' },
  { title: 'Currency', width: 6.5, align: 'center' },
  { title: 'Total Amount', width: 10, align: 'right' },
];
const AMOUNT = COLUMNS.length - 1;

export interface ReceiptRegister {
  /** Cells in `COLUMNS` order; the last one is the numeric amount. */
  rows: Array<{ cells: string[]; amount: number }>;
  /** One total per currency: amounts in different currencies are never added together. */
  totals: Array<{ currency: string; amount: number }>;
  filters: string;
  generatedAt: string;
  fileStamp: string;
}

/** Wall-clock time in Pakistan, whatever the time zone of the computer is. */
function nowPkt(): { label: string; stamp: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map((part) => [part.type, part.value]),
  );
  const local = dayjs(`${parts.day} ${parts.month.slice(0, 3)} ${parts.year} ${parts.hour}:${parts.minute}`);
  return { label: `${local.format('DD-MMM-YYYY hh:mm A')} PKT`, stamp: local.format('YYYYMMDD-HHmm') };
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const money = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function buildReceiptRegister(
  receipts: any[],
  activeFilters: string[],
  lookups: { divisions: Array<{ id: string; code?: string; name: string }>; statusLabels: Record<string, string> },
): ReceiptRegister {
  const totals = new Map<string, number>();
  const rows = receipts.map((receipt, index) => {
    const currency = receiptCurrency(receipt);
    const amount = round2(Number(receipt.totalAmount) || 0);
    totals.set(currency, round2((totals.get(currency) || 0) + amount));
    return {
      amount,
      cells: [
        String(index + 1),
        receipt.receiptCode || '—',
        receiptReference(receipt),
        receipt.supplier?.name || receipt.supplierName || '—',
        receiptDivision(receipt, lookups.divisions),
        receiptPurchaseType(receipt),
        receipt.receiptDate ? dayjs(receipt.receiptDate).format('DD/MM/YYYY') : '—',
        receipt.grnNumber || '—',
        lookups.statusLabels[receipt.status] || receipt.status || '—',
        currency,
        money(amount),
      ],
    };
  });
  const now = nowPkt();
  return {
    rows,
    totals: Array.from(totals, ([currency, amount]) => ({ currency, amount })),
    filters: activeFilters.length ? activeFilters.join('  |  ') : 'None (all goods receipts)',
    generatedAt: now.label,
    fileStamp: now.stamp,
  };
}

const fileName = (register: ReceiptRegister, extension: string) => `Goods-Receipts-Register-${register.fileStamp}.${extension}`;

const esc = (value: unknown): string =>
  String(value ?? '')
    // Control characters are not allowed in XML and would make Excel reject the file.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/* ── Print View ─────────────────────────────────────────────────────────── */
export function receiptRegisterHtml(register: ReceiptRegister): string {
  const align = (column: RegisterColumn) => (column.align ? ` style="text-align:${column.align}"` : '');
  const logo = getLogoUrl();
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Goods Receipts Register</title>
  <style>
    @page { size: A4 landscape; margin: 10mm 10mm 13mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8px Arial, sans-serif; color: #475569; } }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; background: #ffffff; margin: 0; font-size: 9.5px; }
    @media screen { body { padding: 10mm; min-width: 277mm; } }
    .hdr { display: flex; align-items: center; justify-content: space-between; gap: 12px; border-bottom: 2px solid #0f172a; padding-bottom: 8px; margin-bottom: 8px; }
    .co { display: flex; align-items: center; gap: 10px; }
    .co img { height: 40px; width: auto; }
    .co b { font-size: 15px; }
    .sub { font-size: 9px; color: #475569; margin-top: 2px; }
    .doc { text-align: right; }
    .doc b { font-size: 14px; }
    .meta { border: 1px solid #cbd5e1; background: #f8fafc; padding: 5px 8px; margin-bottom: 8px; overflow-wrap: anywhere; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th { background: #0f172a; color: #ffffff; text-align: left; }
    th, td { border: 1px solid #cbd5e1; padding: 5px; vertical-align: top; overflow-wrap: anywhere; }
    tbody tr:nth-child(even) td { background: #f8fafc; }
    tbody tr.total td { font-weight: 700; background: #e2e8f0; border-top: 2px solid #0f172a; }
  </style>
</head>
<body>
  <div class="hdr">
    <div class="co">
      ${logo ? `<img src="${esc(logo)}" alt="" />` : ''}
      <div><b>${esc(getCompanyName().toUpperCase())}</b><div class="sub">${esc(getCompanyAddressTaxLine())}</div></div>
    </div>
    <div class="doc"><b>GOODS RECEIPTS REGISTER</b><div class="sub">Generated: ${esc(register.generatedAt)} | Records: ${register.rows.length}</div></div>
  </div>
  <div class="meta"><b>Filters:</b> ${esc(register.filters)}</div>
  <table>
    <colgroup>${COLUMNS.map((column) => `<col style="width:${(column.width / COLUMNS.reduce((sum, c) => sum + c.width, 0)) * 100}%" />`).join('')}</colgroup>
    <thead><tr>${COLUMNS.map((column) => `<th${align(column)}>${esc(column.title)}</th>`).join('')}</tr></thead>
    <tbody>
      ${register.rows.map((row) => `<tr>${row.cells.map((cell, i) => `<td${align(COLUMNS[i])}>${esc(cell)}</td>`).join('')}</tr>`).join('\n      ')}
      ${register.totals.map((total) => `<tr class="total"><td colspan="${AMOUNT - 1}" style="text-align:right">Total</td><td style="text-align:center">${esc(total.currency)}</td><td style="text-align:right">${money(total.amount)}</td></tr>`).join('\n      ')}
    </tbody>
  </table>
</body>
</html>`;
}

/* ── PDF ────────────────────────────────────────────────────────────────── */
export async function downloadReceiptRegisterPdf(register: ReceiptRegister): Promise<void> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 10;
  const tableWidth = pageWidth - margin * 2;

  let textX = margin;
  const logo = await loadLogoAsDataUrl();
  if (logo) {
    try {
      const { width, height } = doc.getImageProperties(logo);
      const logoWidth = Math.min(26, (13 * width) / height);
      doc.addImage(logo, margin, 8, logoWidth, (logoWidth * height) / width);
      textX = margin + logoWidth + 3;
    } catch {
      /* unsupported logo format: the company name is enough */
    }
  }
  doc.setFont('helvetica', 'bold').setFontSize(13).setTextColor(15, 23, 42);
  doc.text(getCompanyName().toUpperCase(), textX, 13);
  doc.setFontSize(12);
  doc.text('GOODS RECEIPTS REGISTER', pageWidth - margin, 13, { align: 'right' });
  doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(71, 85, 105);
  doc.text(doc.splitTextToSize(getCompanyAddressTaxLine(), 150), textX, 18);
  doc.text(`Generated: ${register.generatedAt}  |  Records: ${register.rows.length}`, pageWidth - margin, 18, { align: 'right' });
  doc.setDrawColor(15, 23, 42).setLineWidth(0.5).line(margin, 24, pageWidth - margin, 24);
  const filterLines: string[] = doc.splitTextToSize(`Filters: ${register.filters}`, tableWidth);
  doc.setTextColor(51, 65, 85);
  doc.text(filterLines, margin, 29);

  const widthSum = COLUMNS.reduce((sum, column) => sum + column.width, 0);
  autoTable(doc, {
    startY: 29 + filterLines.length * 3.5 + 1,
    margin: { left: margin, right: margin, top: 12, bottom: 14 },
    theme: 'grid',
    showHead: 'everyPage',
    showFoot: 'lastPage',
    rowPageBreak: 'avoid',
    head: [COLUMNS.map((column) => ({ content: column.title, styles: { halign: column.align ?? 'left' } }))],
    body: register.rows.map((row) => row.cells),
    foot: register.totals.map((total) => [
      { content: 'Total', colSpan: AMOUNT - 1, styles: { halign: 'right' as const } },
      { content: total.currency, styles: { halign: 'center' as const } },
      { content: money(total.amount), styles: { halign: 'right' as const } },
    ]),
    styles: { fontSize: 7.5, cellPadding: 1.6, textColor: [15, 23, 42], lineColor: [203, 213, 225], lineWidth: 0.1, overflow: 'linebreak' },
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: Object.fromEntries(
      COLUMNS.map((column, i) => [i, { halign: column.align ?? 'left', cellWidth: (tableWidth * column.width) / widthSum }]),
    ),
  });

  const pages = doc.getNumberOfPages();
  doc.setFont('helvetica', 'normal').setFontSize(7.5).setTextColor(71, 85, 105);
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    doc.text(`Goods Receipts Register  |  ${register.generatedAt}`, margin, pageHeight - 7);
    doc.text(`Page ${page} of ${pages}`, pageWidth - margin, pageHeight - 7, { align: 'right' });
  }
  doc.save(fileName(register, 'pdf'));
}

/* ── Excel (.xlsx) ──────────────────────────────────────────────────────── */
/** Cell styles, in the order of `cellXfs` below. */
const STYLE = { title: 1, meta: 2, head: 3, text: 4, center: 5, amount: 6, totalText: 7, totalAmount: 8, headRight: 9 };

export function buildReceiptRegisterXlsx(register: ReceiptRegister): Uint8Array {
  const lastCol = colLetters(AMOUNT);
  const text = (col: number, row: number, value: string, style: number) =>
    `<c r="${colLetters(col)}${row}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
  const number = (col: number, row: number, value: number, style: number) =>
    `<c r="${colLetters(col)}${row}" s="${style}"><v>${value}</v></c>`;

  const meta = [
    getCompanyAddressTaxLine(),
    `Filters: ${register.filters}`,
    `Generated: ${register.generatedAt}  |  Records: ${register.rows.length}`,
  ];
  const headRow = meta.length + 3;
  const firstRow = headRow + 1;
  const sheetRows = [
    `<row r="1" ht="22" customHeight="1">${text(0, 1, `${getCompanyName().toUpperCase()} — GOODS RECEIPTS REGISTER`, STYLE.title)}</row>`,
    ...meta.map((line, i) => `<row r="${i + 2}">${text(0, i + 2, line, STYLE.meta)}</row>`),
    `<row r="${headRow}">${COLUMNS.map((column, i) => text(i, headRow, column.title, column.align === 'right' ? STYLE.headRight : STYLE.head)).join('')}</row>`,
    ...register.rows.map((row, index) => {
      const r = firstRow + index;
      const cells = row.cells.map((cell, i) => {
        if (i === 0) return number(i, r, index + 1, STYLE.center);
        if (i === AMOUNT) return number(i, r, row.amount, STYLE.amount);
        return text(i, r, cell, COLUMNS[i].align === 'center' ? STYLE.center : STYLE.text);
      });
      return `<row r="${r}">${cells.join('')}</row>`;
    }),
    ...register.totals.map((total, index) => {
      const r = firstRow + register.rows.length + index;
      const labels = COLUMNS.slice(0, AMOUNT).map((_, i) =>
        text(i, r, i === 1 ? 'Total' : i === AMOUNT - 1 ? total.currency : '', STYLE.totalText));
      return `<row r="${r}">${labels.join('')}${number(AMOUNT, r, total.amount, STYLE.totalAmount)}</row>`;
    }),
  ];

  // Auto-fit: the longest value in each column, within readable limits.
  const widths = COLUMNS.map((column, i) => {
    const values = [column.title, ...register.rows.map((row) => row.cells[i])];
    if (i === AMOUNT) values.push(...register.totals.map((total) => money(total.amount)));
    return Math.min(60, Math.max(6, ...values.map((value) => value.length + 3)));
  });

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
  <sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="${headRow}" topLeftCell="A${firstRow}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <cols>${widths.map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>
  <sheetData>${sheetRows.join('')}</sheetData>
  <mergeCells count="${meta.length + 1}">${[1, ...meta.map((_, i) => i + 2)].map((r) => `<mergeCell ref="A${r}:${lastCol}${r}"/>`).join('')}</mergeCells>
  <pageMargins left="0.4" right="0.4" top="0.4" bottom="0.5" header="0.2" footer="0.2"/>
  <pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
  <headerFooter><oddFooter>&amp;RPage &amp;P of &amp;N</oddFooter></headerFooter>
</worksheet>`;

  const thin = ['left', 'right', 'top', 'bottom'].map((side) => `<${side} style="thin"><color rgb="FFCBD5E1"/></${side}>`).join('');
  const xf = (numFmt: number, font: number, fill: number, border: number, horizontal: string) =>
    `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${horizontal}" vertical="center"/></xf>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="5">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="14"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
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
  <borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${thin}<diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="10">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    ${[
      xf(0, 1, 0, 0, 'left'), xf(0, 2, 0, 0, 'left'), xf(0, 3, 2, 1, 'left'), xf(0, 0, 0, 1, 'left'), xf(0, 0, 0, 1, 'center'),
      xf(4, 0, 0, 1, 'right'), xf(0, 4, 3, 1, 'left'), xf(4, 4, 3, 1, 'right'), xf(0, 3, 2, 1, 'right'),
    ].join('\n    ')}
  </cellXfs>
</styleSheet>`;

  return buildZipUint8Array([
    {
      name: '[Content_Types].xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Goods Receipts" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'Goods Receipts'!$${headRow}:$${headRow}</definedName></definedNames></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/styles.xml', content: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
  ]);
}

export function downloadReceiptRegisterXlsx(register: ReceiptRegister): void {
  const blob = new Blob([buildReceiptRegisterXlsx(register) as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerDownloadBlob(blob, fileName(register, 'xlsx'));
}
