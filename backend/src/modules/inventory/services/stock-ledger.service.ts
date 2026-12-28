import { Injectable, NotFoundException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, EntityManager } from 'typeorm';
import { StockLedger } from '../entities';
import { applyDivisionScopeFilter } from '../../../common/division-scope.util';
import { Warehouse, WarehouseType } from '../../organization/entities/warehouse.entity';
import { storeItemCondition } from '../../../common/store-item-scope.util';

// Warehouse type alone is insufficient. A general warehouse can be assigned to an FG store.
const STORE_WAREHOUSE_SCOPE = `warehouse.warehouseType IN (:...storeWarehouses)
  AND EXISTS (
    SELECT 1 FROM stores st
    WHERE st.warehouse_id = warehouse.id AND st.company_id = warehouse.company_id
      AND st.division_id = warehouse.division_id AND st.status = 'ACTIVE'
      AND st.store_type IN ('GENERAL', 'RAW_MATERIAL', 'SPARE_PARTS', 'CONSUMABLES')
  )`;
const STORE_WAREHOUSES = [WarehouseType.GENERAL, WarehouseType.RAW_MATERIAL];

@Injectable()
export class StockLedgerService {
  private readonly logger = new Logger(StockLedgerService.name);

  constructor(
    @InjectRepository(StockLedger)
    private readonly repo: Repository<StockLedger>,
  ) {}

  async create(data: {
    companyId: string;
    transactionType: string;
    transactionDate?: Date;
    itemId: string;
    warehouseId: string;
    locationId?: string;
    quantity: number;
    unitCost?: number | null;
    totalCost?: number | null;
    uomId: string;
    direction: string;
    referenceType?: string;
    referenceId?: string;
    referenceNumber?: string;
    batchId?: string;
    serialNumber?: string;
    notes?: string;
    createdBy?: string;
    divisionId?: string | null;
    sectionId?: string | null;
    departmentId?: string | null;
  }, manager?: EntityManager): Promise<StockLedger> {
    const repo = manager ? manager.getRepository(StockLedger) : this.repo;
    const resolvedUnitCost =
      data.unitCost !== undefined && data.unitCost !== null && Number.isFinite(Number(data.unitCost))
        ? Number(data.unitCost)
        : null;
    const resolvedTotalCost =
      data.totalCost !== undefined && data.totalCost !== null && Number.isFinite(Number(data.totalCost))
        ? Number(data.totalCost)
        : resolvedUnitCost !== null
          ? Number((Number(data.quantity || 0) * resolvedUnitCost).toFixed(4))
          : null;
    const entry = repo.create({
      companyId: data.companyId,
      transactionType: data.transactionType,
      transactionDate: data.transactionDate || new Date(),
      itemId: data.itemId,
      warehouseId: data.warehouseId,
      locationId: data.locationId || null,
      quantity: data.quantity,
      unitCost: resolvedUnitCost,
      totalCost: resolvedTotalCost,
      uomId: data.uomId,
      direction: data.direction,
      referenceType: data.referenceType || null,
      referenceId: data.referenceId || null,
      referenceNumber: data.referenceNumber || null,
      batchId: data.batchId || null,
      serialNumber: data.serialNumber || null,
      notes: data.notes || null,
      createdBy: data.createdBy || null,
      divisionId: data.divisionId ?? null,
      sectionId: data.sectionId ?? null,
      departmentId: data.departmentId ?? null,
    });
    return repo.save(entry);
  }

  async storeWarehouses(companyId: string, allowedDivisionIds?: string[]) {
    const qb = this.repo.manager.getRepository(Warehouse).createQueryBuilder('warehouse')
      .select(['warehouse.id', 'warehouse.name', 'warehouse.divisionId'])
      .where('warehouse.companyId = :companyId', { companyId })
      .andWhere(STORE_WAREHOUSE_SCOPE, { storeWarehouses: STORE_WAREHOUSES });
    applyDivisionScopeFilter(qb, 'warehouse.divisionId', allowedDivisionIds);
    return qb.orderBy('warehouse.name', 'ASC').getMany();
  }

