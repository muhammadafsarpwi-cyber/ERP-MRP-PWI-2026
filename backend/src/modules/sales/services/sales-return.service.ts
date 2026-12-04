import { Injectable, NotFoundException, BadRequestException, Logger, Inject, Optional, forwardRef } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, Not, EntityManager } from 'typeorm';
import {
  SalesReturn, SalesReturnLine, SalesCustomer, SalesOrder,
  SalesOrderItem, SalesInvoice, SalesDelivery, SalesDeliveryLine,
} from '../entities';
import { Item, ItemType } from '../../item/entities/item.entity';
import { Warehouse } from '../../organization/entities/warehouse.entity';
import { Customer } from '../../customer/entities/customer.entity';
import { CustomerLedgerEntry, CustomerDocumentType } from '../../customer/entities/customer-ledger.entity';
import { StockLedger } from '../../inventory/entities';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { CustomerLedgerService } from '../../customer/services/customer-ledger.service';
import { FinanceAutoPostingService } from '../../finance/services/finance-auto-posting.service';
import { CreateSalesReturnDto } from '../dto';
import {
  ChequeClearanceStatus,
  CustomerPaymentMode,
  CustomerReceipt,
  CustomerReceiptType,
} from '../entities/customer-receipt.entity';
import { JournalType } from '../../finance/entities/finance-journal.entity';
import { recordActivityLog } from '../../../common/utils/activity-log.util';
import { CREDIT_NOTE_ADVANCE_MARKER, splitCreditNoteAmount } from './ar-reversal.util';
import { customerNameMatchKeys } from './customer-match.util';
import { isCommittedReturnStatus } from './sales-return-status.util';
import { recomputeSocFulfilment, resolveAffectedOrderIds } from './soc-fulfilment.util';
import {
  describeLineChanges,
  extractAuditActor,
  isAdministratorRequest,
  recordAdminOverrideAudit,
} from '../../../common/utils/admin-override.util';
import {
  applyDivisionScopeFilter,
  assertDivisionInScope,
  DivisionAccess,
} from '../../../common/division-scope.util';
import { documentNumberSqlPattern, documentNumberStem, formatDocumentNumber, loadDocumentNumberRule } from '../../../common/utils/document-number.util';

@Injectable()
export class SalesReturnService {
  private readonly logger = new Logger(SalesReturnService.name);

  constructor(
    @InjectRepository(SalesReturn)
    private readonly repo: Repository<SalesReturn>,
    @InjectRepository(SalesReturnLine)
    private readonly lineRepo: Repository<SalesReturnLine>,
    @InjectRepository(SalesCustomer)
    private readonly customerRepo: Repository<SalesCustomer>,
    @InjectRepository(Customer)
    private readonly customerMasterRepo: Repository<Customer>,
    @InjectRepository(SalesOrder)
    private readonly orderRepo: Repository<SalesOrder>,
    @InjectRepository(SalesOrderItem)
    private readonly orderItemRepo: Repository<SalesOrderItem>,
    @InjectRepository(SalesInvoice)
    private readonly invoiceRepo: Repository<SalesInvoice>,
    @InjectRepository(SalesDelivery)
    private readonly deliveryRepo: Repository<SalesDelivery>,
    @InjectRepository(SalesDeliveryLine)
    private readonly deliveryLineRepo: Repository<SalesDeliveryLine>,
    @InjectRepository(Item)
    private readonly itemRepo: Repository<Item>,
    @InjectRepository(Warehouse)
    private readonly warehouseRepo: Repository<Warehouse>,
    @InjectRepository(StockLedger)
    private readonly stockLedgerRepo: Repository<StockLedger>,
    @InjectRepository(CustomerLedgerEntry)
    private readonly customerLedgerRepo: Repository<CustomerLedgerEntry>,
    @Inject(forwardRef(() => StockLedgerService))
    private readonly stockLedgerService: StockLedgerService,
    @Inject(forwardRef(() => InventoryBalanceService))
    private readonly balanceService: InventoryBalanceService,
    @Inject(forwardRef(() => CustomerLedgerService))
    private readonly customerLedgerService: CustomerLedgerService,
    @Optional()
    @Inject(forwardRef(() => FinanceAutoPostingService))
    private readonly autoPosting?: FinanceAutoPostingService,
  ) {}

  async create(dto: CreateSalesReturnDto, userId?: string): Promise<SalesReturn> {
    if (!dto.customerId) {
      throw new BadRequestException('Customer is required for Sales Return');
    }
    const customer = await this.customerRepo.findOne({
      where: { id: dto.customerId, companyId: dto.companyId },
    });
    if (!customer) {
      throw new BadRequestException('Customer not found for this company');
    }

    if (!dto.salesInvoiceId) {
      throw new BadRequestException('Sales invoice is required for Sales Return');
    }

    const invoice = await this.invoiceRepo.findOne({
      where: { id: dto.salesInvoiceId, companyId: dto.companyId },
    });
    if (!invoice) {
      throw new BadRequestException('Sales invoice not found for this company');
    }
    if (invoice.customerId !== dto.customerId) {
      throw new BadRequestException('Sales invoice does not belong to the selected customer');
    }
    if (!dto.salesOrderId && invoice.salesOrderId) {
      dto.salesOrderId = invoice.salesOrderId;
    }

    let order: SalesOrder | null = null;
    if (dto.salesOrderId) {
      order = await this.orderRepo.findOne({
        where: { id: dto.salesOrderId, companyId: dto.companyId },
      });
      if (!order) {
        throw new BadRequestException('Sales order not found for this company');
      }
    }

    // Auto-detect Delivery Note if not explicitly provided
    let deliveryId = dto.salesDeliveryId || null;
    if (!deliveryId && dto.salesOrderId) {
      const del = await this.deliveryRepo.findOne({
        where: { salesOrderId: dto.salesOrderId, companyId: dto.companyId },
        order: { createdAt: 'DESC' },
      });
      if (del) deliveryId = del.id;
    }

    if (!dto.lines || dto.lines.length === 0) {
      throw new BadRequestException('At least one return line item is required');
    }

    // Return Quantity Validation: Must never exceed Original Delivered - Previously Returned
    await this.validateReturnQuantities(dto.companyId!, dto.salesInvoiceId, dto.salesOrderId, dto.lines);

    const returnNumber = await this.generateReturnNumber(dto.companyId!);

    const salesReturn = this.repo.create({
      companyId: dto.companyId,
      salesOrderId: dto.salesOrderId || null,
      salesInvoiceId: dto.salesInvoiceId || null,
      salesDeliveryId: deliveryId,
      customerId: dto.customerId,
      warehouseId: dto.warehouseId || null,
      returnNumber,
      returnDate: dto.returnDate || new Date().toISOString().split('T')[0],
      reason: dto.reason || null,
      subtotal: 0,
      taxAmount: 0,
      totalAmount: 0,
      status: 'DRAFT',
      stockPosted: false,
      creditPosted: false,
      currency: dto.currency || 'PKR',
      notes: dto.notes || null,
      createdBy: userId || null,
      updatedBy: userId || null,
    });
    const saved = await this.repo.save(salesReturn);

    let subtotal = 0;
    let totalTax = 0;
    let totalAmount = 0;
    let lineNumber = 1;

    for (const lineDto of dto.lines) {
      const qty = Number(lineDto.quantity);
      if (qty <= 0 || isNaN(qty)) {
        throw new BadRequestException('Return line quantity must be greater than zero');
      }
      if (!lineDto.itemId) {
        throw new BadRequestException('Item ID is required for each return line');
      }
      const unitPrice = Number(lineDto.unitPrice);
      const discount = Number(lineDto.discountAmount || 0);
      const taxAmount = Number(lineDto.taxAmount || 0);
      const lineSubtotal = qty * unitPrice - discount;
      const lineTotal = lineDto.lineTotal !== undefined ? Number(lineDto.lineTotal) : (lineSubtotal + taxAmount);
      const rawCondition = (lineDto.condition || 'GOOD').toUpperCase();
      const validConditions = ['GOOD', 'DAMAGED', 'REJECTED', 'SCRAP', 'REWORK_REQUIRED'];
      const condition = validConditions.includes(rawCondition) ? rawCondition : 'GOOD';

      const line = this.lineRepo.create({
        returnId: saved.id,
        lineNumber: lineNumber++,
        itemId: lineDto.itemId,
        description: lineDto.description || null,
        quantity: qty,
        uomId: lineDto.uomId,
        unitPrice,
        discountAmount: discount,
        taxAmount,
        lineTotal,
        condition,
        salesDeliveryLineId: lineDto.salesDeliveryLineId || null,
        reason: lineDto.reason || null,
      });
      await this.lineRepo.save(line);

      subtotal += lineSubtotal;
      totalTax += taxAmount;
      totalAmount += lineTotal;
    }

    saved.subtotal = Math.round(subtotal * 10000) / 10000;
    saved.taxAmount = Math.round(totalTax * 10000) / 10000;
    saved.totalAmount = Math.round(totalAmount * 10000) / 10000;
    await this.repo.save(saved);

    return this.findOne(saved.id, dto.companyId);
  }

