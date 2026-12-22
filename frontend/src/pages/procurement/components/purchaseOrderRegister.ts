import dayjs, { type Dayjs } from 'dayjs';

export type PoStage = 'ALL' | 'PENDING' | 'PARTIAL' | 'RECEIVED' | 'CANCELLED';
export type PoDatePreset = 'ALL' | 'TODAY' | 'THIS_WEEK' | 'THIS_MONTH' | 'LAST_MONTH' | 'CUSTOM';
export type PoPayment = 'PAID' | 'PARTIAL' | 'DUE';
export type PoStatusTone = 'neutral' | 'warning' | 'primary' | 'info' | 'success' | 'error';

/** Filters of the register. `divisionId` is empty until the user picks one; the default division then applies. */
export interface PoFilters {
  divisionId?: string;
  origin?: 'LOCAL' | 'IMPORT';
  supplierId?: string;
  payment?: PoPayment;
  datePreset: PoDatePreset;
  dateFrom: Dayjs | null;
  dateTo: Dayjs | null;
}

export const EMPTY_PO_FILTERS: PoFilters = { datePreset: 'ALL', dateFrom: null, dateTo: null };

export interface PoListSummary {
  stageCounts: Record<PoStage, number>;
  currencies: Array<{ currencyCode: string; orders: number; total: number; paid: number; due: number }>;
}

export const PO_STAGES: Array<{ value: PoStage; label: string }> = [
  { value: 'ALL', label: 'All' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'PARTIAL', label: 'Partially Received' },
  { value: 'RECEIVED', label: 'Received' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export const PO_DATE_PRESETS: Array<{ id: PoDatePreset; name: string }> = [
  { id: 'TODAY', name: 'Today' },
  { id: 'THIS_WEEK', name: 'This Week' },
  { id: 'THIS_MONTH', name: 'This Month' },
  { id: 'LAST_MONTH', name: 'Last Month' },
  { id: 'CUSTOM', name: 'Custom' },
];

export const PO_PAYMENTS: Array<{ id: PoPayment; name: string }> = [
  { id: 'PAID', name: 'Paid' },
  { id: 'DUE', name: 'Due' },
  { id: 'PARTIAL', name: 'Partially Paid' },
];

export function presetRange(preset: PoDatePreset): { dateFrom: Dayjs | null; dateTo: Dayjs | null } {
  const now = dayjs();
  switch (preset) {
    case 'TODAY': return { dateFrom: now, dateTo: now };
    case 'THIS_WEEK': return { dateFrom: now.startOf('week'), dateTo: now };
    case 'THIS_MONTH': return { dateFrom: now.startOf('month'), dateTo: now };
    case 'LAST_MONTH': {
      const previous = now.subtract(1, 'month');
      return { dateFrom: previous.startOf('month'), dateTo: previous.endOf('month') };
    }
    default: return { dateFrom: null, dateTo: null };
  }
}

/**
 * Single source of truth for Purchase Order status labels and tones.
 * APPROVED is an approved, not-yet-received order: it must never read as "Received".
 */
const PO_STATUS_META: Record<string, { label: string; tone: PoStatusTone }> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  SUBMITTED: { label: 'Submitted', tone: 'warning' },
  APPROVED: { label: 'Approved', tone: 'primary' },
  PARTIALLY_RECEIVED: { label: 'Partially Received', tone: 'info' },
  FULLY_RECEIVED: { label: 'Received', tone: 'success' },
  FULLY_INVOICED: { label: 'Invoiced', tone: 'success' },
  CLOSED: { label: 'Closed', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'error' },
};

export function getPoStatusMeta(status?: string | null): { label: string; tone: PoStatusTone } {
  const code = String(status || 'DRAFT').toUpperCase();
  return PO_STATUS_META[code] || {
    label: code.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()),
    tone: 'neutral',
  };
}

/** Real settlement: Paid = supplier payments against the PO's invoices; Due = Total - Paid. */
export function getPoSettlement(po: { totalAmount?: number; paidAmount?: number; currencyCode?: string }) {
  const total = Number(po.totalAmount || 0);
  const paid = Number(po.paidAmount || 0);
  return { currency: po.currencyCode || 'PKR', total, paid, due: Math.max(0, Math.round((total - paid) * 100) / 100) };
}

/** Always two decimals, so the decimal points of a money column line up. */
export const formatMoney = (value: unknown): string =>
  (Number(value) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const formatPoDate = (value?: string | null): string => (value ? dayjs(value).format('DD MMM YYYY') : '—');

/** Quantities grouped by unit. Different units are never added together. */
export function sumByUnit<T>(rows: T[], unit: (row: T) => string, quantity: (row: T) => number): Array<{ unit: string; quantity: number }> {
  const totals = new Map<string, number>();
  rows.forEach((row) => totals.set(unit(row), (totals.get(unit(row)) || 0) + (quantity(row) || 0)));
  return Array.from(totals, ([key, value]) => ({ unit: key, quantity: value }));
}
