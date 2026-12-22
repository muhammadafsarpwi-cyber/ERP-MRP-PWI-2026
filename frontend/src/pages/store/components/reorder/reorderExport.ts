import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { buildZipUint8Array } from '../../../../utils/openingStockSpreadsheet';
import { printHtmlContent } from '../../../../utils/printTemplates';
import { sinTimestamp, triggerDownloadBlob } from '../../../../utils/storeIssueExport';
import { getCompanyName } from '../../../../utils/whatsappTemplateRenderer';
import { LEAD_TIME_LABEL } from '../stockLevels/stockLevelModel';
import { formatQty, totalsByUnit, type ReorderRow } from './reorderData';

export interface ReorderReport { rows: ReorderRow[]; quantityOf: (row: ReorderRow) => number; filters: string }

const TITLE = 'Low Stock / Reorder';
const HEADERS = ['Item Name', 'Item Code', 'Store', 'Unit', 'Available', 'Minimum Stock', 'Reorder Level', 'Maximum Stock',
  'Suggested Order Qty', 'Order Qty', LEAD_TIME_LABEL, 'Preferred Supplier', 'Linked Customer', 'On Order'];
/** Available to Lead Time. */
const isNumeric = (column: number) => column >= 4 && column <= 10;

type Cell = string | number;

const pktTimestamp = () => {
  const stamp = sinTimestamp();
  return stamp.includes('PKT') ? stamp : `${stamp} PKT`;
};
const fileName = (extension: string) =>
  `Low-Stock-Reorder-${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' })}.${extension}`;

/** Body rows, then one bold total row per unit. Different units are never added together. */
function table({ rows, quantityOf }: ReorderReport): { body: Cell[][]; totals: Cell[][] } {
  const body = rows.map((r): Cell[] => [
    r.itemName, r.itemCode, r.storeName, r.uomCode, r.available, r.minimumStock, r.reorderLevel, r.maximumStock,
    r.suggestedQuantity, quantityOf(r), r.leadTimeDays || '',
    r.preferredSupplier?.name || 'Open for quotation', r.linkedCustomer?.name || '',
    r.openOrders.map((o) => `${o.code} (${formatQty(o.quantity)} ${o.uomCode || ''})`).join(', '),
  ]);
  const order = new Map(totalsByUnit(rows.map((r) => ({ quantity: quantityOf(r), uomCode: r.uomCode }))).map((t) => [t.uomCode, t.quantity]));
  const suggested = new Map(totalsByUnit(rows.map((r) => ({ quantity: r.suggestedQuantity, uomCode: r.uomCode }))).map((t) => [t.uomCode, t.quantity]));
  const totals = [...new Set([...suggested.keys(), ...order.keys()])].map((unit): Cell[] => [
    `Total ${unit}`, '', '', unit, '', '', '', '', suggested.get(unit) ?? 0, order.get(unit) ?? 0, '', '', '', '',
  ]);
  return { body, totals };
}

const text = (value: Cell) => (typeof value === 'number' ? formatQty(value) : value);
const escape = (value: Cell) => text(value).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function printReorder(report: ReorderReport): void {
  const { body, totals } = table(report);
  const row = (cells: Cell[], tag: 'td' | 'th') =>
    `<tr>${cells.map((c, i) => `<${tag}${isNumeric(i) ? ' class="num"' : ''}>${escape(c)}</${tag}>`).join('')}</tr>`;
  printHtmlContent(TITLE, `
    <style>
      @page { size: A4 landscape; margin: 10mm; }
      .pwi-print-container { max-width: none !important; }
      .reorder { width: 100%; border-collapse: collapse; font-size: 9px; }
      .reorder th, .reorder td { border: 1px solid silver; padding: 4px 5px; text-align: left; }
      .reorder thead { display: table-header-group; }
      .reorder tr { break-inside: avoid; }
      .reorder .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    </style>
    <h2 style="margin:0">${escape(getCompanyName())}</h2>
    <h3 style="margin:4px 0">${TITLE}</h3>
    <p style="margin:0 0 10px">${escape(report.filters)} | ${report.rows.length} items | ${escape(pktTimestamp())}</p>
    <table class="reorder"><thead>${row(HEADERS, 'th')}</thead>
      <tbody>${body.map((r) => row(r, 'td')).join('')}${totals.map((r) => row(r, 'th')).join('')}</tbody></table>`);
}

