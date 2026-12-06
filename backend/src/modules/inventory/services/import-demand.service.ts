import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

const LEAD_MONTHS = 4;
const SAFETY_MONTHS = 1;
const HISTORY_DAYS = 90;
const MS_PER_DAY = 86_400_000;

type Quantity = { uomId: string; uom: string; qty: number };
type Purchase = Quantity & { poId: string; poCode: string; eta: string | null; supplierName: string | null;
  stage: string | null; status: string; fileNumber: string | null; origin: string; ordered: number; received: number };
type Consumption = Quantity & { source: 'Production' | 'Store Issues' };
type ImportItem = {
  itemId: string; itemCode: string; name: string; divisionId: string | null; division: string | null; divisionCode: string | null;
  category: string; gramsPerMeter: number | null; manualForecast: number | null;
  companyId: string; baseUomId: string; baseUom: string; stock: Quantity[]; purchases: Purchase[]; consumption: Consumption[];
  importLeadTimeMonths: number; safetyBufferMonths: number;
  asOf: string; leadDate: string;
};

export interface ImportDemandUpdate {
  gramsPerMeter?: number | null;
  monthlyForecast?: number | null;
  forecastUnit?: 'BASE' | 'M';
  importLeadTimeMonths?: number;
  safetyBufferMonths?: number;
}

const PE_LINER_TIERS = [
  { parentCode: 'CCD-FGR-001', spiralWipCode: 'WIP-CS-001', spiralWipLabel: 'Spiral Core 3.75 mm 2P', linerCode: 'CCD-221002', defaultGramsPerMeter: 2.4 },
  { parentCode: 'CCD-FGR-002', spiralWipCode: 'WIP-CS-002', spiralWipLabel: 'Spiral Core 4.50 mm 2P', linerCode: 'CCD-212003', defaultGramsPerMeter: 3.2 },
  { parentCode: 'CCD-FGR-003', spiralWipCode: 'WIP-CS-003', spiralWipLabel: 'Spiral Core 5.45 mm 2P', linerCode: 'CCD-221004', defaultGramsPerMeter: 4.3 },
  { parentCode: 'CCD-FGR-004', spiralWipCode: 'WIP-CS-004', spiralWipLabel: 'Spiral Core 6.50 mm 2P', linerCode: 'CCD-221013', defaultGramsPerMeter: 5.4 },
  { parentCode: 'CCD-FGR-005', spiralWipCode: 'WIP-CS-005', spiralWipLabel: 'Spiral Core 7.50 mm 2P', linerCode: 'CCD-221014', defaultGramsPerMeter: 6.6 },
] as const;

