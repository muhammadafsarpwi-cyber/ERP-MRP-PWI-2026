import { formatDecimal, toNum } from '../../utils/numberFormat';

export function formatBarcodeNumber(value: unknown, unit?: unknown): string {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return '—';
  const numeric = toNum(value, NaN);
  if (!Number.isFinite(numeric)) return '—';
  const suffix = typeof unit === 'string' ? unit.trim() : '';
  return formatDecimal(numeric) + (suffix ? ' ' + suffix : '');
}
