import dayjs from 'dayjs';
import { getCompanyAddressTaxLine } from './companyProfile';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { buildZipUint8Array } from './openingStockSpreadsheet';
import { getLogoUrl, printHtmlContent } from './printTemplates';
import { triggerDownloadBlob } from './storeIssueExport';
import { getCompanyName, buildWhatsAppShareUrl } from './whatsappTemplateRenderer';

export interface StoreItemExportRow {
  itemCode: string;
  itemName: string;
  category: string;
  uom: string;
  location: string;
  onHandQty: number;
  minStock: number;
  reorderLevel: number;
  maxStock: number;
  /** Maximum Stock less available, when available is at or below the Reorder Level. */
  orderQty: number;
  stockHealth: 'OUT' | 'LOW' | 'HEALTHY';
  status: string;
  costPrice: number;
  stockValue: number;
}

export interface StoreItemsExportOptions {
  rows: StoreItemExportRow[];
  activeFilters: string[];
  summary: {
    totalItems: number;
    healthyCount: number;
    lowStockCount: number;
    outOfStockCount: number;
    totalValue?: number;
    includeValue?: boolean;
  };
  storeTitle?: string;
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

const fmtNum = (n: number, decimals = 2): string =>
  Number(n || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });

const fmtHealth = (h: StoreItemExportRow['stockHealth']): string =>
  h === 'OUT' ? 'Out of Stock' : h === 'LOW' ? 'Low Stock' : 'Healthy';

