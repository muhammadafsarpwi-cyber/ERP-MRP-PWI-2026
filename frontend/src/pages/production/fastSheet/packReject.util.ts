import { formatNumber, toNum } from '../../../utils/numberFormat';
import type { Choice } from './fastSheet.util';

/*
 * Rejected parts of a packing batch, recorded the way Daily Packing Entry does it: each quantity belongs to one part,
 * leaves the store on top of what the cartons take, and never lowers the packed quantity.
 */

/** One line of rejection. `part` is the item code of the rejected part, undefined until it is selected. */
export interface Reject { part?: string; pieces: number | null; reason: string }
export interface RejectPart { id: string; code: string; name: string; label: string; pieceWeightKg: number; warehouseId?: string; /** What the batch needs of this part. */ maxPieces?: number }

export const noReject = (): Reject => ({ pieces: 0, reason: '' });

const STANDARD_REASONS = [
  'Head Crack', 'Bend / Bent Spoke', 'Bending Break', 'Cut Pieces / Cut Length', 'Threading Defect', 'Plating Defect / Dull Finish',
  'Rust / Oxidation', 'Mix Quality / Wrong Gauge', 'Nipple Thread Defect', 'Nipple Crack / Broken',
];

/** The fault reasons of Daily Packing Entry: the standard ones, then those this user added there. */
export function rejectReasons(): Choice[] {
  let saved: string[] = [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('pwi_custom_rejection_reasons') ?? '[]');
    if (Array.isArray(parsed)) saved = parsed.map((r) => String(r?.value ?? r ?? '').replace(/\s*\([^)]*[\u0600-\u06FF][^)]*\)/g, '').trim()).filter(Boolean);
  } catch { /* nothing usable is saved */ }
  const known = new Set(STANDARD_REASONS.map((r) => r.toLowerCase()));
  return [...STANDARD_REASONS, ...new Set(saved.filter((r) => !known.has(r.toLowerCase())))].map((value) => ({ value, name: value }));
}

const counted = (rejects: Reject[]) => rejects.filter((r) => toNum(r.pieces) > 0);
export const rejectedPieces = (rejects: Reject[]) => counted(rejects).reduce((sum, r) => sum + toNum(r.pieces), 0);

/**
 * The remarks separate their parts with these signs, and the API reads packing modes such as "Without Nipple" from them
 * by their exact spelling. A reason may hold neither.
 */
