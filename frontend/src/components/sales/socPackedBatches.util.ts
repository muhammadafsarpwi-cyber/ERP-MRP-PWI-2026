import type { ERPLine } from '../shared/ERPLineItems';
import { lineRequestedGrs, lineSocNo } from '../../utils/socPackingGate';

/** One packing batch of a SOC (GET /sales/deliveries/soc-packed-batches). */
export interface SocPackedBatch {
  /** Production Entry number: batch numbers repeat, this does not. */
  key: string;
  batchNo: string;
  entryNumber: string | null;
  socNo: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  packedAt: string | null;
  packingMode: string;
  packingModeLabel: string;
  packingStyle: string;
  shiftedFromSafetyStock: boolean;
  awaitingNipples: boolean;
  packedCartons: number;
  packedGrs: number;
  packedPcs: number;
  packedNetKg: number;
  dispatchedCartons: number;
  dispatchedGrs: number;
  remainingCartons: number;
  remainingGrs: number;
  remainingPcs: number;
  remainingNetKg: number;
}

/** A delivery line that may name the packed batch it loads. */
export type BatchLine = ERPLine & {
  packedBatchKey?: string | null;
  /** SOC + item the batch was selected for; the batch is ignored once they change. */
  packedBatchFor?: string;
  /** "[Batch: … | … | …]" as saved on the line, kept while batches load. */
  packedBatchTag?: string;
  packingStyle?: string | null;
  packingStyleFor?: string;
  /** Lines split from one SOC line share its balance. */
  orderLineKey?: string;
  /** Quantity before the first batch was selected. */
  untaggedQuantity?: number;
};

export interface PackedBatchIssue {
  lineIds: string[];
  message: string;
  /** A Super Administrator packing override lifts quantity and "must name" rules only. */
  overridable: boolean;
}

const EPS = 0.0001;
const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const fmt = (n: number) => round2(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

export const normalizeSoc = (soc: unknown): string =>
  String(soc ?? '').toUpperCase().replace(/\s+/g, '').replace(/-0+(\d)/g, '-$1');

/** SOC + item of a line or batch ('' when either is missing). */
export const batchScopeOf = (socNo: unknown, itemId: unknown): string => {
  const soc = normalizeSoc(socNo);
  return soc && itemId ? `${soc}__${itemId}` : '';
};
const scopeOfBatch = (b: SocPackedBatch) => batchScopeOf(b.socNo, b.itemId);
export const lineBatchScope = (line: BatchLine): string => batchScopeOf(lineSocNo(line), line.itemId);

/** The line's batch key, ignored once its SOC or item changed. */
export const lineBatchKey = (line: BatchLine): string =>
  line.packedBatchKey && line.packedBatchFor === lineBatchScope(line) ? line.packedBatchKey : '';

const TAG = /\s*\[Batch:\s*([^|\]]*)\|\s*([^|\]]+?)\s*(?:\|\s*([^\]]*?)\s*)?\]/i;

export function parseBatchTag(description: unknown): { batchNo: string; key: string; mode: string; tag: string } | null {
  const m = String(description ?? '').match(TAG);
  return m ? { batchNo: m[1].trim(), key: m[2].trim().toUpperCase(), mode: (m[3] || '').trim(), tag: m[0].trim() } : null;
}

export const stripBatchTag = (description: unknown): string => String(description ?? '').replace(TAG, '').trim();

/** "Only Outer Packing, batch PKG-2026-0001 (PE-2026-06210)", for challan and gate pass. */
export function batchTagText(description: unknown): string {
  const t = parseBatchTag(description);
  return t ? `${t.mode ? `${t.mode}, ` : ''}batch ${t.batchNo || t.key}${t.batchNo && t.batchNo !== t.key ? ` (${t.key})` : ''}` : '';
}

/** Tag saved in the line description, after the [SOC: …] tag ('' without a batch). */
export const lineBatchTag = (line: BatchLine): string => (lineBatchKey(line) ? ` ${line.packedBatchTag}` : '');

