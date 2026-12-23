import dayjs from 'dayjs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { printTableList } from './printTemplates';
import { sinTimestamp } from './storeIssueExport';
import { getCompanyName, buildWhatsAppShareUrl, renderWhatsAppTemplate } from './whatsappTemplateRenderer';

/**
 * Print / PDF / WhatsApp export for Store list screens (Stock Balance,
 * Material Returns, Item Ledger, Low Stock / Reorder). One column definition
 * drives all three outputs so they always show the same data.
 */
export interface StoreExportColumn<T> {
  header: string;
  value: (row: T) => string | number | null | undefined;
  /** Right-align numbers in the PDF. */
  numeric?: boolean;
}

export interface StoreExportSpec<T> {
  /** Report title, e.g. "Store Stock Balance". */
  title: string;
  /** Active filters, shown under the title, e.g. ["Store: Main Store", "Type: Belt"]. */
  filters?: string[];
  columns: StoreExportColumn<T>[];
  rows: T[];
  /** Short totals for the WhatsApp message, e.g. ["Items: 42", "Value: 1.2M"]. */
  summary?: string[];
  /** WhatsApp lists at most this many rows (default 15). */
  whatsappRowLimit?: number;
  /** One WhatsApp line per row (default: first three columns joined). */
  whatsappLine?: (row: T) => string;
}

const escapeHtml = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const cell = (v: string | number | null | undefined): string => (v === null || v === undefined || v === '' ? '-' : String(v));

export const storeExportFileName = (title: string): string =>
  `${title.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${dayjs().format('YYYYMMDD-HHmm')}.pdf`;

export function printStoreReport<T>(spec: StoreExportSpec<T>): void {
  const title = spec.filters?.length ? `${spec.title} (${spec.filters.join(' | ')})` : spec.title;
  printTableList(
    escapeHtml(title),
    spec.columns.map((c) => escapeHtml(c.header)),
    spec.rows.map((r) => spec.columns.map((c) => escapeHtml(cell(c.value(r))))),
  );
}

export function buildStoreReportPdf<T>(spec: StoreExportSpec<T>): jsPDF {
  const doc = new jsPDF({ orientation: spec.columns.length > 6 ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  const width = doc.internal.pageSize.getWidth();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(getCompanyName().toUpperCase(), 10, 12);
  doc.setFontSize(11);
  doc.text(spec.title, 10, 19);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text(`Generated: ${sinTimestamp()}   Records: ${spec.rows.length}`, width - 10, 12, { align: 'right' });
  let y = 24;
  if (spec.filters?.length) {
    const lines = doc.splitTextToSize(spec.filters.join('   |   '), width - 20);
    doc.text(lines, 10, y);
    y += lines.length * 4;
  }
  autoTable(doc, {
    startY: y + 2,
    head: [['#', ...spec.columns.map((c) => c.header)]],
    body: spec.rows.map((r, i) => [String(i + 1), ...spec.columns.map((c) => cell(c.value(r)))]),
    styles: { fontSize: 7.5, cellPadding: 1.6 },
    headStyles: { fillColor: [15, 23, 42], textColor: 255 },
    columnStyles: spec.columns.reduce<Record<number, { halign: 'right' }>>((acc, c, i) => {
      if (c.numeric) acc[i + 1] = { halign: 'right' };
      return acc;
    }, {}),
    margin: { left: 10, right: 10 },
  });
  return doc;
}

export function exportStoreReportPdf<T>(spec: StoreExportSpec<T>): void {
  buildStoreReportPdf(spec).save(storeExportFileName(spec.title));
}

export function buildStoreReportWhatsAppText<T>(spec: StoreExportSpec<T>): string {
  const limit = spec.whatsappRowLimit ?? 15;
  const line =
    spec.whatsappLine ??
    ((r: T) => spec.columns.slice(0, 3).map((c) => cell(c.value(r))).join(' | '));
  const rows = spec.rows.slice(0, limit).map((r, i) => `${i + 1}. ${line(r)}`);
  const more = spec.rows.length > limit ? [`...and ${spec.rows.length - limit} more`] : [];
  // Rendered from Settings → WhatsApp Messages (`[STORE-LIST]`); used by
  // Material Returns, Store Issues, Stock Balance and the other Store lists.
  const text = renderWhatsAppTemplate('[STORE-LIST]', {
    company: getCompanyName().toUpperCase(),
    title: spec.title,
    date: sinTimestamp(),
    filters: spec.filters?.length ? spec.filters.join(' | ') : '',
    summary: spec.summary?.length ? spec.summary.map((s) => `• ${s}`).join('\n') : '',
    rows: [...(rows.length ? rows : ['No records.']), ...more].join('\n'),
  });
  // Optional blocks (filters / summary) leave empty lines behind: collapse them.
  return text.replace(/\n{2,}(?=━)/g, '\n').replace(/\n{3,}/g, '\n\n');
}

export function shareStoreReportWhatsApp<T>(spec: StoreExportSpec<T>): string {
  const text = buildStoreReportWhatsAppText(spec);
  try {
    if (navigator?.clipboard?.writeText) void navigator.clipboard.writeText(text);
  } catch {
    // Clipboard is optional; the WhatsApp window still opens.
  }
  window.open(buildWhatsAppShareUrl(text), '_blank', 'noopener,noreferrer');
  return text;
}