  async update(
    id: string, dto: any, userId?: string, companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    req?: any,
  ): Promise<SalesReturn> {
    const salesReturn = await this.findOne(id, companyId, allowedDivisionIds);
    const previousStatus = String(salesReturn.status || 'DRAFT');
    const statusUpper = previousStatus.toUpperCase();
    const isDraft = statusUpper === 'DRAFT';
    const isAdmin = !isDraft && req ? await isAdministratorRequest(req, this.repo.manager) : false;
    if (!isDraft) {
      if (!isAdmin) {
        throw new BadRequestException('Can only update returns in DRAFT status');
      }
      if (statusUpper === 'CANCELLED' || statusUpper === 'REJECTED') {
        throw new BadRequestException(`${previousStatus} returns cannot be edited.`);
      }
    }

    // Admin Override safety: once the return has brought stock back in or
    // posted its credit note, its lines drove the stock ledger, inventory
    // balances, customer ledger and invoice balance. Those lines are locked.
    const previousTotal = Number(salesReturn.totalAmount || 0);
    let lineChangeSummary = '';
    if (!isDraft && (salesReturn.stockPosted || salesReturn.creditPosted)) {
      const existing: any[] = (await this.lineRepo.find({ where: { returnId: id } })) || [];
      const sig = (l: any) =>
        [
          l.itemId || '',
          l.uomId || '',
          (Math.round(Number(l.quantity || 0) * 10000) / 10000).toFixed(4),
          (Math.round(Number(l.unitPrice || 0) * 10000) / 10000).toFixed(4),
          (Math.round(Number(l.taxAmount || 0) * 100) / 100).toFixed(2),
        ].join('|');
      const linesChanged =
        Array.isArray(dto.lines) &&
        dto.lines.length > 0 &&
        (() => {
          const a = existing.map(sig).sort();
          const b = dto.lines.map(sig).sort();
          return a.length !== b.length || a.some((v, i) => v !== b[i]);
        })();
      const warehouseChanged =
        salesReturn.stockPosted && dto.warehouseId !== undefined && (dto.warehouseId || null) !== (salesReturn.warehouseId || null);
      if (linesChanged || warehouseChanged) {
        const posted = [salesReturn.stockPosted ? 'returned stock' : '', salesReturn.creditPosted ? 'its credit note' : '']
          .filter(Boolean)
          .join(' and ');
        throw new BadRequestException(
          `Return ${salesReturn.returnNumber} has already posted ${posted}, so its items, quantities, prices` +
            `${salesReturn.stockPosted ? ' and warehouse' : ''} cannot be changed by an override edit. ` +
            'The return date, reason and notes can still be edited.',
        );
      }
      // Lines are unchanged: skip the rewrite below.
      dto = { ...dto, lines: undefined };
    } else if (!isDraft && Array.isArray(dto.lines) && dto.lines.length > 0) {
      const existing: any[] = (await this.lineRepo.find({ where: { returnId: id } })) || [];
      lineChangeSummary = await describeLineChanges(this.repo.manager, existing, dto.lines);
    }

    let pendingLines: SalesReturnLine[] | null = null;
    if (dto.lines && dto.lines.length > 0) {
      await this.validateReturnQuantities(
        salesReturn.companyId,
        dto.salesInvoiceId || salesReturn.salesInvoiceId,
        dto.salesOrderId || salesReturn.salesOrderId,
        dto.lines,
        salesReturn.id,
      );

      pendingLines = [];
      let subtotal = 0;
      let totalTax = 0;
      let totalAmount = 0;
      let lineNumber = 1;

      for (const lineDto of dto.lines) {
        const qty = Number(lineDto.quantity);
        const unitPrice = Number(lineDto.unitPrice);
        const discount = Number(lineDto.discountAmount || 0);
        const taxAmount = Number(lineDto.taxAmount || 0);
        const lineSubtotal = qty * unitPrice - discount;
        const lineTotal = lineDto.lineTotal !== undefined ? Number(lineDto.lineTotal) : (lineSubtotal + taxAmount);

        const line = this.lineRepo.create({
          returnId: id,
          lineNumber: lineNumber++,
          itemId: lineDto.itemId,
          description: lineDto.description || null,
          quantity: qty,
          uomId: lineDto.uomId,
          unitPrice,
          discountAmount: discount,
          taxAmount,
          lineTotal,
          condition: lineDto.condition || 'GOOD',
          salesDeliveryLineId: lineDto.salesDeliveryLineId || null,
          reason: lineDto.reason || null,
        });
        pendingLines.push(line);

        subtotal += lineSubtotal;
        totalTax += taxAmount;
        totalAmount += lineTotal;
      }
      salesReturn.subtotal = Math.round(subtotal * 10000) / 10000;
      salesReturn.taxAmount = Math.round(totalTax * 10000) / 10000;
      salesReturn.totalAmount = Math.round(totalAmount * 10000) / 10000;
    }

    if (dto.returnDate) salesReturn.returnDate = dto.returnDate;
    if (dto.reason !== undefined) salesReturn.reason = dto.reason;
    if (dto.warehouseId !== undefined) salesReturn.warehouseId = dto.warehouseId;
    if (dto.notes !== undefined) salesReturn.notes = dto.notes;
    salesReturn.updatedBy = userId || null;

    for (const k of ['lines', 'customer', 'salesInvoice', 'salesOrder', 'warehouse']) {
      if ((salesReturn as any)[k] && typeof (salesReturn as any)[k] === 'object') delete (salesReturn as any)[k];
    }
    // Lines and header are written together, so a failure part-way never
    // leaves the return with its old lines deleted and no new ones.
    const writeReturn = async (returnRepo: any, linesRepo: any) => {
      if (pendingLines) {
        await linesRepo.delete({ returnId: id });
        if (pendingLines.length) await linesRepo.save(pendingLines);
      }
      await returnRepo.save(salesReturn);
    };
    if (typeof (this.repo.manager as any)?.transaction === 'function') {
      await this.repo.manager.transaction((m) => {
        const txReturn: any = m?.getRepository?.(SalesReturn);
        const txLines: any = m?.getRepository?.(SalesReturnLine);
        return writeReturn(
          typeof txReturn?.save === 'function' ? txReturn : this.repo,
          typeof txLines?.delete === 'function' ? txLines : this.lineRepo,
        );
      });
    } else {
      await writeReturn(this.repo, this.lineRepo);
    }

    if (!isDraft && isAdmin) {
      await recordAdminOverrideAudit(this.repo.manager, {
        actor: extractAuditActor(req),
        targetType: 'SALES_RETURN',
        targetId: salesReturn.id,
        targetName: salesReturn.returnNumber,
        previousStatus,
        details:
          `Admin override edited sales return ${salesReturn.returnNumber} (Total: ${previousTotal} -> ${salesReturn.totalAmount}; ` +
          `stock posted: ${salesReturn.stockPosted ? 'yes' : 'no'}, credit posted: ${salesReturn.creditPosted ? 'yes' : 'no'})` +
          (lineChangeSummary ? ` ${lineChangeSummary}` : ''),
      });
    }
    return this.findOne(id, companyId);
  }

