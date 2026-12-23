import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DivisionAccess, isUnrestricted, toDivisionList } from '../../../common/division-scope.util';
import { StockAgingQueryDto, StockLedgerQueryDto } from '../dto/store.dto';

/**
 * Scrap records do not change usable stock, so they never enter a balance. Production reversals of scrap stay in:
 * the recorded stock only agrees with the ledger when they are counted.
 */
const MOVES_STOCK = `sl.transaction_type NOT IN ('MATERIAL_RETURN_SCRAP', 'PRODUCTION_SCRAP', 'SCRAP_DISPOSAL')`;
/** Movements that use stock up. A transfer only moves it, so it does not make an item active. */
const USED = `('MATERIAL_ISSUE', 'ISSUE', 'PRODUCTION_CONSUMPTION', 'PRODUCTION_ISSUE', 'SALES_DELIVERY')`;
/** Movements that put the stock back when an issue, a production entry or a dispatch is undone. */
const UNDONE = `('PRODUCTION_REVERSAL', 'ADJUSTMENT_IN', 'RETURN_IN')`;
const PKT_DAY = `(sl.transaction_date AT TIME ZONE 'Asia/Karachi')::date`;
const SIGNED = `CASE WHEN sl.direction = 'IN' THEN sl.quantity ELSE -sl.quantity END`;

const round4 = (value: unknown) => Number(Number(value || 0).toFixed(4));
const todayPkt = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

export interface StockLocation {
  id: string;
  name: string;
  code: string | null;
  divisionId: string | null;
  isStore: boolean;
}

export type AgingBucket = 'ACTIVE' | 'SLOW' | 'STAGNANT' | 'DEAD';
export const agingBucket = (days: number): AgingBucket =>
  days <= 30 ? 'ACTIVE' : days <= 60 ? 'SLOW' : days <= 90 ? 'STAGNANT' : 'DEAD';

/** Read-only stock reports: the item ledger (bin card) and the aging of idle stock. */
@Injectable()
export class StoreStockReportService {
  constructor(private readonly dataSource: DataSource) {}

  /** Places that hold stock, and the items that ever moved in each. */
  async getOptions(companyId: string, access?: DivisionAccess) {
    const locations = await this.findLocations(companyId, {}, access);
    const items = await this.dataSource.query(
      `SELECT i.id, i.item_code AS code, i.name, held.location_ids AS "locationIds"
         FROM (SELECT item_id, array_agg(DISTINCT warehouse_id::text) AS location_ids
                 FROM (SELECT item_id, warehouse_id FROM stock_ledger WHERE company_id = $1 AND warehouse_id = ANY($2::uuid[])
                       UNION SELECT item_id, warehouse_id FROM inventory_balances
                        WHERE company_id = $1 AND warehouse_id = ANY($2::uuid[]) AND on_hand <> 0) AS seen
                GROUP BY item_id) AS held
         JOIN items i ON i.id = held.item_id
        ORDER BY i.name, i.item_code`,
      [companyId, locations.map((l) => l.id)],
    );
    return { locations, items };
  }

