import apiService from '../../../services/api';
import { formatNumber, toNum } from '../../../utils/numberFormat';
import { fetchAllCuts, type CuttingEntry } from '../cutting/cutData';
import { buildDailyProductionReport, type DailyProductionReport, type ReportNestedSource, type ReportRowSource, type ShiftLine } from '../entries/dailyProductionReport';
import { computeLockedPackingTarget } from '../packing/packingTargetConfig';
import { formatShiftLabel, isHandPackingRow, withShiftTimes, type ShiftLike } from '../shiftLabel';
import type { CutView } from './cuttingSheet.util';
import {
  hoursWith, outputQuantity, ownDowntime, proratedTarget, rejectedOf, rejectedQuantity,
  type Hours, type Rows, type SheetItem, type SheetMachine, type ShiftRun,
} from './fastSheet.util';
import type { PackView } from './packingSheet.util';

/** One department's shift: what a WhatsApp Summary covers. */
export interface ShiftScope { divisionId: string; departmentId: string; shiftId: string; /** YYYY-MM-DD */ date: string }

const fetchPosted = async ({ date, ...scope }: ShiftScope) => (await apiService.get<{ data: ReportRowSource[] }>(
  '/production/entries', { ...scope, dateFrom: date, dateTo: date, page: 1, limit: 1000 }, { silent: true })).data;

type PostedRow = ReportRowSource & { entryNumber?: string | null };
type OperatorName = (name?: string) => string;
const tagOf = (remarks: string | null | undefined, name: string) => remarks?.match(new RegExp(`\\b${name}:\\s*([^|\\r\\n]+)`, 'i'))?.[1].trim();
const distinct = (names: Array<string | null | undefined>) => [...new Set(names.map((n) => n?.trim()).filter(Boolean))].join(', ');

/** A packing batch with its own operator. The register sends the batches of a shift as one entry. */
const batchLines = (row: ReportRowSource, operatorName: OperatorName): ShiftLine[] => (row.packingBatches?.length
  ? row.packingBatches.flatMap((batch) => batchLines(batch, operatorName))
  : [{
    name: [tagOf(row.remarks, 'Batch') ?? 'New batch', row.item?.name].filter(Boolean).join(' '), itemCode: row.item?.itemCode,
    quantity: `${formatNumber(toNum(row.remarks?.match(/\bCartons:\s*([\d.]+)/i)?.[1]) || toNum(row.actualQuantity) / 1440)} CTN · ${formatNumber(row.actualQuantity)} PCS`
      + `${toNum(row.scrapQuantity) > 0 ? ` · Rejected ${formatNumber(row.scrapQuantity)} PCS` : ''}`,
    operator: operatorName(row.operatorName),
  }]);

/** The cuts behind the daily cutting entries of the shift: only they know who cut what, and who supervised. */
async function withCuts(rows: PostedRow[], scope: ShiftScope, operatorName: OperatorName): Promise<PostedRow[]> {
  if (!rows.some((row) => row.remarks?.startsWith('[CUT TO LENGTH]'))) return rows;
  const cuts = await fetchAllCuts({ dateFrom: scope.date, dateTo: scope.date, shiftId: scope.shiftId }).catch(() => null);
  // The daily entries still name every operator of a station.
  if (!cuts) return rows;
  const lineOf = (cut: CuttingEntry): ShiftLine => ({
    name: `${cut.stationNo} ${cut.outputItem?.name ?? cut.entryNumber}`, itemCode: cut.outputItem?.code, quantity: `${formatNumber(cut.outputPcs)} PCS`,
    operator: cut.operatorName.split('/').map((name) => operatorName(name.trim())).join('/'),
  });
  return rows.map((row) => {
    const own = row.entryNumber ? cuts.filter((cut) => cut.dailyEntryNumber === row.entryNumber) : [];
    return own.length ? { ...row, shiftLines: own.map(lineOf), supervisorName: row.supervisorName || distinct(own.map((cut) => tagOf(cut.remarks, 'Supervisor'))) } : row;
  });
}

