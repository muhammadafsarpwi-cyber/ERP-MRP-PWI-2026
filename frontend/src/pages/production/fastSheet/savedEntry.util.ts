import { nameCode } from '../../../components/sales/SheetGuide';
import { lookupComponentWeightPerPieceKg } from '../packing/HandPackingEntry';
import { formatNumber, toNum } from '../../../utils/numberFormat';
import { formatPktDateTime, type ReportSection, type SalesAnalyticsReport } from '../../sales/salesAnalyticsExport';
import { calculateCut, showDate, showRef, type CuttingEntry } from '../cutting/cutData';
import { buildDailyProductionReport, type ReportLine, type ReportRowSource } from '../entries/dailyProductionReport';
import { round2 } from '../entries/downtimeHours';
import { reasonFields, savedReason } from '../entries/downtimeReasons';
import { splitEntryItemLines } from '../entries/entryLines';
import { entryOvertimeHours, manHours } from '../entries/overtimeHours';
import { shiftPlanHours } from '../entries/packingHours';
import { checkProductionScrap, expectsProcessScrap, productionQtyToKg } from '../entries/ScrapEntryWarnings';
import { formatShiftLabel, isHandPackingRow } from '../shiftLabel';
import { isPackaging, partKind, PART_NAMES } from './packingSheet.util';
import {
  noReject, readRejects, rejectIssues, rejectPayload, rejectRemarks, rejectSummary, rejectTotals, rejectedPieces, withoutRejects, type Reject, type RejectPart,
} from './packReject.util';
import {
  dutyHours, hoursWith, joinRemarks, minutesText, outputQuantity, ownDowntime, readSplit, rejectedOf, rejectedQuantity, rejectionLimitIssues, rejectionLineIssues, rejectionSplit,
  rejectionTotals, shiftMinutes, splitRemarks,
  type Hours, type MachineRow, type RejectionLine,
} from './fastSheet.util';

// ─── API shapes (GET /production/entries/:id and /posted-consumption) ────────

interface EntryItem {
  id: string; itemCode: string; name: string; weightPerPiece?: number | null; weightPerMeter?: number | null; piecesPerKg?: number | null;
  baseUom?: { code?: string } | null;
  productionInItem?: EntryItem | null; productionInItem2?: EntryItem | null; productionInItem3?: EntryItem | null;
}
interface SavedLine {
  id?: string; lineNumber?: number | string; entryKind?: string; itemId: string; uomId: string;
  item?: EntryItem | null; uom?: { code?: string } | null; sourceWarehouseId?: string | null; sourceWarehouse?: { name?: string } | null;
  targetQuantity?: number | string; actualQuantity?: number | string; scrapQuantity?: number | string; runningHours?: number | string;
  routingCode?: string | null; remarks?: string | null;
}
interface SavedStop {
  lineNumber?: number; downtimeHours: number | string; remarks?: string | null;
  downtimeReasonId?: string | null; downtimeReasonText?: string | null; downtimeReason?: { name?: string } | null;
}
export interface SavedEntry extends Omit<ReportRowSource, 'item' | 'downtimes'> {
  id: string; entryNumber: string | null; entryDate: string; isActive?: boolean;
  divisionId: string; departmentId: string; shiftId: string;
  machineId?: string | null; machineNo: string; operatorName: string; supervisorName: string | null;
  itemId: string; uomId: string; item?: EntryItem | null;
  warehouseId: string | null; warehouse?: { name?: string } | null;
  rawMaterialWarehouseId?: string | null; rawMaterialWarehouse?: { name?: string } | null;
  inventoryReferenceId?: string | null; packingMode?: string | null;
  downtimeReasonId?: string | null; downtimeReason?: { name?: string } | null;
  items?: SavedLine[]; componentItems?: SavedLine[]; downtimes?: SavedStop[];
  createdAt: string; updatedAt: string;
}
export interface PostedConsumption {
  consumption: Array<{ itemId: string; warehouseId: string; itemCode: string; itemName: string; quantity: number | string }>;
  nippleManagedByCompletion: boolean;
}
type Ref = { id: string; name: string };

// ─── What is on the entry ────────────────────────────────────────────────────

export type SavedKind = 'machine' | 'packing' | 'cutting';
/** Same tag as CUT_TO_LENGTH_TAG in the API. */
export const kindOf = (entry: SavedEntry): SavedKind => (
  entry.remarks?.startsWith('[CUT TO LENGTH]') ? 'cutting' : isHandPackingRow(entry) ? 'packing' : 'machine');

export const unitOf = (entry: SavedEntry) => entry.uom?.code ?? entry.item?.baseUom?.code ?? '';
export const machineOf = (entry: SavedEntry) => entry.machine?.machineCode ?? entry.machineNo;
export const shiftOf = (entry: SavedEntry) =>
  formatShiftLabel(entry.shift, { overtimeHours: entryOvertimeHours(entry), handPacking: isHandPackingRow(entry) });
