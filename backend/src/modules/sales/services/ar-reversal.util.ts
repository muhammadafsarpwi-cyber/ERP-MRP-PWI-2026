import { BadRequestException } from '@nestjs/common';

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

/** Minimum length of the reason an Administrator must give for a reversal. */
export const MIN_REVERSAL_REASON_LENGTH = 5;

/** Trims and validates the mandatory reason for an Admin reversal / cancel / delete / reopen. */
export function requireReversalReason(reason: unknown): string {
  const text = String(reason ?? '').trim();
  if (text.length < MIN_REVERSAL_REASON_LENGTH) {
    throw new BadRequestException(
      `A reason of at least ${MIN_REVERSAL_REASON_LENGTH} characters is required for this action.`,
    );
  }
  return text.slice(0, 500);
}

/**
 * Settlement status of a live (not cancelled) invoice from its numbers:
 * nothing settled -> Posted, partly settled -> Partial, fully settled -> Paid.
 */
export function deriveInvoiceStatus(total: number, paid: number, creditNotes: number): {
  balance: number;
  status: 'Posted' | 'Partial' | 'Paid';
} {
  const settled = round2((Number(paid) || 0) + (Number(creditNotes) || 0));
  const balance = Math.max(0, round2((Number(total) || 0) - settled));
  if (settled <= 0.009) return { balance, status: 'Posted' };
  return { balance, status: balance <= 0.009 ? 'Paid' : 'Partial' };
}
