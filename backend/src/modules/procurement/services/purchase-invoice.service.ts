import {
  Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException, Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, EntityManager } from 'typeorm';
import {
  PurchaseInvoice, PurchaseInvoiceLine,
  PurchaseOrder, PurchaseOrderLine, GoodsReceipt, GoodsReceiptLine, SupplierPayment,
} from '../entities';
import { CreatePurchaseInvoiceDto, PurchaseInvoiceFilterDto } from '../dto';
import { FinanceAutoPostingService } from '../../finance/services/finance-auto-posting.service';
import { normalizeCurrency, requireExchangeRate, round2, round4, toBase } from '../utils/procurement-fx.util';

/** Exact three-way matching uses no arbitrary tolerance. */
const MATCH_EPSILON = 0.01;
const QTY_EPSILON = 0.000001;

export interface ThreeWayMatch {
  status: 'MATCHED' | 'PARTIALLY_MATCHED' | 'OVER_INVOICED' | 'OVER_RECEIVED' | 'UNRECEIVED' | 'PENDING';
  variance: number;
  notes: string;
}

/**
 * Exact three-way reconciliation of an invoice against its Purchase Order and
 * the goods actually received. Tax is compared like-for-like:
 *
 *  - PO value check (gross vs gross): the cumulative invoiced total including
 *    tax may not exceed the PO total including tax -> OVER_INVOICED (posting refused).
 *  - Receipt check (net vs net): the received value is held net of tax, so it
 *    is compared with the NET (ex-tax) value billed so far, never with a
 *    tax-inclusive total. A fully received 18% GST PO is therefore MATCHED,
 *    not falsely OVER_RECEIVED. -> OVER_RECEIVED (flagged, posting permitted).
 *  - UNRECEIVED: nothing has been received against the PO yet.
 *  - MATCHED / PARTIALLY_MATCHED: how much of the PO value is now invoiced.
 *
 * When `net` is omitted the invoice total is used for the receipt check
 * (legacy callers without tax information).
 */
export function computeThreeWayMatch(
  invoiceTotal: number,
  currentInvoicedAmount: number,
  poTotal: number,
  receivedAmount: number,
  net?: { invoiceNet: number; alreadyInvoicedNet?: number },
): ThreeWayMatch {
  const proposedInvoiced = currentInvoicedAmount + invoiceTotal;
  const overPo = proposedInvoiced > poTotal + MATCH_EPSILON;

  if (overPo) {
    return {
      status: 'OVER_INVOICED',
      variance: Math.round((proposedInvoiced - poTotal) * 100) / 100,
      notes: `Invoiced total (${proposedInvoiced.toFixed(2)}) exceeds Purchase Order value (${poTotal.toFixed(2)}).`,
    };
  }
  if (receivedAmount <= MATCH_EPSILON) {
    return {
      status: 'UNRECEIVED',
      variance: Math.round((poTotal - invoiceTotal) * 100) / 100,
      notes: 'No goods have been received against this Purchase Order yet.',
    };
  }
  const billedNet = net ? Number(net.alreadyInvoicedNet || 0) + Number(net.invoiceNet || 0) : invoiceTotal;
  if (billedNet > receivedAmount + MATCH_EPSILON) {
    return {
      status: 'OVER_RECEIVED',
      variance: Math.round((billedNet - receivedAmount) * 100) / 100,
      notes: net
        ? `Net value billed (${billedNet.toFixed(2)}, excluding tax) exceeds the net value of goods received (${receivedAmount.toFixed(2)}).`
        : `Invoice (${invoiceTotal.toFixed(2)}) exceeds goods received value (${receivedAmount.toFixed(2)}).`,
    };
  }
  if (Math.abs(proposedInvoiced - poTotal) <= MATCH_EPSILON) {
    return {
      status: 'MATCHED',
      variance: 0,
      notes: 'Invoice fully settles the Purchase Order value.',
    };
  }
  return {
    status: 'PARTIALLY_MATCHED',
    variance: Math.round((poTotal - proposedInvoiced) * 100) / 100,
    notes: `Invoice covers ${proposedInvoiced.toFixed(2)} of ${poTotal.toFixed(2)} Purchase Order value.`,
  };
}

interface PoLinePosition {
  id: string;
  itemId: string;
  received: number;
  invoicedQty: number;
  /** Base-currency (PKR) value per unit at which the receipt was accrued to 2010. */
  accruedUnitBase: number;
}

