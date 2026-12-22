import {
  BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit, ServiceUnavailableException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { assertDivisionInScope, isUnrestricted, toDivisionList } from '../../../common/division-scope.util';
import { storeItemCondition } from '../../../common/store-item-scope.util';
import { CreateReorderRequisitionsDto, ReorderWorkbenchQueryDto, UNLINKED, UpdateItemLinksDto } from '../dto/store-reorder.dto';
import { PurchaseRequisition, PurchaseRequisitionLine } from '../entities';

/** Divisions the caller may use. `undefined` means every division. */
type DivisionScope = string[] | undefined;

export interface ReorderActor {
  companyId: string;
  userId: string | null;
  email?: string | null;
  scope: DivisionScope;
}

export interface Party { id: string; code: string; name: string }

/**
 * SQL condition: material request `mr` still has work open for its line `mrl`.
 * A request never leaves its converted status, so after conversion it is open
 * only while a requisition or purchase order raised from it is. A remainder
 * that was left unconverted does not keep it open after that.
 */
export const OPEN_REQUEST_LINE_SQL = `(
  mr.rejected_at IS NULL AND mr.cancelled_at IS NULL AND mr.deleted_at IS NULL
  AND CASE
    WHEN mr.status IN ('DRAFT', 'SUBMITTED', 'APPROVED') THEN
      COALESCE(mrl.requested_quantity, 0) - COALESCE(mrl.pr_created_qty, 0) - COALESCE(mrl.issued_quantity, 0) > 0
    WHEN mr.status IN ('PARTIALLY_CONVERTED', 'FULLY_CONVERTED') THEN
      EXISTS (
        SELECT 1 FROM purchase_requisitions own
          JOIN purchase_requisition_lines ownl ON ownl.requisition_id = own.id AND ownl.item_id = mrl.item_id
         WHERE own.company_id = mr.company_id
           AND (own.id = mr.pr_id OR own.requisition_code = 'PR-MR-' || mr.request_number
                OR starts_with(own.requisition_code, 'PR-MR-' || mr.request_number || '-'))
           AND ((own.status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_CONVERTED')
                 AND ownl.status IN ('OPEN', 'PARTIALLY_ORDERED')
                 AND NOT EXISTS (SELECT 1 FROM purchase_orders opo JOIN purchase_order_lines opol ON opol.po_id = opo.id
                                  WHERE opo.requisition_id = own.id AND opo.status <> 'CANCELLED' AND opol.item_id = mrl.item_id))
                OR EXISTS (SELECT 1 FROM purchase_orders opo JOIN purchase_order_lines opol ON opol.po_id = opo.id
                            WHERE opo.requisition_id = own.id AND opol.item_id = mrl.item_id
                              AND opo.status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED')
                              AND opol.quantity > COALESCE(opol.received_quantity, 0))))
      OR EXISTS (
        SELECT 1 FROM purchase_orders opo JOIN purchase_order_lines opol ON opol.po_id = opo.id
         WHERE opo.company_id = mr.company_id AND opol.item_id = mrl.item_id
           AND (opo.id = mr.po_id OR LOWER(opo.po_code) = LOWER(mr.po_number))
           AND opo.status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED')
           AND opol.quantity > COALESCE(opol.received_quantity, 0))
    ELSE false
  END)`;

export interface OpenOrder {
  type: 'MR' | 'PR' | 'PO';
  id: string;
  code: string;
  status: string;
  quantity: number;
  uomId: string | null;
  uomCode: string | null;
  /** Purchase orders only, YYYY-MM-DD. */
  expectedDeliveryDate: string | null;
}

export interface ReorderRow {
  key: string;
  storeId: string;
  storeCode: string;
  storeName: string;
  departmentName: string | null;
  warehouseId: string | null;
  warehouseCode: string | null;
  warehouseName: string | null;
  divisionId: string | null;
  divisionCode: string | null;
  divisionName: string | null;
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  uomId: string;
  uomCode: string;
  onHand: number;
  reserved: number;
  available: number;
  /** Stock recorded in a unit other than the item's base unit. Never added to `available`. */
  otherUnitStock: string | null;
  minimumStock: number;
  reorderLevel: number;
  targetStock: number;
  /** false when no maximum stock is set and the reorder level is used as the target. */
  hasTarget: boolean;
  suggestedQuantity: number;
  preferredSupplier: Party | null;
  linkedCustomer: Party | null;
  /** Whole days from ordering to delivery. 0 when not set. */
  leadTimeDays: number;
  openOrders: OpenOrder[];
  hold: { type: 'DEFERRED' | 'CANCELLED'; until: string | null; reason: string | null } | null;
}

const LINK_COLUMNS = [
  { name: 'preferred_supplier_id', definition: 'uuid NULL REFERENCES public.suppliers(id) ON DELETE SET NULL' },
  { name: 'linked_customer_id', definition: 'uuid NULL REFERENCES public.customers(id) ON DELETE SET NULL' },
  { name: 'lead_time_days', definition: 'integer NULL' },
];

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const round = (value: number) => Number(value.toFixed(4));
const party = (id: string | null, code: string, name: string): Party | null => (id ? { id, code, name } : null);
const label = (p: Party) => `${p.name} [${p.code}]`;

/**
 * Store Department reorder workbench: optional supplier / customer links on
 * store items, the live low-stock list, and purchase requisitions raised from it.
 *
 * The two party columns live on `items` but are deliberately not mapped on the
 * Item entity. A mapped column that is missing would break every item query in
 * the ERP; here only this workbench would report it.
 */
@Injectable()
export class StoreReorderService implements OnModuleInit {
  private readonly logger = new Logger(StoreReorderService.name);
  private ready = false;

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit(): Promise<void> {
    await this.verifySchema();
  }

  /** Adds the optional columns when they are missing. Existing rows are not updated. */
  private async verifySchema(): Promise<void> {
    try {
      const missing = await this.missingColumns(this.dataSource.manager);
      if (missing.length) {
        await this.dataSource.transaction(async (manager) => {
          // SET LOCAL ends with this transaction, so it is safe behind the transaction-mode pooler.
          await manager.query(`SET LOCAL lock_timeout = '5s'`);
          for (const column of missing) {
            await manager.query(
              `ALTER TABLE public.items ADD COLUMN IF NOT EXISTS ${column.name} ${column.definition}`,
            );
          }
        });
      }
      this.ready = true;
      this.logger.log(`Verified items.${LINK_COLUMNS.map((c) => c.name).join(', items.')}.`);
    } catch (e: any) {
      this.logger.error(`Could not verify the store item link columns: ${e?.message || e}`);
    }
  }

  private async missingColumns(manager: EntityManager) {
    const rows: Array<{ column_name: string }> = await manager.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'items' AND column_name = ANY($1)`,
      [LINK_COLUMNS.map((c) => c.name)],
    );
    return LINK_COLUMNS.filter((c) => !rows.some((r) => r.column_name === c.name));
  }

  private async ensureReady(): Promise<void> {
    if (!this.ready) await this.verifySchema();
    if (!this.ready) {
      throw new ServiceUnavailableException('Store item links are not available yet. Try again in a minute.');
    }
  }

  // ==================== SUPPLIER / CUSTOMER LINKS ====================

  /** Suppliers and customers for the pickers: id, code and name only. */
  async getParties(companyId: string, scope: DivisionScope): Promise<{ suppliers: Party[]; customers: Party[] }> {
    const [suppliers, customers] = await Promise.all([
      this.dataSource.query(
        `SELECT id, supplier_code AS code, name FROM public.suppliers
          WHERE company_id = $1 AND is_active AND status = 'ACTIVE' ORDER BY name`,
        [companyId],
      ),
      this.dataSource.query(
        `SELECT id, customer_code AS code, name FROM public.customers
          WHERE company_id = $1 AND is_active AND status = 'ACTIVE' AND deleted_at IS NULL
            AND ($2::uuid[] IS NULL OR division_id IS NULL OR division_id = ANY($2::uuid[]))
          ORDER BY name`,
        [companyId, this.scopeParam(scope)],
      ),
    ]);
    return { suppliers, customers };
  }

  /** Every store item that has a preferred supplier, a linked customer or a lead time. */
  async getItemLinks(companyId: string, scope: DivisionScope) {
    await this.ensureReady();
    const rows: any[] = await this.dataSource.query(
      `SELECT i.id AS "itemId", COALESCE(i.lead_time_days, 0) AS "leadTimeDays",
              sup.id AS "supplierId", sup.supplier_code AS "supplierCode", sup.name AS "supplierName",
              cus.id AS "customerId", cus.customer_code AS "customerCode", cus.name AS "customerName"
         FROM public.items i
         LEFT JOIN public.suppliers sup ON sup.id = i.preferred_supplier_id
         LEFT JOIN public.customers cus ON cus.id = i.linked_customer_id
        WHERE i.company_id = $1 AND ${storeItemCondition()}
          AND (i.preferred_supplier_id IS NOT NULL OR i.linked_customer_id IS NOT NULL OR i.lead_time_days > 0)
          AND ($2::uuid[] IS NULL OR i.division_id IS NULL OR i.division_id = ANY($2::uuid[]))`,
      [companyId, this.scopeParam(scope)],
    );
    return rows.map((r) => ({
      itemId: r.itemId as string,
      preferredSupplier: party(r.supplierId, r.supplierCode, r.supplierName),
      linkedCustomer: party(r.customerId, r.customerCode, r.customerName),
      leadTimeDays: Number(r.leadTimeDays),
    }));
  }

  async updateItemLinks(itemId: string, dto: UpdateItemLinksDto, actor: ReorderActor) {
    if (!UUID_PATTERN.test(itemId)) throw new BadRequestException('The item id is not valid.');
    await this.ensureReady();
    return this.dataSource.transaction(async (manager) => {
      const [item] = await manager.query(
        `SELECT i.id, i.item_code, i.division_id, i.preferred_supplier_id, i.linked_customer_id, i.lead_time_days
           FROM public.items i WHERE i.id = $1 AND i.company_id = $2 AND ${storeItemCondition()} FOR UPDATE`,
        [itemId, actor.companyId],
      );
      if (!item) throw new NotFoundException('This item is not a store item.');
      if (item.division_id) assertDivisionInScope(item.division_id, actor.scope);

      const supplierId = dto.preferredSupplierId === undefined ? item.preferred_supplier_id : dto.preferredSupplierId;
      const customerId = dto.linkedCustomerId === undefined ? item.linked_customer_id : dto.linkedCustomerId;
      // A saved link to a supplier or customer that later became inactive may stay; a new one must be active.
      if (supplierId && supplierId !== item.preferred_supplier_id) {
        await this.requireSuppliers(manager, actor.companyId, [supplierId]);
      }
      if (customerId && customerId !== item.linked_customer_id) {
        const [customer] = await manager.query(
          `SELECT id FROM public.customers
            WHERE id = $1 AND company_id = $2 AND is_active AND status = 'ACTIVE' AND deleted_at IS NULL
              AND ($3::uuid[] IS NULL OR division_id IS NULL OR division_id = ANY($3::uuid[]))`,
          [customerId, actor.companyId, this.scopeParam(actor.scope)],
        );
        if (!customer) throw new BadRequestException('Select an active customer.');
      }
      await manager.query(
        `UPDATE public.items SET preferred_supplier_id = $2, linked_customer_id = $3, updated_by = $4, updated_at = NOW(),
                lead_time_days = COALESCE($5::int, lead_time_days) WHERE id = $1`,
        [itemId, supplierId || null, customerId || null, actor.userId, dto.leadTimeDays ?? null],
      );
      const [saved] = await manager.query(
        `SELECT sup.id AS "supplierId", sup.supplier_code AS "supplierCode", sup.name AS "supplierName",
                cus.id AS "customerId", cus.customer_code AS "customerCode", cus.name AS "customerName"
           FROM public.items i
           LEFT JOIN public.suppliers sup ON sup.id = i.preferred_supplier_id
           LEFT JOIN public.customers cus ON cus.id = i.linked_customer_id
          WHERE i.id = $1`,
        [itemId],
      );
      const result = {
        itemId,
        preferredSupplier: party(saved.supplierId, saved.supplierCode, saved.supplierName),
        linkedCustomer: party(saved.customerId, saved.customerCode, saved.customerName),
        leadTimeDays: Number(dto.leadTimeDays ?? item.lead_time_days ?? 0),
      };
      await this.audit(manager, actor, {
        action: 'STORE_ITEM_LINKS_UPDATE', targetType: 'ITEM', targetId: itemId, targetName: item.item_code,
        details: `Store item ${item.item_code}: preferred supplier ${result.preferredSupplier ? label(result.preferredSupplier) : 'none'}, `
          + `linked customer ${result.linkedCustomer ? label(result.linkedCustomer) : 'none'}, `
          + `lead time ${Number(item.lead_time_days ?? 0)} to ${result.leadTimeDays} days.`,
      });
      return result;
    });
  }

  // ==================== WORKBENCH ====================

  async getWorkbench(companyId: string, query: ReorderWorkbenchQueryDto, scope: DivisionScope) {
    await this.ensureReady();
    const manager = this.dataSource.manager;
    const rows = await this.loadRows(manager, companyId, scope, { ...query, lowOnly: true });
    const [{ count }] = await manager.query(
      `SELECT COUNT(*)::int AS count
         FROM public.items i
        WHERE i.company_id = $1 AND i.is_active AND i.status = 'ACTIVE' AND ${storeItemCondition()}
          AND COALESCE(i.reorder_level, 0) <= 0 AND COALESCE(i.minimum_stock_level, 0) <= 0
          AND NOT EXISTS (SELECT 1 FROM store_items si
                           WHERE si.item_id = i.id AND si.status = 'ACTIVE' AND (si.reorder_level > 0 OR si.minimum_stock > 0))
          AND ($2::uuid[] IS NULL OR i.division_id IS NULL OR i.division_id = ANY($2::uuid[]))
          AND ($3::uuid IS NULL OR i.division_id = $3::uuid)`,
      [companyId, this.scopeParam(scope), query.divisionId || null],
    );
    return { rows, itemsWithoutLevel: Number(count) || 0 };
  }

  /**
   * One row per store and item. The levels come from the store's own settings
   * and fall back to the Item Master. Stock is the sum of every ACTIVE balance
   * row (all batches and locations) of the store's warehouse, in the base unit.
   */
  private async loadRows(
    manager: EntityManager,
    companyId: string,
    scope: DivisionScope,
    filter: ReorderWorkbenchQueryDto & { lowOnly?: boolean; itemIds?: string[] },
  ): Promise<ReorderRow[]> {
    const params: unknown[] = [companyId];
    const add = (value: unknown) => `$${params.push(value)}`;
    const storeWhere = [`s.company_id = $1`, `s.status = 'ACTIVE'`];
    const itemWhere = [`i.company_id = $1`, 'i.is_active', `i.status = 'ACTIVE'`, storeItemCondition()];

    if (!isUnrestricted(scope)) storeWhere.push(`s.division_id = ANY(${add(toDivisionList(scope))}::uuid[])`);
    if (filter.divisionId) storeWhere.push(`s.division_id = ${add(filter.divisionId)}::uuid`);
    if (filter.storeId) storeWhere.push(`s.id = ${add(filter.storeId)}::uuid`);
    if (filter.itemIds) itemWhere.push(`i.id = ANY(${add(filter.itemIds)}::uuid[])`);
    if (filter.supplierId === UNLINKED) itemWhere.push('i.preferred_supplier_id IS NULL');
    else if (filter.supplierId) itemWhere.push(`i.preferred_supplier_id = ${add(filter.supplierId)}::uuid`);
    if (filter.customerId === UNLINKED) itemWhere.push('i.linked_customer_id IS NULL');
    else if (filter.customerId) itemWhere.push(`i.linked_customer_id = ${add(filter.customerId)}::uuid`);

    const raw: any[] = await manager.query(
      `WITH scoped_stores AS (
         SELECT s.* FROM stores s WHERE ${storeWhere.join(' AND ')}
       ), levels AS (
         SELECT s.id AS store_id, i.id AS item_id,
                COALESCE(NULLIF(si.minimum_stock, 0), i.minimum_stock_level, 0) AS minimum_stock,
                COALESCE(NULLIF(si.reorder_level, 0), i.reorder_level, 0) AS reorder_level,
                COALESCE(NULLIF(si.maximum_stock, 0), i.maximum_stock_level, 0) AS maximum_stock
           FROM scoped_stores s
           JOIN public.items i ON i.company_id = s.company_id
           LEFT JOIN store_items si ON si.store_id = s.id AND si.item_id = i.id
          WHERE ${itemWhere.join(' AND ')}
            AND (si.status = 'ACTIVE'
                 OR (si.id IS NULL AND UPPER(s.store_type) = 'GENERAL'
                     AND (i.division_id IS NULL OR s.division_id IS NULL OR i.division_id = s.division_id)))
       ), balances AS (
         SELECT b.warehouse_id, b.item_id, b.uom_id,
                SUM(COALESCE(b.on_hand, 0)) AS on_hand, SUM(COALESCE(b.reserved, 0)) AS reserved
           FROM inventory_balances b
          WHERE b.company_id = $1 AND b.status = 'ACTIVE'
            AND b.item_id IN (SELECT item_id FROM levels WHERE GREATEST(minimum_stock, reorder_level) > 0 OR ${filter.lowOnly ? 'false' : 'true'})
          GROUP BY b.warehouse_id, b.item_id, b.uom_id
       )
       SELECT s.id AS "storeId", s.store_code AS "storeCode", s.store_name AS "storeName",
              dep.name AS "departmentName",
              w.id AS "warehouseId", w.warehouse_code AS "warehouseCode", w.name AS "warehouseName",
              d.id AS "divisionId", d.division_code AS "divisionCode", d.name AS "divisionName",
              i.id AS "itemId", i.item_code AS "itemCode", i.name AS "itemName", i.item_type AS "itemType",
              u.id AS "uomId", u.code AS "uomCode", COALESCE(i.lead_time_days, 0) AS "leadTimeDays",
              COALESCE(bal.on_hand, 0) AS "onHand", COALESCE(bal.reserved, 0) AS reserved,
              l.minimum_stock AS "minimumStock", l.reorder_level AS "reorderLevel", l.maximum_stock AS "maximumStock",
              (SELECT string_agg(trim_scale(ROUND(o.on_hand, 2)) || ' ' || ou.code, ', ' ORDER BY ou.code)
                 FROM balances o JOIN uoms ou ON ou.id = o.uom_id
                WHERE o.warehouse_id = s.warehouse_id AND o.item_id = i.id
                  AND o.uom_id <> i.base_uom_id AND o.on_hand <> 0) AS "otherUnitStock",
              sup.id AS "supplierId", sup.supplier_code AS "supplierCode", sup.name AS "supplierName",
              cus.id AS "customerId", cus.customer_code AS "customerCode", cus.name AS "customerName",
              r.deferred, r.deferred_until::text AS "deferredUntil", r.deferred_reason AS "deferredReason",
              r.cancelled, r.cancel_reason AS "cancelReason"
         FROM levels l
         JOIN scoped_stores s ON s.id = l.store_id
         JOIN public.items i ON i.id = l.item_id
         JOIN uoms u ON u.id = i.base_uom_id
         LEFT JOIN balances bal ON bal.warehouse_id = s.warehouse_id AND bal.item_id = i.id AND bal.uom_id = i.base_uom_id
         LEFT JOIN warehouses w ON w.id = s.warehouse_id
         LEFT JOIN divisions d ON d.id = s.division_id
         LEFT JOIN departments dep ON dep.id = s.department_id
         LEFT JOIN public.suppliers sup ON sup.id = i.preferred_supplier_id
         LEFT JOIN public.customers cus ON cus.id = i.linked_customer_id
         LEFT JOIN store_replenishments r ON r.store_id = s.id AND r.item_id = i.id AND r.company_id = $1
        ${filter.lowOnly ? `WHERE GREATEST(l.minimum_stock, l.reorder_level) > 0
          AND COALESCE(bal.on_hand, 0) - COALESCE(bal.reserved, 0) <= GREATEST(l.minimum_stock, l.reorder_level)` : ''}
        ORDER BY s.store_name, i.name, i.item_code`,
      params,
    );

    const openOrders = await this.loadOpenOrders(manager, companyId, [...new Set(raw.map((r) => r.itemId as string))]);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });

    return raw.map((r) => {
      const onHand = Number(r.onHand);
      const reserved = Number(r.reserved);
      const available = round(onHand - reserved);
      const minimumStock = Number(r.minimumStock);
      // An item with only a minimum stock is reordered at that minimum.
      const reorderLevel = Math.max(Number(r.reorderLevel), minimumStock);
      const maximumStock = Number(r.maximumStock);
      const targetStock = maximumStock > 0 ? maximumStock : reorderLevel;
      const deferred = r.deferred && (!r.deferredUntil || r.deferredUntil >= today);
      return {
        key: `${r.storeId}:${r.itemId}`,
        storeId: r.storeId, storeCode: r.storeCode, storeName: r.storeName, departmentName: r.departmentName,
        warehouseId: r.warehouseId, warehouseCode: r.warehouseCode, warehouseName: r.warehouseName,
        divisionId: r.divisionId, divisionCode: r.divisionCode, divisionName: r.divisionName,
        itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName, itemType: r.itemType,
        uomId: r.uomId, uomCode: r.uomCode,
        onHand, reserved, available, otherUnitStock: r.otherUnitStock || null,
        minimumStock, reorderLevel, targetStock, hasTarget: maximumStock > 0,
        suggestedQuantity: round(Math.max(0, targetStock - available)),
        preferredSupplier: party(r.supplierId, r.supplierCode, r.supplierName),
        linkedCustomer: party(r.customerId, r.customerCode, r.customerName),
        leadTimeDays: Number(r.leadTimeDays),
        openOrders: openOrders.get(r.itemId) || [],
        hold: r.cancelled
          ? { type: 'CANCELLED' as const, until: null, reason: r.cancelReason || null }
          : deferred ? { type: 'DEFERRED' as const, until: r.deferredUntil || null, reason: r.deferredReason || null } : null,
      };
    });
  }

  /**
   * Quantities already requested or ordered per item, company-wide: automatic
   * replenishment requests, requisitions that are not on a purchase order yet,
   * and purchase orders less what was received. Requisitions stay APPROVED after
   * ordering, so once an item is ordered only its purchase order counts.
   *
   * With `warehouseId`, requisition and order lines addressed to another active
   * store's warehouse are left out: they do not cover this store's shortage.
   */
  async loadOpenOrders(
    manager: EntityManager,
    companyId: string,
    itemIds: string[],
    warehouseId: string | null = null,
  ): Promise<Map<string, OpenOrder[]>> {
    const result = new Map<string, OpenOrder[]>();
    if (!itemIds.length) return result;
    const rows: any[] = await manager.query(
      `SELECT * FROM (
         SELECT 1 AS rank, 'MR' AS type, mr.id, mr.request_number AS code, mr.status, mrl.item_id AS "itemId",
                u.id AS "uomId", u.code AS "uomCode", NULL::text AS "expectedDeliveryDate",
                SUM(COALESCE(mrl.requested_quantity, 0) - COALESCE(mrl.pr_created_qty, 0) - COALESCE(mrl.issued_quantity, 0)) AS quantity
           FROM material_requests mr
           JOIN material_request_lines mrl ON mrl.request_id = mr.id
           LEFT JOIN uoms u ON u.id = mrl.uom_id
          WHERE mr.company_id = $1 AND mrl.item_id = ANY($2::uuid[])
            AND mr.reference_document LIKE 'REPLENISH-%'
            AND ${OPEN_REQUEST_LINE_SQL}
          GROUP BY mr.id, mrl.item_id, u.id, u.code
         UNION ALL
         SELECT 2, 'PR', pr.id, pr.requisition_code, pr.status, prl.item_id, u.id, u.code, NULL::text,
                SUM(prl.quantity)
           FROM purchase_requisitions pr
           JOIN purchase_requisition_lines prl ON prl.requisition_id = pr.id
           LEFT JOIN uoms u ON u.id = prl.uom_id
          WHERE pr.company_id = $1 AND prl.item_id = ANY($2::uuid[])
            AND pr.status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_CONVERTED')
            AND prl.status IN ('OPEN', 'PARTIALLY_ORDERED')
            AND ($3::uuid IS NULL OR prl.warehouse_id IS NULL OR prl.warehouse_id = $3::uuid
                 OR NOT EXISTS (SELECT 1 FROM stores os WHERE os.company_id = $1 AND os.status = 'ACTIVE' AND os.warehouse_id = prl.warehouse_id))
            AND NOT EXISTS (SELECT 1 FROM purchase_order_lines pol JOIN purchase_orders po ON po.id = pol.po_id
                             WHERE po.requisition_id = pr.id AND po.status <> 'CANCELLED' AND pol.item_id = prl.item_id)
          GROUP BY pr.id, prl.item_id, u.id, u.code
         UNION ALL
         SELECT 3, 'PO', po.id, po.po_code, po.status, pol.item_id, u.id, u.code, po.expected_delivery_date::text,
                SUM(GREATEST(pol.quantity - COALESCE(pol.received_quantity, 0), 0))
           FROM purchase_orders po
           JOIN purchase_order_lines pol ON pol.po_id = po.id
           LEFT JOIN uoms u ON u.id = pol.uom_id
          WHERE po.company_id = $1 AND pol.item_id = ANY($2::uuid[])
            AND po.status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED')
            AND ($3::uuid IS NULL OR pol.warehouse_id IS NULL OR pol.warehouse_id = $3::uuid
                 OR NOT EXISTS (SELECT 1 FROM stores os WHERE os.company_id = $1 AND os.status = 'ACTIVE' AND os.warehouse_id = pol.warehouse_id))
          GROUP BY po.id, pol.item_id, u.id, u.code
       ) open_orders
       WHERE quantity > 0
       ORDER BY rank, code`,
      [companyId, itemIds, warehouseId],
    );
    for (const row of rows) {
      const list = result.get(row.itemId) || [];
      list.push({
        type: row.type, id: row.id, code: row.code, status: row.status, quantity: Number(row.quantity),
        uomId: row.uomId, uomCode: row.uomCode, expectedDeliveryDate: row.expectedDeliveryDate,
      });
      result.set(row.itemId, list);
    }
    return result;
  }

  // ==================== PURCHASE REQUISITIONS ====================

  /** Creates one requisition per store, all or nothing. */
  async createRequisitions(dto: CreateReorderRequisitionsDto, actor: ReorderActor) {
    await this.ensureReady();
    const keys = dto.lines.map((l) => `${l.storeId}:${l.itemId}`);
    if (new Set(keys).size !== keys.length) throw new BadRequestException('An item is listed twice for the same store.');
    const now = new Date();
    if (dto.requiredDate < now.toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' })) {
      throw new BadRequestException('The required date cannot be in the past.');
    }

    return this.dataSource.transaction(async (manager) => {
      // Serialises numbering and the open-order check, so two users cannot order the same shortage at once.
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`store-reorder-pr:${actor.companyId}`]);

      const itemIds = [...new Set(dto.lines.map((l) => l.itemId))];
      const loaded = new Map(
        (await this.loadRows(manager, actor.companyId, actor.scope, { itemIds })).map((row) => [row.key, row]),
      );
      const lines = dto.lines.map((line) => {
        const row = loaded.get(`${line.storeId}:${line.itemId}`);
        if (!row) throw new BadRequestException('A selected item is no longer available in its store. Refresh the list and try again.');
        if (row.openOrders.length && !line.acknowledgeOpenOrders) {
          throw new ConflictException(
            `${row.itemName} [${row.itemCode}] is already on ${row.openOrders.map((o) => o.code).join(', ')}. Refresh the list and review the quantity.`,
          );
        }
        return { line, row };
      });

      const suppliers = await this.requireSuppliers(
        manager, actor.companyId, [...new Set(dto.lines.map((l) => l.supplierId).filter((id): id is string => !!id))],
      );

      const byStore = new Map<string, typeof lines>();
      for (const entry of lines) byStore.set(entry.row.storeId, [...(byStore.get(entry.row.storeId) || []), entry]);

      const year = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' }).slice(0, 4);
      let sequence = await this.lastSequence(manager, actor.companyId, `PR-ST-${year}-`);
      const stamp = `${now.toLocaleString('en-GB', {
        timeZone: 'Asia/Karachi', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
      }).replace(',', '')} PKT`;
      const status = dto.submit ? 'SUBMITTED' : 'DRAFT';
      const created: Array<{ id: string; requisitionCode: string; status: string; storeName: string; lineCount: number }> = [];

      for (const entries of byStore.values()) {
        const store = entries[0].row;
        const requisitionCode = `PR-ST-${year}-${String(++sequence).padStart(4, '0')}`;
        const saved = await manager.getRepository(PurchaseRequisition).save(manager.getRepository(PurchaseRequisition).create({
          companyId: actor.companyId,
          requisitionCode,
          title: `Store Reorder - ${store.storeName}`.slice(0, 255),
          description: `Stock at or below the reorder level in ${store.storeName}.`,
          requestType: dto.requestType,
          requestedDeliveryDate: dto.requiredDate,
          department: store.departmentName?.slice(0, 100) || null,
          notes: this.requisitionNotes(store, entries, suppliers, stamp, dto.notes),
          purchaseOrigin: 'LOCAL',
          currencyCode: 'PKR',
          status,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        }));
        const lineRepo = manager.getRepository(PurchaseRequisitionLine);
        await lineRepo.save(entries.map(({ line, row }, index) => lineRepo.create({
          requisitionId: saved.id,
          lineNumber: index + 1,
          itemId: row.itemId,
          uomId: row.uomId,
          quantity: line.quantity,
          // Prices come from the supplier quotations.
          estimatedUnitPrice: 0,
          estimatedTotalPrice: 0,
          requiredDate: dto.requiredDate,
          warehouseId: row.warehouseId,
          supplierId: line.supplierId || null,
          // The purchase order form uses the justification as the item description.
          justification: row.itemName,
          notes: [
            `Available ${row.available} ${row.uomCode}, reorder level ${row.reorderLevel}, target ${row.targetStock}.`,
            row.linkedCustomer ? `For customer ${label(row.linkedCustomer)}.` : '',
            line.note?.trim() || '',
          ].filter(Boolean).join(' '),
          createdBy: actor.userId,
          updatedBy: actor.userId,
        })));
        await this.audit(manager, actor, {
          action: 'PROCUREMENT_CREATE', targetType: 'PURCHASE_REQUISITION', targetId: saved.id, targetName: requisitionCode,
          details: `Purchase requisition ${requisitionCode} - created from Low Stock / Reorder with ${entries.length} item(s) (status: ${status}).`,
        });
        created.push({ id: saved.id, requisitionCode, status, storeName: store.storeName, lineCount: entries.length });
      }
      return created;
    });
  }

  /** The [Division] / [Store] / [Origin] tags are what the PR, RFQ and PO forms read back. */
  private requisitionNotes(
    store: ReorderRow,
    entries: Array<{ line: { supplierId?: string }; row: ReorderRow }>,
    suppliers: Map<string, Party>,
    stamp: string,
    notes?: string,
  ): string {
    const tags = [
      store.divisionName ? `[Division: ${store.divisionName}]` : '',
      store.warehouseCode ? `[Store: ${store.warehouseCode} - ${store.warehouseName}]` : '',
      '[Origin: LOCAL]',
    ].filter(Boolean).join(' ');
    const bySupplier = new Map<string, string[]>();
    const open: string[] = [];
    for (const { line, row } of entries) {
      if (line.supplierId) bySupplier.set(line.supplierId, [...(bySupplier.get(line.supplierId) || []), row.itemCode]);
      else open.push(row.itemCode);
    }
    return [
      tags,
      `Raised from Low Stock / Reorder on ${stamp}.`,
      ...Array.from(bySupplier, ([id, codes]) => `Suggested supplier ${label(suppliers.get(id)!)}: ${codes.join(', ')}`),
      open.length ? `Open for quotation comparison: ${open.join(', ')}` : '',
      notes?.trim() || '',
    ].filter(Boolean).join('\n');
  }

  private async lastSequence(manager: EntityManager, companyId: string, prefix: string): Promise<number> {
    const [row] = await manager.query(
      `SELECT MAX(SUBSTRING(requisition_code FROM $3::int)::int) AS last FROM purchase_requisitions
        WHERE company_id = $1 AND requisition_code ~ ('^' || $2 || '[0-9]{1,9}$')`,
      [companyId, prefix, prefix.length + 1],
    );
    return Number(row?.last) || 0;
  }

  private async requireSuppliers(manager: EntityManager, companyId: string, ids: string[]): Promise<Map<string, Party>> {
    if (!ids.length) return new Map();
    const rows: Party[] = await manager.query(
      `SELECT id, supplier_code AS code, name FROM public.suppliers
        WHERE company_id = $1 AND id = ANY($2::uuid[]) AND is_active AND status = 'ACTIVE'`,
      [companyId, ids],
    );
    if (rows.length !== ids.length) throw new BadRequestException('Select an active supplier, or leave the item open for quotation.');
    return new Map(rows.map((r) => [r.id, r]));
  }

  private scopeParam(scope: DivisionScope): string[] | null {
    return isUnrestricted(scope) ? null : toDivisionList(scope);
  }

  private async audit(
    manager: EntityManager,
    actor: ReorderActor,
    entry: { action: string; targetType: string; targetId: string; targetName: string; details: string },
  ): Promise<void> {
    await manager.query(
      `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $1)`,
      [actor.userId, actor.email || null, entry.action, entry.targetType, entry.targetId, entry.targetName, entry.details],
    );
  }
}
