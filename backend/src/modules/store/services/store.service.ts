import { Injectable, NotFoundException, BadRequestException, ForbiddenException, InternalServerErrorException, HttpException, Inject, Optional, forwardRef, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, EntityManager, In, IsNull } from 'typeorm';
import { Store } from '../entities/store.entity';
import { StoreItem } from '../entities/store-item.entity';
import { MaterialRequest } from '../entities/material-request.entity';
import { MaterialIssue } from '../entities/material-issue.entity';
import { MaterialReturn } from '../entities/material-return.entity';
import { MaterialRequestLine } from '../entities/material-request-line.entity';
import { MaterialIssueLine } from '../entities/material-issue-line.entity';
import { MaterialReturnLine } from '../entities/material-return-line.entity';
import {
  CreateStoreDto,
  UpdateStoreDto,
  CreateMaterialRequestDto,
  UpdateMaterialRequestDto,
  CreateMaterialIssueDto,
  CreateMaterialReturnDto,
} from '../dto/store.dto';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { PurchaseRequisitionService } from '../../procurement/services/purchase-requisition.service';
import {
  applyDivisionScopeFilter,
  assertDivisionInScope,
  narrowWhereByDivision,
  DivisionAccess,
} from '../../../common/division-scope.util';
import { Department } from '../../organization/entities/department.entity';
import { Item, UomConversion } from '../../item/entities';
import { InventoryBalance, InventoryPolicy } from '../../inventory/entities';
import { ToolLifecycleService } from '../../machine-tooling/services/tool-lifecycle.service';
import { isGeneralAllocation, isSinToolingItem } from '../../machine-tooling/services/component-type-classifier';
import { ComponentChange, ToolLifecycleStatus } from '../../machine-tooling/entities/component-change.entity';
import { FinanceAutoPostingService } from '../../finance/services/finance-auto-posting.service';
import { AdminAuditActor } from '../../../common/utils/admin-override.util';
import { recordActivityLog } from '../../../common/utils/activity-log.util';
import { documentTransactionDate, sinReturns, type SinReturns } from './store-posting.util';
import { STORE_ISSUE_LINE_RETURN_CONDITION_SQL } from '../../../database/migrations/1842000000000-StoreIssueSplitReturns';
import { maintenanceMaterialCondition, storeItemCondition } from '../../../common/store-item-scope.util';

/** Minimum length of the mandatory reason for an Administrator override. */
export const STORE_ADMIN_REASON_MIN = 5;

function sinConversionFields(row?: { grams_per_meter?: string | number; weight_per_meter?: string | number }) {
  return {
    gramsPerMeter: row?.grams_per_meter == null ? null : Number(row.grams_per_meter),
    weightPerMeter: row?.weight_per_meter == null ? null : Number(row.weight_per_meter),
  };
}

// Shared by the SIN list and detail queries. A legacy header is usable only
// when its code resolves to an active machine belonging to this company.
const sinTrackingFields = `mi.reference_document, i.grams_per_meter, i.weight_per_meter, ic.name AS category_name, ic.category_code,
  it.name AS item_type_name, it.code AS item_type_code,
  EXISTS (
    SELECT 1 FROM machines m
    WHERE m.company_id = mi.company_id AND m.is_active
      AND (m.id = mil.machine_id OR (
        mil.machine_id IS NULL AND mi.reference_document ILIKE 'Machine:%'
        AND LOWER(TRIM((regexp_split_to_array(substr(mi.reference_document, 9), '[[:space:]]+[—–-][[:space:]]+'))[1]))
          IN (LOWER(m.machine_code), LOWER(m.machine_number))
      ))
  ) AS has_machine`;

const sinItemEligible = (row: Record<string, string>) => isSinToolingItem(
  row.item_type, row.item_type_code, row.item_type_name, row.category_name, row.category_code,
);

const sinTrackingEligible = (row: any): boolean =>
  row?.has_machine === true && !isGeneralAllocation(row.reference_document) && sinItemEligible(row);

/**
 * Who is acting on a Store document. Built ONLY from the authenticated request
 * (never from client flags). `isAdmin` covers Administrator and Super
 * Administrator; it unlocks audited overrides of posted documents.
 */
export interface StoreActorContext {
  userId?: string | null;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
  actor?: AdminAuditActor;
}

/** GL reference types for store inventory journals (kept distinct from procurement types). */
export const STORE_GL_REFERENCE = {
  ISSUE: 'STORE_ISSUE_NOTE',
  RETURN: 'STORE_MATERIAL_RETURN',
} as const;

/** Debit side of a Store Issue Note (and credit side of a Material Return). */
export const STORE_CONSUMPTION_ACCOUNT = '5210';

/** Debit side of a Store Issue Note raised for a Maintenance job card (Repairs & Maintenance). */
export const MAINTENANCE_CONSUMPTION_ACCOUNT = '5600';

/** `reference_document` prefix of a Store Issue Note raised from a Maintenance job card. */
export const MAINTENANCE_SIN_REFERENCE_PREFIX = 'Job Card:';

/** Parameters of a spare part issued from Store on a Maintenance job card. */
export interface MaintenanceIssueParams {
  companyId: string;
  storeId: string;
  itemId: string;
  quantity: number;
  uomId?: string | null;
  machineId: string;
  jobCardId: string;
  jobCardNo: string;
  divisionId?: string | null;
  sectionId?: string | null;
  departmentId?: string | null;
  userId: string;
  remarks?: string | null;
}

/** Result of a maintenance spare-part issue: the posted SIN and its valuation. */
export interface MaintenanceIssueResult {
  issueId: string;
  issueNumber: string;
  lineId: string;
  warehouseId: string;
  uomId: string;
  unitCost: number | null;
  totalCost: number | null;
}

function issueReturnFields(line: SinReturns & { quantity: number; slotLabel?: string | null }) {
  const fields = sinReturns(line);
  if (line.slotLabel?.trim() && (!Number.isInteger(fields.oldReturnedScrapQty) ||
      !Number.isInteger(fields.oldReturnedHoldingQty))) {
    throw new BadRequestException('Use whole Scrap and Holding quantities for individual machine positions.');
  }
  if (fields.oldReturnedHoldingQty < 0 || fields.oldReturnedScrapQty < 0 ||
      !Number.isFinite(fields.oldItemReturnedQty) || fields.oldItemReturnedQty > Number(line.quantity)) {
    throw new BadRequestException('Scrap and holding quantities must be non-negative and cannot total more than the issued quantity.');
  }
  return fields;
}

function readIssueReturns(row: any) {
  return sinReturns({
    oldReturnedScrapQty: row.old_returned_scrap_qty, oldReturnedHoldingQty: row.old_returned_holding_qty,
    oldItemReturnedQty: row.old_item_returned_qty, oldItemReturnCondition: row.old_item_return_condition,
  });
}

@Injectable()
export class StoreService implements OnModuleInit {
  private readonly logger = new Logger(StoreService.name);

  constructor(
    @InjectRepository(Store)
    private readonly storeRepo: Repository<Store>,
    @InjectRepository(StoreItem)
    private readonly storeItemRepo: Repository<StoreItem>,
    @InjectRepository(MaterialRequest)
    private readonly materialRequestRepo: Repository<MaterialRequest>,
    @InjectRepository(MaterialRequestLine)
    private readonly materialRequestLineRepo: Repository<MaterialRequestLine>,
    @InjectRepository(MaterialIssue)
    private readonly materialIssueRepo: Repository<MaterialIssue>,
    @InjectRepository(MaterialIssueLine)
    private readonly materialIssueLineRepo: Repository<MaterialIssueLine>,
    @InjectRepository(MaterialReturn)
    private readonly materialReturnRepo: Repository<MaterialReturn>,
    @InjectRepository(MaterialReturnLine)
    private readonly materialReturnLineRepo: Repository<MaterialReturnLine>,
    @InjectRepository(Department)
    private readonly departmentRepo: Repository<Department>,
    private readonly stockLedgerService: StockLedgerService,
    private readonly inventoryBalanceService: InventoryBalanceService,
    private readonly prService: PurchaseRequisitionService,
    @Optional()
    @Inject(forwardRef(() => ToolLifecycleService))
    private readonly toolLifecycleService?: ToolLifecycleService,
    @Optional()
    @Inject(forwardRef(() => FinanceAutoPostingService))
    private readonly autoPosting?: FinanceAutoPostingService,
  ) {}

  async onModuleInit() {
    try {
      // Read-only check first so we NEVER acquire an ACCESS EXCLUSIVE lock on stock_ledger at startup when already updated
      const defRows = await this.materialIssueRepo.manager.query(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'stock_ledger'::regclass AND conname = 'stock_ledger_transaction_type_check'`,
      );
      const currentDef = String(defRows?.[0]?.def || '');
      if (!currentDef.includes('MATERIAL_ISSUE') || !currentDef.includes('SCRAP_DISPOSAL') || !currentDef.includes('HOLDING_RETURN')) {
        await this.materialIssueRepo.manager.query(
          `ALTER TABLE stock_ledger DROP CONSTRAINT IF EXISTS stock_ledger_transaction_type_check`,
        );
        await this.materialIssueRepo.manager.query(
          `ALTER TABLE stock_ledger ADD CONSTRAINT stock_ledger_transaction_type_check CHECK (transaction_type IN (
            'RECEIPT','GOODS_RECEIPT','ISSUE','MATERIAL_ISSUE','MATERIAL_RETURN','MATERIAL_RETURN_SCRAP','SCRAP_DISPOSAL',
            'TRANSFER_OUT','TRANSFER_IN','ADJUSTMENT_IN','ADJUSTMENT_OUT','OPENING','RETURN_IN','RETURN_OUT',
            'SALES_DELIVERY','SALES_RETURN','PRODUCTION_RECEIPT','PRODUCTION_ISSUE','PRODUCTION_SCRAP',
            'PRODUCTION_CONSUMPTION','PRODUCTION_REVERSAL','HOLDING_RETURN'
          ))`,
        );
      }

      const colRows = await this.materialIssueRepo.manager.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'material_issues' AND column_name IN ('issued_by_name', 'operator_name', 'shift_incharge_name')`,
      );
      if ((colRows?.length || 0) < 3) {
        await this.materialIssueRepo.manager.query(
          `ALTER TABLE material_issues
             ADD COLUMN IF NOT EXISTS issued_by_name VARCHAR(150),
             ADD COLUMN IF NOT EXISTS operator_name VARCHAR(150),
             ADD COLUMN IF NOT EXISTS shift_incharge_name VARCHAR(150)`,
        );
      }
      // SIN old returned parts: SCRAP (damaged) or HOLDING (reusable, stocked back in).
      await this.materialIssueRepo.manager.query(STORE_ISSUE_LINE_RETURN_CONDITION_SQL);
      // M7: approver notes are kept apart from the requester's remarks.
      const mrCols = await this.materialIssueRepo.manager.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'material_requests' AND column_name = 'approval_remarks'`,
      );
      if (!mrCols?.length) {
        await this.materialIssueRepo.manager.query(`ALTER TABLE material_requests ADD COLUMN IF NOT EXISTS approval_remarks TEXT`);
      }
      // M8: startup only verifies schema (cheap, idempotent DDL). The one-off
      // MI- -> SIN- renumbering UPDATEs were removed: no legacy rows remain and
      // bulk regex updates must not run on every server boot.

      this.logger.log('Verified stock_ledger transaction_type constraint and material_issues schema.');
    } catch (err: any) {
      this.logger.warn(`Store schema verification skipped: ${err?.message || err}`);
    }
  }

  // ==================== STORE MASTER ====================

  /**
   * Enforce record-level company scoping for by-ID lookups. A user can only
   * see / operate on store records belonging to the company they are scoped to.
   * When companyId is provided (server-derived, never client-supplied) a record
   * from another company is rejected outright.
   */
  private assertCompanyOwned(record: { companyId?: string | null }, companyId?: string, resource = 'Store record'): void {
    if (companyId && record.companyId && record.companyId !== companyId) {
      throw new ForbiddenException(`${resource} belongs to a different company`);
    }
  }

  /**
   * PROMPT #27 — record-level DIVISION scoping, the second axis of isolation
   * after company ownership above.
   *
   * `stores`, `material_requests`, `material_issues` and `material_returns` all
   * carry a real `division_id` column, so they are genuinely division-scoped
   * and the caller's effective scope (resolved server-side from the auth
   * context) is enforced on both the list queries and every by-id lookup.
   *
   * `store_items` have no `division_id` of their own — they inherit their
   * parent store's (see `findStoreItems`).
   */
  private assertDivisionOwned(
    record: { divisionId?: string | null },
    allowedDivisionIds: DivisionAccess | undefined,
  ): void {
    assertDivisionInScope(record.divisionId, allowedDivisionIds);
  }

  async findAllStores(
    companyId: string,
    query?: { status?: string; divisionId?: string; sectionId?: string; departmentId?: string; search?: string },
    allowedDivisionIds?: DivisionAccess,
  ) {
    const qb = this.storeRepo.createQueryBuilder('s')
      .where('s.company_id = :companyId', { companyId });

    if (query?.status) {
      qb.andWhere('s.status = :status', { status: query.status });
    }
    if (query?.divisionId) {
      // Client-supplied display filter. `DivisionScopeGuard` has already
      // refused it with 403 when it names a division the caller does not hold,
      // and the clause below guarantees the result can never exceed the
      // caller's own scope.
      qb.andWhere('s.division_id = :divisionId', { divisionId: query.divisionId });
    }
    if (query?.sectionId) {
      qb.andWhere('s.section_id = :sectionId', { sectionId: query.sectionId });
    }
    if (query?.departmentId) {
      qb.andWhere('s.department_id = :departmentId', { departmentId: query.departmentId });
    }
    // PROMPT #27 — this is what makes the list safe when the client omits
    // `divisionId` entirely. Not `includeUnassigned`: a store with no division
    // is not inside any restricted caller's permitted set.
    applyDivisionScopeFilter(qb as any, 's.division_id', allowedDivisionIds);
    if (query?.search) {
      qb.andWhere('(LOWER(s.store_code) LIKE LOWER(:search) OR LOWER(s.store_name) LIKE LOWER(:search))', { search: `%${query.search}%` });
    }

    return qb.orderBy('s.store_name', 'ASC').getMany();
  }

  async findStoreById(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const store = await this.storeRepo.findOne({ where: { id } });
    if (!store) throw new NotFoundException(`Store ${id} not found`);
    this.assertCompanyOwned(store, companyId);
    this.assertDivisionOwned(store, allowedDivisionIds);
    return store;
  }

  async createStore(dto: CreateStoreDto, userId: string) {
    if (!dto.companyId) {
      throw new BadRequestException('Company ID is required to create a store');
    }
    const existing = await this.storeRepo.findOne({ where: { companyId: dto.companyId, storeCode: dto.storeCode } });
    if (existing) throw new BadRequestException(`Store code "${dto.storeCode}" already exists`);

    const store = this.storeRepo.create({
      ...dto,
      divisionId: dto.divisionId || null,
      sectionId: dto.sectionId || null,
      departmentId: dto.departmentId || null,
      warehouseId: dto.warehouseId || null,
      createdBy: userId,
    });
    return this.storeRepo.save(store);
  }

  async updateStore(id: string, dto: UpdateStoreDto, userId: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const store = await this.findStoreById(id, companyId, allowedDivisionIds);
    if (dto.storeCode && dto.storeCode !== store.storeCode) {
      const existing = await this.storeRepo.findOne({ where: { companyId: store.companyId, storeCode: dto.storeCode } });
      if (existing && existing.id !== id) {
        throw new BadRequestException(`Store code "${dto.storeCode}" already exists`);
      }
      store.storeCode = dto.storeCode;
    }
    const { storeCode: _sc, companyId: _cid, ...rest } = dto;
    Object.assign(store, {
      ...rest,
      divisionId: rest.divisionId !== undefined ? (rest.divisionId || null) : store.divisionId,
      sectionId: rest.sectionId !== undefined ? (rest.sectionId || null) : store.sectionId,
      departmentId: rest.departmentId !== undefined ? (rest.departmentId || null) : store.departmentId,
      warehouseId: rest.warehouseId !== undefined ? (rest.warehouseId || null) : store.warehouseId,
      updatedBy: userId,
    });
    return this.storeRepo.save(store);
  }

  async deleteStore(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const store = await this.findStoreById(id, companyId, allowedDivisionIds);
    store.status = 'INACTIVE';
    return this.storeRepo.save(store);
  }

  // ==================== STORE ITEMS ====================

  async findStoreItems(
    storeId: string,
    query?: { search?: string; status?: string; includeFinishedGoods?: boolean },
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    const store = await this.storeRepo.findOne({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Store ${storeId} not found`);
    this.assertCompanyOwned(store, companyId);
    // PROMPT #27 — `store_items` have no `division_id`; they belong to a
    // division through `store_id`. Asserting on the parent closes the indirect
    // path (TEST E — guessing another division's store id).
    this.assertDivisionOwned(store, allowedDivisionIds);
    const qb = this.storeItemRepo.createQueryBuilder('si');
    if (typeof (qb as any).leftJoin === 'function' && typeof (qb as any).addSelect === 'function') {
      qb.leftJoin('si.store', 's')
        .addSelect(['s.id', 's.storeCode', 's.storeName', 's.storeType', 's.warehouseId', 's.divisionId', 's.companyId'])
        .where('si.store_id = :storeId', { storeId });
    } else {
      qb.leftJoinAndSelect('si.store', 's')
        .where('si.store_id = :storeId', { storeId });
    }

    if (query?.status) {
      qb.andWhere('si.status = :status', { status: query.status });
    }

    const rawItems = await qb.getMany();
    const explicitItemIds = new Set(rawItems.map((i) => i.itemId).filter(Boolean));

    const isGeneralStore = String(store.storeType || '').toUpperCase() === 'GENERAL';
    const excludedManufacturingTypes = [
      'RAW_MATERIAL',
      'FINISHED_GOOD',
      'WORK_IN_PROGRESS',
      'SEMI_FINISHED',
    ];

    // Auto-discover General Store items from Item Master (strictly is_store_item = true) + any items with live balances in store.warehouseId
    const autoItemIds: string[] = [];
    if (isGeneralStore) {
      try {
        const gsRows = await this.storeRepo.manager.query(
          `SELECT id FROM items
           WHERE is_active = true
             AND is_store_item = true
             AND UPPER(COALESCE(item_type, 'OTHER')) <> ALL($1)
             AND ($2::uuid IS NULL OR division_id IS NULL OR division_id = $2::uuid)`,
          [excludedManufacturingTypes, store.divisionId || null],
        );
        gsRows.forEach((r: any) => {
          if (r.id && !explicitItemIds.has(r.id)) autoItemIds.push(r.id);
        });
      } catch {
        // fallback gracefully
      }
    }

    if (store.warehouseId) {
      try {
        const balItemRows = await this.storeRepo.manager.query(
          `SELECT DISTINCT ib.item_id
           FROM inventory_balances ib
           INNER JOIN items i ON i.id = ib.item_id
           WHERE ib.warehouse_id = $1
             AND ib.on_hand <> 0
             AND ($2::boolean = false OR (i.is_store_item = true AND UPPER(COALESCE(i.item_type, 'OTHER')) <> ALL($3)))`,
          [store.warehouseId, isGeneralStore, excludedManufacturingTypes],
        );
        balItemRows.forEach((r: any) => {
          if (r.item_id && !explicitItemIds.has(r.item_id) && !autoItemIds.includes(r.item_id)) {
            autoItemIds.push(r.item_id);
          }
        });
      } catch {
        // fallback gracefully
      }
    }

    const itemIds = Array.from(new Set([...explicitItemIds, ...autoItemIds]));
    if (itemIds.length === 0) return [];

    let detailMap = new Map<string, any>();
    let balanceMap = new Map<string, { onHand: number; available: number }>();

    if (itemIds.length > 0) {
      try {
        const placeholders = itemIds.map((_, idx) => `$${idx + 1}`).join(', ');
        const itemDetails = await this.storeRepo.manager.query(
          `SELECT i.id, i.item_code, i.name, i.item_type, i.is_store_item, i.storage_location,
                  i.minimum_stock_level, i.reorder_level, i.maximum_stock_level,
                  i.base_uom_id,
                  i.grams_per_meter, i.weight_per_meter,
                  u.code as uom_code, u.name as uom_name, ic.name as category_name, ic.category_code,
                  it.name AS item_type_name, it.code AS item_type_code
           FROM items i
           LEFT JOIN uoms u ON u.id = i.base_uom_id
           LEFT JOIN item_categories ic ON ic.id = i.category_id
           LEFT JOIN item_types it ON it.id = i.item_type_id
           WHERE i.id IN (${placeholders})`,
          itemIds,
        );
        detailMap = new Map<string, any>(itemDetails.map((d: any) => [d.id, d]));
      } catch (err) {
        // Fallback gracefully if items query fails
      }

      if (store.warehouseId) {
        try {
          const placeholders = itemIds.map((_, idx) => `$${idx + 2}`).join(', ');
          const balances = await this.storeRepo.manager.query(
            `SELECT item_id, COALESCE(SUM(on_hand), 0)::numeric as on_hand, COALESCE(SUM(available), 0)::numeric as available
             FROM inventory_balances
             WHERE warehouse_id = $1 AND item_id IN (${placeholders})
             GROUP BY item_id`,
            [store.warehouseId, ...itemIds],
          );
          balances.forEach((b: any) => {
            balanceMap.set(b.item_id, {
              onHand: parseFloat(b.on_hand || '0'),
              available: parseFloat(b.available || '0'),
            });
          });
        } catch (err) {
          // Fallback gracefully if balance query fails
        }
      }
    }

    const mappedExplicit = rawItems.map(rec => {
      const d = detailMap.get(rec.itemId);
      const b = balanceMap.get(rec.itemId);
      return {
        ...rec,
        locationDetail: rec.locationDetail || d?.storage_location || null,
        item: d
          ? {
              id: d.id,
              itemCode: d.item_code,
              name: d.name,
              itemType: d.item_type,
              isStoreItem: Boolean(d.is_store_item),
              storageLocation: d.storage_location || null,
              categoryName: d.category_name,
              ...sinConversionFields(d),
              toolTrackingEligible: sinItemEligible(d),
              baseUomId: d.base_uom_id, uomCode: d.uom_code,
              uomName: d.uom_name,
            }
          : null,
        onHandStock: b ? b.onHand : 0,
        availableStock: b ? b.available : 0,
      };
    });

    const mappedAuto = autoItemIds
      .filter((id) => detailMap.has(id))
      .map((id) => {
        const d = detailMap.get(id);
        const b = balanceMap.get(id);
        return {
          id: `auto-${storeId}-${id}`,
          storeId,
          itemId: id,
          store,
          bin: null,
          rack: null,
          shelf: null,
          locationDetail: d.storage_location || null,
          minimumStock: Number(d.minimum_stock_level || 0),
          minStock: Number(d.minimum_stock_level || 0),
          reorderLevel: Number(d.reorder_level || 0),
          maximumStock: Number(d.maximum_stock_level || 0),
          maxStock: Number(d.maximum_stock_level || 0),
          status: 'ACTIVE',
          item: {
            id: d.id,
            itemCode: d.item_code,
            name: d.name,
            itemType: d.item_type,
            isStoreItem: Boolean(d.is_store_item),
            storageLocation: d.storage_location || null,
            categoryName: d.category_name,
            ...sinConversionFields(d),
            toolTrackingEligible: sinItemEligible(d),
            baseUomId: d.base_uom_id, uomCode: d.uom_code,
            uomName: d.uom_name,
          },
          onHandStock: b ? b.onHand : 0,
          availableStock: b ? b.available : 0,
        };
      });

    let results: any[] = [...mappedExplicit, ...mappedAuto];

    if (isGeneralStore) {
      results = results.filter(
        r =>
          Boolean(r.item?.isStoreItem) &&
          !excludedManufacturingTypes.includes(String(r.item?.itemType || '').toUpperCase()),
      );
    } else if (!query?.includeFinishedGoods) {
      results = results.filter(r => r.item?.itemType !== 'FINISHED_GOOD');
    }

    if (query?.search) {
      const s = query.search.toLowerCase();
      results = results.filter(r =>
        (r.item?.itemCode && r.item.itemCode.toLowerCase().includes(s)) ||
        (r.item?.name && r.item.name.toLowerCase().includes(s)) ||
        (r.bin && r.bin.toLowerCase().includes(s)) ||
        (r.rack && r.rack.toLowerCase().includes(s)) ||
        (r.shelf && r.shelf.toLowerCase().includes(s)) ||
        (r.locationDetail && r.locationDetail.toLowerCase().includes(s))
      );
    }

    return results;
  }

  async findStoreItemById(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const item = await this.storeItemRepo.findOne({ where: { id } });
    if (!item) throw new NotFoundException(`Store item ${id} not found`);
    if (companyId) {
      const store = await this.storeRepo.findOne({ where: { id: item.storeId } });
      if (!store) throw new NotFoundException(`Store ${item.storeId} not found`);
      this.assertCompanyOwned(store, companyId);
      this.assertDivisionOwned(store, allowedDivisionIds);
    }
    return item;
  }

