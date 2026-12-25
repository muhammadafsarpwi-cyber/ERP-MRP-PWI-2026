import { buildZipUint8Array } from '../../../utils/openingStockSpreadsheet';
import { printHtmlContent } from '../../../utils/printTemplates';
import { display, type Report, type Cell } from './analyticsReport';

export type ExportMode = 'excel' | 'pdf' | 'print';
const escapeText = (v: string) => v.replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function excel(title: string, filename: string, report: Report, caption: string) {
  const { headers, lines } = report;
  const rows = lines.map(line => ({ kind: line.total ? 'total' : 'item', cells: line.cells }));
  const last = String.fromCharCode(64 + headers.length);
  const widths = headers.map(label => label.length + 5);
  const merges: string[] = [];
  const sheetRows = [
    { kind: 'heading', cells: [title] }, { kind: 'heading', cells: [caption] }, { kind: 'header', cells: headers }, ...rows,
  ].map(({ kind, cells }, index) => {
    if (kind === 'heading') merges.push('<mergeCell ref="A' + (index + 1) + ':' + last + (index + 1) + '"/>');
    const cellsXml = cells.map((value: Cell, column: number) => {
      const text = display(value);
      if (kind !== 'heading') widths[column] = Math.min(90, Math.max(widths[column], text.length + 4));
      const style = kind === 'item' ? 0 : 1;
      // Inline strings keep item names and codes literal, including leading formula characters.
      return typeof value === 'number'
        ? '<c s="' + style + '"><v>' + Number(text.replace(/,/g, '')) + '</v></c>'
        : '<c s="' + style + '" t="inlineStr"><is><t>' + escapeText(text) + '</t></is></c>';
    }).join('');
    return '<row r="' + (index + 1) + '">' + cellsXml + '</row>';
  }).join('');
  const cols = widths.map((width, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + width + '" customWidth="1"/>').join('');
  const ns = 'http://schemas.openxmlformats.org/';
  const main = ns + 'spreadsheetml/2006/main';
  const rel = ns + 'officeDocument/2006/relationships';
  const relationships = (links: string[][]) => '<Relationships xmlns="' + ns + 'package/2006/relationships">' +
    links.map(([type, path], i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/' + type + '" Target="' + path + '"/>').join('') + '</Relationships>';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const archive = buildZipUint8Array([
    { name: '[Content_Types].xml', content: '<Types xmlns="' + ns + 'package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="' + mime + 'sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="' + mime + 'styles+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="' + mime + 'worksheet+xml"/></Types>' },
    { name: '_rels/.rels', content: relationships([['officeDocument', 'xl/workbook.xml']]) },
    { name: 'xl/workbook.xml', content: '<workbook xmlns="' + main + '" xmlns:r="' + rel +
      '"><sheets><sheet name="Analytics" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', content: relationships([['worksheet', 'worksheets/sheet1.xml'], ['styles', 'styles.xml']]) },
    { name: 'xl/styles.xml', content: '<styleSheet xmlns="' + main + '">' +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2"><xf xfId="0" fontId="0"/><xf xfId="0" fontId="1" applyFont="1"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' },
    { name: 'xl/worksheets/sheet1.xml', content: '<worksheet xmlns="' + main + '"><cols>' + cols + '</cols><sheetData>' +
      sheetRows + '</sheetData><mergeCells count="' + merges.length + '">' + merges.join('') + '</mergeCells></worksheet>' },
  ]);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([new Uint8Array(archive)], { type: mime + 'sheet' }));
  link.download = filename + '.xlsx';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

export async function exportAnalytics(mode: ExportMode, title: string, report: Report, scope: string) {
  const stamp = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi', dateStyle: 'short', timeStyle: 'short',
  }).format(new Date());
  const caption = [scope, 'Generated ' + stamp + ' PKT', report.note].filter(Boolean).join(' · ');
  const filename = title.toLowerCase().replace(/[^a-z]+/g, '-');
  if (mode === 'excel') return excel(title, filename, report, caption);
  const { headers, lines, numeric } = report;
  if (mode === 'print') {
    const row = (cells: Cell[], bold = false) => '<tr' + (bold ? ' class="bold"' : '') + '>' + cells.map((cell, i) =>
      '<td' + (numeric.includes(i) ? ' class="num"' : '') + '>' + escapeText(display(cell)) + '</td>').join('') + '</tr>';
    return printHtmlContent(escapeText(title), '<style>@page{size:A4 landscape}.pwi-print-container{max-width:none}' +
      'table{width:100%;border-collapse:collapse;font-size:10px;font-variant-numeric:tabular-nums}' +
      'td{padding:5px;border-bottom:1px solid currentColor;overflow-wrap:anywhere}.num{text-align:right}' +
      'tr{break-inside:avoid}.bold{font-weight:700}</style><h2>' + escapeText(title) + '</h2><p>' + escapeText(caption) +
      '</p><table><thead>' + row(headers, true) + '</thead><tbody>' + lines.map(l => row(l.cells, l.total)).join('') + '</tbody></table>');
  }
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const subtitle = doc.setFontSize(9).splitTextToSize(caption, doc.internal.pageSize.getWidth() - 48);
  autoTable(doc, {
    theme: 'plain', margin: { top: 54 + subtitle.length * 11, left: 24, right: 24, bottom: 24 },
    head: [headers], body: lines.map(line => line.cells.map(display)),
    styles: { fontSize: 8, cellPadding: 4, minCellWidth: 54 },
    rowPageBreak: 'avoid',
    didParseCell: ({ section, row, column, cell }) => {
      if (numeric.includes(column.index)) cell.styles.halign = 'right';
      if (section === 'head' || lines[row.index]?.total) cell.styles.fontStyle = 'bold';
    },
    willDrawPage: () => {
      doc.setFontSize(15).text(title, 24, 28);
      doc.setFontSize(9).text(subtitle, 24, 44);
    },
  });
  doc.save(filename + '.pdf');
}
