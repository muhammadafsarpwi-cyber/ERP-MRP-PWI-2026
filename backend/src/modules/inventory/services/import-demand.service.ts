import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

const LEAD_MONTHS = 4;
const SAFETY_MONTHS = 1;
const HISTORY_DAYS = 90;
const MS_PER_DAY = 86_400_000;

type Quantity = { uomId: string; uom: string; qty: number };
type Purchase = Quantity & { poCode: string; eta: string | null };
type Consumption = Quantity & { source: 'Production' | 'Store Issues' };
type ImportItem = {
  itemId: string; itemCode: string; name: string; divisionId: string | null; division: string | null;
  category: string; gramsPerMeter: number | null; manualForecast: number | null;
  baseUomId: string; baseUom: string; stock: Quantity[]; purchases: Purchase[]; consumption: Consumption[];
  asOf: string; leadDate: string;
};

export interface ImportDemandUpdate {
  gramsPerMeter?: number | null;
  monthlyForecast?: number | null;
  forecastUnit?: 'BASE' | 'M';
}

function isMeter(code: string): boolean {
  return ['M', 'MTR', 'METER', 'METRE'].includes(code.toUpperCase());
}

@Injectable()
export class ImportDemandService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async list(companyId: string, divisionIds?: string[]) {
    const [items, conversions] = await Promise.all([
      this.dataSource.query<ImportItem[]>(`
        WITH clock AS (SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date AS today),
        enrolled AS (
          SELECT i.id, i.item_code, i.name, i.company_id, i.division_id, i.base_uom_id,
                 COALESCE(i.import_category, 'OTHER_IMPORTED') AS category, i.grams_per_meter, i.import_monthly_forecast
            FROM items i
           WHERE i.company_id = $1 AND i.origin = 'IMPORTED' AND i.status = 'ACTIVE' AND i.is_active = true
             AND ($2::uuid[] IS NULL OR i.division_id = ANY($2::uuid[]))
        ), stocks AS (
          SELECT b.item_id, b.uom_id, u.code, SUM(COALESCE(b.available, b.on_hand - COALESCE(b.reserved, 0))) AS qty
            FROM enrolled i JOIN inventory_balances b ON b.item_id = i.id AND b.company_id = i.company_id
            JOIN warehouses w ON w.id = b.warehouse_id JOIN uoms u ON u.id = b.uom_id
           WHERE b.status = 'ACTIVE' AND b.is_active = true
             AND ($2::uuid[] IS NULL OR COALESCE(w.division_id, i.division_id) = ANY($2::uuid[]))
           GROUP BY b.item_id, b.uom_id, u.code
        ), receipts AS (
          SELECT i.id AS item_id, po.po_code, u.id AS uom_id, u.code,
                 COALESCE(po.eta_date, po.expected_delivery_date, l.required_date)::text AS eta,
                 SUM(l.quantity - COALESCE(l.received_quantity, 0)) AS qty
            FROM enrolled i JOIN purchase_order_lines l ON l.item_id = i.id
            JOIN purchase_orders po ON po.id = l.po_id AND po.company_id = i.company_id
            LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, po.warehouse_id)
            JOIN uoms u ON u.id = l.uom_id
           WHERE po.status IN ('APPROVED', 'PARTIALLY_RECEIVED') AND po.is_active = true AND l.is_active = true
             AND l.quantity > COALESCE(l.received_quantity, 0)
             AND ($2::uuid[] IS NULL OR COALESCE(w.division_id, po.division_id, i.division_id) = ANY($2::uuid[]))
           GROUP BY i.id, po.po_code, u.id, u.code, 5
        ), movements AS (
          SELECT i.id AS item_id, u.id AS uom_id, u.code,
                 CASE WHEN sl.reference_type = 'PRODUCTION_ENTRY' THEN 'Production' ELSE 'Store Issues' END AS source,
                 SUM(CASE WHEN sl.direction = 'OUT' THEN sl.quantity ELSE -sl.quantity END) AS qty
            FROM enrolled i JOIN stock_ledger sl ON sl.item_id = i.id AND sl.company_id = i.company_id
            JOIN warehouses w ON w.id = sl.warehouse_id JOIN uoms u ON u.id = sl.uom_id
            LEFT JOIN production_entries p ON sl.reference_type = 'PRODUCTION_ENTRY' AND sl.reference_id = p.id
            LEFT JOIN material_returns mr ON sl.reference_type = 'MATERIAL_RETURN' AND sl.reference_id = mr.id
            CROSS JOIN clock
           WHERE sl.transaction_date >= ((clock.today - ($3::int - 1))::timestamp AT TIME ZONE 'Asia/Karachi')
             AND sl.transaction_date < ((clock.today + 1)::timestamp AT TIME ZONE 'Asia/Karachi')
             AND ($2::uuid[] IS NULL OR COALESCE(sl.division_id, p.division_id, w.division_id, i.division_id) = ANY($2::uuid[]))
             AND ((sl.reference_type = 'PRODUCTION_ENTRY'
                   AND (sl.transaction_type = 'PRODUCTION_CONSUMPTION'
                        OR (sl.transaction_type = 'PRODUCTION_REVERSAL' AND sl.notes LIKE 'Reversal of PRODUCTION_CONSUMPTION%')))
                  OR sl.reference_type = 'MATERIAL_ISSUE'
                  OR (mr.id IS NOT NULL AND sl.transaction_type <> 'MATERIAL_RETURN_SCRAP'))
           GROUP BY i.id, u.id, u.code, 4
        )
        SELECT i.id AS "itemId", i.item_code AS "itemCode", i.name, i.division_id AS "divisionId", d.name AS division,
               i.category, i.grams_per_meter::float8 AS "gramsPerMeter", i.import_monthly_forecast::float8 AS "manualForecast",
               u.id AS "baseUomId", u.code AS "baseUom", clock.today::text AS "asOf",
               (clock.today + make_interval(months => $4::int))::date::text AS "leadDate",
               COALESCE((SELECT jsonb_agg(jsonb_build_object('uomId', s.uom_id, 'uom', s.code, 'qty', s.qty))
                           FROM stocks s WHERE s.item_id = i.id), '[]') AS stock,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('uomId', p.uom_id, 'uom', p.code, 'qty', p.qty,
                                                           'poCode', p.po_code, 'eta', p.eta) ORDER BY p.eta, p.po_code)
                           FROM receipts p WHERE p.item_id = i.id), '[]') AS purchases,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('uomId', m.uom_id, 'uom', m.code, 'qty', m.qty, 'source', m.source))
                           FROM movements m WHERE m.item_id = i.id), '[]') AS consumption
          FROM enrolled i JOIN uoms u ON u.id = i.base_uom_id LEFT JOIN divisions d ON d.id = i.division_id CROSS JOIN clock
         ORDER BY i.item_code`, [companyId, divisionIds ?? null, HISTORY_DAYS, LEAD_MONTHS]),
      this.dataSource.query<Array<{ from: string; to: string; factor: number }>>(`
        SELECT c.from_uom_id AS "from", c.to_uom_id AS "to", c.conversion_factor::float8 AS factor
          FROM uom_conversions c JOIN uoms f ON f.id = c.from_uom_id JOIN uoms t ON t.id = c.to_uom_id
         WHERE c.status = 'ACTIVE' AND c.is_active = true AND c.conversion_factor > 0
           AND (f.company_id IS NULL OR f.company_id = $1) AND (t.company_id IS NULL OR t.company_id = $1)`, [companyId]),
    ]);
    const factors = new Map(conversions.map((c) => [`${c.from}:${c.to}`, c.factor]));
    return items.map(({ stock, purchases, consumption, ...item }) => {
      const { baseUom, baseUomId, gramsPerMeter, asOf, leadDate } = item;
      const kgBase = baseUom.toUpperCase() === 'KG';
      const meterBase = isMeter(baseUom);
      const toMeters = (qty: number | null) => qty == null ? null
        : meterBase ? qty : kgBase && gramsPerMeter ? qty * 1000 / gramsPerMeter : null;
      let missingConversion = false;
      const toBase = (entry: Quantity): number | null => {
        if (entry.uomId === baseUomId) return entry.qty;
        if (kgBase && isMeter(entry.uom)) {
          if (gramsPerMeter) return entry.qty * gramsPerMeter / 1000;
        } else if (meterBase && entry.uom.toUpperCase() === 'KG') {
          if (gramsPerMeter) return entry.qty * 1000 / gramsPerMeter;
        } else {
          const factor = factors.get(`${entry.uomId}:${baseUomId}`);
          const inverse = factors.get(`${baseUomId}:${entry.uomId}`);
          if (factor) return entry.qty * factor;
          if (inverse) return entry.qty / inverse;
        }
        if (entry.qty !== 0) missingConversion = true;
        return entry.qty === 0 ? 0 : null;
      };
      const sum = (entries: Quantity[]) => entries.reduce((qty, entry) => qty + (toBase(entry) ?? 0), 0);
      const available = sum(stock);
      const incoming = purchases.map(({ poCode, eta, ...entry }) => {
        const quantity = toBase(entry);
        return { poCode, eta, quantity, meters: toMeters(quantity), orderedUnit: entry.uom, pendingOrdered: entry.qty };
      });
      const totalIncoming = incoming.reduce((total, shipment) => total + (shipment.quantity ?? 0), 0);
      const production = sum(consumption.filter((entry) => entry.source === 'Production'));
      const storeIssues = sum(consumption.filter((entry) => entry.source === 'Store Issues'));
      // Prefer shop-floor consumption to avoid counting an issue and its later production use twice.
      const source = production > 0 ? 'Production' : storeIssues > 0 ? 'Store Issues' : item.manualForecast !== null ? 'Manual' : null;
      const monthly = source === 'Production' ? production / 3 : source === 'Store Issues' ? storeIssues / 3 : item.manualForecast;
      const daily = monthly === null ? null : monthly / 30;
      const target = monthly === null ? null : monthly * (LEAD_MONTHS + SAFETY_MONTHS);
      const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / MS_PER_DAY;
      let supply = available;
      let minBalance = available;
      let datedIncoming = 0;
      // Undated and overdue shipments remain visible but are excluded from the forecast.
      for (const shipment of incoming) {
        if (!shipment.eta || shipment.eta < asOf || shipment.eta > leadDate || shipment.quantity == null) continue;
        if (daily !== null) minBalance = Math.min(minBalance, supply - daysBetween(asOf, shipment.eta) * daily);
        supply += shipment.quantity;
        datedIncoming += shipment.quantity;
      }
      const projectedBalance = daily === null ? null : supply - daysBetween(asOf, leadDate) * daily;
      const reorder = missingConversion || monthly === null || target === null ? null : Math.max(0, target - supply);
      const alert = missingConversion ? 'Review UOM' : reorder === null ? 'Forecast Required'
        : reorder > 0.000001 || Math.min(minBalance, projectedBalance ?? 0) < -0.000001 ? 'Order Today' : 'Healthy';
      return {
        ...item, leadMonths: LEAD_MONTHS, safetyMonths: SAFETY_MONTHS, available, availableMeters: toMeters(available),
        incoming, totalIncoming, incomingMeters: toMeters(totalIncoming), datedIncoming, monthly, monthlyMeters: toMeters(monthly),
        source, target, projectedBalance, reorder, reorderMeters: toMeters(reorder), alert,
        monthsCover: monthly && monthly > 0 ? Math.max(0, available) / monthly : null,
        daysCover: daily && daily > 0 ? Math.max(0, available) / daily : null,
      };
    });
  }

  async update(companyId: string, itemId: string, settings: ImportDemandUpdate, actorId?: string, divisionIds?: string[]) {
    if (settings.gramsPerMeter === undefined && settings.monthlyForecast === undefined) {
      throw new BadRequestException('Enter a conversion rate or a monthly forecast.');
    }
    await this.dataSource.transaction(async (manager) => {
      const [item] = await manager.query(
        `SELECT i.grams_per_meter::float8 AS "gramsPerMeter", u.code AS uom
           FROM items i JOIN uoms u ON u.id = i.base_uom_id
          WHERE i.id = $1 AND i.company_id = $2 AND i.origin = 'IMPORTED' AND i.is_active = true AND i.status = 'ACTIVE'
            AND ($3::uuid[] IS NULL OR i.division_id = ANY($3::uuid[])) FOR UPDATE OF i`,
        [itemId, companyId, divisionIds ?? null],
      );
      if (!item) throw new NotFoundException('Imported item not found.');
      const grams = settings.gramsPerMeter === undefined ? item.gramsPerMeter : settings.gramsPerMeter;
      let forecast = settings.monthlyForecast;
      if (forecast != null && settings.forecastUnit === 'M' && !isMeter(item.uom)) {
        if (item.uom.toUpperCase() !== 'KG' || !grams) throw new BadRequestException('Enter a grams-per-meter rate before saving a forecast in meters.');
        forecast = forecast * grams / 1000;
      }
      if (forecast != null && forecast >= 1e13) throw new BadRequestException('The forecast exceeds the supported range.');
      await manager.query(
        `UPDATE items SET grams_per_meter = $2,
            import_monthly_forecast = CASE WHEN $3::boolean THEN $4::numeric ELSE import_monthly_forecast END,
            updated_by = $5, updated_at = NOW() WHERE id = $1`,
        [itemId, grams, forecast !== undefined, forecast ?? null, actorId ?? null],
      );
    });
  }
}
