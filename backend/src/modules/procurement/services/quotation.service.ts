import { Injectable, ForbiddenException, NotFoundException, ConflictException, BadRequestException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isLooseUuid } from '../../../common/uuid-loose.validator';
import { EntityManager, Repository, In, Not } from 'typeorm';
import {
  Quotation,
  QuotationLine,
  RequestForQuotation,
  RfqSupplier,
  PurchaseOrder,
  PurchaseOrderLine,
} from '../entities';
import { CreateQuotationDto, QuotationFilterDto } from '../dto';
import { ProcurementActorContext, assertAdmin, auditAdminOverride } from '../utils/procurement-actor.util';
import { describeDbError } from '../utils/db-error.util';
import { requisitionWarehouseId } from '../utils/requisition-warehouse.util';
import { applySourcingTarget } from '../utils/sourcing-target.util';
import { assignDocumentNumber, saveNumbered } from '../utils/document-number.util';
import { resolvePoDivisionId } from '../utils/po-number.util';

const QUOTATION_OPEN = ['RECEIVED', 'EVALUATED'];

@Injectable()
export class QuotationService {
  private readonly logger = new Logger(QuotationService.name);

  constructor(
    @InjectRepository(Quotation)
    private readonly repo: Repository<Quotation>,
    @InjectRepository(QuotationLine)
    private readonly lineRepo: Repository<QuotationLine>,
    @InjectRepository(RequestForQuotation)
    private readonly rfqRepo: Repository<RequestForQuotation>,
    @InjectRepository(RfqSupplier)
    private readonly rfqSupplierRepo: Repository<RfqSupplier>,
    @InjectRepository(PurchaseOrder)
    private readonly poRepo: Repository<PurchaseOrder>,
    @InjectRepository(PurchaseOrderLine)
    private readonly poLineRepo: Repository<PurchaseOrderLine>,
  ) {}

  async create(dto: CreateQuotationDto, userId?: string): Promise<Quotation> {
    const { lines, purchaseType, ...restDto } = dto;
    const computedSubtotal = (dto.lines || []).reduce((sum, l) => {
      const qty = Number(l.quantity || 0);
      const price = Number(l.unitPrice ?? l.rate ?? 0);
      const disc = Number(l.discountPercent || 0);
      return sum + qty * price * (1 - disc / 100);
    }, 0);
    const headerDiscount = Number(dto.discountPercent || 0);
    const headerTax = Number(dto.taxPercent || 0);
    const discountedSub = computedSubtotal * (1 - headerDiscount / 100);
    const computedGrandTotal = Math.round(discountedSub * (1 + headerTax / 100) * 100) / 100;

    const quotation = this.repo.create({
      ...restDto,
      totalAmount: dto.totalAmount && Number(dto.totalAmount) > 0 ? dto.totalAmount : computedGrandTotal,
      status: 'RECEIVED',
      createdBy: userId || null,
      updatedBy: userId || null,
    });
    const saved = await saveNumbered(
      this.repo.manager,
      { type: 'QT', companyId: dto.companyId, divisionId: dto.divisionId, warehouseId: dto.warehouseId },
      dto.quotationCode,
      (manager, quotationCode) => manager.save(Quotation, Object.assign(quotation, { quotationCode })),
    );

    if (dto.lines && dto.lines.length > 0) {
      for (const lineDto of dto.lines) {
        const unitPrice = Number(lineDto.unitPrice ?? lineDto.rate ?? 0);
        const line = this.lineRepo.create({
          quotationId: saved.id,
          ...lineDto,
          unitPrice,
          totalPrice:
            lineDto.quantity * unitPrice * (1 - (lineDto.discountPercent || 0) / 100),
          createdBy: userId || null,
          updatedBy: userId || null,
        });
        await this.lineRepo.save(line);
      }
    }

    // Auto-update multi-supplier RFQ tracking status to QUOTED
    if (dto.rfqId && dto.supplierId) {
      await this.rfqSupplierRepo
        .createQueryBuilder()
        .update(RfqSupplier)
        .set({ status: 'QUOTED', quotedAt: new Date(), updatedBy: userId || null })
        .where('rfq_id = :rfqId AND supplier_id = :supplierId', {
          rfqId: dto.rfqId,
          supplierId: dto.supplierId,
        })
        .execute();
    }

    return this.findOne(saved.id);
  }