type InvoiceLineInput = {
  poLineId?: string | null;
  grnLineId?: string | null;
  itemId: string;
  quantity?: number;
  invoicedQty?: number;
};

@Injectable()
export class PurchaseInvoiceService {
  private readonly logger = new Logger(PurchaseInvoiceService.name);

  constructor(
    @InjectRepository(PurchaseInvoice)
    private readonly repo: Repository<PurchaseInvoice>,
    @InjectRepository(PurchaseInvoiceLine)
    private readonly lineRepo: Repository<PurchaseInvoiceLine>,
    @InjectRepository(PurchaseOrder)
    private readonly poRepo: Repository<PurchaseOrder>,
    @InjectRepository(PurchaseOrderLine)
    private readonly poLineRepo: Repository<PurchaseOrderLine>,
    @InjectRepository(GoodsReceipt)
    private readonly grRepo: Repository<GoodsReceipt>,
    @InjectRepository(GoodsReceiptLine)
    private readonly grLineRepo: Repository<GoodsReceiptLine>,
    private readonly autoPosting: FinanceAutoPostingService,
  ) {}

  private run(manager: EntityManager | undefined, sql: string, params: unknown[]): Promise<any[]> {
    return manager ? manager.query(sql, params) : this.poRepo.manager.query(sql, params);
  }

  /**
   * Net (ex-tax) money value received against the PO, in PO currency. The PO
   * header received value is maintained by goods receipts, raw-material
   * receipts and returns; posted GRN lines are a fallback for older data.
   */
  private async receivedValue(po: PurchaseOrder, manager?: EntityManager): Promise<number> {
    const header = Number(po.receivedAmount || 0);
    const grRepo = manager ? manager.getRepository(GoodsReceipt) : this.grRepo;
    const receipts = await grRepo.find({ where: { poId: po.id, status: 'POSTED' } });
    if (!receipts?.length) return round2(header);
    const grLineRepo = manager ? manager.getRepository(GoodsReceiptLine) : this.grLineRepo;
    const lines = await grLineRepo.createQueryBuilder('g')
      .addSelect('COALESCE(g.quantity_accepted,0) * COALESCE(g.unit_price,0)', 'value')
      .where('g.receipt_id IN (:...ids)', { ids: receipts.map((r) => r.id) })
      .getRawMany();
    const grnValue = lines.reduce((s, l) => s + Number(l.value || 0), 0);
    return round2(Math.max(header, grnValue));
  }

  /** Net (ex-tax) value of invoices already POSTED on the PO, excluding one invoice. */
  private async alreadyInvoicedNet(poId: string, excludeInvoiceId?: string, manager?: EntityManager): Promise<number> {
    const rows = await this.run(
      manager,
      `SELECT COALESCE(SUM(total_amount - COALESCE(tax_amount, 0)), 0) AS net
         FROM purchase_invoices
        WHERE po_id = $1 AND status = 'POSTED' ${excludeInvoiceId ? 'AND id <> $2' : ''}`,
      excludeInvoiceId ? [poId, excludeInvoiceId] : [poId],
    );
    return round2(Number(rows?.[0]?.net || 0));
  }

