import { Inject, Injectable, Logger, NotFoundException, Optional, forwardRef } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, EntityManager } from 'typeorm';
import { FinanceAutoPostingService } from '../../finance/services/finance-auto-posting.service';
import { recordActivityLog } from '../../../common/utils/activity-log.util';
import { JournalType } from '../../finance/entities/finance-journal.entity';
import { CustomerLedgerEntry, CustomerDocumentType } from '../entities/customer-ledger.entity';
import { Customer } from '../entities/customer.entity';

export interface LedgerFilterOptions {
  fromDate?: string;
  toDate?: string;
  documentType?: CustomerDocumentType | string;
  divisionId?: string;
  search?: string;
  page?: number;
  limit?: number;
}

export interface CustomerAgingBuckets {
  current: number;
  days1to30: number;
  days31to60: number;
  days61to90: number;
  days90Plus: number;
  totalOpenBalance: number;
  overdueAmount: number;
  overdueInvoiceCount: number;
  openInvoiceCount: number;
  /** Ledger debits not tied to an open invoice (opening balances, debit notes). Counted in Current. */
  unappliedDebits: number;
  /** Ledger credits not applied to an invoice (unallocated advances, excess credit notes). Negative. */
  unappliedCredits: number;
}

/** Invoice statuses that are posted to the customer ledger and therefore age. Pending/draft never age. */
export const POSTED_INVOICE_STATUSES = ['posted', 'partial', 'partially_paid', 'paid', 'settled', 'overdue'];

export interface CustomerLedgerSummary {
  customerId: string;
  customerCode: string;
  customerName: string;
  currency: string;
  /** Balance brought forward when fromDate is set; otherwise the sum of opening-balance documents. */
  openingBalance: number;
  /** Net of all rows before fromDate (0 when no fromDate). */
  openingBalanceBroughtForward: number;
  /** Balance at the end of the selected period. */
  closingBalance: number;
  /** Customer's balance across all dates and divisions. */
  fullBalance: number;
  totalInvoiced: number;
  totalDebitNotes: number;
  totalReceiptsAndAdvances: number;
  totalReturnsAndCredits: number;
  unadjustedAdvanceBalance: number;
  netReceivableBalance: number;
  totalDebit: number;
  totalCredit: number;
  outstandingBalance: number;
  balanceType: 'DEBIT' | 'CREDIT' | 'ZERO';
  lastTransactionDate: Date | null;
  transactionCount: number;
  creditLimit: number;
  creditDays: number;
  paymentTerms: string;
  creditHold: boolean;
  creditHoldReason: string | null;
  aging: CustomerAgingBuckets;
  openInvoices: any[];
  availableAdvances: any[];
}

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;
const round4 = (n: number): number => Math.round((Number(n) || 0) * 10000) / 10000;

/**
 * Normalises a ledger transaction_date (a DATE column, which the pg driver
 * returns as a local-midnight Date) to YYYY-MM-DD without a UTC shift.
 */
