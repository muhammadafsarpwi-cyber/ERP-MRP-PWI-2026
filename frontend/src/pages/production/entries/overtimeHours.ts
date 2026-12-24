import { formatNumber, toNum } from '../../../utils/numberFormat';
import { isHandPackingRow } from '../shiftLabel';

/**
 * PHASE 3/4 — CANONICAL OVERTIME (OT) DEFINITION
 * ---------------------------------------------------------------------------
 * ONE definition, used by EVERY overtime surface:
 *   1. Overtime KPI card        (EntryList → serverSummary.overtime / kpiData)
 *   2. Table "OT (h)" column    (EntryList render + sorter)
 *   3. Entry Detail             (EntryDetail "Overtime Hours")
 *   4. Edit Entry form          (EditProductionEntry seed)
 *   5. Backend KPI aggregation  (production-entry.service.ts `totalOvertime` SQL)
 *
 *   overtime = production_entries.overtime_hours        (persisted, canonical)
 *            ; if that is 0/NULL → legacy remarks `OT: X h` (read fallback)
 *            ; otherwise 0
 *
 * PHASE 4 — HOW THAT COLUMN GETS FILLED (WRITE RULE — backend authoritative)
 * ---------------------------------------------------------------------------
 *   `ProductionEntryService.deriveOvertime(running, downtime, plannedHours)`
 *   (production-entry.service.ts, ~line 1919) is called from BOTH save paths —
 *   create (~line 1171) and update (~line 1331) — with this priority:
 *
 *     1. explicit `overtimeHours` from the form            → used as-is
 *     2. else remarks `OT: X h`                            → parsed value
 *     3. else the DUTY rule: ot = (running + downtime) - plannedHours
 *
 *   DUTY = total shift hours (running + downtime). Breakdown time is still
 *   duty time, so it must NEVER reduce overtime:
 *       12h duty (11h running + 1h breakdown) on an 8h shift → 4h OT
 *       (the old `running - planned` rule returned 11 - 8 = 3h and ate the 1h).
 *
 *   `plannedHours` is the shift master's `shifts.planned_hours` — 8h for
 *   GENERAL / SHIFT-A / SHIFT-B / SHIFT-C and 12h for GENERAL (Day),
 *   GENERAL (Night) / SHIFT-E2E12. It is read dynamically per entry: there is
 *   NO hardcoded 8. A shift without a plan has no standard → the rule derives 0.
 *
 *   Because `totalPlanned = plannedHours + ot`, a correctly derived OT also:
 *     - keeps the `effectiveRunning` clamp from rewriting the operator's hours
 *       (the old 3h OT made totalPlanned 11 and rewrote Run 11 → 10), so the
 *       saved row stays exactly Run 11 / Down 1 / OT 4; and
 *     - keeps the efficiency denominator (planned + OT) consistent with the
 *       same OT on create AND update.
 *
 *   The READ rule below is deliberately unchanged by Phase 4: it reports what
 *   was persisted and never re-derives it.
 *
 * WHY THIS AND NOT `runningHours - 8`:
 *   - `overtime_hours` is the persisted column (entity + KPI SUM source). Every
 *     write path already fills it: EntryForm / EditProductionEntry / HandPacking
 *     send `overtimeHours`, and the backend back-fills it on save from
 *     (a) remarks `OT: X h`, else (b) PHASE 4's duty rule
 *     `(runningHours + downtimeHours) - shift.plannedHours` — TOTAL duty
 *     minus the shift plan, because a breakdown hour is still duty time and
 *     must never eat overtime (12h duty on an 8h shift → 4h, not 11 - 8 = 3h).
 *   - `8` is NOT the universal shift length. The shifts master holds planned
 *     hours of 8 (GENERAL, SHIFT-A/B/C) AND 12 (GENERAL (Day), GENERAL (Night),
 *     E2E12). Re-deriving OT as `running - 8` on read invents overtime that was
 *     never worked (e.g. running 11h/12h planned → phantom 3h), which is exactly
 *     the KPI-vs-table disagreement Phase 3 removed.
 *   - A read rule must never re-derive what the write rule already persisted,
 *     otherwise the KPI (SUM of the column) and the table (per-row display)
 *     can never be proven equal.
 *
 * The remarks fallback mirrors the backend save rule (same regex, same
 * priority) so a legacy row whose OT exists only in remarks is reported in the
 * KPI *and* the table — never in one and not the other. The backend KPI
 * expression `OVERTIME_SUM_SQL` implements this identical rule in SQL.
 *
 * ONE ENTRY VERSUS A TOTAL
 *   The rule above is one MACHINE's extra run. It is never summed into overtime
 *   of people: 9 plating barrels that ran 8 h longer with 5 operators are 40
 *   man-hours, not 72. Every total goes through `manpowerOvertime` below.
 */