export interface ParentDemand {
  itemId: string; parentCode: string; parentName: string;
  spiralWipCode: string | null; spiralWipName: string | null; spiralWipMeters: number;
  ordered: number; shipped: number;
  pending: number; ready: number; recent: number; withoutLiner: number | null; needsReview: boolean;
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
                 COALESCE(i.import_category, 'OTHER_IMPORTED') AS category, i.grams_per_meter, i.import_monthly_forecast,
                 i.import_lead_time_months, i.safety_buffer_months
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
          SELECT i.id AS item_id, po.id AS po_id, po.po_code, u.id AS uom_id, u.code,
                 COALESCE(po.eta_date, po.expected_delivery_date, l.required_date)::text AS eta,
                 s.name AS supplier, po.import_stage, po.status, po.lc_tt_number, po.purchase_origin,
                 SUM(l.quantity) AS ordered, SUM(COALESCE(l.received_quantity, 0)) AS received,
                 SUM(l.quantity - COALESCE(l.received_quantity, 0)) AS qty
            FROM enrolled i JOIN purchase_order_lines l ON l.item_id = i.id
            JOIN purchase_orders po ON po.id = l.po_id AND po.company_id = i.company_id
            LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, po.warehouse_id)
            LEFT JOIN suppliers s ON s.id = po.supplier_id
            JOIN uoms u ON u.id = l.uom_id
           WHERE po.status IN ('APPROVED', 'PARTIALLY_RECEIVED') AND po.is_active = true AND l.is_active = true
             AND l.quantity > COALESCE(l.received_quantity, 0)
             AND ($2::uuid[] IS NULL OR COALESCE(w.division_id, po.division_id, i.division_id) = ANY($2::uuid[]))
           GROUP BY i.id, po.id, u.id, s.name, 6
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
               d.division_code AS "divisionCode", i.company_id AS "companyId",
               i.category, i.grams_per_meter::float8 AS "gramsPerMeter", i.import_monthly_forecast::float8 AS "manualForecast",
               COALESCE(i.import_lead_time_months, 4)::float8 AS "importLeadTimeMonths", COALESCE(i.safety_buffer_months, 1)::float8 AS "safetyBufferMonths",
               u.id AS "baseUomId", u.code AS "baseUom", clock.today::text AS "asOf",
               (clock.today + make_interval(months => $4::int))::date::text AS "leadDate",
               COALESCE((SELECT jsonb_agg(jsonb_build_object('uomId', s.uom_id, 'uom', s.code, 'qty', s.qty))
                           FROM stocks s WHERE s.item_id = i.id), '[]') AS stock,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('uomId', p.uom_id, 'uom', p.code, 'qty', p.qty,
                     'poId', p.po_id, 'poCode', p.po_code, 'eta', p.eta, 'supplierName', p.supplier, 'stage', p.import_stage,
                     'status', p.status, 'fileNumber', p.lc_tt_number, 'origin', p.purchase_origin, 'ordered', p.ordered, 'received', p.received) ORDER BY p.eta, p.po_code)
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
      const incoming = purchases.map(({ uom, uomId, qty, ordered, received, ...purchase }) => {
        const entry = { uom, uomId, qty };
        const quantity = toBase(entry);
        return { ...purchase, quantity, meters: toMeters(quantity), orderedUnit: uom, pendingOrdered: qty,
          orderedMeters: toMeters(toBase({ ...entry, qty: ordered })), receivedMeters: toMeters(toBase({ ...entry, qty: received })) };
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

  async peLiner(companyId: string, divisionIds?: string[]) {
    const [items, parents] = await Promise.all([
      this.list(companyId, divisionIds),
      this.dataSource.query<ParentDemand[]>(`
        WITH explicit AS (
          SELECT * FROM unnest($3::text[], $4::text[], $5::text[], $6::text[])
            AS t(parent_code, liner_code, spiral_wip_code, spiral_wip_label)
        ), ccd AS (
          SELECT id FROM divisions WHERE company_id = $1 AND division_code = 'DIV-002-CCD'
            AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
        ), liners AS (
          SELECT i.id, i.item_code, i.grams_per_meter FROM items i JOIN ccd d ON d.id = i.division_id
           WHERE i.company_id = $1 AND i.origin = 'IMPORTED' AND i.import_category = 'PE_LINER'
             AND i.is_active AND i.status = 'ACTIVE'
        ), products AS (
          SELECT i.id, i.item_code, i.name, i.base_uom_id, u.code AS unit,
                 COALESCE(NULLIF(i.finished_weight_per_meter, 0), NULLIF(i.weight_per_meter, 0)) AS kg_per_meter
            FROM items i JOIN ccd d ON d.id = i.division_id JOIN uoms u ON u.id = i.base_uom_id
           WHERE i.company_id = $1 AND i.is_active AND i.status = 'ACTIVE'
             AND (i.item_type = 'FINISHED_GOOD' OR i.item_code LIKE 'CCD-FGR-%')
        ), latest_bom AS (
          SELECT DISTINCT ON (b.product_id) b.id, b.product_id, b.base_quantity
            FROM bill_of_materials b JOIN products p ON p.id = b.product_id
           WHERE b.company_id = $1 AND b.status = 'ACTIVE' AND b.is_active AND b.deleted_at IS NULL
             AND (b.effective_from IS NULL OR b.effective_from <= CURRENT_TIMESTAMP)
             AND (b.effective_to IS NULL OR b.effective_to >= CURRENT_TIMESTAMP)
           ORDER BY b.product_id, b.effective_from DESC NULLS LAST, b.updated_at DESC, b.id
        ), mappings AS (
          SELECT l.id AS liner_id, p.id AS parent_id, 1::numeric AS ratio
            FROM explicit e JOIN products p ON p.item_code = e.parent_code JOIN liners l ON l.item_code = e.liner_code
          UNION ALL
          SELECT l.id, p.id, CASE WHEN BOOL_OR(UPPER(u.code) NOT IN ('M','MTR','METER','METRE','KG')
                            OR (UPPER(u.code) = 'KG' AND COALESCE(l.grams_per_meter,0) <= 0)) THEN NULL ELSE SUM(CASE
                    WHEN UPPER(u.code) IN ('M','MTR','METER','METRE') THEN bl.quantity
                    WHEN UPPER(u.code) = 'KG' AND l.grams_per_meter > 0 THEN bl.quantity * 1000 / l.grams_per_meter
                  END) / NULLIF(b.base_quantity * (CASE
                    WHEN UPPER(p.unit) IN ('M','MTR','METER','METRE') THEN 1
                    WHEN UPPER(p.unit) = 'KG' THEN 1 / NULLIF(p.kg_per_meter, 0) END), 0) END
            FROM latest_bom b JOIN products p ON p.id = b.product_id
            JOIN bom_lines bl ON bl.bom_id = b.id AND bl.is_active JOIN liners l ON l.id = bl.item_id
            JOIN uoms u ON u.id = bl.uom_id
           WHERE NOT EXISTS (SELECT 1 FROM explicit e WHERE e.parent_code = p.item_code)
           GROUP BY l.id, p.id, b.base_quantity, p.unit, p.kg_per_meter
        ), sales AS (
          SELECT p.id,
                 SUM(q.qty) FILTER (WHERE q.open) AS ordered,
                 SUM(LEAST(q.qty, q.shipped)) FILTER (WHERE q.open) AS shipped,
                 SUM(GREATEST(q.qty - q.shipped, 0)) FILTER (WHERE q.open) AS pending,
                 SUM(q.qty) FILTER (WHERE q.recent) AS recent,
                 BOOL_OR(q.qty IS NULL AND (q.open OR q.recent)) AS invalid
            FROM products p
            JOIN erp_sales.sales_order_items li ON li.item_id = p.id
            JOIN erp_sales.sales_orders so ON so.id = li.sales_order_id AND so.company_id = $1
            LEFT JOIN uoms u ON u.id = li.uom_id
            CROSS JOIN LATERAL (SELECT CASE WHEN UPPER(COALESCE(u.code,p.unit)) IN ('M','MTR','METER','METRE') THEN 1
                          WHEN UPPER(COALESCE(u.code,p.unit)) = 'KG' THEN 1 / NULLIF(p.kg_per_meter,0) END AS to_m) c
            CROSS JOIN LATERAL (SELECT li.quantity * c.to_m AS qty, COALESCE(li.shipped_quantity,0) * c.to_m AS shipped,
                   UPPER(COALESCE(so.status,'')) NOT IN ('DELIVERED','CLOSED') AS open,
                   so.order_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date - 90 AS recent) q
           WHERE so.deleted_at IS NULL AND UPPER(COALESCE(so.status,'DRAFT')) NOT IN ('DRAFT','CANCELLED','CANCELED','VOID','REJECTED')
             AND UPPER(COALESCE(li.status,'')) NOT IN ('CANCELLED','CANCELED','VOID','REJECTED')
             AND (so.division_id IS NULL OR so.division_id IN (SELECT id FROM ccd))
             AND EXISTS (SELECT 1 FROM mappings m WHERE m.parent_id = p.id)
           GROUP BY p.id
        ), finished AS (
          SELECT p.id, SUM(GREATEST(COALESCE(b.available,b.on_hand - COALESCE(b.reserved,0)),0) *
                 CASE WHEN UPPER(u.code) IN ('M','MTR','METER','METRE') THEN 1
                      WHEN UPPER(u.code) = 'KG' THEN 1 / NULLIF(p.kg_per_meter,0) END) AS qty,
                 BOOL_OR(b.on_hand > 0 AND UPPER(u.code) NOT IN ('M','MTR','METER','METRE')
                    AND (UPPER(u.code) <> 'KG' OR p.kg_per_meter IS NULL)) AS invalid
            FROM products p JOIN inventory_balances b ON b.item_id = p.id AND b.company_id = $1
            JOIN warehouses w ON w.id = b.warehouse_id JOIN uoms u ON u.id = b.uom_id
           WHERE b.is_active AND b.status = 'ACTIVE' AND w.warehouse_type = 'FINISHED_GOODS'
             AND (w.division_id IS NULL OR w.division_id IN (SELECT id FROM ccd))
             AND EXISTS (SELECT 1 FROM mappings m WHERE m.parent_id = p.id)
           GROUP BY p.id
        ), spiral_wip AS (
          SELECT e.parent_code,
                 e.spiral_wip_code,
                 COALESCE(MAX(wi.name), MAX(e.spiral_wip_label)) AS spiral_wip_name,
                 COALESCE(SUM(
                   GREATEST(COALESCE(b.available, b.on_hand - COALESCE(b.reserved, 0)), 0) *
                   CASE
                     WHEN UPPER(u.code) IN ('M','MTR','METER','METRE') THEN 1
                     WHEN UPPER(u.code) = 'KG' THEN 1 / NULLIF(COALESCE(NULLIF(wi.finished_weight_per_meter, 0), NULLIF(wi.weight_per_meter, 0)), 0)
                     ELSE COALESCE(
                       (SELECT uc.conversion_factor
                          FROM uom_conversions uc JOIN uoms tu ON tu.id = uc.to_uom_id
                         WHERE uc.from_uom_id = u.id AND UPPER(tu.code) IN ('M','MTR','METER','METRE')
                           AND uc.is_active = true AND uc.status = 'ACTIVE' AND uc.conversion_factor > 0
                         LIMIT 1),
                       (SELECT 1 / uc.conversion_factor
                          FROM uom_conversions uc JOIN uoms fu ON fu.id = uc.from_uom_id
                         WHERE uc.to_uom_id = u.id AND UPPER(fu.code) IN ('M','MTR','METER','METRE')
                           AND uc.is_active = true AND uc.status = 'ACTIVE' AND uc.conversion_factor > 0
                         LIMIT 1),
                       0
                     )
                   END
                 ), 0) AS qty
            FROM explicit e
            LEFT JOIN items wi ON wi.company_id = $1 AND wi.item_code = e.spiral_wip_code
              AND wi.is_active AND wi.status = 'ACTIVE'
            LEFT JOIN inventory_balances b ON b.company_id = $1 AND b.item_id = wi.id
              AND b.is_active AND b.status = 'ACTIVE'
              AND EXISTS (
                SELECT 1 FROM warehouses w
                 WHERE w.id = b.warehouse_id
                   AND (w.division_id IS NULL OR w.division_id IN (SELECT id FROM ccd))
              )
            LEFT JOIN uoms u ON u.id = b.uom_id
           GROUP BY e.parent_code, e.spiral_wip_code
        ), without_liner_lots AS (
          SELECT DISTINCT sl.item_id, sl.batch_id
            FROM stock_ledger sl JOIN products p ON p.id = sl.item_id
            JOIN production_entries e ON e.id = sl.reference_id AND e.company_id = sl.company_id
           WHERE sl.company_id = $1 AND sl.batch_id IS NOT NULL AND sl.reference_type = 'PRODUCTION_ENTRY'
             AND sl.transaction_type = 'PRODUCTION_RECEIPT' AND sl.direction = 'IN' AND e.deleted_at IS NULL AND e.is_active
             AND (UPPER(e.packing_mode) = 'WITHOUT_PE_LINER' OR sl.notes ILIKE '%[WITHOUT PE LINER]%')
        ), without_liner AS (
          SELECT lot.item_id, COALESCE(SUM(GREATEST(COALESCE(b.on_hand,0),0) * CASE
                   WHEN UPPER(u.code) IN ('M','MTR','METER','METRE') THEN 1
                   WHEN UPPER(u.code) = 'KG' THEN 1 / NULLIF(p.kg_per_meter,0) END),0) AS qty
            FROM without_liner_lots lot JOIN products p ON p.id = lot.item_id
            LEFT JOIN inventory_balances b ON b.company_id = $1 AND b.item_id = lot.item_id AND b.batch_id = lot.batch_id
              AND b.is_active AND b.status = 'ACTIVE' AND EXISTS (SELECT 1 FROM warehouses w WHERE w.id = b.warehouse_id
                AND w.warehouse_type = 'WORK_IN_PROGRESS' AND (w.division_id IS NULL OR w.division_id IN (SELECT id FROM ccd)))
            LEFT JOIN uoms u ON u.id = b.uom_id GROUP BY lot.item_id
        )
        SELECT m.liner_id AS "itemId", p.item_code AS "parentCode", p.name AS "parentName",
               sw.spiral_wip_code AS "spiralWipCode", sw.spiral_wip_name AS "spiralWipName",
               COALESCE(sw.qty * m.ratio, 0)::float8 AS "spiralWipMeters",
               COALESCE(s.ordered * m.ratio,0)::float8 AS ordered, COALESCE(s.shipped * m.ratio,0)::float8 AS shipped,
               COALESCE(s.pending * m.ratio,0)::float8 AS pending, COALESCE(f.qty * m.ratio,0)::float8 AS ready,
               COALESCE(s.recent * m.ratio,0)::float8 AS recent,
               (wl.qty * m.ratio)::float8 AS "withoutLiner",
               (m.ratio IS NULL OR m.ratio <= 0 OR COALESCE(s.invalid,false) OR COALESCE(f.invalid,false)) AS "needsReview"
          FROM mappings m JOIN products p ON p.id = m.parent_id
          LEFT JOIN sales s ON s.id = p.id LEFT JOIN finished f ON f.id = p.id
          LEFT JOIN spiral_wip sw ON sw.parent_code = p.item_code
          LEFT JOIN without_liner wl ON wl.item_id = p.id
         ORDER BY p.item_code`, [
          companyId,
          divisionIds ?? null,
          PE_LINER_TIERS.map((t) => t.parentCode),
          PE_LINER_TIERS.map((t) => t.linerCode),
          PE_LINER_TIERS.map((t) => t.spiralWipCode),
          PE_LINER_TIERS.map((t) => t.spiralWipLabel),
        ]),
    ]);
    const parentsByItem = new Map<string, ParentDemand[]>();
    for (const parent of parents) {
      const group = parentsByItem.get(parent.itemId) ?? [];
      group.push(parent);
      parentsByItem.set(parent.itemId, group);
    }
    const tierByLinerCode = new Map<string, (typeof PE_LINER_TIERS)[number]>(
      PE_LINER_TIERS.map((t) => [t.linerCode.toUpperCase(), t]),
    );
    return items
      .filter((item) => item.category === 'PE_LINER' && item.divisionCode === 'DIV-002-CCD')
      .map((item) => {
        const tier = tierByLinerCode.get(String(item.itemCode || '').trim().toUpperCase());
        const itemParents = parentsByItem.get(item.itemId) ?? [];
        const effectiveGrams = item.gramsPerMeter ?? tier?.defaultGramsPerMeter ?? null;
        const shouldBackfillMeters = item.gramsPerMeter == null && effectiveGrams != null && item.baseUom.toUpperCase() === 'KG';
        const kgToMeters = (qty: number | null | undefined) =>
          qty == null || !effectiveGrams ? null : (qty * 1000) / effectiveGrams;
        const spiralWipMeters = itemParents.reduce((sum, p) => sum + Number(p.spiralWipMeters || 0), 0);
        const spiralWipCode = tier?.spiralWipCode ?? itemParents.find((p) => p.spiralWipCode)?.spiralWipCode ?? null;
        const spiralWipName = itemParents.find((p) => p.spiralWipName)?.spiralWipName ?? tier?.spiralWipLabel ?? null;
        const spiralWipKg = effectiveGrams ? Number(((spiralWipMeters * effectiveGrams) / 1000).toFixed(4)) : null;
        return {
          ...item,
          gramsPerMeter: effectiveGrams,
          ...(shouldBackfillMeters
            ? {
                availableMeters: kgToMeters(item.available),
                incomingMeters: kgToMeters(item.totalIncoming),
                monthlyMeters: kgToMeters(item.monthly),
                reorderMeters: kgToMeters(item.reorder),
                incoming: item.incoming.map((po) => ({
                  ...po,
                  meters: po.meters ?? kgToMeters(po.quantity),
                  orderedMeters: po.orderedMeters ?? kgToMeters(po.orderedUnit.toUpperCase() === 'KG' ? po.pendingOrdered : null),
                  receivedMeters: po.receivedMeters,
                })),
              }
            : {}),
          spiralWipCode,
          spiralWipName,
          spiralWipMeters,
          spiralWipKg,
          parents: itemParents,
        };
      });
  }

  async update(companyId: string, itemId: string, settings: ImportDemandUpdate, actorId?: string, divisionIds?: string[]) {
    if (settings.gramsPerMeter === undefined && settings.monthlyForecast === undefined
        && settings.importLeadTimeMonths === undefined && settings.safetyBufferMonths === undefined) {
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
            updated_by = $5, updated_at = NOW(),
            import_lead_time_months = COALESCE($6::numeric, import_lead_time_months),
            safety_buffer_months = COALESCE($7::numeric, safety_buffer_months) WHERE id = $1`,
        [itemId, grams, forecast !== undefined, forecast ?? null, actorId ?? null,
          settings.importLeadTimeMonths ?? null, settings.safetyBufferMonths ?? null],
      );
    });
  }
}