export const processScrapExpected = (entry: SavedEntry) => expectsProcessScrap(entry.department?.name, entry.item?.itemCode, entry.machineNo);
export const isPosted = (entry: SavedEntry) => Boolean(entry.inventoryReferenceId);

/** What was made, main item first. Old entries without lines hold it on the entry itself. */
export function outputLines(entry: SavedEntry): SavedLine[] {
  const { outputs } = splitEntryItemLines(entry.items);
  if (outputs.length) return [...outputs].sort((a, b) => toNum(a.lineNumber) - toNum(b.lineNumber));
  const { itemId, uomId, item, uom, targetQuantity, actualQuantity, scrapQuantity, runningHours } = entry;
  return [{ itemId, uomId, item, uom, targetQuantity, actualQuantity, scrapQuantity, runningHours, lineNumber: 1 }];
}

export const tagOf = (remarks: string | null | undefined, name: string) =>
  remarks?.match(new RegExp(`\\b${name}:\\s*([^|\\]\\r\\n]+)`, 'i'))?.[1].trim();

const REJECTION_TAG = /(?:^|\|)\s*Rejection Remarks:\s*([^|]*)/i;
const rejectionNote = (remarks?: string | null) => remarks?.match(REJECTION_TAG)?.[1].trim() ?? '';
/** The server adds the rejection text again on every save, so it never travels inside the remarks. */
export const withoutRejectionNote = (remarks?: string | null) =>
  (remarks ?? '').replace(new RegExp(REJECTION_TAG, 'gi'), '').replace(/^\s*\|\s*/, '').trim();
/** What the operator wrote, with the rejected PVC of a Spiral entry and the reason for the rejection apart from it. */
export const savedRemarks = (entry: SavedEntry) => splitRemarks(withoutRejectionNote(entry.remarks));

/** One category is its name; several carry their quantities, as the batch save writes them. */
const rejectionText = (rejections: RejectionLine[], unit: string) => {
  const lines = rejectionTotals(rejections);
  return lines.length > 1 ? lines.map((r) => `${r.category} (${round2(r.quantity)} ${unit})`).join(', ') : lines[0]?.category ?? '';
};
const codesOf = (entry: SavedEntry) => outputLines(entry).map((l) => l.item?.itemCode);

/**
 * "Head Crack (12 PCS), Bent Wire (8 PCS)" as lines. A packing batch lists its rejected parts: "WIP-SPL-001=5, WIP-SPL-002=5".
 * Free text, or figures that no longer add up, stay one line with the whole quantity.
 */
export function savedRejections(entry: SavedEntry): RejectionLine[] {
  const total = toNum(entry.scrapQuantity);
  if (total <= 0) return [];
  const text = rejectionNote(entry.remarks);
  // By item, unless the rejection was changed elsewhere since: then the two no longer agree.
  const split = readSplit(entry.remarks ?? '', codesOf(entry));
  if (split.length && rejectionText(split, unitOf(entry)) === text && Math.abs(split.reduce((all, r) => all + (r.quantity ?? 0), 0) - total) < 0.011) return split;
  const parts = isHandPackingRow(entry) ? tagOf(entry.remarks, 'Reject Detail') : undefined;
  const found = parts ? parts.matchAll(/([^,=\s]+)=([\d.]+)/g) : text.matchAll(/\s*(.+?)\s*\((\d[\d.,]*)\s*[A-Za-z]+\)\s*(?:,|$)/g);
  const lines = [...found].map(([, category, quantity]) => ({ category, quantity: Number(quantity.replace(/,/g, '')) }));
  const sum = lines.reduce((all, line) => all + line.quantity, 0);
  return lines.length > (parts ? 0 : 1) && Math.abs(sum - total) < 0.011 ? lines : [{ category: text.replace(/\s+/g, ' ').slice(0, 100), quantity: total }];
}

/** "Head Crack · [WIP-CS-002]" where the entry holds several items and says which one it was. */
export const rejectionName = (r: RejectionLine, lines: SavedLine[]) =>
  nameCode(r.category || 'Reason not recorded', lines.length > 1 && r.output !== undefined ? lines[r.output]?.item?.itemCode : undefined);

const minutesOf = (hours: unknown) => Math.round(toNum(hours) * 60);

/** Every stop of the entry. Old entries hold a single one without a line of its own. */
export const savedDowntimes = (entry: SavedEntry): Array<{ reason?: string; minutes: number }> => {
  const lines = (entry.downtimes ?? []).filter((d) => toNum(d.downtimeHours) > 0);
  if (lines.length) return lines.map((d) => ({ reason: savedReason(d), minutes: minutesOf(d.downtimeHours) }));
  return toNum(entry.downtimeHours) > 0 ? [{ reason: savedReason(entry), minutes: minutesOf(entry.downtimeHours) }] : [];
};

