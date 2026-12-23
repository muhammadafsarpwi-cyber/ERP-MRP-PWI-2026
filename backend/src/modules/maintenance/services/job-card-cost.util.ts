/**
 * One rule for what a job card part line costs, shared by the job card, the machine
 * roll-ups, the dashboards and the reports. Labour is never costed: technicians are
 * salaried, so a job card's total cost is the sum of its part lines.
 */
export interface PartCostLine {
  quantity?: number | string | null;
  unitCost?: number | string | null;
  totalCost?: number | string | null;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const round = (n: number, digits: number): number => Number(n.toFixed(digits));

/** The saved line total; a line saved without one costs quantity x unit cost. */
export const partLineTotal = (line: PartCostLine): number =>
  round(num(line.totalCost) || num(line.quantity) * num(line.unitCost), 2);

export const sumPartLines = (lines: PartCostLine[] | null | undefined): number =>
  round((lines ?? []).reduce((sum, line) => sum + partLineTotal(line), 0), 2);

/** SQL form of `partLineTotal` for an alias of maintenance_job_card_parts. */
export const partLineTotalSql = (alias: string): string =>
  `ROUND(COALESCE(NULLIF(${alias}.total_cost, 0), ${alias}.quantity * ${alias}.unit_cost, 0), 2)`;

/**
 * Cost to save on a part line. The Store valuation (what the Store Issue Note posted)
 * always wins; the entered rate is used only when Store holds no cost, and for custom parts.
 */
export function resolvePartCost(
  quantity: number,
  store: { unitCost?: number | string | null; totalCost?: number | string | null } | null,
  enteredUnitCost?: number | string | null,
): { unitCost: number | null; totalCost: number | null } {
  const storeTotal = num(store?.totalCost);
  const unitCost = num(store?.unitCost) || (storeTotal > 0 && quantity > 0 ? storeTotal / quantity : 0) || num(enteredUnitCost);
  if (!(unitCost > 0)) return { unitCost: null, totalCost: null };
  return { unitCost: round(unitCost, 4), totalCost: storeTotal > 0 ? storeTotal : round(quantity * unitCost, 4) };
}
