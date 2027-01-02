import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { SALES_DELIVERY_PLANS_SQL } from '../../../database/migrations/1839000000000-SalesDeliveryPlans';
import { assertDivisionInScope, isUnrestricted, toDivisionList } from '../../../common/division-scope.util';
import { SaveSalesDeliveryPlanDto } from '../dto/sales-delivery-plan.dto';

export interface DeliveryPlanItemView {
  id: string;
  lineNo: number;
  itemId: string | null;
  itemName: string;
  quantity: number;
  uom: 'GRS' | 'M';
  packSize: number | null;
  packCount: number | null;
  packCountManual: boolean;
  weightKg: number | null;
  weightManual: boolean;
}

export interface DeliveryPlanDropView {
  id: string;
  dropNo: number;
  deliveryDate: string;
  notes: string | null;
  items: DeliveryPlanItemView[];
}

export interface DeliveryPlanView {
  id: string;
  customerId: string;
  customerName: string;
  customerCode: string | null;
  divisionId: string | null;
  divisionCode: 'SPI' | 'CCD';
  title: string;
  planMonth: string;
  salesOrderId: string | null;
  salesOrderNumber: string | null;
  notes: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  drops: DeliveryPlanDropView[];
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
const day = (v: unknown): string => {
  if (v instanceof Date) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, '0');
    const d = String(v.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(v ?? '').slice(0, 10);
};

/**
 * Customer multi-drop delivery schedules. Plain SQL over three additive tables
 * in erp_sales; no other sales table is ever written.
 */
@Injectable()
export class SalesDeliveryPlanService implements OnModuleInit {
  private readonly logger = new Logger(SalesDeliveryPlanService.name);

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.dataSource.query(SALES_DELIVERY_PLANS_SQL);
    } catch (err: any) {
      this.logger.warn(`Could not ensure delivery plan tables: ${err?.message || err}`);
    }
  }

  // ===================== READ =====================

  async findAll(filter: {
    companyId: string;
    from?: string;
    to?: string;
    customerId?: string;
    divisionId?: string;
    allowedDivisionIds?: string[];
  }): Promise<DeliveryPlanView[]> {
    const params: unknown[] = [filter.companyId];
    const where: string[] = ['p.company_id = $1', 'p.deleted_at IS NULL'];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (filter.customerId) add('p.customer_id = ?', filter.customerId);
    if (filter.divisionId) add('p.division_id = ?', filter.divisionId);
    if (filter.from && filter.to) {
      params.push(filter.from, filter.to);
      const a = `$${params.length - 1}`;
      const b = `$${params.length}`;
      where.push(
        `(p.plan_month BETWEEN date_trunc('month', ${a}::date)::date AND ${b}::date
          OR EXISTS (SELECT 1 FROM erp_sales.sales_delivery_plan_drops d0
                     WHERE d0.plan_id = p.id AND d0.delivery_date BETWEEN ${a}::date AND ${b}::date))`,
      );
    }
    if (!isUnrestricted(filter.allowedDivisionIds)) {
      const ids = toDivisionList(filter.allowedDivisionIds);
      if (ids.length === 0) return [];
      const start = params.length + 1;
      params.push(...ids);
      where.push(`p.division_id IN (${ids.map((_, i) => `$${start + i}`).join(', ')})`);
    }
    const rows: any[] = await this.dataSource.query(
      `SELECT p.*, c.company_name, c.customer_code, so.order_number
         FROM erp_sales.sales_delivery_plans p
         LEFT JOIN erp_sales.customers c ON c.id = p.customer_id
         LEFT JOIN erp_sales.sales_orders so ON so.id = p.sales_order_id
        WHERE ${where.join(' AND ')}
        ORDER BY p.plan_month DESC, p.created_at DESC
        LIMIT 500`,
      params,
    );
    return this.hydrate(this.dataSource.manager, rows);
  }

  async findOne(id: string, companyId: string, allowedDivisionIds?: string[]): Promise<DeliveryPlanView> {
    return this.loadOne(this.dataSource.manager, id, companyId, allowedDivisionIds);
  }

  /** Sellable finished goods for the planner, with packing and weight master data. */
  async itemOptions(companyId: string, divisionId?: string, search?: string): Promise<any[]> {
    const params: unknown[] = [companyId];
    const where = ['i.company_id = $1', "COALESCE(i.status, 'ACTIVE') = 'ACTIVE'", 'COALESCE(i.is_active, true) = true'];
    if (divisionId) {
      params.push(divisionId);
      where.push(`(i.division_id = $${params.length} OR i.division_id IS NULL)`);
    }
    if (search) {
      params.push(`%${search}%`);
      where.push(`(i.name ILIKE $${params.length} OR i.item_code ILIKE $${params.length})`);
    }
    const rows: any[] = await this.dataSource.query(
      `SELECT i.id, i.item_code, i.name, i.division_id, i.is_sellable,
              i.packaging_size, i.packaging_unit, i.weight_per_piece, i.weight_per_meter, i.finished_weight_per_meter,
              su.code AS sales_uom, bu.code AS base_uom
         FROM items i
         LEFT JOIN uoms su ON su.id = i.sales_uom_id
         LEFT JOIN uoms bu ON bu.id = i.base_uom_id
        WHERE ${where.join(' AND ')}
        ORDER BY i.is_sellable DESC, i.item_code ASC
        LIMIT 300`,
      params,
    );
    return rows.map((r) => ({
      id: r.id,
      itemCode: r.item_code,
      name: r.name,
      divisionId: r.division_id,
      isSellable: Boolean(r.is_sellable),
      uom: String(r.sales_uom || r.base_uom || '').toUpperCase() || null,
      packagingSize: num(r.packaging_size),
      packagingUnit: r.packaging_unit || null,
      weightPerPiece: num(r.weight_per_piece),
      weightPerMeter: num(r.finished_weight_per_meter) ?? num(r.weight_per_meter),
    }));
  }

  // ===================== WRITE =====================

  async create(dto: SaveSalesDeliveryPlanDto, companyId: string, userId: string | null, allowedDivisionIds?: string[]) {
    this.validate(dto, allowedDivisionIds);
    return this.dataSource.transaction(async (m) => {
      const [row] = await m.query(
        `INSERT INTO erp_sales.sales_delivery_plans
           (company_id, customer_id, division_id, division_code, title, plan_month, sales_order_id, notes, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, date_trunc('month', $6::date)::date, $7, $8, $9, $9)
         RETURNING id`,
        [companyId, dto.customerId, dto.divisionId || null, dto.divisionCode, dto.title.trim(), dto.planMonth, dto.salesOrderId || null, dto.notes || null, userId],
      );
      await this.writeDrops(m, row.id, dto);
      return this.loadOne(m, row.id, companyId, allowedDivisionIds);
    });
  }

  async update(id: string, dto: SaveSalesDeliveryPlanDto, companyId: string, userId: string | null, allowedDivisionIds?: string[]) {
    this.validate(dto, allowedDivisionIds);
    return this.dataSource.transaction(async (m) => {
      await this.loadOne(m, id, companyId, allowedDivisionIds);
      await m.query(
        `UPDATE erp_sales.sales_delivery_plans
            SET customer_id = $2, division_id = $3, division_code = $4, title = $5,
                plan_month = date_trunc('month', $6::date)::date, sales_order_id = $7, notes = $8,
                updated_by = $9, updated_at = now()
          WHERE id = $1`,
        [id, dto.customerId, dto.divisionId || null, dto.divisionCode, dto.title.trim(), dto.planMonth, dto.salesOrderId || null, dto.notes || null, userId],
      );
      // Drops and items are owned by the plan: replace them wholesale.
      await m.query(`DELETE FROM erp_sales.sales_delivery_plan_drops WHERE plan_id = $1`, [id]);
      await this.writeDrops(m, id, dto);
      return this.loadOne(m, id, companyId, allowedDivisionIds);
    });
  }

  async remove(id: string, companyId: string, userId: string | null, allowedDivisionIds?: string[]) {
    await this.loadOne(this.dataSource.manager, id, companyId, allowedDivisionIds);
    await this.dataSource.query(
      `UPDATE erp_sales.sales_delivery_plans SET deleted_at = now(), deleted_by = $2, updated_at = now() WHERE id = $1`,
      [id, userId],
    );
    return { id };
  }

  // ===================== HELPERS =====================

  private validate(dto: SaveSalesDeliveryPlanDto, allowedDivisionIds?: string[]) {
    if (!isUnrestricted(allowedDivisionIds)) {
      assertDivisionInScope(dto.divisionId, allowedDivisionIds, 'You do not have access to this division.');
    }
    const unit = dto.divisionCode === 'CCD' ? 'M' : 'GRS';
    dto.drops.forEach((drop, i) => {
      drop.items.forEach((item) => {
        if (item.uom !== unit) {
          throw new BadRequestException(`Delivery ${i + 1}: ${item.itemName} must be in ${unit} for this division.`);
        }
      });
    });
  }

  private async writeDrops(m: EntityManager, planId: string, dto: SaveSalesDeliveryPlanDto) {
    const drops = [...dto.drops].sort((a, b) => String(a.deliveryDate).localeCompare(String(b.deliveryDate)));
    for (let i = 0; i < drops.length; i += 1) {
      const drop = drops[i];
      const [d] = await m.query(
        `INSERT INTO erp_sales.sales_delivery_plan_drops (plan_id, drop_no, delivery_date, notes)
         VALUES ($1, $2, $3::date, $4) RETURNING id`,
        [planId, i + 1, String(drop.deliveryDate).slice(0, 10), drop.notes || null],
      );
      for (let j = 0; j < drop.items.length; j += 1) {
        const it = drop.items[j];
        await m.query(
          `INSERT INTO erp_sales.sales_delivery_plan_items
             (plan_id, drop_id, line_no, item_id, item_name, quantity, uom, pack_size, pack_count, pack_count_manual, weight_kg, weight_manual)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            planId,
            d.id,
            j + 1,
            it.itemId || null,
            it.itemName.trim(),
            it.quantity,
            it.uom,
            it.packSize ?? null,
            it.packCount ?? null,
            Boolean(it.packCountManual),
            it.weightKg ?? null,
            Boolean(it.weightManual),
          ],
        );
      }
    }
  }

  private async loadOne(m: EntityManager, id: string, companyId: string, allowedDivisionIds?: string[]): Promise<DeliveryPlanView> {
    const rows: any[] = await m.query(
      `SELECT p.*, c.company_name, c.customer_code, so.order_number
         FROM erp_sales.sales_delivery_plans p
         LEFT JOIN erp_sales.customers c ON c.id = p.customer_id
         LEFT JOIN erp_sales.sales_orders so ON so.id = p.sales_order_id
        WHERE p.id = $1 AND p.company_id = $2 AND p.deleted_at IS NULL`,
      [id, companyId],
    );
    if (!rows.length) throw new NotFoundException('Delivery plan not found');
    if (!isUnrestricted(allowedDivisionIds) && !toDivisionList(allowedDivisionIds).includes(rows[0].division_id)) {
      throw new NotFoundException('Delivery plan not found');
    }
    const [plan] = await this.hydrate(m, rows);
    return plan;
  }

  private async hydrate(m: EntityManager, rows: any[]): Promise<DeliveryPlanView[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [drops, items]: [any[], any[]] = await Promise.all([
      m.query(
        `SELECT * FROM erp_sales.sales_delivery_plan_drops WHERE plan_id = ANY($1::uuid[]) ORDER BY drop_no ASC`,
        [ids],
      ),
      m.query(
        `SELECT line.*, i.item_code, i.packaging_size, i.packaging_unit, i.packaging_type
           FROM erp_sales.sales_delivery_plan_items line
           JOIN erp_sales.sales_delivery_plans p ON p.id = line.plan_id
           LEFT JOIN public.items i ON i.id = line.item_id AND i.company_id = p.company_id
          WHERE line.plan_id = ANY($1::uuid[]) ORDER BY line.line_no ASC`,
        [ids],
      ),
    ]);
    return rows.map((r) => ({
      id: r.id,
      customerId: r.customer_id,
      customerName: r.company_name || 'Unknown Customer',
      customerCode: r.customer_code || null,
      divisionId: r.division_id,
      divisionCode: r.division_code === 'CCD' ? 'CCD' : 'SPI',
      title: r.title,
      planMonth: day(r.plan_month),
      salesOrderId: r.sales_order_id,
      salesOrderNumber: r.order_number || null,
      notes: r.notes,
      status: r.status,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      drops: drops
        .filter((d) => d.plan_id === r.id)
        .map((d) => ({
          id: d.id,
          dropNo: Number(d.drop_no),
          deliveryDate: day(d.delivery_date),
          notes: d.notes,
          items: items
            .filter((it) => it.drop_id === d.id)
            .map((it) => ({
              id: it.id,
              lineNo: Number(it.line_no),
              itemId: it.item_id,
              itemName: it.item_name,
              quantity: Number(it.quantity) || 0,
              uom: it.uom === 'M' ? 'M' : 'GRS',
              masterPack: { itemCode: it.item_code, packagingSize: num(it.packaging_size),
                packagingUnit: it.packaging_unit, packagingType: it.packaging_type },
              packSize: num(it.pack_size),
              packCount: num(it.pack_count),
              packCountManual: Boolean(it.pack_count_manual),
              weightKg: num(it.weight_kg),
              weightManual: Boolean(it.weight_manual),
            })),
        })),
    }));
  }
}