  async findAll(filter: any): Promise<{ data: SalesReturn[]; total: number }> {
    const page = Number(filter.page) || 1;
    const limit = Number(filter.limit) || 20;
    const {
      companyId, status, search, customerId, sortField = 'createdAt', sortOrder = 'DESC',
      allowedDivisionIds, divisionId,
    } = filter;

    const qb = this.repo.createQueryBuilder('sr')
      .leftJoinAndSelect('sr.customer', 'customer')
      .leftJoinAndSelect('sr.salesOrder', 'salesOrder')
      .leftJoinAndSelect('sr.salesInvoice', 'salesInvoice')
      .leftJoinAndSelect('sr.salesDelivery', 'salesDelivery')
      .leftJoinAndSelect('sr.warehouse', 'warehouse')
      .leftJoinAndSelect('sr.lines', 'lines')
      .leftJoinAndSelect('lines.item', 'item')
      .leftJoinAndSelect('lines.uom', 'uom');

    let hasWhere = false;
    if (companyId) {
      qb.where('sr.companyId = :companyId', { companyId });
      hasWhere = true;
    }
    if (customerId) {
      qb[hasWhere ? 'andWhere' : 'where']('sr.customerId = :customerId', { customerId });
      hasWhere = true;
    }
    if (status && status !== 'All statuses') {
      qb[hasWhere ? 'andWhere' : 'where']('sr.status = :status', { status });
      hasWhere = true;
    }
    if (search) {
      qb[hasWhere ? 'andWhere' : 'where'](
        '(sr.returnNumber ILIKE :search OR customer.companyName ILIKE :search OR sr.creditNoteNumber ILIKE :search)',
        { search: `%${search}%` },
      );
      hasWhere = true;
    }
    // PROMPT #27 — `sales_returns` has no `division_id`; it inherits the
    // source order's. The `salesOrder` join already existed here, so the scope
    // filter needs no new join. A return with no linked order is not attributed
    // to any division, so `includeUnassigned` is deliberately NOT set.
    applyDivisionScopeFilter(qb as any, 'salesOrder.divisionId', allowedDivisionIds);
    // Explicit Division filter: the source order's division, else the invoice's.
    if (divisionId && String(divisionId).toUpperCase() !== 'ALL') {
      qb.andWhere('COALESCE(salesOrder.divisionId, salesInvoice.divisionId) = :filterDivisionId', {
        filterDivisionId: String(divisionId),
      });
    }

    const validSortFields = ['createdAt', 'returnNumber', 'returnDate', 'status', 'totalAmount'];
    const field = validSortFields.includes(sortField) ? sortField : 'createdAt';
    const order = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    qb.orderBy(`sr.${field}`, order);
    qb.skip((page - 1) * limit).take(limit);

    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  async findOne(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<any> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      throw new BadRequestException(`Invalid ID format: ${id}`);
    }
    const where: any = { id };
    if (companyId) where.companyId = companyId;

    const salesReturn = await this.repo.findOne({
      where,
      relations: [
        'customer',
        'salesOrder',
        'salesInvoice',
        'salesDelivery',
        'warehouse',
        'lines',
        'lines.item',
        'lines.uom',
      ],
    });
    if (!salesReturn) {
      throw new NotFoundException(`Sales return with ID '${id}' not found`);
    }

    // PROMPT #27 — inherits the source order's division (TEST E).
    assertDivisionInScope(salesReturn.salesOrder?.divisionId, allowedDivisionIds);

    // Traceability lookups: Stock Ledger & Customer Ledger
    let stockLedgerEntries: StockLedger[] = [];
    let customerLedgerEntry: CustomerLedgerEntry | null = null;
    let customerOutstanding: number = 0;

    try {
      stockLedgerEntries = await this.stockLedgerRepo.find({
        where: { referenceId: salesReturn.id, companyId: salesReturn.companyId },
        relations: ['warehouse'],
      });
    } catch {
      stockLedgerEntries = [];
    }

    try {
      if (salesReturn.creditNoteNumber) {
        customerLedgerEntry = await this.customerLedgerRepo.findOne({
          where: {
            documentNumber: salesReturn.creditNoteNumber,
            companyId: salesReturn.companyId,
          },
        });
      }
    } catch {
      customerLedgerEntry = null;
    }

    try {
      const masterCustId = await this.resolveMasterCustomerId(salesReturn.customerId, salesReturn.companyId);
      const summary = await this.customerLedgerService.getSummary(masterCustId, salesReturn.companyId);
      customerOutstanding = summary?.outstandingBalance || 0;
    } catch {
      customerOutstanding = 0;
    }

    // Enrich lines with reconciliation metrics (Req #3)
    let enrichedLines = salesReturn.lines || [];
    if (salesReturn.lines && salesReturn.lines.length > 0 && salesReturn.salesInvoiceId) {
      try {
        const returnableData = await this.getReturnableItems(salesReturn.salesInvoiceId, salesReturn.companyId);
        const returnableMap = new Map<string, any>(returnableData.items.map((it: any) => [it.itemId, it]));

        enrichedLines = salesReturn.lines.map((l: any) => {
          const rItem = returnableMap.get(l.itemId);
          const deliveredQuantity = rItem ? Number(rItem.deliveredQuantity) : Number(l.quantity);
          const totalPreviouslyReturned = rItem ? Number(rItem.previouslyReturnedQuantity) : 0;
          const currentReturnQuantity = Number(l.quantity);
          // Previously returned excluding this current return record
          const previouslyReturnedQuantity = Math.max(0, totalPreviouslyReturned - currentReturnQuantity);
          const remainingReturnableQuantity = Math.max(0, deliveredQuantity - previouslyReturnedQuantity);
          const netSoldQuantity = Math.max(0, deliveredQuantity - totalPreviouslyReturned);

          return Object.assign(l, {
            originalInvoiceQuantity: deliveredQuantity,
            deliveredQuantity,
            previouslyReturnedQuantity,
            currentReturnQuantity,
            remainingReturnableQuantity,
            netSoldQuantity,
          });
        });
      } catch (err: any) {
        this.logger.warn(`Could not enrich return lines with reconciliation quantities: ${err.message}`);
      }
    }

    return Object.assign(salesReturn, {
      lines: enrichedLines,
      stockLedgerEntries,
      customerLedgerEntry,
      customerOutstanding,
    });
  }

