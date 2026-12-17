/* ─────────────────────────────────────────────────────────────────────────────
 * salesAnalyticsExport.ts — Excel (.xlsx), executive PDF and clean Print View
 * for whichever Sales Intelligence & Analytics tab is active.
 * Every export carries the same executive header: company, tab title,
 * division, period and a generated timestamp in Pakistan Standard Time.
 * ──────────────────────────────────────────────────────────────────────────── */

import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { getCompanyName } from '../../utils/companyProfile';
import { buildZipUint8Array } from '../../utils/openingStockSpreadsheet';
import { triggerDownloadBlob } from '../../utils/storeIssueExport';
import { formatNumber } from '../../utils/numberFormat';
import { packUnitFor } from './salesAnalyticsUi';

export type ReportCell = string | number | null | undefined;

/** `qty`: quantity (0–2 decimals); `money`: PKR (2 decimals); `int`: counts; `pct`: percentage. */
export type ReportFormat = 'text' | 'qty' | 'money' | 'int' | 'pct';

export interface ReportColumn {
  title: string;
  format?: ReportFormat;
  /**
   * Total row: `sum` adds the column; `unit` adds it per row unit (never mixes
   * GRS with M); anything else leaves the total cell empty.
   */
  total?: 'sum' | 'unit';
  /** For `total: 'unit'`: index of the column holding each row's unit (else `rowUnits`). */
  unitColumn?: number;
}

export interface ReportSection {
  title?: string;
  columns: ReportColumn[];
  rows: ReportCell[][];
  /** Unit of each row, used by `total: 'unit'` columns. */
  rowUnits?: string[];
  /** Hide the bold total row. */
  noTotals?: boolean;
}

export interface SalesAnalyticsReport {
  /** Active tab title, e.g. "Order Fulfillment". */
  tabTitle: string;
  division: string;
  period: string;
  sections: ReportSection[];
  /** Optional one-line summary under the header (KPIs). */
  summary?: string[];
}

const PKT = 'Asia/Karachi';

export const formatPktDateTime = (d: Date = new Date()): string =>
  `${d.toLocaleString('en-GB', {
    timeZone: PKT,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })} PKT`;

const pktFileStamp = (d: Date) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: PKT,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  return `${get('year')}${get('month')}${get('day')}_${get('hour')}${get('minute')}`;
};

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const isNumericFormat = (f?: ReportFormat) => f === 'qty' || f === 'money' || f === 'int' || f === 'pct';

/** Display text of one cell: numbers right-aligned with at most 2 decimals. */
export const displayCell = (value: ReportCell, format?: ReportFormat): string => {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value !== 'number') return String(value);
  if (format === 'money') return formatNumber(value, 2);
  if (format === 'int') return formatNumber(Math.round(value), 0);
  if (format === 'pct') return `${formatNumber(round2(value), Number.isInteger(round2(value)) ? 0 : 2)}%`;
  const r = round2(value);
  return formatNumber(r, Number.isInteger(r) ? 0 : 2);
};

/** Bold total row of a section ("Total" in the first text column). */
export const sectionTotals = (section: ReportSection): ReportCell[] => {
  const cells: ReportCell[] = section.columns.map((col, i) => {
    if (col.total === 'sum') return round2(section.rows.reduce((s, r) => s + (Number(r[i]) || 0), 0));
    if (col.total === 'unit') {
      const byUnit = new Map<string, number>();
      section.rows.forEach((r, idx) => {
        const unit = String((col.unitColumn !== undefined ? r[col.unitColumn] : section.rowUnits?.[idx]) ?? '');
        byUnit.set(unit, (byUnit.get(unit) || 0) + (Number(r[i]) || 0));
      });
      if (byUnit.size <= 1) return round2(Array.from(byUnit.values())[0] || 0);
      return Array.from(byUnit.entries())
        .map(([u, n]) => `${displayCell(n, col.format)}${u ? ` ${u}` : ''}`)
        .join(' · ');
    }
    return '';
  });
  const labelAt = section.columns.findIndex((c) => !isNumericFormat(c.format) && !c.total);
  cells[labelAt >= 0 ? labelAt : 0] = `Total (${section.rows.length} ${section.rows.length === 1 ? 'row' : 'rows'})`;
  return cells;
};

const reportMeta = (report: SalesAnalyticsReport, now: Date): string[] => [
  `Division: ${report.division}`,
  `Period: ${report.period}`,
  `Generated: ${formatPktDateTime(now)}`,
];

