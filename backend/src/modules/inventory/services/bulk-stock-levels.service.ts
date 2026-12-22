import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { DataSource, EntityManager } from 'typeorm';
import { assertDivisionInScope, isUnrestricted, toDivisionList } from '../../../common/division-scope.util';
import { storeItemCondition } from '../../../common/store-item-scope.util';
import { ItemService } from '../../item/services/item.service';
import { BulkStockLevelRowDto, BulkStockLevelsDto } from '../dto/bulk-stock-levels.dto';

export interface BulkStockLevelsActor {
  companyId: string;
  userId: string | null;
  email: string | null;
  scope: string[] | undefined;
}

export interface StockLevelValues {
  minStock: number;
  reorderLevel: number;
  /** The Maximum Stock. */
  targetStock: number;
  /** Whole days. 0 when not set. */
  leadTimeDays: number;
  supplierCode: string | null;
}

export interface BulkStockLevelResult {
  itemCode: string;
  itemName: string | null;
  uomCode: string | null;
  divisionName: string | null;
  status: 'READY' | 'UNCHANGED' | 'INVALID';
  errors: string[];
  current: StockLevelValues | null;
  next: StockLevelValues | null;
}

export interface BulkStockLevelsResponse {
  saved: boolean;
  ready: number;
  unchanged: number;
  invalid: number;
  rows: BulkStockLevelResult[];
}

/** A row to write. A null level, lead time or supplier is left as it is. */
interface Change {
  itemId: string;
  itemCode: string;
  minStock: number | null;
  reorderLevel: number | null;
  targetStock: number | null;
  leadTimeDays: number | null;
  supplierId: string | null;
  details: string;
}

interface ItemRow {
  id: string;
  itemCode: string;
  itemName: string;
  uomCode: string | null;
  divisionName: string | null;
  minStock: string | null;
  reorderLevel: string | null;
  targetStock: string | null;
  leadTimeDays: number | null;
  supplierId: string | null;
  supplierCode: string | null;
}

interface SupplierRow { id: string; code: string; active: boolean }

/** The level columns are numeric(15,4). */
const MAX_LEVEL = 99_999_999_999;
const MAX_LEAD_TIME_DAYS = 3650;

const round = (value: number) => Math.round(value * 10000) / 10000;
const keyOf = (code?: string | null) => String(code ?? '').trim().toUpperCase();

/**
 * Minimum stock, reorder level, maximum stock, lead time and preferred supplier of
 * many store items in one save. The lead time and supplier belong to the item, so
 * they are the same in every store. Only `items` and `store_items` are written: stock balances and the stock
 * ledger are never touched.
 */
@Injectable()
export class BulkStockLevelsService {
  constructor(private readonly dataSource: DataSource, private readonly moduleRef: ModuleRef) {}

  async apply(dto: BulkStockLevelsDto, actor: BulkStockLevelsActor): Promise<BulkStockLevelsResponse> {
    if (dto.validateOnly) {
      return this.respond((await this.check(this.dataSource.manager, dto, actor, false)).results, false);
    }
    // The item lookup is cached for minutes, and Store Items reads the levels from it.
    const itemService = this.moduleRef.get(ItemService, { strict: false });
    const response = await this.dataSource.transaction(async (manager) => {
      const { results, changes } = await this.check(manager, dto, actor, true);
      const invalid = results.filter((r) => r.status === 'INVALID');
      if (invalid.length) {
        const shown = invalid.slice(0, 5).map((r) => `${r.itemCode || 'Row without Item Code'}: ${r.errors.join(' ')}`).join(' ');
        throw new BadRequestException(
          `Nothing was saved. ${invalid.length} row${invalid.length === 1 ? ' is' : 's are'} not valid. ${shown}`,
        );
      }
      if (changes.length) await this.save(manager, changes, dto.storeId, actor);
      return this.respond(results, true);
    });
    itemService.invalidateLookupCache();
    return response;
  }