async function loadLogoAsDataUrl(): Promise<string | null> {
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
export function printStoreItemsReport(opts: StoreItemsExportOptions): void {
  const logoUrl = getLogoUrl();
  const generatedAt = dayjs().format('DD-MMM-YYYY hh:mm A');
  const filterText = opts.activeFilters.length > 0 ? opts.activeFilters.join('  |  ') : 'All Store Items (No Active Filters)';
  const includeValue = Boolean(opts.summary.includeValue);

  const rowsHtml = opts.rows
    .map((r, idx) => {
      const healthStyle =
        r.stockHealth === 'OUT'
          ? 'color:#b91c1c;font-weight:700;'
          : r.stockHealth === 'LOW'
            ? 'color:#b45309;font-weight:700;'
            : 'color:#15803d;font-weight:600;';
      return `
        <tr>
          <td style="text-align:center;">${idx + 1}</td>
          <td style="font-family:monospace;font-weight:700;">${escHtml(r.itemCode)}</td>
          <td>${escHtml(r.itemName)}</td>
          <td>${escHtml(r.category)}</td>
          <td>${escHtml(r.location || '—')}</td>
          <td style="text-align:right;font-weight:700;">${fmtNum(r.onHandQty)} ${escHtml(r.uom)}</td>
          <td style="text-align:right;">${fmtNum(r.minStock)}</td>
          <td style="text-align:right;">${fmtNum(r.reorderLevel)}</td>
          <td style="text-align:right;">${fmtNum(r.maxStock)}</td>
          <td style="text-align:right;font-weight:700;">${fmtNum(r.orderQty)}</td>
          <td style="text-align:center;${healthStyle}">${fmtHealth(r.stockHealth)}</td>
          ${includeValue ? `<td style="text-align:right;">Rs ${fmtNum(r.stockValue, 0)}</td>` : ''}
        </tr>`;
    })
    .join('');

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Store Items Report</title>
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
      <h2>STORE ITEMS REGISTER${opts.storeTitle ? ` — ${escHtml(opts.storeTitle)}` : ''}</h2>
      <div class="doc-meta">Generated: ${escHtml(generatedAt)} &nbsp;|&nbsp; Records: ${opts.rows.length}</div>
    </div>
  </div>
  <div class="filters-box"><strong>Active Filters:</strong> ${escHtml(filterText)}</div>
  <div class="kpi-row">
    <div class="kpi-pill"><strong>Total Items:</strong> ${opts.summary.totalItems}</div>
    <div class="kpi-pill"><strong>Healthy Stock:</strong> ${opts.summary.healthyCount}</div>
    <div class="kpi-pill"><strong>Low Stock / Reorder:</strong> ${opts.summary.lowStockCount}</div>
    <div class="kpi-pill"><strong>Out of Stock:</strong> ${opts.summary.outOfStockCount}</div>
    ${includeValue && opts.summary.totalValue !== undefined ? `<div class="kpi-pill"><strong>Inventory Value:</strong> Rs ${fmtNum(opts.summary.totalValue, 0)}</div>` : ''}
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:28px;text-align:center;">#</th>
        <th style="width:95px;">Item Code</th>
        <th>Item Name</th>
        <th style="width:110px;">Category</th>
        <th style="width:120px;">Storage Location</th>
        <th style="width:90px;text-align:right;">In-Hand Qty</th>
        <th style="width:62px;text-align:right;">Minimum Stock</th>
        <th style="width:62px;text-align:right;">Reorder Level</th>
        <th style="width:62px;text-align:right;">Maximum Stock</th>
        <th style="width:62px;text-align:right;">Order Qty</th>
        <th style="width:82px;text-align:center;">Stock Health</th>
        ${includeValue ? '<th style="width:95px;text-align:right;">Stock Value</th>' : ''}
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="ftr">
    <span>Store Department · PWI ERP System</span>
    <span>Printed on ${escHtml(generatedAt)}</span>
  </div>
</body>
</html>`;

  printHtmlContent(html, 'Store Items Register');
}

/* ── 2. Professional PDF (jsPDF + Company Logo) ─────────────────────────── */
export async function downloadStoreItemsPdf(opts: StoreItemsExportOptions): Promise<void> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const logoDataUrl = await loadLogoAsDataUrl();
  const includeValue = Boolean(opts.summary.includeValue);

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
  doc.text('STORE ITEMS REGISTER', pageWidth - 12, 13, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Generated: ${dayjs().format('DD-MMM-YYYY hh:mm A')}  |  Records: ${opts.rows.length}`,
    pageWidth - 12,
    18,
    { align: 'right' },
  );

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.5);
  doc.line(12, 23, pageWidth - 12, 23);

  const filterText = `Filters: ${opts.activeFilters.length > 0 ? opts.activeFilters.join(' | ') : 'All Store Items'}`;
  const filterLines = doc.splitTextToSize(filterText, pageWidth - 24);
  doc.setFontSize(8);
  doc.setTextColor(51, 65, 85);
  doc.text(filterLines, 12, 28);

  const summaryY = 28 + filterLines.length * 4 + 2;
  const kpiParts = [
    `Total Items: ${opts.summary.totalItems}`,
    `Healthy: ${opts.summary.healthyCount}`,
    `Low Stock: ${opts.summary.lowStockCount}`,
    `Out of Stock: ${opts.summary.outOfStockCount}`,
    ...(includeValue && opts.summary.totalValue !== undefined
      ? [`Inventory Value: Rs ${fmtNum(opts.summary.totalValue, 0)}`]
      : []),
  ];
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(kpiParts.join('    ·    '), 12, summaryY);

  const head = [
    [
      '#',
      'Item Code',
      'Item Name',
      'Category',
      'Storage Location',
      'In-Hand Qty',
      'Minimum Stock',
      'Reorder Level',
      'Maximum Stock',
      'Order Qty',
      'Stock Health',
      ...(includeValue ? ['Stock Value'] : []),
    ],
  ];

  const body = opts.rows.map((r, i) => [
    String(i + 1),
    r.itemCode,
    r.itemName,
    r.category,
    r.location || '—',
    `${fmtNum(r.onHandQty)} ${r.uom}`.trim(),
    fmtNum(r.minStock),
    fmtNum(r.reorderLevel),
    fmtNum(r.maxStock),
    fmtNum(r.orderQty),
    fmtHealth(r.stockHealth),
    ...(includeValue ? [`Rs ${fmtNum(r.stockValue, 0)}`] : []),
  ]);

  autoTable(doc, {
    startY: summaryY + 4,
    head,
    body,
    styles: { fontSize: 7.5, cellPadding: 1.8, textColor: [15, 23, 42] },
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      0: { halign: 'center', cellWidth: 9 },
      5: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right' },
      8: { halign: 'right' },
      9: { halign: 'right' },
      10: { halign: 'center' },
      ...(includeValue ? { 11: { halign: 'right' } } : {}),
    },
    margin: { left: 12, right: 12 },
  });

  const fileName = `Store-Items-Report-${dayjs().format('YYYYMMDD-HHmm')}.pdf`;
  doc.save(fileName);
}