  async findAll(filter: {
    storeLedger?: boolean;
    page?: number;
    limit?: number;
    search?: string;
    companyId?: string;
    itemId?: string;
    warehouseId?: string;
    transactionType?: string;
    direction?: string;
    transactionDateFrom?: Date;
    transactionDateTo?: Date;
    batchId?: string;
    divisionId?: string;
    sectionId?: string;
    departmentId?: string;
    referenceType?: string;
    referenceId?: string;
    /** Store Department views: only items marked as Store Items in the Item Master. */
    storeItemsOnly?: boolean;
    /** Store priority tier of the item. */
    priorityTier?: string;
  }, allowedDivisionIds?: string[] | undefined): Promise<{ data: StockLedger[]; total: number }> {
    const {
      page = 1,
      limit = 20,
      search,
      companyId,
      itemId,
      warehouseId,
      transactionType,
      direction,
      transactionDateFrom,
      transactionDateTo,
      batchId,
      divisionId,
      sectionId,
      departmentId,
      referenceType,
      referenceId,
    } = filter;

    const qb = this.repo
      .createQueryBuilder('ledger')
      .leftJoinAndSelect('ledger.item', 'item')
      .leftJoinAndSelect('ledger.warehouse', 'warehouse')
      .leftJoinAndSelect('ledger.location', 'location')
      .leftJoinAndSelect('ledger.uom', 'uom')
      .leftJoinAndSelect('ledger.batch', 'batch')
      .leftJoinAndSelect('ledger.division', 'division')
      .leftJoinAndSelect('ledger.section', 'section')
      .leftJoinAndSelect('ledger.department', 'department');

    const conditions: string[] = [];
    const params: Record<string, any> = {};

    if (companyId) {
      conditions.push('ledger.companyId = :companyId');
      params.companyId = companyId;
    }
    if (itemId) {
      conditions.push('ledger.itemId = :itemId');
      params.itemId = itemId;
    }
    if (warehouseId) {
      conditions.push('ledger.warehouseId = :warehouseId');
      params.warehouseId = warehouseId;
    }
    if (filter.storeLedger) {
      // Include Raw Store here only. Keep the ordinary Store Item scope unchanged.
      conditions.push(STORE_WAREHOUSE_SCOPE);
      params.storeWarehouses = STORE_WAREHOUSES;
      const itemType = "REGEXP_REPLACE(UPPER(TRIM(item.item_type)), '[[:space:]-]+', '_', 'g')";
      conditions.push(`(${storeItemCondition('item.isStoreItem', itemType)} OR ${itemType} IN ('RAW_MATERIAL', 'RM'))`);
      // Store ledger access does not confer access to item prices or movement costs.
      qb.select([
        'ledger.id', 'ledger.transactionDate', 'ledger.transactionType', 'ledger.direction',
        'ledger.quantity', 'ledger.referenceType', 'ledger.referenceNumber', 'ledger.notes',
        'ledger.serialNumber', 'ledger.referenceId', 'location.id', 'location.name',
        'item.id', 'item.itemCode', 'item.name', 'item.description', 'item.priorityTier',
        'warehouse.id', 'warehouse.name', 'warehouse.warehouseCode', 'uom.id', 'uom.code', 'uom.name',
      ]);
    }
    if (filter.storeItemsOnly) {
      conditions.push(storeItemCondition('item.isStoreItem', 'item.itemType'));
    }
    if (filter.priorityTier) {
      conditions.push('item.priorityTier = :priorityTier');
      params.priorityTier = filter.priorityTier;
    }
    if (transactionType) {
      conditions.push('ledger.transactionType = :transactionType');
      params.transactionType = transactionType;
    }
    if (direction) {
      conditions.push('ledger.direction = :direction');
      params.direction = direction;
    }
    if (transactionDateFrom) {
      conditions.push('ledger.transactionDate >= :transactionDateFrom');
      params.transactionDateFrom = transactionDateFrom;
    }
    if (transactionDateTo) {
      conditions.push('ledger.transactionDate <= :transactionDateTo');
      params.transactionDateTo = transactionDateTo;
    }
    if (batchId) {
      conditions.push('ledger.batchId = :batchId');
      params.batchId = batchId;
    }
    if (divisionId) {
      conditions.push(filter.storeLedger
        ? 'warehouse.divisionId = :divisionId'
        : 'COALESCE(ledger.divisionId, item.divisionId, warehouse.divisionId) = :divisionId');
      params.divisionId = divisionId;
    }
    if (sectionId) {
      conditions.push('ledger.sectionId = :sectionId');
      params.sectionId = sectionId;
    }
    if (departmentId) {
      conditions.push('ledger.departmentId = :departmentId');
      params.departmentId = departmentId;
    }
    if (referenceType) {
      conditions.push('ledger.referenceType = :referenceType');
      params.referenceType = referenceType;
    }
    if (referenceId) {
      conditions.push('ledger.referenceId = :referenceId');
      params.referenceId = referenceId;
    }

    // Free-text search across item code, item name, reference number, and notes
    if (search && search.trim()) {
      const term = `%${search.trim()}%`;
      conditions.push(
        '(item.itemCode ILIKE :searchTerm OR item.name ILIKE :searchTerm OR ledger.referenceNumber ILIKE :searchTerm OR ledger.notes ILIKE :searchTerm)',
      );
      params.searchTerm = term;
    }

    if (conditions.length > 0) {
      qb.where(conditions.join(' AND '), params);
    }

    // PROMPT #26 — the server-resolved effective division scope. A user-scoped
    // caller never sees ledger rows from another division, and a client cannot
    // widen this by passing (or omitting) `?divisionId=`; the explicit filter
    // above can only ever be an ADDITIONAL restriction on top of this.
    if (filter.storeLedger) {
      applyDivisionScopeFilter(qb, 'warehouse.divisionId', allowedDivisionIds);
      applyDivisionScopeFilter(qb, 'COALESCE(ledger.divisionId, warehouse.divisionId)', allowedDivisionIds);
    } else {
      applyDivisionScopeFilter(qb, 'ledger.divisionId', allowedDivisionIds);
    }

    qb.orderBy('ledger.transactionDate', 'DESC');
    if (filter.storeLedger) qb.addOrderBy('ledger.id', 'DESC');
    qb.skip((page - 1) * limit).take(limit);

    const [data, total] = await qb.getManyAndCount();

    if (data.length > 0) {
      try {
        const ids = data.map((d) => d.id);
        const targetCompanyId = companyId || data[0]?.companyId;
        const queryStr = targetCompanyId
          ? `SELECT id, running_balance FROM (
               SELECT id,
                      SUM(CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END)
                        OVER (
                          PARTITION BY company_id, warehouse_id, item_id 
                          ORDER BY transaction_date ASC, created_at ASC
                        ) AS running_balance
               FROM stock_ledger
               WHERE company_id = $1
             ) sub
             WHERE id = ANY($2::uuid[])`
          : `SELECT id, running_balance FROM (
               SELECT id,
                      SUM(CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END)
                        OVER (
                          PARTITION BY company_id, warehouse_id, item_id 
                          ORDER BY transaction_date ASC, created_at ASC
                        ) AS running_balance
               FROM stock_ledger
             ) sub
             WHERE id = ANY($1::uuid[])`;
        const queryParams = targetCompanyId ? [targetCompanyId, ids] : [ids];
        const balances: Array<{ id: string; running_balance: string }> = await this.repo.query(queryStr, queryParams);
        const balMap = new Map(balances.map((b) => [b.id, Number(b.running_balance || 0)]));
        for (const item of data) {
          (item as any).balanceAfter = balMap.has(item.id) ? balMap.get(item.id) : null;
        }
      } catch {
        for (const item of data) {
          (item as any).balanceAfter = null;
        }
      }
    }

    return { data, total };
  }

