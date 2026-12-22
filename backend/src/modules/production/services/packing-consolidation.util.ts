import type { ProductionEntry, ProductionEntryNestedItem } from '../entities';

/**
 * ONE Daily Production Entry per Spoke Packing day and shift.
 *
 * Every packing batch stays its own `production_entries` row: its stock
 * postings, SOC, packing mode, nipple completion and Safety Stock transfers all
 * refer to that row. The Daily Production Entry is the production document of
 * the shift, so batches of the same date, division, department, shift and unit
 * are read as one entry, with one line per batch, against ONE daily target.
 *
 * Nothing is rewritten in the database, so past days consolidate the same way
 * as new ones.
 */

/** Rows that consolidate: hand-packing batches of a Spoke Packing department. Alias `pe`. */
export const SPOKE_PACKING_BATCH_SQL =
  "(pe.machine_no ILIKE 'HAND-PACK%' AND pe.department_id IN (SELECT spd.id FROM departments spd WHERE spd.name ILIKE '%spoke%pack%'))";

/** Document key: shared by the batches of one packing shift, the row's own id for every other entry. */
export const PACKING_DOCUMENT_KEY_SQL =
  `(CASE WHEN ${SPOKE_PACKING_BATCH_SQL} THEN CONCAT_WS('|', 'PACK', pe.entry_date::text, pe.division_id::text, ` +
  `pe.department_id::text, pe.shift_id::text, pe.uom_id::text) ELSE pe.id::text END)`;

export const SPOKE_PACKING_MODE_LABELS: Record<string, string> = {
  FULL_SET: 'Full Set',
  OUTER_ONLY: 'Only Outer Packing',
  INNER_ONLY: 'Only Inner Packing',
  WITHOUT_NIPPLE: 'Without Nipple',
};

/** Stored packing mode, else the marker older batches carry in their remarks. */
export function spokePackingModeOf(entry: { packingMode?: unknown; remarks?: unknown }): string {
  const mode = String(entry?.packingMode ?? '').trim().toUpperCase();
  if (mode && mode !== 'FULL_SET') return mode;
  const text = String(entry?.remarks ?? '').toUpperCase();
  if (/OUTER_ONLY|ONLY[_ ]OUTER/.test(text)) return 'OUTER_ONLY';
  if (/INNER_ONLY|ONLY[_ ]INNER/.test(text)) return 'INNER_ONLY';
  return 'FULL_SET';
}

export const spokePackingModeLabel = (mode: string): string =>
  SPOKE_PACKING_MODE_LABELS[mode] || mode.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

