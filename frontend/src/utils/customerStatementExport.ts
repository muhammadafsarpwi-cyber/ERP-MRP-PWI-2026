import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import dayjs from 'dayjs';
import apiService from '../services/api';
import { formatDecimal } from './numberFormat';
import { getLogoUrl, printHtmlContent } from './printTemplates';

/**
 * Customer Statement of Account: Print, PDF and WhatsApp.
 *
 * All three are built from the SAME server statement for the selected period
 * (`GET /customer/customers/:id/statement?fromDate&toDate`), so they always
 * show the From - To period, the Opening Balance Brought Forward, the running
 * balance per row and the Closing Balance. Company details come from the
 * company settings returned with the statement (nothing is hard-coded).
 */

export interface StatementPeriod {
  fromDate?: string | null;
  toDate?: string | null;
  divisionId?: string | null;
}

export interface StatementCompany {
  name?: string | null;
  legalName?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  ntn?: string | null;
  registrationNumber?: string | null;
  logoUrl?: string | null;
}

/** HTML-escapes any user-entered text placed into the printed statement. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const fmtDate = (v: any) => (v ? dayjs(v).format('DD MMM YYYY') : '-');
const drcr = (n: number) => (n > 0.004 ? 'DR' : n < -0.004 ? 'CR' : '');
const money = (n: number) => `${formatDecimal(Math.abs(Number(n) || 0))}${drcr(Number(n) || 0) ? ` ${drcr(Number(n) || 0)}` : ''}`;

export function statementPeriodLabel(stmt: any): string {
  const from = stmt?.fromDate ? fmtDate(stmt.fromDate) : 'Beginning';
  const to = stmt?.toDate ? fmtDate(stmt.toDate) : fmtDate(new Date());
  return `${from} - ${to}`;
}

/** Fetches the authoritative statement for the selected period. */
export async function fetchCustomerStatement(customerId: string, period: StatementPeriod = {}): Promise<any> {
  const params: Record<string, string> = {};
  if (period.fromDate) params.fromDate = period.fromDate;
  if (period.toDate) params.toDate = period.toDate;
  if (period.divisionId) params.divisionId = period.divisionId;
  const res = await apiService.get<{ data: any }>(`/customer/customers/${customerId}/statement`, params);
  return (res as any)?.data ?? res;
}

function narration(e: any): string {
  return (
    [e.reference, e.socNumber ? `SOC: ${e.socNumber}` : '', e.poReference ? `PO: ${e.poReference}` : '', e.notes]
      .filter(Boolean)
      .join(' | ') || 'Transaction'
  );
}

function companyOf(stmt: any): StatementCompany {
  return (stmt?.company || {}) as StatementCompany;
}