  /** Opening balance, every movement with its running balance, and the closing balance, one block per unit. */
  async getLedger(companyId: string, query: StockLedgerQueryDto, access?: DivisionAccess) {
    const { dateFrom, dateTo } = query;
    if (dateFrom > dateTo) throw new BadRequestException('The start date must be before the end date');
    const locations = await this.findLocations(companyId, query, access);
    const names = new Map(locations.map((l) => [l.id, l.name]));
    const scope = [companyId, query.itemId, locations.map((l) => l.id)];
    const where = `sl.company_id = $1 AND sl.item_id = $2 AND sl.warehouse_id = ANY($3::uuid[])
                   AND ${MOVES_STOCK} AND sl.quantity <> 0`;

    const [[item], openings, balances, rows] = await Promise.all([
      this.dataSource.query(`SELECT id, item_code AS code, name FROM items WHERE company_id = $1 AND id = $2`, [companyId, query.itemId]),
      this.dataSource.query(
        `SELECT sl.uom_id AS "uomId", u.code AS unit, SUM(${SIGNED}) AS quantity
           FROM stock_ledger sl JOIN uoms u ON u.id = sl.uom_id
          WHERE ${where} AND ${PKT_DAY} < $4::date GROUP BY 1, 2`,
        [...scope, dateFrom],
      ),
      this.dataSource.query(
        `SELECT b.uom_id AS "uomId", u.code AS unit, SUM(b.on_hand) AS quantity
           FROM inventory_balances b JOIN uoms u ON u.id = b.uom_id
          WHERE b.company_id = $1 AND b.item_id = $2 AND b.warehouse_id = ANY($3::uuid[]) GROUP BY 1, 2`,
        scope,
      ),
      // Most entries carry a date without a real time, so a day runs in the order it was entered, opening stock first.
      this.dataSource.query(
        `SELECT sl.id, sl.uom_id AS "uomId", u.code AS unit, ${PKT_DAY}::text AS date, sl.created_at AS "enteredAt",
                sl.transaction_type AS "transactionType", sl.reference_type AS "referenceType",
                sl.reference_number AS "referenceNumber", sl.notes, sl.warehouse_id AS "locationId", ${SIGNED} AS quantity
           FROM stock_ledger sl JOIN uoms u ON u.id = sl.uom_id
          WHERE ${where} AND ${PKT_DAY} BETWEEN $4::date AND $5::date
          ORDER BY ${PKT_DAY}, (sl.transaction_type = 'OPENING') DESC, sl.created_at, sl.id`,
        [...scope, dateFrom, dateTo],
      ),
    ]);
    if (!item) throw new NotFoundException('Item not found');

    const units = new Map<string, {
      unit: string; opening: number; totalIn: number; totalOut: number; closing: number; onHand: number; movements: any[];
    }>();
    const unitOf = (row: { uomId: string; unit: string }) => {
      let unit = units.get(row.uomId);
      if (!unit) units.set(row.uomId, unit = { unit: row.unit, opening: 0, totalIn: 0, totalOut: 0, closing: 0, onHand: 0, movements: [] });
      return unit;
    };
    for (const row of openings) {
      const unit = unitOf(row);
      unit.opening = unit.closing = round4(row.quantity);
    }
    for (const row of balances) unitOf(row).onHand = round4(row.quantity);
    for (const { uomId, unit: code, quantity: signed, locationId, ...row } of rows) {
      const unit = unitOf({ uomId, unit: code });
      const quantity = round4(signed);
      if (quantity > 0) unit.totalIn = round4(unit.totalIn + quantity);
      else unit.totalOut = round4(unit.totalOut - quantity);
      unit.closing = round4(unit.closing + quantity);
      unit.movements.push({ ...row, location: names.get(locationId), quantity, balance: unit.closing });
    }
    // The stored balance is the stock now, so it can only be compared with a period that reaches today.
    const reachesToday = dateTo >= todayPkt();
    return {
      item, dateFrom, dateTo, reachesToday,
      units: [...units.values()]
        .filter((u) => u.movements.length || u.opening || (reachesToday && u.onHand))
        .sort((a, b) => b.movements.length - a.movements.length || a.unit.localeCompare(b.unit)),
    };
  }