/** A packing batch as one line of the consolidated entry. */
export interface PackingBatchLine extends ProductionEntryNestedItem {
  entryId: string;
  entryNumber: string | null;
  batchNo: string | null;
  socNo: string | null;
  packingModeLabel: string;
  packingStyle: string | null;
  cartons: number;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round = (v: number, dp: number) => Math.round(v * 10 ** dp) / 10 ** dp;
const tag = (remarks: unknown, name: string): string | null =>
  String(remarks ?? '').match(new RegExp(`\\b${name}:\\s*([^|\\]\\r\\n]+)`, 'i'))?.[1]?.trim() || null;

/**
 * Cartons written on the batch, else pieces / 1,440. The written figure is the
 * whole batch, so a batch holding several items uses the pieces of each item.
 */
function cartonsOf(remarks: unknown, pcs: number, wholeBatch: boolean): number {
  const written = wholeBatch ? num(tag(remarks, 'Cartons')?.match(/^[\d.]+/)?.[0]) : 0;
  return written > 0 ? written : round(pcs / 1440, 2);
}

function linesOf(entry: ProductionEntry): PackingBatchLine[] {
  const mode = spokePackingModeOf(entry);
  const meta = {
    entryId: entry.id,
    entryNumber: entry.entryNumber ?? null,
    batchNo: tag(entry.remarks, 'Batch'),
    socNo: tag(entry.remarks, 'SOC'),
    packingMode: mode,
    packingModeLabel: spokePackingModeLabel(mode),
    packingStyle: tag(entry.remarks, 'Style'),
    // The target belongs to the shift, never to a line.
    targetQuantity: 0,
  };
  const children = entry.nestedItems ?? [];
  if (children.length > 1) {
    return children.map((c) => ({ ...c, ...meta, cartons: cartonsOf(entry.remarks, num(c.actualQuantity), false) }));
  }
  const item = entry.item as any;
  return [{
    ...meta,
    lineNumber: 0,
    itemId: entry.itemId ?? null,
    itemCode: item?.itemCode ?? null,
    itemName: item?.name ?? null,
    uomCode: (entry.uom as any)?.code ?? null,
    actualQuantity: num(entry.actualQuantity),
    scrapQuantity: num(entry.scrapQuantity),
    weightPerPiece: item?.weightPerPiece ?? null,
    weightPerMeter: item?.weightPerMeter ?? null,
    remarks: entry.remarks,
    cartons: cartonsOf(entry.remarks, num(entry.actualQuantity), true),
  }];
}

const distinct = (values: Array<string | null | undefined>): string[] =>
  [...new Set(values.map((v) => String(v ?? '').trim()).filter(Boolean))];

/** Overtime hours, else the "OT: 2h" that older batches carry in their remarks. */
const overtimeOf = (e: ProductionEntry): number =>
  num(e.overtimeHours) || num(String(e.remarks ?? '').match(/OT:\s*(\d+(?:\.\d+)?)\s*h/i)?.[1]);

const PACKING_SHIFT_HOURS = 8;

/**
 * Hand packing works an 8 hour shift plus its recorded overtime. The "+OT" shift
 * codes plan 12 hours, which already counts 4 hours of overtime nobody recorded.
 */
export function packingPlannedHours(machineNo: unknown, plannedHours: number): number {
  return /^HAND-PACK/i.test(String(machineNo ?? '')) && plannedHours >= 12 ? PACKING_SHIFT_HOURS : plannedHours;
}

/** A hand packing entry as every screen shows it: 8 hours + overtime - downtime. For reading only, never saved. */
export function withPackingShiftHours<T extends ProductionEntry>(entry: T): T {
  if (!/^HAND-PACK/i.test(String(entry.machineNo ?? ''))) return entry;
  const shift = entry.shift as { plannedHours?: unknown } | null | undefined;
  return Object.assign(entry, {
    // The shift object can be shared between entries, so it is replaced, not changed.
    shift: shift && { ...shift, plannedHours: packingPlannedHours(entry.machineNo, num(shift.plannedHours)) },
    runningHours: round(Math.max(0, PACKING_SHIFT_HOURS + overtimeOf(entry) - num(entry.downtimeHours)), 2),
  });
}

/** Batches of one packing shift, oldest first, as a single Daily Production Entry. */
export function consolidatePackingBatches(batches: ProductionEntry[]): ProductionEntry {
  if (batches.length < 2) return batches[0];
  const lead = batches[0];
  const sum = (pick: (e: ProductionEntry) => unknown) => round(batches.reduce((s, e) => s + num(pick(e)), 0), 4);
  const max = (pick: (e: ProductionEntry) => unknown) => batches.reduce((m, e) => Math.max(m, num(pick(e))), 0);

  const lines = batches.flatMap(linesOf).map((l, i) => ({ ...l, lineNumber: i + 1 }));
  const actual = sum((e) => e.actualQuantity);
  const target = max((e) => e.targetQuantity);
  const cartons = round(lines.reduce((s, l) => s + l.cartons, 0), 2);

  // Pieces-weighted unit weight, so quantity x unit weight equals the sum of the lines.
  const weighed = lines.every((l) => num(l.weightPerPiece) > 0);
  const weightPerPiece = weighed && actual > 0
    ? lines.reduce((s, l) => s + num(l.actualQuantity) * num(l.weightPerPiece), 0) / actual
    : null;
  const itemNames = distinct(lines.map((l) => l.itemName));
  const oneItem = distinct(lines.map((l) => l.itemId)).length === 1;
  const modes = distinct(lines.map((l) => l.packingModeLabel));
  const newest = batches.reduce((a, b) => (new Date(b.updatedAt as any) > new Date(a.updatedAt as any) ? b : a));

  return {
    ...lead,
    machineNo: 'HAND-PACK',
    operatorName: distinct(batches.map((e) => e.operatorName)).join(', '),
    supervisorName: distinct(batches.map((e) => e.supervisorName)).join(', ') || null,
    item: oneItem
      ? lead.item
      : {
          id: lead.itemId,
          itemCode: `${itemNames.length} items`,
          name: itemNames.join(' + '),
          weightPerPiece,
          weightPerMeter: null,
        } as any,
    targetQuantity: target,
    actualQuantity: actual,
    scrapQuantity: sum((e) => e.scrapQuantity),
    processScrapKg: sum((e) => e.processScrapKg),
    // One crew over one shift: hours are the shift's, not a multiple of its batches.
    runningHours: max((e) => e.runningHours),
    overtimeHours: max(overtimeOf),
    // Each batch records its own stops.
    downtimeHours: sum((e) => e.downtimeHours),
    downtimeReasonText: distinct(batches.map((e) => e.downtimeReasonText)).join(', ') || null,
    downtimes: batches.flatMap((e) => (e as any).downtimes ?? []),
    efficiencyPercentage: max((e) => e.efficiencyPercentage),
    achievementPercentage: target > 0 ? round((actual / target) * 100, 2) : 0,
    remarks: `${batches.length} packing batches, ${cartons.toLocaleString('en-US')} CTN: ${modes.join(', ')}`,
    updatedAt: newest.updatedAt,
    updatedBy: newest.updatedBy,
    updatedByName: (newest as any).updatedByName,
    nestedItems: lines,
    packingBatches: batches,
  } as unknown as ProductionEntry;
}