  async createStoreItem(storeId: string, itemId: string, dto: Partial<StoreItem> & { reorderPoint?: number }, userId: string, companyId?: string) {
    const store = await this.storeRepo.findOne({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Store ${storeId} not found`);
    this.assertCompanyOwned(store, companyId);
    const existing = await this.storeItemRepo.findOne({ where: { storeId, itemId } });
    if (existing) throw new BadRequestException(`Item already exists in this store`);

    const itemRows = await this.storeRepo.manager.query(
      `SELECT id, item_type, name FROM items WHERE id = $1 LIMIT 1`,
      [itemId],
    );
    if (itemRows?.[0]?.item_type === 'FINISHED_GOOD') {
      throw new BadRequestException(
        `Finished Good "${itemRows[0].name}" cannot be added to Store Items. Store manages Raw Materials, Spare Parts, Tools, and Consumables.`,
      );
    }

    const { reorderPoint, ...restDto } = dto as any;
    const normalizedReorder = restDto.reorderLevel ?? reorderPoint;
    const storeItem = this.storeItemRepo.create({
      storeId,
      itemId,
      ...restDto,
      ...(normalizedReorder !== undefined ? { reorderLevel: normalizedReorder } : {}),
      createdBy: userId,
    });
    return this.storeItemRepo.save(storeItem);
  }

  async updateStoreItem(id: string, dto: Partial<StoreItem> & { reorderPoint?: number }, userId: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const item = await this.findStoreItemById(id, companyId, allowedDivisionIds);
    const { reorderPoint, ...restDto } = dto as any;
    const normalizedReorder = restDto.reorderLevel ?? reorderPoint;
    Object.assign(
      item,
      restDto,
      normalizedReorder !== undefined ? { reorderLevel: normalizedReorder } : {},
      { updatedBy: userId },
    );
    const saved = await this.storeItemRepo.save(item);
    // Two-way sync back to Item Master
    await this.storeRepo.manager.query(
      `UPDATE items
       SET storage_location = COALESCE($2, storage_location),
           minimum_stock_level = COALESCE($3, minimum_stock_level),
           reorder_level = COALESCE($4, reorder_level),
           maximum_stock_level = COALESCE($5, maximum_stock_level),
           updated_by = $6,
           updated_at = NOW()
       WHERE id = $1`,
      [
        item.itemId,
        restDto.locationDetail !== undefined ? restDto.locationDetail : null,
        restDto.minStock !== undefined ? Number(restDto.minStock) : null,
        normalizedReorder !== undefined ? Number(normalizedReorder) : null,
        restDto.maxStock !== undefined ? Number(restDto.maxStock) : null,
        userId || null,
      ],
    );
    return saved;
  }

  async syncStoreItemInline(
    itemId: string,
    body: {
      storeId?: string;
      locationDetail?: string | null;
      minStock?: number;
      reorderLevel?: number;
      maxStock?: number;
    },
    userId: string,
    companyId?: string,
  ) {
    // 1. Update Item Master directly
    const itemSets: string[] = ['updated_at = NOW()'];
    const itemParams: any[] = [itemId];
    let pIdx = 2;

    if (body.locationDetail !== undefined) {
      itemSets.push(`storage_location = $${pIdx++}`);
      itemParams.push(body.locationDetail === '' ? null : body.locationDetail);
    }
    if (body.minStock !== undefined) {
      itemSets.push(`minimum_stock_level = $${pIdx++}`);
      itemParams.push(Number(body.minStock || 0));
    }
    if (body.reorderLevel !== undefined) {
      itemSets.push(`reorder_level = $${pIdx++}`);
      itemParams.push(Number(body.reorderLevel || 0));
    }
    if (body.maxStock !== undefined) {
      itemSets.push(`maximum_stock_level = $${pIdx++}`);
      itemParams.push(Number(body.maxStock || 0));
    }
    if (userId) {
      itemSets.push(`updated_by = $${pIdx++}`);
      itemParams.push(userId);
    }

    await this.storeRepo.manager.query(
      `UPDATE items SET ${itemSets.join(', ')} WHERE id = $1`,
      itemParams,
    );

    // 2. Upsert StoreItem record(s) so Store Items & Item Master stay 100% in sync
    if (body.storeId) {
      let storeItem = await this.storeItemRepo.findOne({
        where: { storeId: body.storeId, itemId },
      });
      if (!storeItem) {
        storeItem = this.storeItemRepo.create({
          companyId: companyId || undefined,
          storeId: body.storeId,
          itemId,
          status: 'ACTIVE',
          createdBy: userId,
        } as Partial<StoreItem>);
      }
      if (body.locationDetail !== undefined) storeItem.locationDetail = body.locationDetail || null;
      if (body.minStock !== undefined) storeItem.minimumStock = Number(body.minStock || 0);
      if (body.reorderLevel !== undefined) storeItem.reorderLevel = Number(body.reorderLevel || 0);
      if (body.maxStock !== undefined) storeItem.maximumStock = Number(body.maxStock || 0);
      storeItem.updatedBy = userId;
      await this.storeItemRepo.save(storeItem);
    } else {
      // Update any existing store_items rows for this itemId
      const existingRows = await this.storeItemRepo.find({ where: { itemId } });
      for (const si of existingRows) {
        if (body.locationDetail !== undefined) si.locationDetail = body.locationDetail || null;
        if (body.minStock !== undefined) si.minimumStock = Number(body.minStock || 0);
        if (body.reorderLevel !== undefined) si.reorderLevel = Number(body.reorderLevel || 0);
        if (body.maxStock !== undefined) si.maximumStock = Number(body.maxStock || 0);
        si.updatedBy = userId;
        await this.storeItemRepo.save(si);
      }
    }

    return { success: true, itemId };
  }

  // ==================== MATERIAL REQUESTS ====================

  async findAllMaterialRequests(
    companyId: string,
    query?: {
      status?: string;
      storeId?: string;
      departmentId?: string;
      mine?: boolean;
      userId?: string;
      dateFrom?: string;
      dateTo?: string;
      search?: string;
      limit?: number | string;
      page?: number | string;
      allDates?: boolean | string;
    },
    allowedDivisionIds?: DivisionAccess,
  ) {
    const qb = this.materialRequestRepo.createQueryBuilder('mr')
      .where('mr.company_id = :companyId', { companyId });

    if (query?.status) {
      qb.andWhere('mr.status = :status', { status: query.status });
    }
    if (query?.storeId) {
      qb.andWhere('mr.store_id = :storeId', { storeId: query.storeId });
    }
    if (query?.departmentId) {
      qb.andWhere('mr.department_id = :departmentId', { departmentId: query.departmentId });
    }
    if (query?.mine && query.userId) {
      qb.andWhere('mr.created_by = :userId', { userId: query.userId });
    }
    if (query?.dateFrom) {
      qb.andWhere('mr.created_at >= :dateFrom', { dateFrom: query.dateFrom });
    }
    if (query?.dateTo) {
      qb.andWhere('mr.created_at <= :dateTo', { dateTo: query.dateTo });
    }
    if (query?.search?.trim()) {
      qb.andWhere('(mr.request_number ILIKE :search OR mr.remarks ILIKE :search)', {
        search: `%${query.search.trim()}%`,
      });
    }

    const hasExplicitRange = Boolean(
      query?.dateFrom || query?.dateTo || query?.status || query?.search?.trim() ||
      query?.allDates === true || query?.allDates === 'true',
    );
    if (!hasExplicitRange) {
      const recentSince = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
      qb.andWhere(
        "(mr.created_at >= :recentSince OR mr.status IN ('DRAFT', 'SUBMITTED', 'PENDING_APPROVAL', 'APPROVED'))",
        { recentSince },
      );
    }
    // PROMPT #27 — `material_requests.division_id` is a real column, so the
    // request list is genuinely division-scoped.
    applyDivisionScopeFilter(qb as any, 'mr.division_id', allowedDivisionIds);

    qb.loadRelationCountAndMap('mr.lineCount', 'mr.lines', 'lines')
      .orderBy('mr.created_at', 'DESC');

    const safeLimit = Math.min(Math.max(Number(query?.limit) || 200, 1), 500);
    if (typeof (qb as any).take === 'function') {
      (qb as any).take(safeLimit);
    }
    if (query?.page && typeof (qb as any).skip === 'function') {
      const safePage = Math.max(Number(query.page) || 1, 1);
      (qb as any).skip((safePage - 1) * safeLimit);
    }

    return qb.getMany();
  }

  async findMaterialRequestById(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.materialRequestRepo.findOne({
      where: { id },
      relations: ['lines'],
      order: { lines: { lineNumber: 'ASC' } },
    });
    if (!request) throw new NotFoundException(`Material request ${id} not found`);
    this.assertCompanyOwned(request, companyId, 'Material request');
    this.assertDivisionOwned(request, allowedDivisionIds);
    const enriched = await this.enrichRequestLines(request);
    return enriched;
  }

  private async enrichRequestLines(request: MaterialRequest) {
    if (!request.lines || request.lines.length === 0) return request;
    const store = request.storeId ? await this.storeRepo.findOne({ where: { id: request.storeId } }) : null;

    // Batch the availability lookup: one query for every line that needs it,
    // instead of one getAvailableStock() round-trip PER LINE (classic N+1).
    const needsLookup: MaterialRequestLine[] = [];
    if (store?.warehouseId) {
      for (const line of request.lines) {
        if (Number(line.availableStock || 0) <= 0 && line.itemId) needsLookup.push(line);
      }
    }
    if (needsLookup.length) {
      const pairs = needsLookup.map((line) => ({ itemId: line.itemId, warehouseId: store!.warehouseId! }));
      try {
        const balances = await this.inventoryBalanceService.findBalancesForItemWarehousePairs(
          request.companyId, pairs,
        );
        const availableByItem = new Map<string, number>();
        for (const b of balances) {
          availableByItem.set(
            b.itemId,
            (availableByItem.get(b.itemId) || 0) + (Number(b.onHand) - Number(b.reserved)),
          );
        }
        // No balance row ⇒ 0 (same as the per-line lookup); a failed batch keeps
        // whatever the line already carried rather than wiping it to zero.
        for (const line of needsLookup) {
          line.availableStock = availableByItem.get(line.itemId) ?? 0;
        }
      } catch {
        for (const line of needsLookup) line.availableStock = line.availableStock || 0;
      }
    }

    for (const line of request.lines) {
      const requestedQty = Number(line.requestedQuantity || 0);
      const prCreated = Number(line.prCreatedQty || 0);
      const issued = Number(line.issuedQuantity || 0);

      line.currentShortage = Math.max(requestedQty - Number(line.availableStock || 0), 0);
      line.prRemainingQty = Math.max(requestedQty - prCreated, 0);

      if (line.prStatus === 'NONE' && prCreated > 0) {
        line.prStatus = requestedQty > prCreated ? 'PARTIALLY_CONVERTED' : 'FULLY_CONVERTED';
      }
      if (issued > 0 && line.prStatus === 'NONE') {
        line.prStatus = 'ISSUED';
      }
    }

    return request;
  }

  async createMaterialRequest(dto: CreateMaterialRequestDto, userId: string) {
    const request = this.materialRequestRepo.create({
      ...dto,
      lines: undefined,
      createdBy: userId,
    });
    const saved = await this.materialRequestRepo.save(request);

    if (dto.lines && dto.lines.length > 0) {
      await this.saveRequestLines(saved.id, dto.lines);
    }

    return this.findMaterialRequestById(saved.id);
  }

  async updateMaterialRequest(id: string, dto: UpdateMaterialRequestDto, userId: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    if (request.status !== 'DRAFT') {
      throw new BadRequestException('Only DRAFT requests can be edited');
    }

    const { lines, ...header } = dto;
    Object.assign(request, header, { updatedBy: userId });
    await this.materialRequestRepo.save(request);

    if (lines && lines.length > 0) {
      await this.materialRequestLineRepo.delete({ requestId: id });
      await this.saveRequestLines(id, lines);
    }

    return this.findMaterialRequestById(id, companyId, allowedDivisionIds);
  }

  private async saveRequestLines(requestId: string, lines: CreateMaterialRequestDto['lines'], manager?: EntityManager) {
    const repo = manager ? manager.getRepository(MaterialRequestLine) : this.materialRequestLineRepo;
    const savedLines: MaterialRequestLine[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = repo.create({
        requestId,
        lineNumber: i + 1,
        itemId: lines[i].itemId,
        requestedQuantity: lines[i].requestedQuantity,
        uomId: lines[i].uomId,
        batchId: lines[i].batchId || null,
        requiredDate: lines[i].requiredDate || null,
        availableStock: lines[i].availableStock || 0,
        minimumStock: lines[i].minimumStock || 0,
        maximumStock: lines[i].maximumStock || 0,
        currentShortage: lines[i].currentShortage || 0,
        remarks: lines[i].remarks || null,
      });
      savedLines.push(await repo.save(line));
    }
    return savedLines;
  }

  async submitMaterialRequest(id: string, userId: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    if (request.status !== 'DRAFT') throw new BadRequestException('Only DRAFT requests can be submitted');
    if (!request.lines || request.lines.length === 0) {
      throw new BadRequestException('Cannot submit a request with no line items');
    }
    request.status = 'SUBMITTED';
    request.submittedBy = userId;
    request.submittedAt = new Date();
    return this.materialRequestRepo.save(request);
  }

  async approveMaterialRequest(id: string, userId: string, remarks?: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    if (request.status !== 'SUBMITTED') throw new BadRequestException('Only SUBMITTED requests can be approved');

    if (request.createdBy && request.createdBy === userId) {
      throw new BadRequestException('You cannot approve your own request (segregation of duties)');
    }

    request.status = 'APPROVED';
    request.approvedBy = userId;
    request.approvedAt = new Date();
    request.approvalRemarks = StoreService.appendApprovalNote(request.approvalRemarks, 'Manager approval', remarks);
    return this.materialRequestRepo.save(request);
  }

  async gmApproveMaterialRequest(id: string, userId: string, remarks?: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    if (request.status !== 'APPROVED') {
      throw new BadRequestException('Only manager-APPROVED requests can be GM approved');
    }
    if (request.createdBy && request.createdBy === userId) {
      throw new BadRequestException('You cannot GM-approve your own request (segregation of duties)');
    }
    if (request.approvedBy && request.approvedBy === userId) {
      throw new BadRequestException('Manager and GM approver cannot be the same person');
    }

    request.gmApprovedBy = userId;
    request.gmApprovedAt = new Date();
    request.approvalRemarks = StoreService.appendApprovalNote(request.approvalRemarks, 'GM approval', remarks);
    return this.materialRequestRepo.save(request);
  }

  async rejectMaterialRequest(id: string, userId: string, remarks?: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    if (request.status !== 'SUBMITTED') throw new BadRequestException('Only SUBMITTED requests can be rejected');

    if (request.createdBy && request.createdBy === userId) {
      throw new BadRequestException('You cannot reject your own request (segregation of duties)');
    }

    request.status = 'REJECTED';
    request.rejectedBy = userId;
    request.rejectedAt = new Date();
    request.approvalRemarks = StoreService.appendApprovalNote(request.approvalRemarks, 'Manager rejection', remarks);
    return this.materialRequestRepo.save(request);
  }

  /**
   * M7: the General Manager can reject a request that is SUBMITTED or
   * manager-APPROVED (before it is converted to a purchase requisition).
   */
  async gmRejectMaterialRequest(id: string, userId: string, remarks?: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    if (!['SUBMITTED', 'APPROVED'].includes(request.status)) {
      throw new BadRequestException('The General Manager can reject only a submitted or approved request.');
    }
    if (request.prId || request.poId) {
      throw new BadRequestException('This request was converted to a purchase requisition and can no longer be rejected.');
    }
    if (request.createdBy && request.createdBy === userId) {
      throw new BadRequestException('You cannot reject your own request (segregation of duties)');
    }
    if (!String(remarks || '').trim()) {
      throw new BadRequestException('A rejection note is required.');
    }
    request.status = 'REJECTED';
    request.rejectedBy = userId;
    request.rejectedAt = new Date();
    request.gmApprovedBy = null;
    request.gmApprovedAt = null;
    request.approvalRemarks = StoreService.appendApprovalNote(request.approvalRemarks, 'GM rejection', remarks);
    return this.materialRequestRepo.save(request);
  }

  /** Approver notes, one line per decision, oldest first. The requester's own remarks are never overwritten. */
  static appendApprovalNote(existing: string | null | undefined, label: string, note?: string | null): string | null {
    const text = String(note ?? '').trim();
    if (!text) return existing ?? null;
    const line = `${label} (${new Date().toISOString().slice(0, 10)}): ${text}`;
    return existing ? `${existing}\n${line}` : line;
  }

  async cancelMaterialRequest(id: string, userId: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    if (!['DRAFT', 'SUBMITTED'].includes(request.status)) throw new BadRequestException('Cannot cancel request in current status');
    request.status = 'CANCELLED';
    request.cancelledBy = userId;
    request.cancelledAt = new Date();
    return this.materialRequestRepo.save(request);
  }

  /**
   * Move a store requisition to the Recycle Bin.
   *
   * Only `DRAFT`, `REJECTED` and `CANCELLED` requests may be trashed. Anything
   * past that point is either feeding a purchase requisition (`pr_id` / `po_id`
   * set) or sits on the approval path an auditor reads; hiding it would strand
   * the downstream procurement documents with no visible parent.
   */
  async removeMaterialRequest(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    if (request.prId || request.poId) {
      throw new BadRequestException(
        'This request was converted to a purchase requisition and cannot be recycled. ' +
          'Cancel the downstream requisition first.',
      );
    }
    if (!['DRAFT', 'REJECTED', 'CANCELLED'].includes(request.status)) {
      throw new BadRequestException(
        `A ${request.status} request is on the approval path and cannot be recycled. ` +
          'Reject or cancel it first.',
      );
    }
    request.deletedAt = new Date();
    request.deletedBy = userId ?? null;
    return this.materialRequestRepo.save(request);
  }

  // ==================== MATERIAL REQUEST & STORE ITEM ADMIN OVERRIDES ====================
  // Administrator / Super Administrator only, any status, mandatory reason,
  // one transaction, activity_logs row committed with the change. Regular users
  // keep the normal workflow (DRAFT edit, DRAFT/SUBMITTED cancel, etc.).

  /**
   * Cancels (and optionally deletes) every live Store Issue Note issued against
   * a Material Request, inside `manager`'s transaction. A POSTED note is fully
   * reversed first: stock back, request quantities, tool runs and GL.
   */
  private async adminCascadeRequestIssues(
    manager: EntityManager,
    request: MaterialRequest,
    ctx: StoreActorContext,
    reason: string,
    deleteToo: boolean,
  ): Promise<string[]> {
    const repo = manager.getRepository(MaterialIssue);
    if (!repo || typeof (repo as any).createQueryBuilder !== 'function') return [];
    const issues = await repo
      .createQueryBuilder('mi')
      .setLock('pessimistic_write')
      .where('mi.request_id = :requestId', { requestId: request.id })
      .andWhere('mi.deleted_at IS NULL')
      .getMany();
    const touched: string[] = [];
    for (const issue of issues) {
      const previousStatus = issue.status;
      if (previousStatus === 'CANCELLED' && !deleteToo) continue;
      if (previousStatus === 'POSTED') {
        await this.reversePostedIssue(manager, issue, ctx.userId, `${request.requestNumber} ${deleteToo ? 'deleted' : 'cancelled'}: ${reason}`);
      }
      await repo.update(issue.id, {
        status: 'CANCELLED',
        ...(previousStatus !== 'CANCELLED' ? { cancelledBy: ctx.userId || null, cancelledAt: new Date() } : {}),
        ...(deleteToo ? { deletedAt: new Date(), deletedBy: ctx.userId || null } : {}),
        updatedBy: ctx.userId || null,
      } as any);
      await this.auditStore(manager, ctx, {
        action: deleteToo ? 'ADMIN_OVERRIDE_DELETE' : 'ADMIN_OVERRIDE_CANCEL',
        targetType: 'STORE_ISSUE_NOTE',
        targetId: issue.id,
        targetName: issue.issueNumber,
        previousStatus,
        details:
          `Store Issue Note ${issue.issueNumber} ${deleteToo ? 'deleted' : 'cancelled'} with Material Request ${request.requestNumber}` +
          (previousStatus === 'POSTED' ? '; stock returned to store and GL consumption journal reversed.' : '.'),
        reason,
      });
      touched.push(issue.issueNumber);
    }
    return touched;
  }

  private async lockRequestForAdmin(manager: EntityManager, id: string): Promise<MaterialRequest> {
    const locked = await manager
      .getRepository(MaterialRequest)
      .createQueryBuilder('mr')
      .setLock('pessimistic_write')
      .where('mr.id = :id', { id })
      .getOne();
    if (!locked) throw new NotFoundException(`Material request ${id} not found`);
    return locked;
  }

  /** Administrator: edit a Material Request in any status. Issued quantities are kept and cannot be undercut. */
  async adminEditMaterialRequest(
    id: string,
    dto: UpdateMaterialRequestDto & { adminReason?: string },
    ctx: StoreActorContext,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can edit a Material Request after submission.');
    const reason = this.requireReason(dto?.adminReason);
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    const { lines, adminReason: _adminReason, ...header } = dto as any;
    for (const k of ['status', 'requestNumber', 'companyId', 'approvedBy', 'approvedAt', 'gmApprovedBy', 'gmApprovedAt', 'prId', 'poId']) {
      delete header[k];
    }
    if (lines && lines.length) await this.assertStoreItems(this.materialRequestRepo.manager, lines.map((l: any) => l.itemId));

    await this.materialRequestRepo.manager.transaction(async (manager) => {
      const locked = await this.lockRequestForAdmin(manager, id);
      const lineRepo = manager.getRepository(MaterialRequestLine);
      const changes: string[] = [];
      if (Object.keys(header).length) {
        await manager.getRepository(MaterialRequest).update(id, { ...header, updatedBy: ctx.userId || null } as any);
        changes.push(`header fields: ${Object.keys(header).join(', ')}`);
      }
      if (lines && lines.length) {
        const existing = await lineRepo.find({ where: { requestId: id } });
        const issuedByItem = new Map<string, number>();
        for (const l of existing) {
          issuedByItem.set(l.itemId, (issuedByItem.get(l.itemId) || 0) + Number(l.issuedQuantity || 0));
        }
        for (const [itemId, issued] of issuedByItem) {
          if (!(issued > 0)) continue;
          const next = lines.filter((l: any) => l.itemId === itemId).reduce((a: number, l: any) => a + Number(l.requestedQuantity || 0), 0);
          if (next + 1e-9 < issued) {
            throw new BadRequestException(
              `An item on this request has ${issued} already issued; its requested quantity cannot be below the issued quantity.`,
            );
          }
        }
        await lineRepo.delete({ requestId: id });
        const saved = await this.saveRequestLines(id, lines, manager);
        // Issued quantities stay with their item (first matching line carries them).
        for (const line of saved) {
          const issued = issuedByItem.get(line.itemId) || 0;
          if (issued > 0) {
            const take = Math.min(issued, Number(line.requestedQuantity || 0));
            await lineRepo.update(line.id, { issuedQuantity: take } as any);
            issuedByItem.set(line.itemId, Number((issued - take).toFixed(4)));
          }
        }
        changes.push(`${saved.length} line(s) replaced`);
      }
      if (!changes.length) throw new BadRequestException('No changes to save.');
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_EDIT',
        targetType: 'MATERIAL_REQUEST',
        targetId: locked.id,
        targetName: locked.requestNumber,
        previousStatus: locked.status,
        details: `Administrator edited Material Request ${locked.requestNumber} (${changes.join('; ')}).`,
        reason,
      });
    });
    return this.findMaterialRequestById(request.id, companyId, allowedDivisionIds);
  }

  /** Administrator: cancel a Material Request in any status; its Store Issue Notes are cancelled and reversed atomically. */
  async adminCancelMaterialRequest(
    id: string,
    reasonInput: string,
    ctx: StoreActorContext,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can cancel an approved or issued Material Request.');
    const reason = this.requireReason(reasonInput);
    await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    await this.materialRequestRepo.manager.transaction(async (manager) => {
      const locked = await this.lockRequestForAdmin(manager, id);
      const previousStatus = locked.status;
      if (previousStatus === 'CANCELLED') throw new BadRequestException('This Material Request is already cancelled.');
      const issues = await this.adminCascadeRequestIssues(manager, locked, ctx, reason, false);
      await manager.getRepository(MaterialRequest).update(id, {
        status: 'CANCELLED',
        cancelledBy: ctx.userId || null,
        cancelledAt: new Date(),
        updatedBy: ctx.userId || null,
      } as any);
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_CANCEL',
        targetType: 'MATERIAL_REQUEST',
        targetId: locked.id,
        targetName: locked.requestNumber,
        previousStatus,
        details:
          `Administrator cancelled Material Request ${locked.requestNumber}` +
          (issues.length ? `; Store Issue Notes cancelled and reversed: ${issues.join(', ')}` : '') +
          (locked.prId ? '; the linked purchase requisition is not changed' : '') +
          '.',
        reason,
      });
    });
    return this.findMaterialRequestById(id);
  }

  /** Administrator: reopen a CANCELLED or REJECTED Material Request as DRAFT. */
  async adminReopenMaterialRequest(
    id: string,
    reasonInput: string,
    ctx: StoreActorContext,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can reopen a Material Request.');
    const reason = this.requireReason(reasonInput);
    await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    await this.materialRequestRepo.manager.transaction(async (manager) => {
      const locked = await this.lockRequestForAdmin(manager, id);
      const previousStatus = locked.status;
      if (!['CANCELLED', 'REJECTED'].includes(previousStatus)) {
        throw new BadRequestException('Only a cancelled or rejected Material Request can be reopened.');
      }
      await manager.getRepository(MaterialRequest).update(id, {
        status: 'DRAFT',
        submittedBy: null,
        submittedAt: null,
        approvedBy: null,
        approvedAt: null,
        gmApprovedBy: null,
        gmApprovedAt: null,
        rejectedBy: null,
        rejectedAt: null,
        cancelledBy: null,
        cancelledAt: null,
        updatedBy: ctx.userId || null,
      } as any);
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_REOPEN',
        targetType: 'MATERIAL_REQUEST',
        targetId: locked.id,
        targetName: locked.requestNumber,
        previousStatus,
        details: `Administrator reopened Material Request ${locked.requestNumber} as DRAFT; approvals must be given again.`,
        reason,
      });
    });
    return this.findMaterialRequestById(id);
  }

  /** Administrator: delete a Material Request in any status (Recycle Bin); its Store Issue Notes are reversed and deleted atomically. */
  async adminDeleteMaterialRequest(
    id: string,
    reasonInput: string,
    ctx: StoreActorContext,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can delete a Material Request in this status.');
    const reason = this.requireReason(reasonInput);
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    await this.materialRequestRepo.manager.transaction(async (manager) => {
      const locked = await this.lockRequestForAdmin(manager, id);
      const previousStatus = locked.status;
      const issues = await this.adminCascadeRequestIssues(manager, locked, ctx, reason, true);
      await manager.getRepository(MaterialRequest).update(id, {
        ...(previousStatus !== 'CANCELLED' ? { status: 'CANCELLED', cancelledBy: ctx.userId || null, cancelledAt: new Date() } : {}),
        deletedAt: new Date(),
        deletedBy: ctx.userId || null,
        updatedBy: ctx.userId || null,
      } as any);
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_DELETE',
        targetType: 'MATERIAL_REQUEST',
        targetId: locked.id,
        targetName: locked.requestNumber,
        previousStatus,
        details:
          `Administrator deleted Material Request ${locked.requestNumber}` +
          (issues.length ? `; Store Issue Notes reversed and deleted: ${issues.join(', ')}` : '') +
          (locked.prId ? '; the linked purchase requisition is not changed' : '') +
          '.',
        reason,
      });
    });
    return { id: request.id, requestNumber: request.requestNumber, deleted: true };
  }

  private async lockStoreMasterItem(manager: EntityManager, itemId: string, companyId?: string) {
    const rows = await manager.query(
      `SELECT id, item_code, name, item_type, is_store_item, is_active, company_id
         FROM items WHERE id = $1 FOR UPDATE`,
      [itemId],
    );
    const item = rows?.[0];
    if (!item || (companyId && item.company_id && item.company_id !== companyId)) {
      throw new NotFoundException('This Store Item was not found.');
    }
    return item as { id: string; item_code: string; name: string; item_type: string; is_store_item: boolean; is_active: boolean };
  }

  /** Administrator: deactivate (cancel) or reactivate (reopen) a Store Item in the Item Master. */
  async adminSetStoreItemStatus(
    itemId: string,
    active: boolean,
    reasonInput: string,
    ctx: StoreActorContext,
    companyId?: string,
  ) {
    this.assertStoreAdmin(ctx, `Only an Administrator can ${active ? 'reactivate' : 'deactivate'} a Store Item.`);
    const reason = this.requireReason(reasonInput);
    await this.storeItemRepo.manager.transaction(async (manager) => {
      const item = await this.lockStoreMasterItem(manager, itemId, companyId);
      if (Boolean(item.is_active) === active) {
        throw new BadRequestException(`This Store Item is already ${active ? 'active' : 'inactive'}.`);
      }
      await manager.query(`UPDATE items SET is_active = $2, updated_by = $3, updated_at = NOW() WHERE id = $1`, [
        itemId,
        active,
        ctx.userId || null,
      ]);
      await manager.query(`UPDATE store_items SET status = $2, updated_by = $3, updated_at = NOW() WHERE item_id = $1`, [
        itemId,
        active ? 'ACTIVE' : 'INACTIVE',
        ctx.userId || null,
      ]);
      await this.auditStore(manager, ctx, {
        action: active ? 'ADMIN_OVERRIDE_REOPEN' : 'ADMIN_OVERRIDE_CANCEL',
        targetType: 'STORE_ITEM',
        targetId: itemId,
        targetName: `${item.item_code} - ${item.name}`,
        previousStatus: item.is_active ? 'ACTIVE' : 'INACTIVE',
        details: `Administrator ${active ? 'reactivated' : 'deactivated'} Store Item ${item.item_code}.`,
        reason,
      });
    });
    return { itemId, status: active ? 'ACTIVE' : 'INACTIVE' };
  }

  /**
   * Administrator: remove an item from the Store Department (Store Item flag
   * off, store settings rows removed). Stock balances and ledger history are
   * not touched; the on-hand quantity at removal time is written to the audit.
   */
  async adminDeleteStoreItem(itemId: string, reasonInput: string, ctx: StoreActorContext, companyId?: string) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can remove a Store Item.');
    const reason = this.requireReason(reasonInput);
    await this.storeItemRepo.manager.transaction(async (manager) => {
      const item = await this.lockStoreMasterItem(manager, itemId, companyId);
      if (!item.is_store_item) throw new BadRequestException('This item is not a Store Item.');
      const rows = await manager.query(
        `SELECT COALESCE(SUM(quantity), 0)::numeric AS qty FROM inventory_balances WHERE item_id = $1`,
        [itemId],
      );
      const onHand = Number(rows?.[0]?.qty || 0);
      await manager.query(`UPDATE items SET is_store_item = false, updated_by = $2, updated_at = NOW() WHERE id = $1`, [
        itemId,
        ctx.userId || null,
      ]);
      await manager.query(`DELETE FROM store_items WHERE item_id = $1`, [itemId]);
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_DELETE',
        targetType: 'STORE_ITEM',
        targetId: itemId,
        targetName: `${item.item_code} - ${item.name}`,
        previousStatus: item.is_active ? 'ACTIVE' : 'INACTIVE',
        details: `Administrator removed ${item.item_code} from Store Items (on hand at removal: ${onHand}). Stock balances and ledger history are unchanged.`,
        reason,
      });
    });
    return { itemId, removed: true };
  }

  // ==================== MATERIAL REQUEST -> PR CONVERSION ====================

  async convertRequestToPr(
    id: string,
    userId: string,
    companyId: string,
    dto?: { useShortageOnly?: boolean; lineQuantities?: { lineId: string; quantity: number; estimatedUnitPrice?: number }[] },
    allowedDivisionIds?: DivisionAccess,
  ) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    if (!request.lines || request.lines.length === 0) {
      throw new BadRequestException('Request has no line items to convert');
    }
    if (!['APPROVED', 'PARTIALLY_CONVERTED'].includes(request.status)) {
      throw new BadRequestException('Only APPROVED (or partially converted) requests can be converted to PR');
    }
    if (!request.gmApprovedAt) {
      throw new BadRequestException('GM approval is required before converting to PR');
    }
    const isReConversion = 'PARTIALLY_CONVERTED' === request.status;

    const conversionMap = new Map<string, { quantity: number; estimatedUnitPrice?: number }>(
      (dto?.lineQuantities || []).map((l) => [l.lineId, { quantity: l.quantity, estimatedUnitPrice: l.estimatedUnitPrice }]),
    );

    const prLines: any[] = [];
    const lineUpdates: { line: MaterialRequestLine; convertQty: number }[] = [];

    for (const line of request.lines) {
      const requested = Number(line.requestedQuantity || 0);
      const already = Number(line.prCreatedQty || 0);
      const remaining = requested - already;
      const available = Number(line.availableStock || 0);

      // Default to net shortage when useShortageOnly is requested or stock partially covers the MR
      let convertQty = dto?.useShortageOnly || available > 0
        ? Math.max(0, requested - available - already)
        : remaining;
      const override = conversionMap.get(line.id);
      if (override) {
        convertQty = Math.min(Number(override.quantity), remaining);
        if (convertQty < 0) throw new BadRequestException('Conversion quantity cannot be negative');
      }
      if (convertQty <= 0) continue;

      prLines.push({
        lineNumber: line.lineNumber,
        itemId: line.itemId,
        uomId: line.uomId,
        quantity: convertQty,
        estimatedUnitPrice: override?.estimatedUnitPrice,
        requiredDate: line.requiredDate || request.requiredDate || undefined,
        notes: `From material request ${request.requestNumber}`,
      });
      lineUpdates.push({ line, convertQty });
    }

    if (prLines.length === 0) {
      throw new BadRequestException('No remaining quantities to convert');
    }

    const departmentName = request.departmentId
      ? (await this.departmentRepo.findOne({ where: { id: request.departmentId } }))?.name ?? null
      : null;

    const pr = await this.prService.create(
      {
        companyId,
        requisitionCode: isReConversion
          ? `PR-MR-${request.requestNumber}-${Date.now().toString(36).toUpperCase()}`
          : `PR-MR-${request.requestNumber}`,
        title: request.purpose || `Material request ${request.requestNumber}${isReConversion ? ' (re-conversion)' : ''}`,
        department: departmentName ?? undefined,
        requestedDeliveryDate: request.requiredDate || undefined,
        notes: `Created from material request ${request.requestNumber}`,
        lines: prLines,
      },
      userId,
    );

    for (const { line, convertQty } of lineUpdates) {
      const newCreated = Number(line.prCreatedQty || 0) + convertQty;
      const newRemaining = Math.max(Number(line.requestedQuantity || 0) - newCreated, 0);
      await this.materialRequestLineRepo.update(line.id, {
        prCreatedQty: newCreated,
        prRemainingQty: newRemaining,
        prStatus: newRemaining <= 0 ? 'FULLY_CONVERTED' : 'PARTIALLY_CONVERTED',
      });
    }

    const allConverted = request.lines.every((l) => {
      const upd = lineUpdates.find((u) => u.line.id === l.id);
      const finalQty = upd ? Number(l.prCreatedQty || 0) + upd.convertQty : Number(l.prCreatedQty || 0);
      return finalQty >= Number(l.requestedQuantity || 0);
    });

    await this.materialRequestRepo.update(request.id, {
      prId: pr.id,
      prNumber: pr.requisitionCode,
      convertedAt: new Date(),
      convertedBy: userId,
      status: allConverted ? 'FULLY_CONVERTED' : 'PARTIALLY_CONVERTED',
      updatedBy: userId,
    });

    return this.findMaterialRequestById(request.id);
  }

  // ==================== PROCUREMENT / ETA ====================

  async acknowledgeForProcurement(id: string, userId: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    if (!['PARTIALLY_CONVERTED', 'FULLY_CONVERTED'].includes(request.status)) {
      throw new BadRequestException('Request must be converted to PR before procurement acknowledgement');
    }
    request.procurementAcknowledgedBy = userId;
    request.procurementAcknowledgedAt = new Date();
    request.etaPending = true;
    return this.materialRequestRepo.save(request);
  }

  async updateEta(
    id: string,
    userId: string,
    dto: { expectedDeliveryDate?: string; supplierId?: string; supplierConfirmedDate?: string },
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    if (!['PARTIALLY_CONVERTED', 'FULLY_CONVERTED'].includes(request.status)) {
      throw new BadRequestException('Request must be converted before ETA update');
    }

    if (dto.expectedDeliveryDate) request.expectedDeliveryDate = dto.expectedDeliveryDate;
    if (dto.supplierId) request.supplierId = dto.supplierId;
    if (dto.supplierConfirmedDate) request.supplierConfirmedDate = dto.supplierConfirmedDate;

    const hasEta = Boolean(request.expectedDeliveryDate || request.supplierConfirmedDate);
    request.etaPending = !hasEta;

    request.updatedBy = userId;
    return this.materialRequestRepo.save(request);
  }

  async getRequestTimeline(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    const events: { action: string; user: string | null; date: Date | null; document: string; remarks?: string | null }[] = [];

    events.push({ action: 'Material Request Created', user: request.createdBy, date: request.createdAt, document: request.requestNumber });
    if (request.submittedAt) events.push({ action: 'Material Request Submitted', user: request.submittedBy, date: request.submittedAt, document: request.requestNumber });
    if (request.approvedAt) events.push({ action: 'Manager Approved', user: request.approvedBy, date: request.approvedAt, document: request.requestNumber });
    if (request.gmApprovedAt) events.push({ action: 'GM Approved', user: request.gmApprovedBy, date: request.gmApprovedAt, document: request.requestNumber });
    if (request.rejectedAt) events.push({ action: 'Rejected', user: request.rejectedBy, date: request.rejectedAt, document: request.requestNumber });
    if (request.cancelledAt) events.push({ action: 'Cancelled', user: request.cancelledBy, date: request.cancelledAt, document: request.requestNumber });
    if (request.convertedAt) events.push({ action: 'PR Created', user: request.convertedBy, date: request.convertedAt, document: request.prNumber || '' });
    if (request.procurementAcknowledgedAt) events.push({ action: 'Procurement Acknowledged', user: request.procurementAcknowledgedBy, date: request.procurementAcknowledgedAt, document: request.requestNumber });
    if (request.supplierConfirmedDate) events.push({ action: 'Supplier Confirmed', user: null, date: new Date(`${request.supplierConfirmedDate}T00:00:00Z`), document: request.requestNumber });
    if (request.expectedDeliveryDate) events.push({ action: 'ETA Confirmed', user: null, date: new Date(`${request.expectedDeliveryDate}T00:00:00Z`), document: request.requestNumber });
    if (request.actualDeliveryDate) events.push({ action: 'Material Received', user: null, date: new Date(`${request.actualDeliveryDate}T00:00:00Z`), document: request.requestNumber });

    return events.sort((a, b) => (a.date?.getTime() || 0) - (b.date?.getTime() || 0));
  }

  async getEtaInfo(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const request = await this.findMaterialRequestById(id, companyId, allowedDivisionIds);
    const now = new Date();

    const leadTimes: Record<string, number | null> = {
      approvalLeadTime: request.submittedAt && request.approvedAt
        ? Math.round((request.approvedAt.getTime() - request.submittedAt.getTime()) / (1000 * 60 * 60 * 24))
        : null,
      gmApprovalLeadTime: request.approvedAt && request.gmApprovedAt
        ? Math.round((request.gmApprovedAt.getTime() - request.approvedAt.getTime()) / (1000 * 60 * 60 * 24))
        : null,
      procurementLeadTime: request.gmApprovedAt && request.procurementAcknowledgedAt
        ? Math.round((request.procurementAcknowledgedAt.getTime() - request.gmApprovedAt.getTime()) / (1000 * 60 * 60 * 24))
        : null,
    };

    let supplierLeadTime: number | null = null;
    if (request.supplierConfirmedDate && request.expectedDeliveryDate) {
      supplierLeadTime = Math.round(
        (new Date(`${request.expectedDeliveryDate}T00:00:00Z`).getTime() - new Date(`${request.supplierConfirmedDate}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24),
      );
    }
    leadTimes.supplierLeadTime = supplierLeadTime;