  /**
   * Per PO line: quantity received (goods receipts + raw-material receipts -
   * returns, as maintained on the line), quantity already invoiced on
   * APPROVED/POSTED invoices, and the base-currency unit value at which the
   * receipt was accrued to GRN Clearing.
   */
  private async loadPoLinePositions(
    poId: string,
    poRate: number,
    excludeInvoiceId: string | undefined,
    manager?: EntityManager,
  ): Promise<PoLinePosition[]> {
    const poLineRepo = manager ? manager.getRepository(PurchaseOrderLine) : this.poLineRepo;
    const poLines = await poLineRepo.find({ where: { poId } });
    if (!poLines?.length) return [];

    const invoiced: Array<{ po_line_id: string | null; item_id: string; qty: string }> = await this.run(
      manager,
      `SELECT pil.po_line_id, pil.item_id, COALESCE(SUM(pil.quantity), 0) AS qty
         FROM purchase_invoice_lines pil
         INNER JOIN purchase_invoices pi ON pi.id = pil.invoice_id
        WHERE pi.po_id = $1
          AND pi.status IN ('APPROVED', 'POSTED')
          ${excludeInvoiceId ? 'AND pi.id <> $2' : ''}
        GROUP BY pil.po_line_id, pil.item_id`,
      excludeInvoiceId ? [poId, excludeInvoiceId] : [poId],
    );
    const grnValue: Array<{ po_line_id: string; qty: string; val: string }> = await this.run(
      manager,
      `SELECT gl.po_line_id,
              COALESCE(SUM(gl.quantity_accepted), 0) AS qty,
              COALESCE(SUM(gl.quantity_accepted * COALESCE(NULLIF(gl.unit_price, 0), pol.unit_price, 0)
                           * COALESCE(g.exchange_rate, 1)), 0) AS val
         FROM goods_receipt_lines gl
         JOIN goods_receipts g ON g.id = gl.receipt_id
         JOIN purchase_order_lines pol ON pol.id = gl.po_line_id
        WHERE g.po_id = $1 AND g.status = 'POSTED'
        GROUP BY gl.po_line_id`,
      [poId],
    );
    const grnByLine = new Map((grnValue || []).map((r) => [r.po_line_id, r]));

    return poLines.map((l) => {
      const linkedInvoiced = (invoiced || [])
        .filter((e) => e.po_line_id === l.id)
        .reduce((s, e) => s + Number(e.qty || 0), 0);
      const g = grnByLine.get(l.id);
      const gQty = Number(g?.qty || 0);
      return {
        id: l.id,
        itemId: l.itemId,
        received: Number(l.receivedQuantity || 0),
        invoicedQty: linkedInvoiced,
        accruedUnitBase: gQty > QTY_EPSILON ? Number(g!.val) / gQty : Number(l.unitPrice || 0) * poRate,
      };
    });
  }

  /**
   * Line-level three-way match: an invoice line may not bill more than the
   * quantity received on its PO line that has not been invoiced yet (returns
   * are already netted out of the received quantity). Raw-material receipts
   * count as receipts, so wire POs are matched too. A PO with nothing
   * received yet is left to the UNRECEIVED header status.
   */
  private async validateLineThreeWayMatch(
    poId: string,
    lines: InvoiceLineInput[],
    excludeInvoiceId?: string,
    manager?: EntityManager,
  ): Promise<void> {
    if (!lines || lines.length === 0) return;
    const positions = await this.loadPoLinePositions(poId, 1, excludeInvoiceId, manager);
    if (!positions.length || positions.every((p) => p.received <= QTY_EPSILON)) return;

    const consumed = new Map<string, number>();
    for (const line of lines) {
      const reqQty = Number(line.quantity ?? line.invoicedQty ?? 0);
      if (reqQty <= 0) continue;
      const matches = line.poLineId
        ? positions.filter((p) => p.id === line.poLineId)
        : positions.filter((p) => p.itemId === line.itemId);
      if (!matches.length) {
        throw new BadRequestException('3-Way Match failed: an invoice line item is not on the purchase order.');
      }
      const key = line.poLineId || `item:${line.itemId}`;
      const received = matches.reduce((s, p) => s + p.received, 0);
      const invoicedQty = matches.reduce((s, p) => s + p.invoicedQty, 0) + (consumed.get(key) || 0);
      const maxBillable = Math.max(0, received - invoicedQty);
      if (reqQty > maxBillable + MATCH_EPSILON) {
        throw new BadRequestException(
          `3-Way Match failed: invoiced quantity (${reqQty}) exceeds the received quantity not yet invoiced (${maxBillable.toFixed(2)} = received ${received} - invoiced ${invoicedQty}).`,
        );
      }
      consumed.set(key, (consumed.get(key) || 0) + reqQty);
    }
  }