/** Matches `OT: 2h` / `OT: 2.5 h` (case-insensitive) in a remarks string. */
export const OT_FROM_REMARKS_REGEX = /OT:\s*(\d+(?:\.\d+)?)\s*h/i;

/** Minimal shape needed to read a production entry's overtime. */
export interface OvertimeSource {
  overtimeHours?: number | string | null;
  remarks?: string | null;
}

/**
 * Canonical overtime for a single production entry (hours).
 * Never negative, never derived from running/planned hours.
 */
export function entryOvertimeHours(row?: OvertimeSource | null): number {
  const persisted = toNum(row?.overtimeHours);
  if (persisted > 0) return persisted;

  const remarks = row?.remarks;
  const match = typeof remarks === 'string' ? remarks.match(OT_FROM_REMARKS_REGEX) : null;
  const legacy = match ? toNum(match[1]) : 0;
  return legacy > 0 ? legacy : 0;
}

/** Overtime recorded on the rows, machine by machine. NOT a figure of people: see `manpowerOvertime`. */
export function sumOvertime(rows?: readonly OvertimeSource[] | null): number {
  return (rows ?? []).reduce((total, row) => total + entryOvertimeHours(row), 0);
}

// ─── Overtime of people ──────────────────────────────────────────────────────

/** The people who worked one department's shift. `overtimeHours` is what each of them worked. */
export interface ShiftCrew {
  operators: Array<{ id: string; name: string; code?: string | null }>;
  count: number;
  overtimeHours: number;
}

/** What an entry says about who worked overtime. */
export interface ManpowerSource extends OvertimeSource {
  entryDate?: string;
  departmentId?: string | null;
  shiftId?: string | null;
  department?: { name?: string } | null;
  shift?: { name?: string | null } | null;
  machineNo?: string;
  machine?: { name?: string; machineCode?: string } | null;
  operatorName?: string;
  /** Crew of the entry's shift, the same on every entry of it. */
  shiftCrew?: ShiftCrew | null;
  /** The batches behind a consolidated packing entry. */
  packingBatches?: ManpowerSource[];
}

/** One person on one date. */
interface PersonDay {
  person: string;
  operatorName: string;
  entryDate: string;
  departmentName: string;
  /** Hours by shift. */
  crewHours: Map<string, number>;
  entryHours: number;
  entriesCount: number;
  machines: Set<string>;
}

const UNKNOWN_OPERATOR = 'Unknown Operator';
const round2 = (value: number) => Math.round(value * 100) / 100;
const cleanName = (name?: string | null) => (name ?? '').trim().replace(/\s+/g, ' ');

/**
 * THE overtime rule. A shift with a crew counts crew x hours per person, once.
 * In any other shift an operator counts once per date at their highest figure,
 * whatever number of machines they ran; an entry without an operator counts by itself.
 * Someone in the crews of two departments on one shift worked that shift once.
 *
 * MUST stay equivalent to manpowerOvertime() in
 * backend/src/modules/production/services/shift-crew.util.ts.
 */
function personDays(rows: readonly ManpowerSource[]): PersonDay[] {
  const entries = rows.flatMap((row) => (row.packingBatches?.length ? row.packingBatches : [row]));
  // A crew member who also has entries elsewhere that day is one person.
  const idByName = new Map<string, string>();
  for (const { shiftCrew } of entries) {
    for (const { id, name } of shiftCrew?.operators ?? []) {
      const key = cleanName(name).toLowerCase();
      if (!idByName.has(key)) idByName.set(key, id);
    }
  }

  const days = new Map<string, PersonDay>();
  entries.forEach((entry, index) => {
    const entryDate = entry.entryDate || 'Unknown';
    const machine = (entry.machine?.name || entry.machineNo || '').trim();
    const dayOf = (person: string, operatorName: string) => {
      const key = `${person}|${entryDate}`;
      const day = days.get(key) ?? {
        person, operatorName, entryDate, departmentName: entry.department?.name || '—', crewHours: new Map(), entryHours: 0, entriesCount: 0, machines: new Set<string>(),
      };
      days.set(key, day);
      day.entriesCount += 1;
      if (machine) day.machines.add(machine);
      return day;
    };

    const crew = entry.shiftCrew;
    if (crew?.operators.length) {
      if (!(crew.overtimeHours > 0)) return;
      const shift = String(entry.shiftId ?? entry.shift?.name);
      for (const member of crew.operators) {
        const day = dayOf(member.id, cleanName(member.name));
        day.crewHours.set(shift, Math.max(day.crewHours.get(shift) ?? 0, crew.overtimeHours));
      }
      return;
    }
    const hours = entryOvertimeHours(entry);
    if (!(hours > 0)) return;
    const name = cleanName(entry.operatorName);
    const day = dayOf(name ? idByName.get(name.toLowerCase()) ?? name.toLowerCase() : `entry:${index}`, name || UNKNOWN_OPERATOR);
    day.entryHours = Math.max(day.entryHours, hours);
  });
  return [...days.values()];
}

