type DivisionOption = {
  id: string;
  divisionId?: string | null;
  division_id?: string | null;
  division?: { id?: string; name?: string } | null;
};

/** Only an explicit all-divisions view may include unassigned options. */
export function optionsForDivision<T extends DivisionOption>(rows: T[], divisionId?: string | null): T[] {
  if (!divisionId) return rows;
  return rows.filter(row => (row.divisionId ?? row.division_id ?? row.division?.id) === divisionId);
}
