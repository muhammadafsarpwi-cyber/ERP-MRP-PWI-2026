/* ─────────────────────────────────────────────────────────────────────────────
 * salesMarketingExport.ts — Excel, PDF and Print View of the active Sales &
 * Marketing Dashboard summary. Every export is stamped in Pakistan Standard
 * Time (PKT).
 * ──────────────────────────────────────────────────────────────────────────── */

import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { formatQuantity } from './salesPackaging';
import { coverage, itemLabel, fgNote, rankItems, volume, type Ranking } from './fgReadiness';
import { getCompanyName } from '../../utils/companyProfile';
import { buildZipUint8Array } from '../../utils/openingStockSpreadsheet';
import { triggerDownloadBlob } from '../../utils/storeIssueExport';
import {
  DIVISION_OPTIONS,
  divisionsOf,
  formatDivisionQty,
  formatPct,
  formatTickerQty,
  type DashboardSummary,
} from './salesMarketingData';

const TITLE = 'Sales & Marketing Dashboard';
const PKT = 'Asia/Karachi';

type Cell = string | number;

interface Section {
  title: string;
  head: string[];
  rows: Cell[][];
}

export const formatPkt = (d: Date = new Date()): string =>
  `${d.toLocaleString('en-GB', {
    timeZone: PKT,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })} PKT`;