const hoursOf = (day: PersonDay) => Math.max([...day.crewHours.values()].reduce((sum, h) => sum + h, 0), day.entryHours);
const isNamed = (day: PersonDay) => !day.person.startsWith('entry:');

export interface ManpowerOvertime {
  manHours: number;
  /** People who worked overtime. */
  operators: number;
  /** Hours per person when everyone worked the same, so `operators x perPerson = manHours`; else null. */
  perPerson: number | null;
  /** Extra run of the machines, each once per date and shift. A packing batch is not a machine. */
  machineHours: number;
  machines: number;
}

export function manpowerOvertime(rows: readonly ManpowerSource[]): ManpowerOvertime {
  const days = personDays(rows);
  const people = new Map<string, number>();
  for (const day of days.filter(isNamed)) people.set(day.person, (people.get(day.person) ?? 0) + hoursOf(day));

  const machineSlots = new Map<string, { machine: string; hours: number }>();
  for (const row of rows) {
    const machine = row.machine?.machineCode || row.machineNo?.trim();
    const hours = entryOvertimeHours(row);
    if (!machine || !(hours > 0) || isHandPackingRow(row)) continue;
    const key = `${machine}|${row.entryDate}|${row.shiftId ?? row.shift?.name}`;
    machineSlots.set(key, { machine, hours: Math.max(machineSlots.get(key)?.hours ?? 0, hours) });
  }

  const each = [...people.values()].map(round2);
  return {
    manHours: round2(days.reduce((sum, day) => sum + hoursOf(day), 0)),
    operators: people.size,
    perPerson: each.length && days.every(isNamed) && each.every((hours) => hours === each[0]) ? each[0] : null,
    machineHours: round2([...machineSlots.values()].reduce((sum, m) => sum + m.hours, 0)),
    machines: new Set([...machineSlots.values()].map((m) => m.machine)).size,
  };
}

export const manHours = (hours: number) => `${formatNumber(hours, 2)} ${hours === 1 ? 'Man-Hour' : 'Man-Hours'}`;
export const operatorCount = (count: number) => `${formatNumber(count, 0)} ${count === 1 ? 'Operator' : 'Operators'}`;

/** `5 Operators @ 4h`; without the hours when they differ from person to person. */
export const crewText = ({ operators, perPerson }: Pick<ManpowerOvertime, 'operators' | 'perPerson'>) => (operators
  ? `${operatorCount(operators)}${perPerson === null ? '' : ` @ ${formatNumber(perPerson, 2)}h`}` : '');

/** `36h (9 machines)`; empty when the machines ran no longer than the people worked. */
export const machineRunText = ({ manHours: people, machineHours, machines }: ManpowerOvertime) => (
  machineHours > 0 && machineHours !== people ? `${formatNumber(machineHours, 2)}h (${machines} ${machines === 1 ? 'machine' : 'machines'})` : '');

/** One person's overtime on one date. */
export interface OperatorDailyRollup {
  operatorName: string;
  entryDate: string;
  departmentName?: string;
  totalOtHours: number;
  entriesCount: number;
  machines: string[];
}

export interface AggregatedOvertimeResult {
  /** Man-hours of overtime in the period */
  trueTotalOvertime: number;
  /** Number of people who worked overtime in the period */
  uniqueOperatorsCount: number;
  /** Average overtime hours per person */
  avgOtPerOperator: number;
  /** Array of operator rollups for charting and reporting */
  detailedBreakdown: OperatorDailyRollup[];
}

/** `manpowerOvertime` person by person, for the charts and tables of the Overtime tab. */
export function aggregateOperatorOvertime(entries: readonly ManpowerSource[]): AggregatedOvertimeResult {
  const { manHours: total, operators } = manpowerOvertime(entries);
  return {
    trueTotalOvertime: total,
    uniqueOperatorsCount: operators,
    avgOtPerOperator: operators > 0 ? Math.round((total / operators) * 10) / 10 : 0,
    detailedBreakdown: personDays(entries).map((day) => ({
      operatorName: day.operatorName,
      entryDate: day.entryDate,
      departmentName: day.departmentName,
      totalOtHours: round2(hoursOf(day)),
      entriesCount: day.entriesCount,
      machines: [...day.machines],
    })),
  };
}