const sum = (rows: ReportRowSource[], pick: (row: ReportRowSource) => unknown) => rows.reduce((total, row) => total + toNum(pick(row) as number), 0);
const most = (rows: ReportRowSource[], pick: (row: ReportRowSource) => unknown) => rows.reduce((max, row) => Math.max(max, toNum(pick(row) as number)), 0);

/** The packing batches of one shift as one entry with one target, the way the register reads them. */
function mergeBatches(rows: ReportRowSource[]): ReportRowSource {
  const nested = rows.flatMap((row): ReportNestedSource[] => (row.nestedItems && row.nestedItems.length > 1 ? row.nestedItems : [{
    itemCode: row.item?.itemCode, itemName: row.item?.name, uomCode: row.uom?.code, actualQuantity: row.actualQuantity, scrapQuantity: row.scrapQuantity,
    weightPerPiece: row.item?.weightPerPiece, weightPerMeter: row.item?.weightPerMeter,
    cartons: toNum(row.remarks?.match(/\bCartons:\s*([\d.]+)/i)?.[1]) || toNum(row.actualQuantity) / 1440,
  }]));
  const names = [...new Set(rows.map((row) => row.item?.name))];
  return {
    ...rows[0],
    machineNo: 'HAND-PACK', packingBatches: rows, supervisorName: distinct(rows.map((row) => row.supervisorName)),
    operatorName: [...new Set(rows.map((row) => row.operatorName?.trim()).filter(Boolean))].join(', '),
    item: names.length === 1 ? rows[0].item : { name: names.join(' + '), itemCode: `${names.length} items` },
    nestedItems: nested.map((line, i) => ({ ...line, lineNumber: i + 1 })),
    targetQuantity: most(rows, (r) => r.targetQuantity), targetPerHour: null,
    actualQuantity: sum(rows, (r) => r.actualQuantity), scrapQuantity: sum(rows, (r) => r.scrapQuantity), processScrapKg: sum(rows, (r) => r.processScrapKg),
    downtimeHours: sum(rows, (r) => r.downtimeHours), downtimes: rows.flatMap((r) => r.downtimes ?? []), downtimeReasonText: null,
    runningHours: most(rows, (r) => r.runningHours), overtimeHours: most(rows, (r) => r.overtimeHours),
  };
}

/** Everything posted for the shift, with what is still only on the sheet. Null when there is nothing yet. */
export async function shiftReport(
  scope: ShiftScope, shifts: ShiftLike[], operatorName: (name?: string) => string, drafts: ReportRowSource[] = [],
): Promise<DailyProductionReport | null> {
  const posted = await withCuts(await fetchPosted(scope), scope, operatorName);
  // After a save without an answer the machines can be on the sheet and in the register: the register counts.
  const saved = new Set(posted.map((row) => row.machineNo));
  const rows = withShiftTimes([...posted, ...drafts.filter((row) => !row.machine || !saved.has(row.machineNo))], shifts);
  if (!rows.length) return null;
  const batches = rows.filter(isHandPackingRow);
  const entries = (batches.length > 1 ? [...rows.filter((r) => !isHandPackingRow(r)), mergeBatches(batches)] : rows)
    .map((row) => (isHandPackingRow(row) ? { ...row, shiftLines: batchLines(row, operatorName) } : row));
  return buildDailyProductionReport(entries, {
    divisionName: rows[0].division?.name, dateFrom: scope.date, dateTo: scope.date,
    shiftName: formatShiftLabel(rows[0].shift, { handPacking: batches.length > 0 }), operatorName: (row) => operatorName(row.operatorName),
  });
}

// ─── Figures of a sheet that is not posted yet ───────────────────────────────

export interface DraftRun {
  date: string;
  division?: { name: string; divisionCode: string };
  department: { id: string; name: string };
  shift: ShiftLike & { id: string; plannedHours?: number };
  /** Of cuts and packing batches. A machine has its own. */
  overtimeHours: number;
  hours: Hours;
  commonReason?: string;
  supervisor: string;
}

