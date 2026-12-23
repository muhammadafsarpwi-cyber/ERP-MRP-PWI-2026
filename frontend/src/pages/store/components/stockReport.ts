import { useEffect, useState } from 'react';
import apiService from '../../../services/api';
import { nameCode } from '../../../components/sales/SheetGuide';
import { joinQuantities } from '../../../utils/quantityUnits';
import type { VoucherReport } from '../../../utils/storeVoucherExport';
import { formatDay } from './stockTransfer';

/** A place that holds stock: a store, or a department or dispatch warehouse without one. */
export interface StockLocation { id: string; name: string; code: string | null; divisionId: string | null; isStore: boolean }
export interface StockItem { id: string; code: string; name: string; locationIds: string[] }

export interface Movement {
  id: string; date: string; enteredAt: string; transactionType: string; referenceType: string | null;
  referenceNumber: string | null; notes: string | null; location?: string; quantity: number; balance: number;
}
export interface UnitLedger {
  unit: string; opening: number; totalIn: number; totalOut: number; closing: number; onHand: number; movements: Movement[];
}
export interface StockLedger {
  item: { id: string; code: string; name: string }; dateFrom: string; dateTo: string; reachesToday: boolean; units: UnitLedger[];
}

export type Bucket = 'ACTIVE' | 'SLOW' | 'STAGNANT' | 'DEAD';
export const buckets: { key: Bucket; label: string; days: string }[] = [
  { key: 'ACTIVE', label: 'Active', days: '0–30 days' },
  { key: 'SLOW', label: 'Slow', days: '31–60 days' },
  { key: 'STAGNANT', label: 'Stagnant', days: '61–90 days' },
  { key: 'DEAD', label: 'Dead Stock', days: '90+ days' },
];
export interface AgingRow {
  itemId: string; itemCode: string; itemName: string; locationId: string; location: string; unit: string;
  quantity: number; value: number | null; lastIssue: string | null; stockedSince: string | null; lastMovement: string | null;
  idleSince: string | null; daysIdle: number | null; bucket: Bucket | null;
}

const movementLabels: Record<string, string> = {
  OPENING: 'Opening Stock', GOODS_RECEIPT: 'GRN', RECEIPT: 'GRN',
  MATERIAL_ISSUE: 'Store Issue (SIN)', ISSUE: 'Store Issue (SIN)',
  MATERIAL_RETURN: 'Store Return (SRN)', HOLDING_RETURN: 'Store Return (Reusable)', RETURN_OUT: 'Return to Supplier',
  TRANSFER_IN: 'Stock Transfer (STN)', TRANSFER_OUT: 'Stock Transfer (STN)',
  SALES_DELIVERY: 'Sales Dispatch', SALES_RETURN: 'Sales Return',
  PRODUCTION_RECEIPT: 'Production Output', PRODUCTION_CONSUMPTION: 'Production Consumption',
  PRODUCTION_ISSUE: 'Production Consumption', PRODUCTION_REVERSAL: 'Production Correction',
  ADJUSTMENT_IN: 'Stock Adjustment', ADJUSTMENT_OUT: 'Stock Adjustment',
};
export function movementLabel({ transactionType: type, referenceType: source }: Pick<Movement, 'transactionType' | 'referenceType'>) {
  if (type === 'ADJUSTMENT_IN' && source === 'MATERIAL_ISSUE') return 'Store Issue Reversed';
  if (['ADJUSTMENT_IN', 'RETURN_IN'].includes(type) && source?.startsWith('SALES_DELIVERY')) return 'Sales Dispatch Reversed';
  return movementLabels[type]
    ?? type.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
}

/** What the idle days count from. */
export const idleBasis = (row: AgingRow) => row.idleSince && row.idleSince === row.lastIssue ? 'Last issue'
  : row.lastIssue ? 'Restocked, not issued since' : 'Received, never issued';
export const day = (value: string | null) => value ? formatDay(value) : '—';