  /**
   * Base-currency GRN Clearing (2010) still open for the PO: accruals posted by
   * its goods receipts / raw-material receipts (net of their adjustments,
   * reversals and return clearings) less what POSTED invoices already cleared.
   * Clearing never exceeds this, so 2010 can never be driven negative.
   */
  private async openGrnClearingBase(
    companyId: string,
    poId: string,
    excludeInvoiceId: string | undefined,
    manager?: EntityManager,
  ): Promise<number> {
    const accrued = await this.run(
      manager,
      `SELECT COALESCE(SUM(fl.credit - fl.debit), 0) AS amount
         FROM finance_journal_lines fl
         JOIN finance_journals fj ON fj.id = fl.journal_id
         JOIN finance_accounts fa ON fa.id = fl.account_id
        WHERE fj.company_id = $1
          AND fj.status = 'POSTED'
          AND fa.account_code = '2010'
          AND fl.reference_id::text IN (
                SELECT id::text FROM goods_receipts WHERE po_id = $2
                UNION SELECT id::text FROM raw_material_receipts WHERE purchase_order_id = $2
                UNION SELECT id::text FROM purchase_returns WHERE po_id = $2
              )`,
      [companyId, poId],
    );
    const cleared = await this.run(
      manager,
      `SELECT COALESCE(SUM(grn_clearing_amount), 0) AS amount
         FROM purchase_invoices
        WHERE po_id = $1 AND status = 'POSTED' ${excludeInvoiceId ? 'AND id <> $2' : ''}`,
      excludeInvoiceId ? [poId, excludeInvoiceId] : [poId],
    );
    return round2(Math.max(0, Number(accrued?.[0]?.amount || 0) - Number(cleared?.[0]?.amount || 0)));
  }

  async create(dto: CreatePurchaseInvoiceDto, companyId: string, userId?: string): Promise<PurchaseInvoice> {
    if (dto.companyId !== companyId) {
      throw new ForbiddenException('Company ID is outside your organization scope');
    }
    const existing = await this.repo.findOne({
      where: { invoiceCode: dto.invoiceCode, companyId },
    });
    if (existing) {
      throw new ConflictException(`Invoice code '${dto.invoiceCode}' already exists`);
    }

    const po = await this.poRepo.findOne({ where: { id: dto.poId, companyId } });
    if (!po) throw new NotFoundException(`Purchase order with ID '${dto.poId}' not found in this company`);

    // Header + lines + matching status are written in ONE transaction. Line
    // validation runs BEFORE anything is persisted, so a rejected invoice can
    // never leave an orphan, line-less DRAFT header behind.
    const savedId = await this.repo.manager.transaction(async (manager: EntityManager) => {
      const invRepo = manager.getRepository(PurchaseInvoice);
      const invLineRepo = manager.getRepository(PurchaseInvoiceLine);

      if (dto.lines && dto.lines.length > 0) {
        await this.validateLineThreeWayMatch(po.id, dto.lines, undefined, manager);
      }

      const currencyCode = normalizeCurrency(dto.currencyCode || po.currencyCode);
      const invoice = invRepo.create({
        ...dto,
        companyId,
        currencyCode,
        exchangeRate: Number(dto.exchangeRate) > 0 ? Number(dto.exchangeRate) : (po.exchangeRate ?? null),
        lines: undefined,
        status: 'DRAFT',
        createdBy: userId || null,
        updatedBy: userId || null,
      });
      const saved = await invRepo.save(invoice);

      if (dto.lines && dto.lines.length > 0) {
        let subtotal = 0;
        let totalLineTax = 0;
        for (const lineDto of dto.lines) {
          const qty = Number(lineDto.quantity ?? lineDto.invoicedQty ?? 0);
          const unitPrice = Number(lineDto.unitPrice || 0);
          const lineTaxPct = Number(lineDto.taxPercent ?? dto.taxPercent ?? 0);
          const lineNet = Math.round(qty * unitPrice * 100) / 100;
          const lineTax = Math.round(lineNet * (lineTaxPct / 100) * 100) / 100;
          const totalPrice =
            lineDto.lineTotal !== undefined ? Number(lineDto.lineTotal) : lineNet + lineTax;
          const line = invLineRepo.create({
            invoiceId: saved.id,
            poLineId: lineDto.poLineId || null,
            grnLineId: lineDto.grnLineId || null,
            itemId: lineDto.itemId,
            uomId: lineDto.uomId,
            quantity: qty,
            unitPrice,
            taxPercent: lineTaxPct,
            totalPrice,
            notes: lineDto.notes || null,
            createdBy: userId || null,
            updatedBy: userId || null,
          });
          await invLineRepo.save(line);
          subtotal += lineNet;
          totalLineTax += lineTax;
        }
        const taxAmount =
          totalLineTax > 0 ? totalLineTax : (subtotal * Number(dto.taxPercent || 0)) / 100;
        saved.subtotal = Math.round(subtotal * 100) / 100;
        saved.taxAmount = Math.round(taxAmount * 100) / 100;
        saved.totalAmount =
          Math.round((subtotal + taxAmount - Number(dto.discountAmount || 0)) * 100) / 100;
      }

      const totalAmount = Number(saved.totalAmount || dto.totalAmount || 0);
      const invoiceNet = round2(totalAmount - Number(saved.taxAmount || 0));
      const match = computeThreeWayMatch(
        totalAmount,
        Number(po.invoicedAmount || 0),
        Number(po.totalAmount || 0),
        await this.receivedValue(po, manager),
        { invoiceNet, alreadyInvoicedNet: await this.alreadyInvoicedNet(po.id, undefined, manager) },
      );
      saved.matchingStatus = match.status;
      saved.varianceAmount = match.variance;
      saved.varianceNotes = match.notes;
      await invRepo.save(saved);
      return saved.id;
    });

    return this.findOne(savedId, companyId);
  }