const clean = (v: string) => v.replace(/[|\]\r\n]/g, ' ').trim();
const tagOf = (b: SocPackedBatch) => `[Batch: ${clean(b.batchNo)} | ${b.key} | ${clean(b.packingModeLabel)}]`;

const grsPerCarton = (b: SocPackedBatch) => (b.packedCartons > 0 && b.packedGrs > 0 ? b.packedGrs / b.packedCartons : 10);
export const lineCartons = (line: BatchLine, b: SocPackedBatch) => round2((lineRequestedGrs(line) ?? 0) / grsPerCarton(b));

/** The line with a new quantity given in GRS, in its own unit, with its total recalculated. */
function withGrs(line: BatchLine, grs: number): BatchLine {
  const unit = String(line.uomCode || 'GRS').trim().toUpperCase();
  const size = Number(line.packagingSize) || 0;
  const quantity =
    unit === 'PCS' || unit === 'PC' || unit === 'EA' ? Math.round(grs * 144)
      : unit === 'CTN' || unit === 'CARTON' ? round2(grs / (size > 0 ? size : 10))
        : round2(grs);
  return withQuantity(line, quantity);
}

function withQuantity(line: BatchLine, quantity: number): BatchLine {
  const size = Number(line.packagingSize) || 0;
  const net = quantity * (Number(line.rate) || 0) * (1 - (Number(line.discountPercent) || 0) / 100);
  return {
    ...line,
    quantity,
    packageQuantity: size > 1 ? round2(quantity / size) : quantity,
    lineTotal: round2(net * (1 + (Number(line.taxPercent ?? 18)) / 100)),
  };
}

export const orderLineKeyOf = (line: BatchLine) => line.orderLineKey || line.id;

/** Balance of the SOC line not yet used by the lines split from it, in GRS (null = no SOC balance). */
function roomGrs(lines: BatchLine[], line: BatchLine, exceptId?: string): number | null {
  if (line.orderBalance === undefined || line.orderBalance === null) return null;
  const balance = lineRequestedGrs({ ...line, quantity: line.orderBalance });
  if (balance === null) return null;
  const used = lines
    .filter((l) => l.id !== exceptId && orderLineKeyOf(l) === orderLineKeyOf(line))
    .reduce((s, l) => s + (lineRequestedGrs(l) ?? 0), 0);
  return Math.max(0, balance - used);
}

/**
 * Adds a batch to the delivery: the SOC item's line without a batch takes it,
 * otherwise a new line is split from its siblings. Loads what the batch has
 * left, up to the open SOC balance.
 */
export function selectBatch(lines: BatchLine[], batch: SocPackedBatch): BatchLine[] {
  const scope = scopeOfBatch(batch);
  const siblings = lines.filter((l) => lineBatchScope(l) === scope);
  if (siblings.length === 0 || batch.awaitingNipples || siblings.some((l) => lineBatchKey(l) === batch.key)) return lines;
  const open = siblings.find((l) => !lineBatchKey(l));
  const base = open ?? siblings[siblings.length - 1];
  const room = roomGrs(lines, base, open?.id);
  const grs = room !== null && room > EPS ? Math.min(batch.remainingGrs, room) : batch.remainingGrs;
  const next = withGrs({
    ...base,
    id: open ? open.id : `line-batch-${batch.key}-${Date.now()}`,
    orderLineKey: orderLineKeyOf(base),
    untaggedQuantity: open ? Number(open.quantity) || 0 : base.untaggedQuantity,
    packedBatchKey: batch.key,
    packedBatchFor: scope,
    packedBatchTag: tagOf(batch),
    packingStyle: batch.packingStyle,
    packingStyleFor: `${lineSocNo(base).toUpperCase()}__${base.itemId}`,
  }, grs);
  if (open) return lines.map((l) => (l.id === open.id ? next : l));
  const at = lines.indexOf(base) + 1;
  return [...lines.slice(0, at), next, ...lines.slice(at)];
}