/** Sums per unit, side by side. Different units are never added. */
export function quantityTotals(rows: { unit: string; quantity: number }[]) {
  const totals = new Map<string, number>();
  for (const { unit, quantity } of rows) totals.set(unit, (totals.get(unit) || 0) + quantity);
  return joinQuantities([...totals].map(([unit, quantity]) => ({ unit, quantity })), 2) || '0';
}
export const pricedValue = (rows: AgingRow[]) => rows.reduce((sum, row) => sum + (row.value ?? 0), 0);

export function ledgerReport(ledger: StockLedger, store: string): VoucherReport {
  const single = ledger.units.length === 1 ? ledger.units[0] : undefined;
  const sums = (field: 'totalIn' | 'totalOut' | 'closing') => single ? single[field]
    : joinQuantities(ledger.units.map(u => ({ unit: u.unit, quantity: u[field] })), 2);
  return {
    title: 'Stock Ledger · ' + nameCode(ledger.item.name, ledger.item.code),
    filters: [store, `${formatDay(ledger.dateFrom)} to ${formatDay(ledger.dateTo)}`].join(' · '),
    headers: ['Date (PKT)', 'Movement', 'Document No.', 'Store', 'In (+)', 'Out (-)', 'Running Balance', 'UOM'],
    body: ledger.units.flatMap(u => [
      [formatDay(ledger.dateFrom), 'Opening Balance', '', '', '', '', u.opening, u.unit],
      ...u.movements.map(m => [formatDay(m.date), movementLabel(m), m.referenceNumber || '—', m.location || '—',
        m.quantity > 0 ? m.quantity : '', m.quantity < 0 ? -m.quantity : '', m.balance, u.unit]),
      ...(single ? [] : [[formatDay(ledger.dateTo), 'Closing Balance', '', '', u.totalIn, u.totalOut, u.closing, u.unit]]),
    ]),
    totals: ['Closing Balance', '', '', '', sums('totalIn'), sums('totalOut'), sums('closing'), single?.unit ?? ''],
  };
}

/** Without cost access the value column is left out. */
export function agingReport(rows: AgingRow[], filters: string, asOf: string, costs: boolean): VoucherReport {
  const unpriced = costs && rows.filter(r => r.value == null).length;
  return {
    title: 'Slow-Moving & Dead Stock Aging',
    filters: [filters, 'As of ' + formatDay(asOf), unpriced && `${unpriced} without a recorded cost, not in the value total`]
      .filter(Boolean).join(' · '),
    headers: ['Item Code', 'Item', 'Store', 'Status', 'Current Stock', 'UOM', 'Last Movement (PKT)', 'Idle Since (PKT)',
      'Counted From', 'Days Idle', ...(costs ? ['Stock Value (PKR)'] : [])],
    body: rows.map(r => [r.itemCode, r.itemName, r.location, buckets.find(b => b.key === r.bucket)?.label ?? '—', r.quantity, r.unit,
      day(r.lastMovement), day(r.idleSince), r.idleSince ? idleBasis(r) : '—', r.daysIdle ?? '—', ...(costs ? [r.value ?? 'No cost'] : [])]),
    totals: ['Total', '', '', '', quantityTotals(rows), '', '', '', '', '', ...(costs ? [pricedValue(rows)] : [])],
  };
}

/** Loads a report when its parameters change. Without parameters it waits. A result never shows for other parameters. */
export function useStockReport<T>(path: string, params: Record<string, string | undefined> | null, version = 0) {
  const key = params && JSON.stringify([params, version]);
  const [result, setResult] = useState<{ key: string; data?: T }>();
  const done = !!key && result?.key === key;
  useEffect(() => {
    if (!key || done) return;
    let stale = false;
    apiService.get<T>('/store/stock-report/' + path, JSON.parse(key)[0])
      .then(data => { if (!stale) setResult({ key, data }); })
      .catch(() => { if (!stale) setResult({ key }); });
    return () => { stale = true; };
  }, [path, key, done]);
  // `latest` keeps the previous result on screen while a new one loads.
  return { data: done ? result?.data : undefined, latest: result?.data, loading: !!key && !done, failed: done && !result?.data };
}
