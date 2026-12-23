import type { ERPLine } from '../shared/ERPLineItems';
import { resolvePackConfig } from '../../pages/sales/orderCommandFilters.util';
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

/** Batches of one SOC item with the same packing mode and packing style, oldest first. */
export interface PackedBatchGroup {
  key: string;
  scope: string;
  packingMode: string;
  packingModeLabel: string;
  packingStyle: string;
  batches: SocPackedBatch[];
}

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

/** Pack unit of a line: CTN for spokes, never CTN for goods sold in meters or kilograms. */
export function linePackUnit(line: BatchLine): string {
  const uom = String(line.uomCode || 'GRS').trim().toUpperCase();
  // PCS and CTN lines are spokes too: their cartons follow the GRS rule.
  const cfg = resolvePackConfig(['PCS', 'PC', 'EA', 'CTN', 'CARTON'].includes(uom) ? 'GRS' : uom, null, line.packagingSize, line.packagingUnit);
  const carton = /^(CTNS?|CARTONS?)$/i.test(cfg.packUnitLabel);
  if (cfg.uomCode === 'M' || cfg.uomCode === 'KG') return carton || !cfg.packUnitLabel ? 'Coils' : cfg.packUnitLabel;
  return cfg.packUnitLabel || 'CTN';
}

/** The line with a new quantity given in GRS, in its own unit, with its total recalculated. */
function withGrs(line: BatchLine, grs: number): BatchLine {
  const unit = String(line.uomCode || 'GRS').trim().toUpperCase();
  const size = Number(line.packagingSize) || 0;
  const quantity =
    unit === 'PCS' || unit === 'PC' || unit === 'EA' ? Math.round(grs * 144)
      // Rounded down, so a carton line never asks for more than its batch holds.
      : unit === 'CTN' || unit === 'CARTON' ? Math.floor((grs / (size > 0 ? size : 10)) * 100 + 1e-6) / 100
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

const styleKeyOf = (style: string) => String(style || '').trim().replace(/\s+/g, ' ').toLowerCase();
const groupKeyOf = (b: SocPackedBatch) => `${scopeOfBatch(b)}__${b.packingMode}__${styleKeyOf(b.packingStyle)}`;

/** One group per SOC item, packing mode and packing style; styles of one mode stay together. */
export function groupPackedBatches(batches: SocPackedBatch[]): PackedBatchGroup[] {
  const groups = new Map<string, PackedBatchGroup>();
  batches.forEach((b) => {
    const key = groupKeyOf(b);
    const group = groups.get(key);
    if (group) group.batches.push(b);
    else {
      groups.set(key, {
        key, scope: scopeOfBatch(b), packingMode: b.packingMode, packingModeLabel: b.packingModeLabel, packingStyle: b.packingStyle, batches: [b],
      });
    }
  });
  const list = [...groups.values()];
  // Same day keeps the server order, which is by entry time.
  list.forEach((g) => g.batches.sort((x, y) => String(x.packedAt || '').localeCompare(String(y.packedAt || ''))));
  const modes = [...new Set(list.map((g) => g.packingMode))];
  return list.sort((x, y) => modes.indexOf(x.packingMode) - modes.indexOf(y.packingMode));
}

const batchLoadGrs = (lines: BatchLine[], b: SocPackedBatch) =>
  lines.filter((l) => lineBatchKey(l) === b.key).reduce((s, l) => s + (lineRequestedGrs(l) ?? 0), 0);
export const batchLoadCartons = (lines: BatchLine[], b: SocPackedBatch) => round2(batchLoadGrs(lines, b) / grsPerCarton(b));

const isOver = (grs: number, b: SocPackedBatch) => round2(grs) > b.remainingGrs + 0.01;

export interface PackedGroupLoad {
  cartons: number;
  grs: number;
  remainingCartons: number;
  remainingGrs: number;
  /** More than the whole group has left. */
  over: boolean;
  /** The group has enough, but one of its batches is asked for more than it has left. */
  uneven: boolean;
}

/** What the delivery lines take from a group. */
export function groupLoad(lines: BatchLine[], group: PackedBatchGroup): PackedGroupLoad {
  const taken = group.batches.map((b) => batchLoadGrs(lines, b));
  const grs = round2(taken.reduce((s, n) => s + n, 0));
  const remainingGrs = round2(group.batches.reduce((s, b) => s + b.remainingGrs, 0));
  const over = grs > remainingGrs + 0.01 * group.batches.length;
  return {
    cartons: round2(group.batches.reduce((s, b, i) => s + taken[i] / grsPerCarton(b), 0)),
    grs,
    remainingCartons: round2(group.batches.reduce((s, b) => s + b.remainingCartons, 0)),
    remainingGrs,
    over,
    uneven: !over && group.batches.some((b, i) => isOver(taken[i], b)),
  };
}

/**
 * Splits a carton total over the batches of a group, oldest first, as GRS per
 * batch key. A batch emptied by the split gives exactly what it has left.
 * Cartons beyond the group's stock go to its newest batch, where the save
 * check reports them.
 */
export function allocateOldestFirst(batches: SocPackedBatch[], cartons: number): Map<string, number> {
  const out = new Map<string, number>();
  const usable = batches.filter((b) => !b.awaitingNipples);
  let rest = Math.max(0, Number(cartons) || 0);
  let last: SocPackedBatch | undefined;
  usable.forEach((b) => {
    if (rest <= 0.005 || b.remainingCartons <= 0 || b.remainingGrs <= EPS) return;
    const take = Math.min(rest, b.remainingCartons);
    out.set(b.key, take >= b.remainingCartons - 0.005 ? b.remainingGrs : Math.min(b.remainingGrs, take * grsPerCarton(b)));
    rest -= take;
    last = b;
  });
  const extra = last ?? usable[usable.length - 1];
  if (rest > 0.005 && extra) out.set(extra.key, (out.get(extra.key) || 0) + rest * grsPerCarton(extra));
  return out;
}

/**
 * Loads GRS of a batch on one SOC line. The delivery line that already holds
 * the batch is kept; otherwise the SOC line's delivery line without a batch
 * takes it, or a new line is split from its siblings.
 */
function loadBatch(lines: BatchLine[], batch: SocPackedBatch, orderKey: string, grs: number): BatchLine[] {
  const scope = scopeOfBatch(batch);
  const siblings = lines.filter((l) => lineBatchScope(l) === scope && orderLineKeyOf(l) === orderKey);
  if (siblings.length === 0) return lines;
  const own = siblings.filter((l) => lineBatchKey(l) === batch.key);
  if (own.length > 0) {
    return lines.filter((l) => !own.includes(l) || l === own[0]).map((l) => (l === own[0] ? withGrs(l, grs) : l));
  }
  const open = siblings.find((l) => !lineBatchKey(l));
  const base = open ?? siblings[siblings.length - 1];
  const next = withGrs({
    ...base,
    id: open ? open.id : `line-batch-${batch.key}-${orderKey}-${Date.now()}`,
    orderLineKey: orderKey,
    untaggedQuantity: open ? Number(open.quantity) || 0 : base.untaggedQuantity,
    packedBatchKey: batch.key,
    packedBatchFor: scope,
    packedBatchTag: tagOf(batch),
    packingStyle: batch.packingStyle,
    packingStyleFor: `${lineSocNo(base).toUpperCase()}__${base.itemId}`,
  }, grs);
  if (open) return lines.map((l) => (l === open ? next : l));
  const at = lines.indexOf(base) + 1;
  return [...lines.slice(0, at), next, ...lines.slice(at)];
}

/** Removes a batch line; the last line of a SOC line stays, without a batch and with its earlier quantity. */
function unloadLine(lines: BatchLine[], line: BatchLine): BatchLine[] {
  if (lines.some((l) => l !== line && orderLineKeyOf(l) === orderLineKeyOf(line))) return lines.filter((l) => l !== line);
  const restored = withQuantity(line, line.untaggedQuantity ?? line.orderBalance ?? line.quantity);
  return lines.map((l) => (l === line
    ? { ...restored, packedBatchKey: null, packedBatchFor: undefined, packedBatchTag: undefined, packingStyle: null, packingStyleFor: undefined }
    : l));
}

/**
 * Sets the cartons taken from a group: oldest batches first, one delivery line
 * per batch used. An item the SOC lists more than once fills its SOC lines in
 * order, each up to its open balance; anything beyond them goes to the last one.
 */
export function setGroupCartons(lines: BatchLine[], group: PackedBatchGroup, cartons: number): BatchLine[] {
  const siblings = lines.filter((l) => lineBatchScope(l) === group.scope);
  if (siblings.length === 0) return lines;
  const inGroup = new Set(group.batches.map((b) => b.key));
  const room = new Map<string, number>();
  siblings.forEach((l) => {
    const key = orderLineKeyOf(l);
    if (room.has(key)) return;
    const balance = l.orderBalance === undefined || l.orderBalance === null ? null : lineRequestedGrs({ ...l, quantity: l.orderBalance });
    const used = siblings
      .filter((x) => orderLineKeyOf(x) === key && lineBatchKey(x) && !inGroup.has(lineBatchKey(x)))
      .reduce((s, x) => s + (lineRequestedGrs(x) ?? 0), 0);
    room.set(key, balance === null ? Infinity : Math.max(0, balance - used));
  });
  const orderKeys = [...room.keys()];

  const plan: Array<{ batch: SocPackedBatch; orderKey: string; grs: number }> = [];
  const shares = allocateOldestFirst(group.batches, cartons);
  group.batches.forEach((batch) => {
    let rest = shares.get(batch.key) ?? 0;
    orderKeys.forEach((orderKey, i) => {
      const grs = i === orderKeys.length - 1 ? rest : Math.min(rest, room.get(orderKey)!);
      // A share too small for the line's unit would leave an empty delivery line.
      if (grs <= EPS || withGrs(siblings[0], grs).quantity <= 0) return;
      plan.push({ batch, orderKey, grs });
      room.set(orderKey, room.get(orderKey)! - grs);
      rest -= grs;
    });
  });

  // Load before unloading, so a SOC line never loses its last delivery line in between.
  const loaded = plan.reduce((cur, p) => loadBatch(cur, p.batch, p.orderKey, p.grs), lines);
  const planned = new Set(plan.map((p) => `${p.batch.key}__${p.orderKey}`));
  return loaded
    .filter((l) => inGroup.has(lineBatchKey(l)) && !planned.has(`${lineBatchKey(l)}__${orderLineKeyOf(l)}`))
    .reduce(unloadLine, loaded);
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
      issues.push({ lineIds: [l.id], overridable: false, message: `${label}: enter the quantity to dispatch from batch ${key}, or remove the line.` });
      return;
    }
    if (grs === null || grs <= 0) return;
    if (!key) {
      if (needing.has(lineBatchScope(l))) {
        issues.push({ lineIds: [l.id], overridable: true, message: `${label}: packed stock is ready in more than one packing mode. Enter the ${linePackUnit(l)} to load for each packing mode.` });
      }
      return;
    }
    const batch = byKey.get(key);
    if (!batch || scopeOfBatch(batch) !== lineBatchScope(l) || batch.awaitingNipples) {
      issues.push({ lineIds: [l.id], overridable: false, message: `${label}: packed batch ${key} is not available for dispatch. Remove this line and load the item again.` });
      return;
    }
    const cur = requested.get(key) || { grs: 0, lineIds: [] };
    cur.grs += grs;
    cur.lineIds.push(l.id);
    requested.set(key, cur);
  });
  const groups = new Map(groupPackedBatches(batches).map((g) => [g.key, g]));
  const reported = new Set<string>();
  requested.forEach(({ grs, lineIds }, key) => {
    const b = byKey.get(key)!;
    if (!isOver(grs, b)) return;
    const group = groups.get(groupKeyOf(b))!;
    if (reported.has(group.key)) return;
    reported.add(group.key);
    const load = groupLoad(lines, group);
    const unit = linePackUnit(lines.find((l) => l.id === lineIds[0])!);
    const name = [b.packingModeLabel, b.packingStyle].filter(Boolean).join(', ');
    issues.push({
      lineIds: group.batches.flatMap((x) => requested.get(x.key)?.lineIds ?? []),
      overridable: true,
      message: load.uneven
        ? `${name}: batch ${b.batchNo} is asked for more than it has left. Use "Spread over batches" to load the oldest batches first.`
        : `${name}: ${fmt(load.cartons)} ${unit} (${fmt(load.grs)} GRS) entered, but only ${fmt(load.remainingCartons)} ${unit} (${fmt(load.remainingGrs)} GRS) is left.`,
    });
  });
  return issues;
}