  async submit(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<SalesReturn> {
    const salesReturn = await this.findOne(id, companyId, allowedDivisionIds);
    if (salesReturn.status === 'SUBMITTED') {
      return salesReturn;
    }
    if (salesReturn.status !== 'DRAFT') {
      throw new BadRequestException('Can only submit returns in DRAFT status');
    }

    salesReturn.status = 'SUBMITTED';
    salesReturn.updatedBy = userId || null;
    return this.repo.save(salesReturn);
  }

  async approve(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<SalesReturn> {
    const salesReturn = await this.findOne(id, companyId, allowedDivisionIds);
    if (salesReturn.status === 'APPROVED') {
      return salesReturn;
    }
    if (salesReturn.status !== 'SUBMITTED') {
      throw new BadRequestException('Can only approve returns in SUBMITTED status (submit the return first)');
    }

    // In DRAFT/SUBMITTED state there is NO inventory movement (Req #5).
    // Approval moves status to APPROVED.
    salesReturn.status = 'APPROVED';
    salesReturn.approvedAt = new Date();
    salesReturn.approvedBy = userId || null;
    salesReturn.updatedBy = userId || null;
    return this.repo.save(salesReturn);
  }

  /**
   * 5. FINISHED GOODS STOCK RETURN
   * When APPROVED (or credit-first CREDITED) return is RECEIVED, atomic IN inventory posting to stock_ledger & inventory_balances.
   * Sellable Finished Goods Only (Req #4, #5).
   * GOOD -> eligible for Finished Goods sellable stock receipt.
   * DAMAGED, REJECTED, SCRAP, REWORK_REQUIRED -> must NOT silently enter sellable FG stock.
   * Idempotent: stock balance increases only once (Req #5, #16).
   * Runs inside a transaction with a pessimistic row lock so concurrent
   * receive/credit-note requests on the same return cannot double-post.
   */
  async receiveStock(
    id: string, warehouseId?: string, userId?: string, companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ): Promise<SalesReturn> {
    const salesReturn = await this.findOne(id, companyId, allowedDivisionIds);

    // Fast-path idempotency guard (re-checked under row lock inside the transaction)
    if (salesReturn.stockPosted) {
      throw new BadRequestException('Finished goods stock has already been posted for this return');
    }

    if (!this.isReceiveAllowed(salesReturn.status)) {
      throw new BadRequestException('Can only receive stock for APPROVED or CREDITED returns');
    }

    // Determine target warehouse
    const targetWarehouseId = warehouseId || salesReturn.warehouseId || salesReturn.salesDelivery?.warehouseId;
    if (!targetWarehouseId) {
      // Fallback: pick first warehouse in company
      const defaultWh = await this.warehouseRepo.findOne({ where: { companyId: salesReturn.companyId } });
      if (!defaultWh) {
        throw new BadRequestException('A target warehouse must be selected for Finished Goods stock receipt');
      }
      salesReturn.warehouseId = defaultWh.id;
    } else {
      salesReturn.warehouseId = targetWarehouseId;
    }

    const lines = await this.lineRepo.find({
      where: { returnId: id },
      relations: ['item'],
    });

    if (lines.length === 0) {
      throw new BadRequestException('Sales return has no lines to receive');
    }

    const effectiveWarehouseId = salesReturn.warehouseId!;

    await this.repo.manager.transaction(async (manager) => {
      // Row lock: serialize concurrent receive/credit-note on this return
      const locked = await manager.getRepository(SalesReturn).findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) {
        throw new NotFoundException(`Sales return with ID '${id}' not found`);
      }
      if (locked.stockPosted) {
        throw new BadRequestException('Finished goods stock has already been posted for this return');
      }
      if (!this.isReceiveAllowed(locked.status)) {
        throw new BadRequestException('Can only receive stock for APPROVED or CREDITED returns');
      }

      for (const line of lines) {
        if (!line.itemId) continue;
        const qty = Number(line.quantity);
        if (qty <= 0) continue;

        const condition = (line.condition || 'GOOD').toUpperCase();
        const isGood = condition === 'GOOD';

        // Authoritative Stock Ledger IN Transaction (Audit log for physical movement)
        await this.stockLedgerService.create({
          companyId: locked.companyId,
          transactionType: 'SALES_RETURN',
          transactionDate: new Date(),
          itemId: line.itemId,
          warehouseId: effectiveWarehouseId,
          quantity: qty,
          uomId: line.uomId!,
          direction: 'IN',
          referenceType: 'SALES_RETURN',
          referenceId: locked.id,
          referenceNumber: locked.returnNumber,
          notes: isGood
            ? `Sales return ${locked.returnNumber} received - Finished Goods Restocked from Customer (Condition: GOOD)`
            : `Sales return ${locked.returnNumber} received - Condition: ${condition} (QUARANTINE / NON-SELLABLE - NOT added to sellable stock)`,
          createdBy: userId,
        }, manager);

        // Authoritative Inventory Balance Update: ONLY for GOOD condition
        // DAMAGED, REJECTED, SCRAP, REWORK_REQUIRED must NOT enter normal sellable FG stock (Req #4)
        if (isGood) {
          await this.balanceService.updateBalance(
            locked.companyId,
            line.itemId,
            effectiveWarehouseId,
            null,
            null,
            line.uomId!,
            qty,
            'IN',
            manager,
          );
        }
      }

      locked.warehouseId = effectiveWarehouseId;
      locked.stockPosted = true;
      locked.status = locked.creditPosted ? 'COMPLETED' : 'RECEIVED';
      locked.updatedBy = userId || null;
      await manager.getRepository(SalesReturn).save(locked);

      // H5: returned goods give their quantity back to the SOC. Re-derive the
      // shipped quantities and line statuses of every SOC this return touches,
      // in this transaction (stock posted + SOC fulfilment are atomic).
      if (typeof (manager as any).query === 'function') {
        const orderIds = new Set<string>();
        if (locked.salesOrderId) orderIds.add(String(locked.salesOrderId));
        const dnRows: any = await manager.query(
          `SELECT dl.description, dd.sales_order_id
             FROM erp_sales.sales_return_lines rl
             JOIN erp_sales.sales_delivery_lines dl ON dl.id = rl.sales_delivery_line_id
             JOIN erp_sales.sales_deliveries dd ON dd.id = dl.delivery_id
            WHERE rl.return_id = $1`,
          [locked.id],
        );
        for (const row of Array.isArray(dnRows) ? dnRows : []) {
          const ids = await resolveAffectedOrderIds(manager, locked.companyId, row.sales_order_id, [row]);
          ids.forEach((oid) => orderIds.add(oid));
        }
        await recomputeSocFulfilment(manager, Array.from(orderIds));
      }
    });

    return this.findOne(id, companyId);
  }

  /** Receive is legal before credit (APPROVED), after credit (CREDITED), or re-runs on legacy RECEIVED rows. */
  private isReceiveAllowed(status?: string): boolean {
    return ['APPROVED', 'RECEIVED', 'CREDITED'].includes((status || '').toUpperCase());
  }

  /**
   * 7. CREDIT NOTE & 8. CUSTOMER LEDGER
   * Generates sequential Credit Note CN-YYYY-NNNNN and posts CREDIT to CustomerLedgerService.
   * Decreases Customer Outstanding balance and updates original Invoice balance
   * as max(0, total - paid - posted credit notes).
   * Idempotent: protects against duplicate credit note or ledger credit.
   * Runs inside a transaction with a pessimistic row lock (concurrent credit-note
   * or receive requests on the same return serialize) plus a per-company/year
   * advisory lock so CN-YYYY-NNNNN numbers are never duplicated.
   */
  async generateCreditNote(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<SalesReturn> {
    const salesReturn = await this.findOne(id, companyId, allowedDivisionIds);

    // Fast-path idempotency guard (re-checked under row lock inside the transaction)
    if (salesReturn.creditPosted) {
      throw new BadRequestException('Credit Note has already been generated and posted for this return');
    }

    if (!this.isCreditAllowed(salesReturn.status)) {
      throw new BadRequestException('Can only generate Credit Note for APPROVED or RECEIVED returns');
    }

    const invoiceNo = salesReturn.salesInvoice?.invoiceNo || 'N/A';

    await this.repo.manager.transaction(async (manager) => {
      // Row lock: serialize concurrent credit-note/receive on this return
      const locked = await manager.getRepository(SalesReturn).findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) {
        throw new NotFoundException(`Sales return with ID '${id}' not found`);
      }
      if (locked.creditPosted) {
        throw new BadRequestException('Credit Note has already been generated and posted for this return');
      }
      if (!this.isCreditAllowed(locked.status)) {
        throw new BadRequestException('Can only generate Credit Note for APPROVED or RECEIVED returns');
      }

      // Serialize Credit Note number generation per company/year (CN-YYYY-NNNNN uniqueness)
      const lockKey = `${locked.companyId}|SALES_CREDIT_NOTE|${new Date().getFullYear()}`;
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey]);

      const creditNoteNumber = locked.creditNoteNumber || (await this.generateCreditNoteNumber(locked.companyId, manager));
      const creditAmount = Number(locked.totalAmount);

      // Resolve Master Customer for CustomerLedger foreign key
      const masterCustomerId = await this.resolveMasterCustomerId(locked.customerId, locked.companyId);

      // Lock the original invoice (FOR UPDATE) before reading its balance, so a
      // concurrent payment or credit note cannot interleave with this one.
      let invoice: SalesInvoice | null = null;
      if (locked.salesInvoiceId) {
        invoice = await manager
          .getRepository(SalesInvoice)
          .createQueryBuilder('si')
          .setLock('pessimistic_write')
          .where('si.id = :id', { id: locked.salesInvoiceId })
          .getOne();
      }

      // Division: invoice first, then its sales order.
      let divisionId: string | null = invoice?.divisionId || null;
      const orderId = invoice?.salesOrderId || locked.salesOrderId || null;
      if (!divisionId && orderId) {
        const so = await manager.query('SELECT division_id FROM erp_sales.sales_orders WHERE id = $1', [orderId]);
        divisionId = so?.[0]?.division_id || null;
      }

      // Credit beyond the invoice's open balance becomes a customer advance.
      const { applied, excess } = splitCreditNoteAmount(
        creditAmount,
        invoice ? Number(invoice.totalAmount) || 0 : null,
        invoice ? Number(invoice.paidAmount) || 0 : 0,
        invoice ? await this.sumPostedCreditNotes(invoice.id, manager) : 0,
      );
      const creditDate = locked.returnDate ? String(locked.returnDate).slice(0, 10) : new Date().toISOString().slice(0, 10);

      // Authoritative Customer Ledger Entry: CREDIT (dated on the return date,
      // tagged with its division and original invoice).
      await this.customerLedgerService.recordEntry(
        locked.companyId,
        masterCustomerId,
        {
          transactionDate: creditDate,
          documentType: CustomerDocumentType.CREDIT_NOTE,
          documentNumber: creditNoteNumber,
          reference: `SR: ${locked.returnNumber} | INV: ${invoiceNo}`,
          debit: 0,
          credit: creditAmount,
          currency: locked.currency || 'PKR',
          divisionId,
          salesOrderId: orderId,
          salesInvoiceId: locked.salesInvoiceId || null,
          notes:
            `Credit Note ${creditNoteNumber} for Sales Return ${locked.returnNumber} (Original Invoice: ${invoiceNo})` +
            (excess > 0 ? `. Rs ${excess.toLocaleString()} exceeds the invoice open balance and is held as a customer advance.` : ''),
        },
        userId,
        manager,
      );

      locked.creditNoteNumber = creditNoteNumber;
      locked.creditNoteDate = new Date(`${creditDate}T00:00:00`);
      locked.creditPosted = true;
      locked.status = locked.stockPosted ? 'COMPLETED' : 'CREDITED';
      locked.updatedBy = userId || null;
      await manager.getRepository(SalesReturn).save(locked);

      // Post GL Credit Note entry (DR 4090 Sales Returns + DR 2150 GST / CR 1100 AR)
      if (this.autoPosting && creditAmount > 0) {
        await this.autoPosting.postSalesReturnCreditNote({
          companyId: locked.companyId,
          returnId: locked.id,
          returnNumber: locked.returnNumber,
          creditNoteNumber,
          creditDate: locked.creditNoteDate,
          subtotal: Number(locked.subtotal || 0),
          taxAmount: Number(locked.taxAmount || 0),
          totalAmount: creditAmount,
          customerId: masterCustomerId || locked.customerId,
          customerName: locked.customer?.companyName || undefined,
          divisionId,
          actorId: userId,
          manager,
        });
      }

      // Excess credit: an on-account advance the customer can apply to later
      // invoices (Apply Advance), with GL reclass DR 1100 / CR 2100.
      let advanceReceiptNumber: string | null = null;
      if (excess > 0.005) {
        advanceReceiptNumber = await this.recordCreditNoteAdvance(manager, {
          companyId: locked.companyId,
          customerId: masterCustomerId,
          divisionId,
          creditNoteNumber,
          returnNumber: locked.returnNumber,
          invoiceNo,
          amount: excess,
          date: creditDate,
          userId,
        });
      }

      // Original invoice balance = max(0, total - paid - all posted credit notes).
      if (invoice) {
        const creditApplied = await this.sumPostedCreditNotes(invoice.id, manager);
        const total = Number(invoice.totalAmount) || 0;
        const paid = Number(invoice.paidAmount) || 0;
        invoice.balance = Math.max(0, Math.round((total - paid - creditApplied) * 100) / 100);
        if (String(invoice.status || '').toLowerCase() !== 'cancelled') {
          if (invoice.balance <= 0) invoice.status = 'Paid';
          else if (paid > 0 || creditApplied > 0) invoice.status = 'Partial';
        }
        await manager.getRepository(SalesInvoice).save(invoice);
      }

      await recordActivityLog(manager, {
        actorId: userId,
        action: 'CREDIT_NOTE_POSTED',
        targetType: 'SALES_RETURN',
        targetId: locked.id,
        targetName: creditNoteNumber,
        details:
          `Credit note ${creditNoteNumber} (Rs ${creditAmount.toLocaleString()}) posted for sales return ${locked.returnNumber} against invoice ${invoiceNo}. ` +
          `Applied to invoice: Rs ${applied.toLocaleString()}.` +
          (advanceReceiptNumber ? ` Excess Rs ${excess.toLocaleString()} recorded as customer advance ${advanceReceiptNumber}.` : ''),
      });
    });

