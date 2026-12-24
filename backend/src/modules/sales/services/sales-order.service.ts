import { Injectable, NotFoundException, BadRequestException, ConflictException, Logger, Inject, forwardRef, OnModuleInit } from '@nestjs/common';
import {
  extractAuditActor,
  isAdministratorRequest,
  recordAdminOverrideAudit,
  describeLineChanges,
} from '../../../common/utils/admin-override.util';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import {
  SalesOrder,
  SalesOrderItem,
  SalesCustomer,
  SalesQuotation,
  SalesDelivery,
  SalesDeliveryLine,
  SalesInvoice,
} from '../entities';
import { ProductionOrder, ProductionDemandSource } from '../../production/entities';
import { ProductionOrderService } from '../../production/services/production-order.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { NotificationsService } from '../../notification/notifications.service';
import {
  applyDivisionScopeFilter,
  assertDivisionInScope,
  DivisionAccess,
} from '../../../common/division-scope.util';
import {
  buildOrderCommandOverview,
  OrderCommandOverviewResponse,
} from './sales-order-command.util';
import { CustomerCreditService } from './customer-credit.service';
import { CreditOverrideDto } from '../dto/customer-receipt.dto';
import { Optional, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { MIN_OVERRIDE_REASON_LENGTH, normalizeSoc } from './sales-delivery-packing-gate';
import {
  isDispatchedDnStatus,
  loadPostedReturnsByItem,
  recomputeSocFulfilment,
  socLineTaxRate,
} from './soc-fulfilment.util';
import { SocMonthActivity, SocMonthFilter, loadSocMonthActivity } from './soc-month-activity.util';
import { documentNumberSqlPattern, documentNumberStem, formatDocumentNumber, loadDocumentNumberRule } from '../../../common/utils/document-number.util';

const round4 = (n: number) => Math.round((Number(n) || 0) * 10000) / 10000;

/** Options for an audited Sales Order lifecycle action (cancel, close, reopen, revert, delete). */
export interface SocLifecycleOptions {
  reason?: string;
  /** Administrator: proceed although downstream documents exist, cascading what can be cascaded. */
  forceCascade?: boolean;
}

interface SocDependencies {
  dispatchedDns: Array<{ id: string; number: string; status: string }>;
  draftDns: Array<{ id: string; number: string }>;
  draftProductionOrders: Array<{ id: string; number: string }>;
  activeProductionOrders: Array<{ id: string; number: string; status: string }>;
  packingEntries: number;
  liveInvoices: string[];
}

@Injectable()
export class SalesOrderService implements OnModuleInit {
  private readonly logger = new Logger(SalesOrderService.name);

  constructor(
    @InjectRepository(SalesOrder)
    private readonly repo: Repository<SalesOrder>,
    @InjectRepository(SalesOrderItem)
    private readonly itemRepo: Repository<SalesOrderItem>,
    @InjectRepository(SalesCustomer)
    private readonly customerRepo: Repository<SalesCustomer>,
    @InjectRepository(SalesQuotation)
    private readonly quotationRepo: Repository<SalesQuotation>,
    @InjectRepository(SalesDelivery)
    private readonly deliveryRepo: Repository<SalesDelivery>,
    @InjectRepository(SalesDeliveryLine)
    private readonly deliveryLineRepo: Repository<SalesDeliveryLine>,
    @InjectRepository(SalesInvoice)
    private readonly invoiceRepo: Repository<SalesInvoice>,
    @InjectRepository(ProductionOrder)
    private readonly productionOrderRepo: Repository<ProductionOrder>,
    @Inject(forwardRef(() => ProductionOrderService))
    private readonly productionOrderService: ProductionOrderService,
    private readonly balanceService: InventoryBalanceService,
    private readonly notificationsService: NotificationsService,
    @Optional()
    private readonly customerCreditService?: CustomerCreditService,
  ) {}

  async onModuleInit() {
    try {
      await this.repo.manager.query(
        `ALTER TABLE erp_sales.sales_orders ADD COLUMN IF NOT EXISTS customer_po_date DATE`,
      );
    } catch (err: any) {
      this.logger.warn(`Unable to verify erp_sales.sales_orders.customer_po_date column: ${err?.message || err}`);
    }
  }

  /**
   * PROMPT #27 — a client-supplied `divisionId` on create must land inside the
   * caller's permitted divisions. Without this a restricted caller could create
   * an order attributed to a division they cannot read (and would then be
   * unable to see their own creation).
   */
  async create(dto: any, userId?: string, allowedDivisionIds?: DivisionAccess, req?: any): Promise<SalesOrder> {
    if (dto.divisionId) {
      assertDivisionInScope(dto.divisionId, allowedDivisionIds);
    }
    let customer = await this.customerRepo.findOne({
      where: { id: dto.customerId, companyId: dto.companyId },
    });
    if (!customer) {
      customer = await this.customerRepo.findOne({ where: { id: dto.customerId } });
    }
    if (!customer) {
      // Check public.customers and auto-replicate if present
      const pubCust = this.repo.manager?.query
        ? await this.repo.manager.query(
            'SELECT * FROM public.customers WHERE id = $1',
            [dto.customerId],
          )
        : null;
      if (pubCust && pubCust.length > 0) {
        const pc = pubCust[0];
        let codeToUse = pc.customer_code;
        const codeConflict = await this.customerRepo.findOne({
          where: { customerCode: codeToUse },
        });
        if (codeConflict && codeConflict.id !== pc.id) {
          // Sync the conflicting row's customer_code from public.customers if it changed there
          const otherPub = this.repo.manager?.query
            ? await this.repo.manager.query(
                'SELECT customer_code FROM public.customers WHERE id = $1',
                [codeConflict.id],
              )
            : null;
          if (
            otherPub &&
            otherPub.length > 0 &&
            otherPub[0].customer_code &&
            otherPub[0].customer_code !== codeToUse
          ) {
            codeConflict.customerCode = otherPub[0].customer_code;
            await this.customerRepo.save(codeConflict);
          } else {
            codeToUse = `${pc.customer_code}-${String(pc.id).slice(0, 4).toUpperCase()}`;
          }
        }
        customer = this.customerRepo.create({
          id: pc.id,
          companyId: pc.company_id || dto.companyId,
          customerCode: codeToUse,
          companyName: pc.name,
          contactPerson: pc.contact_person,
          email: pc.email,
          phone: pc.phone,
          divisionId: pc.division_id,
          status: pc.status || 'Active',
          isActive: pc.is_active !== false,
          currency: 'PKR',
        });
        await this.customerRepo.save(customer);
      }
    }
    if (!customer) {
      throw new BadRequestException('Customer not found for this company');
    }

    let orderNumber = dto.orderNumber ? String(dto.orderNumber).trim() : '';
    if (!orderNumber && dto.socNumber) {
      orderNumber = String(dto.socNumber).trim();
    }
    if (orderNumber) {
      if (!orderNumber.toUpperCase().startsWith('SOC-') && !orderNumber.toUpperCase().startsWith('SO-')) {
        orderNumber = `SOC-${orderNumber}`;
      }
      const existing = await this.repo.findOne({ where: { orderNumber }, withDeleted: true });
      if (existing) {
        throw new ConflictException(`Order / SOC Number '${orderNumber}' is already in use by another order.`);
      }
    } else {
      orderNumber = await this.generateOrderNumber(dto.companyId, 'SOC-');
    }

    const sanitizeDate = (val: any) => {
      if (!val) return null;
      const str = String(val).trim();
      return str !== '' ? str : null;
    };
    const sanitizeUuid = (val: any) => {
      if (!val) return null;
      const str = String(val).trim();
      return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(str) ? str : null;
    };
    const sanitizeText = (val: any) => {
      if (!val) return null;
      const str = String(val).trim();
      return str !== '' ? str : null;
    };

    const estimatedItemsTotal = (dto.items || []).reduce((sum: number, it: any) => {
      const qty = Number(it?.quantity || 0);
      const rate = Number(it?.unitPrice || 0);
      const disc = Number(it?.discountPercent || 0);
      const tax = Number(it?.taxAmount || 0);
      const lineTotal =
        it?.lineTotal !== undefined && it?.lineTotal !== null
          ? Number(it.lineTotal)
          : qty * rate * (1 - disc / 100) + tax;
      return sum + (Number.isFinite(lineTotal) ? lineTotal : 0);
    }, 0);
    const proposedOrderTotal =
      dto.totalAmount !== undefined && Number(dto.totalAmount) > 0
        ? Number(dto.totalAmount)
        : Math.round((estimatedItemsTotal + Number(dto.freightAmount || 0)) * 100) / 100;

    let notesWithAudit = sanitizeText(dto.notes);
    if (this.customerCreditService && dto.customerId && dto.companyId) {
      const { overrideAuditNote } = await this.customerCreditService.assertAllowedOrOverride({
        companyId: dto.companyId,
        customerId: dto.customerId,
        proposedAmount: proposedOrderTotal,
        documentLabel: `Sales Order ${orderNumber}`,
        creditOverride: dto.creditOverride,
        creditOverrideReason: dto.creditOverrideReason,
        userId,
        enforceCreditLimit: false,
        req,
        targetType: 'SALES_ORDER',
      });
      if (overrideAuditNote) {
        notesWithAudit = notesWithAudit ? `${notesWithAudit}\n${overrideAuditNote}` : overrideAuditNote;
      }
    }

    const order = this.repo.create({
      companyId: dto.companyId,
      customerId: dto.customerId,
      customerPo: sanitizeText(dto.customerPo),
      customerPoDate: sanitizeDate(dto.customerPoDate),
      quotationId: sanitizeUuid(dto.quotationId),
      orderNumber,
      orderDate: sanitizeDate(dto.orderDate) || new Date().toISOString().split('T')[0],
      deliveryDate: sanitizeDate(dto.deliveryDate),
      shipToAddress: sanitizeText(dto.shipToAddress),
      billToAddress: sanitizeText(dto.billToAddress),
      divisionId: sanitizeUuid(dto.divisionId),
      sectionId: sanitizeUuid(dto.sectionId),
      paymentTermId: sanitizeUuid(dto.paymentTermId),
      currency: dto.currency || 'PKR',
      subtotal: dto.subtotal !== undefined ? Number(dto.subtotal) : 0,
      discountAmount: dto.discountAmount !== undefined ? Number(dto.discountAmount) : 0,
      taxAmount: dto.taxAmount !== undefined ? Number(dto.taxAmount) : 0,
      freightAmount: dto.freightAmount !== undefined ? Number(dto.freightAmount) : 0,
      totalAmount: dto.totalAmount !== undefined ? Number(dto.totalAmount) : 0,
      notes: notesWithAudit,
      status: 'Draft',
      createdBy: userId || null,
      updatedBy: userId || null,
    });
    let saved: SalesOrder;
    try {
      saved = await this.repo.save(order);
    } catch (err: any) {
      if (err.code === '23505' || err.message?.includes('duplicate key') || err.message?.includes('sales_orders_order_number_key')) {
        throw new ConflictException(`Order / SOC Number '${order.orderNumber}' already exists. Please choose a different number.`);
      }
      throw err;
    }

    const validItems = (dto.items || []).filter(
      (it: any) => it && it.itemId && String(it.itemId).trim() !== '',
    );

    if (validItems.length > 0) {
      let subtotal = 0;
      let lineTaxTotal = 0;
      let lineNumber = 1;
      for (const itemDto of validItems) {
        let uomId = itemDto.uomId;
        if (!uomId) {
          const itm = await this.repo.manager.query('SELECT sales_uom_id, base_uom_id FROM items WHERE id = $1', [itemDto.itemId]);
          if (itm && itm[0]) {
            uomId = itm[0].sales_uom_id || itm[0].base_uom_id;
          }
        }

        const baseAmount =
          Number(itemDto.quantity || 0) *
          Number(itemDto.unitPrice || 0) *
          (1 - Number(itemDto.discountPercent || 0) / 100);
        const roundedBase = Math.round(baseAmount * 100) / 100;
        const itemTax = Math.round(Number(itemDto.taxAmount || 0) * 100) / 100;
        const lineTotal =
          itemDto.lineTotal !== undefined && itemDto.lineTotal !== null
            ? Math.round(Number(itemDto.lineTotal) * 100) / 100
            : Math.round((roundedBase + itemTax) * 100) / 100;
        const item = this.itemRepo.create({
          salesOrderId: saved.id,
          lineNumber: lineNumber++,
          itemId: itemDto.itemId,
          description: itemDto.description || null,
          quantity: itemDto.quantity,
          uomId: uomId || 'b932052f-141f-4d78-9baf-7025e5302442',
          unitPrice: itemDto.unitPrice,
          discountPercent: itemDto.discountPercent || 0,
          taxAmount: itemTax,
          lineTotal,
          deliveryDate: itemDto.deliveryDate || null,
        });
        await this.itemRepo.save(item);
        subtotal += roundedBase;
        lineTaxTotal += itemTax;
      }
      saved.subtotal = Math.round(subtotal * 100) / 100;
      if (lineTaxTotal > 0 || dto.taxAmount === undefined) {
        saved.taxAmount = Math.round(lineTaxTotal * 100) / 100;
      }
      saved.totalAmount =
        Math.round(
          (Number(saved.subtotal) -
            Number(saved.discountAmount || 0) +
            Number(saved.taxAmount || 0) +
            Number(saved.freightAmount || 0)) *
            100,
        ) / 100;
      await this.repo.save(saved);
    }

    await this.notificationsService.notifyActiveUsers({
      type: 'sales_order.created',
      title: 'New sales order created',
      message: `Order ${saved.orderNumber} for ${customer?.companyName || 'a customer'} was created`,
      entityType: 'sales_order',
      entityId: saved.id,
      actorAuthUserId: userId || null,
    });

    return this.findOne(saved.id);
  }

  async findAll(filter: any): Promise<{ data: SalesOrder[]; total: number }> {
    const page = Math.max(1, Number(filter.page) || 1);
    const limit = Math.max(1, Math.min(500, Number(filter.limit) || 50));
    const offset = (page - 1) * limit;
    const {
      companyId,
      customerId,
      status,
      search,
      divisionId,
      currency,
      dateFrom,
      dateTo,
      sortBy,
      sortField,
      sortOrder = 'DESC',
      allowedDivisionIds,
    } = filter;

    const rawSortBy = String(sortBy || sortField || 'orderNumber').trim();
    const dir: 'ASC' | 'DESC' = String(sortOrder || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    // Global multi-page server-side sorting via two-step SQL (ORDER BY across entire
    // filtered dataset BEFORE LIMIT/OFFSET, then hydrate full entities in exact ID order).
    if (typeof this.repo.manager?.query === 'function') {
      if (Array.isArray(allowedDivisionIds) && allowedDivisionIds.length === 0) {
        return { data: [], total: 0 };
      }

      const whereClauses: string[] = ['so.deleted_at IS NULL'];
      const params: any[] = [];
      const addParam = (val: any) => {
        params.push(val);
        return `$${params.length}`;
      };

      if (companyId) {
        whereClauses.push(`so.company_id = ${addParam(companyId)}`);
      }
      if (customerId) {
        whereClauses.push(`so.customer_id = ${addParam(customerId)}`);
      }
      if (divisionId) {
        whereClauses.push(`so.division_id = ${addParam(divisionId)}`);
      }
      if (Array.isArray(allowedDivisionIds)) {
        whereClauses.push(`so.division_id = ANY(${addParam(allowedDivisionIds)}::uuid[])`);
      }
      if (currency) {
        whereClauses.push(`UPPER(COALESCE(so.currency, 'PKR')) = UPPER(${addParam(String(currency).trim())})`);
      }
      if (status) {
        const statusTrimmed = String(status).trim();
        if (statusTrimmed && statusTrimmed.toLowerCase() !== 'all' && statusTrimmed.toLowerCase() !== 'all statuses') {
          const parts = statusTrimmed
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean);
          if (parts.length === 1) {
            whereClauses.push(`LOWER(COALESCE(so.status, '')) = ${addParam(parts[0])}`);
          } else if (parts.length > 1) {
            whereClauses.push(`LOWER(COALESCE(so.status, '')) = ANY(${addParam(parts)}::text[])`);
          }
        }
      }
      if (dateFrom && String(dateFrom).trim()) {
        whereClauses.push(`so.order_date >= ${addParam(String(dateFrom).trim())}::date`);
      }
      if (dateTo && String(dateTo).trim()) {
        whereClauses.push(`so.order_date <= ${addParam(String(dateTo).trim())}::date`);
      }
      if (search && String(search).trim()) {
        const p = addParam(`%${String(search).trim()}%`);
        whereClauses.push(
          `(so.order_number ILIKE ${p} OR customer.company_name ILIKE ${p} OR customer.customer_code ILIKE ${p} OR so.customer_po ILIKE ${p})`,
        );
      }

      const whereSql = whereClauses.join(' AND ');
      const baseFromSql = `
        FROM erp_sales.sales_orders so
        LEFT JOIN erp_sales.customers customer ON customer.id = so.customer_id
        LEFT JOIN public.divisions division ON division.id = so.division_id
        WHERE ${whereSql}
      `;

      // Natural numeric ordering for SOC/order numbers (year then trailing numeric sequence)
      const naturalOrderNumExpr = `
        COALESCE(NULLIF(SUBSTRING(so.order_number FROM '^[A-Za-z-]+([0-9]{4})-'), ''), '0')::int ${dir},
        COALESCE(NULLIF(SUBSTRING(so.order_number FROM '([0-9]+)$'), ''), '0')::bigint ${dir},
        so.order_number ${dir}
      `;

      let orderBySql: string;
      switch (rawSortBy) {
        case 'orderDate':
          orderBySql = `so.order_date ${dir} NULLS LAST, ${naturalOrderNumExpr}, so.created_at ${dir}`;
          break;
        case 'orderNumber':
          orderBySql = `${naturalOrderNumExpr}, so.order_date ${dir} NULLS LAST, so.created_at ${dir}`;
          break;
        case 'division':
          orderBySql = `LOWER(COALESCE(division.name, '')) ${dir}, LOWER(COALESCE(division.division_code, '')) ${dir}, ${naturalOrderNumExpr}`;
          break;
        case 'customer':
          orderBySql = `LOWER(COALESCE(customer.company_name, '')) ${dir}, LOWER(COALESCE(customer.customer_code, '')) ${dir}, ${naturalOrderNumExpr}`;
          break;
        case 'totalQty':
          orderBySql = `COALESCE((SELECT SUM(soi.quantity) FROM erp_sales.sales_order_items soi WHERE soi.sales_order_id = so.id), 0) ${dir}, ${naturalOrderNumExpr}`;
          break;
        case 'totalAmount':
          orderBySql = `COALESCE(so.total_amount, 0) ${dir}, ${naturalOrderNumExpr}`;
          break;
        case 'status':
          orderBySql = `LOWER(COALESCE(so.status, '')) ${dir}, so.order_date ${dir} NULLS LAST, ${naturalOrderNumExpr}`;
          break;
        case 'createdAt':
          orderBySql = `so.created_at ${dir}, ${naturalOrderNumExpr}`;
          break;
        default:
          orderBySql = `${naturalOrderNumExpr}, so.order_date ${dir} NULLS LAST, so.created_at ${dir}`;
          break;
      }

      const countRows = await this.repo.manager.query(
        `SELECT COUNT(so.id)::int AS total ${baseFromSql}`,
        params,
      );
      const total = Number(countRows?.[0]?.total || 0);
      if (total === 0) {
        return { data: [], total: 0 };
      }

      const pageParams = [...params, limit, offset];
      const limitPlaceholder = `$${params.length + 1}`;
      const offsetPlaceholder = `$${params.length + 2}`;
      const idRows: Array<{ id: string }> = await this.repo.manager.query(
        `SELECT so.id ${baseFromSql} ORDER BY ${orderBySql} LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        pageParams,
      );

      const pageIds = idRows.map((r) => r.id).filter(Boolean);
      if (pageIds.length === 0) {
        return { data: [], total };
      }

      const hydrated = await this.repo.find({
        where: { id: In(pageIds) },
        relations: ['customer', 'division', 'section', 'items', 'items.item', 'items.uom'],
      });
      const byId = new Map(hydrated.map((row) => [row.id, row]));
      const orderedData = pageIds
        .map((id) => byId.get(id))
        .filter((row): row is SalesOrder => Boolean(row));

      return { data: orderedData, total };
    }

    // Fallback query builder path for mocked repository unit tests
    const qb = this.repo.createQueryBuilder('so')
      .leftJoinAndSelect('so.customer', 'customer')
      .leftJoinAndSelect('so.division', 'division')
      .leftJoinAndSelect('so.section', 'section')
      .leftJoinAndSelect('so.items', 'items')
      .leftJoinAndSelect('items.item', 'item')
      .leftJoinAndSelect('items.uom', 'uom');
    let hasWhere = false;
    if (companyId) { qb.where('so.companyId = :companyId', { companyId }); hasWhere = true; }
    if (customerId) { qb[hasWhere ? 'andWhere' : 'where']('so.customerId = :customerId', { customerId }); hasWhere = true; }
    if (status && status.toLowerCase() !== 'all') { qb[hasWhere ? 'andWhere' : 'where']('so.status = :status', { status }); hasWhere = true; }
    if (divisionId) { qb[hasWhere ? 'andWhere' : 'where']('so.divisionId = :divisionId', { divisionId }); hasWhere = true; }
    if (search) { qb[hasWhere ? 'andWhere' : 'where']('(so.orderNumber ILIKE :search OR customer.companyName ILIKE :search OR so.customerPo ILIKE :search)', { search: `%${search}%` }); hasWhere = true; }
    applyDivisionScopeFilter(qb as any, 'so.divisionId', allowedDivisionIds);
    const validSortFields = ['createdAt', 'orderNumber', 'orderDate', 'status', 'totalAmount'];
    const field = validSortFields.includes(rawSortBy) ? rawSortBy : 'orderNumber';
    qb.orderBy(`so.${field}`, dir);
    qb.skip(offset).take(limit);
    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  async getCustomers(companyId?: string, divisionId?: string): Promise<SalesCustomer[]> {
    const qb = this.customerRepo.createQueryBuilder('c');
    if (companyId) {
      qb.andWhere('c.companyId = :companyId', { companyId });
    }
    if (divisionId) {
      qb.andWhere('c.divisionId = :divisionId', { divisionId });
    }
    const list = await qb.getMany();
    const getSeq = (code?: string | null) => {
      const raw = String(code || '').trim().toUpperCase();
      const m = raw.match(/([0-9]+)$/);
      const num = m ? parseInt(m[1], 10) : 999999;
      return raw.startsWith('DEMO-') ? 900000 + num : num;
    };
    list.sort((a, b) => {
      const diff = getSeq(a.customerCode) - getSeq(b.customerCode);
      if (diff !== 0) return diff;
      return String(a.customerCode || '').localeCompare(String(b.customerCode || ''));
    });
    return list;
  }

  async getNextOrderNumber(companyId: string, prefixType: string = 'SOC-'): Promise<string> {
    return this.generateOrderNumber(companyId, prefixType);
  }

  private normalizeSocKey(raw?: string | null): string {
    const cleaned = String(raw || '').trim().toUpperCase();
    if (!cleaned) return '';
    const match = cleaned.match(/^([A-Z]+)-(\d{4})-0*(\d+)$/);
    if (match) {
      return `${match[1]}-${match[2]}-${match[3]}`;
    }
    return cleaned;
  }

  private extractLineSocTag(description?: string | null): string | null {
    const match = String(description || '').match(/\[\s*SOC\s*:\s*([^\]]+)\]/i);
    return match && match[1] ? match[1].trim() : null;
  }

  private async resolveOrderDeliveriesAndFulfillment(order: SalesOrder): Promise<{
    linkedDeliveries: SalesDelivery[];
    confirmedDeliveryCount: number;
    deliveredByOrderItemId: Map<string, number>;
    totalConfirmedDeliveredQty: number;
  }> {
    const byId = new Map<string, SalesDelivery>();

    try {
      const direct = await this.deliveryRepo.find({
        where: {
          salesOrderId: order.id,
          ...(order.companyId ? { companyId: order.companyId } : {}),
        },
        relations: ['lines'],
        order: { createdAt: 'DESC' },
      });
      for (const dn of direct || []) {
        if (dn?.id) byId.set(dn.id, dn);
      }
    } catch {
      // Ignore lookup failure and fall back cleanly
    }

    const targetSocKey = this.normalizeSocKey(order.orderNumber);
    const numericSuffixMatch = String(order.orderNumber || '').trim().match(/0*(\d+)$/);
    const numericSuffix = numericSuffixMatch ? numericSuffixMatch[1] : '';

    if (targetSocKey && numericSuffix && this.repo.manager?.query) {
      try {
        const params: any[] = [order.id, `%${numericSuffix}%`];
        let companyClause = '';
        if (order.companyId) {
          params.push(order.companyId);
          companyClause = ` AND sd.company_id = $${params.length}`;
        }
        const extraRows = await this.repo.manager.query(
          `SELECT DISTINCT sd.id
             FROM erp_sales.sales_deliveries sd
             INNER JOIN erp_sales.sales_delivery_lines sdl ON sdl.delivery_id = sd.id
            WHERE sd.deleted_at IS NULL
              AND sd.sales_order_id IS DISTINCT FROM $1
              AND sdl.description ILIKE '%SOC:%'
              AND sdl.description ILIKE $2${companyClause}`,
          params,
        );
        const extraIds = (extraRows || [])
          .map((r: any) => r?.id)
          .filter((id: string) => id && !byId.has(id));
        if (extraIds.length > 0) {
          const extraDeliveries = await this.deliveryRepo.find({
            where: { id: In(extraIds) },
            relations: ['lines'],
          });
          for (const dn of extraDeliveries || []) {
            if (!dn?.id) continue;
            const hasMatchingSocLine = (dn.lines || []).some((line: any) => {
              const tagged = this.extractLineSocTag(line?.description);
              return tagged ? this.normalizeSocKey(tagged) === targetSocKey : false;
            });
            if (hasMatchingSocLine) {
              byId.set(dn.id, dn);
            }
          }
        }
      } catch {
        // Ignore raw multi-SOC lookup failure in unit-test or degraded environments
      }
    }

    const linkedDeliveries = Array.from(byId.values()).sort((a, b) => {
      const aTime = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bTime = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
      return bTime - aTime;
    });

    const confirmedStatuses = new Set(['CONFIRMED', 'SHIPPED', 'DELIVERED', 'DISPATCHED']);
    const deliveredByOrderItemId = new Map<string, number>();
    for (const item of order.items || []) {
      deliveredByOrderItemId.set(item.id, 0);
    }

    let confirmedDeliveryCount = 0;
    let totalConfirmedDeliveredQty = 0;

    for (const dn of linkedDeliveries) {
      const dnStatus = String(dn?.status || '').trim().toUpperCase();
      if (!confirmedStatuses.has(dnStatus)) continue;

      let dnContributedToOrder = false;
      for (const line of dn.lines || []) {
        const lineQty = Number(line?.quantity || 0);
        if (lineQty <= 0) continue;

        const taggedSoc = this.extractLineSocTag(line?.description);
        const belongsToThisOrder = taggedSoc
          ? Boolean(targetSocKey && this.normalizeSocKey(taggedSoc) === targetSocKey)
          : dn.salesOrderId === order.id;

        if (!belongsToThisOrder) continue;
        dnContributedToOrder = true;
        totalConfirmedDeliveredQty += lineQty;

        const matchingItems = (order.items || []).filter((it) => it.itemId === line.itemId);
        if (matchingItems.length === 0) continue;

        let remainingToAllocate = lineQty;
        for (let idx = 0; idx < matchingItems.length; idx++) {
          const targetItem = matchingItems[idx];
          const current = deliveredByOrderItemId.get(targetItem.id) || 0;
          const ordered = Number(targetItem.quantity || 0);
          if (idx === matchingItems.length - 1) {
            deliveredByOrderItemId.set(targetItem.id, Math.round((current + remainingToAllocate) * 10000) / 10000);
            remainingToAllocate = 0;
          } else {
            const room = Math.max(0, ordered - current);
            const alloc = Math.min(room, remainingToAllocate);
            deliveredByOrderItemId.set(targetItem.id, Math.round((current + alloc) * 10000) / 10000);
            remainingToAllocate -= alloc;
          }
          if (remainingToAllocate <= 0) break;
        }
      }

      if (dnContributedToOrder || (dn.salesOrderId === order.id && (!dn.lines || dn.lines.length === 0))) {
        confirmedDeliveryCount += 1;
      }
    }

    // H5: posted Sales Returns give quantity back to the SOC. Deduct them per
    // item, from the last matching order line backwards (the reverse of the
    // line-order allocation above).
    if (typeof (this.repo.manager as any)?.query === 'function' && order.companyId) {
      try {
        const returned = await loadPostedReturnsByItem(this.repo.manager, {
          id: order.id,
          company_id: order.companyId,
          order_number: order.orderNumber,
        });
        for (const [itemId, qtyBack] of Array.from(returned.entries())) {
          let left = qtyBack;
          totalConfirmedDeliveredQty = Math.max(0, totalConfirmedDeliveredQty - qtyBack);
          const matching = (order.items || []).filter((it) => it.itemId === itemId).reverse();
          for (const it of matching) {
            if (left <= 0) break;
            const cur = deliveredByOrderItemId.get(it.id) || 0;
            const take = Math.min(cur, left);
            deliveredByOrderItemId.set(it.id, Math.round((cur - take) * 10000) / 10000);
            left -= take;
          }
        }
      } catch {
        // Returns lookup unavailable (unit tests / degraded): keep gross dispatched figures.
      }
    }

    return {
      linkedDeliveries,
      confirmedDeliveryCount,
      deliveredByOrderItemId,
      totalConfirmedDeliveredQty: Math.round(totalConfirmedDeliveredQty * 10000) / 10000,
    };
  }

  async findOne(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<any> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      throw new BadRequestException(`Invalid ID format: ${id}`);
    }
    const where: any = { id };
    if (companyId) where.companyId = companyId;
    const order = await this.repo.findOne({
      where,
      relations: ['customer', 'division', 'section', 'items', 'items.item', 'items.uom'],
    });
    if (!order) throw new NotFoundException(`Sales order with ID '${id}' not found`);

    // PROMPT #27 — by-id reads and every by-id mutation below funnel through
    // this method, so asserting here closes TEST E (guessing another
    // division's order UUID) for all of them at once. Runs AFTER the
    // not-found check so a caller cannot use 403-vs-404 to probe for the
    // existence of records in divisions they cannot read.
    assertDivisionInScope(order.divisionId, allowedDivisionIds);

    let relatedQuotation = null;
    if (order.quotationId) {
      try {
        relatedQuotation = await this.quotationRepo.findOne({
          where: { id: order.quotationId, companyId: order.companyId },
          select: ['id', 'quotationNumber', 'quotationDate', 'status', 'totalAmount'],
        });
      } catch {
        relatedQuotation = null;
      }
    }

    const {
      linkedDeliveries,
      deliveredByOrderItemId,
    } = await this.resolveOrderDeliveriesAndFulfillment(order);

    let linkedInvoices: any[] = [];
    try {
      linkedInvoices = (await this.invoiceRepo.find({
        where: { salesOrderId: order.id, companyId: order.companyId },
        order: { createdAt: 'DESC' },
      })) || [];
    } catch {
      linkedInvoices = [];
    }

    let linkedProductionOrders: any[] = [];
    try {
      const orderItemIds = (order.items || []).map((it) => it.id);
      const productIds = (order.items || []).map((it) => it.itemId).filter(Boolean) as string[];
      if (orderItemIds.length > 0 || productIds.length > 0) {
        linkedProductionOrders = (await this.productionOrderRepo.find({
          where: [
            ...(orderItemIds.length > 0 ? [{ salesOrderItemId: In(orderItemIds), companyId: order.companyId }] : []),
            ...(productIds.length > 0 ? [{ productId: In(productIds), demandSource: ProductionDemandSource.CUSTOMER_ORDER, companyId: order.companyId }] : []),
          ],
          select: ['id', 'orderNumber', 'productId', 'salesOrderItemId', 'plannedQuantity', 'completedQuantity', 'scrappedQuantity', 'status', 'dueDate', 'createdAt'],
          order: { createdAt: 'DESC' },
        })) || [];
      }
    } catch {
      linkedProductionOrders = [];
    }

    const isOrderDelivered = String(order.status).trim().toLowerCase() === 'delivered' || String(order.status).trim().toLowerCase() === 'closed';

    // Compute item fulfillment breakdown
    const itemFulfillment = await Promise.all(
      (order.items || []).map(async (item) => {
        const ordered = Number(item.quantity) || 0;
        const isItemDelivered = isOrderDelivered || String(item.status).trim().toLowerCase() === 'delivered';

        // Produced from matching production orders
        const matchingPOs = linkedProductionOrders.filter(
          (po) => po.salesOrderItemId === item.id || (po.productId === item.itemId && !po.salesOrderItemId),
        );
        let produced = matchingPOs.reduce((acc, po) => acc + Number(po.completedQuantity || 0), 0);

        // Delivered strictly from confirmed deliveries for this SOC or item shippedQuantity
        let delivered = deliveredByOrderItemId.get(item.id) || 0;
        delivered = Math.max(delivered, Number(item.shippedQuantity) || 0);

        // Real FG stock available
        let availableStock = 0;
        if (item.itemId) {
          try {
            availableStock = await this.balanceService.getAvailableStock(order.companyId, item.itemId);
          } catch {
            availableStock = 0;
          }
        }

        let remainingDelivery = Math.max(0, ordered - delivered);

        // THE ULTIMATE RULE:
        // If Order Status = Delivered (or item is marked Delivered), DELIVERED must equal ORDERED,
        // PRODUCED must at least equal ORDERED, and REMAINING must automatically reduce to 0.
        if (isItemDelivered) {
          delivered = ordered;
          produced = Math.max(produced, ordered);
          availableStock = 0;
          remainingDelivery = 0;
        }

        // Attach fulfillment values directly to the item row so parent and children detail rows match with zero discrepancy
        (item as any).producedQuantity = produced;
        (item as any).deliveredQuantity = delivered;
        (item as any).availableStock = Math.max(0, availableStock);
        (item as any).remainingDeliveryQuantity = remainingDelivery;

        return {
          orderItemId: item.id,
          itemId: item.itemId,
          itemCode: item.item?.itemCode,
          itemName: item.item?.name,
          uomCode: item.uom?.code,
          orderedQuantity: ordered,
          producedQuantity: produced,
          deliveredQuantity: delivered,
          availableStock: Math.max(0, availableStock),
          remainingDeliveryQuantity: remainingDelivery,
        };
      }),
    );

    return Object.assign(order, {
      relatedQuotation,
      linkedProductionOrders,
      linkedDeliveries,
      linkedInvoices,
      itemFulfillment,
    });
  }

  async update(
    id: string, dto: any, userId?: string, companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    req?: any,
  ): Promise<SalesOrder> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    const statusUpper = String(order.status || 'Draft').toUpperCase();
    const isDraft = statusUpper === 'DRAFT';
    const isAdmin = req ? await isAdministratorRequest(req, this.repo.manager) : false;

    if (!isDraft) {
      if (!isAdmin) {
        throw new BadRequestException('Can only update orders in Draft status');
      }
      if (statusUpper === 'CANCELLED') {
        throw new BadRequestException('Cancelled orders cannot be edited.');
      }
      // H7: an Administrator override edit needs a recorded reason.
      if (String(dto?.adminOverrideReason || '').trim().length < MIN_OVERRIDE_REASON_LENGTH) {
        throw new BadRequestException(
          `A reason of at least ${MIN_OVERRIDE_REASON_LENGTH} characters is required to edit a ${order.status} sales order.`,
        );
      }
    }
    const adminOverrideReason = String(dto?.adminOverrideReason || '').trim();
    if (dto && 'adminOverrideReason' in dto) delete dto.adminOverrideReason;

    // PROMPT #27 — a client-supplied `divisionId` in the body must not be able
    // to MOVE an order into (or out of) a division the caller does not hold.
    // The guard validates the body's value up front; this asserts it again at
    // the point of write so the rule holds for any future caller of the service.
    if (dto.divisionId) {
      assertDivisionInScope(dto.divisionId, allowedDivisionIds);
    }

    const newOrderNumber = dto.orderNumber || dto.socNumber;
    if (newOrderNumber && typeof newOrderNumber === 'string' && newOrderNumber.trim()) {
      const trimmed = newOrderNumber.trim();
      const formatted = trimmed.toUpperCase().startsWith('SOC-') ? trimmed : `SOC-${trimmed}`;
      if (formatted !== order.orderNumber) {
        const existing = await this.repo.findOne({ where: { orderNumber: formatted }, withDeleted: true });
        if (existing && existing.id !== order.id) {
          throw new ConflictException(`Order / SOC Number '${formatted}' is already in use by another order.`);
        }
        order.orderNumber = formatted;
      }
    }

    const sanitizeDate = (val: any) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const str = String(val).trim();
      return str !== '' ? str : null;
    };
    const sanitizeUuid = (val: any) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const str = String(val).trim();
      return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(str) ? str : null;
    };
    const sanitizeText = (val: any) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const str = String(val).trim();
      return str !== '' ? str : null;
    };

    Object.assign(order, {
      customerId: dto.customerId !== undefined ? sanitizeUuid(dto.customerId) : order.customerId,
      quotationId: dto.quotationId !== undefined ? sanitizeUuid(dto.quotationId) : order.quotationId,
      customerPo: dto.customerPo !== undefined ? sanitizeText(dto.customerPo) : order.customerPo,
      customerPoDate: dto.customerPoDate !== undefined ? sanitizeDate(dto.customerPoDate) : order.customerPoDate,
      orderDate: dto.orderDate !== undefined ? (sanitizeDate(dto.orderDate) ?? order.orderDate) : order.orderDate,
      deliveryDate: dto.deliveryDate !== undefined ? sanitizeDate(dto.deliveryDate) : order.deliveryDate,
      shipToAddress: dto.shipToAddress !== undefined ? sanitizeText(dto.shipToAddress) : order.shipToAddress,
      billToAddress: dto.billToAddress !== undefined ? sanitizeText(dto.billToAddress) : order.billToAddress,
      divisionId: dto.divisionId !== undefined ? sanitizeUuid(dto.divisionId) : order.divisionId,
      sectionId: dto.sectionId !== undefined ? sanitizeUuid(dto.sectionId) : order.sectionId,
      currency: dto.currency ?? order.currency,
      subtotal: dto.subtotal !== undefined ? Number(dto.subtotal) : order.subtotal,
      discountAmount: dto.discountAmount !== undefined ? Number(dto.discountAmount) : order.discountAmount,
      taxAmount: dto.taxAmount !== undefined ? Number(dto.taxAmount) : order.taxAmount,
      freightAmount: dto.freightAmount !== undefined ? Number(dto.freightAmount) : order.freightAmount,
      totalAmount: dto.totalAmount !== undefined ? Number(dto.totalAmount) : order.totalAmount,
      notes: dto.notes !== undefined ? sanitizeText(dto.notes) : order.notes,
      updatedBy: userId || null,
    });

    let lineChangeSummary = '';
    if (dto.items !== undefined) {
      const validItems = (dto.items || []).filter(
        (it: any) => it && it.itemId && String(it.itemId).trim() !== '',
      );

      // Existing line rows: their ids are reused for the replacement rows so
      // production orders / batch costing that reference
      // `sales_order_item_id` keep pointing at the right line.
      const existingItems = (await this.itemRepo.find({ where: { salesOrderId: order.id } })) || [];
      const unusedExistingIds = new Map<string, string[]>();
      const existingIdSet = new Set<string>();
      for (const ex of existingItems) {
        if (!ex?.id) continue;
        existingIdSet.add(ex.id);
        if (!ex.itemId) continue;
        const list = unusedExistingIds.get(ex.itemId) || [];
        list.push(ex.id);
        unusedExistingIds.set(ex.itemId, list);
      }
      const claimedIds = new Set<string>();
      const claimLineId = (itemDto: any): string | undefined => {
        const requested = typeof itemDto?.id === 'string' ? itemDto.id : undefined;
        if (requested && existingIdSet.has(requested) && !claimedIds.has(requested)) {
          claimedIds.add(requested);
          return requested;
        }
        const pool = unusedExistingIds.get(itemDto.itemId) || [];
        while (pool.length > 0) {
          const candidate = pool.shift()!;
          if (!claimedIds.has(candidate)) {
            claimedIds.add(candidate);
            return candidate;
          }
        }
        return undefined;
      };

      // For Admin Override Edit on non-draft orders, preserve & validate shipped quantities
      const shippedByItemId = new Map<string, number>();
      if (!isDraft) {
        for (const ex of existingItems) {
          if (!ex.itemId) continue;
          const prev = shippedByItemId.get(ex.itemId) || 0;
          shippedByItemId.set(ex.itemId, prev + Number(ex.shippedQuantity || 0));
        }
        // Reconcile actual dispatched quantities from this SOC's dispatched
        // delivery notes (SOC numbers normalised: SOC-2026-5810 === SOC-2026-05810).
        try {
          const { deliveredByOrderItemId } = await this.resolveOrderDeliveriesAndFulfillment(order);
          const byItem = new Map<string, number>();
          for (const ex of existingItems) {
            if (!ex?.id || !ex.itemId) continue;
            byItem.set(ex.itemId, (byItem.get(ex.itemId) || 0) + (deliveredByOrderItemId.get(ex.id) || 0));
          }
          for (const [dItemId, dQty] of byItem.entries()) {
            if (dQty > (shippedByItemId.get(dItemId) || 0)) shippedByItemId.set(dItemId, dQty);
          }
        } catch {
          // Fallback to existing item shippedQuantity if the lookup is unavailable in unit tests
        }

        const newQtyByItemId = new Map<string, number>();
        for (const it of validItems) {
          newQtyByItemId.set(it.itemId, (newQtyByItemId.get(it.itemId) || 0) + Number(it.quantity || 0));
        }
        for (const [exItemId, shippedQty] of shippedByItemId.entries()) {
          if (shippedQty <= 0) continue;
          const nextQty = newQtyByItemId.get(exItemId) || 0;
          if (nextQty <= 0) {
            throw new BadRequestException(
              `Cannot remove item that already has dispatched quantity (${shippedQty}).`,
            );
          }
          if (nextQty < shippedQty - 0.001) {
            throw new BadRequestException(
              `Cannot reduce item quantity (${nextQty}) below already dispatched quantity (${shippedQty}).`,
            );
          }
        }
      }

      if (!isDraft) {
        lineChangeSummary = await describeLineChanges(
          this.repo.manager,
          existingItems.map((ex) => ({ itemId: ex.itemId, quantity: ex.quantity })),
          validItems.map((it: any) => ({ itemId: it.itemId, quantity: it.quantity })),
        );
      }

      await this.itemRepo.delete({ salesOrderId: order.id });
      if (validItems.length > 0) {
        let subtotal = 0;
        let lineTaxTotal = 0;
        let lineNumber = 1;
        const remainingShippedToAssign = new Map(shippedByItemId);
        const fulfillmentLines: Array<{ qty: number; shipped: number }> = [];
        for (const itemDto of validItems) {
          let uomId = itemDto.uomId;
          if (!uomId) {
            const itm = await this.repo.manager.query('SELECT sales_uom_id, base_uom_id FROM items WHERE id = $1', [itemDto.itemId]);
            if (itm && itm[0]) {
              uomId = itm[0].sales_uom_id || itm[0].base_uom_id;
            }
          }

          const baseAmount =
            Number(itemDto.quantity || 0) *
            Number(itemDto.unitPrice || 0) *
            (1 - Number(itemDto.discountPercent || 0) / 100);
          const roundedBase = Math.round(baseAmount * 100) / 100;
          const itemTax = Math.round(Number(itemDto.taxAmount || 0) * 100) / 100;
          const lineTotal =
            itemDto.lineTotal !== undefined && itemDto.lineTotal !== null
              ? Math.round(Number(itemDto.lineTotal) * 100) / 100
              : Math.round((roundedBase + itemTax) * 100) / 100;
          const availShipped = remainingShippedToAssign.get(itemDto.itemId) || 0;
          const assignedShipped = Math.min(Number(itemDto.quantity || 0), availShipped);
          remainingShippedToAssign.set(itemDto.itemId, Math.max(0, availShipped - assignedShipped));
          const reusedId = claimLineId(itemDto);
          const item = this.itemRepo.create({
            ...(reusedId ? { id: reusedId } : {}),
            salesOrderId: order.id,
            lineNumber: lineNumber++,
            itemId: itemDto.itemId,
            description: itemDto.description || null,
            quantity: itemDto.quantity,
            shippedQuantity: assignedShipped,
            ...(assignedShipped > 0 && assignedShipped >= Number(itemDto.quantity || 0) - 0.001
              ? { status: 'Delivered' }
              : {}),
            uomId: uomId || 'b932052f-141f-4d78-9baf-7025e5302442',
            unitPrice: itemDto.unitPrice,
            discountPercent: itemDto.discountPercent || 0,
            taxAmount: itemTax,
            lineTotal,
            deliveryDate: sanitizeDate(itemDto.deliveryDate) || null,
          });
          await this.itemRepo.save(item);
          subtotal += roundedBase;
          lineTaxTotal += itemTax;
          fulfillmentLines.push({ qty: Number(itemDto.quantity || 0), shipped: assignedShipped });
        }
        // Admin Override: re-derive the fulfillment status from the new
        // ordered vs shipped balances (e.g. a quantity cut down to what was
        // already shipped completes the order).
        if (!isDraft && ['PROCESSING', 'DELIVERED', 'SHIPPED', 'PARTIALLY_DELIVERED'].includes(statusUpper)) {
          const anyShipped = fulfillmentLines.some((l) => l.shipped > 0);
          const allShipped =
            fulfillmentLines.length > 0 && fulfillmentLines.every((l) => l.shipped >= l.qty - 0.001);
          if (allShipped) order.status = 'Delivered';
          else if (anyShipped || statusUpper === 'DELIVERED') order.status = 'Processing';
        }
        order.subtotal = Math.round(subtotal * 100) / 100;
        if (lineTaxTotal > 0 || dto.taxAmount === undefined) {
          order.taxAmount = Math.round(lineTaxTotal * 100) / 100;
        }
        order.totalAmount =
          Math.round(
            (Number(order.subtotal) -
              Number(order.discountAmount || 0) +
              Number(order.taxAmount || 0) +
              Number(order.freightAmount || 0)) *
              100,
          ) / 100;
      }
    }

    // Detach relations and computed helper fields so TypeORM does not attempt cascade updates on child rows
    delete (order as any).items;
    delete (order as any).customer;
    delete (order as any).division;
    delete (order as any).section;
    delete (order as any).quotation;
    delete (order as any).creator;
    delete (order as any).updater;
    delete (order as any).relatedQuotation;
    delete (order as any).linkedProductionOrders;
    delete (order as any).linkedDeliveries;
    delete (order as any).linkedInvoices;
    delete (order as any).itemFulfillment;

    try {
      await this.repo.save(order);
    } catch (err: any) {
      if (err.code === '23505' || err.message?.includes('duplicate key') || err.message?.includes('sales_orders_order_number_key')) {
        throw new ConflictException(`Order / SOC Number '${order.orderNumber}' already exists. Please choose a different number.`);
      }
      throw err;
    }

    if (!isDraft && isAdmin) {
      await recordAdminOverrideAudit(this.repo.manager, {
        actor: extractAuditActor(req),
        targetType: 'SALES_ORDER',
        targetId: order.id,
        targetName: order.orderNumber,
        previousStatus: String(statusUpper),
        details: `Admin override edited sales order ${order.orderNumber} (Total: ${order.totalAmount}, Items: ${Array.isArray(dto.items) ? dto.items.length : 'unchanged'}). Reason: ${adminOverrideReason}.${lineChangeSummary ? ` ${lineChangeSummary}` : ''}`,
      });
    }

    return this.findOne(order.id, companyId, allowedDivisionIds);
  }

  /**
   * PROMPT #27 — `allowedDivisionIds` is threaded through the by-id methods
   * below purely so each forwards it to {@link findOne}, which owns the single
   * division assertion. Every handler is a thin status-transition wrapper, so
   * asserting once in `findOne` covers all of them without duplicating logic.
   */
  async confirm(
    id: string,
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    overrideOptions?: CreditOverrideDto,
    req?: any,
  ): Promise<SalesOrder> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    if (order.status !== 'Draft') throw new BadRequestException('Can only confirm orders in Draft status');

    if (this.customerCreditService) {
      const { overrideAuditNote } = await this.customerCreditService.assertAllowedOrOverride({
        companyId: order.companyId,
        customerId: order.customerId,
        proposedAmount: Number(order.totalAmount) || 0,
        documentLabel: `Confirm Sales Order ${order.orderNumber}`,
        creditOverride: overrideOptions?.creditOverride,
        creditOverrideReason: overrideOptions?.creditOverrideReason,
        userId,
        enforceCreditLimit: false,
        req,
        targetType: 'SALES_ORDER',
        targetId: order.id,
      });
      if (overrideAuditNote) {
        order.notes = order.notes ? `${order.notes}\n${overrideAuditNote}` : overrideAuditNote;
      }
    }

    order.status = 'Confirmed';
    order.updatedBy = userId || null;
    return this.repo.save(order);
  }

  async process(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<SalesOrder> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    if (order.status !== 'Confirmed') throw new BadRequestException('Can only process orders in Confirmed status');
    order.status = 'Processing';
    order.updatedBy = userId || null;
    return this.repo.save(order);
  }

  private detachHydratedOrderRelations(order: SalesOrder): void {
    delete (order as any).items;
    delete (order as any).customer;
    delete (order as any).division;
    delete (order as any).section;
    delete (order as any).quotation;
    delete (order as any).creator;
    delete (order as any).updater;
    delete (order as any).relatedQuotation;
    delete (order as any).linkedProductionOrders;
    delete (order as any).linkedDeliveries;
    delete (order as any).linkedInvoices;
    delete (order as any).itemFulfillment;
  }

  async ship(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<SalesOrder> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    if (order.status !== 'Processing') throw new BadRequestException('Can only ship orders in Processing status');

    const { confirmedDeliveryCount } = await this.resolveOrderDeliveriesAndFulfillment(order);
    if (confirmedDeliveryCount <= 0) {
      throw new BadRequestException(
        'Orders cannot be marked Shipped directly from Sales Orders without a confirmed Sales Delivery (Gate Pass). Please dispatch through Sales -> Deliveries.',
      );
    }

    this.detachHydratedOrderRelations(order);
    order.status = 'Shipped';
    order.updatedBy = userId || null;
    return this.repo.save(order);
  }

  async deliver(id: string, userId?: string, companyId?: string, allowedDivisionIds?: DivisionAccess): Promise<SalesOrder> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    if (order.status !== 'Shipped') throw new BadRequestException('Can only deliver orders in Shipped status');

    const { confirmedDeliveryCount, deliveredByOrderItemId } = await this.resolveOrderDeliveriesAndFulfillment(order);
    if (confirmedDeliveryCount <= 0) {
      throw new BadRequestException(
        'Orders cannot be marked Delivered directly from Sales Orders without confirmed Sales Deliveries (Gate Pass). Please dispatch through Sales -> Deliveries.',
      );
    }

    const orderItems: SalesOrderItem[] = Array.isArray(order.items) ? [...order.items] : [];
    const unfulfilledItems = orderItems.filter((it) => {
      const ordered = Number(it.quantity || 0);
      const confirmedDelivered = deliveredByOrderItemId.get(it.id) || 0;
      return ordered > 0 && confirmedDelivered < ordered - 0.001;
    });
    if (unfulfilledItems.length > 0) {
      throw new BadRequestException(
        'Orders cannot be marked Delivered until 100% of ordered item quantities have confirmed Sales Deliveries (Gate Pass) in Sales -> Deliveries.',
      );
    }

    this.detachHydratedOrderRelations(order);
    order.status = 'Delivered';
    order.updatedBy = userId || null;
    const saved = await this.repo.save(order);

    for (const it of orderItems) {
      const confirmedDelivered = deliveredByOrderItemId.get(it.id) ?? Number(it.quantity || 0);
      it.status = 'Delivered';
      it.shippedQuantity = Math.min(Number(it.quantity || 0), confirmedDelivered);
      await this.itemRepo.save(it);
    }

    return saved;
  }

  // ---------------------------------------------------------------------------
  // Sales Order lifecycle (C3 / C4): cancel, close, reopen, revert, delete.
  //
  // Every action needs a reason and is written to activity_logs in the same
  // transaction as the status change. A regular user may act only when the order
  // has no dispatched delivery notes and no active production / packing links.
  // An Administrator / Super Administrator may act on any order: with
  // `forceCascade`, draft delivery notes and draft production orders are
  // cancelled with it; dispatched delivery notes are never silently reversed
  // (goods are with the customer) and stay listed in the audit entry.
  // ---------------------------------------------------------------------------

  private requireReason(reason: string | undefined, action: string): string {
    const r = String(reason || '').trim();
    if (r.length < MIN_OVERRIDE_REASON_LENGTH) {
      throw new BadRequestException(
        `A reason of at least ${MIN_OVERRIDE_REASON_LENGTH} characters is required to ${action} a sales order.`,
      );
    }
    return r;
  }

  private async collectDependencies(order: any): Promise<SocDependencies> {
    const deps: SocDependencies = {
      dispatchedDns: [],
      draftDns: [],
      draftProductionOrders: [],
      activeProductionOrders: [],
      packingEntries: 0,
      liveInvoices: [],
    };
    const { linkedDeliveries } = await this.resolveOrderDeliveriesAndFulfillment(order);
    for (const dn of linkedDeliveries) {
      const st = String(dn.status || '').toUpperCase();
      if (isDispatchedDnStatus(st)) deps.dispatchedDns.push({ id: dn.id, number: dn.deliveryNumber, status: st });
      else if (st === 'DRAFT' && dn.salesOrderId === order.id) deps.draftDns.push({ id: dn.id, number: dn.deliveryNumber });
    }
    const q = this.repo.manager?.query?.bind(this.repo.manager);
    if (!q) return deps;
    const itemIds = (order.items || []).map((it: any) => it.id).filter(Boolean);
    if (itemIds.length > 0) {
      const pos: any[] = await q(
        `SELECT id, order_number, status FROM production_orders
          WHERE sales_order_item_id = ANY($1::uuid[]) AND UPPER(COALESCE(status, '')) NOT IN ('CANCELLED', 'COMPLETED')`,
        [itemIds],
      ).catch(() => []);
      for (const po of pos) {
        if (String(po.status).toUpperCase() === 'DRAFT') deps.draftProductionOrders.push({ id: po.id, number: po.order_number });
        else deps.activeProductionOrders.push({ id: po.id, number: po.order_number, status: po.status });
      }
    }
    const soc = String(order.orderNumber || '');
    if (soc) {
      const packed: any[] = await q(
        `SELECT COUNT(*)::int AS n FROM production_entries
          WHERE company_id = $1 AND is_active = true AND machine_no ILIKE 'HAND-PACK%'
            AND (remarks ILIKE $2 OR remarks ILIKE $3)`,
        [order.companyId, `%${soc}%`, `%${normalizeSoc(soc)}%`],
      ).catch(() => [{ n: 0 }]);
      deps.packingEntries = Number(packed?.[0]?.n || 0);
    }
    const inv: any[] = await q(
      `SELECT invoice_no FROM erp_sales.sales_invoices
        WHERE sales_order_id = $1 AND deleted_at IS NULL AND UPPER(COALESCE(status, '')) NOT IN ('CANCELLED', 'VOID')`,
      [order.id],
    ).catch(() => []);
    deps.liveInvoices = inv.map((r) => String(r.invoice_no));
    return deps;
  }

  private describeDependencies(d: SocDependencies): string {
    const parts: string[] = [];
    if (d.dispatchedDns.length) parts.push(`dispatched delivery notes ${d.dispatchedDns.map((x) => x.number).join(', ')}`);
    if (d.activeProductionOrders.length) parts.push(`active production orders ${d.activeProductionOrders.map((x) => x.number).join(', ')}`);
    if (d.packingEntries) parts.push(`${d.packingEntries} packing entr${d.packingEntries === 1 ? 'y' : 'ies'}`);
    return parts.join('; ');
  }

  /** Throws unless the caller may act on an order with these dependencies. Returns true for an Administrator. */
  private async assertLifecycleAuthority(
    req: any,
    deps: SocDependencies,
    actionLabel: string,
    opts?: SocLifecycleOptions,
  ): Promise<boolean> {
    const isAdmin = req ? await isAdministratorRequest(req, this.repo.manager) : false;
    const blocking = this.describeDependencies(deps);
    if (!blocking) return isAdmin;
    if (!isAdmin) {
      throw new ForbiddenException(
        `This sales order cannot be ${actionLabel} because it has ${blocking}. Only an Administrator or Super Administrator can do this.`,
      );
    }
    if (opts?.forceCascade !== true) {
      throw new BadRequestException(
        `This sales order has ${blocking}. Confirm the forced action to proceed as an Administrator.`,
      );
    }
    return true;
  }

  /** Cancels draft delivery notes and draft production orders linked to the order (inside a transaction). */
  private async cascadeDrafts(manager: EntityManager, deps: SocDependencies, userId?: string | null): Promise<string[]> {
    const done: string[] = [];
    for (const dn of deps.draftDns) {
      await manager.query(
        `UPDATE erp_sales.sales_deliveries SET status = 'CANCELLED', updated_by = $2, updated_at = NOW()
          WHERE id = $1 AND UPPER(status) = 'DRAFT'`,
        [dn.id, userId || null],
      );
      done.push(`delivery note ${dn.number} cancelled`);
    }
    for (const po of deps.draftProductionOrders) {
      await manager.query(
        `UPDATE production_orders SET status = 'CANCELLED', updated_at = NOW() WHERE id = $1 AND UPPER(status) = 'DRAFT'`,
        [po.id],
      );
      done.push(`production order ${po.number} cancelled`);
    }
    return done;
  }

  private async writeLifecycle(
    order: any,
    req: any,
    action: string,
    details: string,
    work: (manager: EntityManager) => Promise<void>,
  ): Promise<void> {
    const previousStatus = String(order.status || '');
    await this.repo.manager.transaction(async (manager: EntityManager) => {
      await work(manager);
      await recordAdminOverrideAudit(manager, {
        actor: extractAuditActor(req),
        action,
        targetType: 'SALES_ORDER',
        targetId: order.id,
        targetName: order.orderNumber,
        previousStatus,
        details,
      });
    });
  }

  /**
   * Reverts a Delivered / Shipped / Closed Sales Order back to Processing (when
   * dispatched deliveries exist) or Confirmed, re-deriving every line's shipped
   * quantity and status from the dispatched delivery notes.
   */
  async revertDeliveredOrder(
    id: string,
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    opts?: SocLifecycleOptions,
    req?: any,
  ): Promise<SalesOrder> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    const currentStatus = String(order.status || '').trim().toLowerCase();
    if (!['delivered', 'shipped', 'closed'].includes(currentStatus)) {
      throw new BadRequestException(
        `Only Delivered, Shipped, or Closed orders can be reverted (current status: ${order.status || 'Unknown'}).`,
      );
    }
    const reason = this.requireReason(opts?.reason, 'revert');
    const deps = await this.collectDependencies(order);
    await this.assertLifecycleAuthority(req, deps, 'reverted', opts);

    await this.writeLifecycle(order, req, 'SALES_ORDER_REVERTED', `Reverted from ${order.status}. Reason: ${reason}`, async (m) => {
      await m.query(`UPDATE erp_sales.sales_orders SET status = 'Confirmed', updated_by = $2, updated_at = NOW() WHERE id = $1`, [
        order.id,
        userId || null,
      ]);
      await recomputeSocFulfilment(m, [order.id]);
    });
    return this.findOne(id, companyId, allowedDivisionIds);
  }

  async close(
    id: string,
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    opts?: SocLifecycleOptions,
    req?: any,
  ): Promise<SalesOrder> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    const st = String(order.status || '').toUpperCase();
    if (st === 'CLOSED' || st === 'CANCELLED' || st === 'DRAFT') {
      throw new BadRequestException(`A ${order.status} sales order cannot be closed.`);
    }
    const reason = String(opts?.reason || '').trim();
    let cascade: string[] = [];
    let detail: string;
    if (st === 'DELIVERED') {
      detail = `Closed after full delivery.${reason ? ` Reason: ${reason}` : ''}`;
    } else {
      // Short-close of an order with an open balance: Administrator only.
      const isAdmin = req ? await isAdministratorRequest(req, this.repo.manager) : false;
      if (!isAdmin) {
        throw new ForbiddenException(
          'Only a fully delivered sales order can be closed. An Administrator or Super Administrator can short-close an order with an open balance.',
        );
      }
      const r = this.requireReason(reason, 'short-close');
      detail = `Administrator short-closed the order from ${order.status} with an open balance. Reason: ${r}`;
    }
    const deps = await this.collectDependencies(order);
    await this.writeLifecycle(order, req, 'SALES_ORDER_CLOSED', detail, async (m) => {
      cascade = await this.cascadeDrafts(m, deps, userId);
      await m.query(`UPDATE erp_sales.sales_orders SET status = 'Closed', updated_by = $2, updated_at = NOW() WHERE id = $1`, [
        order.id,
        userId || null,
      ]);
    });
    if (cascade.length) this.logger.log(`Closed ${order.orderNumber}: ${cascade.join(', ')}`);
    return this.findOne(id, companyId, allowedDivisionIds);
  }

  async cancel(
    id: string,
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    opts?: SocLifecycleOptions,
    req?: any,
  ): Promise<SalesOrder> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    if (order.status === 'Cancelled' || order.status === 'Closed') {
      throw new BadRequestException('Cannot cancel an order that is already cancelled or closed');
    }
    const reason = this.requireReason(opts?.reason, 'cancel');
    const deps = await this.collectDependencies(order);
    if (deps.liveInvoices.length) {
      throw new BadRequestException(
        `This sales order is invoiced (${deps.liveInvoices.join(', ')}). Cancel the invoice(s) first.`,
      );
    }
    const isAdmin = await this.assertLifecycleAuthority(req, deps, 'cancelled', opts);
    const remaining = this.describeDependencies(deps);

    await this.writeLifecycle(
      order,
      req,
      isAdmin && remaining ? 'ADMIN_SALES_ORDER_CANCELLED' : 'SALES_ORDER_CANCELLED',
      `Cancelled from ${order.status}. Reason: ${reason}` +
        (remaining ? ` Left in place (reverse individually if required): ${remaining}.` : ''),
      async (m) => {
        const cascade = await this.cascadeDrafts(m, deps, userId);
        await m.query(`UPDATE erp_sales.sales_orders SET status = 'Cancelled', updated_by = $2, updated_at = NOW() WHERE id = $1`, [
          order.id,
          userId || null,
        ]);
        if (cascade.length) this.logger.log(`Cancelled ${order.orderNumber}: ${cascade.join(', ')}`);
      },
    );
    return this.findOne(id, companyId, allowedDivisionIds);
  }

  /** Administrator only: reopens a Cancelled or Closed order and re-derives its fulfilment status. */
  async reopen(
    id: string,
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    opts?: SocLifecycleOptions,
    req?: any,
  ): Promise<SalesOrder> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    if (order.status !== 'Cancelled' && order.status !== 'Closed') {
      throw new BadRequestException('Only Cancelled or Closed sales orders can be reopened.');
    }
    const isAdmin = req ? await isAdministratorRequest(req, this.repo.manager) : false;
    if (!isAdmin) {
      throw new ForbiddenException('Only an Administrator or Super Administrator can reopen a sales order.');
    }
    const reason = this.requireReason(opts?.reason, 'reopen');
    await this.writeLifecycle(order, req, 'ADMIN_SALES_ORDER_REOPENED', `Reopened from ${order.status}. Reason: ${reason}`, async (m) => {
      await m.query(`UPDATE erp_sales.sales_orders SET status = 'Confirmed', updated_by = $2, updated_at = NOW() WHERE id = $1`, [
        order.id,
        userId || null,
      ]);
      await recomputeSocFulfilment(m, [order.id]);
    });
    return this.findOne(id, companyId, allowedDivisionIds);
  }

  /**
   * Move a Sales Order to the Recycle Bin (reversible).
   *
   * Anyone with the permission may recycle a Draft order. An Administrator may
   * recycle an order in any status, with a reason, once it has no dispatched
   * delivery notes and no live invoices (those must be reversed first so no live
   * document points at a deleted order); draft delivery notes and draft
   * production orders are cancelled with it.
   */
  async remove(
    id: string,
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
    opts?: SocLifecycleOptions,
    req?: any,
  ): Promise<SalesOrder> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    const isDraft = (order.status || '').toLowerCase() === 'draft';
    const deps = await this.collectDependencies(order);
    let reason = String(opts?.reason || '').trim();
    if (!isDraft) {
      const isAdmin = req ? await isAdministratorRequest(req, this.repo.manager) : false;
      if (!isAdmin) {
        throw new BadRequestException(
          `A ${order.status || 'confirmed'} order has already been committed and cannot be recycled. ` +
            'Cancel it instead, or ask an Administrator.',
        );
      }
      reason = this.requireReason(reason, 'delete');
      if (deps.dispatchedDns.length || deps.liveInvoices.length) {
        throw new BadRequestException(
          'This sales order still has ' +
            [
              deps.dispatchedDns.length ? `dispatched delivery notes (${deps.dispatchedDns.map((d) => d.number).join(', ')})` : '',
              deps.liveInvoices.length ? `live invoices (${deps.liveInvoices.join(', ')})` : '',
            ]
              .filter(Boolean)
              .join(' and ') +
            '. Reverse them first (forced reversal / invoice cancellation), or cancel the order instead.',
        );
      }
    }
    await this.writeLifecycle(
      order,
      req,
      isDraft ? 'SALES_ORDER_DELETED' : 'ADMIN_SALES_ORDER_DELETED',
      `Moved to the Recycle Bin from ${order.status}.${reason ? ` Reason: ${reason}` : ''}`,
      async (m) => {
        await this.cascadeDrafts(m, deps, userId);
        await m.query(`UPDATE erp_sales.sales_orders SET deleted_at = NOW(), deleted_by = $2 WHERE id = $1`, [
          order.id,
          userId || null,
        ]);
      },
    );
    order.deletedAt = new Date();
    order.deletedBy = userId || null;
    return order;
  }

  async convertToDelivery(
    id: string,
    dto?: { warehouseId?: string; deliveryDate?: string; carrier?: string; trackingNumber?: string; notes?: string; lines?: Array<{ itemId: string; quantity: number }> },
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ): Promise<SalesDelivery> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    if (order.status !== 'Confirmed' && order.status !== 'Processing') {
      throw new BadRequestException(
        `Sales order must be in 'Confirmed' or 'Processing' status to create a delivery. Current status: ${order.status}`,
      );
    }

    if (!order.items || order.items.length === 0) {
      throw new BadRequestException('Sales order has no line items to deliver');
    }

    const deliveryLinesToCreate: Array<{
      itemId: string;
      quantity: number;
      uomId: string | null;
      unitPrice: number;
      taxAmount: number;
      lineTotal: number;
      description: string | null;
    }> = [];

    let totalSubtotal = 0;
    let totalTax = 0;

    for (const item of order.items) {
      const fulfillment = (order.itemFulfillment || []).find((f: any) => f.orderItemId === item.id);
      const remaining = fulfillment ? fulfillment.remainingDeliveryQuantity : Number(item.quantity);

      if (remaining <= 0) continue;

      let deliveryQty = remaining;
      const lineInputs = (dto?.lines && dto.lines.length > 0) ? dto.lines : ((dto as any)?.items && (dto as any).items.length > 0 ? (dto as any).items : null);
      if (lineInputs && lineInputs.length > 0) {
        const customLine = lineInputs.find((l: any) => 
          (l.itemId && l.itemId === item.itemId) || 
          (l.salesOrderItemId && l.salesOrderItemId === item.id) ||
          (l.orderItemId && l.orderItemId === item.id)
        );
        if (customLine) {
          const reqQty = Number(customLine.quantity || 0);
          if (reqQty > remaining) {
            throw new BadRequestException(
              `Requested delivery quantity (${reqQty}) exceeds remaining undelivered quantity (${remaining}) for item ${item.item?.name || item.itemId}`,
            );
          }
          deliveryQty = reqQty;
        } else {
          continue; // omitted from partial delivery
        }
      }

      if (deliveryQty <= 0) continue;

      const unitPrice = Number(item.unitPrice) || 0;
      const discountFactor = 1 - Math.min(100, Math.max(0, Number(item.discountPercent) || 0)) / 100;
      const lineSubtotal = round4(deliveryQty * unitPrice * discountFactor);
      const lineTax = round4(lineSubtotal * socLineTaxRate(item));
      const lineTotal = round4(lineSubtotal + lineTax);

      deliveryLinesToCreate.push({
        itemId: item.itemId,
        quantity: deliveryQty,
        uomId: item.uomId,
        unitPrice,
        taxAmount: lineTax,
        lineTotal,
        description: item.description,
      });

      totalSubtotal += lineSubtotal;
      totalTax += lineTax;
    }

    if (deliveryLinesToCreate.length === 0) {
      throw new BadRequestException('All items in this sales order have already been delivered or delivery quantity is zero');
    }

    const deliveryNumber = await this.generateDeliveryNumber(order.companyId);

    // H4: header, lines and the order status change are written in ONE transaction.
    const savedDeliveryId = await this.repo.manager.transaction(async (manager: EntityManager) => {
    const deliveryRepo = manager.getRepository(SalesDelivery);
    const deliveryLineRepo = manager.getRepository(SalesDeliveryLine);
    const delivery = deliveryRepo.create({
      companyId: order.companyId,
      salesOrderId: order.id,
      customerId: order.customerId,
      customerPo: (dto as any)?.customerPo ? String((dto as any).customerPo).trim() : (order.customerPo || null),
      deliveryNumber,
      deliveryDate: dto?.deliveryDate || new Date().toISOString().split('T')[0],
      warehouseId: dto?.warehouseId || null,
      shipToAddress: order.shipToAddress || null,
      carrier: dto?.carrier || null,
      trackingNumber: dto?.trackingNumber || null,
      subtotal: round4(totalSubtotal),
      taxAmount: round4(totalTax),
      totalAmount: round4(totalSubtotal + totalTax),
      status: 'DRAFT',
      notes: dto?.notes || `Created from Sales Order ${order.orderNumber}`,
      createdBy: userId || null,
      updatedBy: userId || null,
    });
    const savedDelivery = await deliveryRepo.save(delivery);

    let lineNum = 1;
    for (const dLine of deliveryLinesToCreate) {
      const line = deliveryLineRepo.create({
        deliveryId: savedDelivery.id,
        lineNumber: lineNum++,
        itemId: dLine.itemId,
        quantity: dLine.quantity,
        uomId: dLine.uomId,
        unitPrice: dLine.unitPrice,
        taxAmount: dLine.taxAmount,
        lineTotal: dLine.lineTotal,
        description: dLine.description,
      });
      await deliveryLineRepo.save(line);
    }

    if (order.status === 'Confirmed') {
      await manager.getRepository(SalesOrder).update(order.id, { status: 'Processing' });
    }
    return savedDelivery.id;
    });

    return this.deliveryRepo.findOne({
      where: { id: savedDeliveryId },
      relations: ['lines', 'lines.item', 'lines.uom', 'customer', 'salesOrder'],
    }) as Promise<SalesDelivery>;
  }

  async createProductionOrder(
    id: string,
    dto: {
      orderItemId?: string;
      salesOrderItemId?: string;
      routingId?: string;
      bomId?: string;
      plannedQuantity?: number;
      rawMaterialWarehouseId?: string;
      finishedGoodsWarehouseId?: string;
      dueDate?: string;
      plannedStartDate?: string;
      plannedEndDate?: string;
      priority?: any;
      remarks?: string;
    },
    userId?: string,
    companyId?: string,
    allowedDivisionIds?: DivisionAccess,
  ): Promise<ProductionOrder> {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    const targetItemId = dto.orderItemId || dto.salesOrderItemId;
    const orderItem = (order.items || []).find((it: any) => it.id === targetItemId || it.itemId === targetItemId);
    if (!orderItem) {
      throw new BadRequestException(`Order line item with ID '${targetItemId || 'unknown'}' not found on order ${order.orderNumber}`);
    }

    const plannedQuantity = Number(dto.plannedQuantity || orderItem.quantity);
    if (plannedQuantity <= 0) {
      throw new BadRequestException('Planned quantity must be greater than zero');
    }

    // Auto-resolve routing if not explicitly supplied
    // Only routings that belong to this exact product are valid — never fall back
    // to an unrelated routing (production-order validation would reject it).
    let routingId = dto.routingId;
    if (!routingId && orderItem.itemId) {
      try {
        const routingRows = await this.repo.manager.query(
          `SELECT id FROM production_routings
            WHERE product_id = $1 AND company_id = $2 AND status = 'ACTIVE'
            ORDER BY is_default DESC, updated_at DESC NULLS LAST
            LIMIT 1`,
          [orderItem.itemId, order.companyId]
        );
        if (routingRows && routingRows.length > 0) {
          routingId = routingRows[0].id;
        }
      } catch (e) {
        this.logger.warn(`Could not auto-resolve routing for item ${orderItem.itemId}: ${e}`);
      }
    }
    if (!routingId) {
      const itemLabel = orderItem.item?.itemCode || orderItem.item?.name || orderItem.itemId || 'this item';
      throw new BadRequestException(
        `No ACTIVE production routing found for product '${itemLabel}'. ` +
        `Please create and activate a routing for this product before planning production.`
      );
    }

    // Auto-resolve BOM if not explicitly supplied
    let bomId = dto.bomId;
    if (!bomId && orderItem.itemId) {
      try {
        const bomRows = await this.repo.manager.query(
          `SELECT id FROM bill_of_materials WHERE product_id = $1 AND status = 'ACTIVE' LIMIT 1`,
          [orderItem.itemId]
        );
        if (bomRows && bomRows.length > 0) {
          bomId = bomRows[0].id;
        }
      } catch (e) {
        this.logger.warn(`Could not auto-resolve BOM for item ${orderItem.itemId}: ${e}`);
      }
    }

    const poDto: any = {
      productId: orderItem.itemId,
      routingId: routingId,
      bomId: bomId || null,
      divisionId: order.divisionId || null,
      plannedQuantity,
      uomId: orderItem.uomId,
      salesOrderItemId: orderItem.id,
      demandSource: ProductionDemandSource.CUSTOMER_ORDER,
      rawMaterialWarehouseId: dto.rawMaterialWarehouseId || null,
      finishedGoodsWarehouseId: dto.finishedGoodsWarehouseId || null,
      plannedStartDate: dto.plannedStartDate || null,
      plannedEndDate: dto.plannedEndDate || null,
      dueDate: dto.dueDate || dto.plannedEndDate || order.deliveryDate || null,
      priority: dto.priority || 'NORMAL',
      remarks: dto.remarks
        ? `Order ${order.orderNumber}: ${dto.remarks}`
        : `Production for Sales Order ${order.orderNumber} (${orderItem.item?.name || 'Line Item'})`,
    };

    const newPO = await this.productionOrderService.create(poDto, order.companyId, userId);

    if (order.status === 'Confirmed') {
      order.status = 'Processing';
      await this.repo.save(order);
    }

    return newPO;
  }

  async getOrderTraceability(id: string, companyId?: string, allowedDivisionIds?: DivisionAccess) {
    const order = await this.findOne(id, companyId, allowedDivisionIds);
    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      orderDate: order.orderDate,
      orderStatus: order.status,
      customer: {
        id: order.customerId,
        code: order.customer?.customerCode,
        name: order.customer?.name || order.customer?.companyName,
      },
      quotation: order.relatedQuotation || null,
      productionOrders: order.linkedProductionOrders || [],
      deliveries: order.linkedDeliveries || [],
      invoices: order.linkedInvoices || [],
      itemFulfillment: order.itemFulfillment || [],
    };
  }

  private async generateOrderNumber(companyId: string, prefixType: string = 'SOC-'): Promise<string> {
    const year = new Date().getFullYear();
    const cleanPrefix = prefixType.endsWith('-') ? prefixType : `${prefixType}-`;
    const fullPrefix = `${cleanPrefix}${year}-`;
    const result = await this.repo
      .createQueryBuilder('so')
      .select("MAX(CAST(SUBSTRING(so.orderNumber FROM '[0-9]+$') AS INT))", 'maxNum')
      .where('so.companyId = :companyId', { companyId })
      .andWhere('(so.orderNumber LIKE :p1 OR so.orderNumber LIKE :p2)', {
        p1: `${fullPrefix}%`,
        p2: `SO-${year}-%`,
      })
      .getRawOne();
    let maxNum = Number(result?.maxNum) || 0;
    let nextNum = maxNum + 1;
    let candidate = `${fullPrefix}${String(nextNum).padStart(5, '0')}`;
    while (await this.repo.findOne({ where: { orderNumber: candidate }, withDeleted: true })) {
      nextNum++;
      candidate = `${fullPrefix}${String(nextNum).padStart(5, '0')}`;
    }
    return candidate;
  }

  private async generateDeliveryNumber(companyId: string): Promise<string> {
    const rule = await loadDocumentNumberRule((this.deliveryRepo as any).manager, companyId, 'salesDelivery');
    const prefix = documentNumberStem(rule);
    const result = await this.deliveryRepo
      .createQueryBuilder('sd')
      .select('MAX(CAST(SUBSTRING(sd.deliveryNumber FROM :numPattern) AS INT))', 'maxNum')
      .where('sd.companyId = :companyId', { companyId })
      .andWhere('sd.deliveryNumber LIKE :prefix', { prefix: `${prefix}%`, numPattern: documentNumberSqlPattern(prefix) })
      .getRawOne();
    const maxNum = Number(result?.maxNum || result?.maxnum || 0);
    return formatDocumentNumber(prefix, maxNum + 1, rule);
  }

  /** This month's opening pending, new orders and dispatches, per unit. */
  async getMonthActivity(filter: SocMonthFilter): Promise<SocMonthActivity> {
    if (filter.divisionId) assertDivisionInScope(filter.divisionId, filter.allowedDivisionIds);
    return loadSocMonthActivity(this.repo.manager, filter);
  }

  /**
   * Single-call aggregated Command & Fulfillment overview across ALL open, completed,
   * and cancelled sales orders (all months), computing exact Dispatched, Pending,
   * Ready Packed (FIFO age in days), Remaining to Pack, Linked Gate Passes, and Customer 360.
   */
  async getCommandOverview(
    companyId?: string,
    filters: { divisionId?: string; customerId?: string } = {},
    allowedDivisionIds?: DivisionAccess,
  ): Promise<OrderCommandOverviewResponse> {
    if (filters.divisionId) {
      assertDivisionInScope(filters.divisionId, allowedDivisionIds);
    }

    if (Array.isArray(allowedDivisionIds) && allowedDivisionIds.length === 0) {
      return buildOrderCommandOverview({
        orderRows: [],
        deliveryRows: [],
        packingRows: [],
        packingLogRows: [],
        divisions: [],
      });
    }

    // 1. Parameterized Orders + Order Items + Customers + Divisions Query
    const orderParams: any[] = [];
    const orderWhere: string[] = ['so.deleted_at IS NULL'];
    if (companyId) {
      orderParams.push(companyId);
      orderWhere.push(`so.company_id = $${orderParams.length}`);
    }
    if (filters.divisionId) {
      orderParams.push(filters.divisionId);
      orderWhere.push(`so.division_id = $${orderParams.length}`);
    } else if (Array.isArray(allowedDivisionIds) && allowedDivisionIds.length > 0) {
      orderParams.push(allowedDivisionIds);
      orderWhere.push(`so.division_id = ANY($${orderParams.length})`);
    }
    if (filters.customerId) {
      orderParams.push(filters.customerId);
      orderWhere.push(`so.customer_id = $${orderParams.length}`);
    }

    // 2. Divisions Query (respecting division scope)
    const divParams: any[] = [];
    const divWhere: string[] = ['COALESCE(is_active, true) = true'];
    if (companyId) {
      divParams.push(companyId);
      divWhere.push(`company_id = $${divParams.length}`);
    }
    if (Array.isArray(allowedDivisionIds) && allowedDivisionIds.length > 0) {
      divParams.push(allowedDivisionIds);
      divWhere.push(`id = ANY($${divParams.length})`);
    }

    // 3. Deliveries + Packing + Activity Logs Params (company-scoped)
    const companyOnlyParams: any[] = companyId ? [companyId] : [];
    const companyCond = (alias: string) => (companyId ? `AND ${alias}.company_id = $1` : '');

    const manager = this.repo.manager;
    const [orderRows, deliveryRows, packingRows, packingLogRows, openingStockRows, cutRows, divisions] = await Promise.all([
      manager.query(
        `SELECT
           so.id AS order_id,
           so.order_number,
           so.customer_id,
           so.customer_po,
           so.division_id,
           so.section_id,
           TO_CHAR(so.order_date, 'YYYY-MM-DD') AS order_date,
           TO_CHAR(so.delivery_date, 'YYYY-MM-DD') AS delivery_date,
           so.currency,
           COALESCE(so.subtotal, 0)::float AS order_subtotal,
           COALESCE(so.discount_amount, 0)::float AS order_discount,
           COALESCE(so.tax_amount, 0)::float AS order_tax,
           COALESCE(so.freight_amount, 0)::float AS order_freight,
           COALESCE(so.total_amount, 0)::float AS order_total,
           COALESCE(so.status, 'Draft') AS order_status,
           so.notes AS order_notes,
           so.created_at AS order_created_at,
           sc.customer_code,
           sc.company_name AS customer_name,
           sc.contact_person,
           sc.email AS customer_email,
           sc.phone AS customer_phone,
           sc.mobile AS customer_mobile,
           COALESCE(sc.credit_days, 0)::int AS credit_days,
           COALESCE(
             NULLIF(TRIM(pc.payment_terms), ''),
             CASE WHEN COALESCE(sc.credit_days, 0) > 0 THEN ('Net ' || sc.credit_days || ' Days') ELSE 'Standard' END
           ) AS payment_terms,
           d.division_code,
           d.name AS division_name,
           soi.id AS order_item_id,
           soi.line_number,
           soi.item_id,
           i.item_code,
           COALESCE(i.name, soi.description, 'Item') AS item_name,
           i.packaging_size,
           i.packaging_unit,
           COALESCE(bu.code, 'PCS') AS base_uom_code,
           COALESCE(ou.code, su.code, bu.code, 'GRS') AS uom_code,
           COALESCE(soi.quantity, 0)::float AS ordered_qty,
           COALESCE(soi.shipped_quantity, 0)::float AS soi_shipped_qty,
           COALESCE(soi.unit_price, 0)::float AS unit_price,
           COALESCE(soi.discount_percent, 0)::float AS discount_percent,
           COALESCE(soi.tax_amount, 0)::float AS line_tax_amount,
           COALESCE(soi.line_total, 0)::float AS line_total
         FROM erp_sales.sales_orders so
         LEFT JOIN erp_sales.customers sc ON sc.id = so.customer_id
         LEFT JOIN public.customers pc ON pc.id = so.customer_id
         LEFT JOIN public.divisions d ON d.id = so.division_id
         LEFT JOIN erp_sales.sales_order_items soi ON soi.sales_order_id = so.id
         LEFT JOIN public.items i ON i.id = soi.item_id
         LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
         LEFT JOIN public.uoms su ON su.id = i.sales_uom_id
         LEFT JOIN public.uoms ou ON ou.id = soi.uom_id
         WHERE ${orderWhere.join(' AND ')}
         ORDER BY so.order_date DESC NULLS LAST, so.created_at DESC, soi.line_number ASC NULLS LAST`,
        orderParams,
      ),
      manager.query(
        `SELECT
           sd.id AS delivery_id,
           sd.delivery_number,
           sd.gate_pass_number,
           sd.sales_order_id,
           so_hdr.order_number AS header_soc_number,
           TO_CHAR(sd.delivery_date, 'YYYY-MM-DD') AS delivery_date,
           sd.carrier,
           sd.tracking_number,
           UPPER(COALESCE(sd.status, 'DRAFT')) AS status,
           COALESCE(sd.total_amount, 0)::float AS delivery_total_amount,
           sdl.item_id,
           sdl.description AS line_description,
           COALESCE(sdl.quantity, 0)::float AS line_qty
         FROM erp_sales.sales_deliveries sd
         LEFT JOIN erp_sales.sales_orders so_hdr ON so_hdr.id = sd.sales_order_id
         LEFT JOIN erp_sales.sales_delivery_lines sdl ON sdl.delivery_id = sd.id
         WHERE sd.deleted_at IS NULL
           ${companyCond('sd')}
           AND UPPER(COALESCE(sd.status, 'DRAFT')) <> 'CANCELLED'
         ORDER BY sd.delivery_date DESC NULLS LAST, sd.created_at DESC`,
        companyOnlyParams,
      ),
      manager.query(
        `SELECT
           pe.id,
           pe.entry_number,
           TO_CHAR(pe.entry_date, 'YYYY-MM-DD') AS entry_date,
           pe.item_id,
           COALESCE(pe.actual_quantity, 0)::float AS actual_quantity,
           pe.remarks,
           COALESCE(pe.packing_mode, 'FULL_SET') AS effective_packing_mode
         FROM public.production_entries pe
         WHERE pe.deleted_at IS NULL
           ${companyCond('pe')}
           AND pe.is_active = true
           AND pe.remarks ~* 'SOC-[A-Za-z0-9-]+'
         ORDER BY pe.entry_date ASC, pe.created_at ASC`,
        companyOnlyParams,
      ),
      manager
        .query(
          `SELECT
             pal.production_entry_id,
             pal.source_entry_id,
             pal.entry_number,
             pal.soc_no,
             pal.item_id,
             pal.activity_type,
             pal.status,
             TO_CHAR(pal.activity_date, 'YYYY-MM-DD') AS activity_date,
             TO_CHAR(pal.original_packed_date, 'YYYY-MM-DD') AS original_packed_date,
             COALESCE(pal.gross, 0)::float AS gross,
             COALESCE(pal.pcs, 0)::float AS pcs
           FROM public.packing_activity_logs pal
           WHERE pal.soc_no IS NOT NULL
             ${companyCond('pal')}
             AND TRIM(pal.soc_no) <> ''
           ORDER BY pal.activity_date ASC, pal.created_at ASC`,
          companyOnlyParams,
        )
        .catch(() => []),
      manager
        .query(
          `SELECT
             sl.id,
             sl.item_id,
             TO_CHAR(sl.transaction_date, 'YYYY-MM-DD') AS transaction_date,
             COALESCE(sl.quantity, 0)::float AS quantity,
             sl.reference_number,
             sl.notes,
             COALESCE(bu.code, lu.code, 'PCS') AS base_uom_code
           FROM public.stock_ledger sl
           LEFT JOIN public.items i ON i.id = sl.item_id
           LEFT JOIN public.uoms bu ON bu.id = i.base_uom_id
           LEFT JOIN public.uoms lu ON lu.id = sl.uom_id
           WHERE sl.direction = 'IN'
             ${companyCond('sl')}
             AND (sl.transaction_type = 'OPENING' OR sl.reference_type ILIKE '%OPEN_STOCK%')
             AND sl.notes ~* 'SOC-[A-Za-z0-9-]+'
           ORDER BY sl.transaction_date ASC, sl.created_at ASC`,
          companyOnlyParams,
        )
        .catch(() => []),
      // Oldest first: deliveries of cut pieces are set against the cuts in this order.
      manager
        .query(
          `SELECT
             x.sales_order_item_id,
             x.production_entry_id,
             TO_CHAR(x.entry_date, 'YYYY-MM-DD') AS entry_date,
             x.input_item_id,
             x.output_item_id,
             COALESCE(x.net_metres, 0)::float AS net_metres,
             COALESCE(x.output_pcs, 0)::float AS output_pcs
           FROM public.ccd_cutting_packing_entries x
           WHERE x.sales_order_item_id IS NOT NULL
             ${companyCond('x')}
             AND x.is_active = true
             AND x.deleted_at IS NULL
           ORDER BY x.entry_date ASC, x.created_at ASC`,
          companyOnlyParams,
        )
        .catch((err: unknown) => {
          this.logger.warn(`Control Cable cuts are missing from the order overview: ${err}`);
          return [];
        }),
      manager.query(
        `SELECT id, division_code AS "divisionCode", name
         FROM public.divisions
         WHERE ${divWhere.join(' AND ')}
         ORDER BY name ASC`,
        divParams,
      ),
    ]);

    const todayPkt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());

    return buildOrderCommandOverview({
      orderRows,
      deliveryRows,
      packingRows,
      packingLogRows,
      openingStockRows,
      cutRows,
      divisions,
      todayIso: todayPkt,
    });
  }
}