  private respond(rows: BulkStockLevelResult[], saved: boolean): BulkStockLevelsResponse {
    const count = (status: BulkStockLevelResult['status']) => rows.filter((r) => r.status === status).length;
    return { saved, ready: count('READY'), unchanged: count('UNCHANGED'), invalid: count('INVALID'), rows };
  }

  private async check(manager: EntityManager, dto: BulkStockLevelsDto, actor: BulkStockLevelsActor, lock: boolean) {
    if (dto.storeId) await this.requireStore(manager, dto.storeId, actor);
    const keys = dto.rows.map((r) => keyOf(r.itemCode));
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const key of keys) (seen.has(key) ? repeated : seen).add(key);
    const items = await this.loadItems(manager, [...seen].filter(Boolean), dto.storeId, actor, lock);
    const suppliers = await this.loadSuppliers(
      manager, [...new Set(dto.rows.map((r) => keyOf(r.preferredSupplierCode)).filter(Boolean))], actor.companyId,
    );

    const changes: Change[] = [];
    const results = dto.rows.map((row, i) => {
      const { result, change } = this.checkRow(row, keys[i], repeated.has(keys[i]), items.get(keys[i]), suppliers);
      if (change) changes.push(change);
      return result;
    });
    return { results, changes };
  }

  private checkRow(
    row: BulkStockLevelRowDto, key: string, repeated: boolean, item: ItemRow | undefined, suppliers: Map<string, SupplierRow[]>,
  ): { result: BulkStockLevelResult; change?: Change } {
    const errors: string[] = [];
    const result = (status: BulkStockLevelResult['status'], current: StockLevelValues | null, next: StockLevelValues | null) => ({
      itemCode: item?.itemCode ?? String(row.itemCode ?? '').trim(),
      itemName: item?.itemName ?? null,
      uomCode: item?.uomCode ?? null,
      divisionName: item?.divisionName ?? null,
      status, errors, current, next,
    });

    if (!key) errors.push('Item Code is missing.');
    else if (repeated) errors.push('Item Code appears more than once.');
    if (key && !item) errors.push('Item Code was not found among the store items you can access.');
    if (!item) return { result: result('INVALID', null, null) };

    const current: StockLevelValues = {
      minStock: Number(item.minStock ?? 0),
      reorderLevel: Number(item.reorderLevel ?? 0),
      targetStock: Number(item.targetStock ?? 0),
      leadTimeDays: Number(item.leadTimeDays ?? 0),
      supplierCode: item.supplierCode,
    };
    const next: StockLevelValues = {
      minStock: row.minStock == null ? current.minStock : round(row.minStock),
      reorderLevel: row.reorderLevel == null ? current.reorderLevel : round(row.reorderLevel),
      targetStock: row.targetStock == null ? current.targetStock : round(row.targetStock),
      leadTimeDays: row.leadTimeDays ?? current.leadTimeDays,
      supplierCode: current.supplierCode,
    };

    let supplierId: string | null = null;
    const supplierKey = keyOf(row.preferredSupplierCode);
    // A saved supplier that later became inactive may stay; a new one must be active.
    if (supplierKey && supplierKey !== keyOf(current.supplierCode)) {
      const active = (suppliers.get(supplierKey) ?? []).filter((s) => s.active);
      if (active.length === 1) {
        supplierId = active[0].id;
        next.supplierCode = active[0].code;
      } else if (active.length > 1) {
        errors.push(`Preferred Supplier Code ${supplierKey} belongs to more than one supplier.`);
      } else {
        errors.push(suppliers.has(supplierKey)
          ? `Supplier ${supplierKey} is not active.`
          : `Preferred Supplier Code ${supplierKey} was not found.`);
      }
    }

    const levelsChanged = next.minStock !== current.minStock || next.reorderLevel !== current.reorderLevel
      || next.targetStock !== current.targetStock;
    // Levels nobody edited are not checked, so an old mismatch does not block a supplier change.
    if (levelsChanged) {
      if (next.minStock < 0) errors.push('Minimum Stock cannot be below 0.');
      if (next.reorderLevel < next.minStock) errors.push('Reorder Level cannot be below the Minimum Stock.');
      if (next.targetStock < next.reorderLevel) errors.push('Maximum Stock cannot be below the Reorder Level.');
      if (Math.max(next.minStock, next.reorderLevel, next.targetStock) > MAX_LEVEL) errors.push('The level is too large.');
    }
    const leadTimeChanged = next.leadTimeDays !== current.leadTimeDays;
    if (leadTimeChanged && !(Number.isInteger(next.leadTimeDays) && next.leadTimeDays >= 0 && next.leadTimeDays <= MAX_LEAD_TIME_DAYS)) {
      errors.push(`Lead Time (Days) must be a whole number from 0 to ${MAX_LEAD_TIME_DAYS}.`);
    }
    if (errors.length) return { result: result('INVALID', current, next) };
    if (!levelsChanged && !leadTimeChanged && !supplierId) return { result: result('UNCHANGED', current, next) };

    const details = [
      ...(levelsChanged ? [
        `minimum stock ${current.minStock} to ${next.minStock}`,
        `reorder level ${current.reorderLevel} to ${next.reorderLevel}`,
        `maximum stock ${current.targetStock} to ${next.targetStock}`,
      ] : []),
      ...(leadTimeChanged ? [`lead time ${current.leadTimeDays} to ${next.leadTimeDays} days`] : []),
      ...(supplierId ? [`preferred supplier ${current.supplierCode ?? 'none'} to ${next.supplierCode}`] : []),
    ].join(', ');
    return {
      result: result('READY', current, next),
      change: {
        itemId: item.id,
        itemCode: item.itemCode,
        // Written together, so a store that had other levels never ends up with levels out of order.
        minStock: levelsChanged ? next.minStock : null,
        reorderLevel: levelsChanged ? next.reorderLevel : null,
        targetStock: levelsChanged ? next.targetStock : null,
        leadTimeDays: leadTimeChanged ? next.leadTimeDays : null,
        supplierId,
        details: `Store item ${item.itemCode} (Excel import): ${details}.`,
      },
    };
  }

  private async requireStore(manager: EntityManager, storeId: string, actor: BulkStockLevelsActor): Promise<void> {
    const [store] = await manager.query(
      `SELECT division_id FROM public.stores WHERE id = $1 AND company_id = $2`, [storeId, actor.companyId],
    );
    if (!store) throw new NotFoundException('The selected store was not found.');
    if (store.division_id) assertDivisionInScope(store.division_id, actor.scope);
  }

  /** The levels are the store's own when a store is given and holds the item, otherwise the Item Master's. */
  private async loadItems(
    manager: EntityManager, keys: string[], storeId: string | undefined, actor: BulkStockLevelsActor, lock: boolean,
  ): Promise<Map<string, ItemRow>> {
    if (!keys.length) return new Map();
    const rows: ItemRow[] = await manager.query(
      `SELECT i.id, i.item_code AS "itemCode", i.name AS "itemName", u.code AS "uomCode", d.name AS "divisionName",
              CASE WHEN si.id IS NULL THEN i.minimum_stock_level ELSE si.minimum_stock END AS "minStock",
              CASE WHEN si.id IS NULL THEN i.reorder_level ELSE si.reorder_level END AS "reorderLevel",
              CASE WHEN si.id IS NULL THEN i.maximum_stock_level ELSE si.maximum_stock END AS "targetStock",
              i.lead_time_days AS "leadTimeDays", i.preferred_supplier_id AS "supplierId", sup.supplier_code AS "supplierCode"
         FROM public.items i
         LEFT JOIN public.uoms u ON u.id = i.base_uom_id
         LEFT JOIN public.divisions d ON d.id = i.division_id
         LEFT JOIN public.suppliers sup ON sup.id = i.preferred_supplier_id
         LEFT JOIN public.store_items si ON si.item_id = i.id AND si.store_id = $4::uuid
        WHERE i.company_id = $1 AND UPPER(TRIM(i.item_code)) = ANY($2::text[]) AND ${storeItemCondition()}
          AND ($3::uuid[] IS NULL OR i.division_id IS NULL OR i.division_id = ANY($3::uuid[]))
        ORDER BY i.id
        ${lock ? 'FOR UPDATE OF i' : ''}`,
      [actor.companyId, keys, isUnrestricted(actor.scope) ? null : toDivisionList(actor.scope), storeId ?? null],
    );
    return new Map(rows.map((r) => [keyOf(r.itemCode), r]));
  }

  private async loadSuppliers(manager: EntityManager, keys: string[], companyId: string): Promise<Map<string, SupplierRow[]>> {
    const found = new Map<string, SupplierRow[]>();
    if (!keys.length) return found;
    const rows: SupplierRow[] = await manager.query(
      `SELECT id, supplier_code AS code, (COALESCE(is_active, false) AND COALESCE(status, '') = 'ACTIVE') AS active
         FROM public.suppliers WHERE company_id = $1 AND UPPER(TRIM(supplier_code)) = ANY($2::text[])`,
      [companyId, keys],
    );
    for (const row of rows) found.set(keyOf(row.code), [...(found.get(keyOf(row.code)) ?? []), row]);
    return found;
  }

  private async save(
    manager: EntityManager, changes: Change[], storeId: string | undefined, actor: BulkStockLevelsActor,
  ): Promise<void> {
    const ids = changes.map((c) => c.itemId);
    const minimum = changes.map((c) => c.minStock);
    const reorder = changes.map((c) => c.reorderLevel);
    const target = changes.map((c) => c.targetStock);
    await manager.query(
      `UPDATE public.items i
          SET reorder_level = COALESCE(v.reorder_level, i.reorder_level),
              maximum_stock_level = COALESCE(v.target_stock, i.maximum_stock_level),
              minimum_stock_level = COALESCE(v.min_stock, i.minimum_stock_level),
              lead_time_days = COALESCE(v.lead_time_days, i.lead_time_days),
              preferred_supplier_id = COALESCE(v.supplier_id, i.preferred_supplier_id),
              updated_by = COALESCE($5::uuid, i.updated_by), updated_at = NOW()
         FROM unnest($1::uuid[], $2::numeric[], $3::numeric[], $4::uuid[], $6::numeric[], $7::int[])
              AS v(id, reorder_level, target_stock, supplier_id, min_stock, lead_time_days)
        WHERE i.id = v.id`,
      [ids, reorder, target, changes.map((c) => c.supplierId), actor.userId, minimum, changes.map((c) => c.leadTimeDays)],
    );
    // Same reach as the single-item edit: the chosen store, or every store that holds the item.
    await manager.query(
      `UPDATE public.store_items si
          SET minimum_stock = v.min_stock, reorder_level = v.reorder_level, maximum_stock = v.target_stock,
              updated_by = COALESCE($4::uuid, si.updated_by), updated_at = NOW()
         FROM unnest($1::uuid[], $2::numeric[], $3::numeric[], $6::numeric[]) AS v(id, reorder_level, target_stock, min_stock)
        WHERE si.item_id = v.id AND v.reorder_level IS NOT NULL AND ($5::uuid IS NULL OR si.store_id = $5::uuid)`,
      [ids, reorder, target, actor.userId, storeId ?? null, minimum],
    );
    await manager.query(
      `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details, created_by)
       SELECT $1::uuid, $2, 'STORE_ITEM_LEVELS_IMPORT', 'ITEM', v.id, v.code, v.details, $1::uuid
         FROM unnest($3::text[], $4::text[], $5::text[]) AS v(id, code, details)`,
      [actor.userId, actor.email, ids, changes.map((c) => c.itemCode), changes.map((c) => c.details)],
    );
  }
}