const fileStamp = (d: Date) => {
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

const money = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const moneyText = (n: number) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const cellText = (c: Cell) => (typeof c === 'number' ? moneyText(c) : c);

export interface ExportContext {
  ranking: Ranking;
  summary: DashboardSummary;
  customerLabel: string;
}

const metaLines = ({ summary, customerLabel }: ExportContext, now: Date): string[] => [
  `Division: ${DIVISION_OPTIONS.find((d) => d.value === summary.divisionKey)?.label || 'All Divisions'}`,
  `Period: ${summary.period.label} (previous: ${summary.period.prevStart} to ${summary.period.prevEnd})`,
  `Customer: ${customerLabel}`,
  `Generated: ${formatPkt(now)}`,
  fgNote,
];

const buildSections = ({ summary, ranking }: ExportContext): Section[] => [
  {
    title: 'Executive KPIs',
    head: ['Metric', 'Value', 'Detail'],
    rows: [
      ['Total Order Demand (PKR)', money(summary.orderValue), `${formatDivisionQty(summary.orderQty, summary.divisionKey)} · ${summary.orderCount} orders`],
      ['Previous Period Demand (PKR)', money(summary.previousOrderValue), summary.orderGrowthPct === null ? '—' : `${formatPct(summary.orderGrowthPct)} change`],
      ['Verified Dispatched (PKR)', money(summary.dispatchedValue), `${formatDivisionQty(summary.dispatchedQty, summary.divisionKey)} · ${summary.deliveryCount} posted deliveries`],
      ['Order Quantity', formatDivisionQty(summary.orderQty, summary.divisionKey), 'Orders placed in the period'],
      ['Verified Dispatched Quantity', formatDivisionQty(summary.dispatchedQty, summary.divisionKey), 'Posted delivery notes in the period'],
      [
        'Remaining Order Balance',
        formatDivisionQty(summary.balanceQty, summary.divisionKey),
        `${summary.pendingOrderCount} of ${summary.orderCount} orders with balance pending`,
      ],
      ['Order Fulfillment Rate', formatPct(summary.fulfillmentPct), 'Dispatched PKR / Ordered PKR'],
      ['Invoiced (PKR)', money(summary.invoicedValue), ''],
      ['Paid (PKR)', money(summary.paidValue), ''],
      ['Payment Collection', formatPct(summary.collectionPct), 'Paid PKR / Invoiced PKR'],
      ['Overdue Balance (PKR)', money(summary.overdueBalance), `${summary.overdueCount} invoices past due date`],
      ['Division Share: Spoke', formatPct(summary.divisionShare.SPI), 'Share of order demand'],
      ['Division Share: Control Cable', formatPct(summary.divisionShare.CCD), 'Share of order demand'],
    ],
  },
  ...divisionsOf(summary.divisionKey).map((division): Section => ({
    title: `Top Selling Items & FG Readiness - ${division === 'CCD' ? 'Control Cable' : 'Spoke'} - Top 8 by ${ranking === 'ordered' ? 'Ordered' : 'Dispatched'} Qty`,
    head: ['Rank', 'Item Code', 'Item / Size', 'Ordered', 'Dispatched', 'Pending Balance', 'Live Ready FG', 'FG Coverage'],
    rows: rankItems(summary.sellingItems, division, ranking).map((item, index) => {
      const pct = coverage(item);
      return [index + 1, itemLabel(item), item.name, volume(item, item.ordered), volume(item, item.dispatched),
        volume(item, item.pending), volume(item, item.stock), pct === null ? (item.pending ? 'Unavailable' : 'No balance') : `${pct}%`];
    }),
  })),
  {
    title: 'Customer & Sales Order (SOC) Balance Status',
    head: ['Sales Order (SOC)', 'Order Date', 'Customer', 'Ordered Qty', 'Dispatched Qty', 'Remaining Balance Qty', 'FG Readiness', 'Status'],
    rows: summary.orderBalances.map((o) => {
      return [
        o.number || '—',
        o.date,
        o.customerName,
        formatQuantity(o.orderedQty, o.division, o.orderedPacks),
        formatQuantity(o.dispatchedQty, o.division, o.dispatchedPacks),
        formatQuantity(o.balanceQty, o.division, o.balancePacks),
        o.readiness,
        o.completed ? 'Completed' : 'Balance Pending',
      ];
    }),
  },
  {
    title: 'Order Pipeline',
    head: ['Stage', 'Orders', 'Value (PKR)', 'Top Customers'],
    rows: summary.pipeline.map((s) => [s.title, String(s.count), money(s.value), s.customers.map((c) => c.name).join(', ') || '—']),
  },
  {
    title: 'Top Customers',
    head: ['Rank', 'Customer', 'Dispatched (PKR)', 'Dispatched Qty', 'Invoiced (PKR)', 'Payment Status'],
    rows: [...summary.customers]
      .sort((a, b) => b.dispatchedValue - a.dispatchedValue || b.invoicedValue - a.invoicedValue)
      .slice(0, 25)
      .map((c, i) => [`#${i + 1}`, c.name, money(c.dispatchedValue), formatTickerQty(c.dispatchedQty, summary.divisionKey), money(c.invoicedValue), c.paymentStatus]),
  },
  {
    title: 'Daily Order Demand and Verified Dispatches',
    head: ['Date', 'Ordered', 'Previous Period', 'Dispatched'],
    rows: summary.days.map(d => [d.date, formatDivisionQty(d.currentQty, summary.divisionKey),
      formatDivisionQty(d.previousQty, summary.divisionKey), formatDivisionQty(d.dispatchedQty, summary.divisionKey)]),
  },
  {
    title: 'This Period vs. Previous Period (Daily Order Demand, PKR)',
    head: ['Day', 'Date', 'Current Period', 'Previous Period', 'Dispatched'],
    rows: summary.days.map((d) => [String(d.dayIndex), `${d.label}${d.offDay ? ` (${d.offDay})` : ''}`, money(d.current), money(d.previous), money(d.dispatched)]),
  },
];

const fileBase = (ctx: ExportContext, now: Date) =>
  `Sales_Marketing_Dashboard_${ctx.summary.divisionKey}_${fileStamp(now)}`;

// ===================== EXCEL =====================

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colRef = (i: number): string => {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

export function exportDashboardExcel(ctx: ExportContext): void {
  const now = new Date();
  const rows: string[] = [];
  let r = 0;
  const widths: number[] = [];
  const push = (cells: Cell[], style = 0) => {
    r += 1;
    const xmlCells = cells
      .map((c, i) => {
        if (cells.length > 1) widths[i] = Math.max(widths[i] ?? 12, String(c).length + 3);
        const ref = `${colRef(i)}${r}`;
        if (typeof c === 'number') return `<c r="${ref}" s="${style === 1 ? 1 : 2}"><v>${c}</v></c>`;
        return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(c)}</t></is></c>`;
      })
      .join('');
    rows.push(`<row r="${r}">${xmlCells}</row>`);
  };
  push([getCompanyName().toUpperCase()], 1);
  push([TITLE], 1);
  metaLines(ctx, now).forEach((m) => push([m]));
  buildSections(ctx).forEach((s) => {
    r += 1;
    push([s.title], 1);
    push(s.head, 1);
    s.rows.forEach((row) => push(row));
  });
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkgRel = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const styles = `<styleSheet xmlns="${ns}"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" applyFont="1"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`;
  const sheet = `<worksheet xmlns="${ns}"><cols>${widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('')}</cols><sheetData>${rows.join('')}</sheetData></worksheet>`;
  const files = [
    {
      name: '[Content_Types].xml',
      content: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    },
    { name: '_rels/.rels', content: `<Relationships xmlns="${pkgRel}"><Relationship Id="rId1" Type="${relNs}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    {
      name: 'xl/workbook.xml',
      content: `<workbook xmlns="${ns}" xmlns:r="${relNs}"><sheets><sheet name="Dashboard" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: `<Relationships xmlns="${pkgRel}"><Relationship Id="rId1" Type="${relNs}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relNs}/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/worksheets/sheet1.xml', content: sheet },
    { name: 'xl/styles.xml', content: styles },
  ];
  const bytes = buildZipUint8Array(
    files.map(({ name, content }) => ({ name, content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + content })),
  );
  triggerDownloadBlob(
    new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `${fileBase(ctx, now)}.xlsx`,
  );
}

// ===================== PDF =====================

export function exportDashboardPdf(ctx: ExportContext): void {
  const now = new Date();
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(getCompanyName().toUpperCase(), 40, 36);
  doc.setFontSize(12);
  doc.text(TITLE, 40, 54);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  metaLines(ctx, now).forEach((m, i) => doc.text(m, 40, 70 + i * 12));
  let y = 70 + metaLines(ctx, now).length * 12 + 10;
  buildSections(ctx).forEach((s) => {
    autoTable(doc, {
      startY: y,
      head: [[{ content: s.title, colSpan: s.head.length, styles: { halign: 'left', fontSize: 10 } }], s.head],
      body: s.rows.map((row) => row.map(cellText)),
      theme: 'grid',
      styles: { fontSize: 8, cellPadding: 3 },
      headStyles: { fillColor: [38, 38, 38], textColor: 255 },
      margin: { left: 40, right: 40 },
    });
    y = ((doc as any).lastAutoTable?.finalY || y) + 16;
  });
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p += 1) {
    doc.setPage(p);
    doc.setFontSize(8);
    doc.text(`Generated ${formatPkt(now)} · Page ${p} of ${pages}`, pageWidth - 40, doc.internal.pageSize.getHeight() - 20, { align: 'right' });
  }
  doc.save(`${fileBase(ctx, now)}.pdf`);
}

// ===================== PRINT VIEW =====================

const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function printDashboard(ctx: ExportContext): void {
  const now = new Date();
  const body = buildSections(ctx)
    .map(
      (s) => `<h2>${html(s.title)}</h2><table><thead><tr>${s.head.map((h) => `<th>${html(h)}</th>`).join('')}</tr></thead><tbody>${s.rows
        .map((row) => `<tr>${row.map((c) => `<td class="${typeof c === 'number' ? 'n' : ''}">${html(cellText(c))}</td>`).join('')}</tr>`)
        .join('')}</tbody></table>`,
    )
    .join('');
  const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${html(TITLE)}</title><style>
    body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:24px;font-size:11px}
    h1{font-size:16px;margin:0}h1+div{font-size:13px;font-weight:bold;margin:2px 0 8px}
    .meta{color:#444;margin-bottom:2px}h2{font-size:12px;margin:16px 0 6px}
    table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{border:1px solid #bbb;padding:4px 6px;text-align:left}
    th{background:#262626;color:#fff}td.n{text-align:right;font-variant-numeric:tabular-nums}
    @page{size:A4 landscape;margin:12mm}</style></head><body>
    <h1>${html(getCompanyName().toUpperCase())}</h1><div>${html(TITLE)}</div>
    ${metaLines(ctx, now).map((m) => `<div class="meta">${html(m)}</div>`).join('')}${body}</body></html>`;
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.appendChild(frame);
  const win = frame.contentWindow;
  if (!win) {
    frame.remove();
    return;
  }
  win.document.open();
  win.document.write(doc);
  win.document.close();
  setTimeout(() => {
    win.focus();
    win.print();
    setTimeout(() => frame.remove(), 1000);
  }, 250);
}
