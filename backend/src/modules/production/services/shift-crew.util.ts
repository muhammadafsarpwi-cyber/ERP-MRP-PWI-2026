/**
 * The people who worked one department's shift, and the overtime they earned.
 *
 * `production_entries.overtime_hours` is how long a MACHINE ran past its duty
 * hours. Overtime of PEOPLE is a figure of the shift: crew count x overtime
 * hours per person, however many machines the crew ran (5 operators x 4 h =
 * 20 man-hours, on 9 plating barrels as well as on one).
 */
type Runner = { query: (sql: string, params?: any[]) => Promise<any> };

export interface ShiftCrewMember { id: string; name: string; code: string | null }

export interface ShiftCrew {
  operators: ShiftCrewMember[];
  count: number;
  /** Overtime hours each person worked. */
  overtimeHours: number;
}

export interface ShiftSlot { departmentId?: string | null; shiftId?: string | null; date?: string | null }

/**
 * One row per department, date and shift. Name and code are copied when the crew
 * is saved, so a past shift stays true after an employee is renamed or leaves.
 *
 * Additive and idempotent: ShiftCrewService applies it when the table is
 * missing. Supabase exposes every public table, so row-level security is on with
 * no policy; the backend connects as the table owner and is not affected.
 */
export const SHIFT_CREW_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS public.production_shift_crews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL,
    department_id UUID NOT NULL,
    shift_id UUID NOT NULL,
    entry_date DATE NOT NULL,
    crew_operators JSONB NOT NULL DEFAULT '[]'::jsonb,
    crew_count INTEGER NOT NULL DEFAULT 0 CHECK (crew_count >= 0),
    overtime_hours NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (overtime_hours >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID,
    updated_by UUID,
    CONSTRAINT uq_production_shift_crews UNIQUE (company_id, department_id, shift_id, entry_date)
  );
  ALTER TABLE public.production_shift_crews ENABLE ROW LEVEL SECURITY;
