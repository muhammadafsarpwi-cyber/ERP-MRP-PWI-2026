/**
 * Pure helpers shared by Store posting and the machine tool-run lifecycle.
 * Kept free of Nest / TypeORM dependencies so they are trivially unit-tested.
 */

const pad = (n: number) => String(n).padStart(2, '0');

export interface SinReturns {
  oldReturnedScrapQty?: number | null;
  oldReturnedHoldingQty?: number | null;
  oldItemReturnedQty?: number | null;
  oldReturnedQty?: number | null;
  oldItemReturnCondition?: string | null;
}

/** Explicit zeros clear legacy values. Never add the legacy total to split fields. */
export function sinReturns(line: SinReturns) {
  const split = line.oldReturnedScrapQty != null || line.oldReturnedHoldingQty != null;
  const legacy = Number(line.oldItemReturnedQty ?? line.oldReturnedQty ?? 0);
  const reusable = line.oldItemReturnCondition === 'HOLDING';
  const scrap = split ? Number(line.oldReturnedScrapQty ?? 0) : reusable ? 0 : legacy;
  const holding = split ? Number(line.oldReturnedHoldingQty ?? 0) : reusable ? legacy : 0;
  const condition: 'SCRAP' | 'HOLDING' | null = holding && !scrap ? 'HOLDING' : scrap && !holding ? 'SCRAP' : null;
  return {
    oldReturnedScrapQty: scrap, oldReturnedHoldingQty: holding,
    oldItemReturnedQty: Number((scrap + holding).toFixed(4)), oldItemReturnCondition: condition,
  };
}

/** Local calendar date (YYYY-MM-DD) of `d`. */
export function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * H3: the stock_ledger transaction date for a Store document.
 *
 * The ledger must carry the document's own date (Issue Date / Return Date),
 * not the moment it was posted, so the Store Item Ledger, period reports, GL
 * and machine tool runs all agree. A document dated today keeps the real
 * posting time (same-day movements stay in order); a back-dated document is
 * stamped at 12:00 local time on its date, which falls on the same calendar
 * day in every time zone the ERP is used in.
 */
export function documentTransactionDate(documentDate: unknown, now: Date = new Date()): Date {
  let key = '';
  if (documentDate instanceof Date && !Number.isNaN(documentDate.getTime())) {
    key = localDateKey(documentDate);
  } else if (typeof documentDate === 'string') {
    key = documentDate.trim().slice(0, 10);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return now;
  if (key === localDateKey(now)) return now;
  const [y, m, d] = key.split('-').map(Number);
  const stamped = new Date(y, m - 1, d, 12, 0, 0, 0);
  return Number.isNaN(stamped.getTime()) ? now : stamped;
}

/** Largest quantity that is split into one tool run per unit. */
export const MAX_TOOL_SLOTS_PER_LINE = 50;

/**
 * Machine positions a Store Issue Note line mounts.
 *
 *   - qty 1                      -> [slot label] (or [null] when no slot given)
 *   - whole qty N > 1 (<= 50)    -> one position per unit:
 *       "Slot A, Slot B"           when the label lists exactly N comma-separated slots
 *       "Belt Slot 1".."Belt Slot N" from a base label "Belt Slot"
 *       "Unit 1".."Unit N"         when no label is given
 *   - fractional qty (MTR, KG)   -> a single position
 */
export function expandToolSlots(slotLabel: string | null | undefined, quantity: number): Array<string | null> {
  const label = String(slotLabel || '').trim().slice(0, 60);
  const qty = Number(quantity || 0);
  const isWholeMulti = Number.isInteger(qty) && qty > 1 && qty <= MAX_TOOL_SLOTS_PER_LINE;
  if (!isWholeMulti) return [label || null];

  const listed = label
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (listed.length === qty) return listed.map((s) => s.slice(0, 60));

  const base = label || 'Unit';
  return Array.from({ length: qty }, (_, i) => `${base} ${i + 1}`.slice(0, 60));
}

/** Normalised slot key used for matching runs ('' = whole machine / no slot). */
export function slotKey(slotLabel: string | null | undefined): string {
  return String(slotLabel || '').trim().toUpperCase();
}