  async findAll(filter: PurchaseInvoiceFilterDto): Promise<{ data: PurchaseInvoice[]; total: number }> {
    const { page = 1, limit = 20, companyId, poId, supplierId, status, search, sortField = 'createdAt', sortOrder = 'DESC' } = filter;
    const qb = this.repo.createQueryBuilder('pi')
      .leftJoinAndSelect('pi.supplier', 'supplier')
      .leftJoinAndSelect('pi.po', 'po');
    let hasWhere = false;
    if (companyId) { qb.where('pi.companyId = :companyId', { companyId }); hasWhere = true; }
    if (poId) { qb[hasWhere ? 'andWhere' : 'where']('pi.poId = :poId', { poId }); hasWhere = true; }
    if (supplierId) { qb[hasWhere ? 'andWhere' : 'where']('pi.supplierId = :supplierId', { supplierId }); hasWhere = true; }
    if (status) { qb[hasWhere ? 'andWhere' : 'where']('pi.status = :status', { status }); hasWhere = true; }
    if (search) { qb[hasWhere ? 'andWhere' : 'where']('(pi.invoiceCode ILIKE :search OR pi.supplierInvoiceNumber ILIKE :search)', { search: `%${search}%` }); hasWhere = true; }
    const validSortFields = ['createdAt', 'invoiceCode', 'invoiceDate', 'status', 'totalAmount'];
    const field = validSortFields.includes(sortField) ? sortField : 'createdAt';
    const order = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    qb.orderBy(`pi.${field}`, order);
    qb.skip((page - 1) * limit).take(limit);
    const [data, total] = await qb.getManyAndCount();
    const dataWithPo = await this.enrichPoValues(data);
    return { data: dataWithPo, total };
  }

  private async enrichPoValues(invoices: PurchaseInvoice[]): Promise<PurchaseInvoice[]> {
    const poIds = Array.from(new Set(invoices.map((i) => i.poId).filter(Boolean)));
    const poAmounts = new Map<string, { totalAmount: number; receivedAmount: number; invoicedAmount: number }>();
    if (poIds.length) {
      const pos = await this.poRepo.findByIds(poIds);
      for (const p of pos) {
        poAmounts.set(p.id, {
          totalAmount: Number(p.totalAmount || 0),
          receivedAmount: Number(p.receivedAmount || 0),
          invoicedAmount: Number(p.invoicedAmount || 0),
        });
      }
    }
    for (const inv of invoices) {
      const a = poAmounts.get(inv.poId) || { totalAmount: 0, receivedAmount: 0, invoicedAmount: 0 };
      (inv as any).poTotalAmount = a.totalAmount;
      (inv as any).poReceivedAmount = a.receivedAmount;
      (inv as any).poInvoicedAmount = a.invoicedAmount;
      (inv as any).remainingAmount = Math.max(0, Math.round((a.totalAmount - a.invoicedAmount) * 100) / 100);
    }
    return invoices;
  }

