import { Packaging, packColumns, physical, Quantities, roundQty } from './dashboard-quantities';
import { dominantUnit } from './dashboard-sales-top.util';

// Classify whole orders before grouping by item. Only one line carries the count,
// even when a single order spans multiple physical units or packaging sizes.
export const orderTotalsSql = `
  WITH lines AS (
    SELECT so.id, UPPER(TRIM(so.status::text)) AS status,
      COALESCE(so.order_date, so.created_at::date) AS booked,
      soi.item_id, soi.uom_id, COALESCE(soi.quantity, 0) AS ordered,
      COALESCE(soi.shipped_quantity, 0) AS shipped,
      ROW_NUMBER() OVER w AS rn,
      BOOL_OR(soi.quantity > 0) OVER w AND
        BOOL_AND(COALESCE(soi.shipped_quantity, 0) >= COALESCE(soi.quantity, 0)) OVER w AS fulfilled
    FROM erp_sales.sales_orders so
    LEFT JOIN erp_sales.sales_order_items soi ON soi.sales_order_id = so.id
    WHERE so.company_id = $1 AND so.deleted_at IS NULL
      AND UPPER(TRIM(so.status::text)) NOT IN ('CANCELLED', 'VOID')
      AND ($5::uuid IS NULL OR so.division_id = $5::uuid)
      AND ($6::uuid[] IS NULL OR so.division_id = ANY($6::uuid[]))
      AND ($7::date IS NULL OR COALESCE(so.order_date, so.created_at::date) BETWEEN $7::date AND $8::date)
    WINDOW w AS (PARTITION BY so.id)
  )
  SELECT CASE WHEN lines.status = 'DELIVERED' THEN 'DELIVERED'
              WHEN fulfilled OR lines.status IN ('COMPLETED','CLOSED','FULLY DISPATCHED','FULLY_DISPATCHED') THEN 'FULLY_DISPATCHED'
              ELSE lines.status END AS bucket,
    COALESCE(u.code, su.code, bu.code, 'GRS') AS uom, ${packColumns('i')},
    COUNT(*) FILTER (WHERE rn = 1) AS count, COUNT(lines.item_id) AS frequency,
    SUM(ordered) AS ordered, SUM(shipped) AS dispatched, SUM(GREATEST(ordered - shipped, 0)) AS pending,
    COUNT(*) FILTER (WHERE rn = 1 AND booked >= $2::date AND booked < $3::date) AS current_count,
    COUNT(*) FILTER (WHERE rn = 1 AND booked >= $4::date AND booked < $2::date) AS previous_count,
    SUM(ordered) FILTER (WHERE booked >= $2::date AND booked < $3::date) AS current_qty,
    SUM(ordered) FILTER (WHERE booked >= $4::date AND booked < $2::date) AS previous_qty
  FROM lines
  LEFT JOIN public.items i ON i.id = lines.item_id
  LEFT JOIN public.uoms u ON u.id = lines.uom_id
  LEFT JOIN public.uoms su ON su.id = i.sales_uom_id
  LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
  GROUP BY 1, 2, i.id`;

export class OrderQuantities {
  private ordered = new Quantities();
  private dispatched = new Quantities();
  private pendingBalance = new Quantities();

  add(ordered: number, shipped: number, uom: string, item?: Packaging, pending = Math.max(0, ordered - shipped)) {
    this.ordered.add(ordered, uom, item);
    this.dispatched.add(shipped, uom, item);
    this.pendingBalance.add(pending, uom, item);
    return this;
  }

  result() {
    return { ordered: this.ordered.result(), dispatched: this.dispatched.result(), pendingBalance: this.pendingBalance.result() };
  }
}

interface Row extends Packaging {
  bucket: string; uom: string; count: string; frequency: string;
  ordered: string; dispatched: string; pending: string;
  current_count: string; previous_count: string; current_qty: string; previous_qty: string;
}

export function orderSummary(rows: Row[]) {
  const buckets = new Map(['PROCESSING', 'CONFIRMED', 'ALL', 'FULLY_DISPATCHED', 'DELIVERED']
    .map(key => [key, { count: 0, totals: new OrderQuantities() }] as [string, { count: number; totals: OrderQuantities }]));
  const thisMonth = new Quantities();
  const lastMonth = new Quantities();
  let thisMonthCount = 0;
  let lastMonthCount = 0;
  const frequencies = new Map<string, number>();
  const units = new Map<string, { ordered: number; dispatched: number; balance: number; thisMonth: number; lastMonth: number }>();
  for (const r of rows) {
    for (const key of new Set(['ALL', r.bucket])) {
      const group = buckets.get(key);
      if (!group) continue;
      group.count += Number(r.count);
      group.totals.add(Number(r.ordered), Number(r.dispatched), r.uom, r, Number(r.pending));
    }
    thisMonthCount += Number(r.current_count);
    lastMonthCount += Number(r.previous_count);
    thisMonth.add(r.current_qty, r.uom, r);
    lastMonth.add(r.previous_qty, r.uom, r);
    if (!Number(r.frequency) && !Number(r.ordered) && !Number(r.dispatched)) continue;
    const rate = physical(1, r.uom, r);
    const unit = rate.unit === 'PCS' ? 'GRS' : rate.unit === 'MTR' ? 'M' : rate.unit;
    const factor = rate.quantity / (unit === 'GRS' ? 144 : 1);
    frequencies.set(unit, (frequencies.get(unit) ?? 0) + Number(r.frequency));
    const row = units.get(unit) ?? { ordered: 0, dispatched: 0, balance: 0, thisMonth: 0, lastMonth: 0 };
    row.ordered += Number(r.ordered) * factor;
    row.dispatched += Number(r.dispatched) * factor;
    row.balance += Number(r.pending) * factor;
    row.thisMonth += Number(r.current_qty) * factor;
    row.lastMonth += Number(r.previous_qty) * factor;
    units.set(unit, row);
  }
  const unit = dominantUnit(frequencies);
  const byUnit = Array.from(units, ([key, row]) => ({
    unit: key, ordered: roundQty(row.ordered), dispatched: roundQty(row.dispatched),
    balance: roundQty(row.balance), thisMonth: roundQty(row.thisMonth), lastMonth: roundQty(row.lastMonth),
  })).sort((a, b) => Number(b.unit === unit) - Number(a.unit === unit) || a.unit.localeCompare(b.unit));
  const main = byUnit[0];
  return {
    unit, byUnit, thisMonthCount, lastMonthCount,
    statusTotals: Object.fromEntries(Array.from(buckets, ([key, group]) =>
      [key, { count: group.count, ...group.totals.result() }])),
    paired: { ...buckets.get('ALL')!.totals.result(), thisMonth: thisMonth.result(), lastMonth: lastMonth.result() },
    totalOrderedGrs: main?.ordered ?? 0, totalDispatchedGrs: main?.dispatched ?? 0,
    totalBalanceGrs: main?.balance ?? 0, thisMonthGrs: main?.thisMonth ?? 0, lastMonthGrs: main?.lastMonth ?? 0,
  };
}
