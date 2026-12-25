import { Injectable, NotFoundException, ConflictException, BadRequestException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { PurchaseRequisition, PurchaseRequisitionLine } from '../entities';
import { CreatePurchaseRequisitionDto, PurchaseRequisitionFilterDto } from '../dto';
import { requisitionWarehouseId } from '../utils/requisition-warehouse.util';
import { insertRequisition, nextRequisitionCode, normalizeRequisitionCode, requisitionCodeStem } from '../utils/requisition-number.util';
import { ProcurementActorContext, assertAdmin, auditAdminOverride } from '../utils/procurement-actor.util';

/** Statuses a regular user may edit / cancel. Administrators may act on any status. */
const PR_EDITABLE = ['DRAFT', 'SUBMITTED'];

@Injectable()
export class PurchaseRequisitionService {
  private readonly logger = new Logger(PurchaseRequisitionService.name);

  constructor(
    @InjectRepository(PurchaseRequisition)
    private readonly repo: Repository<PurchaseRequisition>,
    @InjectRepository(PurchaseRequisitionLine)
    private readonly lineRepo: Repository<PurchaseRequisitionLine>,
  ) {}

  /** Entity manager, used by the controller to resolve the caller's roles. */
  get manager(): EntityManager {
    return this.repo.manager;
  }

  /** Purchase orders / RFQs raised from this requisition (excluding cancelled ones). */
  private async linkedDocuments(id: string): Promise<{ pos: string[]; rfqs: string[] }> {
    const pos: any[] = await this.repo.manager.query(
      `SELECT po_code FROM purchase_orders WHERE requisition_id = $1 AND status <> 'CANCELLED'`, [id],
    );
    const rfqs: any[] = await this.repo.manager.query(
      `SELECT rfq_code FROM request_for_quotations WHERE requisition_id = $1 AND status <> 'CANCELLED'`, [id],
    );
    return { pos: (pos || []).map((r) => r.po_code), rfqs: (rfqs || []).map((r) => r.rfq_code) };
  }

  async create(dto: CreatePurchaseRequisitionDto, userId?: string): Promise<PurchaseRequisition> {
    const { divisionId, warehouseId, purchaseType, purchaseOrigin, lines } = dto;
    const origin = (purchaseOrigin || purchaseType || 'LOCAL').toUpperCase();
    if (origin === 'IMPORT' && !dto.currencyCode) {
      throw new BadRequestException('Select the currency for an import requisition.');
    }
    const entered = normalizeRequisitionCode(dto.requisitionCode);
    if (!entered) throw new BadRequestException('Enter a requisition code.');
    // Running numbers move on to the next free one when taken. Any other code must be changed by the user.
    const stem = requisitionCodeStem(entered);
    const nextCode = async () => {
      if (!stem) throw new ConflictException(`Requisition code '${entered}' already exists`);
      return nextRequisitionCode(this.repo.manager, dto.companyId, stem);
    };
    const taken = await this.repo
      .createQueryBuilder('pr')
      .where('pr.companyId = :companyId', { companyId: dto.companyId })
      .andWhere('UPPER(TRIM(pr.requisitionCode)) = UPPER(:code)', { code: entered })
      .getExists();
    const requisition = this.repo.create({
      companyId: dto.companyId,
      requisitionCode: taken ? await nextCode() : entered,
      title: dto.title || null,
      description: dto.description || null,
      requestType: dto.requestType || 'STANDARD',
      requestedDeliveryDate: dto.requestedDeliveryDate || null,
      department: dto.department || null,
      projectCode: dto.projectCode || null,
      notes: dto.notes || null,
      purchaseOrigin: origin,
      importCargoType: origin === 'IMPORT' ? (dto.importCargoType || null) : null,
      incoterm: origin === 'IMPORT' ? (dto.incoterm || null) : null,
      portOfLoading: origin === 'IMPORT' ? (dto.portOfLoading || null) : null,
      portOfDischarge: origin === 'IMPORT' ? (dto.portOfDischarge || null) : null,
      currencyCode: dto.currencyCode || 'PKR',
      expectedEtd: origin === 'IMPORT' ? (dto.expectedEtd || null) : null,
      expectedEta: origin === 'IMPORT' ? (dto.expectedEta || null) : null,
      importRemarks: origin === 'IMPORT' ? (dto.importRemarks || null) : null,
      status: 'DRAFT',
      createdBy: userId || null,
      updatedBy: userId || null,
    });
    const saved = await insertRequisition(this.repo, requisition, nextCode);

    if (lines && lines.length > 0) {
      for (let idx = 0; idx < lines.length; idx++) {
        const lineDto = lines[idx];
        const unitPrice = lineDto.estimatedUnitPrice ?? lineDto.unitPrice ?? 0;
        const lineWhId = lineDto.warehouseId || warehouseId || null;
        const line = this.lineRepo.create({
          requisitionId: saved.id,
          lineNumber: lineDto.lineNumber ?? (idx + 1),
          itemId: lineDto.itemId,
          uomId: lineDto.uomId,
          quantity: lineDto.quantity,
          estimatedUnitPrice: unitPrice,
          estimatedTotalPrice: (unitPrice || 0) * (lineDto.quantity || 1),
          requiredDate: lineDto.requiredDate || dto.requestedDeliveryDate || null,
          warehouseId: lineWhId,
          supplierId: lineDto.supplierId || null,
          justification: lineDto.justification || lineDto.description || lineDto.itemName || null,
          notes: lineDto.notes || null,
          createdBy: userId || null,
          updatedBy: userId || null,
        });
        await this.lineRepo.save(line);
      }
    }

    return this.findOne(saved.id);
  }

  async update(
    id: string,
    dto: CreatePurchaseRequisitionDto,
    userId?: string,
    ctx?: ProcurementActorContext,
  ): Promise<PurchaseRequisition> {
    const requisition = await this.findOne(id);
    const previousStatus = requisition.status;
    const override = !PR_EDITABLE.includes(requisition.status);
    if (override && !ctx?.isAdmin) {
      throw new BadRequestException('Can only update requisitions in DRAFT or SUBMITTED status');
    }

    const { divisionId, warehouseId, purchaseType, lines } = dto;

    if (dto.title !== undefined) requisition.title = dto.title || null;
    if (dto.description !== undefined) requisition.description = dto.description || null;
    if (dto.requestType !== undefined) requisition.requestType = dto.requestType || 'STANDARD';
    if (dto.requestedDeliveryDate !== undefined) requisition.requestedDeliveryDate = dto.requestedDeliveryDate || null;
    if (dto.department !== undefined) requisition.department = dto.department || null;
    if (dto.projectCode !== undefined) requisition.projectCode = dto.projectCode || null;
    if (dto.notes !== undefined) requisition.notes = dto.notes || null;
    if (dto.purchaseOrigin !== undefined || dto.purchaseType !== undefined) {
      requisition.purchaseOrigin = (dto.purchaseOrigin || dto.purchaseType || 'LOCAL').toUpperCase();
    }
    if (dto.importCargoType !== undefined) requisition.importCargoType = dto.importCargoType || null;
    if (dto.incoterm !== undefined) requisition.incoterm = dto.incoterm || null;
    if (dto.portOfLoading !== undefined) requisition.portOfLoading = dto.portOfLoading || null;
    if (dto.portOfDischarge !== undefined) requisition.portOfDischarge = dto.portOfDischarge || null;
    if (dto.currencyCode !== undefined) requisition.currencyCode = dto.currencyCode || 'PKR';
    if (dto.expectedEtd !== undefined) requisition.expectedEtd = dto.expectedEtd || null;
    if (dto.expectedEta !== undefined) requisition.expectedEta = dto.expectedEta || null;
    if (dto.importRemarks !== undefined) requisition.importRemarks = dto.importRemarks || null;
    requisition.updatedBy = userId || null;

    await this.repo.save(requisition);

    if (lines && lines.length > 0) {
      await this.lineRepo.delete({ requisitionId: id });
      for (let idx = 0; idx < lines.length; idx++) {
        const lineDto = lines[idx];
        const unitPrice = lineDto.estimatedUnitPrice ?? lineDto.unitPrice ?? 0;
        const lineWhId = lineDto.warehouseId || warehouseId || null;
        const line = this.lineRepo.create({
          requisitionId: id,
          lineNumber: lineDto.lineNumber ?? (idx + 1),
          itemId: lineDto.itemId,
          uomId: lineDto.uomId,
          quantity: lineDto.quantity,
          estimatedUnitPrice: unitPrice,
          estimatedTotalPrice: (unitPrice || 0) * (lineDto.quantity || 1),
          requiredDate: lineDto.requiredDate || dto.requestedDeliveryDate || null,
          warehouseId: lineWhId,
          supplierId: lineDto.supplierId || null,
          justification: lineDto.justification || lineDto.description || lineDto.itemName || null,
          notes: lineDto.notes || null,
          createdBy: userId || null,
          updatedBy: userId || null,
        });
        await this.lineRepo.save(line);
      }
    }

    if (override) {
      await auditAdminOverride(this.repo.manager, ctx, {
        action: 'ADMIN_OVERRIDE_EDIT',
        targetType: 'PURCHASE_REQUISITION',
        targetId: requisition.id,
        targetName: requisition.requisitionCode,
        previousStatus,
        details: `Administrator edited purchase requisition ${requisition.requisitionCode} in ${previousStatus} status.`,
      });
    }
    return this.findOne(id);
  }

  async findAll(filter: PurchaseRequisitionFilterDto): Promise<{ data: PurchaseRequisition[]; total: number }> {
    const { page = 1, limit = 20, companyId, status, origin, search, sortField = 'createdAt', sortOrder = 'DESC' } = filter;
    const qb = this.repo.createQueryBuilder('pr');
    let hasWhere = false;
    if (companyId) { qb.where('pr.companyId = :companyId', { companyId }); hasWhere = true; }
    if (status) { qb[hasWhere ? 'andWhere' : 'where']('pr.status = :status', { status }); hasWhere = true; }
    if (origin && origin !== 'ALL') { qb[hasWhere ? 'andWhere' : 'where']('pr.purchaseOrigin = :origin', { origin: origin.toUpperCase() }); hasWhere = true; }
    if (search) { qb[hasWhere ? 'andWhere' : 'where']('(pr.title ILIKE :search OR pr.requisitionCode ILIKE :search)', { search: `%${search}%` }); hasWhere = true; }
    const validSortFields = ['createdAt', 'requisitionCode', 'title', 'status'];
    const field = validSortFields.includes(sortField) ? sortField : 'createdAt';
    const order = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    qb.orderBy(`pr.${field}`, order);
    qb.skip((page - 1) * limit).take(limit);
    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  async findOne(id: string): Promise<PurchaseRequisition> {
    const requisition = await this.repo.findOne({
      where: { id },
      relations: ['lines', 'lines.item', 'lines.uom', 'lines.warehouse', 'lines.supplier'],
    });
    if (!requisition) throw new NotFoundException(`Purchase requisition with ID '${id}' not found`);
    // Not a column: orders and receipts raised from this requisition start with this warehouse.
    (requisition as any).warehouseId = await requisitionWarehouseId(this.repo.manager, id);
    return requisition;
  }

  async submit(id: string, userId?: string): Promise<PurchaseRequisition> {
    const requisition = await this.findOne(id);
    if (requisition.status !== 'DRAFT') {
      throw new BadRequestException('Can only submit requisitions in DRAFT status');
    }
    requisition.status = 'SUBMITTED';
    requisition.updatedBy = userId || null;
    return this.repo.save(requisition);
  }

  async approve(id: string, userId?: string): Promise<PurchaseRequisition> {
    const requisition = await this.findOne(id);
    if (requisition.status !== 'SUBMITTED') {
      throw new BadRequestException('Can only approve requisitions in SUBMITTED status');
    }
    requisition.status = 'APPROVED';
    requisition.approvedBy = userId || null;
    requisition.approvedAt = new Date();
    requisition.updatedBy = userId || null;
    return this.repo.save(requisition);
  }

  async cancel(
    id: string,
    userId?: string,
    ctx?: ProcurementActorContext,
    opts?: { reason?: string; force?: boolean },
  ): Promise<PurchaseRequisition> {
    const requisition = await this.findOne(id);
    const previousStatus = requisition.status;
    if (requisition.status === 'CANCELLED') throw new BadRequestException('Purchase requisition is already cancelled');
    const override = !PR_EDITABLE.includes(requisition.status);
    if (override) {
      assertAdmin(ctx, 'Can only cancel requisitions in DRAFT or SUBMITTED status. Ask an Administrator to cancel an approved requisition.');
      const linked = await this.linkedDocuments(id);
      if ((linked.pos.length || linked.rfqs.length) && !opts?.force) {
        throw new BadRequestException(
          `Purchase requisition ${requisition.requisitionCode} is linked to ${[...linked.pos, ...linked.rfqs].join(', ')}. Confirm a forced cancellation to proceed (the linked documents are not changed).`,
        );
      }
    }
    requisition.status = 'CANCELLED';
    requisition.updatedBy = userId || null;
    const saved = await this.repo.save(requisition);
    if (override) {
      await auditAdminOverride(this.repo.manager, ctx, {
        action: 'ADMIN_OVERRIDE_CANCEL',
        targetType: 'PURCHASE_REQUISITION',
        targetId: requisition.id,
        targetName: requisition.requisitionCode,
        previousStatus,
        details: `Administrator cancelled purchase requisition ${requisition.requisitionCode}.${opts?.reason ? ` Reason: ${opts.reason}` : ''}`,
      });
    }
    return saved;
  }

  /** Administrator: reopen a cancelled / approved / submitted requisition as DRAFT. */
  async reopen(id: string, ctx: ProcurementActorContext, reason?: string): Promise<PurchaseRequisition> {
    assertAdmin(ctx, 'Only an Administrator can reopen a purchase requisition.');
    const requisition = await this.findOne(id);
    const previousStatus = requisition.status;
    if (requisition.status === 'DRAFT') throw new BadRequestException('Purchase requisition is already a draft');
    requisition.status = 'DRAFT';
    requisition.approvedBy = null;
    requisition.approvedAt = null;
    requisition.updatedBy = ctx.userId || null;
    const saved = await this.repo.save(requisition);
    await auditAdminOverride(this.repo.manager, ctx, {
      action: 'ADMIN_OVERRIDE_REOPEN',
      targetType: 'PURCHASE_REQUISITION',
      targetId: requisition.id,
      targetName: requisition.requisitionCode,
      previousStatus,
      details: `Administrator reopened purchase requisition ${requisition.requisitionCode} as DRAFT.${reason ? ` Reason: ${reason}` : ''}`,
    });
    return saved;
  }

  async addLine(requisitionId: string, dto: any): Promise<PurchaseRequisitionLine> {
    const requisition = await this.findOne(requisitionId);
    if (requisition.status !== 'DRAFT') {
      throw new BadRequestException('Can only add lines to requisitions in DRAFT status');
    }
    const line = this.lineRepo.create({
      requisitionId,
      ...dto,
      estimatedTotalPrice: (dto.estimatedUnitPrice || 0) * dto.quantity,
    });
    return this.lineRepo.save(line) as unknown as Promise<PurchaseRequisitionLine>;
  }

  async removeLine(requisitionId: string, lineId: string): Promise<void> {
    const requisition = await this.findOne(requisitionId);
    if (requisition.status !== 'DRAFT') {
      throw new BadRequestException('Can only remove lines from requisitions in DRAFT status');
    }
    const line = await this.lineRepo.findOne({ where: { id: lineId, requisitionId } });
    if (!line) throw new NotFoundException(`Line with ID '${lineId}' not found`);
    await this.lineRepo.remove(line);
  }

  /**
   * Delete a requisition. Regular users: DRAFT or CANCELLED only. Administrators:
   * any status; when POs / RFQs were raised from it a forced delete detaches
   * them (their requisition link is cleared) - documents themselves are kept.
   */
  async remove(
    id: string,
    ctx?: ProcurementActorContext,
    opts?: { force?: boolean },
  ): Promise<{ id: string; requisitionCode: string; status: string }> {
    const requisition = await this.findOne(id);
    const regularAllowed = ['DRAFT', 'CANCELLED'].includes(requisition.status);
    if (!regularAllowed) {
      assertAdmin(ctx, 'Only DRAFT or CANCELLED requisitions can be deleted. Ask an Administrator to delete this requisition.');
    }
    const linked = await this.linkedDocuments(id);
    if ((linked.pos.length || linked.rfqs.length) && !(ctx?.isAdmin && opts?.force)) {
      throw new BadRequestException(
        `Purchase requisition ${requisition.requisitionCode} is linked to ${[...linked.pos, ...linked.rfqs].join(', ')}. An Administrator must confirm a forced delete, which detaches those documents.`,
      );
    }
    await this.repo.manager.transaction(async (manager) => {
      await manager.query(`UPDATE purchase_orders SET requisition_id = NULL WHERE requisition_id = $1`, [id]);
      await manager.query(`UPDATE request_for_quotations SET requisition_id = NULL WHERE requisition_id = $1`, [id]);
      try {
        await manager.query(`UPDATE store_replenishments SET pr_id = NULL WHERE pr_id = $1`, [id]);
      } catch {
        /* table may not exist in every environment */
      }
      await manager.getRepository(PurchaseRequisitionLine).delete({ requisitionId: id });
      await manager.getRepository(PurchaseRequisition).delete({ id });
      if (!regularAllowed || linked.pos.length || linked.rfqs.length) {
        await auditAdminOverride(manager, ctx, {
          action: 'ADMIN_OVERRIDE_DELETE',
          targetType: 'PURCHASE_REQUISITION',
          targetId: requisition.id,
          targetName: requisition.requisitionCode,
          previousStatus: requisition.status,
          details: `Administrator deleted purchase requisition ${requisition.requisitionCode}${linked.pos.length || linked.rfqs.length ? ` and detached ${[...linked.pos, ...linked.rfqs].join(', ')}` : ''}.`,
        });
      }
    });
    return { id: requisition.id, requisitionCode: requisition.requisitionCode, status: requisition.status };
  }
}