/** Removes a batch; the last line of a SOC line stays, without a batch and with its earlier quantity. */
export function deselectBatch(lines: BatchLine[], batch: SocPackedBatch): BatchLine[] {
  const line = lines.find((l) => lineBatchKey(l) === batch.key);
  if (!line) return lines;
  if (lines.some((l) => l.id !== line.id && orderLineKeyOf(l) === orderLineKeyOf(line))) {
    return lines.filter((l) => l.id !== line.id);
  }
  const restored = withQuantity(line, line.untaggedQuantity ?? line.orderBalance ?? line.quantity);
  return lines.map((l) => (l.id === line.id
    ? { ...restored, packedBatchKey: null, packedBatchFor: undefined, packedBatchTag: undefined, packingStyle: null, packingStyleFor: undefined }
    : l));
}

export function setBatchCartons(lines: BatchLine[], batch: SocPackedBatch, cartons: number): BatchLine[] {
  return lines.map((l) => (lineBatchKey(l) === batch.key ? withGrs(l, Math.max(0, cartons) * grsPerCarton(batch)) : l));
}

/** SOC items ready in two or more packing modes: their lines must name a batch. */
export function scopesNeedingBatch(batches: SocPackedBatch[]): Set<string> {
  const modes = new Map<string, Set<string>>();
  batches.filter((b) => b.remainingGrs > EPS && !b.awaitingNipples).forEach((b) => {
    const scope = scopeOfBatch(b);
    modes.set(scope, (modes.get(scope) ?? new Set()).add(b.packingMode));
  });
  return new Set([...modes].filter(([, m]) => m.size > 1).map(([scope]) => scope));
}

/** Same rules as the server check on save and confirm. */
export function findBatchIssues(lines: BatchLine[], batches: SocPackedBatch[]): PackedBatchIssue[] {
  const issues: PackedBatchIssue[] = [];
  const byKey = new Map(batches.map((b) => [b.key, b]));
  const needing = scopesNeedingBatch(batches);
  const requested = new Map<string, { grs: number; lineIds: string[] }>();
  lines.forEach((l) => {
    const grs = lineRequestedGrs(l);
    const label = `${l.itemCode || l.itemName || 'Item'}, ${lineSocNo(l)}`;
    const key = lineBatchKey(l);
    if (key && grs !== null && grs <= 0) {
      issues.push({ lineIds: [l.id], overridable: false, message: `${label}: enter the cartons to dispatch from batch ${key}, or clear its tick.` });
      return;
    }
    if (grs === null || grs <= 0) return;
    if (!key) {
      if (needing.has(lineBatchScope(l))) {
        issues.push({ lineIds: [l.id], overridable: true, message: `${label}: cartons are ready in more than one packing mode. Select the packed batch to load.` });
      }
      return;
    }
    const batch = byKey.get(key);
    if (!batch || scopeOfBatch(batch) !== lineBatchScope(l) || batch.awaitingNipples) {
      issues.push({ lineIds: [l.id], overridable: false, message: `${label}: packed batch ${key} is not available for dispatch. Select another batch.` });
      return;
    }
    const cur = requested.get(key) || { grs: 0, lineIds: [] };
    cur.grs += grs;
    cur.lineIds.push(l.id);
    requested.set(key, cur);
  });
  requested.forEach(({ grs, lineIds }, key) => {
    const b = byKey.get(key)!;
    if (round2(grs) <= b.remainingGrs + 0.01) return;
    issues.push({
      lineIds,
      overridable: true,
      message: `${b.packingModeLabel}, batch ${b.batchNo}: ${fmt(grs)} GRS entered, but only ${fmt(b.remainingGrs)} GRS (${fmt(b.remainingCartons)} CTN) is left.`,
    });
  });
  return issues;
}