export function buildCustomerStatementHtml(stmt: any): string {
  const company = companyOf(stmt);
  const customer = stmt?.customer || {};
  const currency = customer.currencyCode || 'PKR';
  const entries: any[] = stmt?.entries || [];
  const opening = Number(stmt?.openingBalance || 0);
  const closing = Number(stmt?.closingBalance || 0);
  const aging = stmt?.aging || null;
  const logo = company.logoUrl || getLogoUrl();
  const taxLine = [company.ntn ? `NTN: ${company.ntn}` : '', company.registrationNumber ? `Registration No.: ${company.registrationNumber}` : '']
    .filter(Boolean)
    .join(' | ');

  const rows = entries
    .map(
      (e, idx) => `
      <tr>
        <td style="text-align:center;">${idx + 1}</td>
        <td style="white-space:nowrap;">${escapeHtml(fmtDate(e.transactionDate))}</td>
        <td style="font-family:monospace;font-weight:600;">${escapeHtml(e.documentNumber || '-')}</td>
        <td style="font-size:9.5px;font-weight:700;text-transform:uppercase;">${escapeHtml(String(e.documentType || '').replace(/_/g, ' '))}</td>
        <td>${escapeHtml(narration(e))}</td>
        <td style="white-space:nowrap;">${escapeHtml(e.dueDate ? fmtDate(e.dueDate) : '-')}</td>
        <td style="text-align:right;">${Number(e.debit) > 0 ? formatDecimal(Number(e.debit)) : '-'}</td>
        <td style="text-align:right;">${Number(e.credit) > 0 ? formatDecimal(Number(e.credit)) : '-'}</td>
        <td style="text-align:right;font-weight:700;white-space:nowrap;">${money(Number(e.runningBalance ?? e.balance ?? 0))}</td>
      </tr>`,
    )
    .join('');

  const agingHtml = aging
    ? `<div style="margin:10px 0 12px;">
        <div style="font-size:10px;font-weight:800;text-transform:uppercase;margin-bottom:4px;">Receivables Aging (${escapeHtml(currency)})</div>
        <table class="print-table" style="margin:0;">
          <thead><tr><th>Current</th><th>1-30 Days</th><th>31-60 Days</th><th>61-90 Days</th><th>Over 90 Days</th><th>Overdue</th><th>Total Open</th></tr></thead>
          <tbody><tr>
            <td style="text-align:right;">${formatDecimal(aging.current || 0)}</td>
            <td style="text-align:right;">${formatDecimal(aging.days1to30 || 0)}</td>
            <td style="text-align:right;">${formatDecimal(aging.days31to60 || 0)}</td>
            <td style="text-align:right;">${formatDecimal(aging.days61to90 || 0)}</td>
            <td style="text-align:right;">${formatDecimal(aging.days90Plus || 0)}</td>
            <td style="text-align:right;font-weight:700;">${formatDecimal(aging.overdueAmount || 0)}</td>
            <td style="text-align:right;font-weight:700;">${formatDecimal(aging.totalOpenBalance || 0)}</td>
          </tr></tbody>
        </table>
      </div>`
    : '';

  return `
    <div class="company-header">
      <div class="company-logo-info">
        <img class="company-logo" src="${escapeHtml(logo)}" alt="Logo" onerror="this.style.display='none'" />
        <div>
          <div class="company-name">${escapeHtml(company.name || company.legalName || '')}</div>
          ${company.address ? `<div class="company-sub">${escapeHtml(company.address)}</div>` : ''}
          ${taxLine ? `<div class="company-tax">${escapeHtml(taxLine)}</div>` : ''}
          ${company.phone || company.email ? `<div class="company-tax">${escapeHtml([company.phone, company.email].filter(Boolean).join(' | '))}</div>` : ''}
        </div>
      </div>
      <div class="doc-badge-box">
        <div class="doc-badge">STATEMENT OF ACCOUNT</div>
        <div class="doc-badge-sub">Period: ${escapeHtml(statementPeriodLabel(stmt))}</div>
      </div>
    </div>

    <div class="info-grid">
      <div class="info-card">
        <div class="info-card-title">CUSTOMER</div>
        <div class="info-row"><span class="info-label">Name:</span><span class="info-val">${escapeHtml(customer.name || customer.legalName || '-')}</span></div>
        <div class="info-row"><span class="info-label">Customer Code:</span><span class="info-val">${escapeHtml(customer.customerCode || '-')}</span></div>
        <div class="info-row"><span class="info-label">Payment Terms:</span><span class="info-val">${escapeHtml(customer.paymentTerms || '-')}</span></div>
        <div class="info-row"><span class="info-label">NTN / STRN:</span><span class="info-val">${escapeHtml(customer.taxNumber || '-')} / ${escapeHtml(customer.salesTaxNumber || '-')}</span></div>
        <div class="info-row"><span class="info-label">Address:</span><span class="info-val">${escapeHtml([customer.addressLine1, customer.city].filter(Boolean).join(', ') || '-')}</span></div>
      </div>
      <div class="info-card">
        <div class="info-card-title">SUMMARY (${escapeHtml(currency)})</div>
        <div class="info-row"><span class="info-label">Period:</span><span class="info-val">${escapeHtml(statementPeriodLabel(stmt))}</span></div>
        <div class="info-row"><span class="info-label">Opening Balance Brought Forward:</span><span class="info-val">${money(opening)}</span></div>
        <div class="info-row"><span class="info-label">Total Debits:</span><span class="info-val">${formatDecimal(stmt?.periodDebit || 0)}</span></div>
        <div class="info-row"><span class="info-label">Total Credits:</span><span class="info-val">${formatDecimal(stmt?.periodCredit || 0)}</span></div>
        <div class="info-row"><span class="info-label">Closing Balance:</span><span class="info-val" style="font-weight:800;">${money(closing)}</span></div>
      </div>
    </div>

    ${agingHtml}

    <table class="print-table">
      <thead>
        <tr>
          <th>#</th><th>Date</th><th>Document No.</th><th>Type</th><th>Reference &amp; Narration</th><th>Due Date</th>
          <th>Debit</th><th>Credit</th><th>Balance</th>
        </tr>
      </thead>
      <tbody>
        <tr style="background:#f1f5f9;font-weight:700;">
          <td></td><td>${escapeHtml(stmt?.fromDate ? fmtDate(stmt.fromDate) : '-')}</td><td></td><td></td>
          <td>Opening Balance Brought Forward</td><td></td><td></td><td></td>
          <td style="text-align:right;">${money(opening)}</td>
        </tr>
        ${rows || '<tr><td colspan="9" style="text-align:center;padding:14px;">No transactions in this period</td></tr>'}
        <tr style="background:#f1f5f9;font-weight:800;">
          <td></td><td>${escapeHtml(stmt?.toDate ? fmtDate(stmt.toDate) : fmtDate(new Date()))}</td><td></td><td></td>
          <td>Closing Balance</td><td></td>
          <td style="text-align:right;">${formatDecimal(stmt?.periodDebit || 0)}</td>
          <td style="text-align:right;">${formatDecimal(stmt?.periodCredit || 0)}</td>
          <td style="text-align:right;">${money(closing)}</td>
        </tr>
      </tbody>
    </table>

    <div class="signatures">
      <div class="sig-box">Prepared by</div>
      <div class="sig-box">Approved by</div>
      <div class="sig-box">Customer Acknowledgement</div>
    </div>
    <div class="footer-note">Generated on ${escapeHtml(dayjs().format('DD MMM YYYY HH:mm'))}. Please report any discrepancy within 15 days.</div>
  `;
}