  async findOne(id: string): Promise<StockLedger> {
    const entry = await this.repo.findOne({
      where: { id },
      relations: ['item', 'warehouse', 'location', 'uom', 'batch'],
    });
    if (!entry) throw new NotFoundException(`Stock ledger entry with ID '${id}' not found`);
    return entry;
  }

  async update(
    id: string,
    data: Partial<{
      transactionDate: Date;
      itemId: string;
      warehouseId: string;
      quantity: number;
      uomId: string;
      referenceNumber: string | null;
      notes: string | null;
      divisionId: string | null;
      sectionId: string | null;
      departmentId: string | null;
    }>,
    manager?: EntityManager,
  ): Promise<StockLedger> {
    const repo = manager ? manager.getRepository(StockLedger) : this.repo;
    const entry = await repo.findOne({ where: { id } });
    if (!entry) throw new NotFoundException(`Stock ledger entry with ID '${id}' not found`);
    if (data.transactionDate !== undefined) entry.transactionDate = data.transactionDate;
    if (data.itemId !== undefined) entry.itemId = data.itemId;
    if (data.warehouseId !== undefined) entry.warehouseId = data.warehouseId;
    if (data.quantity !== undefined) entry.quantity = data.quantity;
    if (data.uomId !== undefined) entry.uomId = data.uomId;
    if (data.referenceNumber !== undefined) entry.referenceNumber = data.referenceNumber;
    if (data.notes !== undefined) entry.notes = data.notes;
    if (data.divisionId !== undefined) entry.divisionId = data.divisionId;
    if (data.sectionId !== undefined) entry.sectionId = data.sectionId;
    if (data.departmentId !== undefined) entry.departmentId = data.departmentId;
    return repo.save(entry);
  }

