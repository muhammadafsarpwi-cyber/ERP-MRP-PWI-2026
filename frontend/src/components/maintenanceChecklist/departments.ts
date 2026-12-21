import type { ChecklistMachine } from './api';

/** PWI manufacturing stage order: Spoke, then Control Cable. Unknown departments sort after these, by name. */
const STAGE_ORDER = [
  'straightener', 'swagging', 'spoke', 'spoke plating', 'spoke packing',
  'flattening', 'spiral', 'pvc', 'packing', 'cutting & packing',
];

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\band\b/g, '&');

export const stageRank = (name?: string | null): number => {
  if (!name) return STAGE_ORDER.length + 1;
  const i = STAGE_ORDER.indexOf(norm(name));
  return i === -1 ? STAGE_ORDER.length : i;
};

const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

export type DepartmentOption = { value: string; label: string };

/** Departments that hold machines in the chosen division, in manufacturing stage order. */
export function departmentOptionsFor(
  machines: ChecklistMachine[],
  divisionId: string | undefined,
  names: Record<string, string>,
): DepartmentOption[] {
  const ids = new Set<string>();
  for (const m of machines) if (m.departmentId && (!divisionId || m.divisionId === divisionId)) ids.add(m.departmentId);
  return [...ids]
    .map((id) => ({ value: id, label: names[id] || 'Unnamed Department' }))
    .sort((a, b) => stageRank(a.label) - stageRank(b.label) || naturalCompare(a.label, b.label));
}

/** Machines in the division and department, ordered by stage then natural machine code (ST-01, SW-01, SPK-01 …). */
export function machinesIn(
  machines: ChecklistMachine[],
  divisionId: string | undefined,
  departmentId: string | undefined,
  names: Record<string, string>,
): ChecklistMachine[] {
  return machines
    .filter((m) => (!divisionId || m.divisionId === divisionId) && (!departmentId || m.departmentId === departmentId))
    .sort((a, b) => stageRank(a.departmentId ? names[a.departmentId] : null) - stageRank(b.departmentId ? names[b.departmentId] : null)
      || naturalCompare(a.machineCode || a.name || '', b.machineCode || b.name || ''));
}

export const ALL_DEPARTMENTS = 'All Departments';