  async findAll(filter: QuotationFilterDto): Promise<{ data: Quotation[]; total: number }> {
    const { page = 1, limit = 20, companyId, supplierId, rfqId, status, search, sortField = 'createdAt', sortOrder = 'DESC' } = filter;
    const qb = this.repo.createQueryBuilder('q')
      .leftJoinAndSelect('q.supplier', 'supplier')
      .leftJoinAndSelect('q.rfq', 'rfq');
    let hasWhere = false;
    if (companyId) { qb.where('q.companyId = :companyId', { companyId }); hasWhere = true; }
    if (supplierId) { qb[hasWhere ? 'andWhere' : 'where']('q.supplierId = :supplierId', { supplierId }); hasWhere = true; }
    if (rfqId) { qb[hasWhere ? 'andWhere' : 'where']('q.rfqId = :rfqId', { rfqId }); hasWhere = true; }
    if (status) { qb[hasWhere ? 'andWhere' : 'where']('q.status = :status', { status }); hasWhere = true; }
    if (search) { qb[hasWhere ? 'andWhere' : 'where']('(q.quotationCode ILIKE :search)', { search: `%${search}%` }); hasWhere = true; }
    const validSortFields = ['createdAt', 'quotationCode', 'status', 'totalAmount'];
    const field = validSortFields.includes(sortField) ? sortField : 'createdAt';
    const order = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    qb.orderBy(`q.${field}`, order);
    qb.skip((page - 1) * limit).take(limit);
    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  async findOne(id: string): Promise<Quotation> {
    const quotation = await this.repo.findOne({
      where: { id },
      relations: ['supplier', 'rfq', 'lines', 'lines.item', 'lines.uom'],
    });
    if (!quotation) throw new NotFoundException(`Quotation with ID '${id}' not found`);
    return quotation;
  }

  async evaluate(id: string, evaluationNotes: string, userId?: string): Promise<Quotation> {
    const quotation = await this.findOne(id);
    if (quotation.status !== 'RECEIVED') {
      throw new BadRequestException('Can only evaluate quotations in RECEIVED status');
    }
    quotation.status = 'EVALUATED';
    quotation.evaluationNotes = evaluationNotes;
    quotation.evaluatedBy = userId || null;
    quotation.evaluatedAt = new Date();
    quotation.updatedBy = userId || null;
    return this.repo.save(quotation);
  }

  async statementSummary(companyId: string) {
    const [counts] = await this.repo.query(`
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE r.status IN ('SENT', 'PARTIAL_RESPONSE') AND NOT EXISTS (
          SELECT 1 FROM quotations q WHERE q.company_id = $1 AND q.rfq_id = r.id AND q.status <> 'CANCELLED'
        ))::int AS awaiting,
        count(*) FILTER (WHERE r.status = 'AWARDED')::int AS awarded,
        (SELECT count(*)::int FROM quotations WHERE company_id = $1 AND status <> 'CANCELLED') AS received,
        (SELECT count(DISTINCT quotation_id)::int FROM purchase_orders
          WHERE company_id = $1 AND status <> 'CANCELLED') AS converted
      FROM request_for_quotations r WHERE r.company_id = $1
    `, [companyId]);
    return counts;
  }

  async statement(companyId: string, rfqId?: string, ids?: string) {
    const keys = typeof ids === 'string' ? ids.toLowerCase().split(',') : [];
    if (rfqId ? !isLooseUuid(rfqId) || ids !== undefined :
      keys.length < 2 || keys.length > 4 || new Set(keys).size !== keys.length || keys.some(id => !isLooseUuid(id))) {
      throw new BadRequestException('Choose one RFQ or two to four distinct quotations.');
    }
    const bids = await this.repo.find({
      where: rfqId ? { companyId, rfqId, status: Not('CANCELLED') } : { companyId, id: In(keys) },
      relations: ['supplier', 'rfq', 'lines', 'lines.item', 'lines.uom'],
      order: { quotationCode: 'ASC' },
    });
    if (!rfqId && bids.length !== keys.length) throw new NotFoundException('A selected quotation is unavailable.');
    const commonId = rfqId || (bids.every(q => q.rfqId === bids[0].rfqId) ? bids[0]?.rfqId : null);
    const rfq = commonId ? await this.rfqRepo.findOne({
      where: { id: commonId, companyId }, relations: ['lines', 'lines.item', 'lines.uom'],
    }) : null;
    if ((commonId && !rfq) || bids.some(q => q.rfqId && q.rfq?.companyId !== companyId)) {
      throw new NotFoundException('RFQ unavailable.');
    }
    const orders = bids.length ? await this.poRepo.find({
      where: { companyId, quotationId: In(bids.map(q => q.id)), status: Not('CANCELLED') },
      select: ['quotationId', 'poCode'],
    }) : [];
    const item = (line: RequestForQuotation['lines'][number] | QuotationLine) => ({
      itemId: line.itemId, itemCode: line.item?.itemCode, itemName: line.item?.name,
      uomId: line.uomId, uom: line.uom?.code, quantity: Number(line.quantity),
    });
    return {
      rfq: rfq && { code: rfq.rfqCode, title: rfq.title, lines: rfq.lines.map(item) },
      quotes: bids.map(q => ({
        id: q.id, updatedAt: q.updatedAt, code: q.quotationCode, supplier: q.supplier?.name, status: q.status,
        rfqCode: q.rfq?.rfqCode, rfqStatus: q.rfq?.status, validUntil: q.validUntil,
        poCode: orders.find(po => po.quotationId === q.id)?.poCode,
        terms: q.paymentTerms, days: q.deliveryLeadTimeDays, delivery: q.deliveryTerms,
        discount: Number(q.discountPercent), tax: Number(q.taxPercent), amount: Number(q.totalAmount),
        lines: q.lines.map(l => ({ ...item(l), rate: Number(l.unitPrice),
          discount: Number(l.discountPercent), days: l.leadTimeDays || q.deliveryLeadTimeDays })),
      })),
    };
  }

  // Serialize all awards for the same RFQ before checking status or existing orders.
  private async lockBid(manager: EntityManager, id: string, companyId?: string) {
    const source = await manager.findOneBy(Quotation, { id, companyId });
    if (!source) throw new NotFoundException('Quotation unavailable.');
    const rfq = source.rfqId ? await manager.findOne(RequestForQuotation, {
      where: { id: source.rfqId, companyId: source.companyId }, lock: { mode: 'pessimistic_write' },
    }) : null;
    const bid = await manager.findOne(Quotation, {
      where: { id, companyId: source.companyId }, lock: { mode: 'pessimistic_write' },
    });
    if (!bid || source.rfqId !== bid.rfqId || (bid.rfqId && !rfq)) throw new ConflictException('Reload the quotation.');
    if (rfq && (['CANCELLED', 'CLOSED'].includes(rfq.status) ||
        (rfq.status === 'AWARDED' && bid.status !== 'SELECTED'))) {
      throw new ConflictException('This RFQ is no longer open for award.');
    }
    if (bid.validUntil && bid.validUntil < new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' })) {
      throw new BadRequestException('This quotation has expired.');
    }
    if (rfq) bid.rfq = rfq;
    return bid;
  }

  private async awardBid(manager: EntityManager, bid: Quotation, userId?: string) {
    if (!QUOTATION_OPEN.includes(bid.status)) throw new BadRequestException('Only received or evaluated bids can be awarded.');
    const audit = { evaluatedBy: userId || null, evaluatedAt: new Date(), updatedBy: userId || null };
    await manager.update(Quotation, bid.id, { status: 'SELECTED', ...audit });
    if (bid.rfqId) {
      await manager.update(Quotation, {
        companyId: bid.companyId, rfqId: bid.rfqId, id: Not(bid.id), status: Not(In(['CANCELLED', 'REJECTED'])),
      }, { status: 'REJECTED', updatedBy: userId || null });
      await manager.update(RequestForQuotation, bid.rfqId, { status: 'AWARDED', ...audit });
    }
  }

  async select(id: string, userId?: string, companyId?: string): Promise<Quotation> {
    await this.repo.manager.transaction(async manager => {
      await this.awardBid(manager, await this.lockBid(manager, id, companyId), userId);
    });
    return this.findOne(id);
  }

  async compareByRfq(rfqId: string) {
    const rfq = await this.rfqRepo.findOne({
      where: { id: rfqId },
      relations: ['supplier', 'rfqSuppliers', 'rfqSuppliers.supplier', 'lines', 'lines.item', 'lines.uom'],
    });
    if (!rfq) throw new NotFoundException(`RFQ with ID '${rfqId}' not found`);

    const quotes = await this.repo.find({
      where: { rfqId },
      relations: ['supplier', 'lines', 'lines.item', 'lines.uom'],
      order: { createdAt: 'ASC' },
    });

    const activeQuotes = quotes.filter((q) => q.status !== 'CANCELLED');

    const quoteSummaries = activeQuotes.map((q) => {
      const subtotal = (q.lines || []).reduce((acc, l) => {
        const lineNet =
          Number(l.totalPrice ?? 0) > 0
            ? Number(l.totalPrice)
            : Number(l.quantity || 0) * Number(l.unitPrice || 0) * (1 - Number(l.discountPercent || 0) / 100);
        return acc + lineNet;
      }, 0);
      const discPct = Number(q.discountPercent || 0);
      const taxPct = Number(q.taxPercent || 0);
      const discountedSub = subtotal * (1 - discPct / 100);
      const taxAmount = Math.round(discountedSub * (taxPct / 100) * 100) / 100;
      const grandTotal =
        Number(q.totalAmount || 0) > 0
          ? Number(q.totalAmount)
          : Math.round((discountedSub + taxAmount) * 100) / 100;

      return {
        quotationId: q.id,
        quotationCode: q.quotationCode,
        supplierId: q.supplierId,
        supplierName: q.supplier?.name || 'Supplier',
        status: q.status,
        subtotal: Math.round(subtotal * 100) / 100,
        discountPercent: discPct,
        taxPercent: taxPct,
        taxAmount,
        grandTotal,
        deliveryLeadTimeDays: q.deliveryLeadTimeDays ?? null,
        paymentTerms: q.paymentTerms ?? null,
        deliveryTerms: q.deliveryTerms ?? null,
        validUntil: q.validUntil ?? null,
        isLowestOverall: false,
      };
    });

    let lowestOverallAmount = Infinity;
    let lowestOverallQuotationId: string | null = null;
    let lowestOverallSupplierId: string | null = null;
    for (const qs of quoteSummaries) {
      if (qs.grandTotal > 0 && qs.grandTotal < lowestOverallAmount) {
        lowestOverallAmount = qs.grandTotal;
        lowestOverallQuotationId = qs.quotationId;
        lowestOverallSupplierId = qs.supplierId;
      }
    }
    for (const qs of quoteSummaries) {
      qs.isLowestOverall = qs.quotationId === lowestOverallQuotationId;
    }

    // Build item-by-item matrix across RFQ lines + any quoted items
    const itemMap = new Map<
      string,
      {
        itemId: string;
        itemCode: string;
        itemName: string;
        uomCode: string;
        requestedQty: number;
        lowestUnitPrice: number | null;
        lowestSupplierId: string | null;
        quotesBySupplier: Record<
          string,
          {
            quotationId: string;
            unitPrice: number;
            discountPercent: number;
            lineTotal: number;
            leadTimeDays: number | null;
            isLowestUnitPrice: boolean;
          }
        >;
      }
    >();

    for (const rfqLine of rfq.lines || []) {
      itemMap.set(rfqLine.itemId, {
        itemId: rfqLine.itemId,
        itemCode: rfqLine.item?.itemCode || '',
        itemName: rfqLine.item?.name || 'Item',
        uomCode: rfqLine.uom?.code || '',
        requestedQty: Number(rfqLine.quantity || 0),
        lowestUnitPrice: null,
        lowestSupplierId: null,
        quotesBySupplier: {},
      });
    }

    for (const q of activeQuotes) {
      for (const ql of q.lines || []) {
        if (!itemMap.has(ql.itemId)) {
          itemMap.set(ql.itemId, {
            itemId: ql.itemId,
            itemCode: ql.item?.itemCode || '',
            itemName: ql.item?.name || 'Item',
            uomCode: ql.uom?.code || '',
            requestedQty: Number(ql.quantity || 0),
            lowestUnitPrice: null,
            lowestSupplierId: null,
            quotesBySupplier: {},
          });
        }
        const entry = itemMap.get(ql.itemId)!;
        const unitPrice = Number(ql.unitPrice || 0);
        const lineTotal =
          Number(ql.totalPrice ?? 0) > 0
            ? Number(ql.totalPrice)
            : Number(ql.quantity || 0) * unitPrice * (1 - Number(ql.discountPercent || 0) / 100);
        entry.quotesBySupplier[q.supplierId] = {
          quotationId: q.id,
          unitPrice,
          discountPercent: Number(ql.discountPercent || 0),
          lineTotal: Math.round(lineTotal * 100) / 100,
          leadTimeDays: ql.leadTimeDays ?? q.deliveryLeadTimeDays ?? null,
          isLowestUnitPrice: false,
        };
        if (unitPrice > 0 && (entry.lowestUnitPrice === null || unitPrice < entry.lowestUnitPrice)) {
          entry.lowestUnitPrice = unitPrice;
          entry.lowestSupplierId = q.supplierId;
        }
      }
    }

    for (const entry of itemMap.values()) {
      if (entry.lowestSupplierId && entry.quotesBySupplier[entry.lowestSupplierId]) {
        entry.quotesBySupplier[entry.lowestSupplierId].isLowestUnitPrice = true;
      }
    }

    return {
      rfq: {
        id: rfq.id,
        rfqCode: rfq.rfqCode,
        title: rfq.title,
        status: rfq.status,
        dueDate: rfq.dueDate,
        suppliers: (rfq.rfqSuppliers || []).map((rs) => ({
          supplierId: rs.supplierId,
          supplierName: rs.supplier?.name || 'Supplier',
          status: rs.status,
          sentAt: rs.sentAt,
          quotedAt: rs.quotedAt,
        })),
      },
      quotations: quoteSummaries,
      items: Array.from(itemMap.values()),
      lowestOverallQuotationId,
      lowestOverallSupplierId,
      lowestOverallAmount: lowestOverallAmount === Infinity ? 0 : lowestOverallAmount,
    };
  }

  async convertToPo(
    id: string,
    options?: { warehouseId?: string; expectedDeliveryDate?: string; notes?: string; expectedUpdatedAt?: string },
    userId?: string,
    companyId?: string,
    canAward = false,
  ): Promise<PurchaseOrder> {
    if (!isLooseUuid(id)) throw new BadRequestException('The quotation ID is not valid.');
    if (options?.warehouseId && !isLooseUuid(options.warehouseId)) throw new BadRequestException('The warehouse ID is not valid.');
    if (options?.expectedDeliveryDate && Number.isNaN(Date.parse(options.expectedDeliveryDate))) {
      throw new BadRequestException('The expected delivery date is not valid.');
    }
    try {
      return await this.createPoFromQuotation(id, options, userId, companyId, canAward);
    } catch (err) {
      const described = describeDbError(err, 'Could not create the purchase order');
      if (!described) throw err;
      this.logger.error(`Quotation ${id} could not be converted to a PO: ${(err as Error).message}`, (err as Error).stack);
      throw described;
    }
  }

  /**
   * Target warehouse and division of the new PO: the request, then the quotation,
   * then its RFQ, then the requisition behind it. A saved target that no longer exists is left blank.
   */
  private async resolvePoTarget(manager: EntityManager, quotation: Quotation, requestedWarehouseId?: string) {
    const exists = async (table: 'warehouses' | 'divisions', rowId?: string | null) => !!rowId
      && (await manager.query(`SELECT 1 FROM ${table} WHERE id = $1 LIMIT 1`, [rowId])).length > 0;
    if (requestedWarehouseId && !await exists('warehouses', requestedWarehouseId)) {
      throw new BadRequestException('The selected warehouse no longer exists.');
    }
    const savedWarehouseId = quotation.warehouseId || quotation.rfq?.warehouseId;
    const savedDivisionId = quotation.divisionId || quotation.rfq?.divisionId;
    const warehouseId = requestedWarehouseId || (await exists('warehouses', savedWarehouseId)
      ? savedWarehouseId! : await requisitionWarehouseId(manager, quotation.rfq?.requisitionId, savedDivisionId));
    const divisionId = await resolvePoDivisionId(manager, {
      // A warehouse chosen for this PO decides the division. Otherwise the saved division does.
      divisionId: !requestedWarehouseId && await exists('divisions', savedDivisionId) ? savedDivisionId : null,
      warehouseId,
    });
    return { warehouseId, divisionId };
  }

  private async createPoFromQuotation(
    id: string,
    options: { warehouseId?: string; expectedDeliveryDate?: string; notes?: string; expectedUpdatedAt?: string } | undefined,
    userId: string | undefined,
    companyId: string | undefined,
    canAward: boolean,
  ): Promise<PurchaseOrder> {
    return this.repo.manager.transaction(async (manager) => {
      const quotation = await this.lockBid(manager, id, companyId);
      if (quotation.status !== 'SELECTED' && !canAward) {
        throw new ForbiddenException('Quotation selection permission is required to award a bid.');
      }
      if (options?.expectedUpdatedAt && quotation.updatedAt.toISOString() !== options.expectedUpdatedAt) {
        throw new ConflictException('The quotation changed. Reopen the comparison before awarding.');
      }
      const existing = await manager.findOneBy(PurchaseOrder, { quotationId: id, status: Not('CANCELLED') });
      if (existing) throw new ConflictException('Already converted to ' + existing.poCode);
      quotation.lines = await manager.find(QuotationLine, { where: { quotationId: id }, order: { lineNumber: 'ASC' } });
      if (!quotation.lines.length || quotation.lines.some(l => Number(l.quantity) <= 0 || Number(l.unitPrice) < 0)) {
        throw new BadRequestException('Check the quoted quantities and rates before ordering.');
      }
      const incomplete = quotation.lines.find(l => !l.itemId || !l.uomId);
      if (incomplete) throw new BadRequestException(`Line ${incomplete.lineNumber} has no item or unit. Edit the quotation first.`);
      if (quotation.status !== 'SELECTED') await this.awardBid(manager, quotation, userId);

      // Same numbering as a manually created PO.
      const { warehouseId, divisionId } = await this.resolvePoTarget(manager, quotation, options?.warehouseId);
      const poCode = await assignDocumentNumber(manager, { type: 'PO', companyId: quotation.companyId, divisionId });

      let subtotal = 0;
      const lineValues = (quotation.lines || []).map((ql) => {
        const qty = Number(ql.quantity || 0);
        const unitPrice = Number(ql.unitPrice || 0);
        const disc = Number(ql.discountPercent || 0);
        const lineTotal = Math.round(qty * unitPrice * (1 - disc / 100) * 100) / 100;
        subtotal += lineTotal;
        return { ql, qty, unitPrice, disc, lineTotal };
      });

      const discountAmount = Math.round(subtotal * (Number(quotation.discountPercent || 0) / 100) * 100) / 100;
      const taxPercent = Number(quotation.taxPercent || 0);
      const taxAmount = Math.round((subtotal - discountAmount) * (taxPercent / 100) * 100) / 100;
      const totalAmount = Math.round((subtotal - discountAmount + taxAmount) * 100) / 100;

      const po = manager.create(PurchaseOrder, {
        companyId: quotation.companyId,
        poCode,
        divisionId,
        supplierId: quotation.supplierId,
        quotationId: quotation.id,
        requisitionId: quotation.rfq?.requisitionId || null,
        warehouseId,
        orderDate: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' }),
        expectedDeliveryDate: options?.expectedDeliveryDate || null,
        paymentTerms: quotation.paymentTerms || 'NET 30',
        deliveryTerms: quotation.deliveryTerms || null,
        subtotal,
        discountAmount,
        taxPercent,
        taxAmount,
        totalAmount,
        status: 'DRAFT',
        notes: options?.notes || `Converted from Quotation ${quotation.quotationCode}`,
        createdBy: userId || null,
        updatedBy: userId || null,
      });
      const savedPo = await manager.save(PurchaseOrder, po);

      for (let i = 0; i < lineValues.length; i++) {
        const { ql, qty, unitPrice, disc, lineTotal } = lineValues[i];
        const poLine = manager.create(PurchaseOrderLine, {
          poId: savedPo.id,
          lineNumber: ql.lineNumber || i + 1,
          itemId: ql.itemId,
          uomId: ql.uomId,
          quantity: qty,
          unitPrice,
          discountPercent: disc,
          totalPrice: lineTotal,
          warehouseId,
          notes: ql.notes || null,
          createdBy: userId || null,
          updatedBy: userId || null,
        });
        await manager.save(PurchaseOrderLine, poLine);
      }

      const fullPo = await manager.findOne(PurchaseOrder, {
        where: { id: savedPo.id },
        relations: ['supplier', 'warehouse', 'lines', 'lines.item', 'lines.uom'],
      });
      return fullPo!;
    });
  }

  /** Entity manager, used by the controller to resolve the caller's roles. */
  get manager(): EntityManager {
    return this.repo.manager;
  }

  /** Purchase orders raised from the quotation (optionally only non-cancelled ones). */
  private async linkedPos(id: string, activeOnly: boolean): Promise<string[]> {
    const rows: any[] = await this.repo.manager.query(
      `SELECT po_code FROM purchase_orders WHERE quotation_id = $1 ${activeOnly ? "AND status <> 'CANCELLED'" : ''}`,
      [id],
    );
    return (rows || []).map((r) => r.po_code);
  }

  private computeTotal(lines: any[], discountPercent: number, taxPercent: number): number {
    const sub = (lines || []).reduce((s, l) => {
      const price = Number(l.unitPrice ?? l.rate ?? 0);
      return s + Number(l.quantity || 0) * price * (1 - Number(l.discountPercent || 0) / 100);
    }, 0);
    return Math.round(sub * (1 - discountPercent / 100) * (1 + taxPercent / 100) * 100) / 100;
  }

  /** Edit a quotation. Regular users: RECEIVED / EVALUATED. Administrators: any status without an active PO. */
  async update(id: string, dto: Partial<CreateQuotationDto>, userId?: string, ctx?: ProcurementActorContext): Promise<Quotation> {
    const quotation = await this.findOne(id);
    const previousStatus = quotation.status;
    const override = !QUOTATION_OPEN.includes(quotation.status);
    if (override) assertAdmin(ctx, 'Only received or evaluated quotations can be edited. Ask an Administrator.');
    const active = await this.linkedPos(id, true);
    if (active.length) {
      throw new BadRequestException(`Quotation ${quotation.quotationCode} has purchase order ${active.join(', ')}. Cancel the purchase order before editing.`);
    }
    const d: any = dto;
    const header: any = {
      id: quotation.id,
      updatedBy: userId || null,
    };
    for (const f of ['quotationDate', 'validUntil', 'paymentTerms', 'deliveryTerms', 'deliveryLeadTimeDays', 'discountPercent', 'taxPercent', 'notes']) {
      if (d[f] !== undefined) header[f] = d[f] === '' ? null : d[f];
    }
    applySourcingTarget(header, d);
    await this.repo.manager.transaction(async (manager) => {
      if (Array.isArray(d.lines)) {
        await manager.getRepository(QuotationLine).delete({ quotationId: id });
        for (const lineDto of d.lines) {
          const unitPrice = Number(lineDto.unitPrice ?? lineDto.rate ?? 0);
          await manager.getRepository(QuotationLine).save(manager.getRepository(QuotationLine).create({
            ...lineDto,
            id: undefined,
            quotationId: id,
            unitPrice,
            totalPrice: Number(lineDto.quantity || 0) * unitPrice * (1 - Number(lineDto.discountPercent || 0) / 100),
            createdBy: userId || null,
            updatedBy: userId || null,
          }));
        }
        header.totalAmount = this.computeTotal(
          d.lines,
          Number(d.discountPercent ?? quotation.discountPercent ?? 0),
          Number(d.taxPercent ?? quotation.taxPercent ?? 0),
        );
      } else if (d.totalAmount !== undefined) {
        header.totalAmount = Number(d.totalAmount);
      }
      await manager.getRepository(Quotation).save(header);
      if (override) {
        await auditAdminOverride(manager, ctx, {
          action: 'ADMIN_OVERRIDE_EDIT', targetType: 'QUOTATION', targetId: quotation.id, targetName: quotation.quotationCode,
          previousStatus, details: `Administrator edited quotation ${quotation.quotationCode} in ${previousStatus} status.`,
        });
      }
    });
    return this.findOne(id);
  }

  /** Cancel. Regular users: RECEIVED / EVALUATED. Administrators: SELECTED / REJECTED too (never with an active PO). */
  async cancel(id: string, userId?: string, ctx?: ProcurementActorContext, opts?: { reason?: string }): Promise<Quotation> {
    const quotation = await this.findOne(id);
    const previousStatus = quotation.status;
    if (quotation.status === 'CANCELLED') throw new BadRequestException('Quotation is already cancelled');
    const override = !QUOTATION_OPEN.includes(quotation.status);
    if (override) assertAdmin(ctx, 'Only received or evaluated quotations can be cancelled. Ask an Administrator.');
    const active = await this.linkedPos(id, true);
    if (active.length) {
      throw new BadRequestException(`Quotation ${quotation.quotationCode} has purchase order ${active.join(', ')}. Cancel the purchase order first.`);
    }
    await this.repo.manager.transaction(async (manager) => {
      await manager.update(Quotation, { id }, { status: 'CANCELLED', updatedBy: userId || null });
      if (previousStatus === 'SELECTED' && quotation.rfqId) {
        await manager.query(`UPDATE request_for_quotations SET status = 'SENT', updated_at = NOW() WHERE id = $1 AND status = 'AWARDED'`, [quotation.rfqId]);
      }
      if (override) {
        await auditAdminOverride(manager, ctx, {
          action: 'ADMIN_OVERRIDE_CANCEL', targetType: 'QUOTATION', targetId: quotation.id, targetName: quotation.quotationCode,
          previousStatus, details: `Administrator cancelled quotation ${quotation.quotationCode}.${opts?.reason ? ` Reason: ${opts.reason}` : ''}`,
        });
      }
    });
    return this.findOne(id);
  }

  /** Administrator: reopen a selected / rejected / cancelled quotation as RECEIVED. */
  async reopen(id: string, ctx: ProcurementActorContext, reason?: string): Promise<Quotation> {
    assertAdmin(ctx, 'Only an Administrator can reopen a quotation.');
    const quotation = await this.findOne(id);
    const previousStatus = quotation.status;
    if (quotation.status === 'RECEIVED') throw new BadRequestException('Quotation is already open');
    const active = await this.linkedPos(id, true);
    if (active.length) {
      throw new BadRequestException(`Quotation ${quotation.quotationCode} has purchase order ${active.join(', ')}. Cancel the purchase order first.`);
    }
    await this.repo.manager.transaction(async (manager) => {
      await manager.update(Quotation, { id }, { status: 'RECEIVED', evaluatedBy: null, evaluatedAt: null, updatedBy: ctx.userId || null });
      if (previousStatus === 'SELECTED' && quotation.rfqId) {
        await manager.query(`UPDATE request_for_quotations SET status = 'SENT', updated_at = NOW() WHERE id = $1 AND status = 'AWARDED'`, [quotation.rfqId]);
      }
      await auditAdminOverride(manager, ctx, {
        action: 'ADMIN_OVERRIDE_REOPEN', targetType: 'QUOTATION', targetId: quotation.id, targetName: quotation.quotationCode,
        previousStatus, details: `Administrator reopened quotation ${quotation.quotationCode} as RECEIVED.${reason ? ` Reason: ${reason}` : ''}`,
      });
    });
    return this.findOne(id);
  }

  /** Delete. Regular users: RECEIVED / REJECTED / CANCELLED. Administrators: any status. Never once a PO references it. */
  async remove(id: string, ctx?: ProcurementActorContext) {
    const quotation = await this.findOne(id);
    const pos = await this.linkedPos(id, false);
    if (pos.length) {
      throw new BadRequestException(`Quotation ${quotation.quotationCode} cannot be deleted: purchase order ${pos.join(', ')} references it.`);
    }
    const regularAllowed = ['RECEIVED', 'REJECTED', 'CANCELLED'].includes(quotation.status);
    if (!regularAllowed) assertAdmin(ctx, 'Only received, rejected or cancelled quotations can be deleted. Ask an Administrator.');
    await this.repo.manager.transaction(async (manager) => {
      await manager.getRepository(QuotationLine).delete({ quotationId: id });
      await manager.getRepository(Quotation).delete({ id });
      if (quotation.rfqId && quotation.supplierId) {
        await manager.query(
          `UPDATE rfq_suppliers SET status = 'PENDING', quoted_at = NULL WHERE rfq_id = $1 AND supplier_id = $2`,
          [quotation.rfqId, quotation.supplierId],
        );
      }
      if (quotation.status === 'SELECTED' && quotation.rfqId) {
        await manager.query(`UPDATE request_for_quotations SET status = 'SENT', updated_at = NOW() WHERE id = $1 AND status = 'AWARDED'`, [quotation.rfqId]);
      }
      if (!regularAllowed) {
        await auditAdminOverride(manager, ctx, {
          action: 'ADMIN_OVERRIDE_DELETE', targetType: 'QUOTATION', targetId: quotation.id, targetName: quotation.quotationCode,
          previousStatus: quotation.status, details: `Administrator deleted quotation ${quotation.quotationCode}.`,
        });
      }
    });
    return { id: quotation.id, quotationCode: quotation.quotationCode, status: quotation.status };
  }

  async reject(id: string, userId?: string): Promise<Quotation> {
    const quotation = await this.findOne(id);
    if (quotation.status !== 'RECEIVED' && quotation.status !== 'EVALUATED') {
      throw new BadRequestException('Can only reject quotations in RECEIVED or EVALUATED status');
    }
    quotation.status = 'REJECTED';
    quotation.updatedBy = userId || null;
    return this.repo.save(quotation);
  }
}
