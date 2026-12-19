import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { getCompanyName } from './companyProfile';
import { printHtmlContent } from './printTemplates';
import {
  displayMeters, formatOldReturnedSplit, meterSuffix, consumptionCells, consumptionHeaders, formatSin, issueCost, joinPurposeRemarks,
  sinTimestamp, summarizeIssues, type StoreIssueExportRow,
} from './storeIssueExport';

interface ReportOptions {
  filterSummary: string;
  consumption: boolean;
}

const signatures = ['Prepared By', 'Store Incharge', 'Approved By'];

function report(rows: StoreIssueExportRow[], { filterSummary, consumption }: ReportOptions) {
  const t = summarizeIssues(rows);
  const title = consumption ? 'Item & Chemical Consumption' : 'Store Issue Notes Register';
  const costs = Object.entries(t.groups).map(([label, cost]) => label + ' PKR ' + formatSin(cost));
  const meta = [filterSummary, 'Totals cover posted vouchers only', ...costs,
    t.linerMeters == null ? '' : 'PE Liner equivalent: ' + formatSin(displayMeters(t.linerMeters)) + ' M',
    t.unpriced ? `${t.unpriced} lines without cost excluded from PKR totals` : ''].filter(Boolean).join(' · ');
  const header = consumption ? consumptionHeaders :
    ['SIN / Date / Status', 'Source Store', 'Destination / Machine', 'Issued Items', 'Personnel', 'Purpose / Remarks', 'Cost (PKR)'];
  const body = consumption ? t.items.map(item => consumptionCells(item).map(v => typeof v === 'number' ? formatSin(v) : v))
    : rows.map(r => {
      const items = (r.lines ?? []).map(l => {
        const split = formatOldReturnedSplit({ lines: [l] }, formatSin);
        const returned = split === '—' ? '' : ` · ${split}`;
        const stock = l.remainingStock == null ? '' : meterSuffix(l.remainingStock, l.uomCode, l.weightPerMeter, l.gramsPerMeter);
        const available = stock ? ` · Stock: ${formatSin(l.remainingStock!)} KG${stock}` : '';
        return `• ${l.itemCode || ''} ${l.itemName || ''} — ${formatSin(l.quantity ?? 0)} ${l.uomCode || ''}${meterSuffix(l.quantity ?? 0, l.uomCode, l.weightPerMeter, l.gramsPerMeter)}${returned}${available}`;
      });
      return [
        [r.issueNumber, r.issueDate, r.status].join('\n'), r.storeName || '—',
        [r.sectionName, r.departmentName, r.machineAllocation].filter(Boolean).join('\n'),
        items.join('\n') || '—',
        [r.operatorName && 'Operator: ' + r.operatorName, r.shiftInchargeName && 'Shift: ' + r.shiftInchargeName,
          r.storeInchargeName && 'Store: ' + r.storeInchargeName].filter(Boolean).join('\n'),
        joinPurposeRemarks(r.purpose, r.remarks),
        r.status === 'POSTED' ? formatSin((r.lines ?? []).reduce((sum, l) => sum + (issueCost(l) ?? 0), 0)) : '—',
      ];
    });
  const totals = consumption
    ? ['Posted totals', '', '', t.issued, t.meters == null ? '—' : formatSin(displayMeters(t.meters)), t.holding, t.scrap, formatSin(t.cost), formatSin(t.posted), '', '']
    : ['Posted totals', `${t.posted} vouchers`, `${t.lines} lines`, t.issued, 'Holding: ' + t.holding, 'Scrap: ' + t.scrap, formatSin(t.cost)];
  const widths = consumption ? [10, 17, 5, 9, 9, 8, 8, 10, 6, 9, 9] : [13, 11, 15, 27, 13, 11, 10];
  return { title, meta, header, body, totals, widths, timestamp: sinTimestamp() };
}

