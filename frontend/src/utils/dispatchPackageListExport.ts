import dayjs from 'dayjs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { buildZipUint8Array } from './openingStockSpreadsheet';
import { getLogoUrl, printHtmlContent } from './printTemplates';
import { triggerDownloadBlob } from './storeIssueExport';
import { getCompanyName, buildWhatsAppShareUrl, renderWhatsAppTemplate } from './whatsappTemplateRenderer';

/** One row of the Dispatch Packages register (Print / PDF / Excel / WhatsApp). */
export interface DispatchPackageExportRow {
  packageNo: string;
  status: string;
  customerName: string;
  salesOrderNo: string;
  totalUnits: number;
  totalWeight: number;
  totalLength: number;
  gatePassNo: string;
  vehicleNo: string;
  packageDate: string;
}

export interface DispatchPackageExportOptions {
  rows: DispatchPackageExportRow[];
  activeFilters: string[];
}

const TITLE = 'DISPATCH PACKAGES REGISTER';
const FILE_STEM = 'Dispatch-Packages-Register';

/** Maps an API dispatch package to an export row. */
export function toDispatchPackageExportRow(p: any): DispatchPackageExportRow {
  return {
    packageNo: String(p?.packageNo || ''),
    status: String(p?.status || ''),
    customerName: String(p?.customerName || 'General Dispatch'),
    salesOrderNo: String(p?.salesOrderNo || ''),
    totalUnits: Number(p?.totalUnits || 0),
    totalWeight: Number(p?.totalWeight || 0),
    totalLength: Number(p?.totalLength || 0),
    gatePassNo: String(p?.gatePassNo || ''),
    vehicleNo: String(p?.vehicleNo || ''),
    packageDate: p?.packageDate || p?.createdAt ? dayjs(p.packageDate || p.createdAt).format('DD-MMM-YYYY') : '',
  };
}