/* ── 3. Formatted Excel (.xlsx) ─────────────────────────────────────────── */
function colLetters(idx: number): string {
  let n = idx + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function downloadStoreItemsXlsx(opts: StoreItemsExportOptions): void {
  const includeValue = Boolean(opts.summary.includeValue);
  const headers = [
    '#',
    'Item Code',
    'Item Name',
    'Category',
    'UOM',
    'Storage Location',
    'In-Hand Qty',
    'Minimum Stock',
    'Reorder Level',
    'Maximum Stock',
    'Order Qty',
    'Stock Health',
    'Status',
    ...(includeValue ? ['Unit Cost (PKR)', 'Stock Value (PKR)'] : []),
  ];

  const filterSummary = opts.activeFilters.length > 0 ? opts.activeFilters.join(' | ') : 'All Store Items';
  const generatedStr = dayjs().format('DD-MMM-YYYY hh:mm A');

  const sheetRows: string[] = [];
  const addTextRow = (rowNum: number, values: string[], styleIdx: number) => {
    const cells = values
      .map((v, c) => `<c r="${colLetters(c)}${rowNum}" t="inlineStr" s="${styleIdx}"><is><t>${escXml(v)}</t></is></c>`)
      .join('');
    sheetRows.push(`<row r="${rowNum}">${cells}</row>`);
  };

  addTextRow(1, [`${getCompanyName().toUpperCase()} — STORE ITEMS REGISTER`], 1);
  addTextRow(2, [companySubtitle()], 2);
  addTextRow(3, [`Generated: ${generatedStr} | Records: ${opts.rows.length} | Filters: ${filterSummary}`], 2);
  addTextRow(4, [''], 0);
  addTextRow(5, headers, 3);

  opts.rows.forEach((r, idx) => {
    const rowNum = 6 + idx;
    const vals: Array<{ type: 'str' | 'num'; val: string | number }> = [
      { type: 'num', val: idx + 1 },
      { type: 'str', val: r.itemCode },
      { type: 'str', val: r.itemName },
      { type: 'str', val: r.category },
      { type: 'str', val: r.uom },
      { type: 'str', val: r.location || '—' },
      { type: 'num', val: r.onHandQty },
      { type: 'num', val: r.minStock },
      { type: 'num', val: r.reorderLevel },
      { type: 'num', val: r.maxStock },
      { type: 'num', val: r.orderQty },
      { type: 'str', val: fmtHealth(r.stockHealth) },
      { type: 'str', val: r.status },
      ...(includeValue
        ? [
            { type: 'num' as const, val: r.costPrice },
            { type: 'num' as const, val: r.stockValue },
          ]
        : []),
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

  const colWidths = [6, 16, 36, 18, 8, 22, 14, 16, 14, 16, 12, 15, 11, ...(includeValue ? [15, 18] : [])];
  const colsXml = colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const lastCol = colLetters(headers.length - 1);
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>${colsXml}</cols>
  <sheetData>${sheetRows.join('')}</sheetData>
  <mergeCells count="3">
    <mergeCell ref="A1:${lastCol}1"/>
    <mergeCell ref="A2:${lastCol}2"/>
    <mergeCell ref="A3:${lastCol}3"/>
  </mergeCells>
</worksheet>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="4">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="13"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><sz val="9"/><color rgb="FF475569"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>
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
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
  </cellXfs>
</styleSheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Store Items" sheetId="1" r:id="rId1"/></sheets>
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
  triggerDownloadBlob(blob, `Store-Items-Report-${dayjs().format('YYYYMMDD-HHmm')}.xlsx`);
}

/* ── 4. Share on WhatsApp ───────────────────────────────────────────────── */
export function shareStoreItemsWhatsApp(opts: StoreItemsExportOptions): void {
  const lines: string[] = [
    `*${getCompanyName().toUpperCase()}*`,
    `*STORE ITEMS SUMMARY REPORT*`,
    `*Date:* ${dayjs().format('DD-MMM-YYYY hh:mm A')}`,
  ];
  if (opts.activeFilters.length > 0) {
    lines.push(`*Filters:* ${opts.activeFilters.join(' | ')}`);
  }
  lines.push('━━━━━━━━━━━━━━━━━━━━━━');
  lines.push(
    `• *Total Items:* ${opts.summary.totalItems} | *Healthy:* ${opts.summary.healthyCount} | *Low:* ${opts.summary.lowStockCount} | *Out:* ${opts.summary.outOfStockCount}`,
  );
  if (opts.summary.includeValue && opts.summary.totalValue !== undefined) {
    lines.push(`• *Inventory Value:* Rs ${fmtNum(opts.summary.totalValue, 0)}`);
  }
  lines.push('━━━━━━━━━━━━━━━━━━━━━━');

  const limit = 20;
  opts.rows.slice(0, limit).forEach((r, idx) => {
    const tag = r.stockHealth === 'OUT' ? ' [OUT]' : r.stockHealth === 'LOW' ? ' [LOW]' : '';
    lines.push(`${idx + 1}. *${r.itemCode}* — ${r.itemName}: *${fmtNum(r.onHandQty)} ${r.uom}*${tag}`);
  });
  if (opts.rows.length > limit) {
    lines.push(`_...and ${opts.rows.length - limit} more item(s) in filtered view._`);
  }

  const text = lines.join('\n');
  try {
    navigator.clipboard?.writeText(text).catch(() => {});
  } catch {
    // ignore clipboard errors
  }
  window.open(buildWhatsAppShareUrl(text), '_blank', 'noopener,noreferrer');
}
