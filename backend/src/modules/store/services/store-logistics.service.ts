import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, EntityManager } from 'typeorm';
import { ScrapDisposal } from '../entities/scrap-disposal.entity';
import { StoreGatePass } from '../entities/store-gate-pass.entity';
import { StoreGatePassLine } from '../entities/store-gate-pass-line.entity';
import { StoreTransferNote } from '../entities/store-transfer-note.entity';
import { StoreTransferNoteLine } from '../entities/store-transfer-note-line.entity';
import { Store } from '../entities/store.entity';
import {
  CreateScrapDisposalDto,
  CreateGatePassDto,
  ReceiveGatePassReturnDto,
  CreateTransferNoteDto,
  TransferStockQueryDto,
} from '../dto/store.dto';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { InventoryBalance, StockLedger } from '../../inventory/entities';
import {
  applyDivisionScopeFilter,
  assertDivisionInScope,
  DivisionAccess,
  isUnrestricted,
  toDivisionList,
} from '../../../common/division-scope.util';
import { recordActivityLog } from '../../../common/utils/activity-log.util';
import type { AdminAuditActor } from '../../../common/utils/admin-override.util';
import { documentTransactionDate } from './store-posting.util';

export interface TransferStore {
  id: string;
  storeCode: string;
  storeName: string;
  divisionId: string | null;
  divisionName?: string | null;
}

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const round4 = (value: unknown) => Number(Number(value || 0).toFixed(4));
/** Stock that is not reserved. */
const free = (balance: InventoryBalance) => round4(Number(balance.onHand || 0) - Number(balance.reserved || 0));
const addStock = (balance: InventoryBalance, quantity: number) => {
  balance.onHand = round4(Number(balance.onHand || 0) + quantity);
  balance.available = free(balance);
};

@Injectable()
export class StoreLogisticsService {
  constructor(
    @InjectRepository(ScrapDisposal)
    private readonly scrapDisposalRepo: Repository<ScrapDisposal>,
    @InjectRepository(StoreGatePass)
    private readonly gatePassRepo: Repository<StoreGatePass>,
    @InjectRepository(StoreGatePassLine)
    private readonly gatePassLineRepo: Repository<StoreGatePassLine>,
    @InjectRepository(StoreTransferNote)
    private readonly transferNoteRepo: Repository<StoreTransferNote>,
    @InjectRepository(StoreTransferNoteLine)
    private readonly transferNoteLineRepo: Repository<StoreTransferNoteLine>,
    @InjectRepository(Store)
    private readonly storeRepo: Repository<Store>,
    private readonly stockLedgerService: StockLedgerService,
  ) {}

  private assertCompanyOwned(record: { companyId?: string | null }, companyId?: string, resource = 'Record'): void {
    if (companyId && record.companyId && record.companyId !== companyId) {
      throw new ForbiddenException(`${resource} belongs to a different company`);
    }
  }

  // ==================== SCRAP DISPOSALS ====================

  async findAllScrapDisposals(
    companyId: string,
    query?: { status?: string; storeId?: string; dateFrom?: string; dateTo?: string; limit?: number | string; allDates?: boolean | string },
    allowedDivisionIds?: DivisionAccess,
  ) {
    const qb = this.scrapDisposalRepo
      .createQueryBuilder('sd')
      .where('sd.company_id = :companyId', { companyId });
    applyDivisionScopeFilter(qb, 'sd.division_id', allowedDivisionIds);
    if (query?.status) qb.andWhere('sd.status = :status', { status: query.status });
    if (query?.storeId) qb.andWhere('sd.store_id = :storeId', { storeId: query.storeId });
    if (query?.dateFrom) qb.andWhere('sd.created_at >= :dateFrom', { dateFrom: query.dateFrom });
    if (query?.dateTo) qb.andWhere('sd.created_at <= :dateTo', { dateTo: query.dateTo });
    const hasExplicitWindow = Boolean(query?.dateFrom || query?.dateTo || query?.status || query?.allDates === true || query?.allDates === 'true');
    if (!hasExplicitWindow) {
      qb.andWhere("(sd.created_at >= :recentSince OR sd.status = 'DRAFT')", {
        recentSince: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
      });
    }
    qb.orderBy('sd.created_at', 'DESC');
    const safeLimit = Math.min(Math.max(Number(query?.limit) || 200, 1), 500);
    if (typeof (qb as any).take === 'function') (qb as any).take(safeLimit);
    return qb.getMany();
  }