`;

/** Entries of a shift whose crew worked overtime, also where no machine recorded any. Alias `pe`. */
export const CREW_OVERTIME_SQL =
  '(EXISTS (SELECT 1 FROM production_shift_crews psc WHERE psc.company_id = pe.company_id' +
  ' AND psc.department_id = pe.department_id AND psc.shift_id = pe.shift_id AND psc.entry_date = pe.entry_date' +
  ' AND psc.crew_count > 0 AND psc.overtime_hours > 0))';

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** `department|shift|date`, or '' when one of them is missing: such an entry has no crew. */
export const shiftSlotKey = ({ departmentId, shiftId, date }: ShiftSlot): string =>
  departmentId && shiftId && date ? `${departmentId}|${shiftId}|${String(date).slice(0, 10)}`.toLowerCase() : '';

/** Saved crews by `shiftSlotKey`. A shift without a crew is not in the map. */
export async function loadShiftCrews(runner: Runner, companyId: string, slots: ShiftSlot[]): Promise<Map<string, ShiftCrew>> {
  const wanted = [...new Set(slots.map(shiftSlotKey).filter(Boolean))].map((key) => key.split('|'));
  if (!wanted.length) return new Map();
  const rows: Array<{
    department_id: string; shift_id: string; entry_date: string; crew_operators: ShiftCrewMember[]; overtime_hours: string;
  }> = await runner.query(
    `SELECT psc.department_id, psc.shift_id, TO_CHAR(psc.entry_date, 'YYYY-MM-DD') AS entry_date, psc.crew_operators, psc.overtime_hours
       FROM unnest($2::uuid[], $3::uuid[], $4::date[]) AS w(department_id, shift_id, entry_date)
       JOIN production_shift_crews psc
         ON psc.department_id = w.department_id AND psc.shift_id = w.shift_id AND psc.entry_date = w.entry_date
      WHERE psc.company_id = $1 AND psc.crew_count > 0`,
    [companyId, wanted.map((w) => w[0]), wanted.map((w) => w[1]), wanted.map((w) => w[2])],
  );
  return new Map((rows ?? []).map((r) => [
    shiftSlotKey({ departmentId: r.department_id, shiftId: r.shift_id, date: r.entry_date }),
    { operators: r.crew_operators, count: r.crew_operators.length, overtimeHours: Number(r.overtime_hours) },
  ]));
}

/** One entry with overtime, or of a shift whose crew has some. `hours` is the machine's own extra run. */
export interface OvertimeLine extends ShiftSlot {
  id: string;
  operatorName?: string | null;
  /** Machine identity; empty for a packing batch, which is not a machine. */
  machine?: string | null;
  hours: number;
}

export interface ManpowerOvertime {
  /** Overtime of people: each crew once, and once per day for an operator of a shift without a crew. */
  manHours: number;
  /** People who worked overtime. */
  operators: number;
  /** Hours per person when everyone worked the same, so `operators x perPerson = manHours`; else null. */
  perPerson: number | null;
  /** Extra run of the machines, each once per date and shift. */
  machineHours: number;
  machines: number;
  people: Array<{ key: string; name: string; hours: number; days: number }>;
}

const cleanName = (name: unknown): string => String(name ?? '').trim().replace(/\s+/g, ' ');

/**
 * THE overtime rule. A shift with a crew counts crew x hours per person, once.
 * In any other shift an operator counts once per date at their highest figure,
 * whatever number of machines they ran; an entry without an operator counts by itself.
 * Someone in the crews of two departments on one shift worked that shift once.
 *
 * MUST stay equivalent to manpowerOvertime() in
 * frontend/src/pages/production/entries/overtimeHours.ts.
 */
export function manpowerOvertime(lines: OvertimeLine[], crews: Map<string, ShiftCrew>): ManpowerOvertime {
  // A crew member who also has entries elsewhere that day is one person.
  const idByName = new Map<string, string>();
  for (const crew of crews.values()) {
    for (const { id, name } of crew.operators) {
      const key = cleanName(name).toLowerCase();
      if (!idByName.has(key)) idByName.set(key, id);
    }
  }

  const personDays = new Map<string, { person: string; crew: Map<string, number>; entry: number }>();
  const spellings = new Map<string, Map<string, number>>();
  const personDay = (person: string, date: string, name: string) => {
    if (name) {
      const seen = spellings.get(person) ?? new Map<string, number>();
      spellings.set(person, seen.set(name, (seen.get(name) ?? 0) + 1));
    }
    const key = `${person}|${date}`;
    const day = personDays.get(key) ?? { person, crew: new Map<string, number>(), entry: 0 };
    personDays.set(key, day);
    return day;
  };

  const countedCrews = new Set<string>();
  const machineSlots = new Map<string, { machine: string; hours: number }>();
  for (const line of lines) {
    const date = String(line.date ?? '').slice(0, 10);
    const hours = Number(line.hours) || 0;
    if (line.machine && hours > 0) {
      const key = `${line.machine}|${date}|${line.shiftId ?? ''}`;
      machineSlots.set(key, { machine: line.machine, hours: Math.max(machineSlots.get(key)?.hours ?? 0, hours) });
    }
    const slot = shiftSlotKey(line);
    const crew = crews.get(slot);
    if (crew) {
      if (countedCrews.has(slot) || !(crew.overtimeHours > 0)) continue;
      countedCrews.add(slot);
      const shift = String(line.shiftId);
      for (const member of crew.operators) {
        const shifts = personDay(member.id, date, cleanName(member.name)).crew;
        shifts.set(shift, Math.max(shifts.get(shift) ?? 0, crew.overtimeHours));
      }
      continue;
    }
    if (!(hours > 0)) continue;
    const name = cleanName(line.operatorName);
    const person = name ? idByName.get(name.toLowerCase()) ?? name.toLowerCase() : `entry:${line.id}`;
    const day = personDay(person, date, name);
    day.entry = Math.max(day.entry, hours);
  }

  const totals = new Map<string, { hours: number; days: number }>();
  let manHours = 0;
  let nameless = false;
  for (const { person, crew, entry } of personDays.values()) {
    const hours = Math.max([...crew.values()].reduce((sum, h) => sum + h, 0), entry);
    manHours += hours;
    if (person.startsWith('entry:')) {
      nameless = true;
      continue;
    }
    const total = totals.get(person) ?? { hours: 0, days: 0 };
    totals.set(person, { hours: total.hours + hours, days: total.days + 1 });
  }
  const people = [...totals].map(([key, total]) => ({
    key,
    name: [...spellings.get(key)!].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
    hours: round2(total.hours),
    days: total.days,
  }));
  const machineHours = [...machineSlots.values()].reduce((sum, m) => sum + m.hours, 0);
  const uniform = people.length > 0 && !nameless && people.every((p) => p.hours === people[0].hours);
  return {
    manHours: round2(manHours),
    operators: people.length,
    perPerson: uniform ? people[0].hours : null,
    machineHours: round2(machineHours),
    machines: new Set([...machineSlots.values()].map((m) => m.machine)).size,
    people,
  };
}
