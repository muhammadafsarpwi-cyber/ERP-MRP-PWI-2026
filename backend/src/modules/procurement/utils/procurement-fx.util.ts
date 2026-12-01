import { BadRequestException } from '@nestjs/common';

/** Company base (functional) currency. All GL postings and item costs are held in it. */
export const BASE_CURRENCY = 'PKR';

export const round2 = (v: number): number => Math.round((Number(v) || 0) * 100) / 100;
export const round4 = (v: number): number => Math.round((Number(v) || 0) * 10000) / 10000;

export function normalizeCurrency(code?: string | null): string {
  const c = String(code || '').trim().toUpperCase();
  return c || BASE_CURRENCY;
}

export function isBaseCurrency(code?: string | null): boolean {
  return normalizeCurrency(code) === BASE_CURRENCY;
}

/**
 * Exchange rate (document currency -> PKR). PKR documents always use 1.
 * For a foreign currency, the first positive candidate wins (e.g. the
 * document's own rate, then the purchase order's). Returns null when none is set.
 */
export function resolveExchangeRate(currency: string | null | undefined, ...candidates: unknown[]): number | null {
  if (isBaseCurrency(currency)) return 1;
  for (const c of candidates) {
    const n = Number(c);
    if (c !== null && c !== undefined && c !== '' && Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/** Like resolveExchangeRate, but a missing foreign-currency rate is a hard error. */
export function requireExchangeRate(
  currency: string | null | undefined,
  documentLabel: string,
  ...candidates: unknown[]
): number {
  const rate = resolveExchangeRate(currency, ...candidates);
  if (rate === null) {
    throw new BadRequestException(
      `${documentLabel} is in ${normalizeCurrency(currency)}. Enter the exchange rate to ${BASE_CURRENCY} on the purchase order (or this document) before posting.`,
    );
  }
  return rate;
}

/** Convert a document-currency amount into the base currency (PKR). */
export function toBase(amount: unknown, rate: number): number {
  return round4((Number(amount) || 0) * (Number(rate) || 0));
}

/**
 * Allowed over-receipt above the ordered quantity, in percent. Configurable
 * with PROCUREMENT_OVER_RECEIPT_TOLERANCE_PCT (default 5%). Anything above
 * the tolerance needs a Super Administrator override.
 */
export function getOverReceiptTolerancePct(): number {
  const raw = Number(process.env.PROCUREMENT_OVER_RECEIPT_TOLERANCE_PCT);
  return Number.isFinite(raw) && raw >= 0 ? raw : 5;
}

/** Maximum receivable quantity for an ordered quantity under the tolerance. */
export function maxReceivableQty(ordered: number, tolerancePct = getOverReceiptTolerancePct()): number {
  return (Number(ordered) || 0) * (1 + tolerancePct / 100);
}