export interface Material { key: string; name: string; code: string; quantity: number | null; unit: string; store: string }

/** What the entry took out of stock, from the ledger. An entry that posted nothing shows the material its item is made from. */
export function materialsOf(entry: SavedEntry, posted: PostedConsumption | null, stores: Ref[], unitById: (itemId: string) => string | undefined): Material[] {
  const inputs = [...splitEntryItemLines(entry.items).inputs, ...(entry.componentItems ?? [])];
  const made = [entry.item?.productionInItem, entry.item?.productionInItem2, entry.item?.productionInItem3].filter((i): i is EntryItem => Boolean(i));
  const unit = (itemId: string) => inputs.find((l) => l.itemId === itemId)?.uom?.code
    ?? made.find((i) => i.id === itemId)?.baseUom?.code ?? unitById(itemId) ?? '';
  const storeName = (id?: string | null) => stores.find((s) => s.id === id)?.name;
  const used = (posted?.consumption ?? []).filter((c) => toNum(c.quantity) > 0);
  if (used.length) {
    return used.map((c) => ({
      key: `${c.itemId}|${c.warehouseId}`, name: c.itemName, code: c.itemCode, quantity: toNum(c.quantity), unit: unit(c.itemId),
      store: storeName(c.warehouseId) ?? 'Store not listed',
    }));
  }
  return made.map((i) => ({
    key: i.id, name: i.name, code: i.itemCode, quantity: null, unit: unit(i.id),
    store: entry.rawMaterialWarehouse?.name ?? storeName(entry.rawMaterialWarehouseId) ?? 'No store recorded',
  }));
}

/** The entry's own line in the daily report, so target, achievement and KG are the figures of the register. */
export function reportLineOf(entry: SavedEntry): ReportLine {
  const lines = outputLines(entry);
  const row: ReportRowSource = {
    ...entry,
    downtimes: savedDowntimes(entry).map((d) => ({ reason: d.reason })),
    nestedItems: lines.map((l) => ({
      lineNumber: toNum(l.lineNumber), itemCode: l.item?.itemCode, itemName: l.item?.name, uomCode: l.uom?.code ?? unitOf(entry),
      actualQuantity: l.actualQuantity, scrapQuantity: l.scrapQuantity, weightPerPiece: l.item?.weightPerPiece, weightPerMeter: l.item?.weightPerMeter,
    })),
  };
  return buildDailyProductionReport([row]).sections[0].lines[0];
}

// ─── Spoke Packing ───────────────────────────────────────────────────────────

const CARTONS = /\bCartons:\s*([\d.]+)\s*\(([\d.]+) Gross \/ ([\d.]+) PCS\)/i;

export interface PackedBatch {
  batchNo: string; customer: string; soc?: string; style: string; mode: string; cartons: number; gross: number; weight?: string;
  /** Why parts were rejected, on the batches that say so. */
  faults?: string;
}

const MODE_NAMES: Record<string, string> = {
  FULL_SET: 'Full Set', INNER_ONLY: 'Only Inner', OUTER_ONLY: 'Only Outer', WITHOUT_NIPPLE: 'Without Nipple',
};

export function packedBatch(entry: SavedEntry): PackedBatch {
  const pieces = toNum(entry.actualQuantity);
  const customer = tagOf(entry.remarks, 'Customer') ?? '';
  const soc = tagOf(entry.remarks, 'SOC');
  const safety = !soc || /SAFETY/i.test(soc);
  return {
    batchNo: tagOf(entry.remarks, 'Batch') ?? entry.machineNo.replace(/^HAND-PACK-?/i, ''),
    customer: safety ? 'Safety Stock' : customer, soc: safety ? undefined : soc,
    style: tagOf(entry.remarks, 'Packing') ?? tagOf(entry.remarks, 'Style') ?? 'Not recorded',
    mode: MODE_NAMES[entry.packingMode ?? 'FULL_SET'] ?? 'Full Set',
    cartons: toNum(tagOf(entry.remarks, 'Cartons')?.match(/^[\d.]+/)?.[0]) || round2(pieces / 1440),
    gross: round2(pieces / 144),
    weight: tagOf(entry.remarks, 'Weight'),
    faults: tagOf(entry.remarks, 'Fault Reasons'),
  };
}