export function downloadReorderPdf(report: ReorderReport): void {
  const { body, totals } = table(report);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const width = doc.internal.pageSize.getWidth() - 20;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(getCompanyName(), 10, 13);
  doc.setFontSize(11);
  doc.text(TITLE, 10, 19);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  const note: string[] = doc.splitTextToSize(`${report.filters} | ${report.rows.length} items | ${pktTimestamp()}`, width);
  doc.text(note, 10, 24);
  autoTable(doc, {
    startY: 24 + note.length * 4,
    head: [HEADERS],
    body: [...body, ...totals].map((r) => r.map(text)),
    theme: 'plain',
    styles: { fontSize: 7, cellPadding: 1.5, lineWidth: 0.1, lineColor: 180 },
    headStyles: { fontStyle: 'bold', fillColor: 235 },
    margin: { left: 10, right: 10 },
    didParseCell: (cell) => {
      if (isNumeric(cell.column.index)) cell.cell.styles.halign = 'right';
      if (cell.section === 'body' && cell.row.index >= body.length) cell.cell.styles.fontStyle = 'bold';
    },
  });
  doc.save(fileName('pdf'));
}

export function downloadReorderExcel(report: ReorderReport): void {
  const { body, totals } = table(report);
  const ns = 'http://schemas.openxmlformats.org/';
  const main = `${ns}spreadsheetml/2006/main`;
  const rel = `${ns}officeDocument/2006/relationships`;
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const widths = HEADERS.map((header, i) =>
    Math.min(60, Math.max(header.length, ...[...body, ...totals].map((r) => text(r[i]).length)) + 3));
  // Styles: 0 text, 1 bold, 2 number, 3 bold number.
  const row = (cells: Cell[], bold = false) => `<row>${cells.map((c) => (typeof c === 'number'
    ? `<c s="${bold ? 3 : 2}"><v>${Number(c.toFixed(2))}</v></c>`
    : `<c s="${bold ? 1 : 0}" t="inlineStr"><is><t>${escape(c)}</t></is></c>`)).join('')}</row>`;
  const sheet = [
    row([`${getCompanyName()} - ${TITLE}`], true),
    row([`${report.filters} | ${report.rows.length} items | ${pktTimestamp()}`]),
    row(HEADERS, true),
    ...body.map((r) => row(r)),
    ...totals.map((r) => row(r, true)),
  ].join('');
  const relation = (id: string, kind: string, target: string) => `<Relationship Id="${id}" Type="${rel}/${kind}" Target="${target}"/>`;
  const relations = (inner: string) => `<Relationships xmlns="${ns}package/2006/relationships">${inner}</Relationships>`;
  const bytes = buildZipUint8Array([
    { name: '[Content_Types].xml', content: `<Types xmlns="${ns}package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + `<Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>`
      + `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/></Types>` },
    { name: '_rels/.rels', content: relations(relation('rId1', 'officeDocument', 'xl/workbook.xml')) },
    { name: 'xl/workbook.xml', content: `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Low Stock" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: relations(relation('rId1', 'worksheet', 'worksheets/sheet1.xml') + relation('rId2', 'styles', 'styles.xml')) },
    { name: 'xl/styles.xml', content: `<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>`
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + `<cellXfs count="4">${[0, 1, 2, 3].map((i) => `<xf numFmtId="${i >= 2 ? 4 : 0}" fontId="${i % 2}" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>`).join('')}</cellXfs></styleSheet>` },
    { name: 'xl/worksheets/sheet1.xml', content: `<worksheet xmlns="${main}"><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${sheet}</sheetData></worksheet>` },
  ]);
  triggerDownloadBlob(new Blob([bytes as BlobPart], { type: `${type}.sheet` }), fileName('xlsx'));
}