export function printCustomerStatement(stmt: any): void {
  const name = stmt?.customer?.name || 'Customer';
  printHtmlContent(`Statement of Account - ${name}`, buildCustomerStatementHtml(stmt));
}

/** Loads an image as a data URL for jsPDF; resolves null when it cannot be loaded. */
function loadImageDataUrl(src: string): Promise<{ data: string; w: number; h: number } | null> {
  return new Promise((resolve) => {
    if (!src || typeof Image === 'undefined') return resolve(null);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext('2d')?.drawImage(img, 0, 0);
        resolve({ data: canvas.toDataURL('image/png'), w: img.naturalWidth, h: img.naturalHeight });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** A4 PDF statement with the company logo, saved as "Statement-<Code>-<From>-<To>.pdf". */
export async function downloadCustomerStatementPdf(stmt: any): Promise<void> {
  const company = companyOf(stmt);
  const customer = stmt?.customer || {};
  const currency = customer.currencyCode || 'PKR';
  const opening = Number(stmt?.openingBalance || 0);
  const closing = Number(stmt?.closingBalance || 0);
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const left = 14;

  let textX = left;
  const logo = await loadImageDataUrl(company.logoUrl || getLogoUrl());
  if (logo) {
    const h = 16;
    const w = Math.min(40, (logo.w / Math.max(1, logo.h)) * h);
    pdf.addImage(logo.data, 'PNG', left, 9, w, h);
    textX = left + w + 4;
  }
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(12.5);
  pdf.text(company.name || company.legalName || '', textX, 14);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.5);
  const headerLines = [
    company.address || '',
    [company.ntn ? `NTN: ${company.ntn}` : '', company.registrationNumber ? `Registration No.: ${company.registrationNumber}` : ''].filter(Boolean).join(' | '),
    [company.phone, company.email].filter(Boolean).join(' | '),
  ].filter(Boolean);
  headerLines.forEach((l, i) => pdf.text(l, textX, 19 + i * 4));

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(11);
  pdf.text('STATEMENT OF ACCOUNT', 196, 14, { align: 'right' });
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.5);
  pdf.text(`Period: ${statementPeriodLabel(stmt)}`, 196, 19, { align: 'right' });

  autoTable(pdf, {
    startY: 33,
    body: [
      ['Customer', `${customer.name || '-'} (${customer.customerCode || '-'})`, 'Opening Balance B/F', money(opening)],
      ['Payment Terms', customer.paymentTerms || '-', 'Total Debits', formatDecimal(stmt?.periodDebit || 0)],
      ['NTN / STRN', `${customer.taxNumber || '-'} / ${customer.salesTaxNumber || '-'}`, 'Total Credits', formatDecimal(stmt?.periodCredit || 0)],
      ['Currency', currency, 'Closing Balance', money(closing)],
    ],
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 1.6 },
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 30 }, 2: { fontStyle: 'bold', cellWidth: 36 }, 3: { halign: 'right' } },
  });

  const body: any[] = [
    [{ content: 'Opening Balance Brought Forward', colSpan: 5, styles: { fontStyle: 'bold' } }, '', '', money(opening)],
    ...(stmt?.entries || []).map((e: any) => [
      fmtDate(e.transactionDate),
      e.documentNumber || '-',
      String(e.documentType || '').replace(/_/g, ' '),
      narration(e),
      e.dueDate ? fmtDate(e.dueDate) : '-',
      Number(e.debit) > 0 ? formatDecimal(Number(e.debit)) : '-',
      Number(e.credit) > 0 ? formatDecimal(Number(e.credit)) : '-',
      money(Number(e.runningBalance ?? 0)),
    ]),
    [
      { content: 'Closing Balance', colSpan: 5, styles: { fontStyle: 'bold' } },
      { content: formatDecimal(stmt?.periodDebit || 0), styles: { fontStyle: 'bold' } },
      { content: formatDecimal(stmt?.periodCredit || 0), styles: { fontStyle: 'bold' } },
      { content: money(closing), styles: { fontStyle: 'bold' } },
    ],
  ];

  autoTable(pdf, {
    startY: ((pdf as any).lastAutoTable?.finalY || 50) + 4,
    head: [['Date', 'Document No.', 'Type', 'Reference / Narration', 'Due Date', 'Debit', 'Credit', 'Balance']],
    body,
    theme: 'striped',
    headStyles: { fillColor: [30, 41, 59] },
    styles: { fontSize: 7.5, cellPadding: 1.4, overflow: 'linebreak' },
    columnStyles: {
      0: { cellWidth: 19 }, 1: { cellWidth: 25 }, 2: { cellWidth: 20 }, 4: { cellWidth: 18 },
      5: { halign: 'right', cellWidth: 20 }, 6: { halign: 'right', cellWidth: 20 }, 7: { halign: 'right', cellWidth: 24 },
    },
  });

  const aging = stmt?.aging;
  if (aging) {
    autoTable(pdf, {
      startY: ((pdf as any).lastAutoTable?.finalY || 120) + 4,
      head: [['Current', '1-30 Days', '31-60 Days', '61-90 Days', 'Over 90 Days', 'Overdue', 'Total Open']],
      body: [[
        formatDecimal(aging.current || 0), formatDecimal(aging.days1to30 || 0), formatDecimal(aging.days31to60 || 0),
        formatDecimal(aging.days61to90 || 0), formatDecimal(aging.days90Plus || 0), formatDecimal(aging.overdueAmount || 0),
        formatDecimal(aging.totalOpenBalance || 0),
      ]],
      theme: 'grid',
      headStyles: { fillColor: [71, 85, 105] },
      styles: { fontSize: 8, halign: 'right' },
    });
  }

  const y = Math.min(((pdf as any).lastAutoTable?.finalY || 200) + 8, 285);
  pdf.setFontSize(7.5);
  pdf.text(`Generated on ${dayjs().format('DD MMM YYYY HH:mm')}. Please report any discrepancy within 15 days.`, left, y);

  const safe = (v: any) => String(v || '').replace(/[^\w-]+/g, '');
  const from = stmt?.fromDate ? dayjs(stmt.fromDate).format('YYYYMMDD') : 'start';
  const to = stmt?.toDate ? dayjs(stmt.toDate).format('YYYYMMDD') : dayjs().format('YYYYMMDD');
  pdf.save(`Statement-${safe(customer.customerCode) || 'Customer'}-${from}-${to}.pdf`);
}

