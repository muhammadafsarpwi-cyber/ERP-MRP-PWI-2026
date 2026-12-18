/* ─────────────────────────────────────────────────────────────────────────────
 * storeIssuesPdf.ts — Executive PDF export of the filtered Store Issue Notes (SIN) list.
 * All timestamps are printed in Pakistan Standard Time (Asia/Karachi).
 * ──────────────────────────────────────────────────────────────────────────── */

import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { getCompanyName } from '../../utils/companyProfile';
import type { StoreIssueExportRow } from '../../utils/storeIssueExport';
import { formatOldReturnedSplit, joinPurposeRemarks } from '../../utils/storeIssueExport';

const PKT = 'Asia/Karachi';

const formatPktDateTime = (d: Date) =>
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

const formatIssueDate = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

const fmtQty = (n?: number) => Number(Number(n || 0).toFixed(3)).toLocaleString('en-US');

const toTitle = (s?: string) =>
  String(s || '')
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

export interface StoreIssuesPdfOptions {
  /** Human-readable summary of the active filters, e.g. "Posted · This Month · Main Store". */
  filterSummary?: string;
}

export function exportStoreIssuesPdf(rows: StoreIssueExportRow[], options: StoreIssuesPdfOptions = {}): void {
  const now = new Date();
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(getCompanyName().toUpperCase(), 40, 36);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(100, 116, 139);
  doc.text('Store Issue Notes (SIN) Register', 40, 52);
  if (options.filterSummary) doc.text(`Filters: ${options.filterSummary}`, 40, 66);

  const totalLines = rows.reduce((acc, r) => acc + (r.lines?.length || 0), 0);
  doc.setFontSize(9);
  doc.text(`Generated: ${formatPktDateTime(now)}`, pageWidth - 40, 36, { align: 'right' });
  doc.text(`Notes: ${rows.length}  ·  Line Items: ${totalLines}`, pageWidth - 40, 52, { align: 'right' });

  const body = rows.map((r) => {
    const items = (r.lines || [])
      .map((ln) => `[${ln.itemCode || '-'}] ${ln.itemName || ''} — ${fmtQty(ln.quantity)}${ln.uomCode ? ` ${ln.uomCode}` : ''}`)
      .join('\n');
    const destination = [r.departmentName, r.machineAllocation].filter(Boolean).join('\n');
    const people = [
      r.operatorName ? `Operator: ${r.operatorName}` : '',
      r.shiftInchargeName ? `Incharge: ${r.shiftInchargeName}` : '',
      r.storeInchargeName ? `Store: ${r.storeInchargeName}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    return [
      r.issueNumber,
      formatIssueDate(r.issueDate),
      toTitle(r.status),
      r.storeName || '',
      destination,
      items || '—',
      formatOldReturnedSplit(r, (n) => fmtQty(n)),
      people,
      joinPurposeRemarks(r.purpose, r.remarks),
    ];
  });

  autoTable(doc, {
    startY: options.filterSummary ? 80 : 68,
    head: [['SIN No.', 'Date', 'Status', 'Store', 'Destination', 'Issued Item(s)', 'Old Returned', 'Personnel', 'Purpose / Remarks']],
    body,
    theme: 'grid',
    styles: { font: 'helvetica', fontSize: 7.5, cellPadding: 3, valign: 'top', overflow: 'linebreak', textColor: [30, 41, 59] },
    headStyles: { fillColor: [234, 88, 12], textColor: 255, fontStyle: 'bold', fontSize: 8 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      0: { cellWidth: 70, fontStyle: 'bold' },
      1: { cellWidth: 56 },
      2: { cellWidth: 44 },
      3: { cellWidth: 70 },
      4: { cellWidth: 95 },
      5: { cellWidth: 'auto' },
      6: { cellWidth: 62, halign: 'right' },
      7: { cellWidth: 95 },
      8: { cellWidth: 90 },
    },
    margin: { left: 40, right: 40, bottom: 36 },
    didDrawPage: () => {
      const page = doc.getCurrentPageInfo().pageNumber;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text(`Printed ${formatPktDateTime(now)}`, 40, pageHeight - 18);
      doc.text(`Page ${page}`, pageWidth - 40, pageHeight - 18, { align: 'right' });
    },
  });

  doc.save(`Store_Issue_Notes_${pktFileStamp(now)}_PKT.pdf`);
}
