import { buildZipUint8Array } from '../../utils/openingStockSpreadsheet';
import { roundToTwoDecimals } from '../../utils/numberFormat';
import { triggerDownloadBlob } from '../../utils/storeIssueExport';

type Cell = string | number;

export interface ActivityReport {
  title: string;
  customer: string;
  socNumber: string;
  itemCode: string;
  itemName: string;
  headers: string[];
  rows: Cell[][];
  totals: number[];
  note?: string;
}

const numbers = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 2 });
const pkt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const display = (value: Cell) => typeof value === 'number' ? numbers.format(value) : value;
const filename = (report: ActivityReport) =>
  [report.socNumber, report.itemCode, report.title].join('_').replace(/[^a-z\d_-]+/gi, '-');
const metadata = (report: ActivityReport) => [
  'Customer: ' + report.customer,
  'SOC #: ' + report.socNumber,
  'Item: ' + report.itemCode + ' | ' + report.itemName,
  'Generated: ' + pkt.format(new Date()) + ' PKT',
  ...(report.note ? [report.note] : []),
];

const xml = (value: string) => value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const column = (index: number) => String.fromCharCode(65 + index);
const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRelNs = 'http://schemas.openxmlformats.org/package/2006/relationships';

const excelStyles = `<styleSheet xmlns="${sheetNs}">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.##"/></numFmts>
  <fonts count="4">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="16"/><color rgb="FF14243A"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF14243A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1F3A56"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="9">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="164" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="3" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

export function exportActivityExcel(report: ActivityReport): void {
  const meta = [report.title, ...metadata(report)];
  const header = meta.length + 2;
  const totalLabels = report.headers.length - report.totals.length;
  const total = ['Total', ...Array<string>(totalLabels - 1).fill(''), ...report.totals];
  const widths = report.headers.map((label, index) => {
    const width = report.rows.reduce((max, row) => Math.max(max, display(row[index]).length), label.length);
    return Math.min(52, Math.max(12, width + 4, display(total[index]).length + 4));
  });
  const rowXml = (values: Cell[], row: number, textStyle: number, numberStyle = 4) => {
    const cells = values.map((value, index) => {
      const ref = column(index) + row;
      if (typeof value === 'number') {
        const rounded = roundToTwoDecimals(value);
        const style = Number.isInteger(rounded) ? (numberStyle === 6 ? 8 : 7) : numberStyle;
        return `<c r="${ref}" s="${style}"><v>${rounded}</v></c>`;
      }
      return `<c r="${ref}" s="${textStyle}" t="inlineStr"><is><t>${xml(value)}</t></is></c>`;
    }).join('');
    const height = row === 1 ? ' ht="26" customHeight="1"' : '';
    return `<row r="${row}"${height}>${cells}</row>`;
  };
  const rows = [
    ...meta.map((text, index) => rowXml([text], index + 1, index === 0 ? 1 : 0)),
    rowXml(report.headers, header, 2),
    ...report.rows.map((row, index) => rowXml(row, header + index + 1, 3)),
    rowXml(total, header + report.rows.length + 1, 5, 6),
  ];
  const lastColumn = column(report.headers.length - 1);
  const sheet = `<worksheet xmlns="${sheetNs}">
    <sheetViews><sheetView workbookViewId="0"><pane ySplit="${header}" topLeftCell="A${header + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
    <cols>${widths.map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>
    <sheetData>${rows.join('')}</sheetData>
    <mergeCells count="${meta.length}">${meta.map((_, i) => `<mergeCell ref="A${i + 1}:${lastColumn}${i + 1}"/>`).join('')}</mergeCells>
  </worksheet>`;
  const files = [
    { name: '[Content_Types].xml', content: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
    </Types>` },
    { name: '_rels/.rels', content: `<Relationships xmlns="${packageRelNs}"><Relationship Id="rId1" Type="${relNs}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', content: `<workbook xmlns="${sheetNs}" xmlns:r="${relNs}"><bookViews><workbookView/></bookViews><sheets><sheet name="SOC Item Activity" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: `<Relationships xmlns="${packageRelNs}"><Relationship Id="rId1" Type="${relNs}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relNs}/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', content: sheet },
    { name: 'xl/styles.xml', content: excelStyles },
  ];
  const bytes = buildZipUint8Array(files.map(({ name, content }) => ({
    name, content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + content,
  })));
  triggerDownloadBlob(
    new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    filename(report) + '.xlsx',
  );
}

export async function exportActivityPdf(report: ActivityReport): Promise<void> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  doc.setProperties({ title: report.title, subject: report.socNumber + ' | ' + report.itemCode });
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const margin = 12;
  const firstQuantity = report.headers.length - report.totals.length;
  const pdfCell = (value: Cell) => display(value).replaceAll('—', '-');
  doc.setFont('helvetica', 'normal').setFontSize(9);
  const lines: string[] = metadata(report).flatMap((value) => doc.splitTextToSize(value, width - margin * 2) as string[]);
  const headerBottom = 28 + lines.length * 4;

  autoTable(doc, {
    head: [report.headers],
    body: report.rows.map((row) => row.map(pdfCell)),
    foot: [[{ content: 'Total', colSpan: firstQuantity }, ...report.totals.map(pdfCell)]],
    theme: 'grid',
    showHead: 'everyPage',
    showFoot: 'lastPage',
    rowPageBreak: 'avoid',
    startY: headerBottom,
    margin: { top: headerBottom, left: margin, right: margin, bottom: 15 },
    styles: {
      fontSize: 8.5, cellPadding: 2.4, overflow: 'linebreak',
      lineWidth: 0.18, lineColor: [163, 175, 188], textColor: [20, 36, 58],
    },
    headStyles: { fillColor: [31, 58, 86], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [233, 240, 247], textColor: [20, 36, 58], fontStyle: 'bold' },
    didParseCell: ({ cell, column: col }) => {
      if (col.index >= firstQuantity) cell.styles.halign = 'right';
    },
    willDrawPage: () => {
      doc.setFillColor(31, 58, 86).rect(margin, 10, width - margin * 2, 11, 'F');
      doc.setTextColor(255).setFont('helvetica', 'bold').setFontSize(14).text(report.title, margin + 4, 17);
      doc.setTextColor(20, 36, 58).setFont('helvetica', 'normal').setFontSize(9);
      lines.forEach((line, index) => doc.text(line, margin, 26 + index * 4));
    },
  });
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setDrawColor(163, 175, 188).setLineWidth(0.18).line(margin, height - 11, width - margin, height - 11);
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(58, 74, 91);
    doc.text(report.socNumber + ' | ' + report.itemCode, margin, height - 6);
    doc.text('Page ' + page + ' of ' + pages, width - margin, height - 6, { align: 'right' });
  }
  doc.save(filename(report) + '.pdf');
}