/** The parts of a batch that can be rejected: what it took from stock, without nipples that are added separately. */
export function rejectPartsOf(entry: SavedEntry, posted: PostedConsumption | null, cartons?: number | null): RejectPart[] {
  const saved = rejectTotals(rejectsOf(entry) ?? []);
  const growth = cartons ? cartons / (packedBatch(entry).cartons || cartons) : 1;
  const inputs = [...splitEntryItemLines(entry.items).inputs, ...(entry.componentItems ?? [])];
  const parts = new Map((posted?.consumption ?? []).filter((c) => toNum(c.quantity) > 0 && !isPackaging(c.itemCode, c.itemName)).map((c): [string, RejectPart] => {
    const kind = partKind(c.itemCode, c.itemName);
    const unit = inputs.find((l) => l.itemId === c.itemId)?.uom?.code?.toUpperCase();
    const perUnit = unit === 'PCS' ? 1 : unit === 'GRS' ? 144 : 0;
    // What it took holds the rejection it was saved with.
    const needed = toNum(c.quantity) * perUnit - (saved.find((r) => r.part === c.itemCode)?.pieces ?? 0);
    return [c.itemId, {
      id: c.itemId, code: c.itemCode, name: c.itemName, label: PART_NAMES[kind], warehouseId: c.warehouseId,
      pieceWeightKg: toNum(inputs.find((l) => l.itemId === c.itemId)?.item?.weightPerPiece) || lookupComponentWeightPerPieceKg(c.itemCode, c.itemName),
      maxPieces: perUnit ? needed * growth : undefined,
    }];
  }));
  const separate = posted?.nippleManagedByCompletion || entry.packingMode === 'WITHOUT_NIPPLE';
  return [...parts.values()].filter((p) => !separate || partKind(p.code, p.name) !== 'NIPPLE');
}

const rejectsOf = (entry: SavedEntry) => readRejects(entry.remarks ?? '', toNum(entry.scrapQuantity));

/** Why the rejection of a batch can only be changed in Daily Packing Entry. Null when this sheet can do it. */
export const rejectsLock = (entry: SavedEntry, posted: PostedConsumption | null) => batchLock(entry, posted, 'rejection');

/** The same for its cartons. */
export function cartonsLock(entry: SavedEntry, posted: PostedConsumption | null): string | null {
  const locked = batchLock(entry, posted, 'cartons');
  if (locked) return locked;
  return posted!.nippleManagedByCompletion || entry.packingMode === 'WITHOUT_NIPPLE' || !isPosted(entry) || /WITHOUT[_ ]NIPPLE/i.test(entry.remarks ?? '')
    ? 'The nipples of this batch are handled separately. Change its cartons in Daily Packing Entry.' : null;
}

function batchLock(entry: SavedEntry, posted: PostedConsumption | null, what: 'cartons' | 'rejection'): string | null {
  const remarks = entry.remarks ?? '';
  if (!posted) return `The stock of this batch could not be read, so its ${what} cannot be changed.`;
  const parts = rejectPartsOf(entry, posted);
  if (!rejectsOf(entry)?.every((r) => parts.some((p) => p.code === r.part))) {
    return `The rejected parts of this batch cannot be matched to its material. Change its ${what} in Daily Packing Entry.`;
  }
  // Still waiting for its nipples, the batch holds only its spokes. Once they were added, its stock is no longer this entry's alone.
  const waiting = entry.packingMode === 'WITHOUT_NIPPLE';
  if ((!waiting && (posted.nippleManagedByCompletion || !isPosted(entry))) || /Nipple Stock Deducted|Partial Complet/i.test(remarks)) {
    return `The nipples of this batch are handled separately. Change its ${what} in Daily Packing Entry.`;
  }
  if (/SHIFTED FROM|ALLOCATED FROM|SPLIT FROM/i.test(remarks)) return `This batch came out of Safety Stock. Change its ${what} in Daily Packing Entry.`;
  const [, cartons, , pieces] = remarks.match(CARTONS) ?? [];
  if (outputLines(entry).length !== 1 || !(Number(cartons) > 0) || Number(pieces) !== toNum(entry.actualQuantity)) {
    return 'The cartons and pieces of this batch do not match. Correct it in Daily Packing Entry.';
  }
  return null;
}

const piecesPerCarton = (entry: SavedEntry) => toNum(entry.actualQuantity) / packedBatch(entry).cartons;
export const piecesFor = (entry: SavedEntry, cartons: number) => Math.round(cartons * piecesPerCarton(entry));

/** The API works out the used parts from the cartons in the remarks, so every figure in them follows. */
function packedRemarks(entry: SavedEntry, cartons: number, rejects: Reject[], parts: RejectPart[]) {
  const pieces = piecesFor(entry, cartons);
  const gross = round2(pieces / 144);
  const share = cartons / packedBatch(entry).cartons;
  const line = outputLines(entry)[0].remarks;
  const rejection = { remarks: rejectRemarks(rejects, parts), line: rejectSummary(rejects, parts) };
  const remarks = withoutRejects(entry.remarks ?? '');
  if (share === 1) return { remarks: remarks + rejection.remarks, line: line && withoutRejects(line) + rejection.line };
  return {
    remarks: remarks
      .replace(CARTONS, `Cartons: ${cartons} (${gross} Gross / ${pieces} PCS)`)
      .replace(/\bWeight:\s*([\d.]+)\s*KG/i, (_, kg) => `Weight: ${Number((Number(kg) * share).toFixed(1))} KG`) + rejection.remarks,
    line: line && withoutRejects(line).replace(CARTONS, `Cartons: ${cartons} (${gross} Gross / ${pieces} PCS)`)
      .replace(/^[\d.]+ Cartons \([\d.]+ Gross\)/, `${cartons} Cartons (${gross} Gross)`) + rejection.line,
  };
}

