import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PRODUCT_COSTING_SCHEMA_SQL } from '../../../database/migrations/1832000000000-ProductCostingSheet';

export type CostingDivisionKey = 'CCD' | 'SPOKE';

export const COSTING_DIVISIONS: Record<CostingDivisionKey, {
  code: string;
  label: string;
  baseUnit: 'M' | 'PCS';
  packFactor: number;
}> = {
  CCD: {
    code: 'DIV-002-CCD',
    label: 'Control Cable Division',
    baseUnit: 'M',
    packFactor: 100,
  },
  SPOKE: {
    code: 'DIV-001-SPI',
    label: 'Spoke Division',
    baseUnit: 'PCS',
    packFactor: 144,
  },
};

export const OVERHEAD_FIELDS = [
  'electricity',
  'generator_fuel',
  'salaries',
  'overtime',
  'allowances_benefits',
  'water_gas',
  'maintenance_tooling',
  'rent_admin_other',
] as const;
export type OverheadField = (typeof OVERHEAD_FIELDS)[number];

const OVERHEAD_SPLIT_SCHEMA_SQL = `
  ALTER TABLE public.finance_costing_overheads
    ADD COLUMN IF NOT EXISTS salaries numeric(19, 4) CHECK (salaries >= 0),
    ADD COLUMN IF NOT EXISTS overtime numeric(19, 4) NOT NULL DEFAULT 0 CHECK (overtime >= 0),
    ADD COLUMN IF NOT EXISTS allowances_benefits numeric(19, 4) NOT NULL DEFAULT 0 CHECK (allowances_benefits >= 0);
`;
// Legacy periods stored the entire labor amount in one field. Read it as Salaries
// until the period is saved with an explicit breakdown, including an explicit zero.
const OVERHEAD_SELECT = OVERHEAD_FIELDS.map((field) =>
  field === 'salaries' ? 'COALESCE(salaries, salaries_wages) AS salaries' : field,
).join(', ');
const DEFAULT_WASTAGE_PCT = 1;

export interface CostingRate {
  rate: number;
  source: 'STOCK_LEDGER' | 'PURCHASE_ORDER' | 'ITEM_MASTER' | 'SAVED' | 'NONE';
  itemCodes: string[];
}

export interface CostingRecipe {
  steelGrams: number;
  linerGrams: number;
  compoundGrams: number;
  nippleCostPerPack: number;
  packingPerPack: number;
  wastagePct: number;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round = (n: number, dp = 4): number => {
  const f = 10 ** dp;
  return Math.round((Number(n) || 0) * f) / f;
};
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Extracts the casing size in mm from names like "5 MM PVC 2P Outer Casing". */
export const parseSizeMm = (name: string | null | undefined): number | null => {
  const m = String(name || '').match(/(\d+(?:\.\d+)?)\s*mm/i);
  return m ? Number(m[1]) : null;
};

function usesPeLiner(itemCode: string, name: string): boolean {
  return /^CCD-FGR-00[1-5]$/i.test(itemCode)
    || /(?:^|[^a-z0-9])2\s*p(?=$|[^a-z0-9])/i.test(name);
}

@Injectable()
export class ProductCostingService {
  private readonly logger = new Logger(ProductCostingService.name);
  private schemaReady: Promise<void> | null = null;

  constructor(private readonly dataSource: DataSource) {}

  /** Additive, idempotent schema guard so the sheet works before migrations are applied. */
  private ensureSchema(): Promise<void> {
    if (!this.schemaReady) {
      this.schemaReady = this.dataSource
        .query(PRODUCT_COSTING_SCHEMA_SQL + OVERHEAD_SPLIT_SCHEMA_SQL)
        .then(() => undefined)
        .catch((err) => {
          this.schemaReady = null;
          this.logger.error(`Product costing schema guard failed: ${err?.message}`);
          throw err;
        });
    }
    return this.schemaReady;
  }

  parseDivision(raw?: string): CostingDivisionKey {
    const key = String(raw || 'CCD').toUpperCase();
    if (key !== 'CCD' && key !== 'SPOKE') {
      throw new BadRequestException('division must be CCD or SPOKE');
    }
    return key;
  }

  parsePeriod(from?: string, to?: string): { from: string; to: string } {
    if (!from || !to || !ISO_DATE.test(from) || !ISO_DATE.test(to)) {
      throw new BadRequestException('from and to must be YYYY-MM-DD dates');
    }
    if (to < from) throw new BadRequestException('to must be on or after from');
    return { from, to };
  }