/** WhatsApp statement summary (plain, professional English). */
export function buildCustomerStatementWhatsAppText(stmt: any): string {
  const company = companyOf(stmt);
  const customer = stmt?.customer || {};
  const currency = customer.currencyCode || 'PKR';
  const aging = stmt?.aging || {};
  const amt = (n: number) => `${currency} ${money(n)}`;
  return [
    company.name ? `*${company.name}*` : '',
    '*Statement of Account*',
    `Customer: ${customer.name || '-'} (${customer.customerCode || '-'})`,
    `Period: ${statementPeriodLabel(stmt)}`,
    '',
    `Opening Balance: ${amt(Number(stmt?.openingBalance || 0))}`,
    `Total Debits: ${currency} ${formatDecimal(stmt?.periodDebit || 0)}`,
    `Total Credits: ${currency} ${formatDecimal(stmt?.periodCredit || 0)}`,
    `*Closing Balance: ${amt(Number(stmt?.closingBalance || 0))}*`,
    '',
    '*Overdue Aging*',
    `Current: ${currency} ${formatDecimal(aging.current || 0)}`,
    `1-30 Days: ${currency} ${formatDecimal(aging.days1to30 || 0)}`,
    `31-60 Days: ${currency} ${formatDecimal(aging.days31to60 || 0)}`,
    `61-90 Days: ${currency} ${formatDecimal(aging.days61to90 || 0)}`,
    `Over 90 Days: ${currency} ${formatDecimal(aging.days90Plus || 0)}`,
    `Total Overdue: ${currency} ${formatDecimal(aging.overdueAmount || 0)} (${aging.overdueInvoiceCount || 0} invoice(s))`,
    '',
    'Please contact our Accounts Department for any query. Thank you for your business.',
  ]
    .filter((l, i, arr) => !(l === '' && arr[i - 1] === ''))
    .filter((l, i) => !(i === 0 && l === ''))
    .join('\n');
}

export function shareCustomerStatementWhatsApp(stmt: any, phone?: string | null): void {
  const text = buildCustomerStatementWhatsAppText(stmt);
  const digits = String(phone || stmt?.customer?.phone || '').replace(/[^\d]/g, '').replace(/^0/, '92');
  try {
    navigator.clipboard?.writeText(text).catch(() => undefined);
  } catch {
    /* clipboard is optional */
  }
  window.open(`https://wa.me/${digits}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
}
