import { Injectable, NotFoundException, BadRequestException, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { PurchaseReturn, PurchaseReturnLine, PurchaseOrder, PurchaseOrderLine, GoodsReceipt } from '../entities';
import { CreatePurchaseReturnDto, PurchaseReturnFilterDto } from '../dto';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { FinanceAutoPostingService } from '../../finance/services/finance-auto-posting.service';
import { Item, UomConversion } from '../../item/entities';
import { normalizeCurrency, requireExchangeRate, round2, round4 } from '../utils/procurement-fx.util';
import { derivePoReceiptStatus } from '../utils/po-receipt-sync.util';
import { ProcurementActorContext, assertAdmin, auditAdminOverride } from '../utils/procurement-actor.util';
import { saveNumbered } from '../utils/document-number.util';

const RETURN_REFERENCE_TYPE = 'PURCHASE_RETURN';
const QTY_EPSILON = 0.000001;

@Injectable()
export class PurchaseReturnService {
  private readonly logger = new Logger(PurchaseReturnService.name);

  constructor(
    @InjectRepository(PurchaseReturn)
    private readonly repo: Repository<PurchaseReturn>,
    @InjectRepository(PurchaseReturnLine)
    private readonly lineRepo: Repository<PurchaseReturnLine>,
    private readonly stockLedgerService: StockLedgerService,
    private readonly inventoryBalanceService: InventoryBalanceService,
    @Optional()
    private readonly autoPosting?: FinanceAutoPostingService,
  ) { }

  async create(dto: CreatePurchaseReturnDto, userId?: string): Promise<PurchaseReturn> {
    for (const l of dto.lines || []) {
      if (!(Number(l.quantity) > 0)) {
        throw new BadRequestException('Every return line needs a quantity greater than zero.');
      }
    }

    const totalAmount = Math.round(
      (dto.lines || []).reduce((sum, l) => sum + Number(l.quantity || 0) * Number(l.unitPrice || 0), 0) * 100,
    ) / 100;

    const purchaseReturn = this.repo.create({
      ...dto,
      currencyCode: dto.currencyCode ? normalizeCurrency(dto.currencyCode) : null,
      exchangeRate: Number(dto.exchangeRate) > 0 ? Number(dto.exchangeRate) : null,
      totalAmount,
      lines: undefined,
      status: 'DRAFT',
      createdBy: userId || null,
      updatedBy: userId || null,
    });
    const saved = await saveNumbered(
      this.repo.manager,
      { type: 'PRET', companyId: dto.companyId, warehouseId: dto.warehouseId },
      dto.returnCode,
      (manager, returnCode) => manager.save(PurchaseReturn, Object.assign(purchaseReturn, { returnCode })),
    );

    if (dto.lines && dto.lines.length > 0) {
      for (const lineDto of dto.lines) {
        const line = this.lineRepo.create({
          returnId: saved.id,
          ...lineDto,
          createdBy: userId || null,
          updatedBy: userId || null,
        });
        await this.lineRepo.save(line);
      }
    }

    return this.findOne(saved.id);
  }

  async findAll(filter: PurchaseReturnFilterDto): Promise<{ data: PurchaseReturn[]; total: number }> {
    const { page = 1, limit = 20, companyId, poId, status, search, sortField = 'createdAt', sortOrder = 'DESC' } = filter;
    const qb = this.repo.createQueryBuilder('pr')
      .leftJoinAndSelect('pr.supplier', 'supplier')
      .leftJoinAndSelect('pr.po', 'po');
    let hasWhere = false;
    if (companyId) { qb.where('pr.companyId = :companyId', { companyId }); hasWhere = true; }
    if (poId) { qb[hasWhere ? 'andWhere' : 'where']('pr.poId = :poId', { poId }); hasWhere = true; }
    if (status) { qb[hasWhere ? 'andWhere' : 'where']('pr.status = :status', { status }); hasWhere = true; }
    if (search) { qb[hasWhere ? 'andWhere' : 'where']('(pr.returnCode ILIKE :search)', { search: `%${search}%` }); hasWhere = true; }
    const validSortFields = ['createdAt', 'returnCode', 'returnDate', 'status'];
    const field = validSortFields.includes(sortField) ? sortField : 'createdAt';
    const order = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    qb.orderBy(`pr.${field}`, order);
    qb.skip((page - 1) * limit).take(limit);
    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  async findOne(id: string): Promise<PurchaseReturn> {
    const purchaseReturn = await this.repo.findOne({
      where: { id },
      relations: ['supplier', 'po', 'warehouse', 'lines', 'lines.item', 'lines.uom', 'lines.poLine'],
    });
    if (!purchaseReturn) throw new NotFoundException(`Purchase return with ID '${id}' not found`);
    return purchaseReturn;
  }

  async approve(id: string, userId?: string): Promise<PurchaseReturn> {
    const purchaseReturn = await this.findOne(id);
    if (purchaseReturn.status !== 'DRAFT') throw new BadRequestException('Can only approve returns in DRAFT status');
    purchaseReturn.status = 'APPROVED';
    purchaseReturn.approvedBy = userId || null;
    purchaseReturn.approvedAt = new Date();
    purchaseReturn.updatedBy = userId || null;
    return this.repo.save(purchaseReturn);
  }

  async ship(id: string, userId?: string): Promise<PurchaseReturn> {
    const purchaseReturn = await this.findOne(id);
    if (purchaseReturn.status !== 'APPROVED') throw new BadRequestException('Can only ship returns in APPROVED status');
    purchaseReturn.status = 'SHIPPED';
    purchaseReturn.updatedBy = userId || null;
    return this.repo.save(purchaseReturn);
  }

  /** Convert a quantity in the line UOM (e.g. GRS) into the item's base stock UOM (e.g. PCS). */
  private async toBaseQty(
    manager: EntityManager,
    itemId: string,
    uomId: string,
    qty: number,
  ): Promise<{ qty: number; uomId: string }> {
    if (itemId && uomId) {
      const itemRepo = manager.getRepository(Item);
      const item = itemRepo && typeof itemRepo.findOne === 'function'
        ? await itemRepo.findOne({ where: { id: itemId } })
        : null;
      if (item && item.baseUomId && item.baseUomId !== uomId) {
        const conv = await manager.getRepository(UomConversion).findOne({
          where: { fromUomId: uomId, toUomId: item.baseUomId },
        });
        if (conv && Number(conv.conversionFactor) > 0) {
          return { qty: qty * Number(conv.conversionFactor), uomId: item.baseUomId };
        }
      }
    }
    return { qty, uomId };
  }

  /**
   * Complete a shipped return - ONE transaction, row-locked so a double click
   * can never post it twice:
   *  - stock leaves the warehouse in the item's BASE unit (GRS -> PCS), with
   *    base-currency cost, plus the matching inventory-balance reduction;
   *  - PO line received quantities, PO received value and PO status;
   *  - debit note: DR 2000 AP for the already-invoiced part (reduces the
   *    supplier balance) / DR 2010 GRN Clearing for the not-yet-invoiced part,
   *    CR 1210 Inventory - tagged with the supplier, in base currency (PKR).
   */
  async complete(id: string, userId?: string): Promise<PurchaseReturn> {
    await this.repo.manager.transaction(async (manager) => {
      const returnRepo = manager.getRepository(PurchaseReturn);
      const locked = await returnRepo.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!locked) throw new NotFoundException(`Purchase return with ID '${id}' not found`);
      if (locked.status !== 'SHIPPED') {
        throw new BadRequestException('Can only complete returns in SHIPPED status');
      }
      const lines = await manager.getRepository(PurchaseReturnLine).find({ where: { returnId: id } });

      const poRepo = manager.getRepository(PurchaseOrder);
      const poLineRepo = manager.getRepository(PurchaseOrderLine);
      const po = locked.poId ? await poRepo.findOne({ where: { id: locked.poId } }) : null;
      const grnRepo = manager.getRepository(GoodsReceipt);
      const grn = locked.grnId && grnRepo && typeof grnRepo.findOne === 'function'
        ? await grnRepo.findOne({ where: { id: locked.grnId } })
        : null;
      const currency = normalizeCurrency(locked.currencyCode || grn?.currencyCode || po?.currencyCode);
      const hasValue = lines.some((l) => Number(l.quantity || 0) > 0 && Number(l.unitPrice || 0) > 0);
      const fxRate = hasValue
        ? requireExchangeRate(currency, `Purchase return ${locked.returnCode}`, locked.exchangeRate, grn?.exchangeRate, po?.exchangeRate)
        : 1;
      const poLines = locked.poId ? await poLineRepo.find({ where: { poId: locked.poId } }) : [];
      const poLineById = new Map(poLines.map((l) => [l.id, l]));

      let returnTotal = 0; // document currency
      let clearingBase = 0; // base currency - not yet invoiced portion
      let totalBase = 0; // base currency

      for (const line of lines) {
        const quantity = Number(line.quantity || 0);
        if (quantity <= 0) continue;
        const unitPrice = Number(line.unitPrice || 0);
        const poLine =
          (line.poLineId ? poLineById.get(line.poLineId) : undefined) ||
          poLines.find((l) => l.itemId === line.itemId);

        const receivedBefore = Number(poLine?.receivedQuantity || 0);
        if (poLine && quantity > receivedBefore + QTY_EPSILON) {
          throw new BadRequestException(
            `Return quantity ${quantity} exceeds the quantity still received on the purchase order (${receivedBefore}).`,
          );
        }

        const base = await this.toBaseQty(manager, line.itemId, line.uomId, quantity);
        const lineBase = round4(quantity * unitPrice * fxRate);
        const unitCost = lineBase > 0 && base.qty > 0 ? round4(lineBase / base.qty) : null;

        await this.stockLedgerService.create({
          companyId: locked.companyId,
          transactionType: 'PURCHASE_RETURN',
          transactionDate: locked.returnDate || undefined,
          itemId: line.itemId,
          warehouseId: locked.warehouseId,
          quantity: base.qty,
          unitCost,
          totalCost: unitCost ? round4(base.qty * unitCost) : null,
          uomId: base.uomId,
          direction: 'OUT',
          referenceType: RETURN_REFERENCE_TYPE,
          referenceId: locked.id,
          referenceNumber: locked.returnCode,
          notes: `Purchase return ${locked.returnCode}${base.qty !== quantity ? ` (${quantity} converted to ${base.qty})` : ''}`,
          createdBy: userId ?? undefined,
        }, manager);
        await this.inventoryBalanceService.updateBalance(
          locked.companyId, line.itemId, locked.warehouseId,
          null, null, base.uomId, base.qty, 'OUT', manager,
        );

        if (poLine) {
          // Returned goods first reverse what has not been invoiced yet (still in 2010).
          const invoicedQty = Number(poLine.invoicedQuantity || 0);
          const uninvoiced = Math.max(0, receivedBefore - invoicedQty);
          const clearingQty = Math.min(quantity, uninvoiced);
          clearingBase += clearingQty * unitPrice * fxRate;

          const nextReceived = Math.max(0, receivedBefore - quantity);
          await poLineRepo.update(poLine.id, { receivedQuantity: nextReceived });
          poLine.receivedQuantity = nextReceived;
        }

        returnTotal += quantity * unitPrice;
        totalBase += lineBase;
      }

      returnTotal = round2(returnTotal);
      totalBase = round2(totalBase);
      clearingBase = round2(Math.min(clearingBase, totalBase));

      if (po) {
        const updates: Partial<PurchaseOrder> = {};
        if (returnTotal > 0) {
          updates.receivedAmount = Math.max(0, round2(Number(po.receivedAmount || 0) - returnTotal));
        }
        const anyReceived = poLines.some((l) => Number(l.receivedQuantity || 0) > QTY_EPSILON);
        const allReceived =
          poLines.length > 0 &&
          poLines.every((l) => Number(l.receivedQuantity || 0) >= Number(l.quantity || 0) - QTY_EPSILON);
        const nextStatus = derivePoReceiptStatus(po.status, po.approvedAt, anyReceived, allReceived);
        if (nextStatus !== po.status) updates.status = nextStatus;
        if (Object.keys(updates).length) await poRepo.update(po.id, updates);
      }

      if (this.autoPosting && totalBase > 0) {
        await this.autoPosting.postPurchaseReturnDebitNote(
          locked.companyId,
          locked.returnCode,
          locked.id,
          totalBase,
          userId,
          manager,
          {
            supplierId: locked.supplierId,
            useInventoryAsset: true,
            grnClearingAmount: clearingBase,
            entryDate: locked.returnDate ? new Date(locked.returnDate) : new Date(),
          },
        );
      }

      await returnRepo.update(locked.id, {
        totalAmount: returnTotal,
        currencyCode: currency,
        exchangeRate: fxRate,
        status: 'COMPLETED',
        postedBy: userId || null,
        postedAt: new Date(),
        updatedBy: userId || null,
      } as any);
    });

    return this.findOne(id);
  }

  /** Entity manager, used by the controller to resolve the caller's roles. */
  get manager(): EntityManager {
    return this.repo.manager;
  }

  /**
   * Edit a return. Regular users: DRAFT. Administrators: APPROVED / SHIPPED too.
   * A COMPLETED return must be cancelled (reversed) first.
   */
  async update(id: string, dto: Partial<CreatePurchaseReturnDto>, userId?: string, ctx?: ProcurementActorContext): Promise<PurchaseReturn> {
    const existing = await this.findOne(id);
    const previousStatus = existing.status;
    if (['COMPLETED', 'CANCELLED'].includes(existing.status)) {
      throw new BadRequestException(`A ${existing.status.toLowerCase()} return cannot be edited. ${existing.status === 'COMPLETED' ? 'Cancel (reverse) it first.' : 'Reopen it first.'}`);
    }
    const override = existing.status !== 'DRAFT';
    if (override) assertAdmin(ctx, 'Only DRAFT returns can be edited. Ask an Administrator to edit an approved return.');
    const d: any = dto;
    const header: any = { id, updatedBy: userId || null };
    for (const f of ['returnDate', 'reason', 'notes', 'warehouseId', 'grnId', 'currencyCode']) {
      if (d[f] !== undefined) header[f] = d[f] === '' ? null : d[f];
    }
    if (d.exchangeRate !== undefined) header.exchangeRate = Number(d.exchangeRate) > 0 ? Number(d.exchangeRate) : null;
    await this.repo.manager.transaction(async (manager) => {
      if (Array.isArray(d.lines)) {
        for (const l of d.lines) {
          if (!(Number(l.quantity) > 0)) throw new BadRequestException('Every return line needs a quantity greater than zero.');
        }
        await manager.getRepository(PurchaseReturnLine).delete({ returnId: id });
        for (const lineDto of d.lines) {
          await manager.getRepository(PurchaseReturnLine).save(manager.getRepository(PurchaseReturnLine).create({
            ...lineDto, id: undefined, returnId: id, createdBy: userId || null, updatedBy: userId || null,
          }));
        }
        header.totalAmount = round2(d.lines.reduce((sum: number, l: any) => sum + Number(l.quantity || 0) * Number(l.unitPrice || 0), 0));
      }
      await manager.getRepository(PurchaseReturn).save(header);
      if (override) {
        await auditAdminOverride(manager, ctx, {
          action: 'ADMIN_OVERRIDE_EDIT', targetType: 'PURCHASE_RETURN', targetId: id, targetName: existing.returnCode,
          previousStatus, details: `Administrator edited purchase return ${existing.returnCode} in ${previousStatus} status.`,
        });
      }
    });
    return this.findOne(id);
  }

  /**
   * Cancel a return. Not yet completed: any user with cancel rights.
   * COMPLETED (Administrator only): the whole completion is reversed in ONE
   * transaction - stock comes back IN (base unit), PO line received
   * quantities / value / status are restored and the debit-note journal is
   * reversed (so the supplier balance is restored).
   */
  async cancel(
    id: string,
    userId?: string,
    ctx?: ProcurementActorContext,
    opts?: { reason?: string },
    outer?: EntityManager,
  ): Promise<PurchaseReturn> {
    const existing = await this.findOne(id);
    if (existing.status === 'CANCELLED') throw new BadRequestException('Purchase return is already cancelled');
    if (existing.status !== 'COMPLETED') {
      await (outer || this.repo.manager).getRepository(PurchaseReturn).update(id, { status: 'CANCELLED', updatedBy: userId || null });
      return this.findOne(id);
    }
    assertAdmin(ctx, 'Cannot cancel a completed return. Ask an Administrator to reverse it.');

    await (outer || this.repo.manager).transaction(async (manager) => {
      const returnRepo = manager.getRepository(PurchaseReturn);
      const locked = await returnRepo.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!locked || locked.status !== 'COMPLETED') {
        throw new BadRequestException('Purchase return is no longer completed. Refresh and try again.');
      }
      const lines = await manager.getRepository(PurchaseReturnLine).find({ where: { returnId: id } });
      const poRepo = manager.getRepository(PurchaseOrder);
      const poLineRepo = manager.getRepository(PurchaseOrderLine);
      const po = locked.poId ? await poRepo.findOne({ where: { id: locked.poId } }) : null;
      const poLines = locked.poId ? await poLineRepo.find({ where: { poId: locked.poId } }) : [];
      const poLineById = new Map(poLines.map((l) => [l.id, l]));
      const fxRate = Number(locked.exchangeRate) > 0 ? Number(locked.exchangeRate) : 1;
      let returnTotal = 0;

      for (const line of lines) {
        const quantity = Number(line.quantity || 0);
        if (quantity <= 0) continue;
        const unitPrice = Number(line.unitPrice || 0);
        const base = await this.toBaseQty(manager, line.itemId, line.uomId, quantity);
        const lineBase = round4(quantity * unitPrice * fxRate);
        const unitCost = lineBase > 0 && base.qty > 0 ? round4(lineBase / base.qty) : null;
        await this.stockLedgerService.create({
          companyId: locked.companyId,
          transactionType: 'ADJUSTMENT',
          transactionDate: new Date(),
          itemId: line.itemId,
          warehouseId: locked.warehouseId,
          quantity: base.qty,
          unitCost,
          totalCost: unitCost ? round4(base.qty * unitCost) : null,
          uomId: base.uomId,
          direction: 'IN',
          referenceType: RETURN_REFERENCE_TYPE,
          referenceId: locked.id,
          referenceNumber: locked.returnCode,
          notes: `Reversal of purchase return ${locked.returnCode}`,
          createdBy: userId ?? undefined,
        }, manager);
        await this.inventoryBalanceService.updateBalance(
          locked.companyId, line.itemId, locked.warehouseId, null, null, base.uomId, base.qty, 'IN', manager,
        );
        const poLine = (line.poLineId ? poLineById.get(line.poLineId) : undefined) || poLines.find((l) => l.itemId === line.itemId);
        if (poLine) {
          const next = Number(poLine.receivedQuantity || 0) + quantity;
          await poLineRepo.update(poLine.id, { receivedQuantity: next });
          poLine.receivedQuantity = next;
        }
        returnTotal += quantity * unitPrice;
      }

      if (po) {
        const anyReceived = poLines.some((l) => Number(l.receivedQuantity || 0) > QTY_EPSILON);
        const allReceived = poLines.length > 0 && poLines.every((l) => Number(l.receivedQuantity || 0) >= Number(l.quantity || 0) - QTY_EPSILON);
        const updates: Partial<PurchaseOrder> = { receivedAmount: round2(Number(po.receivedAmount || 0) + returnTotal) };
        const nextStatus = derivePoReceiptStatus(po.status, po.approvedAt, anyReceived, allReceived);
        if (nextStatus !== po.status) updates.status = nextStatus;
        await poRepo.update(po.id, updates);
      }

      if (this.autoPosting) {
        await this.autoPosting.reverseDocumentJournals({
          companyId: locked.companyId,
          referenceType: 'PURCHASE_RETURN',
          referenceId: locked.id,
          reason: `purchase return ${locked.returnCode} cancelled`,
          actorId: userId,
          manager,
        });
      }

      await returnRepo.update(locked.id, { status: 'CANCELLED', updatedBy: userId || null } as any);
      await auditAdminOverride(manager, ctx, {
        action: 'ADMIN_OVERRIDE_CANCEL', targetType: 'PURCHASE_RETURN', targetId: locked.id, targetName: locked.returnCode,
        previousStatus: 'COMPLETED',
        details: `Administrator reversed completed purchase return ${locked.returnCode}: stock restored, PO receipt restored and debit note reversed.${opts?.reason ? ` Reason: ${opts.reason}` : ''}`,
      });
    });
    return this.findOne(id);
  }

  /** Administrator: reopen a cancelled return as DRAFT. */
  async reopen(id: string, ctx: ProcurementActorContext, reason?: string): Promise<PurchaseReturn> {
    assertAdmin(ctx, 'Only an Administrator can reopen a purchase return.');
    const existing = await this.findOne(id);
    if (existing.status !== 'CANCELLED') throw new BadRequestException('Only cancelled returns can be reopened.');
    await this.repo.manager.transaction(async (manager) => {
      await manager.getRepository(PurchaseReturn).update(id, {
        status: 'DRAFT', approvedBy: null, approvedAt: null, postedBy: null, postedAt: null, updatedBy: ctx.userId || null,
      } as any);
      await auditAdminOverride(manager, ctx, {
        action: 'ADMIN_OVERRIDE_REOPEN', targetType: 'PURCHASE_RETURN', targetId: id, targetName: existing.returnCode,
        previousStatus: 'CANCELLED', details: `Administrator reopened purchase return ${existing.returnCode} as DRAFT.${reason ? ` Reason: ${reason}` : ''}`,
      });
    });
    return this.findOne(id);
  }

  /**
   * Delete a return. Regular users: DRAFT / CANCELLED. Administrators:
   * APPROVED / SHIPPED too. A COMPLETED return must be cancelled (reversed) first.
   */
  async remove(id: string, ctx?: ProcurementActorContext) {
    const existing = await this.findOne(id);
    if (existing.status === 'COMPLETED') {
      throw new BadRequestException(`Purchase return ${existing.returnCode} is completed. Cancel (reverse) it before deleting.`);
    }
    const override = !['DRAFT', 'CANCELLED'].includes(existing.status);
    if (override) assertAdmin(ctx, 'Only DRAFT or CANCELLED returns can be deleted. Ask an Administrator.');
    await this.repo.manager.transaction(async (manager) => {
      await manager.getRepository(PurchaseReturnLine).delete({ returnId: id });
      await manager.getRepository(PurchaseReturn).delete({ id });
      if (override) {
        await auditAdminOverride(manager, ctx, {
          action: 'ADMIN_OVERRIDE_DELETE', targetType: 'PURCHASE_RETURN', targetId: id, targetName: existing.returnCode,
          previousStatus: existing.status, details: `Administrator deleted purchase return ${existing.returnCode}.`,
        });
      }
    });
    return { id, returnCode: existing.returnCode, status: existing.status };
  }
}
