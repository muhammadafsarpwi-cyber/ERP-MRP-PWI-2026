import { Packaging, packOf, physical, Quantities, roundQty } from './dashboard-quantities';

// Retain the item and entry UOM through SQL grouping. These tuples are never sent to clients.
export type ProductionLine = [
  number, number, number, string, string, string, string, string, number,
  string | null, number, number, number, number,
];

export function productionLines(item: string, uom: string, department: string, grouped = false) {
  const packing = `(${department}.name ILIKE '%pack%' OR pe.department_id = 'd3000000-0000-0000-0000-000000000008')`;
  const spoke = `(${department}.name ILIKE '%spoke pack%' OR ${department}.name ILIKE '%hand pack%'
    OR pe.department_id = 'd3000000-0000-0000-0000-000000000008')`;
  const shift = `CASE WHEN ${packing} THEN CONCAT_WS('/', pe.department_id, pe.entry_date, pe.shift_id,
    CASE WHEN ${spoke} THEN 'spoke' END) END`;
  const sum = (column: string) => grouped ? 'SUM(' + column + ')' : column;
  const goal = grouped
    ? `CASE WHEN ${packing} THEN MAX(pe.target_quantity) ELSE SUM(pe.target_quantity) END`
    : 'pe.target_quantity';
  const tuple = `JSON_BUILD_ARRAY(
    ${sum('pe.actual_quantity')}, ${goal}, ${sum('pe.scrap_quantity')},
    COALESCE(${uom}.code, ${department}.reporting_uom::text, 'PCS'),
    ${item}.item_code, ${item}.item_type, ${item}.packaging_type, ${item}.packaging_unit, ${item}.packaging_size,
    ${shift},
    COALESCE(NULLIF(${item}.weight_per_piece, 0), 1.0 / NULLIF(${item}.pieces_per_kg, 0)),
    ${item}.weight_per_meter, ${sum('pe.process_scrap_kg')}, ${grouped ? 'MAX(pe.overtime_hours)' : 'pe.overtime_hours'}
  )`;
  return grouped ? tuple : `JSON_AGG(${tuple})`;
}

export function productionPairs(lines: ProductionLine[] = [], dailySpoke = false) {
  const actual = new Quantities();
  const rejectedQty = new Quantities();
  const target = new Quantities();
  let rejectedKg = 0;
  let processKg = 0;
  let rejectionWeightAvailable = true;
  const shifts = new Map<string, { quantity: number; unit: string; item?: Packaging; ot: number }>();
  for (const [output, goal, rejects, code, itemCode, itemType, packagingType, packagingUnit,
    packagingSize, shift, pieceWeight, meterWeight, scrap, overtime] of lines) {
    const item = { itemCode, itemType, packagingType, packagingUnit, packagingSize };
    actual.add(output, code, item);
    rejectedQty.add(rejects, code, item);
    processKg += Number(scrap);
    const reject = physical(rejects, code, item);
    if (reject.quantity && ((reject.unit === 'MTR' && !(meterWeight > 0)) ||
        (reject.unit === 'PCS' && !(pieceWeight > 0)))) rejectionWeightAvailable = false;
    if (reject.unit === 'KG') rejectedKg += reject.quantity;
    if (reject.unit === 'MTR') rejectedKg += reject.quantity * meterWeight;
    if (reject.unit === 'PCS') rejectedKg += reject.quantity * pieceWeight;
    if (!shift) {
      target.add(goal, code, item);
      continue;
    }
    // A shared target has no item allocation. Only convert if every pack agrees.
    const { unit, quantity } = physical(goal, code, item);
    // Department reporting combines Spoke Packing aliases once per day.
    const daily = dailySpoke && unit === 'PCS' && shift.endsWith('/spoke');
    const key = (daily ? 'daily/' + shift.split('/')[1] : shift) + '/' + unit;
    const ot = Number(overtime ?? 0);
    const previous = shifts.get(key);
    if (!previous) shifts.set(key, { quantity, unit, item, ot });
    else {
      previous.ot = Math.max(previous.ot, ot);
      previous.quantity = Math.max(previous.quantity, quantity);
      const a = packOf(previous.item);
      const b = packOf(item);
      if (a.coilLength !== b.coilLength || a.piecesPerCarton !== b.piecesPerCarton) previous.item = undefined;
    }
  }
  for (const [key, { quantity, unit, item, ot }] of shifts) {
    const fallback = key.startsWith('daily/') && quantity <= 0;
    target.add(fallback ? (1250 + ot * 156.25) * 144 : quantity, unit, item);
  }
  return {
    actual: actual.result(), target: target.result(), rejectedQty: rejectedQty.result(),
    processScrapKg: roundQty(processKg, 4), productRejectionKg: roundQty(rejectedKg, 4),
    rejectionWeightAvailable,
    totalScrapKg: roundQty(processKg + rejectedKg, 4),
  };
}