  async findOne(id: string, companyId: string): Promise<PurchaseInvoice> {
    const invoice = await this.repo.findOne({
      where: { id },
      relations: ['supplier', 'po', 'lines', 'lines.item', 'lines.uom', 'lines.poLine'],
    });
    if (!invoice) throw new NotFoundException(`Purchase invoice with ID '${id}' not found`);
    if (companyId && invoice.companyId !== companyId) {
      throw new ForbiddenException('Purchase invoice is outside your organization scope');
    }
    const po = invoice.po || await this.poRepo.findOne({ where: { id: invoice.poId } });
    (invoice as any).poTotalAmount = Number(po?.totalAmount || 0);
    (invoice as any).poReceivedAmount = Number(po?.receivedAmount || 0);
    (invoice as any).poInvoicedAmount = Number(po?.invoicedAmount || 0);
    (invoice as any).remainingAmount = Math.max(0, Math.round((Number(po?.totalAmount || 0) - Number(po?.invoicedAmount || 0)) * 100) / 100);
    return invoice;
  }

  async approve(id: string, companyId: string, userId?: string): Promise<PurchaseInvoice> {
    const invoice = await this.findOne(id, companyId);
    if (invoice.status !== 'DRAFT') throw new BadRequestException('Can only approve invoices in DRAFT status');
    invoice.status = 'APPROVED';
    invoice.approvedBy = userId || null;
    invoice.approvedAt = new Date();
    invoice.updatedBy = userId || null;
    return this.repo.save(invoice);
  }

  /**
   * ATOMIC, row-locked posting. Inside ONE transaction the invoice and its PO
   * are locked (FOR UPDATE) and re-checked, so a double click or two users can
   * never post the same invoice twice or both push the PO over its value.
   *
   * Accounting (base currency, PKR):
   *   DR 2010 GRN Clearing     accrued value of the received quantity billed
   *   DR/CR 5100 Purchases     price variance (invoice net - accrued value) and
   *                            any quantity billed without an accrual
   *   DR 1160 Input GST        tax
   *   CR 2000 Accounts Payable invoice total (tagged with the supplier)
   */
  async post(id: string, companyId: string, userId?: string): Promise<PurchaseInvoice> {
    await this.repo.manager.transaction(async (manager: EntityManager) => {
      const invRepo = manager.getRepository(PurchaseInvoice);
      const invoice = await invRepo.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!invoice) throw new NotFoundException(`Purchase invoice with ID '${id}' not found`);
      if (companyId && invoice.companyId !== companyId) {
        throw new ForbiddenException('Purchase invoice is outside your organization scope');
      }
      if (invoice.status !== 'APPROVED') throw new BadRequestException('Can only post invoices in APPROVED status');

      const poRepo = manager.getRepository(PurchaseOrder);
      const po = await poRepo.findOne({ where: { id: invoice.poId, companyId }, lock: { mode: 'pessimistic_write' } });
      if (!po) throw new NotFoundException(`Purchase order with ID '${invoice.poId}' not found in this company`);
      const lines = await manager.getRepository(PurchaseInvoiceLine).find({ where: { invoiceId: id } });

      const totalAmount = Number(invoice.totalAmount || 0);
      const taxAmount = Number(invoice.taxAmount || 0);
      const invoiceNet = round2(totalAmount - taxAmount);
      const poTotal = Number(po.totalAmount || 0);
      const currentInvoiced = Number(po.invoicedAmount || 0);
      const match = computeThreeWayMatch(
        totalAmount,
        currentInvoiced,
        poTotal,
        await this.receivedValue(po, manager),
        { invoiceNet, alreadyInvoicedNet: await this.alreadyInvoicedNet(po.id, id, manager) },
      );
      if (match.status === 'OVER_INVOICED') {
        throw new BadRequestException(`Cannot post an over-invoiced amount: ${match.notes}`);
      }
      if (lines.length > 0) {
        await this.validateLineThreeWayMatch(po.id, lines, id, manager);
      }

      // Foreign-currency invoices are converted at the invoice / PO rate.
      const currencyCode = normalizeCurrency(invoice.currencyCode || po.currencyCode);
      const rate = requireExchangeRate(currencyCode, `Purchase invoice ${invoice.invoiceCode}`, invoice.exchangeRate, po.exchangeRate);
      const poRate = Number(po.exchangeRate) > 0 ? Number(po.exchangeRate) : 1;
      const totalBase = toBase(totalAmount, rate);
      const taxBase = toBase(taxAmount, rate);
      const netBase = round4(totalBase - taxBase);

      // GRN Clearing matched by this invoice: accrued value of the received,
      // not-yet-invoiced quantity being billed - capped at the PO's open 2010.
      const positions = await this.loadPoLinePositions(po.id, poRate, id, manager);
      let clearing = 0;
      if (lines.length > 0) {
        for (const line of lines) {
          const qty = Number(line.quantity || 0);
          const pos =
            (line.poLineId ? positions.find((p) => p.id === line.poLineId) : undefined) ||
            positions.find((p) => p.itemId === line.itemId);
          if (!pos || qty <= 0) continue;
          const matchedQty = Math.min(qty, Math.max(0, pos.received - pos.invoicedQty));
          clearing += matchedQty * pos.accruedUnitBase;
          pos.invoicedQty += qty;
        }
      } else {
        clearing = netBase;
      }
      const openClearing = await this.openGrnClearingBase(companyId, po.id, id, manager);
      const grnClearingAmount = round2(Math.max(0, Math.min(clearing, openClearing)));
      const priceVarianceAmount = round2(netBase - grnClearingAmount);

      const proposedInvoiced = round2(currentInvoiced + totalAmount);
      const nextPoStatus = proposedInvoiced >= poTotal - MATCH_EPSILON ? 'FULLY_INVOICED' : (po.status as string);
      await poRepo.update(po.id, { invoicedAmount: proposedInvoiced, status: nextPoStatus });

      const poLineRepo = manager.getRepository(PurchaseOrderLine);
      for (const invLine of lines) {
        if (!invLine.poLineId) continue;
        const poLine = await poLineRepo.findOne({ where: { id: invLine.poLineId } });
        if (poLine) {
          await poLineRepo.update(poLine.id, {
            invoicedQuantity: Number(poLine.invoicedQuantity || 0) + Number(invLine.quantity || 0),
          });
        }
      }

      await invRepo.update(invoice.id, {
        status: 'POSTED',
        postedBy: userId || null,
        postedAt: new Date(),
        matchingStatus: match.status,
        varianceAmount: match.variance,
        varianceNotes: match.notes,
        currencyCode,
        exchangeRate: rate,
        grnClearingAmount,
        priceVarianceAmount,
        updatedBy: userId || null,
      } as any);

      await this.autoPosting.postPurchaseInvoice(
        companyId,
        invoice.invoiceCode,
        invoice.id,
        totalBase,
        userId,
        manager,
        {
          subtotal: netBase,
          taxAmount: taxBase,
          grnClearingAmount,
          supplierId: invoice.supplierId,
          entryDate: invoice.invoiceDate ? new Date(invoice.invoiceDate) : new Date(),
        },
      );
    });