  async remove(id: string, manager?: EntityManager): Promise<void> {
    const repo = manager ? manager.getRepository(StockLedger) : this.repo;
    const entry = await repo.findOne({ where: { id } });
    if (!entry) throw new NotFoundException(`Stock ledger entry with ID '${id}' not found`);
    await repo.remove(entry);
  }

  async findOneByCompany(id: string, companyId: string): Promise<StockLedger> {
    const entry = await this.repo.findOne({
      where: { id, companyId },
      relations: ['item', 'warehouse', 'location', 'uom', 'batch', 'division', 'section', 'department'],
    });
    if (!entry) throw new NotFoundException(`Stock ledger entry with ID '${id}' not found in this company.`);
    return entry;
  }

  async getBalance(
    companyId: string,
    itemId: string,
    warehouseId: string,
    locationId?: string,
    batchId?: string,
  ): Promise<number> {
    const qb = this.repo.createQueryBuilder('ledger');

    qb.select('COALESCE(SUM(CASE WHEN ledger.direction = \'IN\' THEN ledger.quantity ELSE 0 END), 0) - COALESCE(SUM(CASE WHEN ledger.direction = \'OUT\' THEN ledger.quantity ELSE 0 END), 0)', 'balance');

    qb.where('ledger.companyId = :companyId', { companyId });
    qb.andWhere('ledger.itemId = :itemId', { itemId });
    qb.andWhere('ledger.warehouseId = :warehouseId', { warehouseId });
    if (locationId) qb.andWhere('ledger.locationId = :locationId', { locationId });
    if (batchId) qb.andWhere('ledger.batchId = :batchId', { batchId });

    const result = await qb.getRawOne();
    return Number(result?.balance || 0);
  }

  async getStockSummary(
    companyId?: string,
    warehouseId?: string,
  ): Promise<any[]> {
    if (!companyId) return [];
    const qb = this.repo
      .createQueryBuilder('ledger')
      .leftJoin('ledger.item', 'item')
      .select([
        'ledger.itemId AS "itemId"',
        'item.itemCode AS "itemCode"',
        'item.name AS "itemName"',
        'COALESCE(SUM(CASE WHEN ledger.direction = \'IN\' THEN ledger.quantity ELSE 0 END), 0) AS "totalIn"',
        'COALESCE(SUM(CASE WHEN ledger.direction = \'OUT\' THEN ledger.quantity ELSE 0 END), 0) AS "totalOut"',
        'COALESCE(SUM(CASE WHEN ledger.direction = \'IN\' THEN ledger.quantity ELSE 0 END), 0) - COALESCE(SUM(CASE WHEN ledger.direction = \'OUT\' THEN ledger.quantity ELSE 0 END), 0) AS "balance"',
      ])
      .groupBy('ledger.itemId')
      .addGroupBy('item.itemCode')
      .addGroupBy('item.name');

    qb.where('ledger.companyId = :companyId', { companyId });
    if (warehouseId) {
      qb.andWhere('ledger.warehouseId = :warehouseId', { warehouseId });
    }

    return qb.getRawMany();
  }

  async getByTransactionType(
    companyId: string,
    transactionType: string,
    filter: { page?: number; limit?: number } = {},
  ): Promise<{ data: StockLedger[]; total: number }> {
    const { page = 1, limit = 20 } = filter;

    const qb = this.repo
      .createQueryBuilder('ledger')
      .leftJoinAndSelect('ledger.item', 'item')
      .leftJoinAndSelect('ledger.warehouse', 'warehouse')
      .leftJoinAndSelect('ledger.location', 'location')
      .leftJoinAndSelect('ledger.uom', 'uom')
      .leftJoinAndSelect('ledger.batch', 'batch')
      .where('ledger.companyId = :companyId', { companyId })
      .andWhere('ledger.transactionType = :transactionType', { transactionType })
      .orderBy('ledger.transactionDate', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }
}