    let receivingLeadTime: number | null = null;
    if (request.expectedDeliveryDate && request.actualDeliveryDate) {
      receivingLeadTime = Math.round(
        (new Date(`${request.actualDeliveryDate}T00:00:00Z`).getTime() - new Date(`${request.expectedDeliveryDate}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24),
      );
    }
    leadTimes.receivingLeadTime = receivingLeadTime;

    const totalStart = request.submittedAt?.getTime() ?? request.createdAt.getTime();
    const totalEnd = request.actualDeliveryDate
      ? new Date(`${request.actualDeliveryDate}T00:00:00Z`).getTime()
      : request.procurementAcknowledgedAt?.getTime() ?? now.getTime();
    leadTimes.totalProcurementLeadTime = Math.round((totalEnd - totalStart) / (1000 * 60 * 60 * 24));

    let etaStatus = 'ETA_PENDING';
    let remainingDays: number | null = null;
    let overdue = false;
    if (request.expectedDeliveryDate) {
      const etaDate = new Date(`${request.expectedDeliveryDate}T00:00:00Z`);
      etaDate.setHours(23, 59, 59, 999);
      if (request.actualDeliveryDate) {
        etaStatus = 'RECEIVED';
      } else if (now > etaDate) {
        etaStatus = 'OVERDUE';
        overdue = true;
      } else {
        etaStatus = 'PENDING';
        remainingDays = Math.ceil((etaDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
      }
    }

    return {
      requestId: request.id,
      requestNumber: request.requestNumber,
      status: request.status,
      requestedDate: request.requestDate,
      requiredDate: request.requiredDate,
      approvedDate: request.approvedAt,
      gmApprovedDate: request.gmApprovedAt,
      orderDate: request.convertedAt,
      supplierConfirmedDate: request.supplierConfirmedDate,
      expectedDeliveryDate: request.expectedDeliveryDate,
      actualDeliveryDate: request.actualDeliveryDate,
      prNumber: request.prNumber,
      prId: request.prId,
      poNumber: request.poNumber,
      supplierId: request.supplierId,
      etaStatus,
      etaPending: request.etaPending,
      remainingDays,
      overdue,
      leadTimes,
    };
  }

  // ==================== MATERIAL ISSUES ====================

  async getPartMachineHistory(
    companyId: string,
    machineId: string,
    itemId: string,
    asOfDate?: string,
    excludeIssueId?: string,
  ) {
    if (!machineId || !itemId || machineId === 'OTHER_GENERAL') {
      return { hasPreviousIssue: false };
    }

    const [machineRows, itemRows, convRows] = await Promise.all([
      this.storeRepo.manager.query(
        `SELECT id, machine_code, machine_name AS name, machine_number
         FROM machines
         WHERE id = $1
         LIMIT 1`,
        [machineId],
      ),
      this.storeRepo.manager.query(
        `SELECT i.id, i.item_code, i.name, u.code AS uom_code
         FROM items i
         LEFT JOIN uoms u ON u.id = i.base_uom_id
         WHERE i.id = $1
         LIMIT 1`,
        [itemId],
      ),
      this.storeRepo.manager.query(
        `SELECT uc.conversion_factor::numeric AS factor
         FROM uom_conversions uc
         INNER JOIN uoms u1 ON u1.id = uc.from_uom_id
         INNER JOIN uoms u2 ON u2.id = uc.to_uom_id
         WHERE UPPER(u1.code) IN ('GRS', 'GROSS')
           AND UPPER(u2.code) IN ('PCS', 'PC')
           AND COALESCE(uc.conversion_factor, 0) > 0
         LIMIT 1`,
      ),
    ]);

    const machine = machineRows[0];
    const item = itemRows[0];
    if (!machine || !item) {
      return { hasPreviousIssue: false };
    }

    const pcsPerGross = Number(convRows?.[0]?.factor || 144) || 144;
    const machineCode = String(machine.machine_code || '').trim();
    const machineNumber = String(machine.machine_number || '').trim();
    const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const buildTokenRegex = (code: string) =>
      code ? `(^|[^A-Za-z0-9])${escapeRegex(code)}([^A-Za-z0-9]|$)` : null;
    const machineCodeRegex = buildTokenRegex(machineCode);
    const machineNumberRegex =
      machineNumber && machineNumber.toUpperCase() !== machineCode.toUpperCase()
        ? buildTokenRegex(machineNumber)
        : null;

    const issueRows = await this.storeRepo.manager.query(
      `SELECT mi.id,
              mi.issue_number,
              mi.issue_date::date::text AS issue_date,
              mi.status,
              mi.reference_document,
              mi.purpose,
              mi.operator_name,
              mi.shift_incharge_name,
              mi.remarks AS issue_remarks,
              mil.quantity,
              mil.old_item_returned_qty,
              mil.old_item_return_condition,
              mil.old_returned_scrap_qty, mil.old_returned_holding_qty,
              mil.remarks AS line_remarks,
              COALESCE(u.code, $4, 'PCS') AS uom_code
       FROM material_issue_lines mil
       INNER JOIN material_issues mi ON mi.id = mil.issue_id
       LEFT JOIN uoms u ON u.id = mil.uom_id
       WHERE mil.item_id = $1
         AND mi.company_id = $2
         AND mi.deleted_at IS NULL
         AND COALESCE(UPPER(mi.status), '') = 'POSTED'
         AND ($5::uuid IS NULL OR mi.id <> $5::uuid)
         AND ($6::date IS NULL OR mi.issue_date::date <= $6::date)
         AND (
           ($3::text IS NOT NULL AND (
             COALESCE(mi.reference_document, '') ~* $3
             OR COALESCE(mi.remarks, '') ~* $3
           ))
           OR ($7::text IS NOT NULL AND (
             COALESCE(mi.reference_document, '') ~* $7
             OR COALESCE(mi.remarks, '') ~* $7
           ))
           OR EXISTS (
             SELECT 1
             FROM component_changes cc
             WHERE cc.store_issue_id = mi.id
               AND cc.machine_id = $8
               AND COALESCE(cc.is_active, true) = true
           )
         )
       ORDER BY mi.issue_date DESC, mi.created_at DESC`,
      [
        itemId,
        companyId,
        machineCodeRegex,
        item.uom_code || 'PCS',
        excludeIssueId || null,
        asOfDate || null,
        machineNumberRegex,
        machineId,
      ],
    );

    if (!issueRows.length) {
      return {
        hasPreviousIssue: false,
        machineId: machine.id,
        machineCode,
        machineName: machine.name,
        itemId: item.id,
        itemCode: item.item_code,
        itemName: item.name,
        totalIssuesToMachine: 0,
        pcsPerGross,
        history: [],
      };
    }

    const latest = issueRows[0];
    const lastIssueDate: string = latest.issue_date;
    const refDate = asOfDate ? new Date(asOfDate) : new Date();
    const prevDate = new Date(lastIssueDate);
    const diffMs = Math.max(0, refDate.getTime() - prevDate.getTime());
    const daysSinceLastIssue = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    // Sum good production qty, GRS/PCS equivalents, and weight (Kg) once per production entry
    const prodRows = await this.storeRepo.manager.query(
      `WITH per_entry AS (
         SELECT
           pe.id AS entry_id,
           COALESCE(pe.running_hours, 0)::numeric AS running_hours,
           CASE
             WHEN COALESCE(pe.actual_quantity, 0) > 0 THEN pe.actual_quantity::numeric
             ELSE COALESCE(pei_fallback.primary_qty, 0)::numeric
           END AS entry_qty,
           UPPER(COALESCE(u_hdr.code, pei_fallback.uom_code, 'PCS')) AS uom_code,
           COALESCE(NULLIF(it_hdr.weight_per_piece, 0), pei_fallback.w_piece, 0)::numeric AS w_piece,
           COALESCE(NULLIF(it_hdr.weight_per_meter, 0), pei_fallback.w_meter, 0)::numeric AS w_meter,
           COALESCE(NULLIF(it_hdr.pieces_per_kg, 0), pei_fallback.pcs_per_kg, 0)::numeric AS pcs_per_kg,
           COALESCE(uc_to_pcs.conversion_factor, 0)::numeric AS factor_to_pcs
         FROM production_entries pe
         LEFT JOIN LATERAL (
           SELECT
             COALESCE(pei.actual_quantity, 0)::numeric AS primary_qty,
             u_line.code AS uom_code,
             COALESCE(it_line.weight_per_piece, 0)::numeric AS w_piece,
             COALESCE(it_line.weight_per_meter, 0)::numeric AS w_meter,
             COALESCE(it_line.pieces_per_kg, 0)::numeric AS pcs_per_kg
           FROM production_entry_items pei
           LEFT JOIN items it_line ON it_line.id = pei.item_id
           LEFT JOIN uoms u_line ON u_line.id = pei.uom_id
           WHERE pei.production_entry_id = pe.id
             AND pei.deleted_at IS NULL
             AND COALESCE(pei.is_active, true) = true
           ORDER BY pei.created_at ASC
           LIMIT 1
         ) pei_fallback ON true
         LEFT JOIN items it_hdr ON it_hdr.id = pe.item_id
         LEFT JOIN uoms u_hdr ON u_hdr.id = pe.uom_id
         LEFT JOIN LATERAL (
           SELECT id FROM uoms WHERE UPPER(code) = 'PCS' LIMIT 1
         ) u_pcs ON true
         LEFT JOIN uom_conversions uc_to_pcs
           ON uc_to_pcs.from_uom_id = COALESCE(pe.uom_id, it_hdr.base_uom_id)
          AND uc_to_pcs.to_uom_id = u_pcs.id
         WHERE pe.company_id = $1
           AND pe.deleted_at IS NULL
           AND COALESCE(pe.is_active, true) = true
           AND (pe.machine_id = $2 OR UPPER(COALESCE(pe.machine_no, '')) = UPPER($3))
           AND pe.entry_date::date >= $4::date
           AND ($5::date IS NULL OR pe.entry_date::date <= $5::date)
       )
       SELECT
         COUNT(*)::int AS entry_count,
         COALESCE(SUM(running_hours), 0)::numeric AS total_running_hours,
         COALESCE(SUM(entry_qty), 0)::numeric AS total_qty,
         MAX(uom_code) AS primary_uom,
         COALESCE(SUM(
           CASE
             WHEN uom_code IN ('PCS', 'PC', 'NOS', 'UNIT', 'UNITS') THEN entry_qty
             WHEN uom_code IN ('GRS', 'GROSS') THEN entry_qty * $6::numeric
             WHEN factor_to_pcs > 0 THEN entry_qty * factor_to_pcs
             ELSE 0
           END
         ), 0)::numeric AS total_pcs_qty,
         COALESCE(SUM(
           CASE
             WHEN uom_code IN ('KG', 'KGS') THEN entry_qty
             WHEN w_piece > 0 THEN entry_qty * w_piece
             WHEN pcs_per_kg > 0 THEN entry_qty / pcs_per_kg
             WHEN w_meter > 0 THEN entry_qty * w_meter
             ELSE 0
           END
         ), 0)::numeric AS total_weight_kg
       FROM per_entry`,
      [companyId, machineId, machineCode, lastIssueDate, asOfDate || null, pcsPerGross],
    );

    const prod = prodRows[0] || {};
    const totalQty = Number(prod.total_qty || 0);
    const primaryUom = String(prod.primary_uom || 'PCS').toUpperCase();
    const rawPcsQty = Number(prod.total_pcs_qty || 0);
    const totalPcsQty =
      rawPcsQty > 0
        ? rawPcsQty
        : ['GRS', 'GROSS'].includes(primaryUom)
        ? totalQty * pcsPerGross
        : ['PCS', 'PC', 'NOS', 'UNIT', 'UNITS'].includes(primaryUom)
        ? totalQty
        : 0;
    const totalGrossQty =
      totalPcsQty > 0 && pcsPerGross > 0
        ? Number((totalPcsQty / pcsPerGross).toFixed(2))
        : null;

    return {
      hasPreviousIssue: true,
      machineId: machine.id,
      machineCode,
      machineName: machine.name,
      itemId: item.id,
      itemCode: item.item_code,
      itemName: item.name,
      lastIssueId: latest.id,
      lastIssueVoucherNo: latest.issue_number,
      lastIssueDate,
      lastIssueQty: Number(latest.quantity || 0),
      lastIssueUom: latest.uom_code || item.uom_code || 'PCS',
      lastOperatorName: latest.operator_name || null,
      lastShiftInchargeName: latest.shift_incharge_name || null,
      daysSinceLastIssue,
      totalIssuesToMachine: issueRows.length,
      pcsPerGross,
      productionSinceLastIssue: {
        entryCount: Number(prod.entry_count || 0),
        totalQty,
        uomCode: primaryUom,
        totalPcsQty: Math.round(totalPcsQty),
        totalGrossQty,
        totalWeightKg: Number(Number(prod.total_weight_kg || 0).toFixed(2)),
        runningHours: Number(Number(prod.total_running_hours || 0).toFixed(2)),
      },
      history: issueRows.map((row: any) => ({
        id: row.id,
        issueNumber: row.issue_number,
        issueDate: row.issue_date,
        status: row.status,
        quantity: Number(row.quantity || 0),
        uomCode: row.uom_code || item.uom_code || 'PCS',
        operatorName: row.operator_name || null,
        shiftInchargeName: row.shift_incharge_name || null,
        referenceDocument: row.reference_document || null,
        purpose: row.purpose || null,
        ...readIssueReturns(row),
        remarks: row.line_remarks || row.issue_remarks || null,
      })),
    };
  }

  async getIssuePersonnelSuggestions(
    companyId: string,
    departmentId?: string,
    machineId?: string,
  ) {
    try {
      const [opRows, supRows, userRows] = await Promise.all([
        this.storeRepo.manager.query(
          `SELECT DISTINCT TRIM(operator_name) AS name
           FROM production_entries
           WHERE company_id = $1
             AND deleted_at IS NULL
             AND operator_name IS NOT NULL
             AND TRIM(operator_name) <> ''
             AND ($2::uuid IS NULL OR department_id = $2::uuid)
             AND ($3::uuid IS NULL OR machine_id = $3::uuid)
           ORDER BY name ASC
           LIMIT 100`,
          [companyId, departmentId || null, machineId && machineId !== 'OTHER_GENERAL' ? machineId : null],
        ),
        this.storeRepo.manager.query(
          `SELECT DISTINCT TRIM(supervisor_name) AS name
           FROM production_entries
           WHERE company_id = $1
             AND deleted_at IS NULL
             AND supervisor_name IS NOT NULL
             AND TRIM(supervisor_name) <> ''
             AND ($2::uuid IS NULL OR department_id = $2::uuid)
           ORDER BY name ASC
           LIMIT 100`,
          [companyId, departmentId || null],
        ),
        this.storeRepo.manager.query(
          `SELECT DISTINCT COALESCE(NULLIF(TRIM(CONCAT(COALESCE(first_name, ''), ' ', COALESCE(last_name, ''))), ''), display_name, username) AS name
           FROM erp_users
           WHERE is_active = true
           ORDER BY name ASC
           LIMIT 100`,
        ),
      ]);

      const operators = Array.from(
        new Set([
          ...opRows.map((r: any) => r.name).filter(Boolean),
          ...userRows.map((r: any) => r.name).filter(Boolean),
        ]),
      );
      const shiftIncharges = Array.from(
        new Set([
          ...supRows.map((r: any) => r.name).filter(Boolean),
          ...userRows.map((r: any) => r.name).filter(Boolean),
        ]),
      );

      return { operators, shiftIncharges };
    } catch {
      return { operators: [], shiftIncharges: [] };
    }
  }

  async findAllMaterialIssues(
    companyId: string,
    query?: {
      status?: string;
      storeId?: string;
      dateFrom?: string;
      dateTo?: string;
      issueDateFrom?: string;
      issueDateTo?: string;
      search?: string;
      limit?: number | string;
      page?: number | string;
      allDates?: boolean | string;
    },
    allowedDivisionIds?: DivisionAccess,
  ) {
    const qb = this.materialIssueRepo.createQueryBuilder('mi')
      .where('mi.company_id = :companyId', { companyId });

    if (query?.status) {
      qb.andWhere('mi.status = :status', { status: query.status });
    }
    if (query?.storeId) {
      qb.andWhere('mi.store_id = :storeId', { storeId: query.storeId });
    }
    if (query?.dateFrom) {
      qb.andWhere('mi.created_at >= :dateFrom', { dateFrom: query.dateFrom });
    }
    if (query?.dateTo) {
      qb.andWhere('mi.created_at <= :dateTo', { dateTo: query.dateTo });
    }
    // Machine reports use the business date, including backdated issues.
    // Existing register filters above intentionally use creation time.
    if (query?.issueDateFrom) {
      qb.andWhere('mi.issue_date >= :issueDateFrom', { issueDateFrom: query.issueDateFrom });
    }
    if (query?.issueDateTo) {
      qb.andWhere('mi.issue_date <= :issueDateTo', { issueDateTo: query.issueDateTo });
    }
    if (query?.search?.trim()) {
      qb.andWhere('(mi.issue_number ILIKE :search OR mi.purpose ILIKE :search OR mi.remarks ILIKE :search)', {
        search: `%${query.search.trim()}%`,
      });
    }

    const hasExplicitRange = Boolean(
      query?.dateFrom || query?.dateTo || query?.issueDateFrom || query?.issueDateTo || query?.status || query?.search?.trim() ||
      query?.allDates === true || query?.allDates === 'true',
    );
    if (!hasExplicitRange) {
      const recentSince = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
      qb.andWhere("(mi.created_at >= :recentSince OR mi.status = 'DRAFT')", { recentSince });
    }
    // PROMPT #27 — issues move stock out of a store, so they are the most
    // sensitive store document of the three; scope is mandatory.
    applyDivisionScopeFilter(qb as any, 'mi.division_id', allowedDivisionIds);

    qb.loadRelationCountAndMap('mi.lineCount', 'mi.lines', 'lines')
      .orderBy('mi.created_at', 'DESC');
    if (query?.issueDateFrom || query?.issueDateTo) qb.addOrderBy('mi.id', 'DESC');

    const safeLimit = Math.min(Math.max(Number(query?.limit) || 200, 1), 500);
    if (typeof (qb as any).take === 'function') {
      (qb as any).take(safeLimit);
    }
    if (query?.page && typeof (qb as any).skip === 'function') {
      const safePage = Math.max(Number(query.page) || 1, 1);
      (qb as any).skip((safePage - 1) * safeLimit);
    }

    const issues = await qb.getMany();
    if (issues.length > 0) {
      await this.attachEnrichedIssueLines(issues);
    }
    return issues;
  }

  private extractLineLastIssuedSummary(row: any): string {
    const rawRemarks = String(row?.remarks || '').trim();
    const lastIdx = rawRemarks.indexOf('Last Issued:');
    if (lastIdx >= 0) {
      return rawRemarks.slice(lastIdx).trim();
    }
    if (rawRemarks.includes('First time issuing this part to this machine')) {
      return 'First time issuing this part to this machine';
    }
    if (row?.prev_issue_number && row?.prev_issue_date) {
      const dt = new Date(row.prev_issue_date);
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const dd = String(dt.getUTCDate()).padStart(2, '0');
      const dateFmt = Number.isNaN(dt.getTime())
        ? row.prev_issue_date
        : `${dd}-${months[dt.getUTCMonth()]}-${dt.getUTCFullYear()}`;
      return `Last Issued: ${dateFmt} (${row.prev_issue_number} · ${Number(row.prev_qty || 0).toLocaleString()} ${row.prev_uom_code || row.uom_code || 'PCS'})`;
    }
    return 'First time issuing this part to this machine';
  }

  // Optional machine history must not prevent a SIN from showing KG equivalents.
  // Only use IDs from the already scoped issue list or authorized detail record.
  private async loadBasicIssueLines(issueIds: string[]) {
    return this.storeRepo.manager.query(
      `SELECT mil.*, mil.id AS line_id, i.item_code, i.name AS item_name, i.item_type,
              i.grams_per_meter, i.weight_per_meter, COALESCE(u.code, bu.code) AS uom_code,
              bal.remaining_stock, bal.on_hand_stock
         FROM material_issue_lines mil
         JOIN material_issues mi ON mi.id = mil.issue_id
         LEFT JOIN stores s ON s.id = mi.store_id
         LEFT JOIN items i ON i.id = mil.item_id
         LEFT JOIN uoms u ON u.id = mil.uom_id
         LEFT JOIN uoms bu ON bu.id = i.base_uom_id
         LEFT JOIN LATERAL (
           SELECT COALESCE(SUM(ib.available), 0) AS remaining_stock,
                  COALESCE(SUM(ib.on_hand), 0) AS on_hand_stock
             FROM inventory_balances ib
            WHERE ib.company_id = mi.company_id AND ib.warehouse_id = s.warehouse_id
              AND ib.item_id = mil.item_id
         ) bal ON true
        WHERE mil.issue_id = ANY($1)
        ORDER BY mil.line_number, mil.created_at`,
      [issueIds],
    );
  }

  private async attachEnrichedIssueLines(issues: MaterialIssue[]): Promise<void> {
    const issueIds = issues.map((i) => i.id).filter(Boolean);
    if (issueIds.length === 0) return;

    try {
      const rows: Array<any> = await this.storeRepo.manager.query(
        `SELECT mil.id,
                mil.issue_id,
                mil.line_number,
                mil.item_id,
                mil.quantity,
                mil.unit_cost,
                mil.total_cost,
                mil.uom_id,
                mil.batch_id,
                mil.serial_number,
                mil.requires_old_item_return,
                mil.old_item_returned_qty,
                mil.old_item_return_condition,
                mil.old_returned_scrap_qty, mil.old_returned_holding_qty,
                mil.slot_label,
                mil.remarks,
                ${sinTrackingFields},
                i.item_code,
                i.name AS item_name,
                i.item_type,
                COALESCE(u.code, bu.code) AS uom_code,
                COALESCE(bal.available_stock, 0)::numeric AS remaining_stock,
                COALESCE(bal.on_hand_stock, 0)::numeric AS on_hand_stock,
                prev_iss.prev_issue_number,
                prev_iss.prev_issue_date,
                prev_iss.prev_qty,
                prev_iss.prev_uom_code
           FROM material_issue_lines mil
           INNER JOIN material_issues mi ON mi.id = mil.issue_id
           LEFT JOIN stores s ON s.id = mi.store_id
           LEFT JOIN items i ON i.id = mil.item_id
           LEFT JOIN item_categories ic ON ic.id = i.category_id
           LEFT JOIN item_types it ON it.id = i.item_type_id
           LEFT JOIN uoms u ON u.id = mil.uom_id
           LEFT JOIN uoms bu ON bu.id = i.base_uom_id
           LEFT JOIN LATERAL (
             SELECT COALESCE(SUM(ib.available), 0) AS available_stock,
                    COALESCE(SUM(ib.on_hand), 0) AS on_hand_stock
               FROM inventory_balances ib
              WHERE ib.company_id = mi.company_id
                AND ib.warehouse_id = s.warehouse_id
                AND ib.item_id = mil.item_id
           ) bal ON true
           LEFT JOIN LATERAL (
             SELECT mi_prev.issue_number AS prev_issue_number,
                    mi_prev.issue_date::date::text AS prev_issue_date,
                    mil_prev.quantity AS prev_qty,
                    COALESCE(u_prev.code, bu.code, 'PCS') AS prev_uom_code
               FROM material_issue_lines mil_prev
               INNER JOIN material_issues mi_prev ON mi_prev.id = mil_prev.issue_id
               LEFT JOIN uoms u_prev ON u_prev.id = mil_prev.uom_id
              WHERE mil_prev.item_id = mil.item_id
                AND mi_prev.company_id = mi.company_id
                AND mi_prev.deleted_at IS NULL
                AND COALESCE(UPPER(mi_prev.status), '') = 'POSTED'
                AND mi_prev.id <> mi.id
                AND (
                  mi_prev.issue_date::date < mi.issue_date::date
                  OR (mi_prev.issue_date::date = mi.issue_date::date AND mi_prev.created_at < mi.created_at)
                )
                AND (
                  COALESCE(mi.reference_document, '') NOT ILIKE 'Machine:%'
                  OR COALESCE(mi_prev.reference_document, '') = COALESCE(mi.reference_document, '')
                )
              ORDER BY mi_prev.issue_date DESC, mi_prev.created_at DESC
              LIMIT 1
           ) prev_iss ON true
          WHERE mil.issue_id = ANY($1)
          ORDER BY mil.line_number ASC, mil.created_at ASC`,
        [issueIds],
      ).catch(() => this.loadBasicIssueLines(issueIds));

      const byIssueId = new Map<string, any[]>();
      for (const r of rows || []) {
        const list = byIssueId.get(r.issue_id) ?? [];
        const toolTrackingEligible = sinTrackingEligible(r);
        list.push({
          id: r.id,
          issueId: r.issue_id,
          lineNumber: Number(r.line_number || 0),
          itemId: r.item_id,
          quantity: Number(r.quantity || 0),
          unitCost: r.unit_cost != null ? Number(r.unit_cost) : null,
          totalCost: r.total_cost != null ? Number(r.total_cost) : null,
          uomId: r.uom_id,
          batchId: r.batch_id,
          serialNumber: r.serial_number,
          requiresOldItemReturn: Boolean(r.requires_old_item_return),
          ...readIssueReturns(r),
          remarks: r.remarks,
          itemCode: r.item_code || '',
          itemName: r.item_name || '',
          itemType: r.item_type || '',
          uomCode: r.uom_code || '',
          ...sinConversionFields(r),
          categoryName: r?.category_name,
          itemTypeName: r?.item_type_name,
          remainingStock: Number(r.remaining_stock ?? 0),
          onHandStock: Number(r.on_hand_stock ?? 0),
          toolTrackingEligible,
          slotLabel: r.slot_label ?? null,
          lastIssuedSummary: toolTrackingEligible ? this.extractLineLastIssuedSummary(r) : '',
        });
        byIssueId.set(r.issue_id, list);
      }

      for (const issue of issues) {
        issue.lines = byIssueId.get(issue.id) ?? [];
      }
    } catch {
      // Fallback gracefully if line enrichment fails
    }
  }

  async findMaterialIssueById(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const issue = await this.materialIssueRepo.findOne({
      where: { id },
      relations: ['lines'],
      order: { lines: { lineNumber: 'ASC' } },
    });
    if (!issue) throw new NotFoundException(`Material issue ${id} not found`);
    this.assertCompanyOwned(issue, companyId, 'Material issue');
    this.assertDivisionOwned(issue, allowedDivisionIds);

    // Enrich line items with itemCode, itemName, uomCode, remainingStock, and lastIssuedSummary for Print/PDF, WhatsApp & Edit modals
    if (issue.lines && issue.lines.length > 0) {
      try {
        const lineDetails = await this.storeRepo.manager.query(
          `SELECT mil.id AS line_id,
                  mil.remarks,
                  ${sinTrackingFields},
                  i.item_code,
                  i.name AS item_name,
                  i.item_type,
                  COALESCE(u.code, bu.code) AS uom_code,
                  COALESCE(bal.available_stock, 0)::numeric AS remaining_stock,
                  COALESCE(bal.on_hand_stock, 0)::numeric AS on_hand_stock,
                  prev_iss.prev_issue_number,
                  prev_iss.prev_issue_date,
                  prev_iss.prev_qty,
                  prev_iss.prev_uom_code
           FROM material_issue_lines mil
           INNER JOIN material_issues mi ON mi.id = mil.issue_id
           LEFT JOIN stores s ON s.id = mi.store_id
           LEFT JOIN items i ON i.id = mil.item_id
           LEFT JOIN item_categories ic ON ic.id = i.category_id
           LEFT JOIN item_types it ON it.id = i.item_type_id
           LEFT JOIN uoms u ON u.id = mil.uom_id
           LEFT JOIN uoms bu ON bu.id = i.base_uom_id
           LEFT JOIN LATERAL (
             SELECT COALESCE(SUM(ib.available), 0) AS available_stock,
                    COALESCE(SUM(ib.on_hand), 0) AS on_hand_stock
               FROM inventory_balances ib
              WHERE ib.company_id = mi.company_id
                AND ib.warehouse_id = s.warehouse_id
                AND ib.item_id = mil.item_id
           ) bal ON true
           LEFT JOIN LATERAL (
             SELECT mi_prev.issue_number AS prev_issue_number,
                    mi_prev.issue_date::date::text AS prev_issue_date,
                    mil_prev.quantity AS prev_qty,
                    COALESCE(u_prev.code, bu.code, 'PCS') AS prev_uom_code
               FROM material_issue_lines mil_prev
               INNER JOIN material_issues mi_prev ON mi_prev.id = mil_prev.issue_id
               LEFT JOIN uoms u_prev ON u_prev.id = mil_prev.uom_id
              WHERE mil_prev.item_id = mil.item_id
                AND mi_prev.company_id = mi.company_id
                AND mi_prev.deleted_at IS NULL
                AND COALESCE(UPPER(mi_prev.status), '') = 'POSTED'
                AND mi_prev.id <> mi.id
                AND (
                  mi_prev.issue_date::date < mi.issue_date::date
                  OR (mi_prev.issue_date::date = mi.issue_date::date AND mi_prev.created_at < mi.created_at)
                )
                AND (
                  COALESCE(mi.reference_document, '') NOT ILIKE 'Machine:%'
                  OR COALESCE(mi_prev.reference_document, '') = COALESCE(mi.reference_document, '')
                )
              ORDER BY mi_prev.issue_date DESC, mi_prev.created_at DESC
              LIMIT 1
           ) prev_iss ON true
           WHERE mil.issue_id = $1`,
          [issue.id],
        ).catch(() => this.loadBasicIssueLines([issue.id]));
        const detailByLineId = new Map<string, any>(
          lineDetails.map((d: any) => [d.line_id, d]),
        );
        issue.lines = issue.lines.map((l: any) => {
          const d = detailByLineId.get(l.id);
          const toolTrackingEligible = sinTrackingEligible(d);
          return {
            ...l,
            itemCode: d?.item_code || l.itemCode || '',
            itemName: d?.item_name || l.itemName || '',
            itemType: d?.item_type || l.itemType || '',
            uomCode: d?.uom_code || l.uomCode || '',
            ...sinConversionFields(d),
            categoryName: d?.category_name,
            itemTypeName: d?.item_type_name,
            remainingStock: d?.remaining_stock != null ? Number(d.remaining_stock) : 0,
            onHandStock: d?.on_hand_stock != null ? Number(d.on_hand_stock) : 0,
            toolTrackingEligible,
            ...sinReturns(l),
            lastIssuedSummary: toolTrackingEligible ? this.extractLineLastIssuedSummary(d) : '',
          };
        });
      } catch {
        // Keep the response shape without inventing a conversion when both reads fail.
        issue.lines = issue.lines.map(line => ({ ...line, ...sinConversionFields() }));
      }
    }

    return issue;
  }

  async createMaterialIssue(dto: CreateMaterialIssueDto, userId: string, ctx?: StoreActorContext) {
    const returns = dto.lines?.map(issueReturnFields);
    await this.assertStoreItems(this.materialIssueRepo.manager, (dto.lines || []).map((l) => l.itemId));
    if (dto.requestId) {
      // M3: block a regular user early; an Administrator's override is decided at posting.
      await this.enforceQuantityLimits(
        await this.requestIssueViolations(this.materialIssueRepo.manager, dto.requestId, (dto.lines || []) as any),
        ctx ?? { isAdmin: false },
        null,
      );
    }
    const generatedSin = `SIN-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
    const issue = this.materialIssueRepo.create({
      ...dto,
      issuedThrough: dto.issuedThrough ?? 'PRODUCTION_DIRECT',
      issueNumber: dto.issueNumber?.trim() || generatedSin,
      issuedBy: userId || null,
      lines: undefined,
      createdBy: userId,
    });
    const saved = await this.materialIssueRepo.save(issue);

    if (dto.lines && dto.lines.length > 0) {
      for (let i = 0; i < dto.lines.length; i++) {
        const line = this.materialIssueLineRepo.create({
          issueId: saved.id,
          lineNumber: i + 1,
          itemId: dto.lines[i].itemId,
          quantity: dto.lines[i].quantity,
          uomId: dto.lines[i].uomId,
          batchId: dto.lines[i].batchId || null,
          serialNumber: dto.lines[i].serialNumber || null,
          bin: dto.lines[i].bin || null,
          rack: dto.lines[i].rack || null,
          requiresOldItemReturn: Boolean(dto.lines[i].requiresOldItemReturn),
          ...returns[i],
          remarks: dto.lines[i].remarks || null,
          machineId: dto.lines[i].machineId || null,
          slotLabel: dto.lines[i].slotLabel?.trim() || null,
        });
        await this.materialIssueLineRepo.save(line);
      }
    }

    return this.findMaterialIssueById(saved.id);
  }

  async updateMaterialIssue(
    id: string,
    payload: CreateMaterialIssueDto['lines'] | Partial<CreateMaterialIssueDto>,
    userId: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    ctx?: StoreActorContext,
    reasonInput?: string | null,
  ) {
    const issue = await this.findMaterialIssueById(id, companyId, allowedDivisionIds);
    if (issue.status === 'CANCELLED') {
      throw new BadRequestException('Cancelled Store Issue Notes cannot be edited');
    }
    if (!['DRAFT', 'POSTED'].includes(issue.status)) {
      throw new BadRequestException(`Store Issue Note with status ${issue.status} cannot be edited`);
    }
    // C3: a POSTED note has moved stock and GL - only an Administrator may change it, with a reason.
    let editReason = '';
    if (issue.status === 'POSTED') {
      this.assertStoreAdmin(
        ctx,
        'This Store Issue Note is posted. Only an Administrator can edit it; ask an Administrator or raise a Material Return.',
      );
      editReason = this.requireReason(reasonInput);
    }

    const lines = Array.isArray(payload) ? payload : payload.lines;
    const returns = lines?.map(issueReturnFields) ?? [];
    if (lines && lines.length > 0) {
      await this.assertStoreItems(this.materialIssueRepo.manager, lines.map((l) => l.itemId));
    }
    const headerUpdates: Partial<MaterialIssue> = { updatedBy: userId };

    if (!Array.isArray(payload)) {
      if (payload.issueDate !== undefined) headerUpdates.issueDate = payload.issueDate;
      if (payload.storeId !== undefined) headerUpdates.storeId = payload.storeId;
      if (payload.divisionId !== undefined) headerUpdates.divisionId = payload.divisionId || null;
      if (payload.sectionId !== undefined) headerUpdates.sectionId = payload.sectionId || null;
      if (payload.departmentId !== undefined) headerUpdates.departmentId = payload.departmentId || null;
      if (payload.issuedThrough != null) headerUpdates.issuedThrough = payload.issuedThrough;
      if (payload.issuedToDepartmentId !== undefined) headerUpdates.issuedToDepartmentId = payload.issuedToDepartmentId || null;
      if (payload.purpose !== undefined) headerUpdates.purpose = payload.purpose || null;
      if (payload.referenceDocument !== undefined) headerUpdates.referenceDocument = payload.referenceDocument || null;
      if (payload.remarks !== undefined) headerUpdates.remarks = payload.remarks || null;
      if (payload.operatorName !== undefined) headerUpdates.operatorName = payload.operatorName || null;
      if (payload.shiftInchargeName !== undefined) headerUpdates.shiftInchargeName = payload.shiftInchargeName || null;
      if (payload.issuedByName !== undefined) headerUpdates.issuedByName = payload.issuedByName || null;
    }

    if (issue.status === 'DRAFT') {
      if (lines && lines.length > 0) {
        await this.materialIssueLineRepo.delete({ issueId: id });
        for (let i = 0; i < lines.length; i++) {
          const line = this.materialIssueLineRepo.create({
            issueId: id,
            lineNumber: i + 1,
            itemId: lines[i].itemId,
            quantity: lines[i].quantity,
            uomId: lines[i].uomId,
            batchId: lines[i].batchId || null,
            serialNumber: lines[i].serialNumber || null,
            bin: lines[i].bin || null,
            rack: lines[i].rack || null,
            requiresOldItemReturn: Boolean(lines[i].requiresOldItemReturn),
            ...returns[i],
            remarks: lines[i].remarks || null,
            machineId: lines[i].machineId || null,
            slotLabel: lines[i].slotLabel?.trim() || null,
          });
          await this.materialIssueLineRepo.save(line);
        }
      }

      await this.materialIssueRepo.update(id, headerUpdates);
    } else {
      // POSTED SIN edit: atomically reverse old stock deductions & re-post updated quantities
      const oldStoreId = issue.storeId;
      const targetStoreId = headerUpdates.storeId || oldStoreId;
      const oldStore = oldStoreId ? await this.storeRepo.findOne({ where: { id: oldStoreId } }) : null;
      const targetStore = targetStoreId ? await this.storeRepo.findOne({ where: { id: targetStoreId } }) : null;
      if (!oldStore?.warehouseId || !targetStore?.warehouseId) {
        throw new BadRequestException('Source store has no linked warehouse; cannot reconcile inventory for posted SIN edit');
      }

      const needsStockReconciliation = Boolean(
        (lines && lines.length > 0) || (headerUpdates.storeId && headerUpdates.storeId !== oldStoreId),
      );

      await this.materialIssueRepo.manager.transaction(async (manager) => {
        const repo = manager.getRepository(MaterialIssue);
        const lineRepo = manager.getRepository(MaterialIssueLine);
        const locked = await repo
          .createQueryBuilder('mi')
          .setLock('pessimistic_write')
          .where('mi.id = :id', { id })
          .getOne();
        if (!locked) throw new NotFoundException(`Material issue ${id} not found`);
        if (locked.status !== 'POSTED') {
          throw new BadRequestException('Store Issue Note status changed concurrently; please refresh and retry');
        }

        const oldLines = await lineRepo.find({
          where: { issueId: locked.id },
          order: { lineNumber: 'ASC' },
        });

        if (needsStockReconciliation) {
          // 1. Reverse every previous movement of this note exactly (quantity and value),
          //    plus the scrap-drum and material-request side effects.
          await this.reverseDocumentStock(manager, {
            companyId: locked.companyId,
            referenceType: 'MATERIAL_ISSUE',
            documentId: locked.id,
            documentNumber: locked.issueNumber,
            userId,
            note: `Reversal for edit of Store Issue Note ${locked.issueNumber}: ${editReason}`,
            transactionDate: documentTransactionDate(locked.issueDate),
            divisionId: locked.divisionId,
            sectionId: locked.sectionId,
            departmentId: locked.departmentId || locked.issuedToDepartmentId,
          });
          await this.reverseIssueScrapPool(manager, locked.companyId, oldStore.warehouseId!, oldLines);
          await this.reverseRequestIssuedQuantity(manager, locked.requestId, oldLines);

          // 2. Replace line items if provided
          let activeLines: MaterialIssueLine[] = oldLines;
          if (lines && lines.length > 0) {
            await lineRepo.delete({ issueId: locked.id });
            activeLines = [];
            for (let i = 0; i < lines.length; i++) {
              const createdLine = lineRepo.create({
                issueId: locked.id,
                lineNumber: i + 1,
                itemId: lines[i].itemId,
                quantity: lines[i].quantity,
                uomId: lines[i].uomId,
                batchId: lines[i].batchId || null,
                serialNumber: lines[i].serialNumber || null,
                bin: lines[i].bin || null,
                rack: lines[i].rack || null,
                requiresOldItemReturn: Boolean(lines[i].requiresOldItemReturn),
                ...returns[i],
                remarks: lines[i].remarks || null,
                machineId: lines[i].machineId || null,
                slotLabel: lines[i].slotLabel?.trim() || null,
              });
              const savedLine = await lineRepo.save(createdLine);
              activeLines.push(savedLine);
            }
          }

          // 3. Validate stock & re-post updated deductions
          const policy = await manager.getRepository(InventoryPolicy).findOne({
            where: { companyId: locked.companyId },
          });
          const allowNegative = Boolean(policy?.allowNegativeStock);

          for (const line of activeLines) {
            const qty = Number(line.quantity || 0);
            if (qty <= 0) continue;

            const { postQty, postUomId, itemName } = await this.convertToBaseUom(
              manager,
              line.itemId,
              line.uomId,
              qty,
            );

            const balRows = await manager
              .getRepository(InventoryBalance)
              .createQueryBuilder('ib')
              .setLock('pessimistic_write')
              .where('ib.company_id = :companyId AND ib.item_id = :itemId AND ib.warehouse_id = :warehouseId', {
                companyId: locked.companyId,
                itemId: line.itemId,
                warehouseId: targetStore.warehouseId!,
              })
              .getMany();

            const availableBaseQty = balRows.reduce((sum, r) => sum + Number(r.available || 0), 0);
            if (!allowNegative && availableBaseQty < postQty) {
              throw new BadRequestException(
                `Insufficient stock for ${itemName}: available ${availableBaseQty}, requested ${postQty}`,
              );
            }

            const baseUnitCost = await this.resolveStoreUnitCost(
              manager,
              locked.companyId,
              line.itemId,
              targetStore.warehouseId!,
              balRows,
            );
            const lineUnitCost =
              baseUnitCost > 0 && qty > 0
                ? Number(((baseUnitCost * postQty) / qty).toFixed(4))
                : 0;
            const lineTotalCost =
              lineUnitCost > 0 ? Number((qty * lineUnitCost).toFixed(4)) : null;

            if (lineUnitCost > 0) {
              await lineRepo.update(line.id, {
                unitCost: lineUnitCost,
                totalCost: lineTotalCost,
              });
              line.unitCost = lineUnitCost;
              line.totalCost = lineTotalCost;
            }

            await this.stockLedgerService.create(
              {
                companyId: locked.companyId,
                transactionType: 'MATERIAL_ISSUE',
                transactionDate: documentTransactionDate(headerUpdates.issueDate ?? locked.issueDate),
                itemId: line.itemId,
                warehouseId: targetStore.warehouseId!,
                batchId: line.batchId || undefined,
                quantity: postQty,
                unitCost: baseUnitCost > 0 ? baseUnitCost : null,
                totalCost: baseUnitCost > 0 ? Number((postQty * baseUnitCost).toFixed(4)) : null,
                uomId: postUomId,
                direction: 'OUT',
                referenceType: 'MATERIAL_ISSUE',
                referenceId: locked.id,
                referenceNumber: locked.issueNumber,
                notes: `Store Issue Note ${locked.issueNumber} (updated)`,
                createdBy: userId,
                divisionId: headerUpdates.divisionId !== undefined ? headerUpdates.divisionId : locked.divisionId,
                sectionId: headerUpdates.sectionId !== undefined ? headerUpdates.sectionId : locked.sectionId,
                departmentId:
                  headerUpdates.departmentId ||
                  headerUpdates.issuedToDepartmentId ||
                  locked.departmentId ||
                  locked.issuedToDepartmentId,
              },
              manager,
            );

            await this.inventoryBalanceService.updateBalance(
              locked.companyId,
              line.itemId,
              targetStore.warehouseId!,
              null,
              line.batchId,
              postUomId,
              postQty,
              'OUT',
              manager,
            );

            await this.postOldItemReturn(manager, line, {
              companyId: locked.companyId,
              warehouseId: targetStore.warehouseId!,
              baseUnitCost,
              issueId: locked.id,
              issueNumber: locked.issueNumber,
              transactionDate: documentTransactionDate(headerUpdates.issueDate ?? locked.issueDate),
              userId,
              divisionId: headerUpdates.divisionId !== undefined ? headerUpdates.divisionId : locked.divisionId,
              sectionId: headerUpdates.sectionId !== undefined ? headerUpdates.sectionId : locked.sectionId,
              departmentId:
                headerUpdates.departmentId ||
                headerUpdates.issuedToDepartmentId ||
                locked.departmentId ||
                locked.issuedToDepartmentId,
            });
          }

          if (locked.requestId) {
            await this.updateRequestIssuedQuantity(locked.requestId, activeLines, manager);
          }

          // H2: the replaced lines' tool runs are voided (previous runs re-opened)
          // and the new lines start their runs, all in this transaction - but only
          // while this note's runs are still the current ones. Once a later note
          // has replaced them, re-syncing would close that later note's run, so
          // the recorded tool history is kept as it is.
          const ownRuns = lines && lines.length > 0
            ? await manager.getRepository(ComponentChange).find({
                where: { companyId: locked.companyId, storeIssueId: locked.id, isActive: true } as any,
              })
            : [];
          const replacedByLaterNote = (ownRuns || []).some((r) => r.closedAt != null);
          if (replacedByLaterNote) {
            this.logger.warn(
              `Store Issue Note ${locked.issueNumber} edited after a later note replaced its machine tool runs; tool history kept unchanged.`,
            );
          }
          if (lines && lines.length > 0 && !replacedByLaterNote) {
            await this.voidToolRunsForIssue(manager, locked.companyId, locked.id, locked.issueNumber, editReason, 'edited');
            await this.syncIssueToolRuns(
              manager,
              {
                ...locked,
                issueDate: headerUpdates.issueDate ?? locked.issueDate,
                referenceDocument:
                  headerUpdates.referenceDocument !== undefined ? headerUpdates.referenceDocument : locked.referenceDocument,
              } as MaterialIssue,
              activeLines,
              userId,
            );
          }
        }

        await repo.update(locked.id, headerUpdates);

        // C1: re-book the GL to the edited value (posts only the difference).
        await this.syncStoreDocumentGl(
          manager,
          'ISSUE',
          {
            id: locked.id,
            companyId: locked.companyId,
            number: locked.issueNumber,
            date: headerUpdates.issueDate ?? locked.issueDate,
            divisionId: headerUpdates.divisionId !== undefined ? headerUpdates.divisionId : locked.divisionId,
            departmentId:
              headerUpdates.departmentId || headerUpdates.issuedToDepartmentId || locked.departmentId || locked.issuedToDepartmentId,
            warehouseId: targetStore.warehouseId,
          },
          userId,
          editReason,
        );
        await this.auditStore(manager, ctx, {
          action: 'ADMIN_OVERRIDE_EDIT',
          targetType: 'STORE_ISSUE_NOTE',
          targetId: locked.id,
          targetName: locked.issueNumber,
          previousStatus: 'POSTED',
          details: `Administrator edited posted Store Issue Note ${locked.issueNumber}${
            needsStockReconciliation ? '; stock and GL consumption re-posted for the new lines' : ' (header details only)'
          }.`,
          reason: editReason,
        });
      });
    }

    if (this.toolLifecycleService) {
      try {
        await this.toolLifecycleService.recalculateLinkedToolRuns({
          companyId: issue.companyId,
          storeIssueId: id,
        });
      } catch (err: any) {
        this.logger.warn(
          `Tool run recalculation skipped after issue ${id} update: ${err?.message || err}`,
        );
      }
    }
    return this.findMaterialIssueById(id);
  }

  /** Factor that converts 1 `fromUomId` into `toUomId` (direct, or the inverse of the reverse conversion). */
  private async uomFactor(manager: EntityManager, fromUomId: string, toUomId: string): Promise<number | null> {
    if (!fromUomId || !toUomId || fromUomId === toUomId) return 1;
    const convRepo = manager.getRepository(UomConversion);
    const direct = await convRepo.findOne({ where: { fromUomId, toUomId } });
    if (direct && Number(direct.conversionFactor) > 0) return Number(direct.conversionFactor);
    const reverse = await convRepo.findOne({ where: { fromUomId: toUomId, toUomId: fromUomId } });
    if (reverse && Number(reverse.conversionFactor) > 0) return 1 / Number(reverse.conversionFactor);
    return null;
  }

  private async uomCodes(manager: EntityManager, ids: string[]): Promise<Map<string, string>> {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    if (unique.length === 0 || typeof manager.query !== 'function') return new Map();
    const rows: Array<{ id: string; code: string | null }> = await manager.query(
      `SELECT id, code FROM uoms WHERE id = ANY($1::uuid[])`,
      [unique],
    );
    return new Map((rows || []).map((r) => [r.id, r.code || r.id]));
  }

  /**
   * H5: quantity in the item's base UOM. A missing conversion factor is a
   * hard error - posting the raw, un-converted quantity would corrupt stock.
   */
  private async convertToBaseUom(
    manager: EntityManager,
    itemId: string,
    uomId: string,
    quantity: number,
  ): Promise<{ postQty: number; postUomId: string; itemName: string }> {
    const item = await manager.getRepository(Item).findOne({ where: { id: itemId } });
    if (!item) {
      throw new BadRequestException(`Item ${itemId} was not found in the Item Master.`);
    }
    const itemName = item.name || item.itemCode || itemId;
    const baseUomId = item.baseUomId || uomId;
    if (!uomId || uomId === baseUomId) {
      return { postQty: quantity, postUomId: baseUomId, itemName };
    }
    const factor = await this.uomFactor(manager, uomId, baseUomId);
    if (factor === null) {
      const codes = await this.uomCodes(manager, [uomId, baseUomId]);
      throw new BadRequestException(
        `No unit conversion from ${codes.get(uomId) || 'the selected unit'} to ${codes.get(baseUomId) || 'the base unit'} ` +
          `is defined for ${item.itemCode ? `${item.itemCode} - ` : ''}${itemName}. ` +
          'Add the conversion in Units of Measure settings, or use the base unit, before saving.',
      );
    }
    return { postQty: Number((quantity * factor).toFixed(6)), postUomId: baseUomId, itemName };
  }

  /** H5: convert `quantity` of an item between two UOMs through its base UOM. */
  private async convertBetweenUoms(
    manager: EntityManager,
    itemId: string,
    fromUomId: string,
    toUomId: string,
    quantity: number,
  ): Promise<number> {
    if (!fromUomId || !toUomId || fromUomId === toUomId) return quantity;
    const { postQty: baseQty, postUomId: baseUomId } = await this.convertToBaseUom(manager, itemId, fromUomId, quantity);
    if (toUomId === baseUomId) return baseQty;
    const toBase = await this.uomFactor(manager, toUomId, baseUomId);
    if (toBase === null || !(toBase > 0)) {
      const codes = await this.uomCodes(manager, [toUomId, baseUomId]);
      throw new BadRequestException(
        `No unit conversion from ${codes.get(toUomId) || 'the request unit'} to ${codes.get(baseUomId) || 'the base unit'} is defined for this item. ` +
          'Add the conversion in Units of Measure settings before posting.',
      );
    }
    return Number((baseQty / toBase).toFixed(6));
  }

  /**
   * H4: valuation cost per base unit for a Store movement:
   * warehouse weighted average -> weighted average of costed ledger receipts
   * -> Item Master cost / last purchase price. Returns 0 only when the item
   * has no cost anywhere.
   */
  private async resolveStoreUnitCost(
    manager: EntityManager,
    companyId: string,
    itemId: string,
    warehouseId: string,
    balRows?: InventoryBalance[],
  ): Promise<number> {
    const balCostRow = (balRows || []).find((r) => Number(r.averageCost || r.unitCost || 0) > 0);
    const fromBalance = Number(balCostRow?.averageCost || balCostRow?.unitCost || 0);
    if (fromBalance > 0) return fromBalance;

    if (typeof manager.query === 'function') {
      const rows: Array<{ avg_cost: string | number | null }> = await manager.query(
        `SELECT SUM(total_cost) / NULLIF(SUM(quantity), 0) AS avg_cost
           FROM stock_ledger
          WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3
            AND direction = 'IN' AND COALESCE(unit_cost, 0) > 0 AND total_cost IS NOT NULL`,
        [companyId, itemId, warehouseId],
      );
      const fromLedger = Number(rows?.[0]?.avg_cost || 0);
      if (fromLedger > 0) return Number(fromLedger.toFixed(4));
    }

    const effective = Number(
      (await this.inventoryBalanceService.getEffectiveUnitCost?.(companyId, itemId, warehouseId, manager)) || 0,
    );
    if (effective > 0) return effective;

    const item = await manager.getRepository(Item).findOne({ where: { id: itemId } });
    return Number(item?.costPrice || 0) > 0 ? Number(item!.costPrice) : 0;
  }

  /**
   * Store Department documents may only carry Item Master Store Items
   * (is_store_item = true). Raw materials, WIP and finished goods are rejected.
   */
  /** Maintenance job card issues: Store Items, or raw material / fabricated material for a repair. */
  private async assertMaintenanceMaterials(manager: EntityManager, itemIds: Array<string | null | undefined>): Promise<void> {
    const ids = Array.from(new Set(itemIds.filter((x): x is string => Boolean(x))));
    if (ids.length === 0 || typeof manager?.query !== 'function') return;
    const rows: Array<{ item_code: string | null; name: string | null }> = await manager.query(
      `SELECT item_code, name FROM items WHERE id = ANY($1::uuid[]) AND NOT ${maintenanceMaterialCondition('is_store_item', 'item_type')}`,
      [ids],
    );
    if (rows && rows.length > 0) {
      const names = rows.map((r) => r.item_code || r.name).join(', ');
      throw new BadRequestException(
        `Only Store Items, raw material or fabricated material can be issued to a job card: ${names}.`,
      );
    }
  }

  private async assertStoreItems(manager: EntityManager, itemIds: Array<string | null | undefined>): Promise<void> {
    const ids = Array.from(new Set(itemIds.filter((x): x is string => Boolean(x))));
    if (ids.length === 0 || typeof manager?.query !== 'function') return;
    const rows: Array<{ item_code: string | null; name: string | null }> = await manager.query(
      `SELECT item_code, name FROM items WHERE id = ANY($1::uuid[]) AND NOT ${storeItemCondition('is_store_item', 'item_type')}`,
      [ids],
    );
    if (rows && rows.length > 0) {
      const names = rows.map((r) => r.item_code || r.name).join(', ');
      throw new BadRequestException(
        `Only Store Items can be used on Store documents. Mark these items as Store Items in Products & Items first: ${names}.`,
      );
    }
  }

  /** H2: run the machine tool-run lifecycle for a posted SIN inside `manager`'s transaction. */
  private async syncIssueToolRuns(
    manager: EntityManager,
    issue: MaterialIssue,
    lines: MaterialIssueLine[],
    userId?: string | null,
  ): Promise<void> {
    if (!this.toolLifecycleService || isGeneralAllocation(issue.referenceDocument)) return;
    const hasMachine = lines.some((l) => l.machineId) || /^Machine:\s*/i.test(String(issue.referenceDocument || ''));
    if (!hasMachine) return;
    await this.toolLifecycleService.handlePostedMaterialIssue({
      companyId: issue.companyId,
      issueId: issue.id,
      issueNumber: issue.issueNumber,
      issueDate: issue.issueDate ? String(issue.issueDate).slice(0, 10) : new Date().toISOString().slice(0, 10),
      referenceDocument: issue.referenceDocument,
      lines: lines.map((l) => ({
        lineId: l.id,
        itemId: l.itemId,
        quantity: Number(l.quantity || 0),
        ...sinReturns(l),
        unitCost: Number(l.unitCost || 0) > 0 ? Number(l.unitCost) : null,
        totalCost: Number(l.totalCost || 0) > 0 ? Number(l.totalCost) : null,
        uomId: l.uomId,
        remarks: l.remarks,
        machineId: l.machineId || null,
        slotLabel: l.slotLabel || null,
      })),
      userId: userId || undefined,
      manager,
    });
  }

  /** H2: Machine Tooling & Belt Life History (Run #1, #2, #3 per machine + item + slot). */
  async getToolLifeHistory(
    companyId: string,
    query: { machineId?: string; itemId?: string; status?: string; search?: string; from?: string; to?: string },
  ) {
    if (!this.toolLifecycleService) {
      return { data: [], summary: { runs: 0, active: 0, closed: 0, machines: 0 } };
    }
    return this.toolLifecycleService.runHistory(companyId, query);
  }

  /** Administrator override on a machine tooling run (close / reopen / edit / void). */
  async adminToolRun(
    action: 'close' | 'reopen' | 'edit' | 'void',
    companyId: string,
    runId: string,
    reason: string,
    ctx: StoreActorContext,
    input?: { slotLabel?: string | null; issuedDate?: string | null; runNumber?: number | null; remarks?: string | null },
  ) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can change a machine tooling run.');
    if (!this.toolLifecycleService) throw new BadRequestException('Machine tooling is not available.');
    const svc = this.toolLifecycleService;
    if (action === 'close') return svc.adminCloseRun(companyId, runId, reason, ctx);
    if (action === 'reopen') return svc.adminReopenRun(companyId, runId, reason, ctx);
    if (action === 'void') return svc.adminVoidRun(companyId, runId, reason, ctx);
    return svc.adminEditRun(
      companyId,
      runId,
      { slotLabel: input?.slotLabel, issuedDate: input?.issuedDate, runNumber: input?.runNumber, remarks: input?.remarks },
      reason,
      ctx,
    );
  }

  /**
   * Book the old part returned on a SIN line. SCRAP (default) goes to the scrap
   * pool and never back into usable stock. HOLDING (reusable) is a positive
   * HOLDING_RETURN ledger entry into the source store at the issue's unit cost,
   * tagged with machine, position and remarks, so it can be issued again. It
   * carries the SIN reference, so edit / cancel reversal and the GL consumption
   * sync net it out automatically.
   */
  private async postOldItemReturn(
    manager: EntityManager,
    line: MaterialIssueLine,
    ctx: {
      companyId: string;
      warehouseId: string;
      baseUnitCost: number;
      issueId: string;
      issueNumber: string;
      transactionDate: Date;
      userId?: string | null;
      divisionId?: string | null;
      sectionId?: string | null;
      departmentId?: string | null;
    },
  ): Promise<void> {
    const { oldReturnedScrapQty: scrap, oldReturnedHoldingQty: holding } = issueReturnFields(line);
    if (scrap > 0) {
      const damaged = await this.convertToBaseUom(manager, line.itemId, line.uomId, scrap);
      await this.addToScrapOrQuarantinePool(
        manager, ctx.companyId, line.itemId, ctx.warehouseId, damaged.postUomId, damaged.postQty, 'scrap',
      );
    }
    if (!holding) return;
    const conv = await this.convertToBaseUom(manager, line.itemId, line.uomId, holding);

    let machineLabel = '';
    if (line.machineId) {
      const rows: Array<{ machine_code: string | null; name: string | null }> =
        (await manager.query(`SELECT machine_code, machine_name AS name FROM machines WHERE id = $1 LIMIT 1`, [line.machineId])) || [];
      machineLabel = [rows[0]?.machine_code, rows[0]?.name].filter(Boolean).join(' - ');
    }
    const holdingSlots = line.slotLabel?.split(',').map(s => s.trim()).filter(Boolean) || [];
    const positions = holdingSlots.length === Number(line.quantity)
      ? holdingSlots.slice(scrap, scrap + holding).join(', ') : line.slotLabel;
    const tags = [
      `Holding return (reusable) on Store Issue Note ${ctx.issueNumber}`,
      machineLabel ? `Machine: ${machineLabel}` : '',
      positions ? `Position: ${positions}` : '',
      line.remarks ? `Remarks: ${line.remarks}` : '',
    ].filter(Boolean).join(' | ');

    const unitCost = ctx.baseUnitCost > 0 ? ctx.baseUnitCost : null;
    await this.stockLedgerService.create(
      {
        companyId: ctx.companyId,
        transactionType: 'HOLDING_RETURN',
        transactionDate: ctx.transactionDate,
        itemId: line.itemId,
        warehouseId: ctx.warehouseId,
        batchId: line.batchId || undefined,
        quantity: conv.postQty,
        unitCost,
        totalCost: unitCost !== null ? Number((conv.postQty * unitCost).toFixed(4)) : null,
        uomId: conv.postUomId,
        direction: 'IN',
        referenceType: 'MATERIAL_ISSUE',
        referenceId: ctx.issueId,
        referenceNumber: ctx.issueNumber,
        notes: tags.slice(0, 500),
        createdBy: ctx.userId || undefined,
        divisionId: ctx.divisionId ?? null,
        sectionId: ctx.sectionId ?? null,
        departmentId: ctx.departmentId ?? null,
      },
      manager,
    );
    await this.inventoryBalanceService.updateBalance(
      ctx.companyId, line.itemId, ctx.warehouseId, null, line.batchId, conv.postUomId, conv.postQty, 'IN', manager,
    );
  }

  private async addToScrapOrQuarantinePool(
    manager: EntityManager,
    companyId: string,
    itemId: string,
    warehouseId: string,
    uomId: string,
    qty: number,
    pool: 'scrap' | 'quarantine',
  ): Promise<void> {
    if (qty <= 0) return;
    const balRepo = manager.getRepository(InventoryBalance);
    let balance = await balRepo.findOne({
      where: { companyId, itemId, warehouseId, locationId: IsNull(), batchId: IsNull() },
      lock: { mode: 'pessimistic_write' },
    });
    if (!balance) {
      balance = await balRepo.findOne({
        where: { companyId, itemId, warehouseId },
        lock: { mode: 'pessimistic_write' },
      });
    }
    if (!balance) {
      balance = balRepo.create({
        companyId,
        itemId,
        warehouseId,
        uomId,
        onHand: 0,
        reserved: 0,
        available: 0,
        scrapQty: pool === 'scrap' ? qty : 0,
        quarantineQty: pool === 'quarantine' ? qty : 0,
        status: 'ACTIVE',
      });
    } else {
      if (pool === 'scrap') {
        balance.scrapQty = Number(balance.scrapQty || 0) + qty;
      } else {
        balance.quarantineQty = Number(balance.quarantineQty || 0) + qty;
      }
    }
    await balRepo.save(balance);
  }

  async postMaterialIssue(
    id: string,
    userId: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    ctx?: StoreActorContext,
    overrideReason?: string | null,
  ) {
    const issue = await this.findMaterialIssueById(id, companyId, allowedDivisionIds);
    if (issue.status !== 'DRAFT') throw new BadRequestException('Only DRAFT issues can be posted');
    if (!issue.lines || issue.lines.length === 0) {
      throw new BadRequestException('Cannot post an issue with no line items');
    }

    const store = issue.storeId ? await this.storeRepo.findOne({ where: { id: issue.storeId } }) : null;
    if (!store || !store.warehouseId) {
      throw new BadRequestException('Issue store has no linked warehouse; cannot post inventory');
    }

    try {
      await this.materialIssueRepo.manager.transaction((manager) =>
        this.postIssueInTx(manager, id, store.warehouseId!, userId, ctx, overrideReason),
      );
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      const detail = err?.driverError?.message || err?.message || 'Unexpected database error while posting Store Issue Note';
      this.logger.error(`Failed to post Store Issue Note ${issue.issueNumber} (${id}): ${detail}`, err?.stack);
      throw new InternalServerErrorException(`Failed to post Store Issue Note ${issue.issueNumber}: ${detail}`);
    }

    return this.findMaterialIssueById(id);
  }

  /**
   * Posting body of a DRAFT Store Issue Note, run inside `manager`'s transaction:
   * stock OUT at valuation cost, inventory balance, material request issued
   * quantities, machine tool runs and the GL consumption journal.
   * Shared by postMaterialIssue and by Maintenance job card spare-part issues.
   */
  private async postIssueInTx(
    manager: EntityManager,
    id: string,
    warehouseId: string,
    userId: string,
    ctx?: StoreActorContext,
    overrideReason?: string | null,
    maintenanceMaterial = false,
  ): Promise<void> {
    const repo = manager.getRepository(MaterialIssue);
    // Lock ONLY the material_issues header row (PostgreSQL forbids FOR UPDATE on the nullable side of a LEFT JOIN)
    const locked = await repo
      .createQueryBuilder('mi')
      .setLock('pessimistic_write')
      .where('mi.id = :id', { id })
      .getOne();
    if (!locked) throw new NotFoundException(`Material issue ${id} not found`);
    if (locked.status !== 'DRAFT') throw new BadRequestException('Issue has already been posted');

    const lockedLines = await manager.getRepository(MaterialIssueLine).find({
      where: { issueId: locked.id },
      order: { lineNumber: 'ASC' },
    });
    if (lockedLines.length === 0) {
      throw new BadRequestException('Cannot post an issue with no line items');
    }
    if (maintenanceMaterial) {
      await this.assertMaintenanceMaterials(manager, lockedLines.map((l) => l.itemId));
    } else {
      await this.assertStoreItems(manager, lockedLines.map((l) => l.itemId));
    }
    // M3: never issue more than the linked Material Request still has open.
    await this.enforceQuantityLimits(
      await this.requestIssueViolations(manager, locked.requestId, lockedLines),
      ctx ?? { userId, isAdmin: false },
      overrideReason,
      { manager, targetType: 'STORE_ISSUE_NOTE', targetId: locked.id, targetName: locked.issueNumber, previousStatus: locked.status },
    );
    // H3: every movement carries the Issue Date, not the posting moment.
    const issueTxnDate = documentTransactionDate(locked.issueDate);

    const policy = await manager.getRepository(InventoryPolicy).findOne({
      where: { companyId: locked.companyId },
    });
    const allowNegative = Boolean(policy?.allowNegativeStock);

    for (const line of lockedLines) {
      const qty = Number(line.quantity || 0);
      if (qty <= 0) continue;

      const { postQty, postUomId, itemName } = await this.convertToBaseUom(
        manager,
        line.itemId,
        line.uomId,
        qty,
      );

      // Lock inventory balance rows for this item+warehouse to prevent concurrent negative stock race
      const balRows = await manager
        .getRepository(InventoryBalance)
        .createQueryBuilder('ib')
        .setLock('pessimistic_write')
        .where('ib.company_id = :companyId AND ib.item_id = :itemId AND ib.warehouse_id = :warehouseId', {
          companyId: locked.companyId,
          itemId: line.itemId,
          warehouseId: warehouseId,
        })
        .getMany();

      const availableBaseQty = balRows.reduce((sum, r) => sum + Number(r.available || 0), 0);
      if (!allowNegative && availableBaseQty < postQty) {
        throw new BadRequestException(
          `Insufficient stock for ${itemName}: available ${availableBaseQty}, requested ${postQty}`,
        );
      }

      // H4: warehouse weighted average -> ledger valuation -> Item Master cost.
      const baseUnitCost = await this.resolveStoreUnitCost(
        manager,
        locked.companyId,
        line.itemId,
        warehouseId,
        balRows,
      );
      const lineUnitCost =
        baseUnitCost > 0 && qty > 0
          ? Number(((baseUnitCost * postQty) / qty).toFixed(4))
          : 0;
      const lineTotalCost =
        lineUnitCost > 0 ? Number((qty * lineUnitCost).toFixed(4)) : null;

      if (lineUnitCost > 0) {
        await manager.getRepository(MaterialIssueLine).update(line.id, {
          unitCost: lineUnitCost,
          totalCost: lineTotalCost,
        });
        (line as any).unitCost = lineUnitCost;
        (line as any).totalCost = lineTotalCost;
      }

      await this.stockLedgerService.create({
        companyId: locked.companyId,
        transactionType: 'MATERIAL_ISSUE',
        transactionDate: issueTxnDate,
        itemId: line.itemId,
        warehouseId: warehouseId,
        batchId: line.batchId || undefined,
        quantity: postQty,
        unitCost: baseUnitCost > 0 ? baseUnitCost : null,
        totalCost: baseUnitCost > 0 ? Number((postQty * baseUnitCost).toFixed(4)) : null,
        uomId: postUomId,
        direction: 'OUT',
        referenceType: 'MATERIAL_ISSUE',
        referenceId: locked.id,
        referenceNumber: locked.issueNumber,
        notes: `Store Issue Note ${locked.issueNumber}${postQty !== qty ? ` (${qty} converted to ${postQty})` : ''}`,
        createdBy: userId,
        divisionId: locked.divisionId,
        sectionId: locked.sectionId,
        departmentId: locked.departmentId || locked.issuedToDepartmentId,
      }, manager);

      await this.inventoryBalanceService.updateBalance(
        locked.companyId, line.itemId, warehouseId,
        null, line.batchId, postUomId, postQty, 'OUT', manager,
      );

      // Old consumable / tool exchange: SCRAP -> Scrap Drum pool, HOLDING -> back into usable stock.
      await this.postOldItemReturn(manager, line, {
        companyId: locked.companyId,
        warehouseId,
        baseUnitCost,
        issueId: locked.id,
        issueNumber: locked.issueNumber,
        transactionDate: issueTxnDate,
        userId,
        divisionId: locked.divisionId,
        sectionId: locked.sectionId,
        departmentId: locked.departmentId || locked.issuedToDepartmentId,
      });
    }

    if (locked.requestId) {
      await this.updateRequestIssuedQuantity(locked.requestId, lockedLines, manager);
    }

    // H2: close the previous run and start Run #N+1 per machine + item + slot in the SAME transaction.
    await this.syncIssueToolRuns(manager, locked, lockedLines, userId);

    // C1: DR Store Consumption (5210) / CR Raw Material Inventory (1210), same transaction as the stock.
    await this.syncStoreDocumentGl(
      manager,
      'ISSUE',
      {
        id: locked.id,
        companyId: locked.companyId,
        number: locked.issueNumber,
        date: locked.issueDate,
        divisionId: locked.divisionId,
        departmentId: locked.departmentId || locked.issuedToDepartmentId,
        warehouseId,
      },
      userId,
    );

    await repo.update(locked.id, {
      status: 'POSTED',
      postedBy: userId,
      postedAt: new Date(),
      updatedBy: userId,
    });
  }

  private async updateRequestIssuedQuantity(requestId: string, lines: MaterialIssueLine[], manager: EntityManager) {
    await this.applyRequestIssuedQuantity(manager, requestId, lines, 1);
  }

  /**
   * H5: add (sign 1) or remove (sign -1) issued quantities on the linked
   * Material Request, converted from the issue line UOM into the request line
   * UOM. Several issue lines for the same item accumulate correctly.
   */
  // ==================== M2 / M3 QUANTITY LIMITS ====================

  private async itemLabels(manager: EntityManager, itemIds: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!itemIds.length || typeof manager?.query !== 'function') return out;
    const rows: Array<{ id: string; item_code: string | null; name: string | null }> =
      (await manager.query(`SELECT id, item_code, name FROM items WHERE id = ANY($1::uuid[])`, [itemIds])) || [];
    for (const r of rows) out.set(r.id, [r.item_code, r.name].filter(Boolean).join(' - ') || r.id);
    return out;
  }

  private static fmtQty(n: number): string {
    return String(Number(Number(n || 0).toFixed(4)));
  }

  /**
   * M3: a Store Issue Note linked to a Material Request may issue at most
   * (approved quantity - already issued) per item, in the request line's unit,
   * and only against an approved request. Returns the violations (empty = OK).
   */
  async requestIssueViolations(
    manager: EntityManager,
    requestId: string | null | undefined,
    lines: Array<{ itemId: string; uomId: string; quantity: number | string }>,
  ): Promise<string[]> {
    if (!requestId || !lines?.length) return [];
    const request = await manager.getRepository(MaterialRequest).findOne({ where: { id: requestId } });
    if (!request) return [`The linked Material Request was not found.`];
    const violations: string[] = [];
    if (['DRAFT', 'SUBMITTED', 'REJECTED', 'CANCELLED'].includes(String(request.status || '').toUpperCase())) {
      violations.push(`Material Request ${request.requestNumber} is ${request.status}; only an approved request can be issued against.`);
    }
    const mrLines = await manager.getRepository(MaterialRequestLine).find({ where: { requestId } });
    const labels = await this.itemLabels(manager, Array.from(new Set(lines.map((l) => l.itemId))));
    const wanted = new Map<string, number>();
    for (const line of lines) {
      const qty = Number(line.quantity || 0);
      if (!(qty > 0)) continue;
      const mrLine = mrLines.find((l) => l.itemId === line.itemId);
      if (!mrLine) {
        violations.push(`${labels.get(line.itemId) || 'An item'} is not on Material Request ${request.requestNumber}.`);
        continue;
      }
      const converted = await this.convertBetweenUoms(manager, line.itemId, line.uomId, mrLine.uomId || line.uomId, qty);
      wanted.set(mrLine.id, (wanted.get(mrLine.id) || 0) + converted);
    }
    for (const mrLine of mrLines) {
      const qty = wanted.get(mrLine.id);
      if (qty === undefined) continue;
      const approved = Number(mrLine.requestedQuantity || 0);
      const issued = Number(mrLine.issuedQuantity || 0);
      const open = Math.max(0, approved - issued);
      if (qty > open + 0.00005) {
        violations.push(
          `${labels.get(mrLine.itemId) || 'An item'}: issuing ${StoreService.fmtQty(qty)} exceeds the open quantity ${StoreService.fmtQty(open)} ` +
            `on Material Request ${request.requestNumber} (approved ${StoreService.fmtQty(approved)}, already issued ${StoreService.fmtQty(issued)}).`,
        );
      }
    }
    return violations;
  }

  /**
   * M2: a Material Return linked to a Store Issue Note may return at most
   * (issued - already returned by other posted returns) per item, in base units.
   * Scrap and damaged returns count too. Returns the violations (empty = OK).
   */
  async returnIssueViolations(
    manager: EntityManager,
    issueId: string | null | undefined,
    returnId: string | null | undefined,
    lines: Array<{ itemId: string; uomId: string; quantity: number | string }>,
  ): Promise<string[]> {
    if (!issueId || !lines?.length) return [];
    const issue = await manager.getRepository(MaterialIssue).findOne({ where: { id: issueId } });
    if (!issue) return ['The linked Store Issue Note was not found.'];
    const violations: string[] = [];
    if (issue.status !== 'POSTED') {
      violations.push(`Store Issue Note ${issue.issueNumber} is ${issue.status}; only a posted note can be returned against.`);
    }
    const toBase = async (itemId: string, uomId: string, qty: number) =>
      (await this.convertToBaseUom(manager, itemId, uomId, qty)).postQty;

    const issued = new Map<string, number>();
    const issueLines = await manager.getRepository(MaterialIssueLine).find({ where: { issueId } });
    for (const l of issueLines) {
      const q = Number(l.quantity || 0);
      if (q > 0) issued.set(l.itemId, (issued.get(l.itemId) || 0) + (await toBase(l.itemId, l.uomId, q)));
    }

    const returned = new Map<string, number>();
    const others: Array<{ id: string }> = await manager.query(
      `SELECT id FROM material_returns
        WHERE issue_id = $1 AND status = 'POSTED' AND deleted_at IS NULL AND ($2::uuid IS NULL OR id <> $2::uuid)`,
      [issueId, returnId || null],
    );
    if (others?.length) {
      const otherLines = await manager.getRepository(MaterialReturnLine).find({
        where: others.map((o) => ({ returnId: o.id })),
      });
      for (const l of otherLines) {
        const q = Number(l.quantity || 0);
        if (q > 0) returned.set(l.itemId, (returned.get(l.itemId) || 0) + (await toBase(l.itemId, l.uomId, q)));
      }
    }

    const wanted = new Map<string, number>();
    for (const l of lines) {
      const q = Number(l.quantity || 0);
      if (q > 0) wanted.set(l.itemId, (wanted.get(l.itemId) || 0) + (await toBase(l.itemId, l.uomId, q)));
    }
    const labels = await this.itemLabels(manager, Array.from(wanted.keys()));
    for (const [itemId, qty] of wanted) {
      const iss = issued.get(itemId) || 0;
      const ret = returned.get(itemId) || 0;
      if (!(iss > 0)) {
        violations.push(`${labels.get(itemId) || 'An item'} was not issued on Store Issue Note ${issue.issueNumber}.`);
        continue;
      }
      const open = Math.max(0, iss - ret);
      if (qty > open + 0.00005) {
        violations.push(
          `${labels.get(itemId) || 'An item'}: returning ${StoreService.fmtQty(qty)} exceeds the returnable quantity ${StoreService.fmtQty(open)} ` +
            `on Store Issue Note ${issue.issueNumber} (issued ${StoreService.fmtQty(iss)}, already returned ${StoreService.fmtQty(ret)}).`,
        );
      }
    }
    return violations;
  }

  /**
   * Regular users are blocked by any quantity-limit violation. An Administrator
   * may proceed with a reason; the override is written to activity_logs in the
   * caller's transaction. Without `manager` (draft save) an Administrator is
   * allowed through and the limit is enforced again when posting.
   */
  private async enforceQuantityLimits(
    violations: string[],
    ctx: StoreActorContext | undefined,
    overrideReason: string | null | undefined,
    audit?: { manager: EntityManager; targetType: string; targetId: string; targetName: string; previousStatus: string },
  ): Promise<void> {
    if (!violations.length) return;
    if (!ctx?.isAdmin) throw new BadRequestException(violations.join(' '));
    if (!audit) return;
    if (!String(overrideReason ?? '').trim()) {
      throw new BadRequestException(`${violations.join(' ')} An Administrator can post it with an override reason.`);
    }
    const reason = this.requireReason(overrideReason);
    await this.auditStore(audit.manager, ctx, {
      action: 'ADMIN_OVERRIDE_QTY_LIMIT',
      targetType: audit.targetType,
      targetId: audit.targetId,
      targetName: audit.targetName,
      previousStatus: audit.previousStatus,
      details: `Administrator posted ${audit.targetName} beyond the quantity limit: ${violations.join(' ')}`,
      reason,
    });
  }

  private async applyRequestIssuedQuantity(
    manager: EntityManager,
    requestId: string | null | undefined,
    lines: MaterialIssueLine[],
    sign: 1 | -1,
  ): Promise<void> {
    if (!requestId || lines.length === 0) return;
    const mrLineRepo = manager.getRepository(MaterialRequestLine);
    const mrLines = await mrLineRepo.find({ where: { requestId } });
    const issued = new Map<string, number>(mrLines.map((l) => [l.id, Number(l.issuedQuantity || 0)]));
    for (const issueLine of lines) {
      const qty = Number(issueLine.quantity || 0);
      if (!(qty > 0)) continue;
      const mrLine = mrLines.find((l) => l.itemId === issueLine.itemId);
      if (!mrLine) continue;
      const targetUomId = mrLine.uomId || issueLine.uomId;
      const converted = await this.convertBetweenUoms(manager, issueLine.itemId, issueLine.uomId, targetUomId, qty);
      const next = Math.max(0, Number(((issued.get(mrLine.id) || 0) + sign * converted).toFixed(4)));
      issued.set(mrLine.id, next);
    }
    for (const mrLine of mrLines) {
      const next = issued.get(mrLine.id) ?? 0;
      if (Math.abs(next - Number(mrLine.issuedQuantity || 0)) > 0.00005) {
        await mrLineRepo.update(mrLine.id, { issuedQuantity: next });
      }
    }
  }

  async cancelMaterialIssue(id: string, userId: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const issue = await this.findMaterialIssueById(id, companyId, allowedDivisionIds);
    if (issue.status !== 'DRAFT') throw new BadRequestException('Only DRAFT issues can be cancelled');
    issue.status = 'CANCELLED';
    issue.cancelledBy = userId;
    issue.cancelledAt = new Date();
    return this.materialIssueRepo.save(issue);
  }

  /**
   * Move a Goods Outward Note to the Recycle Bin.
   *
   * ONLY `DRAFT` and `CANCELLED` issues may be trashed. A POSTED issue has
   * already written `stock_ledger` movements and reduced `inventory_balances`;
   * hiding the document would leave those postings on the books with nothing
   * visible to explain them, so the guard refuses and the operator must raise
   * a material return or a stock adjustment instead. This mirrors the Draft
   * guard the Sales Quotation screen has always applied.
   */
  async removeMaterialIssue(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const issue = await this.findMaterialIssueById(id, companyId, allowedDivisionIds);
    if (!['DRAFT', 'CANCELLED'].includes(issue.status)) {
      throw new BadRequestException(
        `A ${issue.status} issue has already moved stock and cannot be recycled. ` +
          'Raise a material return or a stock adjustment instead.',
      );
    }
    issue.deletedAt = new Date();
    issue.deletedBy = userId ?? null;
    return this.materialIssueRepo.save(issue);
  }

  // ==================== MATERIAL RETURNS ====================

  async findAllMaterialReturns(
    companyId: string,
    query?: {
      status?: string;
      storeId?: string;
      dateFrom?: string;
      dateTo?: string;
      search?: string;
      limit?: number | string;
      page?: number | string;
      allDates?: boolean | string;
      includeLines?: boolean | string;
    },
    allowedDivisionIds?: DivisionAccess,
  ) {
    const qb = this.materialReturnRepo.createQueryBuilder('mr')
      .where('mr.company_id = :companyId', { companyId });

    if (query?.status) {
      qb.andWhere('mr.status = :status', { status: query.status });
    }
    if (query?.storeId) {
      qb.andWhere('mr.store_id = :storeId', { storeId: query.storeId });
    }
    if (query?.dateFrom) {
      qb.andWhere('mr.created_at >= :dateFrom', { dateFrom: query.dateFrom });
    }
    if (query?.dateTo) {
      qb.andWhere('mr.created_at <= :dateTo', { dateTo: query.dateTo });
    }
    if (query?.search?.trim()) {
      qb.andWhere('(mr.return_number ILIKE :search OR mr.remarks ILIKE :search)', {
        search: `%${query.search.trim()}%`,
      });
    }

    const hasExplicitRange = Boolean(
      query?.dateFrom || query?.dateTo || query?.status || query?.search?.trim() ||
      query?.allDates === true || query?.allDates === 'true',
    );
    if (!hasExplicitRange) {
      const recentSince = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
      qb.andWhere("(mr.created_at >= :recentSince OR mr.status = 'DRAFT')", { recentSince });
    }
    // PROMPT #27 — returns move stock back into a store; scope is mandatory.
    applyDivisionScopeFilter(qb as any, 'mr.division_id', allowedDivisionIds);

    qb.loadRelationCountAndMap('mr.lineCount', 'mr.lines', 'lines')
      .orderBy('mr.created_at', 'DESC');

    const safeLimit = Math.min(Math.max(Number(query?.limit) || 200, 1), 500);
    if (typeof (qb as any).take === 'function') {
      (qb as any).take(safeLimit);
    }
    if (query?.page && typeof (qb as any).skip === 'function') {
      const safePage = Math.max(Number(query.page) || 1, 1);
      (qb as any).skip((safePage - 1) * safeLimit);
    }

    const returns = await qb.getMany();
    // The register needs every line. One query here replaces a detail request per return.
    if (returns.length > 0 && (query?.includeLines === true || query?.includeLines === 'true')) {
      const lines = await this.materialReturnLineRepo.find({
        where: { returnId: In(returns.map((r) => r.id)) },
        order: { lineNumber: 'ASC' },
      });
      const byReturn = new Map<string, MaterialReturnLine[]>();
      for (const line of lines) {
        const list = byReturn.get(line.returnId);
        if (list) list.push(line);
        else byReturn.set(line.returnId, [line]);
      }
      for (const r of returns) r.lines = byReturn.get(r.id) ?? [];
    }
    return returns;
  }

  async findMaterialReturnById(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const returnRecord = await this.materialReturnRepo.findOne({
      where: { id },
      relations: ['lines'],
      order: { lines: { lineNumber: 'ASC' } },
    });
    if (!returnRecord) throw new NotFoundException(`Material return ${id} not found`);
    this.assertCompanyOwned(returnRecord, companyId, 'Material return');
    this.assertDivisionOwned(returnRecord, allowedDivisionIds);
    return returnRecord;
  }

  async createMaterialReturn(dto: CreateMaterialReturnDto, userId: string, ctx?: StoreActorContext) {
    await this.assertStoreItems(this.materialReturnRepo.manager, (dto.lines || []).map((l) => l.itemId));
    if ((dto as any).issueId) {
      // M2: block a regular user early; an Administrator's override is decided at posting.
      await this.enforceQuantityLimits(
        await this.returnIssueViolations(this.materialReturnRepo.manager, (dto as any).issueId, null, (dto.lines || []) as any),
        ctx ?? { isAdmin: false },
        null,
      );
    }
    // Division scope hides records without a division, so fall back to the store's own.
    const divisionId = dto.divisionId
      || (await this.storeRepo.findOne({ where: { id: dto.storeId } }))?.divisionId
      || null;
    const returnRecord = this.materialReturnRepo.create({
      ...dto,
      divisionId,
      lines: undefined,
      createdBy: userId,
    });
    const saved = await this.materialReturnRepo.save(returnRecord);

    if (dto.lines && dto.lines.length > 0) {
      for (let i = 0; i < dto.lines.length; i++) {
        const line = this.materialReturnLineRepo.create({
          returnId: saved.id,
          lineNumber: i + 1,
          itemId: dto.lines[i].itemId,
          quantity: dto.lines[i].quantity,
          uomId: dto.lines[i].uomId,
          batchId: dto.lines[i].batchId || null,
          serialNumber: dto.lines[i].serialNumber || null,
          conditionCode: dto.lines[i].conditionCode || dto.conditionCode || 'GOOD',
          remarks: dto.lines[i].remarks || null,
        });
        await this.materialReturnLineRepo.save(line);
      }
    }

    return this.findMaterialReturnById(saved.id);
  }

  async updateMaterialReturn(
    id: string,
    lines: CreateMaterialReturnDto['lines'],
    userId: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    ctx?: StoreActorContext,
    reasonInput?: string | null,
  ) {
    const returnRecord = await this.findMaterialReturnById(id, companyId, allowedDivisionIds);
    if (lines && lines.length > 0) {
      await this.assertStoreItems(this.materialReturnRepo.manager, lines.map((l) => l.itemId));
    }
    if (returnRecord.status === 'POSTED') {
      return this.adminEditPostedReturn(returnRecord, lines, userId, ctx, reasonInput);
    }
    if (returnRecord.status !== 'DRAFT') throw new BadRequestException('Only DRAFT returns can be edited');

    if (lines && lines.length > 0) {
      await this.materialReturnLineRepo.delete({ returnId: id });
      for (let i = 0; i < lines.length; i++) {
        const line = this.materialReturnLineRepo.create({
          returnId: id,
          lineNumber: i + 1,
          itemId: lines[i].itemId,
          quantity: lines[i].quantity,
          uomId: lines[i].uomId,
          batchId: lines[i].batchId || null,
          serialNumber: lines[i].serialNumber || null,
          conditionCode: lines[i].conditionCode || 'GOOD',
          remarks: lines[i].remarks || null,
        });
        await this.materialReturnLineRepo.save(line);
      }
    }

    await this.materialReturnRepo.update(id, { updatedBy: userId });
    return this.findMaterialReturnById(id);
  }

  /**
   * C3: Administrator edit of a POSTED Material Return - the old movements are
   * reversed exactly, the new lines are posted and the GL is re-booked to the
   * new value, all in one transaction with an audit row.
   */
  private async adminEditPostedReturn(
    returnRecord: MaterialReturn,
    lines: CreateMaterialReturnDto['lines'],
    userId: string,
    ctx?: StoreActorContext,
    reasonInput?: string | null,
  ) {
    this.assertStoreAdmin(ctx, 'This Material Return is posted. Only an Administrator can edit it.');
    const reason = this.requireReason(reasonInput);
    if (!lines || lines.length === 0) {
      throw new BadRequestException('A posted Material Return must keep at least one line.');
    }
    const id = returnRecord.id;
    await this.materialReturnRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(MaterialReturn);
      const lineRepo = manager.getRepository(MaterialReturnLine);
      const locked = await repo.createQueryBuilder('mr').setLock('pessimistic_write').where('mr.id = :id', { id }).getOne();
      if (!locked) throw new NotFoundException(`Material return ${id} not found`);
      if (locked.status !== 'POSTED') {
        throw new BadRequestException('Material Return status changed concurrently; please refresh and retry');
      }
      const warehouseId = await this.returnWarehouseId(manager, locked.storeId);
      const oldLines = await lineRepo.find({ where: { returnId: id }, order: { lineNumber: 'ASC' } });

      await this.reverseDocumentStock(manager, {
        companyId: locked.companyId,
        referenceType: 'MATERIAL_RETURN',
        documentId: locked.id,
        documentNumber: locked.returnNumber,
        userId,
        note: `Reversal for edit of Material Return ${locked.returnNumber}: ${reason}`,
        transactionDate: documentTransactionDate(locked.returnDate),
        divisionId: locked.divisionId,
        sectionId: locked.sectionId,
        departmentId: locked.departmentId || locked.fromDepartmentId,
      });
      await this.reverseReturnPools(manager, locked, oldLines, warehouseId);

      await lineRepo.delete({ returnId: id });
      const newLines: MaterialReturnLine[] = [];
      for (let i = 0; i < lines.length; i++) {
        newLines.push(
          await lineRepo.save(
            lineRepo.create({
              returnId: id,
              lineNumber: i + 1,
              itemId: lines[i].itemId,
              quantity: lines[i].quantity,
              uomId: lines[i].uomId,
              batchId: lines[i].batchId || null,
              serialNumber: lines[i].serialNumber || null,
              conditionCode: lines[i].conditionCode || 'GOOD',
              remarks: lines[i].remarks || null,
            }),
          ),
        );
      }
      await this.applyReturnLines(manager, locked, newLines, warehouseId, userId, ' (updated)');
      await repo.update(id, { updatedBy: userId });
      await this.syncStoreDocumentGl(
        manager,
        'RETURN',
        {
          id: locked.id,
          companyId: locked.companyId,
          number: locked.returnNumber,
          date: locked.returnDate,
          divisionId: locked.divisionId,
          departmentId: locked.departmentId || locked.fromDepartmentId,
          warehouseId,
        },
        userId,
        reason,
      );
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_EDIT',
        targetType: 'STORE_MATERIAL_RETURN',
        targetId: locked.id,
        targetName: locked.returnNumber,
        previousStatus: 'POSTED',
        details: `Administrator edited posted Material Return ${locked.returnNumber}; stock and GL re-posted for the new lines.`,
        reason,
      });
    });
    return this.findMaterialReturnById(id);
  }

  async postMaterialReturn(
    id: string,
    userId: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    ctx?: StoreActorContext,
    overrideReason?: string | null,
  ) {
    const returnRecord = await this.findMaterialReturnById(id, companyId, allowedDivisionIds);
    if (returnRecord.status !== 'DRAFT') throw new BadRequestException('Only DRAFT returns can be posted');
    if (!returnRecord.lines || returnRecord.lines.length === 0) {
      throw new BadRequestException('Cannot post a return with no line items');
    }

    const store = returnRecord.storeId ? await this.storeRepo.findOne({ where: { id: returnRecord.storeId } }) : null;
    if (!store || !store.warehouseId) {
      throw new BadRequestException('Return store has no linked warehouse; cannot post inventory');
    }

    try {
      await this.materialReturnRepo.manager.transaction(async (manager) => {
        const repo = manager.getRepository(MaterialReturn);
        const locked = await repo
          .createQueryBuilder('mr')
          .setLock('pessimistic_write')
          .where('mr.id = :id', { id })
          .getOne();
        if (!locked) throw new NotFoundException(`Material return ${id} not found`);
        if (locked.status !== 'DRAFT') throw new BadRequestException('Return has already been posted');

        const lockedLines = await manager.getRepository(MaterialReturnLine).find({
          where: { returnId: locked.id },
          order: { lineNumber: 'ASC' },
        });
        if (lockedLines.length === 0) {
          throw new BadRequestException('Cannot post a return with no line items');
        }

        await this.assertStoreItems(manager, lockedLines.map((l) => l.itemId));
        // M2: never return more than was issued on the linked note, less earlier returns.
        await this.enforceQuantityLimits(
          await this.returnIssueViolations(manager, locked.issueId, locked.id, lockedLines),
          ctx ?? { userId, isAdmin: false },
          overrideReason,
          { manager, targetType: 'MATERIAL_RETURN', targetId: locked.id, targetName: locked.returnNumber, previousStatus: locked.status },
        );
        // M1: usable (GOOD / REUSABLE) lines go back to available stock with a ledger row;
        // scrap / damaged lines go to the scrap or quarantine pool only, never to available stock.
        await this.applyReturnLines(manager, locked, lockedLines, store.warehouseId!, userId);

        // C1: DR Raw Material Inventory (1210) / CR Store Consumption (5210), same transaction as the stock.
        await this.syncStoreDocumentGl(
          manager,
          'RETURN',
          {
            id: locked.id,
            companyId: locked.companyId,
            number: locked.returnNumber,
            date: locked.returnDate,
            divisionId: locked.divisionId,
            departmentId: locked.departmentId || locked.fromDepartmentId,
            warehouseId: store.warehouseId,
          },
          userId,
        );

        await repo.update(locked.id, {
          status: 'POSTED',
          postedBy: userId,
          postedAt: new Date(),
          updatedBy: userId,
        });
      });
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      const detail = err?.driverError?.message || err?.message || 'Unexpected database error while posting material return';
      this.logger.error(`Failed to post material return ${returnRecord.returnNumber} (${id}): ${detail}`, err?.stack);
      throw new InternalServerErrorException(`Failed to post material return ${returnRecord.returnNumber}: ${detail}`);
    }

    return this.findMaterialReturnById(id);
  }

  async cancelMaterialReturn(id: string, userId: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const returnRecord = await this.findMaterialReturnById(id, companyId, allowedDivisionIds);
    if (returnRecord.status !== 'DRAFT') throw new BadRequestException('Only DRAFT returns can be cancelled');
    returnRecord.status = 'CANCELLED';
    returnRecord.cancelledBy = userId;
    returnRecord.cancelledAt = new Date();
    return this.materialReturnRepo.save(returnRecord);
  }

  /**
   * Move a Goods Inward Note to the Recycle Bin.
   *
   * Same guard rationale as `removeMaterialIssue`: a POSTED return has already
   * booked inbound `stock_ledger` movements, so recycling it would orphan those
   * receipts.
   */
  async removeMaterialReturn(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const returnRecord = await this.findMaterialReturnById(id, companyId, allowedDivisionIds);
    if (!['DRAFT', 'CANCELLED'].includes(returnRecord.status)) {
      throw new BadRequestException(
        `A ${returnRecord.status} return has already moved stock and cannot be recycled. ` +
          'Raise a stock adjustment instead.',
      );
    }
    returnRecord.deletedAt = new Date();
    returnRecord.deletedBy = userId ?? null;
    return this.materialReturnRepo.save(returnRecord);
  }

  // ==================== POSTED-DOCUMENT ACCOUNTING & ADMIN OVERRIDES ====================

  /** Throw unless the caller is an Administrator / Super Administrator. */
  private assertStoreAdmin(ctx: StoreActorContext | undefined, message: string): void {
    if (!ctx?.isAdmin) throw new ForbiddenException(message);
  }

  /** A trimmed reason of at least STORE_ADMIN_REASON_MIN characters, or a 400. */
  private requireReason(reason: string | null | undefined): string {
    const text = String(reason ?? '').trim();
    if (text.length < STORE_ADMIN_REASON_MIN) {
      throw new BadRequestException(
        `A reason of at least ${STORE_ADMIN_REASON_MIN} characters is required for this action.`,
      );
    }
    return text.slice(0, 500);
  }

  /**
   * Signed inventory value of a store document, read from its own
   * `stock_ledger` rows: IN rows add, OUT rows subtract. Scrap / quarantine
   * pool entries never reach usable stock, so they carry no inventory value.
   */
  private async documentInventoryValue(
    manager: EntityManager,
    companyId: string,
    referenceType: 'MATERIAL_ISSUE' | 'MATERIAL_RETURN',
    documentId: string,
  ): Promise<number> {
    const rows: Array<{ value: string | number | null }> = await manager.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN COALESCE(total_cost, 0) ELSE -COALESCE(total_cost, 0) END), 0) AS value
         FROM stock_ledger
        WHERE company_id = $1 AND reference_type = $2 AND reference_id = $3
          AND transaction_type <> 'MATERIAL_RETURN_SCRAP'`,
      [companyId, referenceType, documentId],
    );
    return Number(rows?.[0]?.value || 0);
  }

  /** "Warehouse: X | Department: Y" tag written on the GL lines of a store journal. */
  private async storeJournalMemo(
    manager: EntityManager,
    warehouseId: string | null | undefined,
    departmentId: string | null | undefined,
  ): Promise<string> {
    const parts: string[] = [];
    if (warehouseId) {
      const wh: Array<{ name: string; code: string | null }> = await manager.query(
        `SELECT name, warehouse_code AS code FROM warehouses WHERE id = $1 LIMIT 1`,
        [warehouseId],
      );
      if (wh?.[0]) parts.push(`Warehouse: ${wh[0].code ? `${wh[0].code} ` : ''}${wh[0].name}`.trim());
    }
    if (departmentId) {
      const dept: Array<{ name: string }> = await manager.query(
        `SELECT name FROM departments WHERE id = $1 LIMIT 1`,
        [departmentId],
      );
      if (dept?.[0]?.name) parts.push(`Department: ${dept[0].name}`);
    }
    return parts.join(' | ');
  }

  /**
   * Expense account debited by a Store Issue Note. A note raised from a
   * Maintenance job card books Repairs & Maintenance (5600); every other note
   * books Store Consumption (5210). Derived from the document itself so the
   * first posting, an admin edit and a reversal always hit the same account.
   */
  private async issueOffsetAccount(manager: EntityManager, issueId: string): Promise<string> {
    if (typeof manager?.query !== 'function') return STORE_CONSUMPTION_ACCOUNT;
    const rows: Array<{ reference_document: string | null }> =
      (await manager.query(`SELECT reference_document FROM material_issues WHERE id = $1`, [issueId])) || [];
    const ref = String(rows?.[0]?.reference_document || '');
    return ref.startsWith(MAINTENANCE_SIN_REFERENCE_PREFIX) ? MAINTENANCE_CONSUMPTION_ACCOUNT : STORE_CONSUMPTION_ACCOUNT;
  }

  /**
   * Bring the GL of a Store Issue Note / Material Return in line with its
   * current stock value (C1). Posting books the first journal, an admin edit
   * books the difference, and a cancel or delete books the exact reversal.
   * Runs inside the caller's transaction so stock and GL commit together.
   */
  private async syncStoreDocumentGl(
    manager: EntityManager,
    kind: 'ISSUE' | 'RETURN',
    doc: {
      id: string;
      companyId: string;
      number: string;
      date?: string | Date | null;
      divisionId?: string | null;
      departmentId?: string | null;
      warehouseId?: string | null;
    },
    actorId?: string | null,
    reason?: string | null,
  ): Promise<void> {
    if (!this.autoPosting || typeof this.autoPosting.syncInventoryDocumentJournal !== 'function') return;
    const referenceType = kind === 'ISSUE' ? 'MATERIAL_ISSUE' : 'MATERIAL_RETURN';
    const target = await this.documentInventoryValue(manager, doc.companyId, referenceType, doc.id);
    const memo = await this.storeJournalMemo(manager, doc.warehouseId, doc.departmentId);
    const offsetAccountCode = kind === 'ISSUE' ? await this.issueOffsetAccount(manager, doc.id) : STORE_CONSUMPTION_ACCOUNT;
    const entryDate = doc.date ? new Date(`${String(doc.date instanceof Date ? doc.date.toISOString() : doc.date).slice(0, 10)}T00:00:00`) : new Date();
    await this.autoPosting.syncInventoryDocumentJournal({
      manager,
      companyId: doc.companyId,
      referenceType: kind === 'ISSUE' ? STORE_GL_REFERENCE.ISSUE : STORE_GL_REFERENCE.RETURN,
      referenceId: doc.id,
      documentNumber: doc.number,
      documentLabel: kind === 'ISSUE' ? 'Store Issue Note' : 'Material Return',
      entryDate,
      targetInventoryChange: target,
      offsetAccountCode,
      divisionId: doc.divisionId ?? null,
      memo,
      reason: reason ?? null,
      actorId: actorId ?? null,
    });
  }

  /**
   * Reverse every stock movement a store document has made so far, using its
   * own `stock_ledger` rows as the source of truth: the net quantity and value
   * per item / warehouse / batch / UOM are mirrored with one opposite movement
   * and `inventory_balances` is updated in the same transaction. After this
   * the document's ledger nets to exactly zero (quantity and value), so the
   * GL sync books the exact reversal. Reversing a return takes stock back OUT
   * and therefore respects the negative-stock guard.
   */
  private async reverseDocumentStock(
    manager: EntityManager,
    params: {
      companyId: string;
      referenceType: 'MATERIAL_ISSUE' | 'MATERIAL_RETURN';
      documentId: string;
      documentNumber: string;
      userId?: string | null;
      note: string;
      /** H3: date of the reversal movements (defaults to now). */
      transactionDate?: Date;
      divisionId?: string | null;
      sectionId?: string | null;
      departmentId?: string | null;
    },
  ): Promise<number> {
    const nets: Array<{
      item_id: string;
      warehouse_id: string;
      batch_id: string | null;
      uom_id: string;
      net_qty: string | number;
      net_cost: string | number | null;
      has_cost: boolean;
    }> = await manager.query(
      `SELECT item_id, warehouse_id, batch_id, uom_id,
              SUM(CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END) AS net_qty,
              SUM(CASE WHEN direction = 'IN' THEN COALESCE(total_cost, 0) ELSE -COALESCE(total_cost, 0) END) AS net_cost,
              BOOL_OR(total_cost IS NOT NULL) AS has_cost
         FROM stock_ledger
        WHERE company_id = $1 AND reference_type = $2 AND reference_id = $3
          AND transaction_type <> 'MATERIAL_RETURN_SCRAP'
        GROUP BY item_id, warehouse_id, batch_id, uom_id`,
      [params.companyId, params.referenceType, params.documentId],
    );

    let reversed = 0;
    for (const row of nets || []) {
      const netQty = Number(row.net_qty || 0);
      if (Math.abs(netQty) < 0.00005) continue;
      const direction: 'IN' | 'OUT' = netQty > 0 ? 'OUT' : 'IN';
      const qty = Number(Math.abs(netQty).toFixed(4));
      const netCost = Number(row.net_cost || 0);
      const totalCost = row.has_cost ? Number(Math.abs(netCost).toFixed(4)) : null;
      const unitCost = totalCost !== null && qty > 0 ? Number((totalCost / qty).toFixed(4)) : null;

      await this.stockLedgerService.create(
        {
          companyId: params.companyId,
          transactionType: direction === 'IN' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
          transactionDate: params.transactionDate ?? new Date(),
          itemId: row.item_id,
          warehouseId: row.warehouse_id,
          batchId: row.batch_id || undefined,
          quantity: qty,
          unitCost,
          totalCost,
          uomId: row.uom_id,
          direction,
          referenceType: params.referenceType,
          referenceId: params.documentId,
          referenceNumber: params.documentNumber,
          notes: params.note.slice(0, 500),
          createdBy: params.userId || undefined,
          divisionId: params.divisionId ?? null,
          sectionId: params.sectionId ?? null,
          departmentId: params.departmentId ?? null,
        },
        manager,
      );
      await this.inventoryBalanceService.updateBalance(
        params.companyId,
        row.item_id,
        row.warehouse_id,
        null,
        row.batch_id,
        row.uom_id,
        qty,
        direction,
        manager,
      );
      reversed++;
    }
    return reversed;
  }

  /** Undo the scrap-drum entries a posted issue added for returned old items. */
  private async reverseIssueScrapPool(
    manager: EntityManager,
    companyId: string,
    warehouseId: string,
    lines: MaterialIssueLine[],
  ): Promise<void> {
    for (const line of lines) {
      const oldScrap = sinReturns(line).oldReturnedScrapQty;
      // HOLDING returns were stocked back in through the ledger, which reverseDocumentStock already nets out.
      if (oldScrap <= 0) continue;
      const conv = await this.convertToBaseUom(manager, line.itemId, line.uomId, oldScrap);
      const balRepo = manager.getRepository(InventoryBalance);
      const bal = await balRepo.findOne({
        where: { companyId, itemId: line.itemId, warehouseId },
        lock: { mode: 'pessimistic_write' },
      });
      if (bal) {
        bal.scrapQty = Math.max(0, Number(bal.scrapQty || 0) - conv.postQty);
        await balRepo.save(bal);
      }
    }
  }

  /** Undo the issued quantities a posted issue added to its material request. */
  private async reverseRequestIssuedQuantity(
    manager: EntityManager,
    requestId: string | null | undefined,
    lines: MaterialIssueLine[],
  ): Promise<void> {
    await this.applyRequestIssuedQuantity(manager, requestId, lines, -1);
  }

  /**
   * Void the machine tool runs a cancelled issue started, and re-open the run
   * it had closed on the same machine + component, so tool life history stays
   * consistent with the stock that is now back in the store.
   */
  private async voidToolRunsForIssue(
    manager: EntityManager,
    companyId: string,
    issueId: string,
    issueNumber: string,
    reason: string,
    verb: 'cancelled' | 'edited' = 'cancelled',
  ): Promise<number> {
    const repo = manager.getRepository(ComponentChange);
    if (!repo || typeof repo.find !== 'function') return 0;
    const started = await repo.find({ where: { companyId, storeIssueId: issueId, isActive: true } as any });
    for (const run of started) {
      // Only a run that is still mounted hands its position back to its predecessor;
      // a run a later note already replaced must not re-open an older one.
      const wasOpen = run.closedAt == null;
      run.isActive = false;
      run.lifecycleStatus = ToolLifecycleStatus.CLOSED;
      run.closedAt = run.closedAt || new Date();
      run.reason = `Voided: ${issueNumber} ${verb} - ${reason}`.slice(0, 500);
      await repo.save(run);

      const closedBefore = await repo
        .createQueryBuilder('cc')
        .where('cc.company_id = :companyId', { companyId })
        .andWhere('cc.machine_id = :machineId', { machineId: run.machineId })
        .andWhere('cc.component_id = :componentId', { componentId: run.componentId })
        .andWhere(`UPPER(COALESCE(cc.slot_label, '')) = UPPER(COALESCE(:slot, ''))`, { slot: run.slotLabel ?? null })
        .andWhere('cc.is_active = true')
        .andWhere('cc.closed_at IS NOT NULL')
        .andWhere('cc.reason LIKE :prefix', { prefix: `Replaced by new issue ${issueNumber}%` })
        .getMany();
      for (const prev of wasOpen ? closedBefore : []) {
        const sessions = Array.isArray(prev.mountingSessions) ? [...prev.mountingSessions] : [];
        const last = sessions.length ? sessions[sessions.length - 1] : null;
        const lastProduction = Number(last?.sessionProduction || 0);
        if (last) {
          sessions[sessions.length - 1] = {
            ...last,
            unmountedAt: null,
            endCounter: null,
            sessionProduction: 0,
            action: 'MOUNTED',
            reason: `Re-opened: ${issueNumber} ${verb}`,
          };
        }
        prev.mountingSessions = sessions;
        prev.accumulatedLifeBeforeCurrentSession = String(
          Math.max(0, Number(prev.accumulatedLifeBeforeCurrentSession || 0) - lastProduction),
        );
        prev.productionCounterBefore = null;
        prev.lifecycleStatus = ToolLifecycleStatus.ACTIVE;
        prev.closedAt = null;
        prev.dispositionType = null;
        prev.dispositionNote = null;
        prev.reason = `Re-opened: ${issueNumber} ${verb} - ${reason}`.slice(0, 500);
        await repo.save(prev);
      }
    }
    return started.length;
  }

  /** Writes the audit row inside the caller's transaction (an action that cannot be audited does not commit). */
  private async auditStore(
    manager: EntityManager,
    ctx: StoreActorContext | undefined,
    entry: { action: string; targetType: string; targetId: string; targetName: string; previousStatus: string; details: string; reason: string },
  ): Promise<void> {
    await recordActivityLog(manager, {
      actor: ctx?.actor || null,
      actorId: ctx?.userId || null,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      targetName: entry.targetName,
      details: `[Status: ${entry.previousStatus}] ${entry.details} Reason: ${entry.reason}`,
    });
  }

  /**
   * Full reversal of a POSTED Store Issue Note inside `manager`'s transaction:
   * stock back into the store, scrap-drum and material-request quantities
   * undone, tool runs voided and the GL journal reversed.
   */
  private async reversePostedIssue(
    manager: EntityManager,
    locked: MaterialIssue,
    userId: string | null | undefined,
    reason: string,
  ): Promise<void> {
    const lines = await manager.getRepository(MaterialIssueLine).find({
      where: { issueId: locked.id },
      order: { lineNumber: 'ASC' },
    });
    const store = locked.storeId ? await manager.getRepository(Store).findOne({ where: { id: locked.storeId } }) : null;

    await this.reverseDocumentStock(manager, {
      companyId: locked.companyId,
      referenceType: 'MATERIAL_ISSUE',
      documentId: locked.id,
      documentNumber: locked.issueNumber,
      userId,
      note: `Reversal of Store Issue Note ${locked.issueNumber}: ${reason}`,
      divisionId: locked.divisionId,
      sectionId: locked.sectionId,
      departmentId: locked.departmentId || locked.issuedToDepartmentId,
    });
    if (store?.warehouseId) {
      await this.reverseIssueScrapPool(manager, locked.companyId, store.warehouseId, lines);
    }
    await this.reverseRequestIssuedQuantity(manager, locked.requestId, lines);
    await this.voidToolRunsForIssue(manager, locked.companyId, locked.id, locked.issueNumber, reason);
    await this.syncStoreDocumentGl(
      manager,
      'ISSUE',
      {
        id: locked.id,
        companyId: locked.companyId,
        number: locked.issueNumber,
        date: locked.issueDate,
        divisionId: locked.divisionId,
        departmentId: locked.departmentId || locked.issuedToDepartmentId,
        warehouseId: store?.warehouseId,
      },
      userId,
      reason,
    );
  }

  /** Administrator: cancel any Store Issue Note. A POSTED note is fully reversed (stock + GL) first. */
  async adminCancelMaterialIssue(
    id: string,
    reasonInput: string,
    ctx: StoreActorContext,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can cancel a posted Store Issue Note.');
    const reason = this.requireReason(reasonInput);
    const issue = await this.findMaterialIssueById(id, companyId, allowedDivisionIds);
    if (issue.status === 'CANCELLED') throw new BadRequestException('This Store Issue Note is already cancelled.');

    await this.materialIssueRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(MaterialIssue);
      const locked = await repo.createQueryBuilder('mi').setLock('pessimistic_write').where('mi.id = :id', { id }).getOne();
      if (!locked) throw new NotFoundException(`Material issue ${id} not found`);
      const previousStatus = locked.status;
      if (previousStatus === 'CANCELLED') throw new BadRequestException('This Store Issue Note is already cancelled.');
      if (previousStatus === 'POSTED') {
        await this.reversePostedIssue(manager, locked, ctx.userId, reason);
      }
      await repo.update(locked.id, {
        status: 'CANCELLED',
        cancelledBy: ctx.userId || null,
        cancelledAt: new Date(),
        updatedBy: ctx.userId || null,
      } as any);
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_CANCEL',
        targetType: 'STORE_ISSUE_NOTE',
        targetId: locked.id,
        targetName: locked.issueNumber,
        previousStatus,
        details:
          previousStatus === 'POSTED'
            ? `Administrator cancelled posted Store Issue Note ${locked.issueNumber}; stock returned to store and GL consumption journal reversed.`
            : `Administrator cancelled Store Issue Note ${locked.issueNumber}.`,
        reason,
      });
    });
    return this.findMaterialIssueById(id);
  }

  /** Administrator: reopen a CANCELLED Store Issue Note as DRAFT so it can be corrected and posted again. */
  async adminReopenMaterialIssue(
    id: string,
    reasonInput: string,
    ctx: StoreActorContext,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can reopen a Store Issue Note.');
    const reason = this.requireReason(reasonInput);
    const issue = await this.findMaterialIssueById(id, companyId, allowedDivisionIds);
    if (issue.status !== 'CANCELLED') {
      throw new BadRequestException('Only a cancelled Store Issue Note can be reopened.');
    }
    await this.materialIssueRepo.manager.transaction(async (manager) => {
      await manager.getRepository(MaterialIssue).update(id, {
        status: 'DRAFT',
        cancelledBy: null,
        cancelledAt: null,
        postedBy: null,
        postedAt: null,
        updatedBy: ctx.userId || null,
      } as any);
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_REOPEN',
        targetType: 'STORE_ISSUE_NOTE',
        targetId: issue.id,
        targetName: issue.issueNumber,
        previousStatus: 'CANCELLED',
        details: `Administrator reopened Store Issue Note ${issue.issueNumber} as DRAFT.`,
        reason,
      });
    });
    return this.findMaterialIssueById(id);
  }

  /** Administrator: delete any Store Issue Note (moved to the Recycle Bin). A POSTED note is fully reversed first. */
  async adminDeleteMaterialIssue(
    id: string,
    reasonInput: string,
    ctx: StoreActorContext,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can delete a posted Store Issue Note.');
    const reason = this.requireReason(reasonInput);
    const issue = await this.findMaterialIssueById(id, companyId, allowedDivisionIds);

    await this.materialIssueRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(MaterialIssue);
      const locked = await repo.createQueryBuilder('mi').setLock('pessimistic_write').where('mi.id = :id', { id }).getOne();
      if (!locked) throw new NotFoundException(`Material issue ${id} not found`);
      const previousStatus = locked.status;
      if (previousStatus === 'POSTED') {
        await this.reversePostedIssue(manager, locked, ctx.userId, reason);
      }
      await repo.update(locked.id, {
        status: previousStatus === 'POSTED' ? 'CANCELLED' : locked.status,
        ...(previousStatus === 'POSTED' ? { cancelledBy: ctx.userId || null, cancelledAt: new Date() } : {}),
        deletedAt: new Date(),
        deletedBy: ctx.userId || null,
        updatedBy: ctx.userId || null,
      } as any);
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_DELETE',
        targetType: 'STORE_ISSUE_NOTE',
        targetId: locked.id,
        targetName: locked.issueNumber,
        previousStatus,
        details:
          previousStatus === 'POSTED'
            ? `Administrator deleted posted Store Issue Note ${locked.issueNumber} after reversing its stock and GL consumption journal.`
            : `Administrator deleted Store Issue Note ${locked.issueNumber}.`,
        reason,
      });
    });
    return { id: issue.id, issueNumber: issue.issueNumber, deleted: true };
  }

  /**
   * Apply the stock movements of a Material Return's lines (usable stock back
   * into the store at cost; scrap / damaged items into the scrap or quarantine
   * pool only). Shared by first posting and by an Administrator's posted edit.
   */
  private async applyReturnLines(
    manager: EntityManager,
    locked: MaterialReturn,
    lines: MaterialReturnLine[],
    warehouseId: string,
    userId: string | null | undefined,
    noteSuffix = '',
  ): Promise<void> {
    for (const line of lines) {
      const qty = Number(line.quantity || 0);
      if (qty <= 0) continue;

      const { postQty, postUomId } = await this.convertToBaseUom(manager, line.itemId, line.uomId, qty);
      const cond = (line.conditionCode || locked.conditionCode || 'GOOD').toUpperCase();
      const isUsable = cond === 'GOOD' || cond === 'REUSABLE';

      if (!isUsable) {
        // Scrap / damaged items never re-enter usable stock: they go to the
        // scrap or quarantine pool only and carry no stock_ledger movement,
        // so the ledger always equals on-hand (C2).
        const pool: 'scrap' | 'quarantine' = cond === 'DAMAGED' || cond === 'QUARANTINE' ? 'quarantine' : 'scrap';
        await this.addToScrapOrQuarantinePool(manager, locked.companyId, line.itemId, warehouseId, postUomId, postQty, pool);
        continue;
      }

      // Value the return at the cost it was issued at (when linked to a SIN),
      // otherwise at the store's current weighted average cost.
      let baseUnitCost = 0;
      if (locked.issueId) {
        const issued: Array<{ unit_cost: string | number | null }> = await manager.query(
          `SELECT unit_cost FROM stock_ledger
            WHERE company_id = $1 AND reference_type = 'MATERIAL_ISSUE' AND reference_id = $2
              AND item_id = $3 AND direction = 'OUT' AND COALESCE(unit_cost, 0) > 0
            ORDER BY created_at DESC LIMIT 1`,
          [locked.companyId, locked.issueId, line.itemId],
        );
        baseUnitCost = Number(issued?.[0]?.unit_cost || 0);
      }
      if (!(baseUnitCost > 0)) {
        baseUnitCost = await this.resolveStoreUnitCost(manager, locked.companyId, line.itemId, warehouseId);
      }

      await this.stockLedgerService.create(
        {
          companyId: locked.companyId,
          transactionType: 'MATERIAL_RETURN',
          transactionDate: documentTransactionDate(locked.returnDate),
          itemId: line.itemId,
          warehouseId,
          batchId: line.batchId || undefined,
          quantity: postQty,
          unitCost: baseUnitCost > 0 ? baseUnitCost : null,
          totalCost: baseUnitCost > 0 ? Number((postQty * baseUnitCost).toFixed(4)) : null,
          uomId: postUomId,
          direction: 'IN',
          referenceType: 'MATERIAL_RETURN',
          referenceId: locked.id,
          referenceNumber: locked.returnNumber,
          notes: `Material return ${locked.returnNumber} [${cond}]${postQty !== qty ? ` (${qty} converted to ${postQty})` : ''}${noteSuffix}`,
          createdBy: userId || undefined,
          divisionId: locked.divisionId,
          sectionId: locked.sectionId,
          departmentId: locked.departmentId || locked.fromDepartmentId,
        },
        manager,
      );
      await this.inventoryBalanceService.updateBalance(
        locked.companyId, line.itemId, warehouseId, null, line.batchId, postUomId, postQty, 'IN', manager,
      );
    }
  }

  /** Undo the scrap / quarantine pool entries a posted return added. */
  private async reverseReturnPools(
    manager: EntityManager,
    locked: MaterialReturn,
    lines: MaterialReturnLine[],
    warehouseId: string,
  ): Promise<void> {
    for (const line of lines) {
      const qty = Number(line.quantity || 0);
      if (qty <= 0) continue;
      const cond = (line.conditionCode || locked.conditionCode || 'GOOD').toUpperCase();
      if (cond === 'GOOD' || cond === 'REUSABLE') continue;
      const pool = cond === 'DAMAGED' || cond === 'QUARANTINE' ? 'quarantineQty' : 'scrapQty';
      const conv = await this.convertToBaseUom(manager, line.itemId, line.uomId, qty);
      const balRepo = manager.getRepository(InventoryBalance);
      const bal = await balRepo.findOne({
        where: { companyId: locked.companyId, itemId: line.itemId, warehouseId },
        lock: { mode: 'pessimistic_write' },
      });
      if (bal) {
        (bal as any)[pool] = Math.max(0, Number((bal as any)[pool] || 0) - conv.postQty);
        await balRepo.save(bal);
      }
    }
  }

  private async returnWarehouseId(manager: EntityManager, storeId: string | null | undefined): Promise<string> {
    const store = storeId ? await manager.getRepository(Store).findOne({ where: { id: storeId } }) : null;
    if (!store?.warehouseId) {
      throw new BadRequestException('Return store has no linked warehouse; cannot post inventory');
    }
    return store.warehouseId;
  }

  /** Full reversal of a POSTED Material Return (stock, pools and GL) inside `manager`'s transaction. */
  private async reversePostedReturn(
    manager: EntityManager,
    locked: MaterialReturn,
    userId: string | null | undefined,
    reason: string,
  ): Promise<void> {
    const warehouseId = await this.returnWarehouseId(manager, locked.storeId);
    const lines = await manager.getRepository(MaterialReturnLine).find({
      where: { returnId: locked.id },
      order: { lineNumber: 'ASC' },
    });
    await this.reverseDocumentStock(manager, {
      companyId: locked.companyId,
      referenceType: 'MATERIAL_RETURN',
      documentId: locked.id,
      documentNumber: locked.returnNumber,
      userId,
      note: `Reversal of Material Return ${locked.returnNumber}: ${reason}`,
      divisionId: locked.divisionId,
      sectionId: locked.sectionId,
      departmentId: locked.departmentId || locked.fromDepartmentId,
    });
    await this.reverseReturnPools(manager, locked, lines, warehouseId);
    await this.syncStoreDocumentGl(
      manager,
      'RETURN',
      {
        id: locked.id,
        companyId: locked.companyId,
        number: locked.returnNumber,
        date: locked.returnDate,
        divisionId: locked.divisionId,
        departmentId: locked.departmentId || locked.fromDepartmentId,
        warehouseId,
      },
      userId,
      reason,
    );
  }

  /** Administrator: cancel any Material Return. A POSTED return is fully reversed (stock + GL) first. */
  async adminCancelMaterialReturn(
    id: string,
    reasonInput: string,
    ctx: StoreActorContext,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can cancel a posted Material Return.');
    const reason = this.requireReason(reasonInput);
    const record = await this.findMaterialReturnById(id, companyId, allowedDivisionIds);
    if (record.status === 'CANCELLED') throw new BadRequestException('This Material Return is already cancelled.');

    await this.materialReturnRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(MaterialReturn);
      const locked = await repo.createQueryBuilder('mr').setLock('pessimistic_write').where('mr.id = :id', { id }).getOne();
      if (!locked) throw new NotFoundException(`Material return ${id} not found`);
      const previousStatus = locked.status;
      if (previousStatus === 'CANCELLED') throw new BadRequestException('This Material Return is already cancelled.');
      if (previousStatus === 'POSTED') {
        await this.reversePostedReturn(manager, locked, ctx.userId, reason);
      }
      await repo.update(locked.id, {
        status: 'CANCELLED',
        cancelledBy: ctx.userId || null,
        cancelledAt: new Date(),
        updatedBy: ctx.userId || null,
      } as any);
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_CANCEL',
        targetType: 'STORE_MATERIAL_RETURN',
        targetId: locked.id,
        targetName: locked.returnNumber,
        previousStatus,
        details:
          previousStatus === 'POSTED'
            ? `Administrator cancelled posted Material Return ${locked.returnNumber}; returned stock taken back out and GL journal reversed.`
            : `Administrator cancelled Material Return ${locked.returnNumber}.`,
        reason,
      });
    });
    return this.findMaterialReturnById(id);
  }

  /** Administrator: reopen a CANCELLED Material Return as DRAFT. */
  async adminReopenMaterialReturn(
    id: string,
    reasonInput: string,
    ctx: StoreActorContext,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can reopen a Material Return.');
    const reason = this.requireReason(reasonInput);
    const record = await this.findMaterialReturnById(id, companyId, allowedDivisionIds);
    if (record.status !== 'CANCELLED') {
      throw new BadRequestException('Only a cancelled Material Return can be reopened.');
    }
    await this.materialReturnRepo.manager.transaction(async (manager) => {
      await manager.getRepository(MaterialReturn).update(id, {
        status: 'DRAFT',
        cancelledBy: null,
        cancelledAt: null,
        postedBy: null,
        postedAt: null,
        updatedBy: ctx.userId || null,
      } as any);
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_REOPEN',
        targetType: 'STORE_MATERIAL_RETURN',
        targetId: record.id,
        targetName: record.returnNumber,
        previousStatus: 'CANCELLED',
        details: `Administrator reopened Material Return ${record.returnNumber} as DRAFT.`,
        reason,
      });
    });
    return this.findMaterialReturnById(id);
  }

  /** Administrator: delete any Material Return (moved to the Recycle Bin). A POSTED return is fully reversed first. */
  async adminDeleteMaterialReturn(
    id: string,
    reasonInput: string,
    ctx: StoreActorContext,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    this.assertStoreAdmin(ctx, 'Only an Administrator can delete a posted Material Return.');
    const reason = this.requireReason(reasonInput);
    const record = await this.findMaterialReturnById(id, companyId, allowedDivisionIds);

    await this.materialReturnRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(MaterialReturn);
      const locked = await repo.createQueryBuilder('mr').setLock('pessimistic_write').where('mr.id = :id', { id }).getOne();
      if (!locked) throw new NotFoundException(`Material return ${id} not found`);
      const previousStatus = locked.status;
      if (previousStatus === 'POSTED') {
        await this.reversePostedReturn(manager, locked, ctx.userId, reason);
      }
      await repo.update(locked.id, {
        status: previousStatus === 'POSTED' ? 'CANCELLED' : locked.status,
        ...(previousStatus === 'POSTED' ? { cancelledBy: ctx.userId || null, cancelledAt: new Date() } : {}),
        deletedAt: new Date(),
        deletedBy: ctx.userId || null,
        updatedBy: ctx.userId || null,
      } as any);
      await this.auditStore(manager, ctx, {
        action: 'ADMIN_OVERRIDE_DELETE',
        targetType: 'STORE_MATERIAL_RETURN',
        targetId: locked.id,
        targetName: locked.returnNumber,
        previousStatus,
        details:
          previousStatus === 'POSTED'
            ? `Administrator deleted posted Material Return ${locked.returnNumber} after reversing its stock and GL journal.`
            : `Administrator deleted Material Return ${locked.returnNumber}.`,
        reason,
      });
    });
    return { id: record.id, returnNumber: record.returnNumber, deleted: true };
  }

  /**
   * Stock vs Ledger reconciliation for the stores the caller can see (C2):
   * per item and store warehouse, the net of `stock_ledger` against
   * `inventory_balances.on_hand`. `drifted` lists every pair that differs.
   */
  // ==================== MAINTENANCE JOB CARD INTEGRATION ====================

  /**
   * C1: issue a spare part from Store for a Maintenance job card, inside the
   * caller's transaction. Creates a Store Issue Note (one line, linked to the
   * machine) and posts it exactly like a Store user would: stock OUT at
   * valuation cost, inventory balance, machine tool runs and the GL journal
   * (DR 5600 Repairs & Maintenance / CR 1210 Inventory). Any failure (not a
   * Store Item, no stock, no warehouse) rolls the whole job card change back.
   */
  async issueForMaintenanceTx(manager: EntityManager, p: MaintenanceIssueParams): Promise<MaintenanceIssueResult> {
    const qty = Number(p.quantity || 0);
    if (!(qty > 0)) throw new BadRequestException('Quantity must be greater than zero.');
    await this.assertMaintenanceMaterials(manager, [p.itemId]);

    const store = await manager.getRepository(Store).findOne({ where: { id: p.storeId } });
    if (!store) throw new NotFoundException('The selected Store was not found.');
    if ((store as any).companyId && (store as any).companyId !== p.companyId) {
      throw new BadRequestException('The selected Store does not belong to this company.');
    }
    if (!store.warehouseId) {
      throw new BadRequestException('The selected Store has no linked warehouse, so stock cannot be issued from it.');
    }
    const item = await manager.getRepository(Item).findOne({ where: { id: p.itemId } });
    if (!item) throw new NotFoundException('The selected Store Item was not found in the Item Master.');
    const uomId = p.uomId || (item as any).baseUomId || (item as any).uomId;
    if (!uomId) throw new BadRequestException('The selected Store Item has no unit of measure.');

    const issueDate = new Date().toISOString().slice(0, 10);
    const issueNumber = `SIN-${issueDate.replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
    const issueRepo = manager.getRepository(MaterialIssue);
    const header = await issueRepo.save(
      issueRepo.create({
        companyId: p.companyId,
        divisionId: p.divisionId ?? null,
        sectionId: p.sectionId ?? null,
        departmentId: p.departmentId ?? null,
        issueNumber,
        issueDate,
        storeId: store.id,
        issuedToDepartmentId: p.departmentId ?? null,
        issuedBy: p.userId || null,
        referenceDocument: `${MAINTENANCE_SIN_REFERENCE_PREFIX} ${p.jobCardNo}`.slice(0, 200),
        remarks: (p.remarks || `Spare part issued for Maintenance job card ${p.jobCardNo}`).slice(0, 1000),
        status: 'DRAFT',
        createdBy: p.userId,
      } as any) as unknown as MaterialIssue,
    );
    const lineRepo = manager.getRepository(MaterialIssueLine);
    const line = await lineRepo.save(
      lineRepo.create({
        issueId: header.id,
        lineNumber: 1,
        itemId: p.itemId,
        quantity: qty,
        uomId,
        machineId: p.machineId,
        remarks: `Job Card ${p.jobCardNo}`,
      } as any) as unknown as MaterialIssueLine,
    );

    await this.postIssueInTx(manager, header.id, store.warehouseId, p.userId, { userId: p.userId, isAdmin: false }, null, true);

    const posted = await lineRepo.findOne({ where: { id: line.id } });
    const unitCost = Number(posted?.unitCost || 0) > 0 ? Number(posted!.unitCost) : null;
    const totalCost =
      Number(posted?.totalCost || 0) > 0
        ? Number(posted!.totalCost)
        : unitCost !== null
        ? Number((unitCost * qty).toFixed(4))
        : null;
    return {
      issueId: header.id,
      issueNumber,
      lineId: line.id,
      warehouseId: store.warehouseId,
      uomId,
      unitCost,
      totalCost,
    };
  }

  /**
   * C2: fully reverse a Store Issue Note raised from a Maintenance job card,
   * inside the caller's transaction: stock back into the store at the same
   * value, tool runs voided, GL journal reversed, the note CANCELLED and an
   * activity_logs row written. A note that is already cancelled is left as is.
   */
  async reverseMaintenanceIssueTx(
    manager: EntityManager,
    issueId: string,
    reason: string,
    ctx: StoreActorContext,
    jobCardNo: string,
  ): Promise<boolean> {
    const repo = manager.getRepository(MaterialIssue);
    const locked = await repo
      .createQueryBuilder('mi')
      .setLock('pessimistic_write')
      .where('mi.id = :id', { id: issueId })
      .getOne();
    if (!locked) throw new NotFoundException('The Store Issue Note linked to this spare part was not found.');
    if (locked.status === 'CANCELLED') return false;
    const previousStatus = locked.status;
    if (previousStatus === 'POSTED') {
      await this.reversePostedIssue(manager, locked, ctx.userId, reason);
    }
    await repo.update(locked.id, {
      status: 'CANCELLED',
      cancelledBy: ctx.userId || null,
      cancelledAt: new Date(),
      updatedBy: ctx.userId || null,
    } as any);
    await this.auditStore(manager, ctx, {
      action: 'MAINTENANCE_SIN_REVERSED',
      targetType: 'STORE_ISSUE_NOTE',
      targetId: locked.id,
      targetName: locked.issueNumber,
      previousStatus,
      details: `Store Issue Note ${locked.issueNumber} reversed from Maintenance job card ${jobCardNo}; stock returned to store and GL journal reversed.`,
      reason,
    });
    return true;
  }

  /**
   * C1: posted Store Issue Note lines issued to `machineId` that no active job
   * card spare part is linked to yet. Linking one records its cost on the job
   * card without moving stock a second time.
   */
  async findLinkableIssueLinesForMachine(
    manager: EntityManager,
    companyId: string,
    machineId: string,
    lineId?: string,
  ): Promise<any[]> {
    const params: any[] = [companyId, machineId];
    let lineFilter = '';
    if (lineId) {
      params.push(lineId);
      lineFilter = `AND l.id = $${params.length}`;
    }
    const rows: any[] = await manager.query(
      `SELECT l.id AS "lineId", mi.id AS "issueId", mi.issue_number AS "issueNumber", mi.issue_date AS "issueDate",
              mi.store_id AS "storeId", s.store_name AS "storeName", l.item_id AS "itemId", i.item_code AS "itemCode",
              i.name AS "itemName", l.quantity, l.uom_id AS "uomId", u.code AS "uomCode",
              l.unit_cost AS "unitCost", l.total_cost AS "totalCost"
         FROM material_issue_lines l
         JOIN material_issues mi ON mi.id = l.issue_id
         LEFT JOIN stores s ON s.id = mi.store_id
         LEFT JOIN items i ON i.id = l.item_id
         LEFT JOIN uoms u ON u.id = l.uom_id
        WHERE mi.company_id = $1 AND l.machine_id = $2
          AND mi.status = 'POSTED' AND mi.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM maintenance_job_card_parts p
             WHERE p.store_issue_line_id = l.id AND p.deleted_at IS NULL
          )
          ${lineFilter}
        ORDER BY mi.issue_date DESC, mi.issue_number DESC
        LIMIT 100`,
      params,
    );
    return rows || [];
  }

  async getStockReconciliation(
    companyId: string,
    query?: { storeId?: string },
    allowedDivisionIds?: DivisionAccess,
  ) {
    const storeQb = this.storeRepo.createQueryBuilder('s').where('s.company_id = :companyId', { companyId });
    if (query?.storeId) storeQb.andWhere('s.id = :storeId', { storeId: query.storeId });
    applyDivisionScopeFilter(storeQb as any, 's.division_id', allowedDivisionIds);
    const stores = await storeQb.getMany();
    const warehouseIds = Array.from(new Set(stores.map((s) => s.warehouseId).filter(Boolean))) as string[];
    if (warehouseIds.length === 0) {
      return { checkedAt: new Date().toISOString(), pairs: 0, inSync: 0, driftCount: 0, drifted: [] };
    }

    const rows: Array<{
      item_id: string;
      warehouse_id: string;
      item_code: string | null;
      item_name: string | null;
      warehouse_name: string | null;
      ledger_qty: string | number;
      on_hand: string | number;
    }> = await this.storeRepo.manager.query(
      `WITH l AS (
         SELECT item_id, warehouse_id, SUM(CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END) AS ledger_qty
           FROM stock_ledger
          WHERE company_id = $1 AND warehouse_id = ANY($2::uuid[])
            AND transaction_type NOT IN ('MATERIAL_RETURN_SCRAP', 'PRODUCTION_SCRAP')
          GROUP BY item_id, warehouse_id
       ), b AS (
         SELECT item_id, warehouse_id, SUM(on_hand) AS on_hand
           FROM inventory_balances
          WHERE company_id = $1 AND warehouse_id = ANY($2::uuid[])
          GROUP BY item_id, warehouse_id
       )
       SELECT COALESCE(l.item_id, b.item_id) AS item_id,
              COALESCE(l.warehouse_id, b.warehouse_id) AS warehouse_id,
              i.item_code, i.name AS item_name, w.name AS warehouse_name,
              COALESCE(l.ledger_qty, 0) AS ledger_qty,
              COALESCE(b.on_hand, 0) AS on_hand
         FROM l
         FULL JOIN b ON b.item_id = l.item_id AND b.warehouse_id = l.warehouse_id
         LEFT JOIN items i ON i.id = COALESCE(l.item_id, b.item_id)
         LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, b.warehouse_id)
        WHERE ${storeItemCondition()}`,
      [companyId, warehouseIds],
    );

    const drifted = (rows || [])
      .map((r) => {
        const ledgerQty = Number(Number(r.ledger_qty || 0).toFixed(4));
        const onHand = Number(Number(r.on_hand || 0).toFixed(4));
        return {
          itemId: r.item_id,
          itemCode: r.item_code,
          itemName: r.item_name,
          warehouseId: r.warehouse_id,
          warehouseName: r.warehouse_name,
          ledgerQty,
          onHand,
          difference: Number((onHand - ledgerQty).toFixed(4)),
        };
      })
      .filter((r) => Math.abs(r.difference) > 0.0001)
      .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference));

    const pairs = rows?.length || 0;
    return {
      checkedAt: new Date().toISOString(),
      pairs,
      inSync: pairs - drifted.length,
      driftCount: drifted.length,
      drifted,
    };
  }

  // ==================== DASHBOARD ====================

  async getDashboard(companyId: string, allowedDivisionIds?: DivisionAccess) {
    // PROMPT #27 — the store dashboard is a roll-up of division-scoped
    // documents. A restricted caller must not see another division's pending
    // approvals or today's issues/returns in their tile counts, so every count
    // below is scoped rather than company-wide.
    const totalStores = await this.storeRepo.count({
      where: narrowWhereByDivision({ companyId, status: 'ACTIVE' }, 'divisionId', allowedDivisionIds),
    });
    const storeItemQb = this.storeItemRepo.createQueryBuilder('si')
      .innerJoin('si.store', 's')
      .where('s.company_id = :companyId', { companyId });
    applyDivisionScopeFilter(storeItemQb as any, 's.division_id', allowedDivisionIds);
    const totalStoreItems = await storeItemQb.getCount();

    const pendingRequests = await this.materialRequestRepo.count({
      where: narrowWhereByDivision({ companyId, status: 'SUBMITTED' }, 'divisionId', allowedDivisionIds),
    });

    const pendingApprovals = await this.materialRequestRepo.count({
      where: narrowWhereByDivision({ companyId, status: 'SUBMITTED' }, 'divisionId', allowedDivisionIds),
    });

    const pendingPrConversion = await this.materialRequestRepo.count({
      where: narrowWhereByDivision({ companyId, status: 'APPROVED' }, 'divisionId', allowedDivisionIds),
    });

    const pendingEta = await this.materialRequestRepo.count({
      where: narrowWhereByDivision({ companyId, etaPending: true }, 'divisionId', allowedDivisionIds),
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const todayIssueQb = this.materialIssueRepo.createQueryBuilder('mi')
      .where('mi.company_id = :companyId', { companyId })
      .andWhere('mi.issue_date >= :today', { today: today.toISOString().split('T')[0] });
    applyDivisionScopeFilter(todayIssueQb as any, 'mi.division_id', allowedDivisionIds);
    const todayIssues = await todayIssueQb.getCount();

    const todayReturnQb = this.materialReturnRepo.createQueryBuilder('mr')
      .where('mr.company_id = :companyId', { companyId })
      .andWhere('mr.return_date >= :today', { today: today.toISOString().split('T')[0] });
    applyDivisionScopeFilter(todayReturnQb as any, 'mr.division_id', allowedDivisionIds);
    const todayReturns = await todayReturnQb.getCount();

    return {
      totalStores,
      totalStoreItems,
      pendingRequests,
      pendingApprovals,
      pendingPrConversion,
      pendingEta,
      todayIssues,
      todayReturns,
    };
  }
}