    return this.findOne(id, companyId);
  }

  async cancel(id: string, companyId: string, userId?: string): Promise<PurchaseInvoice> {
    const invoice = await this.findOne(id, companyId);
    if (invoice.status === 'POSTED') throw new BadRequestException('Cannot cancel a posted invoice');
    if (Number(invoice.paidAmount || 0) > MATCH_EPSILON) {
      throw new BadRequestException('Cannot cancel an invoice that already has payments recorded against it.');
    }
    invoice.status = 'CANCELLED';
    invoice.updatedBy = userId || null;
    return this.repo.save(invoice);
  }

  /** Next SPAY-YYYY-NNNNN number for the company (unique constraint is the final guard). */
  private async nextPaymentNumber(manager: EntityManager, companyId: string, paymentDate: string): Promise<string> {
    const prefix = `SPAY-${paymentDate.slice(0, 4)}-`;
    const rows = await manager.query(
      `SELECT payment_number FROM supplier_payments
        WHERE company_id = $1 AND payment_number LIKE $2
        ORDER BY payment_number DESC LIMIT 1`,
      [companyId, `${prefix}%`],
    );
    const last = Number(String(rows?.[0]?.payment_number || '').slice(prefix.length)) || 0;
    return `${prefix}${String(last + 1).padStart(5, '0')}`;
  }

  /**
   * Record a supplier payment - ONE transaction, invoice row locked so two
   * concurrent payments can never both pass the outstanding-balance check.
   * Only APPROVED or POSTED invoices can be paid. Every payment is persisted
   * in supplier_payments (the Supplier Ledger) together with its AP / bank /
   * WHT journal, converted to the base currency (PKR).
   */
  async recordPayment(
    id: string,
    amount: number,
    companyId: string,
    userId?: string,
    paymentOpts?: {
      bankAccountId?: string | null;
      paymentMode?: string | null;
      whtAmount?: number;
      chequeNumber?: string | null;
      chequeDate?: string | null;
      divisionId?: string | null;
      paymentDate?: string | null;
      reference?: string | null;
      notes?: string | null;
    },
  ): Promise<PurchaseInvoice> {
    const payAmount = round2(Number(amount));
    if (!(payAmount > 0)) throw new BadRequestException('Payment amount must be greater than zero');
    const wht = round2(Number(paymentOpts?.whtAmount || 0));
    if (wht < 0 || wht > payAmount) {
      throw new BadRequestException('Withholding tax must be between zero and the payment amount.');
    }

    await this.repo.manager.transaction(async (manager: EntityManager) => {
      const invRepo = manager.getRepository(PurchaseInvoice);
      const invoice = await invRepo.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!invoice) throw new NotFoundException(`Purchase invoice with ID '${id}' not found`);
      if (companyId && invoice.companyId !== companyId) {
        throw new ForbiddenException('Purchase invoice is outside your organization scope');
      }
      if (invoice.status === 'CANCELLED') throw new BadRequestException('Cannot record payment for a cancelled invoice');
      if (!['APPROVED', 'POSTED'].includes(String(invoice.status))) {
        throw new BadRequestException('Payments can only be recorded against APPROVED or POSTED invoices.');
      }
      const balance = round2(Number(invoice.totalAmount || 0) - Number(invoice.paidAmount || 0));
      if (payAmount > balance + 0.005) {
        throw new BadRequestException(`Payment amount exceeds the outstanding balance (${balance.toFixed(2)}).`);
      }

      const po = invoice.poId ? await manager.getRepository(PurchaseOrder).findOne({ where: { id: invoice.poId } }) : null;
      const currencyCode = normalizeCurrency(invoice.currencyCode || po?.currencyCode);
      const rate = requireExchangeRate(currencyCode, `Purchase invoice ${invoice.invoiceCode}`, invoice.exchangeRate, po?.exchangeRate);

      const newPaid = round2(Number(invoice.paidAmount || 0) + payAmount);
      const paymentStatus = newPaid >= Number(invoice.totalAmount) - 0.005 ? 'PAID' : 'PARTIAL';
      await invRepo.update(invoice.id, { paidAmount: newPaid, paymentStatus, updatedBy: userId || null });

      const paymentDate = (paymentOpts?.paymentDate || new Date().toISOString()).slice(0, 10);
      const journal: any = await this.autoPosting.postSupplierPayment(
        companyId,
        invoice.invoiceCode,
        invoice.id,
        toBase(payAmount, rate),
        userId,
        manager,
        {
          bankAccountId: paymentOpts?.bankAccountId || null,
          paymentMode: paymentOpts?.paymentMode || 'CASH',
          whtAmount: toBase(wht, rate),
          chequeNumber: paymentOpts?.chequeNumber || null,
          chequeDate: paymentOpts?.chequeDate ? new Date(paymentOpts.chequeDate) : null,
          divisionId: paymentOpts?.divisionId || null,
          supplierId: invoice.supplierId,
          entryDate: new Date(`${paymentDate}T00:00:00`),
        },
      );

      const payRepo = manager.getRepository(SupplierPayment);
      await payRepo.save(payRepo.create({
        companyId: invoice.companyId,
        supplierId: invoice.supplierId,
        invoiceId: invoice.id,
        paymentNumber: await this.nextPaymentNumber(manager, invoice.companyId, paymentDate),
        paymentDate,
        currencyCode,
        exchangeRate: rate,
        amount: payAmount,
        amountBase: round2(toBase(payAmount, rate)),
        whtAmount: wht,
        paymentMode: paymentOpts?.paymentMode || 'CASH',
        bankAccountId: paymentOpts?.bankAccountId || null,
        chequeNumber: paymentOpts?.chequeNumber || null,
        chequeDate: paymentOpts?.chequeDate ? paymentOpts.chequeDate.slice(0, 10) : null,
        reference: paymentOpts?.reference || null,
        notes: paymentOpts?.notes || null,
        journalId: journal?.id || null,
        status: 'POSTED',
        createdBy: userId || null,
        updatedBy: userId || null,
      }));
    });

    return this.findOne(id, companyId);
  }
}