  /**
   * Stock on hand per item, store and unit with the days it has been idle. Idle days count from the last issue,
   * production use or dispatch. Stock that came in after the item ran out counts from the day it came in.
   */
  async getAging(companyId: string, query: StockAgingQueryDto, costs: boolean, access?: DivisionAccess) {
    const locations = await this.findLocations(companyId, query, access);
    const names = new Map(locations.map((l) => [l.id, l.name]));
    const rows = await this.dataSource.query(
      `WITH stock AS (
         SELECT b.item_id, b.warehouse_id, b.uom_id, SUM(b.on_hand) AS quantity,
                SUM(b.on_hand * COALESCE(NULLIF(b.average_cost, 0), b.unit_cost, 0)) AS value,
                BOOL_OR(b.on_hand > 0 AND COALESCE(NULLIF(b.average_cost, 0), b.unit_cost, 0) = 0) AS unpriced
           FROM inventory_balances b
          WHERE b.company_id = $1 AND b.warehouse_id = ANY($2::uuid[])
          GROUP BY 1, 2, 3 HAVING SUM(b.on_hand) > 0
       ), moves AS MATERIALIZED (
         SELECT sl.item_id, sl.warehouse_id, sl.uom_id, sl.transaction_type AS type,
                COALESCE(sl.reference_id, sl.id) AS document, ${PKT_DAY} AS day, ${SIGNED} AS quantity
           FROM stock_ledger sl
          WHERE sl.company_id = $1 AND sl.warehouse_id = ANY($2::uuid[])
            AND ${MOVES_STOCK} AND sl.quantity <> 0
       ), days AS (
         SELECT item_id, warehouse_id, uom_id, day,
                SUM(SUM(quantity)) OVER (PARTITION BY item_id, warehouse_id, uom_id ORDER BY day) AS balance
           FROM moves GROUP BY 1, 2, 3, 4
       ), emptied AS (
         SELECT item_id, warehouse_id, uom_id, MAX(day) FILTER (WHERE balance <= 0.0001) AS day FROM days GROUP BY 1, 2, 3
       ), stocked AS (
         SELECT d.item_id, d.warehouse_id, d.uom_id, MIN(d.day) AS day
           FROM days d JOIN emptied e USING (item_id, warehouse_id, uom_id)
          WHERE e.day IS NULL OR d.day > e.day GROUP BY 1, 2, 3
       ), used AS (
         -- A document that was fully undone did not use anything.
         SELECT item_id, warehouse_id, MAX(day) AS day FROM (
           SELECT item_id, warehouse_id, document, MAX(day) FILTER (WHERE type IN ${USED}) AS day
             FROM moves WHERE (type IN ${USED} AND quantity < 0) OR (type IN ${UNDONE} AND quantity > 0)
            GROUP BY 1, 2, 3 HAVING SUM(quantity) < -0.0001) AS documents
          GROUP BY 1, 2
       ), moved AS (
         SELECT item_id, warehouse_id, MAX(day) AS day FROM moves GROUP BY 1, 2
       )
       SELECT s.item_id AS "itemId", i.item_code AS "itemCode", i.name AS "itemName", s.warehouse_id AS "locationId",
              u.code AS unit, s.quantity, s.value, s.unpriced,
              used.day::text AS "lastIssue", stocked.day::text AS "stockedSince", moved.day::text AS "lastMovement"
         FROM stock s
         JOIN items i ON i.id = s.item_id
         JOIN uoms u ON u.id = s.uom_id
         LEFT JOIN stocked USING (item_id, warehouse_id, uom_id)
         LEFT JOIN used USING (item_id, warehouse_id)
         LEFT JOIN moved USING (item_id, warehouse_id)`,
      [companyId, locations.map((l) => l.id)],
    );
    const today = todayPkt();
    return {
      asOf: today, costs,
      rows: rows.map((row: any) => {
        const { value, unpriced, ...rest } = row;
        const idleSince = [row.lastIssue, row.stockedSince].filter(Boolean).sort().pop() || row.lastMovement;
        const daysIdle = idleSince ? Math.max(0, daysBetween(idleSince, today)) : null;
        return {
          ...rest,
          location: names.get(row.locationId),
          quantity: round4(row.quantity),
          // A partly priced balance would understate the total, so it counts as having no cost.
          value: unpriced || !costs ? null : Number(Number(value).toFixed(2)),
          idleSince, daysIdle,
          bucket: daysIdle == null ? null : agingBucket(daysIdle),
        };
      }).sort((a: any, b: any) => (b.daysIdle ?? -1) - (a.daysIdle ?? -1) || (b.value ?? 0) - (a.value ?? 0)),
    };
  }

  /** Stores, plus department and dispatch warehouses without a store, inside the caller's divisions. */
  private async findLocations(
    companyId: string,
    query: { divisionId?: string; locationId?: string },
    access?: DivisionAccess,
  ): Promise<StockLocation[]> {
    const locations: StockLocation[] = await this.dataSource.query(
      `SELECT * FROM (
         SELECT w.id, COALESCE(s.store_name, w.name) AS name, COALESCE(s.store_code, w.warehouse_code) AS code,
                COALESCE(s.division_id, w.division_id) AS "divisionId", s.id IS NOT NULL AS "isStore"
           FROM warehouses w
           LEFT JOIN LATERAL (SELECT * FROM stores WHERE warehouse_id = w.id AND company_id = $1 AND status = 'ACTIVE'
                               ORDER BY created_at LIMIT 1) s ON TRUE
          WHERE w.company_id = $1) AS places
        WHERE ($2::uuid[] IS NULL OR "divisionId" = ANY($2::uuid[]))
          AND ($3::uuid IS NULL OR "divisionId" = $3::uuid)
          AND ($4::uuid IS NULL OR id = $4::uuid)
        ORDER BY "isStore" DESC, name`,
      [companyId, isUnrestricted(access) ? null : toDivisionList(access), query.divisionId || null, query.locationId || null],
    );
    if (query.locationId && !locations.length) throw new ForbiddenException('You do not have access to this store.');
    return locations;
  }
}
