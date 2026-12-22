import { Injectable, BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, In } from 'typeorm';
import { Store } from '../entities/store.entity';
import { StoreItem } from '../entities/store-item.entity';
import { MaterialRequest } from '../entities/material-request.entity';
import { StoreReplenishment } from '../entities/store-replenishment.entity';
import { OPEN_REQUEST_LINE_SQL, OpenOrder, StoreReorderService } from '../../procurement/services/store-reorder.service';
import { StoreService } from './store.service';
import {
  assertDivisionInScope,
  isUnrestricted,
  toDivisionList,
  DivisionAccess,
} from '../../../common/division-scope.util';
import { storeItemCondition } from '../../../common/store-item-scope.util';
import { lowStockThresholdFactor } from '../../../common/utils/company-settings.util';

const SYSTEM_ACTOR_USERNAME = 'system.replenishment';
/** Purchase orders that are placed. A draft or submitted order still counts as pending purchase. */
const PLACED_PO_STATUSES = ['APPROVED', 'PARTIALLY_RECEIVED'];
const PENDING_RECEIPT_GRN_STATUSES = ['RECEIVED', 'INSPECTION', 'ACCEPTED', 'PARTIALLY_ACCEPTED'];

/** Open requisitions and purchase orders for one item, in the item's base unit. */
interface ProcurementCoverage {
  prOutstanding: number;
  poOutstanding: number;
  /** Open orders in another unit. They cannot be compared with the shortage. */
  otherUnitOrders: OpenOrder[];
  pr: { id: string; code: string } | null;
  po: { id: string; code: string; expectedDeliveryDate: string | null } | null;
}

interface PipelineResult extends ProcurementCoverage {
  onHand: number;
  reserved: number;
  available: number;
  uomId: string | null;
  pendingMrQty: number;
  pendingReceipt: number;
  postedReceiptCount: number;
  hasActiveMr: boolean;
  mr: {
    id: string;
    status: string;
    hasGmApproval: boolean;
    expectedDeliveryDate: string | null;
    poNumber: string | null;
    requestNumber: string;
    prId: string | null;
    prNumber: string | null;
    poId: string | null;
    poExpectedDelivery: string | null;
  } | null;
}

@Injectable()
export class ReplenishmentService {
  private readonly logger = new Logger(ReplenishmentService.name);

  constructor(
    @InjectRepository(Store)
    private readonly storeRepo: Repository<Store>,
    @InjectRepository(StoreItem)
    private readonly storeItemRepo: Repository<StoreItem>,
    @InjectRepository(StoreReplenishment)
    private readonly replenishmentRepo: Repository<StoreReplenishment>,
    @InjectRepository(MaterialRequest)
    private readonly materialRequestRepo: Repository<MaterialRequest>,
    private readonly storeReorderService: StoreReorderService,
    private readonly storeService: StoreService,
    private readonly dataSource: DataSource,
  ) {}

  // ==================== PUBLIC API ====================

  async runReplenishmentCheck(
    options: {
      companyId?: string;
      userId?: string;
      autoCreateMr?: boolean;
      allowedDivisionIds?: DivisionAccess;
    } = {},
  ) {
    const runReference = `RUN-${Date.now()}`;
    const companyIds = options.companyId
      ? [options.companyId]
      : (await this.dataSource.query<{ id: string }[]>(`SELECT id FROM companies WHERE status = 'ACTIVE'`)).map((c) => c.id);

    // When the check runs without an authenticated caller (the scheduled
    // processor), resolve the dedicated system service actor so created_by /
    // updated_by are always a real, valid erp_users id — never ''.
    const actorId =
      options.userId || (options.autoCreateMr !== false ? await this.resolveSystemActor() : null);

    let createdRequests = 0;
    let checkedRows = 0;

    // PROMPT #27 — this is a WRITE path: it auto-creates material requests.
    // A caller restricted to one division must not be able to trigger creation
    // of replenishment rows for every other division in the company, so the
    // store selection is narrowed to the caller's own divisions. An empty
    // effective scope selects no stores at all rather than all of them.
    const allowedDivisionIds = options.allowedDivisionIds;
    const divisionWhere = isUnrestricted(allowedDivisionIds)
      ? undefined
      : { divisionId: toDivisionList(allowedDivisionIds).length
            ? In(toDivisionList(allowedDivisionIds))
            : In([]) };

    for (const companyId of companyIds) {
      const activeDivisionRows = await this.dataSource.query<{ id: string }[]>(
        `SELECT id FROM divisions WHERE company_id = $1 AND is_active = true AND status = 'ACTIVE'`,
        [companyId],
      );
      const activeDivisionIds = new Set(activeDivisionRows.map((d) => d.id));

      const stores = await this.storeRepo.find({
        where: {
          companyId,
          status: 'ACTIVE' as any,
          ...(divisionWhere ? { divisionId: divisionWhere as any } : {}),
        },
      });
      for (const store of stores) {
        if (store.divisionId && !activeDivisionIds.has(store.divisionId)) {
          continue;
        }
        const storeItems = await this.storeItemRepo.find({ where: { storeId: store.id, status: 'ACTIVE' as any } });
        for (const storeItem of storeItems) {
          checkedRows += 1;
          try {
            const created = await this.checkStoreItem(companyId, store, storeItem, {
              userId: actorId,
              runReference,
              autoCreateMr: options.autoCreateMr !== false,
            });
            if (created) createdRequests += 1;
          } catch (error) {
            this.logger.error(
              `Replenishment check failed store=${store.id} item=${storeItem.itemId}: ${(error as Error).message}`,
            );
          }
        }
      }
    }

    return {
      runReference,
      companiesProcessed: companyIds.length,
      rowsChecked: checkedRows,
      requestsAutoCreated: createdRequests,
    };
  }