  async createScrapDisposal(dto: CreateScrapDisposalDto, userId: string, companyId: string) {
    let warehouseId = dto.warehouseId || null;
    if (!warehouseId && dto.storeId) {
      const store = await this.storeRepo.findOne({ where: { id: dto.storeId } });
      if (store) warehouseId = store.warehouseId;
    }

    const qty = Number(dto.quantity || 0);
    const rate = Number(dto.auctionRate || 0);
    const totalValue = dto.totalValue !== undefined ? Number(dto.totalValue) : Number((qty * rate).toFixed(2));

    const record = this.scrapDisposalRepo.create({
      ...dto,
      companyId,
      warehouseId,
      quantity: qty,
      auctionRate: rate,
      totalValue,
      status: 'DRAFT',
      createdBy: userId,
    });
    return this.scrapDisposalRepo.save(record);
  }

  async completeScrapDisposal(
    id: string,
    userId: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    return this.scrapDisposalRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(ScrapDisposal);
      const locked = await repo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new NotFoundException(`Scrap disposal ${id} not found`);
      this.assertCompanyOwned(locked, companyId, 'Scrap disposal');
      assertDivisionInScope(locked.divisionId, allowedDivisionIds);
      if (locked.status !== 'DRAFT') {
        throw new BadRequestException('Only DRAFT scrap disposals can be completed');
      }

      const qty = Number(locked.quantity || 0);
      let warehouseId = locked.warehouseId;
      if (!warehouseId && locked.storeId) {
        const store = await manager.getRepository(Store).findOne({ where: { id: locked.storeId } });
        warehouseId = store?.warehouseId || null;
      }

      if (warehouseId && locked.itemId) {
        const balRepo = manager.getRepository(InventoryBalance);
        const balRows = await balRepo
          .createQueryBuilder('ib')
          .setLock('pessimistic_write')
          .where('ib.company_id = :companyId AND ib.item_id = :itemId AND ib.warehouse_id = :warehouseId', {
            companyId: locked.companyId,
            itemId: locked.itemId,
            warehouseId,
          })
          .getMany();

        const totalScrap = balRows.reduce((sum, r) => sum + Number(r.scrapQty || 0), 0);
        if (totalScrap < qty) {
          throw new BadRequestException(
            `Insufficient scrap drum balance for disposal: available ${totalScrap}, requested ${qty}`,
          );
        }

        let remainingToDeduct = qty;
        for (const bal of balRows) {
          if (remainingToDeduct <= 0) break;
          const avail = Number(bal.scrapQty || 0);
          if (avail <= 0) continue;
          const take = Math.min(avail, remainingToDeduct);
          bal.scrapQty = Number((avail - take).toFixed(4));
          remainingToDeduct -= take;
          await balRepo.save(bal);
        }

        if (locked.uomId) {
          await this.stockLedgerService.create({
            companyId: locked.companyId,
            transactionType: 'SCRAP_DISPOSAL',
            transactionDate: new Date(),
            itemId: locked.itemId,
            warehouseId,
            quantity: qty,
            uomId: locked.uomId,
            direction: 'OUT',
            referenceType: 'SCRAP_DISPOSAL',
            referenceId: locked.id,
            referenceNumber: locked.disposalCode,
            notes: `Scrap auction disposal to ${locked.buyerName} (Value: ${locked.totalValue})`,
            createdBy: userId,
            divisionId: locked.divisionId,
          }, manager);
        }
      }

      await repo.update(locked.id, {
        status: 'COMPLETED',
        completedBy: userId,
        completedAt: new Date(),
      });

      return repo.findOne({ where: { id: locked.id } });
    });
  }

  // ==================== GATE PASSES (RGP / NRGP) ====================

  async findAllGatePasses(
    companyId: string,
    query?: { passType?: string; status?: string; storeId?: string; dateFrom?: string; dateTo?: string; limit?: number | string; allDates?: boolean | string },
    allowedDivisionIds?: DivisionAccess,
  ) {
    const qb = this.gatePassRepo
      .createQueryBuilder('gp')
      .leftJoinAndSelect('gp.lines', 'lines')
      .where('gp.company_id = :companyId', { companyId });
    applyDivisionScopeFilter(qb, 'gp.division_id', allowedDivisionIds);
    if (query?.passType) qb.andWhere('gp.pass_type = :passType', { passType: query.passType });
    if (query?.status) qb.andWhere('gp.status = :status', { status: query.status });
    if (query?.storeId) qb.andWhere('gp.store_id = :storeId', { storeId: query.storeId });
    if (query?.dateFrom) qb.andWhere('gp.created_at >= :dateFrom', { dateFrom: query.dateFrom });
    if (query?.dateTo) qb.andWhere('gp.created_at <= :dateTo', { dateTo: query.dateTo });
    const hasExplicitWindow = Boolean(query?.dateFrom || query?.dateTo || query?.status || query?.allDates === true || query?.allDates === 'true');
    if (!hasExplicitWindow) {
      qb.andWhere("(gp.created_at >= :recentSince OR gp.status IN ('DRAFT', 'DISPATCHED', 'PARTIALLY_RETURNED'))", {
        recentSince: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
      });
    }
    qb.orderBy('gp.created_at', 'DESC');
    const safeLimit = Math.min(Math.max(Number(query?.limit) || 200, 1), 500);
    if (typeof (qb as any).take === 'function') (qb as any).take(safeLimit);

    const rows = await qb.getMany();
    const todayStr = new Date().toISOString().slice(0, 10);
    return rows.map((gp) => {
      if (
        gp.passType === 'RGP' &&
        ['DISPATCHED', 'PARTIALLY_RETURNED'].includes(gp.status) &&
        gp.expectedReturnDate &&
        gp.expectedReturnDate < todayStr
      ) {
        gp.status = 'OVERDUE';
      }
      return gp;
    });
  }

  async createGatePass(dto: CreateGatePassDto, userId: string, companyId: string) {
    if (dto.passType === 'RGP' && !dto.expectedReturnDate) {
      throw new BadRequestException('Expected return date is required for Returnable Gate Pass (RGP)');
    }
    const gp = this.gatePassRepo.create({
      ...dto,
      companyId,
      status: 'DRAFT',
      lines: undefined,
      createdBy: userId,
    });
    const saved = await this.gatePassRepo.save(gp);

    for (let i = 0; i < dto.lines.length; i++) {
      const l = dto.lines[i];
      await this.gatePassLineRepo.save(
        this.gatePassLineRepo.create({
          gatePassId: saved.id,
          lineNumber: i + 1,
          itemId: l.itemId || null,
          itemDescription: l.itemDescription,
          uomId: l.uomId || null,
          quantity: Number(l.quantity),
          returnedQty: 0,
          remarks: l.remarks || null,
        }),
      );
    }

    return this.gatePassRepo.findOne({ where: { id: saved.id }, relations: ['lines'] });
  }

  async dispatchGatePass(
    id: string,
    userId: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    const gp = await this.gatePassRepo.findOne({ where: { id }, relations: ['lines'] });
    if (!gp) throw new NotFoundException(`Gate pass ${id} not found`);
    this.assertCompanyOwned(gp, companyId, 'Gate pass');
    assertDivisionInScope(gp.divisionId, allowedDivisionIds);
    if (gp.status !== 'DRAFT') {
      throw new BadRequestException('Only DRAFT gate passes can be dispatched');
    }

    await this.gatePassRepo.update(id, {
      status: 'DISPATCHED',
      dispatchedBy: userId,
      dispatchedAt: new Date(),
    });
    return this.gatePassRepo.findOne({ where: { id }, relations: ['lines'] });
  }

  async receiveGatePassReturn(
    id: string,
    dto: ReceiveGatePassReturnDto,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ) {
    return this.gatePassRepo.manager.transaction(async (manager) => {
      const gpRepo = manager.getRepository(StoreGatePass);
      const lineRepo = manager.getRepository(StoreGatePassLine);

      const locked = await gpRepo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new NotFoundException(`Gate pass ${id} not found`);
      this.assertCompanyOwned(locked, companyId, 'Gate pass');
      assertDivisionInScope(locked.divisionId, allowedDivisionIds);
      if (locked.passType !== 'RGP') {
        throw new BadRequestException('Only Returnable Gate Passes (RGP) support return logging');
      }
      if (!['DISPATCHED', 'PARTIALLY_RETURNED', 'OVERDUE'].includes(locked.status)) {
        throw new BadRequestException(`Cannot log return for gate pass in status ${locked.status}`);
      }

      const existingLines = await lineRepo.find({ where: { gatePassId: id } });
      const lineMap = new Map(existingLines.map((l) => [l.id, l]));

      for (const item of dto.lines) {
        const line = lineMap.get(item.lineId);
        if (!line) throw new NotFoundException(`Gate pass line ${item.lineId} not found`);
        const nextReturned = Number(line.returnedQty || 0) + Number(item.returnedQty || 0);
        if (nextReturned > Number(line.quantity || 0)) {
          throw new BadRequestException(
            `Returned quantity (${nextReturned}) exceeds dispatched quantity (${line.quantity}) for ${line.itemDescription}`,
          );
        }
        line.returnedQty = nextReturned;
        await lineRepo.save(line);
      }

      const updatedLines = await lineRepo.find({ where: { gatePassId: id } });
      const allReturned = updatedLines.every((l) => Number(l.returnedQty || 0) >= Number(l.quantity || 0));
      await gpRepo.update(id, {
        status: allReturned ? 'RETURNED' : 'PARTIALLY_RETURNED',
      });

      return gpRepo.findOne({ where: { id }, relations: ['lines'] });
    });
  }

  // ==================== STOCK TRANSFER NOTES (STN) ====================

  /** Active stores with a warehouse. Any of them can receive; `canSend` marks those in the caller's divisions. */
  async findTransferStores(companyId: string, allowedDivisionIds?: DivisionAccess) {
    const rows: Array<TransferStore> = await this.storeRepo.manager.query(
      `SELECT s.id, s.store_code AS "storeCode", s.store_name AS "storeName",
              s.division_id AS "divisionId", d.name AS "divisionName"
         FROM stores s
         JOIN warehouses w ON w.id = s.warehouse_id AND w.status = 'ACTIVE'
         LEFT JOIN divisions d ON d.id = s.division_id
        WHERE s.company_id = $1 AND s.status = 'ACTIVE'
        ORDER BY d.name NULLS LAST, s.store_name`,
      [companyId],
    );
    const scope = new Set(toDivisionList(allowedDivisionIds));
    return rows.map((row) => ({
      ...row,
      canSend: isUnrestricted(allowedDivisionIds) || (!!row.divisionId && scope.has(row.divisionId)),
    }));
  }

  /**
   * Source and destination stock per item, in one query. Without `itemIds` it searches the items the
   * source store can send. Available is on hand less reserved, because the stored `available` can be stale.
   */
  async findTransferStock(companyId: string, query: TransferStockQueryDto, allowedDivisionIds?: DivisionAccess) {
    const { from, to } = await this.loadTransferStores(
      this.storeRepo.manager, companyId, query.fromStoreId, query.toStoreId, allowedDivisionIds,
    );
    const itemIds = query.itemIds ? query.itemIds.split(',').map((id) => id.trim()).filter(Boolean) : null;
    if (itemIds?.some((id) => !UUID_PATTERN.test(id))) throw new BadRequestException('Select valid items');
    const words = (query.search || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    const rows = await this.storeRepo.manager.query(
      `WITH stock AS (
         SELECT b.item_id, b.warehouse_id, MIN(b.uom_id::text) AS uom_id, COUNT(DISTINCT b.uom_id) AS units,
                SUM(b.on_hand) AS on_hand, SUM(b.reserved) AS reserved
           FROM inventory_balances b
          WHERE b.company_id = $1 AND b.warehouse_id = ANY($2::uuid[]) AND b.status = 'ACTIVE'
            AND ($3::uuid[] IS NULL OR b.item_id = ANY($3::uuid[]))
          GROUP BY b.item_id, b.warehouse_id
       )
       SELECT i.id AS "itemId", i.item_code AS "itemCode", i.name AS "itemName",
              u.id AS "uomId", u.code AS "uomCode",
              COALESCE(src.on_hand, 0)::float AS "sourceOnHand",
              COALESCE(src.reserved, 0)::float AS "sourceReserved",
              GREATEST(COALESCE(src.on_hand - src.reserved, 0), 0)::float AS "sourceAvailable",
              COALESCE(dst.on_hand, 0)::float AS "destinationOnHand",
              (COALESCE(src.units, 1) > 1 OR COALESCE(dst.units, 1) > 1
                OR COALESCE(src.uom_id <> dst.uom_id, FALSE)) AS "unitConflict"
         FROM items i
         LEFT JOIN stock src ON src.item_id = i.id AND src.warehouse_id = $4::uuid
         LEFT JOIN stock dst ON dst.item_id = i.id AND dst.warehouse_id = $5::uuid
         LEFT JOIN uoms u ON u.id::text = COALESCE(src.uom_id, dst.uom_id, i.base_uom_id::text)
        WHERE i.company_id = $1
          AND CASE WHEN $3::uuid[] IS NULL THEN src.on_hand - src.reserved > 0 ELSE i.id = ANY($3::uuid[]) END
          AND NOT EXISTS (
            SELECT 1 FROM unnest($6::text[]) AS word
             WHERE position(word IN lower(i.item_code || ' ' || i.name)) = 0)
        ORDER BY i.name, i.item_code
        LIMIT 50`,
      [companyId, [from.warehouseId, to?.warehouseId].filter(Boolean), itemIds, from.warehouseId, to?.warehouseId || null, words],
    );
    return rows.map((row: any) => ({ ...row, destinationOnHand: to ? row.destinationOnHand : null }));
  }

  async findAllTransferNotes(
    companyId: string,
    query?: { status?: string; storeId?: string; dateFrom?: string; dateTo?: string; limit?: number | string; allDates?: boolean | string },
    allowedDivisionIds?: DivisionAccess,
  ) {
    const qb = this.transferNoteRepo
      .createQueryBuilder('mtn')
      .leftJoinAndSelect('mtn.lines', 'lines')
      .where('mtn.company_id = :companyId', { companyId });
    // Both ends see a transfer: the sending division and the receiving one.
    if (!isUnrestricted(allowedDivisionIds)) {
      const divisionIds = toDivisionList(allowedDivisionIds);
      if (divisionIds.length) {
        qb.andWhere('(mtn.from_division_id IN (:...divisionIds) OR mtn.to_division_id IN (:...divisionIds))', { divisionIds });
      } else {
        qb.andWhere('1 = 0');
      }
    }
    if (query?.status) qb.andWhere('mtn.status = :status', { status: query.status });
    if (query?.storeId) {
      qb.andWhere('(mtn.from_store_id = :storeId OR mtn.to_store_id = :storeId)', { storeId: query.storeId });
    }
    if (query?.dateFrom) qb.andWhere('mtn.created_at >= :dateFrom', { dateFrom: query.dateFrom });
    if (query?.dateTo) qb.andWhere('mtn.created_at <= :dateTo', { dateTo: query.dateTo });
    const hasExplicitWindow = Boolean(query?.dateFrom || query?.dateTo || query?.status || query?.allDates === true || query?.allDates === 'true');
    if (!hasExplicitWindow) {
      qb.andWhere("(mtn.created_at >= :recentSince OR mtn.status = 'DRAFT')", {
        recentSince: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
      });
    }
    // Property name, not column: with a joined collection + take(), TypeORM
    // pages through a sub-query that only resolves entity properties.
    qb.orderBy('mtn.createdAt', 'DESC');
    const safeLimit = Math.min(Math.max(Number(query?.limit) || 200, 1), 500);
    if (typeof (qb as any).take === 'function') (qb as any).take(safeLimit);
    return this.describeTransferNotes(await qb.getMany(), allowedDivisionIds);
  }

  /** Saves a transfer note as a draft or, with `post`, moves the stock in the same transaction. */
  async createTransferNote(
    dto: CreateTransferNoteDto,
    userId: string,
    companyId: string,
    allowedDivisionIds?: DivisionAccess,
    options: { post?: boolean; actor?: AdminAuditActor } = {},
  ) {
    if (dto.fromStoreId === dto.toStoreId) {
      throw new BadRequestException('Source store and destination store must be different');
    }
    if (new Set(dto.lines.map((l) => l.itemId)).size !== dto.lines.length) {
      throw new BadRequestException('Add each item only once');
    }
    const transferDate = dto.transferDate.slice(0, 10);
    if (transferDate > new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' })) {
      throw new BadRequestException('The transfer date cannot be in the future');
    }

    return this.transferNoteRepo.manager.transaction(async (manager) => {
      const { from, to } = await this.loadTransferStores(manager, companyId, dto.fromStoreId, dto.toStoreId, allowedDivisionIds);
      const noteRepo = manager.getRepository(StoreTransferNote);
      const lineRepo = manager.getRepository(StoreTransferNoteLine);
      const note = await noteRepo.save(noteRepo.create({
        companyId,
        mtnNumber: await this.nextTransferNumber(manager, companyId, transferDate.slice(0, 4)),
        fromStoreId: from.id,
        toStoreId: to!.id,
        fromDivisionId: from.divisionId,
        toDivisionId: to!.divisionId,
        transferDate,
        purpose: dto.purpose?.trim() || null,
        status: options.post ? 'POSTED' : 'DRAFT',
        postedBy: options.post ? userId : null,
        postedAt: options.post ? new Date() : null,
        createdBy: userId,
      }));
      const lines = await lineRepo.save(dto.lines.map((l, i) => lineRepo.create({
        transferNoteId: note.id,
        lineNumber: i + 1,
        itemId: l.itemId,
        uomId: l.uomId,
        quantity: round4(l.quantity),
        remarks: l.remarks?.trim() || null,
      })));
      const moved = options.post ? await this.moveTransferStock(manager, note, lines, from, to!, userId) : null;
      await this.auditTransfer(manager, note, from, to!, moved, lines.length, userId, options.actor);
      note.lines = lines;
      return (await this.describeTransferNotes([note], allowedDivisionIds, manager))[0];
    });
  }

  async postTransferNote(
    id: string,
    userId: string,
    companyId: string,
    allowedDivisionIds?: DivisionAccess,
    actor?: AdminAuditActor,
  ) {
    return this.transferNoteRepo.manager.transaction(async (manager) => {
      const noteRepo = manager.getRepository(StoreTransferNote);
      const note = await noteRepo.findOne({ where: { id, companyId }, lock: { mode: 'pessimistic_write' } });
      if (!note) throw new NotFoundException(`Stock transfer ${id} not found`);
      const { from, to } = await this.loadTransferStores(manager, companyId, note.fromStoreId, note.toStoreId, allowedDivisionIds);
      if (note.status !== 'DRAFT') throw new BadRequestException(`${note.mtnNumber} is already ${note.status.toLowerCase()}`);

      const lines = await manager.getRepository(StoreTransferNoteLine).find({
        where: { transferNoteId: id },
        order: { lineNumber: 'ASC' },
      });
      if (!lines.length) throw new BadRequestException('Cannot post a transfer with no items');
      const moved = await this.moveTransferStock(manager, note, lines, from, to!, userId);
      // Division of the stores as they are now, matching the ledger rows just written.
      const changes = {
        status: 'POSTED', postedBy: userId, postedAt: new Date(),
        fromDivisionId: from.divisionId, toDivisionId: to!.divisionId,
      };
      await noteRepo.update(note.id, changes);
      await this.auditTransfer(manager, note, from, to!, moved, lines.length, userId, actor);
      Object.assign(note, changes, { lines });
      return (await this.describeTransferNotes([note], allowedDivisionIds, manager))[0];
    });
  }

  /** Loads both stores of a transfer. The source must be in the caller's divisions; the destination may be in any. */
  private async loadTransferStores(
    manager: EntityManager,
    companyId: string,
    fromStoreId: string,
    toStoreId: string | undefined,
    allowedDivisionIds?: DivisionAccess,
  ): Promise<{ from: TransferStore & { warehouseId: string }; to?: TransferStore & { warehouseId: string } }> {
    const rows: Array<TransferStore & { warehouseId: string | null; status: string; warehouseStatus: string | null }> =
      await manager.query(
        `SELECT s.id, s.store_code AS "storeCode", s.store_name AS "storeName", s.division_id AS "divisionId",
                s.status, w.id AS "warehouseId", w.status AS "warehouseStatus"
           FROM stores s LEFT JOIN warehouses w ON w.id = s.warehouse_id
          WHERE s.company_id = $1 AND s.id = ANY($2::uuid[])`,
        [companyId, [fromStoreId, toStoreId].filter(Boolean)],
      );
    const pick = (id: string, label: string) => {
      const store = rows.find((r) => r.id === id);
      if (!store) throw new NotFoundException(`${label} store not found`);
      if (store.status !== 'ACTIVE') throw new BadRequestException(`${store.storeName} is not an active store`);
      if (!store.warehouseId || store.warehouseStatus !== 'ACTIVE') {
        throw new BadRequestException(`${store.storeName} has no active warehouse linked to it`);
      }
      return store as TransferStore & { warehouseId: string };
    };
    const from = pick(fromStoreId, 'Source');
    assertDivisionInScope(from.divisionId, allowedDivisionIds, 'You can only send stock from a store in your own division.');
    const to = toStoreId ? pick(toStoreId, 'Destination') : undefined;
    if (to && to.warehouseId === from.warehouseId) {
      throw new BadRequestException(`${from.storeName} and ${to.storeName} keep their stock in the same warehouse`);
    }
    return { from, to };
  }

  /** Next STN-YYYY-NNNN. The lock is held until the transaction ends, so two saves cannot share a number. */
  private async nextTransferNumber(manager: EntityManager, companyId: string, year: string): Promise<string> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`stock_transfer_number:${companyId}:${year}`]);
    const [row] = await manager.query(
      `SELECT COALESCE(MAX(substring(mtn_number FROM '^STN-[0-9]{4}-([0-9]{1,9})$')::int), 0) + 1 AS next
         FROM store_transfer_notes WHERE company_id = $1 AND mtn_number LIKE $2`,
      [companyId, `STN-${year}-%`],
    );
    return `STN-${year}-${String(row.next).padStart(4, '0')}`;
  }

  /**
   * Moves every line out of the source warehouse and into the destination, batch by batch and at the
   * source cost. Returns what was moved, for the audit log. Throws, and so rolls back, on any shortage.
   * All rows are locked first, then written together, so a long transfer stays quick.
   */
  private async moveTransferStock(
    manager: EntityManager,
    note: StoreTransferNote,
    lines: StoreTransferNoteLine[],
    from: TransferStore & { warehouseId: string },
    to: TransferStore & { warehouseId: string },
    userId: string,
  ): Promise<string> {
    const { companyId } = note;
    const itemIds = lines.map((l) => l.itemId);
    const warehouseIds = [from.warehouseId, to.warehouseId];
    // The keys InventoryBalanceService locks, taken up front in one order so that opposite transfers cannot deadlock.
    await manager.query(
      `SELECT pg_advisory_xact_lock(hashtext(k)) FROM (SELECT k FROM unnest($1::text[]) AS k ORDER BY k) AS keys`,
      [itemIds.flatMap((itemId) => warehouseIds.map((id) => `inventory_balance:${companyId}:${itemId}:${id}`))],
    );
    const balanceRepo = manager.getRepository(InventoryBalance);
    const ledgerRepo = manager.getRepository(StockLedger);
    const balances = await balanceRepo
      .createQueryBuilder('b')
      .setLock('pessimistic_write')
      .where('b.companyId = :companyId AND b.itemId IN (:...itemIds) AND b.warehouseId IN (:...warehouseIds)', {
        companyId, itemIds, warehouseIds,
      })
      .orderBy('b.id', 'ASC')
      .getMany();
    const items = new Map((await this.findNames(manager, 'items', itemIds)).map((i) => [i.id, `${i.name} · [${i.code}]`]));
    const units = new Map((await this.findNames(manager, 'uoms', [
      ...lines.map((l) => l.uomId), ...balances.map((b) => b.uomId),
    ])).map((u) => [u.id, u.code]));
    const transactionDate = documentTransactionDate(note.transferDate);
    const moved: string[] = [];
    const ledger: StockLedger[] = [];
    const changed = new Set<InventoryBalance>();

    for (const line of lines) {
      const item = items.get(line.itemId);
      if (!item) throw new BadRequestException(`Item ${line.itemId} not found`);
      const rows = balances.filter((b) => b.itemId === line.itemId);
      const source = rows.filter((b) => b.warehouseId === from.warehouseId && b.status === 'ACTIVE');
      const destination = rows.filter((b) => b.warehouseId === to.warehouseId);
      const quantity = round4(line.quantity);
      const unit = units.get(line.uomId) || '';
      const available = round4(source.reduce((sum, b) => sum + free(b), 0));
      if (rows.some((b) => b.uomId !== line.uomId)) {
        const kept = [...new Set(rows.map((b) => units.get(b.uomId)))].join(' and ');
        throw new BadRequestException(`${item} is kept in ${kept} in these stores, not only in ${unit}. Correct its unit before transferring it.`);
      }
      if (!(quantity > 0)) throw new BadRequestException(`Enter a transfer quantity above 0 for ${item}`);
      if (quantity > available) {
        throw new BadRequestException(
          `${from.storeName} has only ${Math.max(available, 0)} ${unit} of ${item} available. Reduce the transfer quantity of ${quantity} ${unit}.`,
        );
      }

      const destinationBefore = destination.reduce((sum, b) => sum + Number(b.onHand || 0), 0);
      let remaining = quantity;
      let costedQty = 0;
      let costedValue = 0;
      // Loose stock first, then the oldest batch.
      const ordered = source.filter((b) => free(b) > 0).sort((a, b) =>
        Number(!!a.batchId) - Number(!!b.batchId) || new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
      for (const balance of ordered) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, free(balance));
        remaining = round4(remaining - take);
        const unitCost = Number(balance.averageCost || balance.unitCost || 0) || null;
        if (unitCost) {
          costedQty += take;
          costedValue += take * unitCost;
        }
        const movement = {
          companyId, transactionDate, itemId: line.itemId, quantity: take, uomId: line.uomId,
          unitCost, totalCost: unitCost && round4(take * unitCost),
          batchId: balance.batchId, referenceType: 'STOCK_TRANSFER_NOTE',
          referenceId: note.id, referenceNumber: note.mtnNumber, createdBy: userId,
        };
        ledger.push(
          ledgerRepo.create({
            ...movement, transactionType: 'TRANSFER_OUT', direction: 'OUT', warehouseId: from.warehouseId,
            locationId: balance.locationId, divisionId: from.divisionId, notes: `Stock transfer ${note.mtnNumber} to ${to.storeName}`,
          }),
          ledgerRepo.create({
            ...movement, transactionType: 'TRANSFER_IN', direction: 'IN', warehouseId: to.warehouseId,
            divisionId: to.divisionId, notes: `Stock transfer ${note.mtnNumber} from ${from.storeName}`,
          }),
        );
        addStock(balance, -take);
        let target = destination.find((b) => !b.locationId && (b.batchId || null) === (balance.batchId || null));
        if (!target) {
          // The destination store has never held this item or batch.
          target = balanceRepo.create({
            companyId, itemId: line.itemId, warehouseId: to.warehouseId, locationId: null, batchId: balance.batchId,
            uomId: line.uomId, onHand: 0, reserved: 0, available: 0,
          });
          destination.push(target);
        }
        target.status = 'ACTIVE';
        addStock(target, take);
        changed.add(balance).add(target);
      }
      if (remaining > 0) throw new BadRequestException(`The stock of ${item} in ${from.storeName} changed. Reload and try again.`);
      if (costedQty > 0) {
        // Weighted average, as for a goods receipt (InventoryBalanceService.updateWeightedAverageCost).
        const rate = round4(costedValue / costedQty);
        const heldQty = Math.max(0, destinationBefore);
        const costOf = (b: InventoryBalance) => Number(b.averageCost || b.unitCost || 0);
        const heldCost = costOf(destination.find((b) => costOf(b) > 0) || destination[0]);
        const average = heldQty > 0 && heldCost > 0
          ? round4((heldQty * heldCost + quantity * rate) / (heldQty + quantity)) : rate;
        for (const balance of destination) {
          Object.assign(balance, { unitCost: rate, averageCost: average });
          changed.add(balance);
        }
      }
      moved.push(`${item} ${quantity} ${unit} (${from.storeCode} ${available} to ${round4(available - quantity)}, `
        + `${to.storeCode} ${round4(destinationBefore)} to ${round4(destinationBefore + quantity)})`);
    }
    await balanceRepo.save([...changed]);
    await ledgerRepo.save(ledger);
    return moved.join('; ');
  }

  private async auditTransfer(
    manager: EntityManager,
    note: StoreTransferNote,
    from: TransferStore,
    to: TransferStore,
    moved: string | null,
    lineCount: number,
    userId: string,
    actor?: AdminAuditActor,
  ): Promise<void> {
    await recordActivityLog(manager, {
      actor,
      actorId: userId,
      action: moved ? 'STOCK_TRANSFER_POSTED' : 'STOCK_TRANSFER_DRAFTED',
      targetType: 'STOCK_TRANSFER_NOTE',
      targetId: note.id,
      targetName: note.mtnNumber,
      details: `${note.mtnNumber} from ${from.storeName} to ${to.storeName}: ${moved || `${lineCount} item(s) saved as a draft, no stock moved`}`,
    });
  }

  private async findNames(manager: EntityManager, table: 'items' | 'uoms', ids: string[]): Promise<Array<{ id: string; code: string; name: string }>> {
    return manager.query(
      `SELECT id, ${table === 'items' ? 'item_code' : 'code'} AS code, name FROM ${table} WHERE id = ANY($1::uuid[])`,
      [[...new Set(ids)]],
    );
  }

  /**
   * Adds store, division, item and unit names. A receiving division cannot list the other division's stores itself.
   * A posting passes its own manager, so a failed read undoes the transfer instead of hiding one that was saved.
   */
  private async describeTransferNotes(
    notes: StoreTransferNote[],
    allowedDivisionIds?: DivisionAccess,
    manager: EntityManager = this.transferNoteRepo.manager,
  ) {
    if (!notes.length) return [];
    const lines = notes.flatMap((n) => n.lines || []);
    const [stores, items, units]: [TransferStore[], any[], any[]] = await Promise.all([
      manager.query(
        `SELECT s.id, s.store_code AS "storeCode", s.store_name AS "storeName",
                s.division_id AS "divisionId", d.name AS "divisionName"
           FROM stores s LEFT JOIN divisions d ON d.id = s.division_id WHERE s.id = ANY($1::uuid[])`,
        [[...new Set(notes.flatMap((n) => [n.fromStoreId, n.toStoreId]))]],
      ),
      this.findNames(manager, 'items', lines.map((l) => l.itemId)),
      this.findNames(manager, 'uoms', lines.map((l) => l.uomId)),
    ]);
    const storeById = new Map(stores.map((s) => [s.id, s]));
    const itemById = new Map(items.map((i) => [i.id, i]));
    const unitById = new Map(units.map((u) => [u.id, u]));
    const scope = new Set(toDivisionList(allowedDivisionIds));
    return notes.map((note) => {
      const fromStore = storeById.get(note.fromStoreId) || null;
      return {
        ...note,
        fromStore,
        toStore: storeById.get(note.toStoreId) || null,
        canSend: isUnrestricted(allowedDivisionIds) || (!!fromStore?.divisionId && scope.has(fromStore.divisionId)),
        lines: [...(note.lines || [])].sort((a, b) => a.lineNumber - b.lineNumber).map((l) => ({
          ...l,
          quantity: Number(l.quantity),
          itemCode: itemById.get(l.itemId)?.code,
          itemName: itemById.get(l.itemId)?.name,
          uomCode: unitById.get(l.uomId)?.code,
        })),
      };
    });
  }
}