const baseOf = ({ date, division, department, shift, overtimeHours, supervisor }: DraftRun): ReportRowSource => ({
  entryDate: date, division, departmentId: department.id, department: { name: department.name }, shiftId: shift.id,
  shift: { ...shift, name: shift.name ?? undefined, shiftCode: shift.shiftCode ?? undefined }, overtimeHours, supervisorName: supervisor,
});

/** The target stays the one of the sheet, so the message and step 4 show the same figures. */
export const machineDrafts = (run: DraftRun, machines: SheetMachine[], rows: Rows, items: SheetItem[]): ReportRowSource[] => machines.map((machine) => {
  const row = rows[machine.id];
  const shared: ShiftRun = { planned: toNum(run.shift.plannedHours), common: run.hours.common };
  const hours = hoursWith(shared, row.overtimeHours);
  const itemOf = (id?: string) => items.find((i) => i.id === id);
  const main = itemOf(row.lines[0].itemId);
  const down = ownDowntime(row) + hours.common;
  return {
    ...baseOf(run), overtimeHours: row.overtimeHours,
    machine: { machineCode: machine.machineCode, name: machine.name }, machineNo: machine.machineCode, operatorName: row.operator.trim(),
    item: main, uom: { code: main?.uom },
    nestedItems: row.lines.map((l, i) => {
      const item = itemOf(l.itemId);
      return {
        lineNumber: i + 1, itemCode: item?.itemCode, itemName: item?.name, uomCode: item?.uom, actualQuantity: l.quantity,
        scrapQuantity: rejectedOf(row, i), weightPerPiece: item?.weightPerPiece, weightPerMeter: item?.weightPerMeter,
      };
    }),
    targetQuantity: proratedTarget(machine, row, shared)?.quantity ?? 0,
    actualQuantity: outputQuantity(row), scrapQuantity: rejectedQuantity(row), processScrapKg: row.processScrapKg,
    downtimeHours: down / 60, runningHours: Math.max(0, hours.shift - down) / 60,
    downtimes: [...(hours.common ? [{ reason: run.commonReason }] : []), ...row.downtimes.map((d) => ({ reason: d.reason }))],
  };
});

export const cutDrafts = (run: DraftRun, views: CutView[]): ReportRowSource[] => views.map((v) => ({
  ...baseOf(run),
  // A cut runs for its own hours, not for the whole shift.
  shift: { ...baseOf(run).shift, plannedHours: Math.max(0.01, v.hours - v.overtimeHours) },
  machineNo: v.cut.stationNo, operatorName: v.cut.operator.trim(),
  item: { name: v.piece?.name, itemCode: v.piece?.code, weightPerPiece: v.cut.outputPcs ? v.weightKg / v.cut.outputPcs : null },
  uom: { code: 'PCS' }, actualQuantity: v.cut.outputPcs ?? 0, targetQuantity: 0,
  shiftLines: [{
    name: [v.cut.stationNo, v.piece?.name].filter(Boolean).join(' '), itemCode: v.piece?.code,
    quantity: `${formatNumber(v.cut.outputPcs ?? 0)} PCS`, operator: v.cut.operator.trim(),
  }],
  processScrapKg: v.scrapMetres * (v.weightPerMetre ?? 0), runningHours: v.hours, overtimeHours: v.overtimeHours,
}));

export const packDrafts = (run: DraftRun, views: PackView[], operatorName: string): ReportRowSource[] => views.map((v, i) => ({
  ...baseOf(run),
  machineNo: `HAND-PACK-${v.pack.key}`, operatorName,
  item: { name: v.item?.name, itemCode: v.item?.itemCode, weightPerPiece: v.pieces ? v.weightKg / v.pieces : null },
  uom: { code: 'PCS' }, actualQuantity: v.pieces, scrapQuantity: v.rejectedPcs, targetQuantity: computeLockedPackingTarget(run.overtimeHours).totalPcs,
  // The common downtime is one stop of the whole shift.
  downtimeHours: i === 0 ? run.hours.common / 60 : 0, downtimes: i === 0 && run.hours.common ? [{ reason: run.commonReason }] : [],
  runningHours: Math.max(0, run.hours.shift - run.hours.common) / 60,
  remarks: `Cartons: ${v.pack.cartons ?? 0}`,
}));