// ─── Editing ─────────────────────────────────────────────────────────────────

export interface EntryDraft {
  row: MachineRow;
  /** Undefined until typed: the running hours then follow the downtime and the overtime. */
  running?: number | null;
  cartons: number | null;
  /** Rejected parts of a packing batch. */
  rejects: Reject[];
}

export function draftOf(entry: SavedEntry): EntryDraft {
  const rejections = savedRejections(entry);
  const carried = savedRemarks(entry);
  const packing = kindOf(entry) === 'packing';
  const rejects = packing ? rejectsOf(entry) : null;
  return {
    row: {
      active: true,
      lines: outputLines(entry).map((l) => ({ itemId: l.itemId, quantity: toNum(l.actualQuantity) })),
      operator: entry.operatorName ?? '', overtimeHours: entryOvertimeHours(entry),
      rejections, noRejection: !rejections.length && !carried.pvcRejectionKg && !carried.rejectionReason,
      processScrapKg: toNum(entry.processScrapKg) || null,
      downtimes: savedDowntimes(entry),
      ...carried,
    },
    cartons: packing ? packedBatch(entry).cartons : null,
    rejects: rejects?.length ? rejects : [noReject()],
  };
}

const plannedOf = (entry: SavedEntry) => shiftPlanHours(entry, toNum(entry.shift?.plannedHours));

/** What the shift holds with the overtime on the sheet. */
export function hoursOf(entry: SavedEntry, { row }: EntryDraft): Hours {
  const hours = hoursWith({ planned: plannedOf(entry), common: 0 }, row.overtimeHours);
  return { ...hours, limit: hours.limit || 24 * 60 };
}

