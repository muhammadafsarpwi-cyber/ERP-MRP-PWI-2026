import type { EntityManager } from 'typeorm';

/** Customer orders (SOCs) that Control Cable cuts are made for. Sales is read here, never written. */

export const LENGTH_UOMS = ['M', 'MTR', 'METER', 'METRE', 'METERS', 'METRES'];
export const COUNT_UOMS = ['PCS', 'PC', 'PIECE', 'PIECES', 'EA', 'NOS', 'NO'];

/** An order or order line in one of these takes no more production. The same list as packing uses. */
const CLOSED_STATUSES = [
  'DRAFT', 'CANCELLED', 'CANCELED', 'CLOSED', 'COMPLETED', 'DELIVERED', 'DISPATCHED', 'SHIPPED', 'VOID', 'REJECTED', 'INACTIVE',
];

export interface OpenOrderLine {
  customerId: string;
  customerName: string;
  customerCode: string;
  orderId: string;
  orderNumber: string;
  deliveryDate: string | null;
  orderItemId: string;
  itemId: string;
  name: string;
  code: string;
  /** COIL: the order asks for a finished coil, cut to any length. PIECE: it asks for one cut-length item. */
  kind: 'COIL' | 'PIECE';
  /** Unit of the order line and of every quantity below. */
  unit: 'M' | 'PCS';
  ordered: number;
  dispatched: number;
  /** Cut so far for this order line: net metres or good pieces. */
  cut: number;
  remaining: number;
}

const r4 = (v: number) => Math.round((v + Number.EPSILON) * 10000) / 10000;

/**
 * What the order still needs. Coils are dispatched as coils, so pieces cut from them come on top of
 * what was dispatched. Pieces are cut first and dispatched later, so the larger figure holds both.
 */
export const remainingToCut = (line: Pick<OpenOrderLine, 'kind' | 'ordered' | 'dispatched' | 'cut'>): number =>
  Math.max(0, r4(line.ordered - (line.kind === 'COIL' ? line.dispatched + line.cut : Math.max(line.dispatched, line.cut))));

/** Open Control Cable order lines, also those that are fully cut. `exceptCutId` leaves the cut being edited out of `cut`. */
export async function loadOpenOrderLines(
  runner: { query: EntityManager['query'] }, companyId: string, divisionId: string,
  only: { orderItemId?: string; exceptCutId?: string } = {},
): Promise<OpenOrderLine[]> {
  const rows = await runner.query(
    `SELECT c.id AS "customerId", TRIM(c.company_name) AS "customerName", TRIM(COALESCE(c.customer_code, '')) AS "customerCode",
            so.id AS "orderId", so.order_number AS "orderNumber", TO_CHAR(so.delivery_date, 'YYYY-MM-DD') AS "deliveryDate",
            l.id AS "orderItemId", l.item_id AS "itemId",
            TRIM(REGEXP_REPLACE(i.name, '\\s+', ' ', 'g')) AS name, TRIM(i.item_code) AS code,
            UPPER(TRIM(bu.code)) AS "baseUom", UPPER(TRIM(COALESCE(lu.code, bu.code))) AS "lineUom",
            l.quantity::float AS ordered, COALESCE(l.shipped_quantity, 0)::float AS dispatched,
            COALESCE(made.metres, 0)::float AS metres, COALESCE(made.pieces, 0)::float AS pieces
       FROM erp_sales.sales_orders so
       JOIN erp_sales.customers c ON c.id = so.customer_id
       JOIN erp_sales.sales_order_items l ON l.sales_order_id = so.id
       JOIN items i ON i.id = l.item_id AND i.company_id = so.company_id AND i.division_id = $2
                   AND i.item_type = 'FINISHED_GOOD' AND i.status = 'ACTIVE' AND i.is_active = true
       JOIN uoms bu ON bu.id = i.base_uom_id
       LEFT JOIN uoms lu ON lu.id = l.uom_id
       LEFT JOIN LATERAL (
         SELECT SUM(x.net_metres) AS metres, SUM(x.output_pcs) AS pieces FROM ccd_cutting_packing_entries x
          WHERE x.sales_order_item_id = l.id AND x.is_active = true AND x.deleted_at IS NULL AND x.id IS DISTINCT FROM $5::uuid
       ) made ON true
      WHERE so.company_id = $1 AND so.deleted_at IS NULL AND (so.division_id = $2 OR so.division_id IS NULL) AND l.quantity > 0
        AND NOT (UPPER(TRIM(COALESCE(so.status, ''))) = ANY($3)) AND NOT (UPPER(TRIM(COALESCE(l.status, ''))) = ANY($3))
        AND ($4::uuid IS NULL OR l.id = $4)
      ORDER BY 2, so.delivery_date NULLS LAST, so.order_number, l.line_number, l.id`,
    [companyId, divisionId, CLOSED_STATUSES, only.orderItemId ?? null, only.exceptCutId ?? null],
  );
  return rows.flatMap(({ baseUom, lineUom, metres, pieces, ...row }: any): OpenOrderLine[] => {
    const kind = LENGTH_UOMS.includes(baseUom) ? 'COIL' : COUNT_UOMS.includes(baseUom) ? 'PIECE' : null;
    const unit = LENGTH_UOMS.includes(lineUom) ? 'M' : COUNT_UOMS.includes(lineUom) ? 'PCS' : null;
    // A line in KG, for example, cannot be compared with metres or pieces.
    if (!kind || !unit) return [];
    const line = { ...row, kind, unit, cut: r4(unit === 'M' ? metres : pieces) };
    return [{ ...line, remaining: remainingToCut(line) }];
  });
}