const fileBase = (report: SalesAnalyticsReport, now: Date) =>
  `Sales_Analytics_${report.tabTitle.replace(/[^a-z\d]+/gi, '_').replace(/^_|_$/g, '')}_${pktFileStamp(now)}_PKT`;

const hasRows = (report: SalesAnalyticsReport) => report.sections.some((s) => s.rows.length > 0);

// ===================== EXCEL (.xlsx) =====================

const xml = (value: string) =>
  value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const colRef = (index: number): string => {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRelNs = 'http://schemas.openxmlformats.org/package/2006/relationships';

/*
 * Cell styles: 0 normal · 1 title · 2 header · 3 header right · 4 text ·
 * 5 qty (#,##0.##) · 6 int (#,##0) · 7 money (#,##0.00) · 8 bold text ·
 * 9 bold qty · 10 bold int · 11 bold money · 12 meta (grey) · 13 section title · 14 bold right text
 */
const S = { title: 1, head: 2, headRight: 3, text: 4, qty: 5, int: 6, money: 7, bText: 8, bQty: 9, bInt: 10, bMoney: 11, meta: 12, section: 13, bRight: 14 };

const excelStyles = `<styleSheet xmlns="${sheetNs}">
  <numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.##"/><numFmt numFmtId="165" formatCode="#,##0.00"/></numFmts>
  <fonts count="6">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="15"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><sz val="10"/><color rgb="FF64748B"/><name val="Calibri"/></font>
    <font><b/><sz val="12"/><color rgb="FF1E3A8A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left/><right/><top style="thin"><color rgb="FF94A3B8"/></top><bottom style="thin"><color rgb="FF94A3B8"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="15">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="right" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
    <xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="164" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="3" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="165" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const numberStyle = (format: ReportFormat | undefined, value: number, bold: boolean): number => {
  if (format === 'money') return bold ? S.bMoney : S.money;
  if (format === 'int' || Number.isInteger(value)) return bold ? S.bInt : S.int;
  return bold ? S.bQty : S.qty;
};

export function exportSalesAnalyticsExcel(report: SalesAnalyticsReport): boolean {
  if (!hasRows(report)) return false;
  const now = new Date();
  const colCount = Math.max(1, ...report.sections.map((s) => s.columns.length));
  const lastCol = colRef(colCount - 1);
  const widths = Array<number>(colCount).fill(12);
  const rowsXml: string[] = [];
  const merges: string[] = [];
  let r = 0;

  const textCell = (ref: string, text: string, style: number) =>
    `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(text)}</t></is></c>`;
  const pushMerged = (text: string, style: number, height?: number) => {
    r += 1;
    rowsXml.push(`<row r="${r}"${height ? ` ht="${height}" customHeight="1"` : ''}>${textCell(`A${r}`, text, style)}</row>`);
    if (colCount > 1) merges.push(`A${r}:${lastCol}${r}`);
  };
  const pushRow = (cells: ReportCell[], columns: ReportColumn[], bold: boolean) => {
    r += 1;
    const xmlCells = cells
      .map((value, i) => {
        const ref = `${colRef(i)}${r}`;
        const col = columns[i];
        if (typeof value === 'number' && Number.isFinite(value)) {
          const v = round2(value);
          const shown = displayCell(v, col?.format);
          widths[i] = Math.min(48, Math.max(widths[i], shown.length + 3));
          return `<c r="${ref}" s="${numberStyle(col?.format, v, bold)}"><v>${v}</v></c>`;
        }
        const text = displayCell(value, col?.format);
        widths[i] = Math.min(48, Math.max(widths[i], Math.min(text.length, 60) + 2));
        const style = bold ? (isNumericFormat(col?.format) ? S.bRight : S.bText) : S.text;
        return textCell(ref, text, style);
      })
      .join('');
    rowsXml.push(`<row r="${r}">${xmlCells}</row>`);
  };

  pushMerged(getCompanyName().toUpperCase(), S.title, 24);
  pushMerged(`Sales Intelligence & Analytics: ${report.tabTitle}`, S.section, 18);
  reportMeta(report, now).forEach((m) => pushMerged(m, S.meta));
  (report.summary || []).forEach((m) => pushMerged(m, S.meta));

  let freezeAt = 0;
  report.sections.forEach((section, idx) => {
    r += 1; // blank spacer row
    if (section.title) pushMerged(section.title, S.section, 18);
    r += 1;
    rowsXml.push(
      `<row r="${r}" ht="20" customHeight="1">${section.columns
        .map((c, i) => {
          widths[i] = Math.min(48, Math.max(widths[i], c.title.length + 3));
          return textCell(`${colRef(i)}${r}`, c.title, isNumericFormat(c.format) ? S.headRight : S.head);
        })
        .join('')}</row>`,
    );
    if (idx === 0 && report.sections.length === 1) freezeAt = r;
    section.rows.forEach((row) => pushRow(row, section.columns, false));
    if (!section.noTotals && section.rows.length > 0) pushRow(sectionTotals(section), section.columns, true);
  });

  const pane = freezeAt
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${freezeAt}" topLeftCell="A${freezeAt + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
  const sheet = `<worksheet xmlns="${sheetNs}">
    ${pane}
    <cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
    <sheetData>${rowsXml.join('')}</sheetData>
    ${merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}
    <pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
    <pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/>
  </worksheet>`;
  const sheetName = xml(report.tabTitle.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sales Analytics');
  const files = [
    {
      name: '[Content_Types].xml',
      content: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
    </Types>`,
    },
    {
      name: '_rels/.rels',
      content: `<Relationships xmlns="${packageRelNs}"><Relationship Id="rId1" Type="${relNs}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      content: `<workbook xmlns="${sheetNs}" xmlns:r="${relNs}"><bookViews><workbookView/></bookViews><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: `<Relationships xmlns="${packageRelNs}"><Relationship Id="rId1" Type="${relNs}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relNs}/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/worksheets/sheet1.xml', content: sheet },
    { name: 'xl/styles.xml', content: excelStyles },
  ];
  const bytes = buildZipUint8Array(
    files.map(({ name, content }) => ({ name, content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + content })),
  );
  triggerDownloadBlob(
    new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `${fileBase(report, now)}.xlsx`,
  );
  return true;
}

// ===================== EXECUTIVE PDF =====================

export function exportSalesAnalyticsPdf(report: SalesAnalyticsReport): boolean {
  if (!hasRows(report)) return false;
  const now = new Date();
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(getCompanyName().toUpperCase(), 40, 36);
  doc.setFontSize(11);
  doc.setTextColor(30, 58, 138);
  doc.text(`Sales Intelligence & Analytics: ${report.tabTitle}`, 40, 53);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(`Division: ${report.division}   |   Period: ${report.period}`, 40, 68);
  doc.text(`Generated: ${formatPktDateTime(now)}`, pageWidth - 40, 36, { align: 'right' });
  let y = 80;
  (report.summary || []).forEach((line) => {
    const wrapped = doc.splitTextToSize(line, pageWidth - 80) as string[];
    doc.text(wrapped, 40, y);
    y += wrapped.length * 11;
  });
  doc.setDrawColor(203, 213, 225);
  doc.line(40, y - 4, pageWidth - 40, y - 4);
  y += 6;

  report.sections.forEach((section) => {
    if (section.title) {
      if (y > pageHeight - 80) {
        doc.addPage();
        y = 40;
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(30, 58, 138);
      doc.text(section.title, 40, y + 4);
      y += 12;
    }
    const columnStyles: Record<number, { halign: 'right' }> = {};
    section.columns.forEach((c, i) => {
      if (isNumericFormat(c.format)) columnStyles[i] = { halign: 'right' };
    });
    const foot = !section.noTotals && section.rows.length > 0 ? [sectionTotals(section).map((v, i) => displayCell(v, section.columns[i]?.format))] : undefined;
    autoTable(doc, {
      startY: y,
      head: [section.columns.map((c) => c.title)],
      body: section.rows.length > 0 ? section.rows.map((row) => row.map((v, i) => displayCell(v, section.columns[i]?.format))) : [[{ content: 'No records', colSpan: Math.max(1, section.columns.length) }]],
      foot,
      showFoot: 'lastPage',
      theme: 'grid',
      styles: { font: 'helvetica', fontSize: 7.5, cellPadding: 3, valign: 'top', overflow: 'linebreak', textColor: [30, 41, 59], lineColor: [226, 232, 240] },
      headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold', fontSize: 8 },
      footStyles: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles,
      didParseCell: (data) => {
        if ((data.section === 'head' || data.section === 'foot') && isNumericFormat(section.columns[data.column.index]?.format)) {
          data.cell.styles.halign = 'right';
        }
      },
      margin: { left: 40, right: 40, bottom: 36 },
      didDrawPage: () => {
        const page = doc.getCurrentPageInfo().pageNumber;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(148, 163, 184);
        doc.text(`${getCompanyName()} · ${report.tabTitle} · Generated ${formatPktDateTime(now)}`, 40, pageHeight - 18);
        doc.text(`Page ${page}`, pageWidth - 40, pageHeight - 18, { align: 'right' });
      },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || y) + 22;
  });

  doc.save(`${fileBase(report, now)}.pdf`);
  return true;
}

// ===================== CLEAN PRINT VIEW =====================

const html = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Standalone print document: no sidebar, no buttons, no browser app chrome. */
export const buildSalesAnalyticsPrintHtml = (report: SalesAnalyticsReport, now: Date = new Date()): string => {
  const sections = report.sections
    .map((section) => {
      const head = section.columns
        .map((c) => `<th class="${isNumericFormat(c.format) ? 'num' : ''}">${html(c.title)}</th>`)
        .join('');
      const body =
        section.rows.length > 0
          ? section.rows
              .map(
                (row) =>
                  `<tr>${row
                    .map((v, i) => `<td class="${isNumericFormat(section.columns[i]?.format) ? 'num' : ''}">${html(displayCell(v, section.columns[i]?.format))}</td>`)
                    .join('')}</tr>`,
              )
              .join('')
          : `<tr><td colspan="${Math.max(1, section.columns.length)}" class="empty">No records</td></tr>`;
      const foot =
        !section.noTotals && section.rows.length > 0
          ? `<tfoot><tr>${sectionTotals(section)
              .map((v, i) => `<td class="${isNumericFormat(section.columns[i]?.format) ? 'num' : ''}">${html(displayCell(v, section.columns[i]?.format))}</td>`)
              .join('')}</tr></tfoot>`
          : '';
      return `${section.title ? `<h2>${html(section.title)}</h2>` : ''}<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table>`;
    })
    .join('');
  const summary = (report.summary || []).map((s) => `<div class="summary">${html(s)}</div>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/>
<title>${html(`${report.tabTitle} - Sales Intelligence & Analytics`)}</title>
<style>
  @page { size: A4 landscape; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Segoe UI', Arial, sans-serif; color: #0f172a; margin: 0; padding: 16px; font-size: 10.5px; }
  header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #1e3a8a; padding-bottom: 8px; margin-bottom: 10px; }
  .company { font-size: 17px; font-weight: 800; letter-spacing: 0.3px; }
  .tab { font-size: 13px; font-weight: 700; color: #1e3a8a; margin-top: 2px; }
  .meta { color: #475569; margin-top: 4px; }
  .stamp { text-align: right; color: #475569; white-space: nowrap; }
  .summary { color: #334155; margin: 2px 0; }
  h2 { font-size: 12px; color: #1e3a8a; margin: 14px 0 6px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  thead { display: table-header-group; }
  tfoot { display: table-row-group; }
  tr { page-break-inside: avoid; }
  th { background: #1e3a8a; color: #fff; text-align: left; padding: 5px 6px; font-weight: 700; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  td { padding: 4px 6px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
  tbody tr:nth-child(even) td { background: #f8fafc; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  tfoot td { font-weight: 800; background: #e2e8f0; border-top: 1.5px solid #94a3b8; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .empty { text-align: center; color: #94a3b8; padding: 12px; }
  footer { margin-top: 12px; color: #94a3b8; font-size: 9px; text-align: right; }
</style></head><body>
<header>
  <div>
    <div class="company">${html(getCompanyName().toUpperCase())}</div>
    <div class="tab">Sales Intelligence &amp; Analytics: ${html(report.tabTitle)}</div>
    <div class="meta">Division: ${html(report.division)} &nbsp;|&nbsp; Period: ${html(report.period)}</div>
  </div>
  <div class="stamp">Generated<br/><strong>${html(formatPktDateTime(now))}</strong></div>
</header>
${summary}
${sections}
<footer>${html(getCompanyName())} · ${html(report.tabTitle)} · Generated ${html(formatPktDateTime(now))}</footer>
</body></html>`;
};

/** Print the report from a hidden frame, so only the report (no app layout) prints. */
export function printSalesAnalyticsReport(report: SalesAnalyticsReport): boolean {
  if (!hasRows(report)) return false;
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.position = 'fixed';
  frame.style.right = '0';
  frame.style.bottom = '0';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  document.body.appendChild(frame);
  const win = frame.contentWindow;
  const doc = win?.document;
  if (!win || !doc) {
    frame.remove();
    return false;
  }
  doc.open();
  doc.write(buildSalesAnalyticsPrintHtml(report));
  doc.close();
  const cleanup = () => window.setTimeout(() => frame.remove(), 500);
  win.addEventListener('afterprint', cleanup);
  window.setTimeout(() => {
    win.focus();
    win.print();
    // Browsers without afterprint in frames: remove after a minute.
    window.setTimeout(() => frame.isConnected && frame.remove(), 60000);
  }, 250);
  return true;
}

// ===================== FGR AVAILABLE WHATSAPP (division-aware packages) =====================

interface FgrPackRow {
  uom?: string;
  __unit?: string;
  __divisionName?: string;
  readyCartons?: number;
  readyQty?: number;
}

/**
 * The FGR Available WhatsApp builder writes every package count as CTN. For
 * Control Cable lines (metres) the package is a coil, so item lines become
 * "12 Coils / 3,000 M" and the totals line "Total Coils" (or a per-unit split
 * like "61 CTN · 12 Coils" in All Divisions). Spoke lines keep CTN.
 */
export function applyFgrWhatsAppPackUnits(text: string, rows: FgrPackRow[]): string {
  const live = rows.filter((r) => Math.round(Number(r.readyQty) || 0) > 0);
  const packOf = (r: FgrPackRow) => packUnitFor(r.uom || r.__unit || 'GRS', r.__divisionName);
  const byPack = new Map<string, number>();
  live.forEach((r) => byPack.set(packOf(r), (byPack.get(packOf(r)) || 0) + (Number(r.readyCartons) || 0)));
  if (!Array.from(byPack.keys()).some((p) => p !== 'CTN')) return text;

  // Item lines: "• 12 CTN / 3,000 M" -> "• 12 Coils / 3,000 M" (metre lines only).
  let out = text.replace(/(\d[\d,.]*) CTN \/ ([\d,.]+ M)(?![A-Za-z])/g, '$1 Coils / $2');

  // Totals line: the builder prints the all-row sum followed by " CTN".
  const allCartons = live.reduce((s, r) => s + (Number(r.readyCartons) || 0), 0);
  const builderTotal = `${formatNumber(allCartons, 0)} CTN`;
  const packTotal =
    Array.from(byPack.entries())
      .filter(([, n]) => Math.round(n) !== 0)
      .map(([p, n]) => `${formatNumber(n, 0)} ${p}`)
      .join(' · ') || `0 ${Array.from(byPack.keys())[0]}`;
  const onlyCoils = byPack.size === 1 && byPack.has('Coils');
  out = out
    .split('\n')
    .map((line) => {
      if (!/total cartons/i.test(line) || !line.includes(builderTotal)) return line;
      const replaced = line.replace(builderTotal, packTotal);
      return onlyCoils ? replaced.replace(/Total Cartons/i, 'Total Coils') : replaced.replace(/Total Cartons/i, 'Total Packages');
    })
    .join('\n');
  return out;
}

// ===================== RECORD ROWS → SECTION =====================

/**
 * Build a section from flat export records (header → value). Numeric columns
 * become right-aligned quantities, "(PKR)" columns money; quantity totals are
 * split by the `unitKey` column so units are never added together.
 */
export function sectionFromRecords(
  records: Array<Record<string, string | number>>,
  opts: { title?: string; unitKey?: string; noTotalKeys?: string[] } = {},
): ReportSection {
  const keys = records.length > 0 ? Object.keys(records[0]) : [];
  const columns: ReportColumn[] = keys.map((k) => {
    const numeric = records.some((r) => typeof r[k] === 'number');
    if (!numeric) return { title: k };
    const money = /PKR|amount|value/i.test(k);
    const noTotal = opts.noTotalKeys?.includes(k);
    return { title: k, format: money ? 'money' : 'qty', total: noTotal ? undefined : money ? 'sum' : 'unit' };
  });
  return {
    title: opts.title,
    columns,
    rows: records.map((r) => keys.map((k) => r[k])),
    rowUnits: opts.unitKey ? records.map((r) => String(r[opts.unitKey as string] ?? '')) : undefined,
  };
}
