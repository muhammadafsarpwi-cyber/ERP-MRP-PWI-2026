import apiService from '../../../services/api';
import { toNum } from '../../../utils/numberFormat';
import { buildDailyProductionReport, type DailyProductionReport, type ReportNestedSource, type ReportRowSource } from '../entries/dailyProductionReport';
import type { ShiftCrew } from '../entries/overtimeHours';
import { computeLockedPackingTarget } from '../packing/packingTargetConfig';
import { formatShiftLabel, isHandPackingRow, withShiftTimes, type ShiftLike } from '../shiftLabel';
import type { CutView } from './cuttingSheet.util';
import { mainLine, outputQuantity, ownDowntime, postedLines, proratedTarget, rejectedQuantity, type Hours, type Rows, type SheetItem, type SheetMachine } from './fastSheet.util';
import type { PackView } from './packingSheet.util';

/** One department's shift: what a WhatsApp Summary covers. */
export interface ShiftScope { divisionId: string; departmentId: string; shiftId: string; /** YYYY-MM-DD */ date: string }

const fetchPosted = async ({ date, ...scope }: ShiftScope) => (await apiService.get<{ data: ReportRowSource[] }>(
  '/production/entries', { ...scope, dateFrom: date, dateTo: date, page: 1, limit: 1000 }, { silent: true })).data;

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
    machineNo: 'HAND-PACK', packingBatches: rows,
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
  const onRecord = await fetchPosted(scope);
  // The crew on the sheet replaces the one on record for the whole shift, posted entries included.
  const crew = drafts[0]?.shiftCrew;
  const posted = crew === undefined ? onRecord : onRecord.map((row) => ({ ...row, shiftCrew: crew }));
  // After a save without an answer the machines can be on the sheet and in the register: the register counts.
  const saved = new Set(posted.map((row) => row.machineNo));
  const rows = withShiftTimes([...posted, ...drafts.filter((row) => !row.machine || !saved.has(row.machineNo))], shifts);
  if (!rows.length) return null;
  const batches = rows.filter(isHandPackingRow);
  const entries = batches.length > 1 ? [...rows.filter((r) => !isHandPackingRow(r)), mergeBatches(batches)] : rows;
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
  overtimeHours: number;
  /** Null: no one is picked. Undefined: the crew on record could not be read, so it stays as it is. */
  crew?: ShiftCrew | null;
  hours: Hours;
  commonReason?: string;
}

const baseOf = ({ date, division, department, shift, overtimeHours, crew }: DraftRun): ReportRowSource => ({
  entryDate: date, division, departmentId: department.id, department: { name: department.name }, shiftId: shift.id, shiftCrew: crew,
  shift: { ...shift, name: shift.name ?? undefined, shiftCode: shift.shiftCode ?? undefined }, overtimeHours,
});

/** The target stays the one of the sheet, so the message and step 4 show the same figures. */
export const machineDrafts = (run: DraftRun, machines: SheetMachine[], rows: Rows, items: SheetItem[]): ReportRowSource[] => machines.map((machine) => {
  const row = rows[machine.id];
  const { hours } = run;
  const itemOf = (id?: string) => items.find((i) => i.id === id);
  const lines = postedLines(row, mainLine(machine, row));
  const main = itemOf(lines[0].itemId);
  const down = ownDowntime(row) + hours.common;
  return {
    ...baseOf(run),
    machine: { machineCode: machine.machineCode, name: machine.name }, machineNo: machine.machineCode, operatorName: row.operator.trim(),
    item: main, uom: { code: main?.uom },
    nestedItems: lines.map((l, i) => {
      const item = itemOf(l.itemId);
      return {
        lineNumber: i + 1, itemCode: item?.itemCode, itemName: item?.name, uomCode: item?.uom, actualQuantity: l.quantity,
        scrapQuantity: i === 0 ? rejectedQuantity(row) : 0, weightPerPiece: item?.weightPerPiece, weightPerMeter: item?.weightPerMeter,
      };
    }),
    targetQuantity: proratedTarget(machine, row, hours)?.quantity ?? 0,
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
  processScrapKg: v.scrapMetres * (v.weightPerMetre ?? 0), runningHours: v.hours, overtimeHours: v.overtimeHours,
}));

export const packDrafts = (run: DraftRun, views: PackView[], operatorName: string): ReportRowSource[] => views.map((v, i) => ({
  ...baseOf(run),
  machineNo: `HAND-PACK-${v.pack.key}`, operatorName,
  item: { name: v.item?.name, itemCode: v.item?.itemCode, weightPerPiece: v.pieces ? v.weightKg / v.pieces : null },
  uom: { code: 'PCS' }, actualQuantity: v.pieces, targetQuantity: computeLockedPackingTarget(run.overtimeHours).totalPcs,
  // The common downtime is one stop of the whole shift.
  downtimeHours: i === 0 ? run.hours.common / 60 : 0, downtimes: i === 0 && run.hours.common ? [{ reason: run.commonReason }] : [],
  runningHours: Math.max(0, run.hours.shift - run.hours.common) / 60,
  remarks: `Cartons: ${v.pack.cartons ?? 0}`,
}));
