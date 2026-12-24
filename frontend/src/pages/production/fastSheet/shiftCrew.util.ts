import apiService from '../../../services/api';
import { formatNumber } from '../../../utils/numberFormat';
import type { useLookups } from '../entries/lookups';
import { operatorCount, type ShiftCrew } from '../entries/overtimeHours';
import type { Choice } from './fastSheet.util';

const CREW_URL = '/production/batch-entries/crew';

/** The shift a crew belongs to. All its entries share one crew. */
export interface CrewSlot { departmentId: string; shiftId: string; /** YYYY-MM-DD */ entryDate: string }
type CrewLookups = Pick<ReturnType<typeof useLookups>, 'hrEmployees' | 'departments' | 'employeeFullName'>;

/** The crew on record, or null when none was entered for this shift. */
export const fetchCrew = async (slot: CrewSlot) => (await apiService.get<{ data: ShiftCrew | null }>(CREW_URL, slot, { silent: true })).data;

/** Replaces the shift's crew; no one picked clears it. */
export const saveCrew = async (slot: CrewSlot, crewOperatorIds: string[], overtimeHours: number) =>
  (await apiService.put<{ data: ShiftCrew | null }>(CREW_URL, { ...slot, crewOperatorIds, overtimeHours })).data;

const byName = (a: Choice, b: Choice) => a.name.localeCompare(b.name) || (a.code ?? '').localeCompare(b.code ?? '');

/**
 * Who can be picked: active employees of the department, then the rest of its division, who help out.
 * People saved with the shift stay in the list after they moved or left.
 */
export function crewGroups(
  { hrEmployees, departments, employeeFullName }: CrewLookups, departmentId?: string, saved: ShiftCrew['operators'] = [],
): Array<{ label: string; options: Choice[] }> {
  const department = departments.find((d) => d.id === departmentId);
  const division = new Set(departments.filter((d) => department?.divisionId && d.divisionId === department.divisionId).map((d) => d.id));
  const active = hrEmployees.filter((e) => e.status === 'ACTIVE');
  const choices = (rows: typeof active) => rows.map((e): Choice => ({ value: e.id, name: employeeFullName(e) || e.employeeCode, code: e.employeeCode })).sort(byName);
  const groups = [
    { label: department?.name ?? 'Department', options: choices(active.filter((e) => e.departmentId === departmentId)) },
    { label: 'Other departments of the division', options: choices(active.filter((e) => e.departmentId && e.departmentId !== departmentId && division.has(e.departmentId))) },
    { label: 'No department set', options: choices(active.filter((e) => !e.departmentId)) },
  ];
  const listed = new Set(groups.flatMap((g) => g.options.map((o) => o.value)));
  return [
    ...groups,
    { label: 'Saved with this shift', options: saved.filter((m) => !listed.has(m.id)).map((m): Choice => ({ value: m.id, name: m.name, code: m.code ?? undefined })) },
  ].filter((g) => g.options.length);
}

/** "5 Operators × 4 h = 20 Man-Hours": the number of machines plays no part in it. */
export const crewSum = (count: number, hours: number) => ({
  sum: `${operatorCount(count)} × ${formatNumber(hours, 2)} h =`,
  total: `${formatNumber(count * hours, 2)} ${count * hours === 1 ? 'Man-Hour' : 'Man-Hours'}`,
});

/** The picked people as a crew, before it is saved. Null when no one is picked. */
export function crewOf(lookups: CrewLookups, ids: string[], overtimeHours: number, saved: ShiftCrew['operators'] = []): ShiftCrew | null {
  const operators = ids.map((id) => {
    const known = saved.find((m) => m.id === id);
    const employee = lookups.hrEmployees.find((e) => e.id === id);
    return known ?? { id, name: lookups.employeeFullName(employee) || employee?.employeeCode || 'Unknown', code: employee?.employeeCode };
  });
  return operators.length ? { operators, count: operators.length, overtimeHours } : null;
}
