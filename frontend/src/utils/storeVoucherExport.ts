import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { buildZipUint8Array } from './openingStockSpreadsheet';
import { getCompanyName } from './companyProfile';
import { printHtmlContent } from './printTemplates';
import { formatSin, sinTimestamp, triggerDownloadBlob } from './storeIssueExport';

type Cell = string | number;
export interface VoucherReport {
  title: string;
  filters: string;
  headers: string[];
  body: Cell[][];
  totals: Cell[];
}
const signatures = ['Prepared By', 'Store Incharge', 'Approved By'];
const display = (value: Cell) => typeof value === 'number' ? formatSin(value) : value;

function escXml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetters(colIdxZeroBased: number): string {
  let n = colIdxZeroBased + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function cleanText(value: Cell) {
  return String(value ?? '').replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .slice(0, 32767).replace(/[\uD800-\uDBFF]$/, '');
}

const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';


// Inline strings preserve leading zeros and keep user text out of Excel formulas.
function workbook(report: VoucherReport, stamp: string) {
  const { title, filters, headers, body, totals } = report;
  const end = colIndexToLetters(headers.length - 1);
  const widths = headers.map(h => h.length + 4);
  const row = (cells: Cell[], n: number, bold = false, height = 0) => {
    const content = cells.map((v, i) => {
      const text = cleanText(v);
      const ref = colIndexToLetters(i) + n;
      if (cells.length > 1) widths[i] = Math.min(56, Math.max(widths[i], display(v).length + 4));
      if (typeof v === 'number' && Number.isFinite(v)) {
        return `<c r="${ref}" s="${bold ? 3 : 2}" t="n"><v>${Number(v.toFixed(2))}</v></c>`;
      }
      const safe = escXml(text.replace(/_x[0-9a-f]{4}_/gi, match => '_x005F_' + match.slice(1)));
      return `<c r="${ref}" s="${bold ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${safe}</t></is></c>`;
    }).join('');
    return `<row r="${n}"${height ? ' ht="' + height + '" customHeight="1"' : ''}>${content}</row>`;
  };
  const last = body.length + 4;
  const xmlRows = [
    row([getCompanyName() + ' · ' + title], 1, true, 24), row([stamp], 2), row([filters], 3, false, 45),
    row(headers, 4, true, 24), ...body.map((cells, i) => row(cells, i + 5)), row(totals, last + 1, true),
    row([signatures.map(label => label + ' __________________').join('      ')], last + 4, true, 32),
  ].join('');
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  const merges = [1, 2, 3, last + 4].map(i => `<mergeCell ref="A${i}:${end}${i}"/>`).join('');
  const sheets = [{ name: 'Store Report', xml: `<worksheet xmlns="${main}">
    <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
    <sheetViews><sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
    <cols>${cols}</cols><sheetData>${xmlRows}</sheetData><autoFilter ref="A4:${end}${last}"/>
    <mergeCells count="4">${merges}</mergeCells>
    <pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>` }];
  const styles = `<styleSheet xmlns="${main}">
    <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
    <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
    <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="4">${[0, 1, 2, 3].map(i => `<xf numFmtId="${i >= 2 ? 4 : 0}" fontId="${i % 2}" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>`).join('')}</cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const names = sheets.map(({ name }, i) => escXml(cleanText(name).replace(/[\\/?*:[\]]/g, '').slice(0, 31).replace(/^'+|'+$/g, '') || `Sheet ${i + 1}`));
  const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const bytes = buildZipUint8Array([
    { name: '[Content_Types].xml', content: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${types}.sheet.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${types}.styles+xml"/>
      ${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${types}.worksheet+xml"/>`).join('')}</Types>` },
    { name: '_rels/.rels', content: `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', content: `<workbook xmlns="${main}" xmlns:r="${rel}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${names.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: `<Relationships xmlns="${pkg}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rIdStyles" Type="${rel}/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', content: styles },
    ...sheets.map((sheet, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, content: sheet.xml })),
  ]);
  return new Blob([bytes as BlobPart], { type: types + '.sheet' });
}

export function exportVouchers(report: VoucherReport, mode: 'excel' | 'pdf' | 'print') {
  const stamp = sinTimestamp();
  const name = (report.title + '-' + stamp).replace(/[^a-z0-9]+/gi, '-');
  if (mode === 'excel') {
    triggerDownloadBlob(workbook(report, stamp), name + '.xlsx');
    return;
  }
  const { title, filters, headers, body, totals } = report;
  if (mode === 'print') {
    const cells = (values: Cell[]) => values.map(v => '<td>' + escXml(display(v)) + '</td>').join('');
    printHtmlContent(escXml(title), `<style>
      @page { size: A4 landscape; margin: 10mm; }
      .pwi-print-container { max-width:none; font-variant-numeric:tabular-nums; }
      .voucher-report { width:100%; border-collapse:collapse; font-size:10px; }
      .voucher-report td { padding:5px; border-bottom:1px solid currentColor; overflow-wrap:anywhere; white-space:pre-line; }
      .voucher-report thead, .voucher-total { font-weight:700; }
      .voucher-report tr, .voucher-signatures { break-inside:avoid; }
      .voucher-signatures { display:flex; justify-content:space-between; padding-top:50px; }
      .voucher-signatures b { text-align:center; width:25%; border-top:1px solid currentColor; padding-top:6px; }
      </style><h2>${escXml(getCompanyName())} · ${escXml(title)}</h2><p>${stamp}</p><p>${escXml(filters)}</p>
      <table class="voucher-report"><thead><tr>${cells(headers)}</tr></thead><tbody>
      ${body.map(values => '<tr>' + cells(values) + '</tr>').join('')}
      <tr class="voucher-total">${cells(totals)}</tr></tbody></table>
      <div class="voucher-signatures">${signatures.map(s => '<b>' + s + '</b>').join('')}</div>`);
    return;
  }
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const notes = doc.setFontSize(9).splitTextToSize(filters, 275);
  autoTable(doc, {
    theme: 'plain', head: [headers], body: body.map(row => row.map(display)), foot: [totals.map(display)],
    showFoot: 'lastPage', margin: { left: 10, right: 10, top: 25 + notes.length * 4, bottom: 14 },
    styles: { fontSize: 8, cellPadding: 1.8, overflow: 'linebreak' },
    headStyles: { fontStyle: 'bold' }, footStyles: { fontStyle: 'bold' }, rowPageBreak: 'avoid',
    willDrawPage: () => {
      doc.setFont('helvetica', 'bold').setFontSize(12).text(getCompanyName(), 10, 10).text(title, 10, 17);
      doc.setFont('helvetica', 'normal').setFontSize(9).text(stamp, 287, 10, { align: 'right' }).text(notes, 10, 23);
    },
  });
  const end = (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  if (end > 166) doc.addPage();
  const y = end > 166 ? 35 : end + 22;
  doc.setFont('helvetica', 'bold').setFontSize(9);
  signatures.forEach((label, i) => {
    const x = 15 + i * 100;
    doc.line(x, y, x + 65, y).text(label, x + 32.5, y + 5, { align: 'center' });
  });
  const count = doc.getNumberOfPages();
  for (let i = 1; i <= count; i++) doc.setPage(i).setFontSize(8).text(`Page ${i} of ${count}`, 287, 204, { align: 'right' });
  doc.save(name + '.pdf');
}