const escHtml = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const escXml = (v: unknown): string => escHtml(v).replace(/'/g, '&apos;');

const fmtNum = (n: number, decimals = 2): string =>
  Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

const filterText = (opts: DispatchPackageExportOptions) =>
  opts.activeFilters.length > 0 ? opts.activeFilters.join('  |  ') : 'All Dispatch Packages (No Active Filters)';

const totals = (rows: DispatchPackageExportRow[]) => ({
  units: rows.reduce((s, r) => s + r.totalUnits, 0),
  weight: rows.reduce((s, r) => s + r.totalWeight, 0),
  length: rows.reduce((s, r) => s + r.totalLength, 0),
});

async function loadLogoAsDataUrl(): Promise<string | null> {
  try {
    const res = await fetch(getLogoUrl());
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

/* 1. Print view (company logo in the header) */
export function printDispatchPackagesReport(opts: DispatchPackageExportOptions): void {
  const logoUrl = getLogoUrl();
  const generatedAt = dayjs().format('DD-MMM-YYYY hh:mm A');
  const t = totals(opts.rows);
  const rowsHtml = opts.rows
    .map(
      (r, i) => `<tr>
        <td style="text-align:center;">${i + 1}</td>
        <td style="font-family:monospace;font-weight:700;">${escHtml(r.packageNo)}</td>
        <td style="text-align:center;">${escHtml(r.status)}</td>
        <td>${escHtml(r.customerName)}</td>
        <td>${escHtml(r.salesOrderNo)}</td>
        <td style="text-align:right;">${r.totalUnits}</td>
        <td style="text-align:right;">${fmtNum(r.totalWeight)}</td>
        <td style="text-align:right;">${fmtNum(r.totalLength, 0)}</td>
        <td>${escHtml(r.gatePassNo)}</td>
        <td>${escHtml(r.vehicleNo)}</td>
        <td>${escHtml(r.packageDate)}</td>
      </tr>`,
    )
    .join('');

  const body = `
  <style>
    @page { size: A4 landscape; margin: 10mm; }
    .dp { font-family: 'Segoe UI', Arial, sans-serif; color: #0f172a; font-size: 10.5px; }
    .dp .hdr { display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 10px; }
    .dp .hdr-left { display: flex; align-items: center; gap: 12px; }
    .dp .hdr-logo { height: 42px; width: auto; object-fit: contain; }
    .dp .co-name { font-size: 16px; font-weight: 800; }
    .dp .doc-title { text-align: right; }
    .dp .doc-title h2 { margin: 0; font-size: 14px; font-weight: 800; }
    .dp .meta { font-size: 9.5px; color: #475569; margin-top: 3px; }
    .dp .box { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px 10px; margin-bottom: 10px; font-size: 10px; }
    .dp table { width: 100%; border-collapse: collapse; }
    .dp th { background: #0f172a; color: #ffffff; text-align: left; padding: 6px 7px; font-size: 9.5px; border: 1px solid #0f172a; }
    .dp td { padding: 5px 7px; border: 1px solid #cbd5e1; }
    .dp tr:nth-child(even) td { background: #f8fafc; }
    .dp tfoot td { font-weight: 700; background: #e2e8f0; }
  </style>
  <div class="dp">
    <div class="hdr">
      <div class="hdr-left">
        <img class="hdr-logo" src="${escHtml(logoUrl)}" alt="Company Logo" onerror="this.style.display='none'" />
        <div class="co-name">${escHtml(getCompanyName().toUpperCase())}</div>
      </div>
      <div class="doc-title">
        <h2>${TITLE}</h2>
        <div class="meta">Generated: ${escHtml(generatedAt)} &nbsp;|&nbsp; Packages: ${opts.rows.length}</div>
      </div>
    </div>
    <div class="box"><strong>Active Filters:</strong> ${escHtml(filterText(opts))}</div>
    <table>
      <thead><tr>
        <th style="width:26px;text-align:center;">#</th><th>Package No</th><th style="text-align:center;">Status</th>
        <th>Customer</th><th>Sales Order</th><th style="text-align:right;">Units</th><th style="text-align:right;">Weight (KG)</th>
        <th style="text-align:right;">Length (M)</th><th>Gate Pass</th><th>Vehicle</th><th>Date</th>
      </tr></thead>
      <tbody>${rowsHtml}</tbody>
      <tfoot><tr>
        <td colspan="5">Total</td><td style="text-align:right;">${t.units}</td>
        <td style="text-align:right;">${fmtNum(t.weight)}</td><td style="text-align:right;">${fmtNum(t.length, 0)}</td><td colspan="3"></td>
      </tr></tfoot>
    </table>
  </div>`;
  printHtmlContent('Dispatch Packages Register', body);
}

/* 2. PDF with company logo (jsPDF) */
export async function downloadDispatchPackagesPdf(opts: DispatchPackageExportOptions): Promise<void> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const logo = await loadLogoAsDataUrl();
  let textX = 12;
  if (logo) {
    try {
      doc.addImage(logo, 'PNG', 12, 8, 22, 13);
      textX = 37;
    } catch {
      textX = 12;
    }
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(15, 23, 42);
  doc.text(getCompanyName().toUpperCase(), textX, 14);
  doc.setFontSize(11);
  doc.text(TITLE, pageWidth - 12, 13, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(`Generated: ${dayjs().format('DD-MMM-YYYY hh:mm A')}  |  Packages: ${opts.rows.length}`, pageWidth - 12, 18, {
    align: 'right',
  });
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.5);
  doc.line(12, 23, pageWidth - 12, 23);
  const lines = doc.splitTextToSize(`Filters: ${filterText(opts)}`, pageWidth - 24);
  doc.setTextColor(51, 65, 85);
  doc.text(lines, 12, 28);

  const t = totals(opts.rows);
  autoTable(doc, {
    startY: 28 + lines.length * 4 + 3,
    head: [['#', 'Package No', 'Status', 'Customer', 'Sales Order', 'Units', 'Weight (KG)', 'Length (M)', 'Gate Pass', 'Vehicle', 'Date']],
    body: opts.rows.map((r, i) => [
      String(i + 1),
      r.packageNo,
      r.status,
      r.customerName,
      r.salesOrderNo,
      String(r.totalUnits),
      fmtNum(r.totalWeight),
      fmtNum(r.totalLength, 0),
      r.gatePassNo,
      r.vehicleNo,
      r.packageDate,
    ]),
    foot: [['', 'Total', '', '', '', String(t.units), fmtNum(t.weight), fmtNum(t.length, 0), '', '', '']],
    styles: { fontSize: 7.5, cellPadding: 1.8, textColor: [15, 23, 42] },
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: { 0: { halign: 'center', cellWidth: 9 }, 2: { halign: 'center' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' } },
    margin: { left: 12, right: 12 },
  });
  doc.save(`${FILE_STEM}-${dayjs().format('YYYYMMDD-HHmm')}.pdf`);
}

/* 3. Formatted Excel (.xlsx) */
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

export function downloadDispatchPackagesXlsx(opts: DispatchPackageExportOptions): void {
  const headers = ['#', 'Package No', 'Status', 'Customer', 'Sales Order', 'Units', 'Weight (KG)', 'Length (M)', 'Gate Pass', 'Vehicle', 'Date'];
  const rows: string[] = [];
  const textRow = (rowNum: number, values: string[], style: number) =>
    rows.push(
      `<row r="${rowNum}">${values
        .map((v, c) => `<c r="${colLetters(c)}${rowNum}" t="inlineStr" s="${style}"><is><t>${escXml(v)}</t></is></c>`)
        .join('')}</row>`,
    );
  textRow(1, [`${getCompanyName().toUpperCase()} — ${TITLE}`], 1);
  textRow(2, [`Generated: ${dayjs().format('DD-MMM-YYYY hh:mm A')} | Packages: ${opts.rows.length} | Filters: ${filterText(opts)}`], 2);
  textRow(3, [''], 0);
  textRow(4, headers, 3);
  const cell = (ref: string, v: string | number) =>
    typeof v === 'number'
      ? `<c r="${ref}" s="4"><v>${Number.isFinite(v) ? v : 0}</v></c>`
      : `<c r="${ref}" t="inlineStr" s="5"><is><t>${escXml(v)}</t></is></c>`;
  opts.rows.forEach((r, i) => {
    const rowNum = 5 + i;
    const vals: Array<string | number> = [
      i + 1, r.packageNo, r.status, r.customerName, r.salesOrderNo, r.totalUnits, r.totalWeight, r.totalLength, r.gatePassNo, r.vehicleNo, r.packageDate,
    ];
    rows.push(`<row r="${rowNum}">${vals.map((v, c) => cell(`${colLetters(c)}${rowNum}`, v)).join('')}</row>`);
  });
  const t = totals(opts.rows);
  const totalRow = 5 + opts.rows.length;
  rows.push(
    `<row r="${totalRow}">${cell(`B${totalRow}`, 'Total')}${cell(`F${totalRow}`, t.units)}${cell(`G${totalRow}`, t.weight)}${cell(`H${totalRow}`, t.length)}</row>`,
  );
  const widths = [6, 20, 14, 30, 20, 10, 14, 14, 16, 16, 14];
  const lastCol = colLetters(headers.length - 1);
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
  <sheetData>${rows.join('')}</sheetData>
  <mergeCells count="2"><mergeCell ref="A1:${lastCol}1"/><mergeCell ref="A2:${lastCol}2"/></mergeCells>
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
    <border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom></border>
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
  const zip = buildZipUint8Array([
    {
      name: '[Content_Types].xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`,
    },
    {
      name: '_rels/.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Dispatch Packages" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    },
    { name: 'xl/styles.xml', content: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
  ]);
  triggerDownloadBlob(
    new Blob([zip as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `${FILE_STEM}-${dayjs().format('YYYYMMDD-HHmm')}.xlsx`,
  );
}

/* 4. WhatsApp summary */
export function buildDispatchPackagesWhatsAppText(opts: DispatchPackageExportOptions, maxLines = 25): string {
  const t = totals(opts.rows);
  const lines = opts.rows.slice(0, maxLines).map(
    (r, i) =>
      `${i + 1}. *${r.packageNo}* (${r.status}) - ${r.customerName}${r.salesOrderNo ? `, SO ${r.salesOrderNo}` : ''}: ` +
      `${r.totalUnits} units, ${fmtNum(r.totalWeight)} KG${r.gatePassNo ? `, Gate Pass ${r.gatePassNo}` : ''}`,
  );
  const more = opts.rows.length > maxLines ? `\n...and ${opts.rows.length - maxLines} more package(s).` : '';
  // Rendered from Settings → WhatsApp Messages (`[DSP-PKG]`).
  return renderWhatsAppTemplate('[DSP-PKG]', {
    company: getCompanyName(),
    date: dayjs().format('DD-MMM-YYYY hh:mm A'),
    filters: filterText(opts),
    packages: lines.length ? `${lines.join('\n')}${more}` : 'No packages.',
    package_count: opts.rows.length,
    total_units: t.units,
    total_weight: fmtNum(t.weight),
    total_length: fmtNum(t.length, 0),
  });
}

export function shareDispatchPackagesOnWhatsApp(opts: DispatchPackageExportOptions): void {
  window.open(buildWhatsAppShareUrl(buildDispatchPackagesWhatsAppText(opts)), '_blank', 'noopener,noreferrer');
}