  private async resolveDivisionId(companyId: string, key: CostingDivisionKey): Promise<string | null> {
    const rows = await this.dataSource.query(
      `SELECT id FROM public.divisions WHERE company_id = $1 AND division_code = $2 LIMIT 1`,
      [companyId, COSTING_DIVISIONS[key].code],
    );
    return rows[0]?.id ?? null;
  }

  /**
   * Latest per-KG rate for a set of items: last inbound stock-ledger unit cost,
   * else last PKR purchase-order price, else item master cost price. Averaged across items.
   */
  private async resolveRate(companyId: string, itemIds: string[]): Promise<CostingRate> {
    if (!itemIds.length) return { rate: 0, source: 'NONE', itemCodes: [] };
    const rows: Array<{ item_code: string; ledger_rate: string | null; po_rate: string | null; master_rate: string | null }> =
      await this.dataSource.query(
        `SELECT i.item_code,
                (SELECT sl.unit_cost FROM public.stock_ledger sl
                  WHERE sl.item_id = i.id AND sl.company_id = $1 AND sl.unit_cost > 0
                    AND UPPER(COALESCE(sl.direction, 'IN')) = 'IN'
                  ORDER BY sl.transaction_date DESC, sl.created_at DESC LIMIT 1) AS ledger_rate,
                (SELECT pol.unit_price FROM public.purchase_order_lines pol
                   JOIN public.purchase_orders po ON po.id = pol.po_id
                  WHERE pol.item_id = i.id AND po.company_id = $1 AND pol.unit_price > 0
                    AND COALESCE(UPPER(po.currency_code), 'PKR') = 'PKR'
                    AND COALESCE(UPPER(po.status), '') NOT IN ('CANCELLED', 'REJECTED', 'DRAFT')
                  ORDER BY po.order_date DESC, po.created_at DESC LIMIT 1) AS po_rate,
                NULLIF(i.cost_price, 0) AS master_rate
           FROM public.items i
          WHERE i.id = ANY($2::uuid[])`,
        [companyId, itemIds],
      );
    const picked = rows
      .map((r) => {
        if (num(r.ledger_rate) > 0) return { code: r.item_code, rate: num(r.ledger_rate), source: 'STOCK_LEDGER' as const };
        if (num(r.po_rate) > 0) return { code: r.item_code, rate: num(r.po_rate), source: 'PURCHASE_ORDER' as const };
        if (num(r.master_rate) > 0) return { code: r.item_code, rate: num(r.master_rate), source: 'ITEM_MASTER' as const };
        return null;
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
    if (!picked.length) return { rate: 0, source: 'NONE', itemCodes: rows.map((r) => r.item_code) };
    // Average only the most trustworthy source available, so stale master prices never skew live rates.
    const priority = ['STOCK_LEDGER', 'PURCHASE_ORDER', 'ITEM_MASTER'] as const;
    const source = priority.find((p) => picked.some((x) => x.source === p)) ?? 'ITEM_MASTER';
    const best = picked.filter((p) => p.source === source);
    const rate = best.reduce((s, p) => s + p.rate, 0) / best.length;
    return { rate: round(rate, 2), source, itemCodes: best.map((p) => p.code) };
  }

  async getSheet(companyId: string, divisionKey: CostingDivisionKey, from: string, to: string) {
    await this.ensureSchema();
    const div = COSTING_DIVISIONS[divisionKey];
    const divisionId = await this.resolveDivisionId(companyId, divisionKey);
    if (!divisionId) {
      throw new BadRequestException(`${div.label} (${div.code}) is not configured for this company`);
    }

    // 1) Actual production output per finished good, normalized to base unit (M or PCS).
    const output: Array<{ item_id: string; qty: string; entries: string }> = await this.dataSource.query(
      `SELECT pe.item_id,
              SUM(CASE WHEN UPPER(COALESCE(u.code, '')) = 'GRS' THEN pe.actual_quantity * 144
                       WHEN UPPER(COALESCE(u.code, '')) = 'DZN' THEN pe.actual_quantity * 12
                       ELSE pe.actual_quantity END) AS qty,
              COUNT(*) AS entries
         FROM public.production_entries pe
         JOIN public.items i ON i.id = pe.item_id
         LEFT JOIN public.uoms u ON u.id = pe.uom_id
        WHERE pe.company_id = $1
          AND i.division_id = $2
          AND i.item_type = 'FINISHED_GOOD'
          AND i.is_active = true
          AND pe.deleted_at IS NULL
          AND COALESCE(pe.is_active, true) = true
          AND pe.entry_date BETWEEN $3::date AND $4::date
        GROUP BY pe.item_id`,
      [companyId, divisionId, from, to],
    );
    const outputByItem = new Map(output.map((o) => [o.item_id, { qty: num(o.qty), entries: num(o.entries) }]));

    // 2) The active finished-goods catalog defines the sheet even in periods with no output.
    const items: Array<any> = await this.dataSource.query(
      `SELECT i.id, i.item_code, i.name, i.weight_per_meter, i.finished_weight_per_meter, i.weight_per_piece,
              i.selling_price, i.production_in_item_id,
              COALESCE(
                CASE WHEN wip.item_code LIKE 'WIP-CS-%' THEN wip.weight_per_meter END,
                CASE WHEN core.item_code LIKE 'WIP-CS-%' THEN core.weight_per_meter END
              ) AS linked_core_wpm,
              core.production_in_item_id AS core_in_id
         FROM public.items i
         LEFT JOIN public.items wip ON wip.id = i.production_in_item_id
         LEFT JOIN public.items core ON core.id = wip.production_in_item_id
        WHERE i.company_id = $1 AND i.division_id = $2 AND i.item_type = 'FINISHED_GOOD'
          AND i.is_active = true`,
      [companyId, divisionId],
    );

    // 3) Saved profile overrides.
    const profileRows = await this.dataSource.query(
      `SELECT rates, recipes, selling_prices, updated_at FROM public.finance_costing_profiles
        WHERE company_id = $1 AND division_key = $2`,
      [companyId, divisionKey],
    );
    const profile = profileRows[0] || { rates: {}, recipes: {}, selling_prices: {}, updated_at: null };

    // 4) Latest selling price per item from sales orders (per base unit).
    const itemIds = items.map((i) => i.id);
    const priceRows: Array<{ item_id: string; unit_price: string; uom: string | null; order_number: string; order_date: string }> =
      itemIds.length
        ? await this.dataSource.query(
            `SELECT DISTINCT ON (soi.item_id) soi.item_id, soi.unit_price, u.code AS uom, so.order_number, so.order_date
               FROM erp_sales.sales_order_items soi
               JOIN erp_sales.sales_orders so ON so.id = soi.sales_order_id
               LEFT JOIN public.uoms u ON u.id = soi.uom_id
              WHERE so.company_id = $1 AND soi.item_id = ANY($2::uuid[])
                AND so.deleted_at IS NULL AND soi.unit_price > 0
                AND LOWER(COALESCE(so.status, '')) NOT IN ('cancelled', 'draft', 'rejected')
              ORDER BY soi.item_id, so.order_date DESC, so.created_at DESC`,
            [companyId, itemIds],
          )
        : [];
    const priceByItem = new Map(priceRows.map((p) => [p.item_id, p]));

    // 5) Material rates + per-product composition.
    let rates: Record<string, CostingRate>;
    const recipeDefaults = new Map<string, CostingRecipe>();

    if (divisionKey === 'CCD') {
      const liners: Array<{ id: string; item_code: string; name: string; grams_per_meter: string }> = await this.dataSource.query(
        `SELECT id, item_code, name, grams_per_meter FROM public.items
          WHERE company_id = $1 AND import_category = 'PE_LINER' AND COALESCE(is_active, true) = true`,
        [companyId],
      );
      const linerBySize = new Map<number, number>();
      for (const l of liners) {
        const size = parseSizeMm(l.name);
        if (size != null && num(l.grams_per_meter) > 0 && !linerBySize.has(size)) linerBySize.set(size, num(l.grams_per_meter));
      }
      const compound: Array<{ id: string }> = await this.dataSource.query(
        `SELECT id FROM public.items
          WHERE company_id = $1 AND COALESCE(is_active, true) = true
            AND (name ILIKE '%PVC DANA%' OR name ILIKE '%PVC COMPOUND%' OR name ILIKE '%PVC GRANULE%')`,
        [companyId],
      );
      // Steel wire feeding the spiral cores (core -> flat strip -> RM wire).
      const coreInputIds = items.map((i) => i.core_in_id).filter(Boolean);
      const wire: Array<{ id: string }> = coreInputIds.length
        ? await this.dataSource.query(
            `SELECT DISTINCT w.id FROM public.items s JOIN public.items w ON w.id = s.production_in_item_id
              WHERE s.id = ANY($1::uuid[]) AND w.item_type = 'RAW_MATERIAL'`,
            [coreInputIds],
          )
        : [];
      rates = {
        steelWire: await this.resolveRate(companyId, wire.map((w) => w.id)),
        pvcCompound: await this.resolveRate(companyId, compound.map((c) => c.id)),
        peLiner: await this.resolveRate(companyId, liners.map((l) => l.id)),
      };
      for (const it of items) {
        const size = parseSizeMm(it.name);
        const steel = num(it.weight_per_meter ?? it.linked_core_wpm) * 1000;
        const liner = size != null && usesPeLiner(it.item_code, it.name) ? linerBySize.get(size) ?? 0 : 0;
        const finished = num(it.finished_weight_per_meter) * 1000;
        const compoundGrams = finished > 0 ? Math.max(0, finished - steel - liner) : 0;
        recipeDefaults.set(it.id, {
          steelGrams: round(steel, 3),
          linerGrams: round(liner, 3),
          compoundGrams: round(compoundGrams, 3),
          nippleCostPerPack: 0,
          packingPerPack: 0,
          wastagePct: DEFAULT_WASTAGE_PCT,
        });
      }
    } else {
      const wire: Array<{ id: string }> = await this.dataSource.query(
        `SELECT i.id FROM public.items i
          WHERE i.company_id = $1 AND i.item_type = 'RAW_MATERIAL' AND COALESCE(i.is_active, true) = true
            AND i.name ILIKE 'Steel Wire Coil%'`,
        [companyId],
      );
      rates = { steelWire: await this.resolveRate(companyId, wire.map((w) => w.id)) };
      // Nipple paired with each spoke: active BOM line first, else name suffix ("…__225X17 Nipple").
      const nipples: Array<{ id: string; name: string; weight_per_piece: string; cost_price: string }> = await this.dataSource.query(
        `SELECT id, name, weight_per_piece, cost_price FROM public.items
          WHERE company_id = $1 AND item_type = 'FINISHED_GOOD' AND item_code LIKE 'FG-NP-%'`,
        [companyId],
      );
      const bomNipples: Array<{ product_id: string; nipple_id: string }> = itemIds.length
        ? await this.dataSource.query(
            `SELECT DISTINCT ON (b.product_id) b.product_id, l.item_id AS nipple_id
               FROM public.bill_of_materials b
               JOIN public.bom_lines l ON l.bom_id = b.id
               JOIN public.items n ON n.id = l.item_id
              WHERE b.product_id = ANY($1::uuid[]) AND UPPER(b.status) = 'ACTIVE' AND n.item_code LIKE 'FG-NP-%'
              ORDER BY b.product_id, b.updated_at DESC NULLS LAST`,
            [itemIds],
          )
        : [];
      const nippleById = new Map(nipples.map((n) => [n.id, n]));
      const norm = (s: string) => s.replace(/\s+/g, '').toUpperCase();
      const nippleByName = new Map(nipples.map((n) => [norm(n.name), n]));
      const nippleRate = await this.resolveRate(companyId, nipples.map((n) => n.id));
      // Item and ledger costs are per piece. Only a purchase order price is already per GRS.
      const { packFactor } = COSTING_DIVISIONS.SPOKE;
      const fallbackPerPack = nippleRate.rate * (nippleRate.source === 'PURCHASE_ORDER' ? 1 : packFactor);
      for (const it of items) {
        const viaBom = bomNipples.find((b) => b.product_id === it.id);
        const suffix = String(it.name || '').split('__')[1];
        const nipple = (viaBom && nippleById.get(viaBom.nipple_id)) || (suffix ? nippleByName.get(norm(suffix)) : undefined);
        const fgGrams = num(it.weight_per_piece) * 1000;
        const nippleGrams = nipple ? num(nipple.weight_per_piece) * 1000 : 0;
        recipeDefaults.set(it.id, {
          steelGrams: round(Math.max(0, fgGrams - nippleGrams), 3),
          linerGrams: 0,
          compoundGrams: 0,
          nippleCostPerPack: round(nipple ? num(nipple.cost_price) * packFactor || fallbackPerPack : 0, 2),
          packingPerPack: 0,
          wastagePct: DEFAULT_WASTAGE_PCT,
        });
      }
    }

    // Apply saved rate overrides.
    for (const [key, val] of Object.entries(profile.rates || {})) {
      if (rates[key] && num(val) > 0) rates[key] = { ...rates[key], rate: num(val), source: 'SAVED' };
    }

    const products = items
      .map((it) => {
        const base = recipeDefaults.get(it.id)!;
        const saved = (profile.recipes || {})[it.id] || {};
        const linerApplicable = divisionKey === 'CCD' && usesPeLiner(it.item_code, it.name);
        const recipe: CostingRecipe = { ...base };
        for (const k of Object.keys(base) as Array<keyof CostingRecipe>) {
          if (k === 'linerGrams' && divisionKey === 'CCD' && !linerApplicable) continue;
          if (saved[k] !== undefined && saved[k] !== null && Number.isFinite(Number(saved[k]))) recipe[k] = num(saved[k]);
        }
        const price = priceByItem.get(it.id);
        // Selling price is expressed per pricing unit: per M (CCD) / per Gross (Spoke).
        let sellingPrice = 0;
        let sellingSource = 'NONE';
        if (price) {
          const uom = String(price.uom || '').toUpperCase();
          sellingPrice = divisionKey === 'SPOKE' && uom === 'PCS' ? num(price.unit_price) * 144 : num(price.unit_price);
          sellingSource = `Sales Order ${price.order_number}`;
        } else if (num(it.selling_price) > 0) {
          sellingPrice = num(it.selling_price);
          sellingSource = 'Item Price List';
        }
        const savedPrice = num((profile.selling_prices || {})[it.id]);
        if (savedPrice > 0) {
          sellingPrice = savedPrice;
          sellingSource = 'Saved Simulation';
        }
        const out = outputByItem.get(it.id);
        return {
          itemId: it.id,
          itemCode: it.item_code,
          itemName: it.name,
          sizeMm: parseSizeMm(it.name),
          linerApplicable,
          producedQty: round(out?.qty ?? 0, 2),
          entryCount: out?.entries ?? 0,
          recipe,
          recipeDefaults: base,
          sellingPrice: round(sellingPrice, 4),
          sellingPriceSource: sellingSource,
        };
      })
      .sort((a, b) => a.itemCode.localeCompare(b.itemCode, 'en', { numeric: true }));

    const overheadRows = await this.dataSource.query(
      `SELECT ${OVERHEAD_SELECT}, notes, updated_at FROM public.finance_costing_overheads
        WHERE company_id = $1 AND division_key = $2 AND period_start = $3::date AND period_end = $4::date`,
      [companyId, divisionKey, from, to],
    );
    const oh = overheadRows[0];
    const overheads = Object.fromEntries(OVERHEAD_FIELDS.map((f) => [f, oh ? num(oh[f]) : 0])) as Record<OverheadField, number>;

    return {
      division: divisionKey,
      divisionLabel: div.label,
      divisionCode: div.code,
      baseUnit: div.baseUnit,
      packFactor: div.packFactor,
      period: { from, to },
      totalProducedQty: round(products.reduce((s, p) => s + p.producedQty, 0), 2),
      rates,
      products,
      overheads,
      overheadsSaved: !!oh,
      overheadsUpdatedAt: oh?.updated_at ?? null,
      overheadNotes: oh?.notes ?? null,
      profileUpdatedAt: profile.updated_at ?? null,
    };
  }

  async listOverheadPresets(companyId: string, divisionKey: CostingDivisionKey) {
    await this.ensureSchema();
    const rows = await this.dataSource.query(
      `SELECT id, to_char(period_start, 'YYYY-MM-DD') AS period_start, to_char(period_end, 'YYYY-MM-DD') AS period_end,
              ${OVERHEAD_SELECT}, notes, updated_at
         FROM public.finance_costing_overheads
        WHERE company_id = $1 AND division_key = $2
        ORDER BY period_start DESC, period_end DESC
        LIMIT 36`,
      [companyId, divisionKey],
    );
    return rows.map((r: any) => ({
      id: r.id,
      periodStart: r.period_start,
      periodEnd: r.period_end,
      notes: r.notes,
      updatedAt: r.updated_at,
      total: round(OVERHEAD_FIELDS.reduce((s, f) => s + num(r[f]), 0), 2),
      ...Object.fromEntries(OVERHEAD_FIELDS.map((f) => [f, num(r[f])])),
    }));
  }

  async saveOverheads(
    companyId: string,
    userId: string | null,
    body: { division?: string; from?: string; to?: string; notes?: string; salaries_wages?: unknown } & Partial<Record<OverheadField, unknown>>,
  ) {
    await this.ensureSchema();
    const divisionKey = this.parseDivision(body.division);
    const { from, to } = this.parsePeriod(body.from, body.to);
    const values = OVERHEAD_FIELDS.map((f) => {
      const v = num(f === 'salaries' ? body.salaries ?? body.salaries_wages : body[f]);
      if (v < 0) throw new BadRequestException(`${f} cannot be negative`);
      return round(v, 4);
    });
    const notes = body.notes ? String(body.notes).slice(0, 2000) : null;
    const cols = OVERHEAD_FIELDS.join(', ');
    const params = OVERHEAD_FIELDS.map((_, i) => `$${i + 5}`).join(', ');
    const updates = OVERHEAD_FIELDS.map((f) => `${f} = EXCLUDED.${f}`).join(', ');
    const notesParam = `$${5 + values.length}`;
    const userParam = `$${6 + values.length}`;
    await this.dataSource.query(
      `INSERT INTO public.finance_costing_overheads
         (company_id, division_key, period_start, period_end, ${cols}, notes, created_by, updated_by)
       VALUES ($1, $2, $3::date, $4::date, ${params}, ${notesParam}, ${userParam}, ${userParam})
       ON CONFLICT (company_id, division_key, period_start, period_end)
       DO UPDATE SET ${updates}, notes = EXCLUDED.notes, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [companyId, divisionKey, from, to, ...values, notes, userId],
    );
    return { division: divisionKey, from, to, ...Object.fromEntries(OVERHEAD_FIELDS.map((f, i) => [f, values[i]])) };
  }

  async saveProfile(
    companyId: string,
    userId: string | null,
    body: { division?: string; rates?: Record<string, unknown>; recipes?: Record<string, unknown>; sellingPrices?: Record<string, unknown> },
  ) {
    await this.ensureSchema();
    const divisionKey = this.parseDivision(body.division);
    const allowedRates = divisionKey === 'CCD' ? ['steelWire', 'pvcCompound', 'peLiner'] : ['steelWire'];
    const rates: Record<string, number> = {};
    for (const k of allowedRates) {
      const v = num(body.rates?.[k]);
      if (v > 0) rates[k] = round(v, 4);
    }
    const recipeKeys: Array<keyof CostingRecipe> = ['steelGrams', 'linerGrams', 'compoundGrams', 'nippleCostPerPack', 'packingPerPack', 'wastagePct'];
    const recipes: Record<string, Partial<CostingRecipe>> = {};
    for (const [itemId, raw] of Object.entries(body.recipes || {})) {
      if (!/^[0-9a-f-]{36}$/i.test(itemId) || !raw || typeof raw !== 'object') continue;
      const r: Partial<CostingRecipe> = {};
      for (const k of recipeKeys) {
        const v = (raw as any)[k];
        if (v === undefined || v === null || v === '') continue;
        const n = num(v);
        if (n < 0 || (k === 'wastagePct' && n > 100)) throw new BadRequestException(`Invalid ${k} for item ${itemId}`);
        r[k] = round(n, 4);
      }
      if (Object.keys(r).length) recipes[itemId] = r;
    }
    const sellingPrices: Record<string, number> = {};
    for (const [itemId, v] of Object.entries(body.sellingPrices || {})) {
      if (/^[0-9a-f-]{36}$/i.test(itemId) && num(v) > 0) sellingPrices[itemId] = round(num(v), 4);
    }
    await this.dataSource.query(
      `INSERT INTO public.finance_costing_profiles (company_id, division_key, rates, recipes, selling_prices, updated_by)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6)
       ON CONFLICT (company_id, division_key)
       DO UPDATE SET rates = EXCLUDED.rates, recipes = EXCLUDED.recipes, selling_prices = EXCLUDED.selling_prices,
                     updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [companyId, divisionKey, JSON.stringify(rates), JSON.stringify(recipes), JSON.stringify(sellingPrices), userId],
    );
    return { division: divisionKey, rates, recipes, sellingPrices };
  }
}