export function printStoreIssues(rows: StoreIssueExportRow[], options: ReportOptions) {
  const { title, meta, header, body, totals, widths, timestamp } = report(rows, options);
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const cells = (values: string[]) => values.map(v => `<td>${esc(v)}</td>`).join('');
  printHtmlContent(title, `<style>
    @page { size: A4 landscape; margin: 10mm; }
    .pwi-print-container { max-width: none; font-variant-numeric: tabular-nums; }
    .sin-table { border-collapse: collapse; table-layout: fixed; width: 100%; font-size: 10px; }
    .sin-table td, .sin-table th { border: 1px solid currentColor; padding: 5px; white-space: pre-line; overflow-wrap: anywhere; vertical-align: top; text-align: left; }
    .sin-table td:nth-child(n+${options.consumption ? 4 : 7}) { text-align: right; }
    .sin-table tr, .sin-signatures { break-inside: avoid; }
    .sin-signatures { display: flex; justify-content: space-between; padding-top: 44px; }
    .sin-signatures b { border-top: 1px solid currentColor; width: 25%; text-align: center; padding-top: 6px; }
    </style>
    <strong>${esc(getCompanyName())}</strong><span style="float:right">${timestamp}</span>
    <h2>${esc(title)}</h2><p>${esc(meta)}</p>
    <table class="sin-table"><colgroup>${widths.map(w => `<col style="width:${w}%">`).join('')}</colgroup>
    <thead><tr>${header.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${body.map(row => `<tr>${cells(row)}</tr>`).join('')}
    <tr style="font-weight:700">${cells(totals)}</tr></tbody></table>
    <div class="sin-signatures">${signatures.map(label => `<b>${label}</b>`).join('')}</div>`);
}

export function exportStoreIssuesPdf(rows: StoreIssueExportRow[], options: ReportOptions) {
  const { title, meta, header, body, totals, widths, timestamp } = report(rows, options);
  const doc = new jsPDF({ orientation: 'landscape', format: 'a4', unit: 'pt' });
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const inner = width - 56;
  doc.setFontSize(14).setFont('helvetica', 'bold').text(getCompanyName(), 28, 30);
  doc.setFontSize(11).text(title, 28, 47);
  doc.setFontSize(9).setFont('helvetica', 'normal').text(timestamp, width - 28, 30, { align: 'right' });
  const filters = doc.splitTextToSize(meta, inner);
  doc.text(filters, 28, 63);
  autoTable(doc, {
    startY: 68 + filters.length * 11, margin: { left: 28, right: 28, top: 28, bottom: 34 },
    head: [header], body, foot: [totals], showFoot: 'lastPage', rowPageBreak: 'avoid',
    theme: 'grid', styles: { fontSize: 8, cellPadding: 5, overflow: 'linebreak' },
    headStyles: { fontStyle: 'bold', fillColor: 45, textColor: 255 },
    footStyles: { fontStyle: 'bold', fillColor: 235, textColor: 0 },
    columnStyles: Object.fromEntries(widths.map((w, i) => [i, {
      cellWidth: inner * w / 100, halign: i >= (options.consumption ? 3 : 6) ? 'right' : 'left',
    }])),
  });
  const end = (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  if (end + 85 > height) doc.addPage('a4', 'landscape');
  doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(0).setDrawColor(0);
  signatures.forEach((label, i) => {
    const x = 28 + inner * (i + 0.5) / 3;
    doc.line(x - 86, height - 48, x + 86, height - 48);
    doc.text(label, x, height - 35, { align: 'center' });
  });
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page).setFont('helvetica', 'normal').setFontSize(8);
    doc.text(title + ' · ' + timestamp, 28, height - 14);
    doc.text(`Page ${page} of ${pages}`, width - 28, height - 14, { align: 'right' });
  }
  doc.save(`Store_Issues_${timestamp.replace(/[^a-z0-9]+/gi, '_')}.pdf`);
}