    return this.findOne(id, companyId);
  }

  /**
   * Records the part of a credit note that exceeds the invoice's open balance
   * as an on-account customer receipt (unallocated advance) and posts the GL
   * reclass DR 1100 Accounts Receivable / CR 2100 Customer Advances.
   */
  private async recordCreditNoteAdvance(
    manager: EntityManager,
    p: {
      companyId: string; customerId: string; divisionId: string | null; creditNoteNumber: string;
      returnNumber: string; invoiceNo: string; amount: number; date: string; userId?: string;
    },
  ): Promise<string> {
    const receiptRepo = manager.getRepository(CustomerReceipt);
    await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${p.companyId}|CUSTOMER_RECEIPT_NUMBER`]);
    const prefix = `RCV-${new Date().getFullYear()}-`;
    const r = await receiptRepo
      .createQueryBuilder('r')
      .withDeleted()
      .select("MAX(CAST(NULLIF(SUBSTRING(r.receipt_number FROM '([0-9]+)$'), '') AS INT))", 'maxNum')
      .where('r.company_id = :companyId', { companyId: p.companyId })
      .andWhere('r.receipt_number LIKE :prefix', { prefix: `${prefix}%` })
      .getRawOne();
    const receiptNumber = `${prefix}${String((Number(r?.maxNum) || 0) + 1).padStart(5, '0')}`;
    const actor = p.userId && /^[0-9a-f-]{36}$/i.test(p.userId) ? p.userId : null;

    const receipt = await receiptRepo.save(
      receiptRepo.create({
        companyId: p.companyId,
        divisionId: p.divisionId,
        customerId: p.customerId,
        receiptNumber,
        receiptDate: p.date,
        receiptType: CustomerReceiptType.ON_ACCOUNT,
        paymentMode: CustomerPaymentMode.OTHER,
        clearanceStatus: ChequeClearanceStatus.CLEARED,
        amount: p.amount,
        allocatedAmount: 0,
        unallocatedAdvanceAmount: p.amount,
        currency: 'PKR',
        referenceNo: p.creditNoteNumber,
        remarks: `${CREDIT_NOTE_ADVANCE_MARKER} Excess of credit note ${p.creditNoteNumber} (sales return ${p.returnNumber}) over the open balance of invoice ${p.invoiceNo}`,
        status: 'POSTED',
        createdBy: actor,
        updatedBy: actor,
      }),
    );

    if (this.autoPosting) {
      await this.autoPosting.postAutoJournal({
        companyId: p.companyId,
        journalType: JournalType.GENERAL,
        voucherType: 'JV',
        entryDate: new Date(`${p.date}T00:00:00`),
        description: `Excess credit note ${p.creditNoteNumber} held as customer advance ${receiptNumber}`,
        referenceType: 'CREDIT_NOTE_ADVANCE',
        referenceId: receipt.id,
        divisionId: p.divisionId,
        partyType: 'CUSTOMER',
        partyId: p.customerId,
        actorId: actor || undefined,
        manager,
        lines: [
          { accountCode: '1100', debit: p.amount, credit: 0, description: `AR - excess of credit note ${p.creditNoteNumber}` },
          { accountCode: '2100', accountCodes: ['2100', '2050'], debit: 0, credit: p.amount, description: `Customer advance ${receiptNumber}` },
        ],
      });
    }
    return receiptNumber;
  }

  /** Credit Note is legal before stock receipt (APPROVED), after receipt (RECEIVED), or on legacy CREDITED rows. */
  private isCreditAllowed(status?: string): boolean {
    return ['APPROVED', 'RECEIVED', 'CREDITED'].includes((status || '').toUpperCase());
  }

  /** Sum of all posted credit-note returns against an invoice (must include the current one). */
  private async sumPostedCreditNotes(salesInvoiceId: string, manager?: EntityManager): Promise<number> {
    const repo = manager ? manager.getRepository(SalesReturn) : this.repo;
    const returns = await repo.find({ where: { salesInvoiceId, creditPosted: true } });
    return returns.reduce((sum, r) => sum + (Number(r.totalAmount) || 0), 0);
  }

  async reject(
    id: string, reason: string, userId?: string, companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ): Promise<SalesReturn> {
    const salesReturn = await this.findOne(id, companyId, allowedDivisionIds);
    if (salesReturn.stockPosted || salesReturn.creditPosted) {
      throw new BadRequestException('Cannot reject a return that has already posted stock or credit note');
    }
    if (!['DRAFT', 'SUBMITTED'].includes(salesReturn.status)) {
      throw new BadRequestException('Can only reject returns in DRAFT or SUBMITTED status');
    }

    salesReturn.status = 'REJECTED';
    salesReturn.reason = reason ? `${salesReturn.reason ? salesReturn.reason + ' | ' : ''}Rejected: ${reason}` : salesReturn.reason;
    salesReturn.updatedBy = userId || null;
    return this.repo.save(salesReturn);
  }

  async cancel(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<SalesReturn> {
    const salesReturn = await this.findOne(id, companyId, allowedDivisionIds);
    if (salesReturn.stockPosted || salesReturn.creditPosted) {
      throw new BadRequestException('Cannot cancel a return that has already posted stock or credit note');
    }
    if (salesReturn.status === 'CANCELLED') {
      return salesReturn;
    }
    if (salesReturn.status === 'REJECTED') {
      throw new BadRequestException('Cannot cancel a return that has already been rejected');
    }

    const previousStatus = salesReturn.status;
    salesReturn.status = 'CANCELLED';
    salesReturn.updatedBy = userId || null;
    return this.repo.manager.transaction(async (manager) => {
      const saved = await manager.getRepository(SalesReturn).save(salesReturn);
      await recordActivityLog(manager, {
        actorId: userId,
        action: 'SALES_RETURN_CANCELLED',
        targetType: 'SALES_RETURN',
        targetId: salesReturn.id,
        targetName: salesReturn.returnNumber,
        details: `[Status: ${previousStatus}] Unposted sales return ${salesReturn.returnNumber} cancelled.`,
      });
      return saved;
    });
  }

  /**
   * Returnable items calculation for an Invoice (Req #3, #10, #11)
   * Calculates Delivered Qty, Previously Returned Qty, and Maximum Returnable Qty per item.
   */
  async getReturnableItems(
    invoiceId: string,
    companyId: string,
    allowedDivisionIds?: DivisionAccess,
  ): Promise<any> {
    const invoice = await this.invoiceRepo.findOne({
      where: { id: invoiceId, companyId },
      relations: ['customer', 'salesOrder'],
    });
    if (!invoice) {
      throw new NotFoundException(`Sales invoice with ID '${invoiceId}' not found`);
    }

    // PROMPT #27 — this endpoint is reached by id (`/returns/invoice/:invoiceId/
    // returnable-items`), so it is a TEST E hole: without this assertion a
    // caller could pass another division's invoice UUID and read its delivered
    // quantities, prices and taxes. The invoice inherits its division from the
    // order it bills, exactly as `findOne` above does.
    assertDivisionInScope(invoice.salesOrder?.divisionId, allowedDivisionIds);

    // Find deliveries for this sales order
    let deliveries: SalesDelivery[] = [];
    if (invoice.salesOrderId) {
      deliveries = await this.deliveryRepo.find({
        where: { salesOrderId: invoice.salesOrderId, companyId },
        relations: ['lines', 'lines.item', 'lines.uom'],
      });
    }

    // Accumulate delivered quantities per item
    const deliveredMap = new Map<string, {
      itemId: string;
      itemCode: string;
      itemName: string;
      uomId: string;
      uomCode: string;
      deliveredQty: number;
      unitPrice: number;
      taxAmount: number;
      deliveryLineId?: string;
    }>();

    deliveries.forEach(del => {
      (del.lines || []).forEach(line => {
        if (!line.itemId) return;
        const existing = deliveredMap.get(line.itemId);
        const qty = Number(line.quantity) || 0;
        if (existing) {
          existing.deliveredQty += qty;
        } else {
          deliveredMap.set(line.itemId, {
            itemId: line.itemId,
            itemCode: line.item?.itemCode || 'ITEM',
            itemName: line.item?.name || 'Item',
            uomId: line.uomId || '',
            uomCode: line.uom?.code || line.uom?.name || 'PCS',
            deliveredQty: qty,
            unitPrice: Number(line.unitPrice) || 0,
            taxAmount: Number(line.taxAmount) || 0,
            deliveryLineId: line.id,
          });
        }
      });
    });

    // Fallback: If no deliveries recorded, query sales order items
    if (deliveredMap.size === 0 && invoice.salesOrderId) {
      const orderItems = await this.orderItemRepo.find({
        where: { salesOrderId: invoice.salesOrderId },
        relations: ['item', 'uom'],
      });
      orderItems.forEach(oi => {
        if (!oi.itemId) return;
        const qty = Number(oi.shippedQuantity) > 0 ? Number(oi.shippedQuantity) : Number(oi.quantity);
        deliveredMap.set(oi.itemId, {
          itemId: oi.itemId,
          itemCode: oi.item?.itemCode || 'ITEM',
          itemName: oi.item?.name || 'Item',
          uomId: oi.uomId || '',
          uomCode: oi.uom?.code || oi.uom?.name || 'PCS',
          deliveredQty: qty,
          unitPrice: Number(oi.unitPrice) || 0,
          taxAmount: 0,
        });
      });
    }

    // Find previously returned quantities across all active returns for this invoice
    const existingReturns = await this.repo.find({
      where: {
        salesInvoiceId: invoiceId,
        companyId,
        status: Not(In(['CANCELLED', 'REJECTED'])),
      },
      relations: ['lines'],
    });

    const previouslyReturnedMap = new Map<string, number>();
    existingReturns.forEach(ret => {
      (ret.lines || []).forEach(line => {
        if (!line.itemId) return;
        const cur = previouslyReturnedMap.get(line.itemId) || 0;
        previouslyReturnedMap.set(line.itemId, cur + Number(line.quantity));
      });
    });

    const items = Array.from(deliveredMap.values()).map(it => {
      const previouslyReturned = previouslyReturnedMap.get(it.itemId) || 0;
      const returnableQty = Math.max(0, it.deliveredQty - previouslyReturned);
      const netSoldQty = Math.max(0, it.deliveredQty - previouslyReturned);
      return {
        itemId: it.itemId,
        itemCode: it.itemCode,
        itemName: it.itemName,
        uomId: it.uomId,
        uomCode: it.uomCode,
        originalInvoiceQuantity: it.deliveredQty,
        deliveredQuantity: it.deliveredQty,
        previouslyReturnedQuantity: previouslyReturned,
        remainingReturnableQuantity: returnableQty,
        maximumReturnableQuantity: returnableQty,
        netSoldQuantity: netSoldQty,
        unitPrice: it.unitPrice,
        taxAmount: it.taxAmount,
        deliveryLineId: it.deliveryLineId,
      };
    });

    return {
      invoiceId: invoice.id,
      invoiceNo: invoice.invoiceNo,
      salesOrderId: invoice.salesOrderId,
      customerId: invoice.customerId,
      customerName: invoice.customer?.companyName || 'Customer',
      totalAmount: invoice.totalAmount,
      balance: invoice.balance,
      items,
    };
  }

  /**
   * Return Quantity Validation (Req #3, #10, #11)
   * Prevents returning more than delivered, or more than remaining returnable.
   */
  private async validateReturnQuantities(
    companyId: string,
    salesInvoiceId?: string,
    salesOrderId?: string,
    lines?: any[],
    excludeReturnId?: string,
  ): Promise<void> {
    if (!lines || lines.length === 0) return;

    if (salesInvoiceId) {
      const returnableData = await this.getReturnableItems(salesInvoiceId, companyId);
      const returnableMap = new Map<string, any>(returnableData.items.map((it: any) => [it.itemId, it]));

      for (const line of lines) {
        if (!line.itemId) {
          throw new BadRequestException('Item ID is required for each return line');
        }
        const returnQty = Number(line.quantity);
        if (returnQty <= 0 || isNaN(returnQty)) {
          throw new BadRequestException('Return quantity must be greater than zero');
        }

        const validItem = returnableMap.get(line.itemId);
        if (!validItem) {
          throw new BadRequestException(`Item is not part of original delivered invoice ${returnableData.invoiceNo}`);
        }

        if (validItem.deliveredQuantity <= 0) {
          throw new BadRequestException(`Cannot return item '${validItem.itemName}' against zero delivered quantity`);
        }

        // Adjust for current return if editing
        let allowedMax = validItem.maximumReturnableQuantity;
        if (excludeReturnId) {
          const oldLine = await this.lineRepo.findOne({
            where: { returnId: excludeReturnId, itemId: line.itemId },
          });
          if (oldLine) {
            allowedMax += Number(oldLine.quantity);
          }
        }

        if (returnQty > allowedMax) {
          throw new BadRequestException(
            `Return quantity (${returnQty}) exceeds maximum returnable quantity (${allowedMax}) for item '${validItem.itemName}' (Delivered: ${validItem.deliveredQuantity}, Previously returned: ${validItem.previouslyReturnedQuantity})`,
          );
        }
      }
    }
  }

  private async resolveMasterCustomerId(salesCustomerId: string, companyId: string): Promise<string> {
    const direct = await this.customerMasterRepo.findOne({ where: { id: salesCustomerId } });
    if (direct) return direct.id;

    const salesCust = await this.customerRepo.findOne({ where: { id: salesCustomerId } });
    if (!salesCust) return salesCustomerId;

    const byName = await this.customerMasterRepo.findOne({
      where: [
        { companyId, name: salesCust.companyName },
        { companyId, legalName: salesCust.companyName },
      ],
    });
    if (byName) return byName.id;

    const byCode = await this.customerMasterRepo.findOne({
      where: { companyId, customerCode: salesCust.customerCode },
    });
    if (byCode) return byCode.id;

    // Normalized-name fallback for abbreviation drift
    // (e.g. "Frontier Construction Co" vs "Frontier Construction Company")
    try {
      const masters = await this.customerMasterRepo.find({
        where: { companyId },
        select: ['id', 'name', 'legalName', 'customerCode'],
      });
      const salesKeys = customerNameMatchKeys(salesCust.companyName);
      const hit = salesKeys.length > 0
        ? masters.find((m) =>
            customerNameMatchKeys(m.name).some((k) => salesKeys.includes(k)) ||
            customerNameMatchKeys(m.legalName).some((k) => salesKeys.includes(k)),
          )
        : undefined;
      if (hit) return hit.id;
    } catch (err: any) {
      this.logger.warn(`Normalized master customer lookup failed for ${salesCust.customerCode}: ${err.message}`);
    }

    return salesCustomerId;
  }

  private async generateReturnNumber(companyId: string): Promise<string> {
    const rule = await loadDocumentNumberRule((this.repo as any).manager, companyId, 'salesReturn');
    const prefix = documentNumberStem(rule);
    const result = await this.repo
      .createQueryBuilder('sr')
      .select('MAX(CAST(SUBSTRING(sr.returnNumber FROM :numPattern) AS INT))', 'maxNum')
      .where('sr.companyId = :companyId', { companyId })
      .andWhere('sr.returnNumber LIKE :prefix', { prefix: `${prefix}%`, numPattern: documentNumberSqlPattern(prefix) })
      .getRawOne();
    const maxNum = Number(result?.maxNum || result?.maxnum || 0);
    return formatDocumentNumber(prefix, maxNum + 1, rule);
  }

  private async generateCreditNoteNumber(companyId: string, manager?: EntityManager): Promise<string> {
    const repo = manager ? manager.getRepository(SalesReturn) : this.repo;
    const rule = await loadDocumentNumberRule(manager ?? (this.repo as any).manager, companyId, 'creditNote');
    const prefix = documentNumberStem(rule);
    const result = await repo
      .createQueryBuilder('sr')
      .select('MAX(CAST(SUBSTRING(sr.creditNoteNumber FROM :numPattern) AS INT))', 'maxNum')
      .where('sr.companyId = :companyId', { companyId })
      .andWhere('sr.creditNoteNumber LIKE :prefix', { prefix: `${prefix}%`, numPattern: documentNumberSqlPattern(prefix) })
      .getRawOne();
    const maxNum = Number(result?.maxNum || result?.maxnum || 0);
    return formatDocumentNumber(prefix, maxNum + 1, rule);
  }
}