  async getQueue(
    companyId: string,
    filters: {
      status?: string;
      statuses?: string;
      storeId?: string;
      divisionId?: string;
      itemId?: string;
      search?: string;
      page?: number;
      limit?: number;
    } = {},
    allowedDivisionIds?: DivisionAccess,
  ) {
    const { page = 1, limit = 20 } = filters;
    const where: string[] = ['r.company_id = $1'];
    const params: any[] = [companyId];

    const push = (sql: string, value: any) => {
      where.push(sql);
      params.push(value);
    };

    if (filters.status) {
      push(`r.status = $${params.length + 1}`, filters.status);
    }
    if (filters.statuses) {
      const list = filters.statuses.split(',').map((s) => s.trim()).filter(Boolean);
      if (list.length) {
        params.push(list);
        where.push(`r.status = ANY($${params.length})`);
      }
    }
    if (filters.storeId) push(`r.store_id = $${params.length + 1}`, filters.storeId);
    if (filters.divisionId) push(`r.division_id = $${params.length + 1}`, filters.divisionId);
    if (filters.itemId) push(`r.item_id = $${params.length + 1}`, filters.itemId);
    // Low Stock / Reorder is a Store Department queue: only Item Master Store Items.
    where.push(storeItemCondition());
    // PROMPT #27 — server-authoritative division scope for this raw-SQL query.
    // Applied after every client filter so the response can never exceed the
    // caller's own divisions. An empty effective set becomes `1 = 0` (no rows)
    // rather than an empty `= ANY(...)`, which would match everything.
    if (!isUnrestricted(allowedDivisionIds)) {
      const ids = toDivisionList(allowedDivisionIds);
      if (ids.length === 0) {
        where.push('1 = 0');
      } else {
        params.push(ids);
        where.push(`r.division_id = ANY($${params.length})`);
      }
    }
    if (filters.search) {
      push(
        `(i.item_code ILIKE $${params.length + 1} OR i.name ILIKE $${params.length + 1} OR s.store_name ILIKE $${params.length + 1})`,
        `%${filters.search}%`,
      );
    }

    const whereSql = where.join(' AND ');
    const totalRow = await this.dataSource.query(
      `SELECT COUNT(*)::int AS total
         FROM store_replenishments r
         JOIN stores s ON s.id = r.store_id
         JOIN items i ON i.id = r.item_id
        WHERE ${whereSql}`,
      params,
    );

    const orderBy = `
      CASE r.status
        WHEN 'OVERDUE' THEN 1
        WHEN 'LOW_STOCK' THEN 2
        WHEN 'REORDER_REQUIRED' THEN 3
        WHEN 'MANAGER_APPROVAL' THEN 4
        WHEN 'GM_APPROVAL' THEN 5
        WHEN 'PR_PENDING' THEN 6
        WHEN 'ORDERED' THEN 7
        WHEN 'PARTIALLY_RECEIVED' THEN 8
        WHEN 'RECEIVED' THEN 9
        WHEN 'DEFERRED' THEN 10
        WHEN 'CANCELLED' THEN 11
        ELSE 12
      END ASC,
      (COALESCE(r.available, 0) - COALESCE(r.reorder_level, 0)) ASC`;

    const data: any[] = await this.dataSource.query(
      `SELECT r.id, r.company_id AS "companyId", r.store_id AS "storeId",
              r.store_item_id AS "storeItemId", r.item_id AS "itemId",
              r.warehouse_id AS "warehouseId", r.division_id AS "divisionId",
              r.section_id AS "sectionId", r.department_id AS "departmentId",
              r.uom_id AS "uomId",
              COALESCE(r.on_hand, 0) AS "onHand", COALESCE(r.reserved, 0) AS "reserved",
              COALESCE(r.available, 0) AS "available",
              COALESCE(r.minimum_stock, 0) AS "minimumStock",
              COALESCE(r.reorder_level, 0) AS "reorderLevel",
              COALESCE(r.maximum_stock, 0) AS "maximumStock",
              r.reorder_quantity AS "reorderQuantity",
              COALESCE(r.required_quantity, 0) AS "requiredQuantity",
              COALESCE(r.already_in_procurement, 0) AS "alreadyInProcurement",
              COALESCE(r.pending_receipt, 0) AS "pendingReceipt",
              COALESCE(r.remaining_requirement, 0) AS "remainingRequirement",
              r.status, r.source, r.auto_create_mr AS "autoCreateMr",
              r.material_request_id AS "materialRequestId",
              r.material_request_number AS "materialRequestNumber",
              r.pr_id AS "prId", r.pr_number AS "prNumber",
              r.po_id AS "poId", r.po_number AS "poNumber",
              r.expected_delivery_date AS "expectedDeliveryDate",
              r.overdue_since AS "overdueSince",
              r.deferred, r.deferred_until AS "deferredUntil",
              r.deferred_reason AS "deferredReason",
              r.cancelled, r.cancelled_at AS "cancelledAt",
              r.cancelled_by AS "cancelledBy", r.cancel_reason AS "cancelReason",
              r.adjusted_quantity AS "adjustedQuantity",
              r.adjusted_reason AS "adjustedReason",
              r.last_checked_at AS "lastCheckedAt",
              i.item_code AS "itemCode", i.name AS "itemName",
              s.store_code AS "storeCode", s.store_name AS "storeName",
              s.store_type AS "storeType",
              u.code AS "uomCode",
              d.name AS "divisionName", sec.name AS "sectionName",
              dep.name AS "departmentName", w.name AS "warehouseName"
         FROM store_replenishments r
         JOIN stores s ON s.id = r.store_id
         JOIN items i ON i.id = r.item_id
         LEFT JOIN uoms u ON u.id = r.uom_id
         LEFT JOIN divisions d ON d.id = r.division_id
         LEFT JOIN sections sec ON sec.id = r.section_id
         LEFT JOIN departments dep ON dep.id = r.department_id
         LEFT JOIN warehouses w ON w.id = r.warehouse_id
        WHERE ${whereSql}
        ORDER BY ${orderBy}
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit],
    );

    return {
      data,
      total: Number(totalRow[0]?.total) || 0,
      page,
      limit,
    };
  }

  async getKpis(companyId: string, allowedDivisionIds?: DivisionAccess) {
    // PROMPT #27 — the KPI tiles are a roll-up of division-scoped rows, so a
    // restricted caller must not see another division's counts. Not
    // `includeUnassigned`: an unattributed replenishment row belongs to no
    // division and therefore to no restricted caller.
    const scopeIds = isUnrestricted(allowedDivisionIds) ? null : toDivisionList(allowedDivisionIds);
    const rows = scopeIds === null
      ? await this.dataSource.query<{ status: string; cnt: number }[]>(
        `SELECT r.status, COUNT(*)::int AS cnt FROM store_replenishments r JOIN items i ON i.id = r.item_id
          WHERE r.company_id = $1 AND ${storeItemCondition()} GROUP BY r.status`,
        [companyId],
      )
      : scopeIds.length === 0
        ? []
        : await this.dataSource.query<{ status: string; cnt: number }[]>(
          `SELECT r.status, COUNT(*)::int AS cnt FROM store_replenishments r JOIN items i ON i.id = r.item_id
             WHERE r.company_id = $1 AND r.division_id = ANY($2::uuid[]) AND ${storeItemCondition()} GROUP BY r.status`,
          [companyId, scopeIds],
        );
    const byStatus: Record<string, number> = {};
    let total = 0;
    for (const row of rows) {
      byStatus[row.status] = row.cnt;
      total += row.cnt;
    }

    const count = (s: string) => byStatus[s] || 0;
    const kpis = [
      { key: 'total', label: 'Total Store Items', value: total, color: 'blue' },
      { key: 'lowStock', label: 'Low Stock', value: count('LOW_STOCK'), color: 'red' },
      { key: 'reorderRequired', label: 'Reorder Required', value: count('REORDER_REQUIRED'), color: 'orange' },
      { key: 'prPending', label: 'Pending PR', value: count('PR_PENDING'), color: 'purple' },
      { key: 'pendingManagerApproval', label: 'Pending Manager Approval', value: count('MANAGER_APPROVAL'), color: 'gold' },
      { key: 'pendingGmApproval', label: 'Pending GM Approval', value: count('GM_APPROVAL'), color: 'cyan' },
      { key: 'ordered', label: 'Ordered', value: count('ORDERED'), color: 'geekblue' },
      { key: 'pendingReceipt', label: 'Pending Receipt', value: count('PARTIALLY_RECEIVED'), color: 'green' },
      { key: 'overdue', label: 'Overdue Deliveries', value: count('OVERDUE'), color: 'volcano' },
    ];
    return { kpis, byStatus, total };
  }

  // ==================== MANUAL OVERRIDES (audited) ====================

  async adjustQuantity(id: string, userId: string, dto: { quantity: number; reason: string }, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const row = await this.requireRow(id, companyId, allowedDivisionIds);
    if (row.cancelled) throw new BadRequestException('Cannot adjust a cancelled replenishment');
    if (Number(dto.quantity) < 0) throw new BadRequestException('Adjusted quantity cannot be negative');

    row.adjustedQuantity = Number(dto.quantity);
    row.adjustedReason = dto.reason;
    row.adjustedBy = userId;
    row.adjustedAt = new Date();
    row.overriddenBy = userId;
    row.overriddenAt = new Date();
    row.requiredQuantity = Number(dto.quantity);
    row.remainingRequirement = Math.max(
      0,
      Number(dto.quantity) - Number(row.alreadyInProcurement || 0),
    );
    row.updatedBy = userId;
    return this.replenishmentRepo.save(row);
  }

  async defer(id: string, userId: string, dto: { until?: string; reason: string }, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const row = await this.requireRow(id, companyId, allowedDivisionIds);
    if (row.cancelled) throw new BadRequestException('Cannot defer a cancelled replenishment');

    row.deferred = true;
    row.deferredUntil = dto.until || null;
    row.deferredReason = dto.reason;
    row.overriddenBy = userId;
    row.overriddenAt = new Date();
    row.updatedBy = userId;
    return this.replenishmentRepo.save(row);
  }

  async cancel(id: string, userId: string, dto: { reason: string }, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const row = await this.requireRow(id, companyId, allowedDivisionIds);
    if (row.cancelled) throw new BadRequestException('Replenishment already cancelled');

    row.cancelled = true;
    row.cancelledAt = new Date();
    row.cancelledBy = userId;
    row.cancelReason = dto.reason;
    row.overriddenBy = userId;
    row.overriddenAt = new Date();
    row.updatedBy = userId;
    return this.replenishmentRepo.save(row);
  }

  async unreview(id: string, userId: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const row = await this.requireRow(id, companyId, allowedDivisionIds);
    row.deferred = false;
    row.deferredUntil = null;
    row.deferredReason = null;
    row.cancelled = false;
    row.cancelledAt = null;
    row.cancelledBy = null;
    row.cancelReason = null;
    row.overriddenBy = userId;
    row.overriddenAt = new Date();
    row.updatedBy = userId;
    return this.replenishmentRepo.save(row);
  }

  async createMr(id: string, userId: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const row = await this.requireRow(id, companyId, allowedDivisionIds);
    if (row.cancelled) throw new BadRequestException('Cannot create a request for a cancelled replenishment');
    // A finished, rejected or cancelled request does not stop a new one.
    const activeMr = await this.findActiveMr(row.companyId, row.storeId, row.itemId);
    if (activeMr) {
      throw new BadRequestException(`An active material request (${activeMr.request_number}) already exists for this item`);
    }

    const [item] = await this.dataSource.query<{ base_uom_id: string | null }[]>(
      `SELECT base_uom_id FROM items WHERE id = $1`,
      [row.itemId],
    );
    const uomId = item?.base_uom_id || null;

    // Read again: a requisition may have been raised since the last check.
    const procurement = await this.loadProcurement(row.companyId, row.itemId, row.warehouseId, uomId);
    row.alreadyInProcurement = procurement.prOutstanding + procurement.poOutstanding;
    const effectiveRequired = Number(row.adjustedQuantity ?? row.requiredQuantity ?? 0);
    const qty = Number(Math.max(0, effectiveRequired - row.alreadyInProcurement).toFixed(4));
    row.remainingRequirement = qty;
    if (qty <= 0) {
      throw new BadRequestException(
        row.alreadyInProcurement > 0
          ? 'The required quantity is already on an open purchase requisition or purchase order'
          : 'No remaining requirement to request',
      );
    }

    const requestNumber = await this.nextRequestNumber(row.companyId);
    const created = await this.storeService.createMaterialRequest(
      {
        divisionId: row.divisionId || undefined,
        sectionId: row.sectionId || undefined,
        departmentId: row.departmentId || undefined,
        requestNumber,
        requestDate: this.todayIso(),
        requiredDate: this.addDays(this.todayIso(), 7),
        storeId: row.storeId,
        purpose: `Automatic replenishment - item ${row.itemId}`,
        referenceDocument: `REPLENISH-${row.id.slice(0, 8)}`,
        priority: 'NORMAL',
        lines: [
          {
            itemId: row.itemId,
            requestedQuantity: qty,
            uomId: uomId || undefined,
            requiredDate: this.addDays(this.todayIso(), 7),
            availableStock: Number(row.available || 0),
            minimumStock: Number(row.minimumStock || 0),
            maximumStock: Number(row.maximumStock || 0),
            currentShortage: Math.max(0, Number(row.minimumStock || 0) - Number(row.available || 0)),
            remarks: `Auto-created from replenishment queue (${row.source})`
              + (procurement.otherUnitOrders.length
                ? `. Also on order in another unit: ${this.describeOrders(procurement.otherUnitOrders)}`
                : ''),
          },
        ],
      } as any,
      userId,
    );

    if (row.materialRequestId) {
      // These belong to the previous request. The next check fills them again.
      Object.assign(row, { prId: null, prNumber: null, poId: null, poNumber: null, expectedDeliveryDate: null });
    }
    row.materialRequestId = created.id;
    row.materialRequestNumber = created.requestNumber;
    row.status = 'PR_PENDING';
    row.updatedBy = userId;
    await this.replenishmentRepo.save(row);

    return { ...row, createdRequest: { id: created.id, requestNumber: created.requestNumber, status: created.status } };
  }

  async convertToPr(id: string, userId: string, companyId: string, lineQuantities?: { lineId: string; quantity: number; estimatedUnitPrice?: number }[], allowedDivisionIds?: DivisionAccess) {
    const row = await this.requireRow(id, companyId, allowedDivisionIds);
    if (!row.materialRequestId) {
      throw new BadRequestException('No material request exists yet for this replenishment');
    }

    const request = await this.materialRequestRepo.findOne({ where: { id: row.materialRequestId } });
    if (!request) throw new BadRequestException('Linked material request not found');
    if (request.cancelledAt) throw new BadRequestException('Linked material request is cancelled');
    if (request.rejectedAt) throw new BadRequestException('Linked material request is rejected');

    // Strict approval gate — this endpoint must NOT fabricate approval. If the
    // linked material request has not cleared every required approval step, the
    // conversion is rejected with a business error naming the missing step.
    // Only a genuinely manager-approved AND GM-approved request can be converted.
    if (request.status === 'DRAFT') {
      throw new BadRequestException(
        `Material request ${request.requestNumber} is still DRAFT. Submit it for approval before converting to PR.`,
      );
    }
    if (request.status === 'SUBMITTED') {
      throw new BadRequestException(
        `Material request ${request.requestNumber} is awaiting manager approval. Convert to PR requires manager approval.`,
      );
    }
    if (request.status === 'APPROVED' && !request.gmApprovedAt) {
      throw new BadRequestException(
        `Material request ${request.requestNumber} is manager-approved but is awaiting GM approval. Convert to PR requires GM approval.`,
      );
    }
    if (request.status !== 'APPROVED' || !request.gmApprovedAt) {
      throw new BadRequestException(
        `Material request ${request.requestNumber} cannot be converted to PR in its current status (${request.status}).`,
      );
    }

    await this.storeService.convertRequestToPr(request.id, userId, companyId, { lineQuantities });

    const updated = await this.storeService.findMaterialRequestById(request.id);
    let validPrId = updated.prId;
    if (validPrId) {
      const prCheck = await this.dataSource.query<{ id: string }[]>(
        'SELECT id FROM purchase_requisitions WHERE id = $1 LIMIT 1',
        [validPrId],
      );
      if (!prCheck || prCheck.length === 0) {
        this.logger.warn(`Newly created PR ${validPrId} not yet committed or visible; skipping pr_id constraint lookup.`);
        validPrId = null;
      }
    }
    row.prId = validPrId;
    row.prNumber = validPrId ? updated.prNumber : null;
    row.poId = updated.poId;
    row.poNumber = updated.poNumber;
    row.status = 'PR_PENDING';
    row.updatedBy = userId;
    await this.replenishmentRepo.save(row);

    return { id: row.id, prId: row.prId, prNumber: row.prNumber, materialRequestNumber: row.materialRequestNumber };
  }

  // ==================== INTERNAL ====================

  /**
   * Resolve the dedicated system/service actor used by the scheduled
   * (non-interactive) replenishment processor. The account is created by
   * migration 00057 and MUST NOT be the current user, a random uuid, or a
   * hardcoded user id — it is a legitimate, stable service identity whose ERP
   * user id is looked up at runtime. Returns null when the account is missing
   * so automatic creation is safely skipped instead of storing an invalid id.
   */
  private async resolveSystemActor(): Promise<string | null> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `SELECT id FROM erp_users WHERE username = $1 AND status = 'ACTIVE' LIMIT 1`,
      [SYSTEM_ACTOR_USERNAME],
    );
    return rows[0]?.id || null;
  }

  private async requireRow(
    id: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ): Promise<StoreReplenishment> {
    const row = await this.replenishmentRepo.findOne({ where: { id } });
    if (!row) throw new BadRequestException(`Replenishment row '${id}' not found`);
    if (companyId && row.companyId !== companyId) {
      throw new ForbiddenException(`Replenishment row '${id}' belongs to a different company`);
    }
    // PROMPT #27 — `store_replenishments` carries a real `division_id`, so a
    // row in another division must be refused (TEST E) before any override is
    // written.
    assertDivisionInScope(row.divisionId, allowedDivisionIds);
    return row;
  }

  private async checkStoreItem(
    companyId: string,
    store: Store,
    storeItem: StoreItem,
    opts: { userId: string | null; runReference: string; autoCreateMr: boolean },
  ): Promise<boolean> {
    const pipeline = await this.computePipeline(companyId, store, storeItem);
    // Settings → Inventory & Store Options: optional buffer above minimum stock.
    const lowStockFactor = await lowStockThresholdFactor(this.dataSource, companyId);

    const existing = await this.replenishmentRepo.findOne({
      where: { companyId, storeId: store.id, itemId: storeItem.itemId },
    });

    // Effective required quantity honors an audited manual adjustment.
    const autoRequired = Math.max(0, Number(storeItem.maximumStock || 0) - pipeline.available);
    const requiredQuantity =
      existing?.adjustedQuantity != null ? Number(existing.adjustedQuantity) : autoRequired;

    let reorderQuantity: number | null = null;
    if (Number(storeItem.maximumStock) > Number(storeItem.reorderLevel)) {
      reorderQuantity = Math.max(0, Number(storeItem.maximumStock) - Number(storeItem.reorderLevel));
    } else if (Number(storeItem.reorderLevel) > 0) {
      reorderQuantity = Math.max(0, Number(storeItem.reorderLevel) - pipeline.available);
    }

    const alreadyInProcurement = pipeline.pendingMrQty + pipeline.prOutstanding + pipeline.poOutstanding;
    const remainingRequirement = Math.max(0, requiredQuantity - alreadyInProcurement);

    const deferredActive = existing?.deferred === true && (!existing.deferredUntil || existing.deferredUntil >= this.todayIso());

    const now = new Date();
    const base: Partial<StoreReplenishment> = {
      storeItemId: storeItem.id,
      warehouseId: store.warehouseId,
      divisionId: store.divisionId,
      sectionId: store.sectionId,
      departmentId: store.departmentId,
      uomId: pipeline.uomId || null,
      onHand: pipeline.onHand,
      reserved: pipeline.reserved,
      available: pipeline.available,
      minimumStock: Number(storeItem.minimumStock || 0),
      reorderLevel: Number(storeItem.reorderLevel || 0),
      maximumStock: Number(storeItem.maximumStock || 0),
      reorderQuantity,
      requiredQuantity,
      alreadyInProcurement,
      pendingReceipt: pipeline.pendingReceipt,
      remainingRequirement,
      lastCheckedAt: now,
      runReference: opts.runReference,
      updatedBy: opts.userId || undefined,
    };

    const status = this.deriveStatus({
      cancelled: existing?.cancelled === true,
      deferredActive,
      available: pipeline.available,
      minimumStock: Number(storeItem.minimumStock || 0),
      lowStockFactor,
      reorderLevel: Number(storeItem.reorderLevel || 0),
      poOutstanding: pipeline.poOutstanding,
      poExpectedDelivery: pipeline.po?.expectedDeliveryDate || null,
      pendingReceipt: pipeline.pendingReceipt,
      prOutstanding: pipeline.prOutstanding,
      mr: pipeline.mr,
      postedReceiptCount: pipeline.postedReceiptCount,
    });

    const mrRef = pipeline.mr;
    if (mrRef) {
      base.materialRequestId = mrRef.id;
      base.materialRequestNumber = mrRef.requestNumber;
      base.prId = mrRef.prId;
      base.prNumber = mrRef.prNumber;
      // A fully received order is no longer open, so keep the link found earlier for this request.
      const sameRequest = existing?.materialRequestId === mrRef.id;
      base.poId = mrRef.poId || (sameRequest ? existing?.poId : null) || null;
      base.poNumber = mrRef.poNumber || (sameRequest ? existing?.poNumber : null) || null;
      base.expectedDeliveryDate = mrRef.poExpectedDelivery || mrRef.expectedDeliveryDate;
    } else if (!existing?.materialRequestId || await this.canReleaseRequest(existing.materialRequestId, status)) {
      if (existing?.materialRequestId) {
        // The request is finished. A quantity adjusted for it does not apply to the next shortage.
        Object.assign(base, {
          materialRequestId: null, materialRequestNumber: null,
          adjustedQuantity: null, adjustedReason: null, adjustedBy: null, adjustedAt: null,
          requiredQuantity: autoRequired,
          remainingRequirement: Math.max(0, autoRequired - alreadyInProcurement),
        });
      }
      // Without a material request the links follow the open requisition and order, and clear when those close.
      base.prId = pipeline.pr?.id ?? null;
      base.prNumber = pipeline.pr?.code ?? null;
      base.poId = null;
      base.poNumber = null;
      base.expectedDeliveryDate = null;
    }
    if (pipeline.po) {
      base.poId = pipeline.po.id;
      base.poNumber = pipeline.po.code;
      base.expectedDeliveryDate = pipeline.po.expectedDeliveryDate || base.expectedDeliveryDate;
    }

    // Safety guard: ensure base.prId actually exists in purchase_requisitions before persisting to store_replenishments
    if (base.prId) {
      const prCheck = await this.dataSource.query<{ id: string }[]>(
        'SELECT id FROM purchase_requisitions WHERE id = $1 LIMIT 1',
        [base.prId],
      );
      if (!prCheck || prCheck.length === 0) {
        this.logger.warn(`Uncommitted or non-existent PR ${base.prId} referenced in MR; omitting prId from store_replenishment row.`);
        base.prId = null;
        base.prNumber = null;
      }
    }

    base.status = status;
    if (status === 'OVERDUE' && !existing?.overdueSince) {
      base.overdueSince = this.todayIso();
    } else if (status !== 'OVERDUE' && existing?.overdueSince) {
      base.overdueSince = null;
    }

    let row: StoreReplenishment;
    if (existing) {
      Object.assign(existing, base);
      row = await this.replenishmentRepo.save(existing);
    } else {
      row = this.replenishmentRepo.create({
        ...(base as StoreReplenishment),
        companyId,
        storeId: store.id,
        itemId: storeItem.itemId,
        source: 'AUTOMATIC',
        autoCreateMr: true,
        createdBy: opts.userId || null,
      });
      row = await this.replenishmentRepo.save(row);
    }

    // Idempotent auto MR creation - only when nothing is already in the pipeline
    // and the row is not suppressed (cancelled / deferred).
    let autoCreated = false;
    if (
      opts.autoCreateMr &&
      row.autoCreateMr &&
      !row.cancelled &&
      !deferredActive &&
      !row.materialRequestId &&
      !pipeline.hasActiveMr &&
      row.remainingRequirement > 0 &&
      ['LOW_STOCK', 'REORDER_REQUIRED'].includes(row.status)
    ) {
      if (pipeline.otherUnitOrders.length) {
        this.logger.warn(
          `Skipping auto MR creation for store=${store.id} item=${storeItem.itemId}: ` +
            `already on order in another unit: ${this.describeOrders(pipeline.otherUnitOrders)}`,
        );
      } else if (!opts.userId) {
        this.logger.warn(
          `Skipping auto MR creation for store=${store.id} item=${storeItem.itemId}: ` +
            `no authenticated user and the system service actor ('${SYSTEM_ACTOR_USERNAME}') is unavailable`,
        );
      } else {
        await this.createMr(row.id, opts.userId);
        autoCreated = true;
      }
    }

    return autoCreated;
  }

  /**
   * Whether a linked request that is no longer open can be dropped from the
   * queue row. A rejected, cancelled or deleted request stays linked while the
   * shortage lasts, so the automatic check does not raise again what a person
   * turned down. A new request can still be created by hand.
   */
  private async canReleaseRequest(requestId: string, status: string): Promise<boolean> {
    if (!['LOW_STOCK', 'REORDER_REQUIRED'].includes(status)) return true;
    const [request] = await this.dataSource.query<{ refused: boolean }[]>(
      `SELECT (rejected_at IS NOT NULL OR cancelled_at IS NOT NULL OR deleted_at IS NOT NULL
               OR status IN ('REJECTED', 'CANCELLED')) AS refused
         FROM material_requests WHERE id = $1`,
      [requestId],
    );
    return !request?.refused;
  }

  private async computePipeline(companyId: string, store: Store, storeItem: StoreItem): Promise<PipelineResult> {
    const itemId = storeItem.itemId;
    const storeId = store.id;
    const warehouseId = store.warehouseId;

    // 1. Real stock from inventory_balances
    const { onHand, reserved, available, uomId } = await this.loadStock(companyId, itemId, warehouseId);

    // 2. Active material requests for this store + item
    const activeMrs = await this.dataSource.query<any[]>(
      `SELECT mr.id, mr.request_number AS "requestNumber", mr.status,
              mr.gm_approved_at AS "gmApprovedAt",
              CASE WHEN pr.id IS NOT NULL THEN mr.pr_id ELSE NULL END AS "prId",
              CASE WHEN pr.id IS NOT NULL THEN mr.pr_number ELSE NULL END AS "prNumber",
              mr.po_id AS "poId", mr.po_number AS "poNumber",
              mr.expected_delivery_date AS "expectedDeliveryDate",
              COALESCE(mrl.requested_quantity, 0) AS "requestedQuantity",
              COALESCE(mrl.pr_created_qty, 0) AS "prCreatedQty",
              COALESCE(mrl.issued_quantity, 0) AS "issuedQuantity"
         FROM material_requests mr
         LEFT JOIN purchase_requisitions pr ON pr.id = mr.pr_id
         JOIN material_request_lines mrl ON mrl.request_id = mr.id
        WHERE mr.company_id = $1 AND mr.store_id = $2 AND mrl.item_id = $3
          AND ${OPEN_REQUEST_LINE_SQL}`,
      [companyId, storeId, itemId],
    );

    const pendingMrQty = activeMrs.reduce(
      (sum, m) => sum + Math.max(0, Number(m.requestedQuantity || 0) - Number(m.prCreatedQty || 0) - Number(m.issuedQuantity || 0)),
      0,
    );

    // 3. Open requisitions and purchase orders, however they were raised
    const procurement = await this.loadProcurement(companyId, itemId, warehouseId, uomId);

    // 4. Pending receipts (received but not posted to stock)
    const pendingReceiptRows = await this.dataSource.query<{ pending: number }[]>(
      `SELECT COALESCE(SUM(COALESCE(grl.quantity_received, 0) - COALESCE(grl.quantity_rejected, 0)), 0) AS pending
         FROM goods_receipt_lines grl
         JOIN goods_receipts gr ON gr.id = grl.receipt_id
        WHERE grl.item_id = $1
          AND gr.status = ANY($2)
          ${warehouseId ? 'AND gr.warehouse_id = $3' : ''}`,
      warehouseId ? [itemId, PENDING_RECEIPT_GRN_STATUSES, warehouseId] : [itemId, PENDING_RECEIPT_GRN_STATUSES],
    );
    const pendingReceipt = Number(pendingReceiptRows[0]?.pending || 0);

    // 5. Posted receipts (already received / received → inspect → accept → posted)
    const postedRows = await this.dataSource.query<{ cnt: number }[]>(
      `SELECT COUNT(*)::int AS cnt
         FROM goods_receipts gr
         JOIN goods_receipt_lines grl ON grl.receipt_id = gr.id
        WHERE grl.item_id = $1 AND gr.status = 'POSTED'
          ${warehouseId ? 'AND gr.warehouse_id = $2' : ''}`,
      warehouseId ? [itemId, warehouseId] : [itemId],
    );
    const postedReceiptCount = Number(postedRows[0]?.cnt || 0);

    // 6. Best MR for status derivation
    const bestMr = activeMrs.length
      ? activeMrs.sort((a: any, b: any) => this.rankMr(b) - this.rankMr(a))[0]
      : null;

    return {
      onHand, reserved, available, uomId,
      pendingMrQty, ...procurement,
      pendingReceipt, postedReceiptCount,
      hasActiveMr: activeMrs.length > 0,
      mr: bestMr
        ? {
            id: bestMr.id as string,
            status: bestMr.status as string,
            hasGmApproval: !!bestMr.gmApprovedAt,
            expectedDeliveryDate: bestMr.expectedDeliveryDate || null,
            poNumber: bestMr.poNumber || null,
            requestNumber: bestMr.requestNumber as string,
            prId: bestMr.prId || null,
            prNumber: bestMr.prNumber || null,
            poId: bestMr.poId || null,
            poExpectedDelivery: procurement.po?.expectedDeliveryDate || null,
          }
        : null,
    };
  }

  /**
   * Stock of every ACTIVE balance row (all batches and locations) in the item's
   * base unit. Rows in another unit are never added. A store without a warehouse
   * uses the company-wide stock.
   */
  private async loadStock(companyId: string, itemId: string, warehouseId: string | null) {
    const [row] = await this.dataSource.query<{ on_hand: string; reserved: string; uom_id: string | null }[]>(
      `SELECT i.base_uom_id AS uom_id,
              COALESCE(SUM(b.on_hand), 0) AS on_hand, COALESCE(SUM(b.reserved), 0) AS reserved
         FROM items i
         LEFT JOIN inventory_balances b
           ON b.item_id = i.id AND b.company_id = $1 AND b.status = 'ACTIVE' AND b.uom_id = i.base_uom_id
          AND ($3::uuid IS NULL OR b.warehouse_id = $3::uuid)
        WHERE i.id = $2
        GROUP BY i.id`,
      [companyId, itemId, warehouseId],
    );
    const onHand = Number(row?.on_hand || 0);
    const reserved = Number(row?.reserved || 0);
    return { onHand, reserved, available: Number((onHand - reserved).toFixed(4)), uomId: row?.uom_id || null };
  }

  /**
   * Quantities on open requisitions and purchase orders, by the same rules as
   * Low Stock / Reorder. Material requests are counted per store by the caller.
   */
  private async loadProcurement(
    companyId: string,
    itemId: string,
    warehouseId: string | null,
    baseUomId: string | null,
  ): Promise<ProcurementCoverage> {
    const found = await this.storeReorderService.loadOpenOrders(this.dataSource.manager, companyId, [itemId], warehouseId);
    const orders = (found.get(itemId) || []).filter((o) => o.type !== 'MR');
    const isPlaced = (o: OpenOrder) => o.type === 'PO' && PLACED_PO_STATUSES.includes(o.status);
    const sum = (list: OpenOrder[]) => Number(list.reduce((total, o) => total + o.quantity, 0).toFixed(4));

    const sameUnit = orders.filter((o) => o.uomId === baseUomId);
    const pr = orders.find((o) => o.type === 'PR');
    const po = orders.find(isPlaced) || orders.find((o) => o.type === 'PO');
    return {
      prOutstanding: sum(sameUnit.filter((o) => !isPlaced(o))),
      poOutstanding: sum(sameUnit.filter(isPlaced)),
      otherUnitOrders: orders.filter((o) => o.uomId !== baseUomId),
      pr: pr ? { id: pr.id, code: pr.code } : null,
      po: po ? { id: po.id, code: po.code, expectedDeliveryDate: po.expectedDeliveryDate } : null,
    };
  }

  private describeOrders(orders: OpenOrder[]): string {
    return orders.map((o) => `${o.code} (${o.quantity} ${o.uomCode || 'no unit'})`).join(', ');
  }

  private rankMr(m: any): number {
    if (m.prId || ['PARTIALLY_CONVERTED', 'FULLY_CONVERTED'].includes(m.status)) return 5;
    if (m.status === 'APPROVED' && m.gmApprovedAt) return 4;
    if (m.status === 'APPROVED') return 3;
    if (m.status === 'SUBMITTED') return 2;
    return 1;
  }

  private deriveStatus(ctx: {
    cancelled: boolean;
    deferredActive: boolean;
    available: number;
    minimumStock: number;
    /** 1 = at or below minimum; >1 adds the Settings low-stock buffer. */
    lowStockFactor?: number;
    reorderLevel: number;
    poOutstanding: number;
    poExpectedDelivery: string | null;
    pendingReceipt: number;
    prOutstanding: number;
    mr: PipelineResult['mr'];
    postedReceiptCount: number;
  }): string {
    if (ctx.cancelled) return 'CANCELLED';
    if (ctx.deferredActive) return 'DEFERRED';

    if (ctx.poOutstanding > 0) {
      if (ctx.poExpectedDelivery && ctx.poExpectedDelivery < this.todayIso()) return 'OVERDUE';
      if (ctx.pendingReceipt > 0) return 'PARTIALLY_RECEIVED';
      return 'ORDERED';
    }

    if (ctx.prOutstanding > 0) return 'PR_PENDING';

    const mr = ctx.mr;
    if (mr) {
      if (mr.prId || ['PARTIALLY_CONVERTED', 'FULLY_CONVERTED'].includes(mr.status)) {
        if (mr.expectedDeliveryDate && mr.expectedDeliveryDate < this.todayIso()) return 'OVERDUE';
        return 'PR_PENDING';
      }
      if (mr.status === 'SUBMITTED') return 'MANAGER_APPROVAL';
      if (mr.status === 'APPROVED') return mr.hasGmApproval ? 'PR_PENDING' : 'GM_APPROVAL';
      return 'PR_PENDING'; // DRAFT / other
    }

    if (ctx.available <= ctx.minimumStock * (ctx.lowStockFactor ?? 1)) return 'LOW_STOCK';
    if (ctx.available <= ctx.reorderLevel) return 'REORDER_REQUIRED';
    if (ctx.postedReceiptCount > 0) return 'RECEIVED';
    return 'NORMAL';
  }

  private async findActiveMr(companyId: string, storeId: string, itemId: string): Promise<{ request_number: string } | null> {
    const rows = await this.dataSource.query<{ id: string; request_number: string }[]>(
      `SELECT DISTINCT mr.id, mr.request_number
         FROM material_requests mr
         JOIN material_request_lines mrl ON mrl.request_id = mr.id
        WHERE mr.company_id = $1 AND mr.store_id = $2 AND mrl.item_id = $3
          AND ${OPEN_REQUEST_LINE_SQL}
        LIMIT 1`,
      [companyId, storeId, itemId],
    );
    return rows[0] || null;
  }

  private async nextRequestNumber(companyId: string): Promise<string> {
    const prefix = `RMR-${this.compactDate()}`;
    // Deliberately NOT filtered by `deleted_at`: this is sequence generation,
    // not a live-document read. A trashed request still physically occupies its
    // number, so excluding it would hand the same RMR id to a new requisition
    // while the old row — and its audit trail — still exists. Recycle Bin hides
    // a row from GRIDS; it never reclaims its keys until the purge sweep runs.
    const rows = await this.dataSource.query<{ cnt: number }[]>(
      `SELECT COUNT(*)::int AS cnt
         FROM material_requests
        WHERE company_id = $1 AND request_number LIKE $2`,
      [companyId, `${prefix}%`],
    );
    const seq = (Number(rows[0]?.cnt) || 0) + 1;
    return `${prefix}-${String(seq).padStart(3, '0')}`;
  }

  private todayIso(): string {
    return new Date().toISOString().slice(0, 10);
  }

  private compactDate(): string {
    return this.todayIso().replace(/-/g, '');
  }

  private addDays(dateStr: string, days: number): string {
    const d = new Date(`${dateStr}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }
}