export function runningOf(entry: SavedEntry, draft: EntryDraft): number | null {
  if (draft.running !== undefined) return draft.running;
  const saved = draftOf(entry);
  const stopped = (ownDowntime(draft.row) - ownDowntime(saved.row)) / 60;
  const longer = (hoursOf(entry, draft).shift - hoursOf(entry, saved).shift) / 60;
  return round2(Math.max(0, toNum(entry.runningHours) + longer - stopped));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const tidyRejections = (row: MachineRow) => row.rejections.map((r) => [r.category.trim(), r.quantity, r.output]);

/** Which parts of the entry the draft changes. Only those are sent, so nothing else on the entry moves. */
export function changesOf(entry: SavedEntry, draft: EntryDraft) {
  const saved = draftOf(entry);
  const { row } = draft;
  const changes = {
    quantity: !same(row.lines, saved.row.lines) || draft.cartons !== saved.cartons,
    // Moving rejection to another item changes the material it takes, also when the total stays.
    rejected: row.lines.some((_, i) => Math.abs(rejectedOf(row, i) - rejectedOf(saved.row, i)) > 0.00005),
    parts: !same(rejectTotals(draft.rejects), rejectTotals(saved.rejects)),
    rejection: !same(tidyRejections(row), tidyRejections(saved.row)),
    process: (row.processScrapKg ?? 0) !== (saved.row.processScrapKg ?? 0),
    pvc: (row.pvcRejectionKg ?? 0) !== (saved.row.pvcRejectionKg ?? 0),
    reason: row.rejectionReason.trim() !== saved.row.rejectionReason,
    downtime: !same(row.downtimes, saved.row.downtimes),
    hours: runningOf(entry, draft) !== round2(toNum(entry.runningHours)) || row.overtimeHours !== saved.row.overtimeHours,
    operator: row.operator.trim() !== saved.row.operator.trim(),
    remarks: row.remarks.trim() !== saved.row.remarks,
  };
  return { ...changes, any: Object.values(changes).some(Boolean) };
}

/** What still stops the entry from being saved. Problems it was saved with only count once that part is changed. */
export function draftIssues(entry: SavedEntry, draft: EntryDraft, posted: PostedConsumption | null): string[] {
  const materialRead = Boolean(posted);
  const changed = changesOf(entry, draft);
  const { row } = draft;
  const issues: string[] = [];
  const packing = kindOf(entry) === 'packing';
  if (changed.operator && !row.operator.trim()) issues.push('Enter the operator.');
  if (row.lines.some((l) => l.quantity === null)) issues.push('Enter the output quantity. Use 0 if nothing was produced.');
  if ((changed.quantity || changed.rejected || changed.parts) && !materialRead) {
    issues.push('The material and store of this entry could not be read. Close it and open it again before you change quantities.');
  }
  if (packing && changed.quantity && !(Number(draft.cartons) > 0)) issues.push('Enter the cartons. To remove the batch, delete the entry.');
  if (packing && (changed.quantity || changed.parts)) {
    issues.push(...rejectIssues(draft.rejects, rejectPartsOf(entry, posted, draft.cartons), piecesFor(entry, draft.cartons ?? 0)));
  }

  if (changed.rejection) issues.push(...rejectionLineIssues(row));
  if (!packing && (changed.quantity || changed.rejected)) issues.push(...rejectionLimitIssues(row, outputLines(entry).map((l) => l.item?.name)));
  if (row.processScrapKg && (changed.process || changed.quantity)) {
    const items = outputLines(entry);
    const { error } = checkProductionScrap(row.lines.map((l, i) => ({
      produced: l.quantity ?? 0, rejected: 0, producedKg: productionQtyToKg(l.quantity ?? 0, unitOf(entry), items[i].item ?? undefined),
    })), row.processScrapKg, true);
    if (error) issues.push(error);
  }

  if (changed.downtime && row.downtimes.some((d) => !d.reason || !(Number(d.minutes) > 0))) {
    issues.push('Complete each downtime line with a reason and minutes, or remove it.');
  }
  // A few older entries list stops that never reached the entry itself. The server only knows the entry's figure.
  const down = changed.downtime ? ownDowntime(row) : minutesOf(entry.downtimeHours);
  const running = runningOf(entry, draft);
  const { shift } = hoursOf(entry, draft);
  if (running === null) issues.push('Enter the running hours.');
  else if (shift > 0) {
    const used = Math.round(running * 60) + down;
    const base = dutyHours(plannedOf(entry)) * 60;
    // The server shortens the running hours of an entry with downtime that does not fit its shift. Asking is better than changing them unseen.
    if (used > shift + 1 && (changed.hours || changed.downtime || (changed.any && down > 0))) {
      issues.push(`Running hours and downtime are ${minutesText(used)}, but the shift holds ${minutesText(shift)}. Lower one of them or enter the overtime.`);
    } else if (changed.any && !down && row.overtimeHours > 0 && Math.abs(used - base) < 1) {
      issues.push(`With overtime the shift is ${minutesText(shift)}. Enter ${formatNumber(shift / 60)} running hours, or record the time the machine was stopped.`);
    }
    if (changed.downtime && down >= shift && outputQuantity(row) + rejectedQuantity(row) > 0) {
      issues.push('The machine is down for the whole shift but has output. Correct one of them.');
    }
  }
  return issues;
}

/** Body of PUT /production/entries/:id. The server posts only the difference in stock, and nothing at all when no quantity changed. */
export function updatePayload(entry: SavedEntry, draft: EntryDraft, posted: PostedConsumption | null, reasons: Ref[]): Record<string, unknown> {
  const changed = changesOf(entry, draft);
  const { row } = draft;
  const body: Record<string, unknown> = {};
  const parts = rejectPartsOf(entry, posted);
  const packed = kindOf(entry) === 'packing' && (changed.quantity || changed.parts) ? packedRemarks(entry, draft.cartons!, draft.rejects, parts) : null;

  if (changed.operator) body.operatorName = row.operator.trim();
  if (changed.hours || changed.downtime) body.runningHours = runningOf(entry, draft);
  if (row.overtimeHours !== entryOvertimeHours(entry)) body.overtimeHours = row.overtimeHours;
  if (changed.process) body.processScrapKg = row.processScrapKg ?? 0;

  if (changed.quantity || changed.rejected || changed.parts) {
    const rejected = packed ? rejectedPieces(draft.rejects) : changed.rejected ? Number(rejectedQuantity(row).toFixed(4)) : toNum(entry.scrapQuantity);
    const lines = outputLines(entry);
    // Stock follows the lines, and many older entries hold their rejection on the entry only, or in KG on the line.
    const spread = Math.abs(lines.reduce((sum, l) => sum + toNum(l.scrapQuantity), 0) - rejected) < 0.0001;
    const quantities = packed ? [piecesFor(entry, draft.cartons!)] : row.lines.map((l) => l.quantity ?? 0);
    body.actualQuantity = Number(quantities.reduce((sum, q) => sum + q, 0).toFixed(4));
    body.scrapQuantity = rejected;
    body.items = lines.map((l, i) => ({
      lineNumber: i + 1, id: l.id, itemId: l.itemId, uomId: l.uomId, targetQuantity: toNum(l.targetQuantity), actualQuantity: quantities[i],
      scrapQuantity: changed.rejected ? Number(rejectedOf(row, i).toFixed(4)) : spread ? toNum(l.scrapQuantity) : i === 0 ? rejected : 0,
      runningHours: toNum(l.runningHours), routingCode: l.routingCode ?? undefined, remarks: packed?.line ?? l.remarks ?? undefined,
    }));
    // The rejected parts go with every new quantity: without them the server would put their stock back.
    if (packed) body.componentRejections = rejectPayload(draft.rejects, parts);
    if (entry.warehouseId) body.warehouseId = entry.warehouseId;
    // The material keeps coming from the store it was taken from. The server takes one store per item: the one that gave most.
    const stores = new Map((posted?.consumption ?? []).filter((c) => toNum(c.quantity) > 0)
      .sort((a, b) => toNum(a.quantity) - toNum(b.quantity)).map((c) => [c.itemId, c.warehouseId]));
    if (stores.size) body.componentWarehouses = [...stores].map(([itemId, warehouseId]) => ({ itemId, warehouseId }));
  }

  if (changed.downtime) {
    let minutes = 0;
    const lines = row.downtimes.map((d, i) => {
      const before = round2(minutes / 60);
      minutes += d.minutes ?? 0;
      return { lineNumber: i + 1, ...reasonFields(d.reason!, reasons), downtimeHours: round2(round2(minutes / 60) - before) };
    });
    body.downtimes = lines;
    body.downtimeHours = round2(minutes / 60);
    body.downtimeReasonId = lines[0]?.downtimeReasonId ?? null;
    body.downtimeReason = lines[0]?.downtimeReason ?? null;
  }

  if (packed) body.remarks = packed.remarks;
  else {
    // An "OT: 2h" in the remarks counts as overtime on the server, so it may not contradict the field.
    const remarks = body.overtimeHours === undefined ? row.remarks.trim()
      : row.remarks.trim().replace(/OT:\s*\d+(?:\.\d+)?\s*h/i, `OT: ${row.overtimeHours}h`);
    if (changed.rejection || changed.pvc || changed.reason || remarks !== savedRemarks(entry).remarks) {
      body.remarks = joinRemarks({ ...row, remarks }, rejectionSplit(row, codesOf(entry), unitOf(entry)));
      body.rejectionRemarks = changed.rejection ? rejectionText(row.rejections, unitOf(entry)) : rejectionNote(entry.remarks);
    }
  }
  return body;
}

// ─── Control Cable cuts ──────────────────────────────────────────────────────

export type CutDraft = Pick<CuttingEntry, 'operatorName'> & { outputPcs: number | null; inputMetres: number | null; runningHours: number | null; overtimeHours: number | null; remarks: string };
export const cutDraftOf = (cut: CuttingEntry): CutDraft => ({
  operatorName: cut.operatorName, outputPcs: cut.outputPcs, inputMetres: cut.inputMetres,
  runningHours: cut.runningHours, overtimeHours: cut.overtimeHours, remarks: cut.remarks ?? '',
});
export const cutChanged = (cut: CuttingEntry, draft: CutDraft) => !same(cutDraftOf(cut), draft);
export const cutFigures = (cut: CuttingEntry, draft: CutDraft) => calculateCut({ ...draft, cutLengthMm: cut.cutLengthMm, weightPerMetre: cut.weightPerMetre });

export function cutDraftIssues(cut: CuttingEntry, draft: CutDraft): string[] {
  if (!cutChanged(cut, draft)) return [];
  const { scrapMetres = 0 } = cutFigures(cut, draft);
  return [
    !draft.operatorName.trim() && 'Enter the operator.',
    !draft.outputPcs && 'Enter the output pieces. To remove the cut, delete it in the Cutting Register.',
    !draft.inputMetres ? 'Enter the coil length used.' : scrapMetres < 0 && `The pieces need ${formatNumber(-scrapMetres)} M more than the coil length used.`,
    !draft.runningHours ? 'Enter the running hours.' : (draft.overtimeHours ?? 0) > draft.runningHours && 'Overtime cannot be longer than the running hours.',
  ].filter((text): text is string => Boolean(text));
}

/** Body of PUT /production/cutting-packing/:id. It is always the whole cut; its customer order stays as saved. */
export const cutUpdate = (cut: CuttingEntry, draft: CutDraft) => ({
  entryDate: cut.entryDate, shiftId: cut.shiftId, stationNo: cut.stationNo, warehouseId: cut.warehouseId,
  inputItemId: cut.inputItemId, outputItemId: cut.outputItemId, cutLengthMm: cut.cutLengthMm, weightPerMetre: cut.weightPerMetre, targetPcs: cut.targetPcs,
  operatorName: draft.operatorName.trim(), outputPcs: draft.outputPcs, inputMetres: draft.inputMetres,
  runningHours: draft.runningHours, overtimeHours: draft.overtimeHours ?? 0, remarks: draft.remarks.trim(),
});

// ─── Print and export ────────────────────────────────────────────────────────

/** One entry as Print View, Excel and PDF show it. */
export function entryReport(entry: SavedEntry, materials: Material[], cuts: CuttingEntry[]): SalesAnalyticsReport {
  const kind = kindOf(entry);
  const unit = unitOf(entry);
  const line = reportLineOf(entry);
  const lines = outputLines(entry);
  const rejections = savedRejections(entry);
  const downtimes = savedDowntimes(entry);
  const { remarks, pvcRejectionKg, rejectionReason } = savedRemarks(entry);
  const batch = kind === 'packing' ? packedBatch(entry) : null;
  const crew = entry.shiftCrew;
  const facts: Array<[string, string | undefined | null]> = [
    ['Entry', entry.entryNumber], ['Department', entry.department?.name], [kind === 'machine' ? 'Machine' : 'Station', machineOf(entry)],
    ['Date', showDate(entry.entryDate)], ['Shift', shiftOf(entry)], ['Supervisor', entry.supervisorName], ['Operator', entry.operatorName],
    ['OT (hrs)', formatNumber(entryOvertimeHours(entry))], ['Running hours', formatNumber(entry.runningHours)],
    ['Shift crew', crew?.operators.map((m) => nameCode(m.name, m.code ?? undefined)).join(', ')],
    ['Total manpower OT', crew && manHours(crew.count * crew.overtimeHours)],
    ['Output store', entry.warehouse?.name], ['Saved', formatPktDateTime(new Date(entry.createdAt))],
    ...(batch ? [
      ['Customer', batch.customer], ['SOC', batch.soc], ['Packing', `${batch.mode}, ${batch.style}`],
      ['Cartons', `${formatNumber(batch.cartons)} CTN (${formatNumber(batch.gross)} GRS)`], ['Net weight', batch.weight], ['Rejection reasons', batch.faults],
    ] as Array<[string, string | undefined]> : []),
    ['Rejection remarks', kind === 'machine' ? rejectionReason : null], ['Remarks', kind === 'machine' ? remarks : null],
  ];
  const sections: Array<ReportSection | null> = [
    { title: 'Shift', columns: [{ title: 'Detail' }, { title: 'Value' }], rows: facts.filter(([, v]) => v).map(([k, v]) => [k, v!]), noTotals: true },
    {
      title: 'Output',
      columns: [{ title: 'Item' }, { title: 'Unit' }, { title: 'Output', format: 'qty', total: 'unit', unitColumn: 1 }, { title: 'Target', format: 'qty' }, { title: 'Achieved', format: 'pct' }],
      rows: lines.map((l, i) => [
        nameCode(l.item?.name, l.item?.itemCode), l.uom?.code ?? unit, toNum(l.actualQuantity), i === 0 && kind !== 'packing' ? line.target : '', i === 0 && kind !== 'packing' ? line.achievement : '',
      ]),
    },
    cuts.length ? {
      title: 'Cuts',
      columns: [{ title: 'Cut' }, { title: 'Input coil' }, { title: 'Cut-length item' }, { title: 'Cut size (mm)', format: 'qty' },
        { title: 'Coil used (M)', format: 'qty', total: 'sum' }, { title: 'Output (PCS)', format: 'int', total: 'sum' },
        { title: 'Scrap (M)', format: 'qty', total: 'sum' }],
      rows: cuts.map((c) => [c.entryNumber, showRef(c.inputItem), showRef(c.outputItem), c.cutLengthMm, c.inputMetres, c.outputPcs, c.scrapMetres]),
    } : null,
    {
      title: 'Input material and store',
      columns: [{ title: 'Material' }, { title: 'Store' }, { title: 'Unit' }, { title: 'Used', format: 'qty', total: 'unit', unitColumn: 2 }],
      rows: materials.map((m) => [nameCode(m.name, m.code), m.store, m.unit, m.quantity ?? '']),
    },
    rejections.length ? {
      title: 'Rejection', columns: [{ title: 'Category' }, { title: 'Unit' }, { title: 'Quantity', format: 'qty', total: 'unit', unitColumn: 1 }],
      rows: rejections.map((r) => [rejectionName(r, lines), unit, r.quantity ?? 0]),
    } : null,
    toNum(entry.processScrapKg) > 0 ? {
      title: 'Process scrap', columns: [{ title: 'Type' }, { title: 'KG', format: 'qty' }], rows: [['Process scrap', toNum(entry.processScrapKg)]], noTotals: true,
    } : null,
    pvcRejectionKg ? {
      title: 'PVC rejection', columns: [{ title: 'Type' }, { title: 'KG', format: 'qty' }], rows: [['PVC rejection', pvcRejectionKg]], noTotals: true,
    } : null,
    downtimes.length ? {
      title: 'Downtime', columns: [{ title: 'Reason' }, { title: 'Minutes', format: 'int', total: 'sum' }],
      rows: downtimes.map((d) => [d.reason ?? 'Reason not recorded', d.minutes]),
    } : null,
  ];
  return {
    reportGroup: 'Production', tabTitle: `Production Entry ${entry.entryNumber ?? ''}`.trim(),
    division: entry.division?.name ?? '', period: showDate(entry.entryDate),
    sections: sections.filter((s): s is ReportSection => Boolean(s?.rows.length)),
  };
}
