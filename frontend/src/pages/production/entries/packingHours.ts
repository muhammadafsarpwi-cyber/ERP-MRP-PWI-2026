import { toNum } from '../../../utils/numberFormat';
import { isHandPackingRow } from '../shiftLabel';
import { round2 } from './downtimeHours';
import { entryOvertimeHours } from './overtimeHours';

type PackingRow = NonNullable<Parameters<typeof isHandPackingRow>[0]>;

const PACKING_SHIFT_HOURS = 8;

/**
 * Planned hours of an entry's shift. Hand packing works 8 hours plus its recorded
 * overtime; the 12 hours planned on the "+OT" shift codes already count overtime.
 */
export function shiftPlanHours(row: PackingRow | null | undefined, plannedHours: number): number {
  return isHandPackingRow(row) && plannedHours >= 12 ? PACKING_SHIFT_HOURS : plannedHours;
}

/** A loaded hand packing entry with the hours the list shows: 8 + overtime - downtime. */
export function withPackingHours<T extends PackingRow>(entry: T): T {
  if (!isHandPackingRow(entry)) return entry;
  const e = entry as T & {
    shift?: { plannedHours?: number | string | null } | null;
    downtimeHours?: number | string;
    overtimeHours?: number | string;
    remarks?: string | null;
  };
  const available = PACKING_SHIFT_HOURS + entryOvertimeHours(e);
  const runningHours = round2(Math.max(0, available - toNum(e.downtimeHours)));
  return {
    ...entry,
    shift: e.shift && { ...e.shift, plannedHours: shiftPlanHours(entry, toNum(e.shift.plannedHours)) },
    runningHours,
    efficiencyPercentage: round2((runningHours / available) * 100),
  };
}
