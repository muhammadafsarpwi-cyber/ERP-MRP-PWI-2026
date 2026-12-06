/**
 * Numeric formatting utilities for ERP frontend.
 *
 * PostgreSQL `decimal`/`numeric` columns are returned as STRINGS by the `pg` driver
 * (e.g. "123.456000"). TypeScript interfaces often declare these as `number`, but the
 * runtime type is string.  Every formatter below handles both types safely.
 */

/**
 * Safely convert a value to a JavaScript number.
 * Returns `fallback` (default 0) for null / undefined / non-numeric values.
 */
export function toNum(value: unknown, fallback: number = 0): number {
  if (value === null || value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Format a numeric value to a fixed number of decimal places with thousand separators.
 * Safe for string, number, null, undefined inputs.
 *
 *   formatDecimal("1234567.89")        → "1,234,567.89"
 *   formatDecimal(4375, 0)             → "4,375"
 *   formatDecimal(4492260, 2)          → "4,492,260"
 *   formatDecimal(null)                → "0"
 */
export function formatDecimal(value: unknown, decimals: number = 2): string {
  if (decimals === 0) return (Math.round(toNum(value)) || 0).toLocaleString('en-US');
  return formatNumber(value, decimals);
}

/**
 * Format a numeric value with locale-aware thousand separators and up to `decimals`
 * fractional digits, capped at two. Trailing zeros and unnecessary decimal points are stripped so
 * that 20.500 → "20.5", 20.00 → "20", 0 → "0". `decimals` acts as the MAXIMUM number
 * of fraction digits, never a fixed precision. Falls back gracefully for non-numeric.
 *
 *   formatNumber(1234567.89)           → "1,234,567.89"
 *   formatNumber("99.5", 0)            → "100"
 *   formatNumber(20.5, 3)              → "20.5"
 *   formatNumber(20.0, 2)              → "20"
 *   formatNumber(0, 3)                 → "0"
 *   formatNumber(1.650, 3)             → "1.65"
 */
export function formatNumber(
  value: unknown,
  decimals: number = 2,
  locale: string = 'en-US',
): string {
  const n = toNum(value);
  const options: Intl.NumberFormatOptions = {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.max(0, Math.min(2, decimals)),
  };
  const formatted = n.toLocaleString(locale, options);
  return (n < 0 || Object.is(n, -0)) && formatted === (-0).toLocaleString(locale, options)
    ? (0).toLocaleString(locale, options)
    : formatted;
}

const decimalInputFormat = new Intl.NumberFormat('en-US', {
  useGrouping: false,
  maximumFractionDigits: 2,
});

export function roundToTwoDecimals(value: number): number {
  return Number(decimalInputFormat.format(value)) || 0;
}

export function formatDecimalInput(
  value: string | number | undefined,
  info?: { userTyping: boolean; input: string },
): string {
  if (info?.userTyping) return info.input;
  if (value === undefined || value === null || value === '') return '';
  const numeric = toNum(typeof value === 'string' ? value.replace(/,/g, '') : value);
  const formatted = decimalInputFormat.format(numeric);
  return formatted === '-0' ? '0' : formatted;
}

/**
 * Format a dimension value for display (e.g. Wire Size, Thickness, Width).
 * Always shows exactly 2 decimal places. Renders '—' for null/undefined.
 *
 *   formatDimension(1.2)     → "1.20"
 *   formatDimension(2)       → "2.00"
 *   formatDimension(null)    → "—"
 *   formatDimension(1.45)    → "1.45"
 */
export function formatDimension(value: unknown): string {
  if (value === null || value === undefined || value === '') return '\u2014';
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2) : '\u2014';
}

/**
 * Smart currency formatter:
 * - Whole numbers hide unnecessary ".00" (e.g. 16284000 → "16,284,000").
 * - Values with non-zero fractional cents/paisa always show 2 decimals (e.g. 1250.5 → "1,250.50").
 * Safe for string, number, null, and undefined inputs.
 */
export function formatSmartCurrency(value: unknown, locale: string = 'en-US'): string {
  const rounded = roundToTwoDecimals(toNum(value));
  if (Object.is(rounded, -0) || rounded === 0) return '0';
  const isWhole = Math.abs(rounded - Math.trunc(rounded)) < 1e-9;
  const formatted = rounded.toLocaleString(locale, {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  });
  return formatted === '-0' ? '0' : formatted;
}

/**
 * Format an Ant Design InputNumber value with thousand-separator commas
 * while preserving fractional typing (e.g. 200000 → "200,000", "1250.5" → "1,250.5").
 */
export function formatNumberInputWithCommas(
  value: string | number | undefined,
  info?: { userTyping: boolean; input: string },
): string {
  if (value === undefined || value === null || value === '') return '';
  const str = info?.userTyping ? info.input.replace(/,/g, '') : formatDecimalInput(value);
  const [intPart, decPart] = str.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decPart !== undefined ? `${formattedInt}.${decPart}` : formattedInt;
}

/**
 * Parse a comma-formatted InputNumber display string back into a clean numeric string/number.
 */
export function parseNumberInputWithCommas(value: string | undefined): number {
  if (!value) return 0;
  const cleaned = value.replace(/,/g, '').trim();
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Format a quantity value for display / printing.
 * Whole numbers show no decimal point or zeros (e.g. 40000.0000 -> "40000").
 * Fractional quantities show up to `decimals` places with trailing zeros stripped (e.g. 40.5000 -> "40.5").
 */
export function formatQty(value: unknown, decimals: number = 2): string {
  return formatDecimal(value, decimals);
}

/**
 * Compact display for big KPI numbers: thousands → K, millions → M, billions → B.
 * Values under 1,000 keep their natural digits. Trailing zeros are stripped.
 *
 *   formatCompact(38857093)   → "38.86M"
 *   formatCompact(182328.4)   → "182.33K"
 *   formatCompact(842.5, 1)   → "842.5"
 */
export function formatCompact(value: unknown, decimals: number = 2): string {
  const n = toNum(value);
  const abs = Math.abs(n);
  const trim = (x: number) => formatDecimal(x, decimals);
  if (abs >= 1e9) return `${trim(n / 1e9)}B`;
  if (abs >= 1e6) return `${trim(n / 1e6)}M`;
  if (abs >= 1e3) return `${trim(n / 1e3)}K`;
  return trim(n);
}