const tidyReason = (reason: string) => reason.replace(/[|;:=[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  .replace(/\b(without|only)[ _](nipple|inner|outer)\b/gi, (words) => words.toLowerCase().replace('_', ' '));

export interface RejectTotal { part?: string; pieces: number; reason: string }
/** One line per part, however often it was entered. */
export function rejectTotals(rejects: Reject[]): RejectTotal[] {
  const totals = new Map<string | undefined, { pieces: number; reasons: Set<string> }>();
  counted(rejects).forEach(({ part, pieces, reason }) => {
    const total = totals.get(part) ?? { pieces: 0, reasons: new Set<string>() };
    total.pieces += toNum(pieces);
    if (tidyReason(reason)) total.reasons.add(tidyReason(reason));
    totals.set(part, total);
  });
  return [...totals].map(([part, { pieces, reasons }]) => ({ part, pieces, reason: [...reasons].join(', ') }));
}

/** What still stops the rejection from being saved. `packed` is the output of the batch in pieces. */
export function rejectIssues(rejects: Reject[], parts: RejectPart[], packed: number): string[] {
  const total = rejectedPieces(rejects);
  return [
    counted(rejects).some((r) => !parts.some((p) => p.code === r.part)) && 'Select which part was rejected.',
    rejects.some((r) => !toNum(r.pieces) && r.reason.trim()) && 'Enter the rejected pieces, or clear the rejection reason.',
    ...rejectTotals(rejects).map((r) => {
      const { label, maxPieces } = partOf(parts, r.part) ?? {};
      return maxPieces !== undefined && r.pieces > maxPieces + 0.01
        && `${label}: the rejection (${formatNumber(r.pieces)} PCS) cannot be more than the ${formatNumber(maxPieces)} PCS this batch needs.`;
    }),
    total > packed && `Rejected parts (${formatNumber(total)} PCS) cannot be more than the packed ${formatNumber(packed)} PCS.`,
  ].filter((text): text is string => Boolean(text));
}

const partOf = (parts: RejectPart[], code?: string) => parts.find((p) => p.code === code);
const kilosOf = (total: RejectTotal, parts: RejectPart[]) => total.pieces * (partOf(parts, total.part)?.pieceWeightKg ?? 0);
export const rejectedKg = (rejects: Reject[], parts: RejectPart[]) =>
  Number(rejectTotals(rejects).reduce((sum, r) => sum + kilosOf(r, parts), 0).toFixed(3));

/** `componentRejections` of the API: it takes these pieces from the store of their part, next to what was packed. */
export const rejectPayload = (rejects: Reject[], parts: RejectPart[]) => rejectTotals(rejects).flatMap((total) => {
  const part = partOf(parts, total.part);
  return part ? [{
    itemId: part.id, componentItemCode: part.code, componentItemName: part.name, warehouseId: part.warehouseId,
    quantityPcs: total.pieces, quantityKg: Number(kilosOf(total, parts).toFixed(4)), weightPerPieceKg: part.pieceWeightKg, remarks: total.reason || undefined,
  }] : [];
});

/** " | Part Rejection: 20 PCS (0.21 KG)", for the line of the item. Empty without rejection. */
export function rejectSummary(rejects: Reject[], parts: RejectPart[]) {
  const pieces = rejectedPieces(rejects);
  return pieces > 0 ? ` | Part Rejection: ${pieces} PCS (${rejectedKg(rejects, parts)} KG)` : '';
}
/** The same with its parts and reasons, for the remarks of the batch. */
export function rejectRemarks(rejects: Reject[], parts: RejectPart[]) {
  const totals = rejectTotals(rejects);
  if (!totals.length) return '';
  const reasons = totals.filter((r) => r.reason).map((r) => `${r.part}: ${r.reason}`).join('; ');
  return `${rejectSummary(rejects, parts)} | Reject Detail: ${totals.map((r) => `${r.part}=${r.pieces}`).join(', ')}${reasons && ` | Fault Reasons: ${reasons}`}`;
}

const TAGS = 'Part Rejection|Component Scrap|Reject Detail|Scrap Detail|Fault Reasons|Scrap Reasons';
export const withoutRejects = (remarks: string) => remarks.replace(new RegExp(`\\s*\\|\\s*(?:${TAGS}):[^|]*?(?=\\s*\\||$)`, 'gi'), '');

/** The rejected parts written on a batch. Null when the remarks do not explain the whole rejected quantity. */
export function readRejects(remarks: string, total: number): Reject[] | null {
  const read = (names: string) => remarks.match(new RegExp(`\\b(?:${names}):\\s*([^|\\r\\n]+)`, 'i'))?.[1].trim() ?? '';
  const reasons = new Map(read('Fault Reasons|Scrap Reasons').split(';').map((text): [string, string] => {
    const at = text.indexOf(':');
    return [text.slice(0, Math.max(0, at)).trim(), text.slice(at + 1).trim()];
  }));
  const rejects = [...read('Reject Detail|Scrap Detail').matchAll(/([^,=\s]+)=([\d.]+)/g)]
    .map(([, part, pieces]): Reject => ({ part, pieces: Number(pieces), reason: reasons.get(part) ?? '' }));
  if (!rejects.length) return total > 0 || /(?:Part Rejection|Component Scrap):/i.test(remarks) ? null : [];
  return Math.abs(rejectedPieces(rejects) - total) < 0.011 ? rejects : null;
}
