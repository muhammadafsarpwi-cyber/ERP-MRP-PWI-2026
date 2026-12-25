import { Injectable, NotFoundException, BadRequestException, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { RequestForQuotation, RfqLine, RfqSupplier } from '../entities';
import { CreateRfqDto, RfqFilterDto } from '../dto';
import { SOURCING_DIVISION_WAREHOUSE_SQL } from '../../../database/migrations/1843000000000-SourcingDivisionWarehouse';
import { SOURCING_STATUS_CHECK_SQL } from '../utils/sourcing-status.util';
import { applySourcingTarget } from '../utils/sourcing-target.util';
import { saveNumbered } from '../utils/document-number.util';
import { ProcurementActorContext, assertAdmin, auditAdminOverride } from '../utils/procurement-actor.util';

@Injectable()
export class RfqService implements OnModuleInit {
  private readonly logger = new Logger(RfqService.name);

  constructor(
    @InjectRepository(RequestForQuotation)
    private readonly repo: Repository<RequestForQuotation>,
    @InjectRepository(RfqLine)
    private readonly lineRepo: Repository<RfqLine>,
    @InjectRepository(RfqSupplier)
    private readonly rfqSupplierRepo: Repository<RfqSupplier>,
  ) {}

  /**
   * `rfq_suppliers` was created (migration 1812) without the `is_active`
   * column that `RfqSupplier` inherits from `BaseEntity`, so every RFQ list
   * query failed with "column rfqSuppliers.is_active does not exist". Add it
   * idempotently at startup, as other modules do for their schema drift.
   */
  async onModuleInit(): Promise<void> {
    try {
      await this.rfqSupplierRepo.query(
        `ALTER TABLE rfq_suppliers ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true`,
      );
      this.logger.log('Verified rfq_suppliers.is_active column.');
    } catch (e: any) {
      this.logger.error(`Could not verify rfq_suppliers.is_active: ${e?.message || e}`);
    }
    // The RFQ and quotation entities select these columns, so add them before the first request.
    try {
      for (const sql of SOURCING_DIVISION_WAREHOUSE_SQL) await this.repo.query(sql);
      this.logger.log('Verified RFQ and quotation division / warehouse columns.');
    } catch (e: any) {
      this.logger.error(`Could not verify RFQ and quotation division / warehouse columns: ${e?.message || e}`);
    }
    try {
      for (const sql of SOURCING_STATUS_CHECK_SQL) await this.repo.query(sql);
      this.logger.log('Verified RFQ and quotation status checks.');
    } catch (e: any) {
      this.logger.error(`Could not verify RFQ and quotation status checks: ${e?.message || e}`);
    }
  }

  async create(dto: CreateRfqDto, userId?: string): Promise<RequestForQuotation> {
    const supplierIds = Array.from(
      new Set([
        ...(Array.isArray(dto.supplierIds) ? dto.supplierIds.filter(Boolean) : []),
        ...(dto.supplierId ? [dto.supplierId] : []),
      ]),
    );
    if (supplierIds.length === 0) {
      throw new BadRequestException('At least one supplier must be selected for the RFQ');
    }

    const { lines, purchaseType, supplierIds: _sIds, ...restDto } = dto;
    const rfq = this.repo.create({
      ...restDto,
      supplierId: supplierIds[0],
      status: 'DRAFT',
      createdBy: userId || null,
      updatedBy: userId || null,
    });
    const saved = await saveNumbered(
      this.repo.manager,
      { type: 'RFQ', companyId: dto.companyId, divisionId: dto.divisionId, warehouseId: dto.warehouseId },
      dto.rfqCode,
      (manager, rfqCode) => manager.save(RequestForQuotation, Object.assign(rfq, { rfqCode })),
    );

    for (const sId of supplierIds) {
      const rs = this.rfqSupplierRepo.create({
        rfqId: saved.id,
        supplierId: sId,
        status: 'PENDING',
        createdBy: userId || null,
        updatedBy: userId || null,
      });
      await this.rfqSupplierRepo.save(rs);
    }

    if (dto.lines && dto.lines.length > 0) {
      for (const lineDto of dto.lines) {
        const line = this.lineRepo.create({
          rfqId: saved.id,
          ...lineDto,
          createdBy: userId || null,
          updatedBy: userId || null,
        });
        await this.lineRepo.save(line);
      }
    }

    return this.findOne(saved.id);
  }

  async findAll(filter: RfqFilterDto): Promise<{ data: RequestForQuotation[]; total: number }> {
    const { page = 1, limit = 20, companyId, supplierId, status, search, sortField = 'createdAt', sortOrder = 'DESC' } = filter;
    const qb = this.repo.createQueryBuilder('rfq')
      .leftJoinAndSelect('rfq.supplier', 'supplier')
      .leftJoinAndSelect('rfq.rfqSuppliers', 'rfqSuppliers')
      .leftJoinAndSelect('rfqSuppliers.supplier', 'rfqSupplierEntity');
    let hasWhere = false;
    if (companyId) { qb.where('rfq.companyId = :companyId', { companyId }); hasWhere = true; }
    if (supplierId) {
      qb[hasWhere ? 'andWhere' : 'where'](
        '(rfq.supplierId = :supplierId OR rfqSuppliers.supplierId = :supplierId)',
        { supplierId },
      );
      hasWhere = true;
    }
    if (status) { qb[hasWhere ? 'andWhere' : 'where']('rfq.status = :status', { status }); hasWhere = true; }
    if (search) { qb[hasWhere ? 'andWhere' : 'where']('(rfq.title ILIKE :search OR rfq.rfqCode ILIKE :search)', { search: `%${search}%` }); hasWhere = true; }
    const validSortFields = ['createdAt', 'rfqCode', 'title', 'status'];
    const field = validSortFields.includes(sortField) ? sortField : 'createdAt';
    const order = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    qb.orderBy(`rfq.${field}`, order);
    qb.skip((page - 1) * limit).take(limit);
    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  async findOne(id: string): Promise<RequestForQuotation> {
    const rfq = await this.repo.findOne({
      where: { id },
      relations: [
        'supplier',
        'rfqSuppliers',
        'rfqSuppliers.supplier',
        'requisition',
        'lines',
        'lines.item',
        'lines.uom',
      ],
    });
    if (!rfq) throw new NotFoundException(`RFQ with ID '${id}' not found`);
    return rfq;
  }

  async send(id: string, userId?: string): Promise<RequestForQuotation> {
    const rfq = await this.findOne(id);
    if (rfq.status !== 'DRAFT') {
      throw new BadRequestException('Can only send RFQs in DRAFT status');
    }
    rfq.status = 'SENT';
    rfq.updatedBy = userId || null;
    await this.repo.save(rfq);

    await this.rfqSupplierRepo
      .createQueryBuilder()
      .update(RfqSupplier)
      .set({ sentAt: new Date(), updatedBy: userId || null })
      .where('rfq_id = :rfqId AND sent_at IS NULL', { rfqId: id })
      .execute();

    return this.findOne(id);
  }

  async addSuppliers(rfqId: string, supplierIds: string[], userId?: string): Promise<RequestForQuotation> {
    const rfq = await this.findOne(rfqId);
    if (rfq.status === 'CANCELLED' || rfq.status === 'AWARDED' || rfq.status === 'CLOSED') {
      throw new BadRequestException(`Cannot add suppliers to an RFQ in '${rfq.status}' status`);
    }
    const existingIds = new Set((rfq.rfqSuppliers || []).map((rs) => rs.supplierId));
    for (const sId of Array.from(new Set(supplierIds.filter(Boolean)))) {
      if (!existingIds.has(sId)) {
        await this.rfqSupplierRepo.save(
          this.rfqSupplierRepo.create({
            rfqId,
            supplierId: sId,
            status: 'PENDING',
            sentAt: rfq.status === 'SENT' ? new Date() : null,
            createdBy: userId || null,
            updatedBy: userId || null,
          }),
        );
      }
    }
    return this.findOne(rfqId);
  }

  /** Entity manager, used by the controller to resolve the caller's roles. */
  get manager(): EntityManager {
    return this.repo.manager;
  }

  /** Quotations received for the RFQ and the purchase orders raised from them. */
  private async downstream(id: string): Promise<{ quotations: number; pos: string[] }> {
    const q: any[] = await this.repo.manager.query(`SELECT COUNT(*)::int AS n FROM quotations WHERE rfq_id = $1`, [id]);
    const pos: any[] = await this.repo.manager.query(
      `SELECT po.po_code FROM purchase_orders po JOIN quotations q ON q.id = po.quotation_id WHERE q.rfq_id = $1`, [id],
    );
    return { quotations: Number(q?.[0]?.n || 0), pos: (pos || []).map((r) => r.po_code) };
  }

  /** Edit an RFQ. Regular users: DRAFT only. Administrators: any status. */
  async update(
    id: string,
    dto: Partial<CreateRfqDto>,
    userId?: string,
    ctx?: ProcurementActorContext,
  ): Promise<RequestForQuotation> {
    const rfq = await this.findOne(id);
    const previousStatus = rfq.status;
    const override = rfq.status !== 'DRAFT';
    if (override) assertAdmin(ctx, 'Only DRAFT RFQs can be edited. Ask an Administrator to edit a sent RFQ.');
    if (rfq.status === 'CANCELLED') throw new BadRequestException('A cancelled RFQ cannot be edited. Reopen it first.');

    const d: any = dto;
    if (d.title !== undefined) rfq.title = d.title || null;
    if (d.description !== undefined) rfq.description = d.description || null;
    if (d.issueDate !== undefined) rfq.issueDate = d.issueDate || null;
    if (d.dueDate !== undefined) rfq.dueDate = d.dueDate || null;
    if (d.notes !== undefined) rfq.notes = d.notes || null;
    applySourcingTarget(rfq, d);
    rfq.updatedBy = userId || null;
    const { lines: _l, rfqSuppliers: _s, supplier: _sp, requisition: _r, ...header } = rfq as any;

    await this.repo.manager.transaction(async (manager) => {
      await manager.getRepository(RequestForQuotation).save(header);
      const signature = (ls: any[]) =>
        (ls || []).map((l) => `${l.itemId}:${Number(l.quantity || 0)}`).sort().join('|');
      const linesChanged = Array.isArray(d.lines) && signature(d.lines) !== signature(rfq.lines || []);
      if (linesChanged) {
        const { quotations } = await this.downstream(id);
        if (quotations > 0) {
          throw new BadRequestException('RFQ lines cannot be changed after quotations have been received.');
        }
        await manager.getRepository(RfqLine).delete({ rfqId: id });
        for (const lineDto of d.lines) {
          await manager.getRepository(RfqLine).save(
            manager.getRepository(RfqLine).create({ ...lineDto, id: undefined, rfqId: id, createdBy: userId || null, updatedBy: userId || null }),
          );
        }
      }
      if (Array.isArray(d.supplierIds) && d.supplierIds.length) {
        const existing = new Set((rfq.rfqSuppliers || []).map((rs) => rs.supplierId));
        for (const sId of Array.from(new Set(d.supplierIds.filter(Boolean))) as string[]) {
          if (existing.has(sId)) continue;
          await manager.getRepository(RfqSupplier).save(manager.getRepository(RfqSupplier).create({
            rfqId: id, supplierId: sId, status: 'PENDING', sentAt: rfq.status === 'SENT' ? new Date() : null,
            createdBy: userId || null, updatedBy: userId || null,
          }));
        }
      }
      if (override) {
        await auditAdminOverride(manager, ctx, {
          action: 'ADMIN_OVERRIDE_EDIT', targetType: 'RFQ', targetId: rfq.id, targetName: rfq.rfqCode,
          previousStatus, details: `Administrator edited RFQ ${rfq.rfqCode} in ${previousStatus} status.`,
        });
      }
    });
    return this.findOne(id);
  }

  async cancel(
    id: string,
    userId?: string,
    ctx?: ProcurementActorContext,
    opts?: { reason?: string; force?: boolean },
  ): Promise<RequestForQuotation> {
    const rfq = await this.findOne(id);
    const previousStatus = rfq.status;
    if (rfq.status === 'CANCELLED') {
      throw new BadRequestException('RFQ is already cancelled');
    }
    const override = ['AWARDED', 'CLOSED'].includes(rfq.status);
    if (override) {
      assertAdmin(ctx, 'An awarded RFQ can only be cancelled by an Administrator.');
      const { pos } = await this.downstream(id);
      if (pos.length && !opts?.force) {
        throw new BadRequestException(
          `RFQ ${rfq.rfqCode} has purchase orders raised from it (${pos.join(', ')}). Confirm a forced cancellation to proceed (the purchase orders are not changed).`,
        );
      }
    }
    rfq.status = 'CANCELLED';
    rfq.updatedBy = userId || null;
    const { lines: _l, rfqSuppliers: _s, supplier: _sp, requisition: _r, ...header } = rfq as any;
    await this.repo.save(header);
    if (override) {
      await auditAdminOverride(this.repo.manager, ctx, {
        action: 'ADMIN_OVERRIDE_CANCEL', targetType: 'RFQ', targetId: rfq.id, targetName: rfq.rfqCode, previousStatus,
        details: `Administrator cancelled RFQ ${rfq.rfqCode}.${opts?.reason ? ` Reason: ${opts.reason}` : ''}`,
      });
    }
    return this.findOne(id);
  }

  /** Administrator: reopen a cancelled / awarded RFQ (back to SENT when it was sent, else DRAFT). */
  async reopen(id: string, ctx: ProcurementActorContext, reason?: string): Promise<RequestForQuotation> {
    assertAdmin(ctx, 'Only an Administrator can reopen an RFQ.');
    const rfq = await this.findOne(id);
    const previousStatus = rfq.status;
    if (['DRAFT', 'SENT'].includes(rfq.status)) throw new BadRequestException(`RFQ is already ${rfq.status.toLowerCase()}`);
    const { pos } = await this.downstream(id);
    if (pos.length) {
      throw new BadRequestException(`RFQ ${rfq.rfqCode} cannot be reopened while purchase orders exist for it (${pos.join(', ')}).`);
    }
    rfq.status = (rfq.rfqSuppliers || []).some((rs) => rs.sentAt) ? 'SENT' : 'DRAFT';
    rfq.evaluatedBy = null;
    rfq.evaluatedAt = null;
    rfq.updatedBy = ctx.userId || null;
    const { lines: _l, rfqSuppliers: _s, supplier: _sp, requisition: _r, ...header } = rfq as any;
    await this.repo.save(header);
    await auditAdminOverride(this.repo.manager, ctx, {
      action: 'ADMIN_OVERRIDE_REOPEN', targetType: 'RFQ', targetId: rfq.id, targetName: rfq.rfqCode, previousStatus,
      details: `Administrator reopened RFQ ${rfq.rfqCode} as ${rfq.status}.${reason ? ` Reason: ${reason}` : ''}`,
    });
    return this.findOne(id);
  }

  /**
   * Delete an RFQ. Regular users: DRAFT / CANCELLED with no quotations.
   * Administrators: any status; quotations are deleted with it on a forced
   * delete. Never allowed once a purchase order was raised from a quotation.
   */
  async remove(id: string, ctx?: ProcurementActorContext, opts?: { force?: boolean }) {
    const rfq = await this.findOne(id);
    const { quotations, pos } = await this.downstream(id);
    if (pos.length) {
      throw new BadRequestException(`RFQ ${rfq.rfqCode} cannot be deleted: purchase orders were raised from it (${pos.join(', ')}).`);
    }
    const regularAllowed = ['DRAFT', 'CANCELLED'].includes(rfq.status) && quotations === 0;
    if (!regularAllowed) {
      assertAdmin(ctx, 'Only DRAFT or CANCELLED RFQs without quotations can be deleted. Ask an Administrator.');
      if (quotations > 0 && !opts?.force) {
        throw new BadRequestException(`RFQ ${rfq.rfqCode} has ${quotations} quotation(s). Confirm a forced delete to remove them too.`);
      }
    }
    await this.repo.manager.transaction(async (manager) => {
      await manager.query(`DELETE FROM quotation_lines WHERE quotation_id IN (SELECT id FROM quotations WHERE rfq_id = $1)`, [id]);
      await manager.query(`DELETE FROM quotations WHERE rfq_id = $1`, [id]);
      await manager.getRepository(RfqLine).delete({ rfqId: id });
      await manager.getRepository(RfqSupplier).delete({ rfqId: id });
      await manager.getRepository(RequestForQuotation).delete({ id });
      if (!regularAllowed) {
        await auditAdminOverride(manager, ctx, {
          action: 'ADMIN_OVERRIDE_DELETE', targetType: 'RFQ', targetId: rfq.id, targetName: rfq.rfqCode,
          previousStatus: rfq.status,
          details: `Administrator deleted RFQ ${rfq.rfqCode}${quotations ? ` with ${quotations} quotation(s)` : ''}.`,
        });
      }
    });
    return { id: rfq.id, rfqCode: rfq.rfqCode, status: rfq.status };
  }

  async addLine(rfqId: string, dto: any): Promise<RfqLine> {
    const rfq = await this.findOne(rfqId);
    if (rfq.status !== 'DRAFT') {
      throw new BadRequestException('Can only add lines to RFQs in DRAFT status');
    }
    const line = this.lineRepo.create({ rfqId, ...dto });
    return this.lineRepo.save(line) as unknown as Promise<RfqLine>;
  }

  async removeLine(rfqId: string, lineId: string): Promise<void> {
    const rfq = await this.findOne(rfqId);
    if (rfq.status !== 'DRAFT') {
      throw new BadRequestException('Can only remove lines from RFQs in DRAFT status');
    }
    const line = await this.lineRepo.findOne({ where: { id: lineId, rfqId } });
    if (!line) throw new NotFoundException(`Line with ID '${lineId}' not found`);
    await this.lineRepo.remove(line);
  }
}