export function toLedgerDay(value: Date | string | null | undefined): string {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

@Injectable()
export class CustomerLedgerService {
  private readonly logger = new Logger(CustomerLedgerService.name);

  constructor(
    @InjectRepository(CustomerLedgerEntry)
    private readonly ledgerRepo: Repository<CustomerLedgerEntry>,
    @InjectRepository(Customer)
    private readonly customerRepo: Repository<Customer>,
    @Optional()
    @Inject(forwardRef(() => FinanceAutoPostingService))
    private readonly autoPosting?: FinanceAutoPostingService,
  ) {}

  /**
   * Recompute and persist sequential running_balance on every ledger row for a customer.
   */
  async recalculateRunningBalances(
    customerId: string,
    companyId: string,
    manager?: EntityManager,
  ): Promise<void> {
    const ledgerRepo = manager ? manager.getRepository(CustomerLedgerEntry) : this.ledgerRepo;
    if (typeof ledgerRepo.find !== 'function') return;

    const all = await Promise.resolve(
      ledgerRepo.find({
        where: { customerId, companyId },
        order: { transactionDate: 'ASC', createdAt: 'ASC' },
      }),
    ).catch(() => [] as CustomerLedgerEntry[]);

    if (!all || all.length === 0) return;

    let running = 0;
    const toUpdate: CustomerLedgerEntry[] = [];
    for (const row of all) {
      running = round4(running + (Number(row.debit) || 0) - (Number(row.credit) || 0));
      if (Math.abs((Number(row.runningBalance) || 0) - running) > 0.0001) {
        row.runningBalance = running;
        toUpdate.push(row);
      }
    }
    if (toUpdate.length > 0 && typeof ledgerRepo.save === 'function') {
      await ledgerRepo.save(toUpdate);
    }
  }

  private async fetchCustomerAgingAndOpenDocs(
    customerId: string,
    companyId: string,
    netLedgerBalance: number,
  ): Promise<{
    aging: CustomerAgingBuckets;
    unadjustedAdvanceBalance: number;
    openInvoices: any[];
    availableAdvances: any[];
    divisionMap: Map<string, string>;
  }> {
    const emptyAging: CustomerAgingBuckets = {
      current: 0,
      days1to30: 0,
      days31to60: 0,
      days61to90: 0,
      days90Plus: 0,
      totalOpenBalance: 0,
      overdueAmount: 0,
      overdueInvoiceCount: 0,
      openInvoiceCount: 0,
      unappliedDebits: 0,
      unappliedCredits: 0,
    };
    const divisionMap = new Map<string, string>();

    if (typeof this.ledgerRepo.manager?.query !== 'function') {
      return {
        aging: emptyAging,
        unadjustedAdvanceBalance: 0,
        openInvoices: [],
        availableAdvances: [],
        divisionMap,
      };
    }

    try {
      const [divRows, openInvRows, advRows]: [any[], any[], any[]] = await Promise.all([
        Promise.resolve(this.ledgerRepo.manager.query(`SELECT id, name FROM public.divisions`)).catch(() => []),
        Promise.resolve(this.ledgerRepo.manager.query(
          `SELECT si.id,
                  si.invoice_no,
                  si.invoice_date,
                  si.due_date,
                  si.payment_terms,
                  si.division_id,
                  si.sales_order_id,
                  so.order_number AS soc_number,
                  so.customer_po AS customer_po,
                  si.delivery_number,
                  si.gate_pass_number,
                  si.total_amount,
                  si.paid_amount,
                  si.balance,
                  si.status,
                  d.name AS division_name
           FROM erp_sales.sales_invoices si
           LEFT JOIN erp_sales.sales_orders so ON so.id = si.sales_order_id
           LEFT JOIN public.divisions d ON d.id = COALESCE(si.division_id, so.division_id)
           WHERE si.company_id = $1
             AND si.customer_id = $2
             AND si.deleted_at IS NULL
             AND LOWER(COALESCE(si.status, 'pending')) = ANY($3::text[])
           ORDER BY COALESCE(si.due_date, si.invoice_date) ASC, si.created_at ASC`,
          [companyId, customerId, POSTED_INVOICE_STATUSES],
        )).catch(() => []),
        Promise.resolve(this.ledgerRepo.manager.query(
          `SELECT r.id,
                  r.receipt_number,
                  r.receipt_date,
                  r.division_id,
                  d.name AS division_name,
                  r.soc_number,
                  r.po_reference,
                  r.payment_mode,
                  r.receipt_type,
                  r.cheque_number,
                  r.clearance_status,
                  r.amount,
                  r.allocated_amount,
                  r.unallocated_advance_amount,
                  r.remarks
           FROM erp_sales.customer_receipts r
           LEFT JOIN public.divisions d ON d.id = r.division_id
           WHERE r.company_id = $1
             AND r.customer_id = $2
             AND r.deleted_at IS NULL
             AND r.status = 'POSTED'
             AND COALESCE(r.clearance_status, 'CLEARED') <> 'BOUNCED'
             AND COALESCE(r.unallocated_advance_amount, 0) > 0
           ORDER BY r.receipt_date ASC, r.created_at ASC`,
          [companyId, customerId],
        )).catch(() => []),
      ]);

      for (const d of divRows || []) {
        divisionMap.set(d.id, d.name);
      }

      const todayUtc = new Date();
      const todayDay = Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth(), todayUtc.getUTCDate());

      const aging: CustomerAgingBuckets = { ...emptyAging };
      const openInvoices: any[] = [];

      for (const inv of openInvRows || []) {
        const total = round2(Number(inv.total_amount) || 0);
        const paid = round2(Number(inv.paid_amount) || 0);
        const balance = round2(
          inv.balance !== undefined && inv.balance !== null ? Number(inv.balance) : Math.max(0, total - paid),
        );
        const refDateRaw = inv.due_date || inv.invoice_date;
        const refDate = refDateRaw ? new Date(refDateRaw) : todayUtc;
        const refDay = Date.UTC(refDate.getUTCFullYear(), refDate.getUTCMonth(), refDate.getUTCDate());
        const daysOverdue = balance > 0 ? Math.max(0, Math.floor((todayDay - refDay) / 86400000)) : 0;

        const mapped = {
          id: inv.id,
          invoiceNo: inv.invoice_no,
          invoiceDate: inv.invoice_date ? String(inv.invoice_date).slice(0, 10) : null,
          dueDate: inv.due_date ? String(inv.due_date).slice(0, 10) : null,
          paymentTerms: inv.payment_terms || 'Cash / Immediate',
          divisionId: inv.division_id || null,
          divisionName: inv.division_name || null,
          socNumber: inv.soc_number || null,
          customerPo: inv.customer_po || null,
          deliveryNumber: inv.delivery_number || null,
          gatePassNumber: inv.gate_pass_number || null,
          totalAmount: total,
          paidAmount: paid,
          balance,
          status: inv.status,
          daysOverdue,
        };

        if (balance > 0) {
          openInvoices.push(mapped);
          aging.openInvoiceCount += 1;
          aging.totalOpenBalance = round2(aging.totalOpenBalance + balance);
          if (daysOverdue <= 0) {
            aging.current = round2(aging.current + balance);
          } else {
            aging.overdueInvoiceCount += 1;
            aging.overdueAmount = round2(aging.overdueAmount + balance);
            if (daysOverdue <= 30) aging.days1to30 = round2(aging.days1to30 + balance);
            else if (daysOverdue <= 60) aging.days31to60 = round2(aging.days31to60 + balance);
            else if (daysOverdue <= 90) aging.days61to90 = round2(aging.days61to90 + balance);
            else aging.days90Plus = round2(aging.days90Plus + balance);
          }
        }
      }

      // Reconcile aging to the ledger. Whatever the ledger holds beyond the open
      // invoices is either an un-invoiced debit (opening balance, debit note),
      // counted in Current, or an unapplied credit (unallocated advance, excess
      // credit note), shown as a negative line. Aging total = ledger balance.
      const residual = round2(netLedgerBalance - aging.totalOpenBalance);
      if (residual > 0.005) {
        aging.unappliedDebits = residual;
        aging.current = round2(aging.current + residual);
      } else if (residual < -0.005) {
        aging.unappliedCredits = residual;
      }
      aging.totalOpenBalance = round2(aging.totalOpenBalance + residual);

      const availableAdvances = (advRows || []).map((r: any) => ({
        id: r.id,
        receiptNumber: r.receipt_number,
        receiptDate: r.receipt_date ? String(r.receipt_date).slice(0, 10) : null,
        divisionId: r.division_id || null,
        divisionName: r.division_name || null,
        socNumber: r.soc_number || null,
        poReference: r.po_reference || null,
        paymentMode: r.payment_mode,
        receiptType: r.receipt_type,
        chequeNumber: r.cheque_number || null,
        clearanceStatus: r.clearance_status || 'CLEARED',
        amount: round2(Number(r.amount) || 0),
        allocatedAmount: round2(Number(r.allocated_amount) || 0),
        unallocatedAdvanceAmount: round2(Number(r.unallocated_advance_amount) || 0),
        remarks: r.remarks || null,
      }));

      const unadjustedAdvanceBalance = round2(
        availableAdvances.reduce((s, r) => s + r.unallocatedAdvanceAmount, 0),
      );

      return {
        aging,
        unadjustedAdvanceBalance,
        openInvoices,
        availableAdvances,
        divisionMap,
      };
    } catch (err: any) {
      this.logger.warn(`Could not load customer aging/open docs: ${err?.message || err}`);
      return {
        aging: emptyAging,
        unadjustedAdvanceBalance: 0,
        openInvoices: [],
        availableAdvances: [],
        divisionMap,
      };
    }
  }

  async getLedger(
    customerId: string,
    companyId: string,
    options: LedgerFilterOptions = {},
  ): Promise<{ data: any[]; total: number; summary: CustomerLedgerSummary }> {
    const customer = await this.customerRepo.findOne({
      where: { id: customerId, companyId },
    });
    if (!customer) {
      throw new NotFoundException(`Customer with ID '${customerId}' not found in this company`);
    }

    const { fromDate, toDate, documentType, divisionId, search, page = 1, limit = 100 } = options;

    // Load every row for the customer once. Running balances are always
    // computed over the full chronological history so that date, type and
    // search filters only hide rows: they never restart the balance at zero.
    const qb = this.ledgerRepo.createQueryBuilder('l')
      .where('l.customerId = :customerId', { customerId })
      .andWhere('l.companyId = :companyId', { companyId });
    qb.orderBy('l.transactionDate', 'ASC');
    qb.addOrderBy('l.createdAt', 'ASC');
    const allRows = (await qb.getMany()) || [];

    // Customer's true balance across all divisions and dates (used for aging).
    const fullBalance = round2(allRows.reduce((s, r) => s + (Number(r.debit) || 0) - (Number(r.credit) || 0), 0));

    const from = fromDate ? String(fromDate).slice(0, 10) : null;
    const to = toDate ? String(toDate).slice(0, 10) : null;
    const scoped = divisionId ? allRows.filter((r) => r.divisionId === divisionId) : allRows;

    // Opening Balance Brought Forward = net of every scoped row before fromDate.
    let broughtForward = 0;
    const periodRows: CustomerLedgerEntry[] = [];
    for (const r of scoped) {
      const day = toLedgerDay(r.transactionDate);
      if (from && day < from) {
        broughtForward = round4(broughtForward + (Number(r.debit) || 0) - (Number(r.credit) || 0));
        continue;
      }
      if (to && day > to) continue;
      periodRows.push(r);
    }

    let running = broughtForward;
    let openingBalanceDocs = 0;
    let totalInvoiced = 0;
    let totalDebitNotes = 0;
    let totalReceiptsAndAdvances = 0;
    let totalReturnsAndCredits = 0;
    let totalDebit = 0;
    let totalCredit = 0;

    for (const entry of periodRows) {
      const debit = Number(entry.debit) || 0;
      const credit = Number(entry.credit) || 0;
      running = round4(running + debit - credit);
      entry.runningBalance = running;
      totalDebit = round4(totalDebit + debit);
      totalCredit = round4(totalCredit + credit);

      switch (entry.documentType) {
        case CustomerDocumentType.OPENING_BALANCE:
          openingBalanceDocs = round2(openingBalanceDocs + debit - credit);
          break;
        case CustomerDocumentType.SALES_INVOICE:
          totalInvoiced = round2(totalInvoiced + debit);
          break;
        case CustomerDocumentType.DEBIT_NOTE:
          totalDebitNotes = round2(totalDebitNotes + debit);
          break;
        case CustomerDocumentType.CUSTOMER_PAYMENT:
        case CustomerDocumentType.ADVANCE_RECEIPT:
          totalReceiptsAndAdvances = round2(totalReceiptsAndAdvances + credit);
          break;
        case CustomerDocumentType.CREDIT_NOTE:
        case CustomerDocumentType.SALES_RETURN:
          totalReturnsAndCredits = round2(totalReturnsAndCredits + credit);
          break;
        default:
          break;
      }
    }

    // Type / search filters only hide rows; each visible row keeps its true running balance.
    const typeFilter = documentType && String(documentType).toUpperCase() !== 'ALL' ? String(documentType) : null;
    const term = search && String(search).trim() ? String(search).trim().toLowerCase() : null;
    const computedEntries = periodRows.filter((e) => {
      if (typeFilter && e.documentType !== typeFilter) return false;
      if (term) {
        const hay = [e.documentNumber, e.reference, e.socNumber, e.poReference, e.notes]
          .map((v) => String(v || '').toLowerCase())
          .join(' ');
        if (!hay.includes(term)) return false;
      }
      return true;
    });

    // Closing balance of the selected period (equals the full balance when unfiltered).
    const outstanding = round4(running);
    const openingBalance = from ? round2(broughtForward) : openingBalanceDocs;
    const lastEntry = periodRows[periodRows.length - 1];

    const { aging, unadjustedAdvanceBalance, openInvoices, availableAdvances, divisionMap } =
      await this.fetchCustomerAgingAndOpenDocs(customerId, companyId, fullBalance);

    const openInvMap = new Map(openInvoices.map((inv) => [inv.invoiceNo, inv]));
    const todayUtc = new Date();
    const todayDay = Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth(), todayUtc.getUTCDate());

    const enrichedEntries = computedEntries.map((e: any) => {
      const openInv = openInvMap.get(e.documentNumber);
      let overdueDays = 0;
      if (e.documentType === CustomerDocumentType.SALES_INVOICE && e.dueDate && (openInv ? openInv.balance > 0 : true)) {
        const due = new Date(e.dueDate);
        const dueDay = Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate());
        overdueDays = Math.max(0, Math.floor((todayDay - dueDay) / 86400000));
      }
      return {
        ...e,
        divisionName: e.divisionId ? divisionMap.get(e.divisionId) || null : openInv?.divisionName || null,
        overdueDays: openInv ? openInv.daysOverdue : overdueDays,
        invoiceStatus: openInv?.status || (e.documentType === CustomerDocumentType.SALES_INVOICE && openInv === undefined ? 'Settled' : null),
      };
    });

    const total = enrichedEntries.length;
    const startIndex = (page - 1) * limit;
    const paginatedData = enrichedEntries.slice(startIndex, startIndex + limit);

    const summary: CustomerLedgerSummary = {
      customerId: customer.id,
      customerCode: customer.customerCode,
      customerName: customer.name,
      currency: customer.currencyCode || 'PKR',
      openingBalance,
      openingBalanceBroughtForward: round2(broughtForward),
      closingBalance: round2(outstanding),
      fullBalance,
      totalInvoiced,
      totalDebitNotes,
      totalReceiptsAndAdvances,
      totalReturnsAndCredits,
      unadjustedAdvanceBalance,
      netReceivableBalance: round2(outstanding),
      totalDebit,
      totalCredit,
      outstandingBalance: outstanding,
      balanceType: outstanding > 0 ? 'DEBIT' : outstanding < 0 ? 'CREDIT' : 'ZERO',
      lastTransactionDate: lastEntry ? lastEntry.transactionDate : null,
      transactionCount: total,
      creditLimit: Number(customer.creditLimit) || 0,
      creditDays: Number(customer.creditDays) || 0,
      paymentTerms: customer.paymentTerms || (Number(customer.creditDays) > 0 ? `Net ${customer.creditDays} Days` : 'Cash / Immediate'),
      creditHold: Boolean(customer.creditHold),
      creditHoldReason: customer.creditHoldReason || null,
      aging,
      openInvoices,
      availableAdvances,
    };

    return { data: paginatedData, total, summary };
  }

  async getSummary(customerId: string, companyId: string): Promise<CustomerLedgerSummary> {
    const { summary } = await this.getLedger(customerId, companyId, { limit: 1000 });
    return summary;
  }

  async getAgingAnalysis(customerId: string, companyId: string): Promise<CustomerAgingBuckets> {
    const { summary } = await this.getLedger(customerId, companyId, { limit: 1000 });
    return summary.aging;
  }

  async recordEntry(
    companyId: string,
    customerId: string,
    dto: {
      transactionDate: Date | string;
      documentType: CustomerDocumentType;
      documentNumber: string;
      reference?: string;
      debit?: number;
      credit?: number;
      currency?: string;
      dueDate?: Date | string | null;
      paymentTerms?: string | null;
      status?: string;
      divisionId?: string | null;
      salesOrderId?: string | null;
      socNumber?: string | null;
      poReference?: string | null;
      paymentMode?: string | null;
      receiptId?: string | null;
      salesInvoiceId?: string | null;
      notes?: string;
    },
    userId?: string,
    manager?: EntityManager,
  ): Promise<CustomerLedgerEntry> {
    const custRepo = manager ? manager.getRepository(Customer) : this.customerRepo;
    const ledgerRepo = manager ? manager.getRepository(CustomerLedgerEntry) : this.ledgerRepo;
    const customer = await custRepo.findOne({
      where: { id: customerId, companyId },
    });
    if (!customer) {
      throw new NotFoundException(`Customer with ID '${customerId}' not found`);
    }

    const entry = ledgerRepo.create({
      companyId,
      customerId,
      transactionDate: new Date(dto.transactionDate),
      documentType: dto.documentType,
      documentNumber: dto.documentNumber,
      reference: dto.reference || null,
      debit: round4(Number(dto.debit) || 0),
      credit: round4(Number(dto.credit) || 0),
      currency: dto.currency || customer.currencyCode || 'PKR',
      dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
      paymentTerms: dto.paymentTerms || customer.paymentTerms || null,
      status: dto.status || 'POSTED',
      divisionId: dto.divisionId || customer.divisionId || null,
      salesOrderId: dto.salesOrderId || null,
      socNumber: dto.socNumber || null,
      poReference: dto.poReference || null,
      paymentMode: dto.paymentMode || null,
      receiptId: dto.receiptId || null,
      salesInvoiceId: dto.salesInvoiceId || null,
      notes: dto.notes || null,
      createdBy: userId || null,
      updatedBy: userId || null,
    });

    const saved = await ledgerRepo.save(entry);
    await this.recalculateRunningBalances(customerId, companyId, manager);

    if (entry.debit > 0) {
      customer.totalRevenue = round4((Number(customer.totalRevenue) || 0) + Number(entry.debit));
      await custRepo.save(customer);
    }

    return saved;
  }

  /**
   * Admin Override Edit of a posted sales invoice: re-state the invoice's
   * SALES_INVOICE debit row at the new total, re-run running balances and
   * move customer.totalRevenue by the difference. Returns the previous debit,
   * or null when the invoice has no ledger row (nothing was changed).
   */
  async restateInvoiceDebit(
    companyId: string,
    salesInvoiceId: string,
    newDebit: number,
    userId?: string | null,
    manager?: EntityManager,
    note?: string,
  ): Promise<number | null> {
    const ledgerRepo = manager ? manager.getRepository(CustomerLedgerEntry) : this.ledgerRepo;
    const custRepo = manager ? manager.getRepository(Customer) : this.customerRepo;
    // After an Admin cancel + reopen the invoice has several SALES_INVOICE rows
    // (original debit, REV- credit, re-posted debit); restate the live debit.
    const rows = await ledgerRepo.find({
      where: { companyId, salesInvoiceId, documentType: CustomerDocumentType.SALES_INVOICE },
      order: { createdAt: 'DESC' },
    });
    const row = rows.find((r) => (Number(r.debit) || 0) > 0);
    if (!row) return null;
    const previous = Number(row.debit) || 0;
    const next = round4(newDebit);
    if (Math.abs(previous - next) < 0.0001) return previous;

    row.debit = next;
    row.updatedBy = userId || null;
    if (note) row.notes = row.notes ? `${row.notes} | ${note}` : note;
    await ledgerRepo.save(row);
    await this.recalculateRunningBalances(row.customerId, companyId, manager);

    const customer = await custRepo.findOne({ where: { id: row.customerId, companyId } });
    if (customer) {
      customer.totalRevenue = round4((Number(customer.totalRevenue) || 0) + (next - previous));
      await custRepo.save(customer);
    }
    return previous;
  }

  async recordOpeningBalance(
    companyId: string,
    customerId: string,
    amount: number,
    type: 'DEBIT' | 'CREDIT' = 'DEBIT',
    userId?: string,
  ): Promise<CustomerLedgerEntry> {
    const customer = await this.customerRepo.findOne({
      where: { id: customerId, companyId },
    });
    if (!customer) throw new NotFoundException(`Customer '${customerId}' not found`);

    const docNum = `OB-${customer.customerCode}`;
    const safeAmount = round4(Math.abs(Number(amount) || 0));

    // Ledger row and its GL journal are written in one transaction so the
    // customer ledger and GL Accounts Receivable (1100) never drift apart.
    const work = async (manager?: EntityManager): Promise<CustomerLedgerEntry> => {
      const ledgerRepo = manager ? manager.getRepository(CustomerLedgerEntry) : this.ledgerRepo;
      const existing = await ledgerRepo.findOne({
        where: { companyId, customerId, documentNumber: docNum },
      });
      let saved: CustomerLedgerEntry;
      if (existing) {
        existing.debit = type === 'DEBIT' ? safeAmount : 0;
        existing.credit = type === 'CREDIT' ? safeAmount : 0;
        existing.updatedBy = userId || null;
        saved = await ledgerRepo.save(existing);
        await this.recalculateRunningBalances(customerId, companyId, manager);
      } else {
        saved = await this.recordEntry(
          companyId,
          customerId,
          {
            transactionDate: customer.customerSince || new Date(),
            documentType: CustomerDocumentType.OPENING_BALANCE,
            documentNumber: docNum,
            reference: 'Initial Opening Balance Migration',
            debit: type === 'DEBIT' ? safeAmount : 0,
            credit: type === 'CREDIT' ? safeAmount : 0,
            currency: customer.currencyCode || 'PKR',
            notes: `Opening balance (${type}) recorded for customer ${customer.name}`,
          },
          userId,
          manager,
        );
      }
      const previous = existing ? `previous ${Number(existing.debit) > 0 ? "DEBIT" : "CREDIT"} Rs ${Math.max(Number(existing.debit) || 0, Number(existing.credit) || 0).toLocaleString()}` : "none";
      const glDelta = await this.syncOpeningBalanceGl(companyId, customerId, userId, manager);
      await recordActivityLog(manager, {
        actorId: userId,
        action: existing ? "OPENING_BALANCE_UPDATED" : "OPENING_BALANCE_RECORDED",
        targetType: "CUSTOMER",
        targetId: customerId,
        targetName: customer.customerCode,
        details:
          `Opening balance ${docNum} for ${customer.name} set to ${type} Rs ${safeAmount.toLocaleString()} (${previous}). ` +
          `GL opening balance journal posted: Rs ${Number(glDelta || 0).toLocaleString()} (DR 1100 / CR 3900).`,
      });
      return saved;
    };

    const txManager: any = (this.ledgerRepo as any).manager;
    if (txManager && typeof txManager.transaction === 'function') {
      return txManager.transaction((m: EntityManager) => work(m));
    }
    return work();
  }

  /**
   * Brings the GL in line with the customer's opening-balance ledger rows.
   * Compares the customer's OPENING_BALANCE ledger net with what is already
   * posted to AR 1100 under reference CUSTOMER_OPENING_BALANCE for this
   * customer, and posts the difference (DR 1100 / CR 3900 Opening Balance
   * Equity, or the reverse). Idempotent: a second call posts nothing.
   * Returns the amount posted (0 when already in step, null when the GL is not wired).
   */
  async syncOpeningBalanceGl(
    companyId: string,
    customerId: string,
    userId?: string | null,
    manager?: EntityManager,
  ): Promise<number | null> {
    const mgr: any = manager || (this.ledgerRepo as any).manager;
    if (!this.autoPosting || !mgr || typeof mgr.query !== 'function') return null;

    const [ledRows, glRows]: [any[], any[]] = await Promise.all([
      mgr.query(
        `SELECT COALESCE(SUM(debit - credit), 0) AS net, MIN(transaction_date) AS first_date, MAX(division_id::text) AS division_id
         FROM public.customer_ledger
         WHERE company_id = $1 AND customer_id = $2 AND document_type = 'OPENING_BALANCE'`,
        [companyId, customerId],
      ),
      mgr.query(
        `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS net
         FROM public.finance_journal_lines l
         JOIN public.finance_journals j ON j.id = l.journal_id AND j.status = 'POSTED'
         JOIN public.finance_accounts fa ON fa.id = l.account_id
         WHERE j.company_id = $1 AND j.reference_type = 'CUSTOMER_OPENING_BALANCE'
           AND j.party_id = $2 AND fa.account_code = '1100'`,
        [companyId, customerId],
      ),
    ]);
    const ledgerNet = round2(Number(ledRows?.[0]?.net) || 0);
    const glNet = round2(Number(glRows?.[0]?.net) || 0);
    const delta = round2(ledgerNet - glNet);
    if (Math.abs(delta) < 0.01) return 0;

    const abs = Math.abs(delta);
    const entryDate = ledRows?.[0]?.first_date ? new Date(ledRows[0].first_date) : new Date();
    await this.autoPosting.postAutoJournal({
      companyId,
      journalType: JournalType.GENERAL,
      voucherType: 'JV',
      entryDate,
      description: `Customer opening balance ${delta > 0 ? 'posted' : 'reduced'} (Rs ${abs.toLocaleString()})`,
      referenceType: 'CUSTOMER_OPENING_BALANCE',
      referenceId: customerId,
      divisionId: ledRows?.[0]?.division_id || null,
      partyType: 'CUSTOMER',
      partyId: customerId,
      actorId: userId || undefined,
      manager,
      lines:
        delta > 0
          ? [
              { accountCode: '1100', debit: abs, credit: 0, description: 'Accounts Receivable - customer opening balance' },
              { accountCode: '3900', accountCodes: ['3900', '3100'], debit: 0, credit: abs, description: 'Opening Balance Equity' },
            ]
          : [
              { accountCode: '3900', accountCodes: ['3900', '3100'], debit: abs, credit: 0, description: 'Opening Balance Equity' },
              { accountCode: '1100', debit: 0, credit: abs, description: 'Accounts Receivable - customer opening balance reduced' },
            ],
    });
    return delta;
  }

  /**
   * Company-wide AR reconciliation:
   *   Customer Ledger (sub-ledger) = GL AR 1100 − GL Customer Advances 2100.
   * Also lists customers whose opening balances are not yet posted to the GL.
   */
  async getArReconciliation(companyId: string) {
    const mgr: any = (this.ledgerRepo as any).manager;
    const [subRows, glRows, obRows]: [any[], any[], any[]] = await Promise.all([
      mgr.query(
        `SELECT COALESCE(SUM(debit - credit), 0) AS net,
                COALESCE(SUM(debit - credit) FILTER (WHERE document_type = 'OPENING_BALANCE'), 0) AS opening
         FROM public.customer_ledger WHERE company_id = $1`,
        [companyId],
      ),
      mgr.query(
        `SELECT fa.account_code, COALESCE(SUM(l.debit - l.credit), 0) AS net
         FROM public.finance_journal_lines l
         JOIN public.finance_journals j ON j.id = l.journal_id AND j.status = 'POSTED'
         JOIN public.finance_accounts fa ON fa.id = l.account_id
         WHERE j.company_id = $1 AND fa.account_code IN ('1100', '2100', '2050')
         GROUP BY fa.account_code`,
        [companyId],
      ),
      mgr.query(
        `WITH ob AS (
           SELECT customer_id, SUM(debit - credit) AS net FROM public.customer_ledger
           WHERE company_id = $1 AND document_type = 'OPENING_BALANCE' GROUP BY customer_id),
         gl AS (
           SELECT j.party_id AS customer_id, SUM(l.debit - l.credit) AS net
           FROM public.finance_journal_lines l
           JOIN public.finance_journals j ON j.id = l.journal_id AND j.status = 'POSTED'
           JOIN public.finance_accounts fa ON fa.id = l.account_id
           WHERE j.company_id = $1 AND j.reference_type = 'CUSTOMER_OPENING_BALANCE' AND fa.account_code = '1100'
           GROUP BY j.party_id)
         SELECT c.id, c.customer_code, c.name, COALESCE(ob.net, 0) AS ledger_opening, COALESCE(gl.net, 0) AS gl_opening
         FROM ob JOIN public.customers c ON c.id = ob.customer_id
         LEFT JOIN gl ON gl.customer_id = ob.customer_id
         WHERE ABS(COALESCE(ob.net, 0) - COALESCE(gl.net, 0)) > 0.01
         ORDER BY c.customer_code`,
        [companyId],
      ),
    ]);
    const byCode = new Map<string, number>((glRows || []).map((r: any) => [r.account_code, Number(r.net) || 0]));
    const glAr = round2(byCode.get('1100') || 0);
    // 2100/2050 are credit-normal liabilities: their balance is credit − debit.
    const glAdvances = round2(-((byCode.get('2100') || 0) + (byCode.get('2050') || 0)));
    const subledger = round2(Number(subRows?.[0]?.net) || 0);
    const expectedSubledger = round2(glAr - glAdvances);
    const difference = round2(subledger - expectedSubledger);
    return {
      customerLedgerBalance: subledger,
      openingBalancesInLedger: round2(Number(subRows?.[0]?.opening) || 0),
      glAccountsReceivable1100: glAr,
      glCustomerAdvances2100: glAdvances,
      glNetReceivable: expectedSubledger,
      difference,
      isReconciled: Math.abs(difference) < 0.01,
      formula: 'Customer Ledger = AR 1100 − Customer Advances 2100',
      unpostedOpeningBalances: (obRows || []).map((r: any) => ({
        customerId: r.id,
        customerCode: r.customer_code,
        customerName: r.name,
        ledgerOpeningBalance: round2(Number(r.ledger_opening) || 0),
        glOpeningBalance: round2(Number(r.gl_opening) || 0),
        difference: round2((Number(r.ledger_opening) || 0) - (Number(r.gl_opening) || 0)),
      })),
    };
  }

  /**
   * Official Customer Statement with period Opening Balance, Running Balance, Aging & Unallocated Advances
   */
  async getStatement(
    customerId: string,
    companyId: string,
    options: { fromDate?: string; toDate?: string; documentType?: CustomerDocumentType | string; divisionId?: string } = {},
  ) {
    const customer = await this.customerRepo.findOne({
      where: { id: customerId, companyId },
    });
    if (!customer) {
      throw new NotFoundException(`Customer with ID '${customerId}' not found`);
    }

    let openingBalance = 0;
    if (options.fromDate) {
      const priorQb = this.ledgerRepo
        .createQueryBuilder('l')
        .where('l.customerId = :customerId', { customerId })
        .andWhere('l.companyId = :companyId', { companyId })
        .andWhere('l.transactionDate < :fromDate', { fromDate: options.fromDate });
      if (options.divisionId) priorQb.andWhere('l.divisionId = :divisionId', { divisionId: options.divisionId });

      const priorEntries = await priorQb.getMany();
      for (const e of priorEntries) {
        openingBalance += Number(e.debit) || 0;
        openingBalance -= Number(e.credit) || 0;
      }
    }

    const qb = this.ledgerRepo.createQueryBuilder('l')
      .where('l.customerId = :customerId', { customerId })
      .andWhere('l.companyId = :companyId', { companyId });

    if (options.fromDate) qb.andWhere('l.transactionDate >= :fromDate', { fromDate: options.fromDate });
    if (options.toDate) qb.andWhere('l.transactionDate <= :toDate', { toDate: options.toDate });
    if (options.divisionId) qb.andWhere('l.divisionId = :divisionId', { divisionId: options.divisionId });

    qb.orderBy('l.transactionDate', 'ASC').addOrderBy('l.createdAt', 'ASC');
    const periodEntries = (await qb.getMany()) || [];
    // A document-type filter only hides rows; running balances stay true.
    const statementTypeFilter =
      options.documentType && String(options.documentType).toUpperCase() !== 'ALL' ? String(options.documentType) : null;

    let currentBal = openingBalance;
    let periodDebit = 0;
    let periodCredit = 0;

    const computedEntries = periodEntries.map((e) => {
      const debit = Number(e.debit) || 0;
      const credit = Number(e.credit) || 0;
      periodDebit += debit;
      periodCredit += credit;
      currentBal += debit - credit;
      return {
        ...e,
        debit,
        credit,
        runningBalance: round4(currentBal),
      };
    });

    const closingBalance = round2(currentBal);
    const fullBalanceRow: any = await this.ledgerRepo.manager
      ?.query?.(
        `SELECT COALESCE(SUM(debit - credit), 0) AS bal FROM public.customer_ledger WHERE company_id = $1 AND customer_id = $2`,
        [companyId, customerId],
      )
      ?.catch?.(() => null);
    const fullBalance = Array.isArray(fullBalanceRow) && fullBalanceRow[0] ? round2(Number(fullBalanceRow[0].bal) || 0) : closingBalance;
    const { aging, unadjustedAdvanceBalance, divisionMap } = await this.fetchCustomerAgingAndOpenDocs(
      customerId,
      companyId,
      fullBalance,
    );

    const visibleEntries = statementTypeFilter
      ? computedEntries.filter((e: any) => e.documentType === statementTypeFilter)
      : computedEntries;
    const enrichedEntries = visibleEntries.map((e: any) => ({
      ...e,
      divisionName: e.divisionId ? divisionMap.get(e.divisionId) || null : null,
    }));

    // Statement header comes from the company's own settings (no hard-coded details).
    const companyRows: any[] = (await this.ledgerRepo.manager
      ?.query?.(
        `SELECT legal_name, trade_name, address_line1, address_line2, city, state_province, country,
                phone, email, website, tax_registration_number, registration_number, logo_url
         FROM public.companies WHERE id = $1 LIMIT 1`,
        [companyId],
      )
      ?.catch?.(() => [])) || [];
    const co = companyRows[0] || null;
    const company = co
      ? {
          name: co.trade_name || co.legal_name || null,
          legalName: co.legal_name || null,
          address: [co.address_line1, co.address_line2, co.city, co.state_province, co.country].filter(Boolean).join(', ') || null,
          phone: co.phone || null,
          email: co.email || null,
          website: co.website || null,
          ntn: co.tax_registration_number || null,
          registrationNumber: co.registration_number || null,
          logoUrl: co.logo_url || null,
        }
      : null;

    return {
      company,
      generatedAt: new Date().toISOString(),
      customer: {
        id: customer.id,
        customerCode: customer.customerCode,
        name: customer.name,
        legalName: customer.legalName,
        currencyCode: customer.currencyCode || 'PKR',
        paymentTerms: customer.paymentTerms,
        creditLimit: Number(customer.creditLimit) || 0,
        creditDays: Number(customer.creditDays) || 0,
        creditHold: Boolean(customer.creditHold),
        taxNumber: customer.taxNumber,
        salesTaxNumber: customer.salesTaxNumber,
        phone: customer.phone,
        city: customer.city,
        addressLine1: customer.addressLine1,
      },
      fromDate: options.fromDate || null,
      toDate: options.toDate || null,
      openingBalance: round2(openingBalance),
      openingBalanceType: openingBalance > 0 ? 'DEBIT' : openingBalance < 0 ? 'CREDIT' : 'ZERO',
      periodDebit: round2(periodDebit),
      periodCredit: round2(periodCredit),
      closingBalance,
      closingBalanceType: closingBalance > 0 ? 'DEBIT' : closingBalance < 0 ? 'CREDIT' : 'ZERO',
      unadjustedAdvanceBalance,
      aging,
      entries: enrichedEntries,
      totalEntries: enrichedEntries.length,
    };
  }

  async getSalesSummary(customerId: string, companyId: string) {
    const { summary } = await this.getLedger(customerId, companyId, { limit: 1000 });
    return {
      customerId: summary.customerId,
      customerCode: summary.customerCode,
      customerName: summary.customerName,
      currency: summary.currency,
      creditLimit: summary.creditLimit,
      creditDays: summary.creditDays,
      paymentTerms: summary.paymentTerms,
      creditHold: summary.creditHold,
      creditHoldReason: summary.creditHoldReason,
      openingBalance: summary.openingBalance,
      totalInvoiced: summary.totalInvoiced,
      totalDebitNotes: summary.totalDebitNotes,
      paidAmount: summary.totalReceiptsAndAdvances,
      totalReturned: summary.totalReturnsAndCredits,
      unadjustedAdvanceBalance: summary.unadjustedAdvanceBalance,
      outstandingAmount: Math.max(0, summary.netReceivableBalance),
      currentBalance: summary.netReceivableBalance,
      balanceType: summary.balanceType,
      aging: summary.aging,
      openInvoices: summary.openInvoices,
      availableAdvances: summary.availableAdvances,
    };
  }

  /**
   * Real customer-wise purchased items queried from Sales Invoices & Orders (zero fake demo rows).
   */
  async getCustomerItems(customerId: string, companyId: string) {
    const customer = await this.customerRepo.findOne({
      where: { id: customerId, companyId },
    });
    if (!customer) {
      throw new NotFoundException(`Customer with ID '${customerId}' not found`);
    }
    if (typeof this.ledgerRepo.manager?.query !== 'function') {
      return [];
    }

    try {
      const rows: any[] = await this.ledgerRepo.manager.query(
        `SELECT COALESCE(sil.item_code, i.item_code, 'ITEM') AS item_code,
                COALESCE(i.name, sil.description, 'Finished Goods Item') AS item_name,
                COALESCE(sil.uom_code, 'GRS') AS uom,
                SUM(COALESCE(sil.quantity, 0))::numeric AS total_quantity,
                SUM(COALESCE(sil.line_total, 0))::numeric AS total_sales_value,
                MAX(si.invoice_date) AS last_sale_date
         FROM erp_sales.sales_invoice_lines sil
         INNER JOIN erp_sales.sales_invoices si ON si.id = sil.invoice_id
         LEFT JOIN public.items i ON i.id = sil.item_id
         WHERE si.company_id = $1
           AND si.customer_id = $2
           AND si.deleted_at IS NULL
           AND LOWER(COALESCE(si.status, 'pending')) <> 'cancelled'
         GROUP BY COALESCE(sil.item_code, i.item_code, 'ITEM'),
                  COALESCE(i.name, sil.description, 'Finished Goods Item'),
                  COALESCE(sil.uom_code, 'GRS')
         ORDER BY SUM(COALESCE(sil.line_total, 0)) DESC`,
        [companyId, customerId],
      );

      if (rows && rows.length > 0) {
        return rows.map((r, idx) => ({
          id: `${r.item_code}-${idx}`,
          itemCode: r.item_code,
          itemName: r.item_name,
          uom: r.uom,
          quantity: Number(r.total_quantity) || 0,
          totalQuantity: Number(r.total_quantity) || 0,
          lastSaleDate: r.last_sale_date ? String(r.last_sale_date).slice(0, 10) : null,
          totalSalesValue: round2(Number(r.total_sales_value) || 0),
          currency: customer.currencyCode || 'PKR',
        }));
      }

      // Fallback to confirmed Sales Order items if not yet invoiced
      const orderRows: any[] = await this.ledgerRepo.manager.query(
        `SELECT COALESCE(i.item_code, 'ITEM') AS item_code,
                COALESCE(i.name, soi.description, 'Ordered Product') AS item_name,
                COALESCE(u.code, 'GRS') AS uom,
                SUM(COALESCE(soi.quantity, 0))::numeric AS total_quantity,
                SUM(COALESCE(soi.line_total, 0))::numeric AS total_sales_value,
                MAX(so.order_date) AS last_sale_date
         FROM erp_sales.sales_order_items soi
         INNER JOIN erp_sales.sales_orders so ON so.id = soi.sales_order_id
         LEFT JOIN public.items i ON i.id = soi.item_id
         LEFT JOIN public.uoms u ON u.id = soi.uom_id
         WHERE so.company_id = $1
           AND so.customer_id = $2
           AND so.deleted_at IS NULL
           AND LOWER(COALESCE(so.status, 'draft')) <> 'cancelled'
         GROUP BY COALESCE(i.item_code, 'ITEM'),
                  COALESCE(i.name, soi.description, 'Ordered Product'),
                  COALESCE(u.code, 'GRS')
         ORDER BY SUM(COALESCE(soi.line_total, 0)) DESC`,
        [companyId, customerId],
      ).catch(() => []);

      return (orderRows || []).map((r, idx) => ({
        id: `so-${r.item_code}-${idx}`,
        itemCode: r.item_code,
        itemName: r.item_name,
        uom: r.uom,
        quantity: Number(r.total_quantity) || 0,
        totalQuantity: Number(r.total_quantity) || 0,
        lastSaleDate: r.last_sale_date ? String(r.last_sale_date).slice(0, 10) : null,
        totalSalesValue: round2(Number(r.total_sales_value) || 0),
        currency: customer.currencyCode || 'PKR',
      }));
    } catch {
      return [];
    }
  }

  async getTopCustomers(companyId: string, limit = 5) {
    const customers = await this.customerRepo.find({
      where: { companyId, status: 'ACTIVE' },
      take: limit * 2,
    });

    const summaries = await Promise.all(
      customers.map(async (c) => {
        const { summary } = await this.getLedger(c.id, companyId, { limit: 100 });
        return {
          id: c.id,
          customerCode: c.customerCode,
          name: c.name,
          customerType: c.customerType,
          totalDebit: summary.totalDebit,
          outstandingBalance: summary.outstandingBalance,
          transactionCount: summary.transactionCount,
        };
      }),
    );

    summaries.sort((a, b) => b.totalDebit - a.totalDebit);
    return summaries.slice(0, limit);
  }

  async getItemAnalysis(companyId: string) {
    if (typeof this.ledgerRepo.manager?.query !== 'function') return [];
    try {
      const rows: any[] = await this.ledgerRepo.manager.query(
        `SELECT COALESCE(sil.item_code, i.item_code, 'ITEM') AS item_code,
                COALESCE(i.name, sil.description, 'Finished Goods Item') AS item_name,
                COALESCE(sil.uom_code, 'GRS') AS uom,
                SUM(COALESCE(sil.quantity, 0))::numeric AS total_volume_sold,
                SUM(COALESCE(sil.line_total, 0))::numeric AS total_sales_value,
                COUNT(DISTINCT si.customer_id)::int AS customer_count
         FROM erp_sales.sales_invoice_lines sil
         INNER JOIN erp_sales.sales_invoices si ON si.id = sil.invoice_id
         LEFT JOIN public.items i ON i.id = sil.item_id
         WHERE si.company_id = $1
           AND si.deleted_at IS NULL
           AND LOWER(COALESCE(si.status, 'pending')) <> 'cancelled'
         GROUP BY COALESCE(sil.item_code, i.item_code, 'ITEM'),
                  COALESCE(i.name, sil.description, 'Finished Goods Item'),
                  COALESCE(sil.uom_code, 'GRS')
         ORDER BY SUM(COALESCE(sil.line_total, 0)) DESC`,
        [companyId],
      );
      return (rows || []).map((r) => ({
        itemCode: r.item_code,
        itemName: r.item_name,
        category: 'Finished Goods',
        uom: r.uom,
        totalVolumeSold: Number(r.total_volume_sold) || 0,
        totalSalesValue: round2(Number(r.total_sales_value) || 0),
        customerCount: Number(r.customer_count) || 0,
      }));
    } catch {
      return [];
    }
  }
}
