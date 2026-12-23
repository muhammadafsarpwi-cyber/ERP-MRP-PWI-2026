import { getCompanyAddressTaxHtml, getCompanyNameHtml } from '../../../utils/companyProfile';
import { getLogoUrl, printHtmlContent } from '../../../utils/printTemplates';
import { sinTimestamp } from '../../../utils/storeIssueExport';
import { exportVouchers } from '../../../utils/storeVoucherExport';
import { joinQuantities } from '../../../utils/quantityUnits';

export interface TransferStore {
  id: string;
  storeCode: string;
  storeName: string;
  divisionId?: string | null;
  divisionName?: string | null;
  /** False for another division's store: it can receive stock but not send it. */
  canSend?: boolean;
}

/** Stock of one item in both stores of a transfer. */
export interface TransferStock {
  itemId: string;
  itemCode: string;
  itemName: string;
  uomId: string;
  uomCode: string;
  sourceOnHand: number;
  sourceReserved: number;
  sourceAvailable: number;
  /** Null until a destination store is chosen. */
  destinationOnHand: number | null;
  /** The stores keep this item in different units, so it cannot be moved. */
  unitConflict: boolean;
}

export interface TransferNote {
  id: string;
  mtnNumber: string;
  transferDate: string;
  purpose?: string | null;
  status: string;
  postedAt?: string | null;
  createdAt?: string;
  fromStore?: TransferStore | null;
  toStore?: TransferStore | null;
  canSend?: boolean;
  lines: { id: string; itemCode?: string; itemName?: string; uomCode?: string; quantity: number }[];
}

export const formatQty = (value: number, decimals = 2) =>
  (Number(value) || 0).toLocaleString('en-US', { maximumFractionDigits: decimals });

export const round4 = (value: number) => Number((Number(value) || 0).toFixed(4));

export const storeName = (store?: TransferStore | null) =>
  [store?.divisionName, store?.storeName].filter(Boolean).join(' · ') || 'Unknown store';

/** Today in Pakistan, as YYYY-MM-DD. */
export const todayPkt = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });

/** Noon keeps a plain date on the same day in every time zone. */
export const formatDay = (date: string) => new Intl.DateTimeFormat('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Karachi',
}).format(new Date(`${date.slice(0, 10)}T12:00:00+05:00`));

/** One total per unit, side by side. Different units are never added. */
export function totalsByUnit(lines: { uomCode?: string; quantity: number }[]): string {
  const totals = new Map<string, number>();
  for (const line of lines) {
    const unit = line.uomCode || '';
    totals.set(unit, (totals.get(unit) || 0) + (Number(line.quantity) || 0));
  }
  return joinQuantities(Array.from(totals, ([unit, quantity]) => ({ unit, quantity })), 2);
}

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** Gate pass that travels with the goods. Vehicle, driver and signatures are filled in by hand at the gate. */
export function printTransferGatePass(note: TransferNote) {
  const store = (label: string, value?: TransferStore | null) => `<div><small>${label}</small>
    <strong>${escapeHtml(value?.storeName || 'Unknown store')}</strong>
    <span>${escapeHtml([value?.divisionName, value?.storeCode].filter(Boolean).join(' · '))}</span></div>`;
  const blank = (label: string) => `<div><small>${label}</small><i></i></div>`;
  printHtmlContent(`Stock Transfer Gate Pass ${escapeHtml(note.mtnNumber)}`, `<style>
    .stn { font-variant-numeric: tabular-nums; color: black; }
    .stn small { display: block; font-size: 10px; font-weight: 600; }
    .stn header { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding-bottom: 10px; border-bottom: 2px solid currentColor; }
    .stn header img { height: 46px; width: auto; }
    .stn header h1 { margin: 0; font-size: 16px; }
    .stn header p { margin: 2px 0 0; font-size: 10px; }
    .stn .number { text-align: right; white-space: nowrap; }
    .stn .number b { display: block; font-size: 18px; }
    .stn .route { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 16px; margin: 16px 0; }
    .stn .route > div { border: 1px solid currentColor; border-radius: 6px; padding: 10px 12px; }
    .stn .route strong { display: block; font-size: 14px; margin: 2px 0; }
    .stn .route > b { font-size: 22px; }
    .stn table { width: 100%; border-collapse: collapse; }
    .stn th, .stn td { border: 1px solid currentColor; padding: 6px 8px; text-align: left; font-size: 11px; }
    .stn .right { text-align: right; white-space: nowrap; }
    .stn tfoot td { font-weight: 700; }
    .stn tr { break-inside: avoid; }
    .stn .gate { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin-top: 20px; break-inside: avoid; }
    .stn .gate i { display: block; height: 22px; border-bottom: 1px solid currentColor; }
    .stn .signs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 20px; margin-top: 56px; text-align: center; break-inside: avoid; }
    .stn .signs b { border-top: 1px solid currentColor; padding-top: 6px; font-size: 10.5px; }
    .stn .foot { margin-top: 16px; font-size: 10px; }
  </style><div class="stn">
    <header>
      <img src="${escapeHtml(getLogoUrl())}" alt="" onerror="this.style.display='none'" />
      <div style="flex:1"><h1>${getCompanyNameHtml()}</h1><p>${getCompanyAddressTaxHtml()}</p></div>
      <div class="number"><small>Stock Transfer Gate Pass (STN)</small><b>${escapeHtml(note.mtnNumber)}</b>${formatDay(note.transferDate)}</div>
    </header>
    <div class="route">${store('From', note.fromStore)}<b>&rarr;</b>${store('To', note.toStore)}</div>
    ${note.purpose ? `<p><b>Purpose:</b> ${escapeHtml(note.purpose)}</p>` : ''}
    <table><thead><tr><th style="width:36px">No.</th><th>Item</th><th style="width:120px">Item code</th><th class="right" style="width:120px">Quantity</th></tr></thead>
      <tbody>${note.lines.map((line, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(line.itemName)}</td><td>${escapeHtml(line.itemCode)}</td>
        <td class="right">${formatQty(line.quantity)} ${escapeHtml(line.uomCode)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td colspan="3">Total</td><td class="right">${escapeHtml(totalsByUnit(note.lines))}</td></tr></tfoot></table>
    <div class="gate">${['Vehicle number', 'Driver name', 'Time out', 'Time in'].map(blank).join('')}</div>
    <div class="signs">${['Issued by (source store)', 'Approved by', 'Gate security', 'Received by (destination store)'].map(s => `<b>${s}</b>`).join('')}</div>
    <p class="foot">${note.postedAt ? `Posted ${sinTimestamp(new Date(note.postedAt))} · ` : ''}Printed ${sinTimestamp()}</p>
  </div>`);
}

/** One row per item, so every quantity keeps its own unit. */
export function exportTransfers(notes: TransferNote[], filters: string, mode: 'excel' | 'pdf' | 'print') {
  exportVouchers({
    title: 'Stock Transfers (STN)',
    filters,
    headers: ['STN number', 'Date', 'Status', 'From', 'To', 'Item', 'Unit', 'Quantity', 'Purpose'],
    body: notes.flatMap(note => note.lines.map(line => [
      note.mtnNumber, formatDay(note.transferDate), note.status, storeName(note.fromStore), storeName(note.toStore),
      `${line.itemName || ''} · [${line.itemCode || ''}]`, line.uomCode || '', line.quantity, note.purpose || '',
    ])),
    totals: ['Total', '', '', '', '', '', '', totalsByUnit(notes.flatMap(note => note.lines)), ''],
  }, mode);
}
