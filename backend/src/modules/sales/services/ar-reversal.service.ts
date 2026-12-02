import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import {
  CustomerReceipt,
  CustomerReceiptAllocation,
  SalesInvoice,
  SalesReturn,
  SalesReturnLine,
} from '../entities';
import { CustomerDocumentType, CustomerLedgerEntry } from '../../customer/entities/customer-ledger.entity';
import { CustomerLedgerService } from '../../customer/services/customer-ledger.service';
import { FinanceAutoPostingService } from '../../finance/services/finance-auto-posting.service';
import { JournalType } from '../../finance/entities/finance-journal.entity';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { extractAuditActor, isAdministratorRequest } from '../../../common/utils/admin-override.util';
import { assertDivisionInScope, DivisionAccess } from '../../../common/division-scope.util';
import { withTransaction } from '../../../common/transaction.util';
import { CREDIT_NOTE_ADVANCE_MARKER, deriveInvoiceStatus, requireReversalReason } from './ar-reversal.util';
import { isUuid } from './sales-invoice.util';

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;
const todayIso = () => new Date().toISOString().slice(0, 10);

/** Every journal type posted against a customer receipt id. */
const RECEIPT_JOURNAL_TYPES = ['CUSTOMER_RECEIPT', 'ADVANCE_ADJUSTMENT', 'CUSTOMER_RECEIPT_CLEAR', 'RECEIPT_UNALLOCATION'];
/** Every journal type posted against a sales invoice id. */
const INVOICE_JOURNAL_TYPES = ['SALES_INVOICE', 'SALES_INVOICE_ADJUSTMENT'];

interface ActionContext {
  companyId: string;
  reason: string;
  req: any;
  actorId?: string;
  allowedDivisionIds?: DivisionAccess;
}

/**
 * Administrator reversals for Accounts Receivable documents.
 *
 * Super Administrators / Administrators can reverse, cancel, delete and
 * reopen Customer Receipts, posted Sales Invoices and posted Credit Notes.
 * Every action:
 *   - requires an Administrator role and a written reason;
 *   - runs in ONE database transaction with row locks;
 *   - reverses the GL with exact mirror journals (originals stay for audit);
 *   - writes offsetting customer-ledger rows (nothing is deleted);
 *   - restores invoice paid amounts, balances and statuses;
 *   - records an activity_logs entry inside the same transaction, so the
 *     action and its audit row commit or roll back together.
 */
@Injectable()
export class ArReversalService {
  private readonly logger = new Logger(ArReversalService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly autoPosting: FinanceAutoPostingService,
    @Inject(forwardRef(() => CustomerLedgerService))
    private readonly customerLedgerService: CustomerLedgerService,
    @Inject(forwardRef(() => StockLedgerService))
    private readonly stockLedgerService: StockLedgerService,
    @Inject(forwardRef(() => InventoryBalanceService))
    private readonly balanceService: InventoryBalanceService,
  ) {}

  // ---------------------------------------------------------------------------
  // Guards & audit
  // ---------------------------------------------------------------------------

  private async begin(req: any, reasonRaw: unknown, companyId: string, allowedDivisionIds?: DivisionAccess): Promise<ActionContext> {
    if (!companyId) throw new BadRequestException('Company scope is required.');
    const reason = requireReversalReason(reasonRaw);
    const isAdmin = req ? await isAdministratorRequest(req, this.dataSource.manager) : false;
    if (!isAdmin) {
      throw new ForbiddenException('Only a Super Administrator or Administrator can perform this action.');
    }
    const actorId = isUuid(req?.user?.id) ? req.user.id : undefined;
    return { companyId, reason, req, actorId, allowedDivisionIds };
  }

  /** Writes the activity_logs row inside the action's transaction; a failure rolls the action back. */
  private async audit(
    manager: EntityManager,
    ctx: ActionContext,
    entry: { action: string; targetType: string; targetId: string; targetName: string; previousStatus: string; details: string },
  ): Promise<void> {
    const actor = extractAuditActor(ctx.req);
    await manager.query(
      `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        ctx.actorId || null,
        actor?.email || null,
        entry.action,
        entry.targetType,
        entry.targetId,
        entry.targetName,
        `[Status: ${entry.previousStatus}] ${entry.details} | Reason: ${ctx.reason}`,
        actor?.ipAddress ? String(actor.ipAddress).slice(0, 45) : null,
        actor?.userAgent || null,
      ],
    );
  }

  // ---------------------------------------------------------------------------
  // Shared building blocks (all run inside the caller's transaction)
  // ---------------------------------------------------------------------------

  private async lockInvoice(manager: EntityManager, id: string, companyId: string): Promise<SalesInvoice> {
    const inv = await manager
      .getRepository(SalesInvoice)
      .createQueryBuilder('si')
      .setLock('pessimistic_write')
      .where('si.id = :id', { id })
      .andWhere('si.companyId = :companyId', { companyId })
      .getOne();
    if (!inv) throw new NotFoundException(`Sales invoice '${id}' not found`);
    return inv;
  }

  private async postedCreditNoteTotal(manager: EntityManager, invoiceId: string): Promise<number> {
    const rows = await manager.getRepository(SalesReturn).find({ where: { salesInvoiceId: invoiceId, creditPosted: true } });
    return round2((rows || []).reduce((s, r) => s + (Number(r.totalAmount) || 0), 0));
  }

  /** Recomputes balance and status of a live invoice after a paid amount or credit note changed. */
  private async refreshInvoice(manager: EntityManager, invoice: SalesInvoice): Promise<void> {
    if (String(invoice.status || '').toLowerCase() === 'cancelled') return;
    const cn = await this.postedCreditNoteTotal(manager, invoice.id);
    const { balance, status } = deriveInvoiceStatus(Number(invoice.totalAmount), Number(invoice.paidAmount), cn);
    invoice.balance = balance;
    const lower = String(invoice.status || '').toLowerCase();
    if (!['pending', 'draft'].includes(lower)) invoice.status = status;
    await manager.getRepository(SalesInvoice).save(invoice);
  }

  private async reverseJournals(manager: EntityManager, ctx: ActionContext, types: string[], referenceId: string): Promise<string[]> {
    const out: string[] = [];
    for (const referenceType of types) {
      const reversed = await this.autoPosting.reverseDocumentJournals({
        companyId: ctx.companyId,
        referenceType,
        referenceId,
        reason: ctx.reason,
        actorId: ctx.actorId,
        manager,
      });
      out.push(...reversed);
    }
    return out;
  }

  /**
   * Reverses a receipt's money: gives back every POSTED allocation to its
   * invoice, mirrors all receipt journals and writes an offsetting ledger debit.
   */
  private async reverseReceiptCore(manager: EntityManager, ctx: ActionContext, receipt: CustomerReceipt): Promise<{ journals: string[]; invoices: string[]; ledgerDebit: number }> {
    const allocRepo = manager.getRepository(CustomerReceiptAllocation);
    const allocations = await allocRepo.find({ where: { receiptId: receipt.id, companyId: ctx.companyId, status: 'POSTED' } });
    const invoiceIds = [...new Set(allocations.map((a) => a.salesInvoiceId))].sort();
    const touched: string[] = [];
    for (const invoiceId of invoiceIds) {
      const inv = await this.lockInvoice(manager, invoiceId, ctx.companyId);
      const amt = round2(
        allocations.filter((a) => a.salesInvoiceId === invoiceId).reduce((s, a) => s + (Number(a.allocatedAmount) || 0), 0),
      );
      inv.paidAmount = Math.max(0, round2((Number(inv.paidAmount) || 0) - amt));
      await this.refreshInvoice(manager, inv);
      touched.push(inv.invoiceNo);
    }
    for (const a of allocations) {
      a.status = 'REVERSED';
      a.notes = `${a.notes ? `${a.notes} | ` : ''}Reversed: ${ctx.reason}`.slice(0, 1000);
      await allocRepo.save(a);
    }

    const journals = await this.reverseJournals(manager, ctx, RECEIPT_JOURNAL_TYPES, receipt.id);

    // Ledger: offset whatever this receipt still credits the customer with.
    const rows = await manager.getRepository(CustomerLedgerEntry).find({ where: { companyId: ctx.companyId, receiptId: receipt.id } });
    const receiptRows = rows.filter((r) => r.documentType !== CustomerDocumentType.DEBIT_NOTE);
    const netCredit = round2(receiptRows.reduce((s, r) => s + (Number(r.credit) || 0) - (Number(r.debit) || 0), 0));
    if (netCredit > 0.005) {
      const docType =
        receiptRows.find((r) => Number(r.credit) > 0)?.documentType === CustomerDocumentType.ADVANCE_RECEIPT
          ? CustomerDocumentType.ADVANCE_RECEIPT
          : CustomerDocumentType.CUSTOMER_PAYMENT;
      await this.customerLedgerService.recordEntry(
        ctx.companyId,
        receipt.customerId,
        {
          transactionDate: todayIso(),
          documentType: docType,
          documentNumber: `REV-${receipt.receiptNumber}`,
          reference: `Reversal of receipt ${receipt.receiptNumber}`,
          debit: netCredit,
          credit: 0,
          currency: receipt.currency || 'PKR',
          divisionId: receipt.divisionId,
          receiptId: receipt.id,
          paymentMode: receipt.paymentMode,
          notes: `Receipt ${receipt.receiptNumber} reversed by Administrator: ${ctx.reason}`,
        },
        ctx.actorId,
        manager,
      );
    }

    receipt.allocatedAmount = 0;
    receipt.unallocatedAdvanceAmount = 0;
    receipt.updatedBy = ctx.actorId || null;
    receipt.remarks = `${receipt.remarks ? `${receipt.remarks} | ` : ''}REVERSED (${todayIso()}): ${ctx.reason}`.slice(0, 2000);
    return { journals, invoices: touched, ledgerDebit: netCredit };
  }

  /**
   * Takes every POSTED payment allocation off an invoice. The money stays with
   * the customer as an unallocated advance on its receipt
   * (GL: DR 1100 Accounts Receivable / CR 2100 Customer Advances).
   */
  private async unallocateInvoicePayments(manager: EntityManager, ctx: ActionContext, invoice: SalesInvoice): Promise<number> {
    const allocRepo = manager.getRepository(CustomerReceiptAllocation);
    const receiptRepo = manager.getRepository(CustomerReceipt);
    const allocations = await allocRepo.find({ where: { salesInvoiceId: invoice.id, companyId: ctx.companyId, status: 'POSTED' } });
    if (allocations.length === 0) return 0;

    const receiptIds = [...new Set(allocations.map((a) => a.receiptId))].sort();
    let total = 0;
    for (const receiptId of receiptIds) {
      const receipt = await receiptRepo
        .createQueryBuilder('r')
        .setLock('pessimistic_write')
        .where('r.id = :id', { id: receiptId })
        .getOne();
      const mine = allocations.filter((a) => a.receiptId === receiptId);
      const amt = round2(mine.reduce((s, a) => s + (Number(a.allocatedAmount) || 0), 0));
      for (const a of mine) {
        a.status = 'REVERSED';
        a.notes = `${a.notes ? `${a.notes} | ` : ''}Unallocated (invoice ${invoice.invoiceNo} cancelled): ${ctx.reason}`.slice(0, 1000);
        await allocRepo.save(a);
      }
      if (receipt) {
        receipt.allocatedAmount = Math.max(0, round2((Number(receipt.allocatedAmount) || 0) - amt));
        receipt.unallocatedAdvanceAmount = round2((Number(receipt.unallocatedAdvanceAmount) || 0) + amt);
        receipt.updatedBy = ctx.actorId || null;
        await receiptRepo.save(receipt);
        await this.autoPosting.postAutoJournal({
          companyId: ctx.companyId,
          journalType: JournalType.GENERAL,
          voucherType: 'JV',
          entryDate: new Date(),
          description: `Payment ${receipt.receiptNumber} unallocated from cancelled invoice ${invoice.invoiceNo} (kept as customer advance)`,
          referenceType: 'RECEIPT_UNALLOCATION',
          referenceId: receipt.id,
          divisionId: receipt.divisionId || invoice.divisionId || null,
          partyType: 'CUSTOMER',
          partyId: receipt.customerId,
          actorId: ctx.actorId,
          manager,
          lines: [
            { accountCode: '1100', debit: amt, credit: 0, description: `AR reinstated - invoice ${invoice.invoiceNo} cancelled` },
            { accountCode: '2100', accountCodes: ['2100', '2050'], debit: 0, credit: amt, description: `Customer advance - ${receipt.receiptNumber}` },
          ],
        });
      }
      total = round2(total + amt);
    }
    invoice.paidAmount = Math.max(0, round2((Number(invoice.paidAmount) || 0) - total));
    return total;
  }

  /** Mirrors the credit note's GL journal and offsets its ledger credit; the invoice gets its balance back. */
  private async reverseCreditNoteCore(manager: EntityManager, ctx: ActionContext, ret: SalesReturn): Promise<string[]> {
    const journals = await this.reverseJournals(manager, ctx, ['SALES_RETURN'], ret.id);
    const cn = ret.creditNoteNumber;

    // An excess credit held as a customer advance is voided with the credit note.
    if (cn) {
      const receiptRepo = manager.getRepository(CustomerReceipt);
      const advances = (await receiptRepo.find({ where: { companyId: ctx.companyId, referenceNo: cn, status: 'POSTED' } }))
        .filter((r) => String(r.remarks || '').startsWith(CREDIT_NOTE_ADVANCE_MARKER));
      for (const adv of advances) {
        if ((Number(adv.allocatedAmount) || 0) > 0.009) {
          throw new ConflictException(
            `Credit note ${cn} created customer advance ${adv.receiptNumber}, which has already been applied to invoices. ` +
              `Reverse advance ${adv.receiptNumber} first, then reverse the credit note.`,
          );
        }
        journals.push(...(await this.reverseJournals(manager, ctx, ['CREDIT_NOTE_ADVANCE'], adv.id)));
        adv.status = 'REVERSED';
        adv.unallocatedAdvanceAmount = 0;
        adv.updatedBy = ctx.actorId || null;
        adv.remarks = `${adv.remarks} | REVERSED with credit note ${cn} (${todayIso()}): ${ctx.reason}`.slice(0, 2000);
        await receiptRepo.save(adv);
      }
    }
    if (cn) {
      const rows = await manager.getRepository(CustomerLedgerEntry).find({
        where: { companyId: ctx.companyId, documentType: CustomerDocumentType.CREDIT_NOTE, documentNumber: In([cn, `REV-${cn}`]) },
      });
      const netCredit = round2(rows.reduce((s, r) => s + (Number(r.credit) || 0) - (Number(r.debit) || 0), 0));
      const customerId = rows[0]?.customerId;
      if (netCredit > 0.005 && customerId) {
        await this.customerLedgerService.recordEntry(
          ctx.companyId,
          customerId,
          {
            transactionDate: todayIso(),
            documentType: CustomerDocumentType.CREDIT_NOTE,
            documentNumber: `REV-${cn}`,
            reference: `Reversal of credit note ${cn} (return ${ret.returnNumber})`,
            debit: netCredit,
            credit: 0,
            currency: ret.currency || 'PKR',
            divisionId: rows[0]?.divisionId || null,
            salesInvoiceId: ret.salesInvoiceId || null,
            notes: `Credit note ${cn} reversed by Administrator: ${ctx.reason}`,
          },
          ctx.actorId,
          manager,
        );
      }
    }
    ret.creditPosted = false;
    ret.updatedBy = ctx.actorId || null;
    await manager.getRepository(SalesReturn).save(ret);

    if (ret.salesInvoiceId) {
      const inv = await this.lockInvoice(manager, ret.salesInvoiceId, ctx.companyId);
      await this.refreshInvoice(manager, inv);
    }
    return journals;
  }

  /** Mirrors the invoice's GL journals and offsets its ledger debit. */
  private async reverseInvoiceCore(manager: EntityManager, ctx: ActionContext, invoice: SalesInvoice): Promise<{ journals: string[]; ledgerCredit: number }> {
    const journals = await this.reverseJournals(manager, ctx, INVOICE_JOURNAL_TYPES, invoice.id);
    const rows = await manager.query(
      `SELECT customer_id, division_id, COALESCE(SUM(debit - credit), 0) AS net
       FROM public.customer_ledger
       WHERE company_id = $1 AND document_type = 'SALES_INVOICE'
         AND (sales_invoice_id = $2 OR (sales_invoice_id IS NULL AND document_number = $3))
       GROUP BY customer_id, division_id`,
      [ctx.companyId, invoice.id, invoice.invoiceNo],
    );
    let ledgerCredit = 0;
    for (const r of rows || []) {
      const net = round2(Number(r.net) || 0);
      if (net <= 0.005) continue;
      await this.customerLedgerService.recordEntry(
        ctx.companyId,
        r.customer_id,
        {
          transactionDate: todayIso(),
          documentType: CustomerDocumentType.SALES_INVOICE,
          documentNumber: `REV-${invoice.invoiceNo}`,
          reference: `Reversal of sales invoice ${invoice.invoiceNo}`,
          debit: 0,
          credit: net,
          currency: 'PKR',
          divisionId: r.division_id || invoice.divisionId || null,
          salesOrderId: invoice.salesOrderId || null,
          salesInvoiceId: invoice.id,
          notes: `Sales invoice ${invoice.invoiceNo} cancelled by Administrator: ${ctx.reason}`,
        },
        ctx.actorId,
        manager,
      );
      ledgerCredit = round2(ledgerCredit + net);
    }
    return { journals, ledgerCredit };
  }

  // ---------------------------------------------------------------------------
  // Customer Receipts
  // ---------------------------------------------------------------------------

  private async lockReceipt(manager: EntityManager, id: string, ctx: ActionContext, withDeleted = false): Promise<CustomerReceipt> {
    if (!isUuid(id)) throw new BadRequestException(`Invalid receipt ID format: ${id}`);
    const qb = manager
      .getRepository(CustomerReceipt)
      .createQueryBuilder('r')
      .setLock('pessimistic_write')
      .where('r.id = :id', { id })
      .andWhere('r.company_id = :companyId', { companyId: ctx.companyId });
    if (withDeleted) qb.withDeleted();
    const receipt = await qb.getOne();
    if (!receipt) throw new NotFoundException(`Receipt '${id}' not found`);
    assertDivisionInScope(receipt.divisionId, ctx.allowedDivisionIds);
    return receipt;
  }

  /**
   * Undo every application of an advance receipt: invoices get their balance
   * back, ADVANCE_ADJUSTMENT journals (DR 2100 / CR 1100) are mirrored and the
   * amount returns to the receipt's unallocated advance. Ledger net is unchanged.
   */
  private async unapplyAdvanceReceipt(manager: EntityManager, ctx: ActionContext, receipt: CustomerReceipt) {
    const allocRepo = manager.getRepository(CustomerReceiptAllocation);
    const allocations = await allocRepo.find({ where: { receiptId: receipt.id, companyId: ctx.companyId, status: 'POSTED' } });
    const invoices: string[] = [];
    let amount = 0;
    for (const invoiceId of [...new Set(allocations.map((a) => a.salesInvoiceId))].sort()) {
      const inv = await this.lockInvoice(manager, invoiceId, ctx.companyId);
      const amt = round2(allocations.filter((a) => a.salesInvoiceId === invoiceId).reduce((s, a) => s + (Number(a.allocatedAmount) || 0), 0));
      inv.paidAmount = Math.max(0, round2((Number(inv.paidAmount) || 0) - amt));
      await this.refreshInvoice(manager, inv);
      invoices.push(inv.invoiceNo);
      amount = round2(amount + amt);
    }
    for (const a of allocations) {
      a.status = 'REVERSED';
      a.notes = `${a.notes ? `${a.notes} | ` : ''}Application reversed: ${ctx.reason}`.slice(0, 1000);
      await allocRepo.save(a);
    }
    const journals = await this.reverseJournals(manager, ctx, ['ADVANCE_ADJUSTMENT'], receipt.id);
    receipt.allocatedAmount = 0;
    receipt.unallocatedAdvanceAmount = round2(Number(receipt.amount) || 0);
    receipt.updatedBy = ctx.actorId || null;
    await manager.getRepository(CustomerReceipt).save(receipt);
    return { amount, invoices, journals };
  }

  /** Reverse (or cancel) a posted cash, bank-transfer or cheque receipt. */
  async reverseReceipt(
    id: string,
    reason: unknown,
    req: any,
    companyId: string,
    allowedDivisionIds?: DivisionAccess,
    mode: 'REVERSE' | 'CANCEL' = 'REVERSE',
  ) {
    const ctx = await this.begin(req, reason, companyId, allowedDivisionIds);
    return withTransaction(this.dataSource, async (manager) => {
      const receipt = await this.lockReceipt(manager, id, ctx);
      const previousStatus = String(receipt.status || 'POSTED');
      if (previousStatus.toUpperCase() !== 'POSTED' || String(receipt.clearanceStatus).toUpperCase() === 'BOUNCED') {
        throw new BadRequestException(
          `Receipt ${receipt.receiptNumber} is ${previousStatus}. Only posted receipts can be ${mode === 'CANCEL' ? 'cancelled' : 'reversed'}.`,
        );
      }
      if (String(receipt.remarks || '').startsWith(CREDIT_NOTE_ADVANCE_MARKER)) {
        // A credit-note advance is voided by reversing its credit note. Here we
        // only undo its applications so the money returns to the advance.
        const undone = await this.unapplyAdvanceReceipt(manager, ctx, receipt);
        await this.audit(manager, ctx, {
          action: 'ADVANCE_APPLICATIONS_REVERSED',
          targetType: 'CUSTOMER_RECEIPT',
          targetId: receipt.id,
          targetName: receipt.receiptNumber,
          previousStatus,
          details:
            `Applications of credit-note advance ${receipt.receiptNumber} reversed (Rs ${undone.amount.toLocaleString()}). ` +
            `Invoices restored: ${undone.invoices.join(', ') || 'none'}. GL journals reversed: ${undone.journals.join(', ') || 'none'}. ` +
            'The advance stays open; reverse the credit note to void it.',
        });
        return { id: receipt.id, receiptNumber: receipt.receiptNumber, status: receipt.status, journals: undone.journals, invoices: undone.invoices, ledgerDebit: 0 };
      }
      const result = await this.reverseReceiptCore(manager, ctx, receipt);
      receipt.status = mode === 'CANCEL' ? 'CANCELLED' : 'REVERSED';
      await manager.getRepository(CustomerReceipt).save(receipt);
      await this.audit(manager, ctx, {
        action: mode === 'CANCEL' ? 'RECEIPT_CANCELLED' : 'RECEIPT_REVERSED',
        targetType: 'CUSTOMER_RECEIPT',
        targetId: receipt.id,
        targetName: receipt.receiptNumber,
        previousStatus,
        details:
          `Receipt ${receipt.receiptNumber} (Rs ${round2(Number(receipt.amount)).toLocaleString()}) ${mode === 'CANCEL' ? 'cancelled' : 'reversed'}. ` +
          `Invoices restored: ${result.invoices.join(', ') || 'none'}. GL journals reversed: ${result.journals.join(', ') || 'none'}. ` +
          `Customer ledger debited Rs ${result.ledgerDebit.toLocaleString()}.`,
      });
      return { id: receipt.id, receiptNumber: receipt.receiptNumber, status: receipt.status, ...result };
    });
  }

  /** Delete a receipt: a posted receipt is reversed first, then moved to the recycle bin. */
  async deleteReceipt(id: string, reason: unknown, req: any, companyId: string, allowedDivisionIds?: DivisionAccess) {
    const ctx = await this.begin(req, reason, companyId, allowedDivisionIds);
    return withTransaction(this.dataSource, async (manager) => {
      const receipt = await this.lockReceipt(manager, id, ctx);
      if (String(receipt.remarks || '').startsWith(CREDIT_NOTE_ADVANCE_MARKER)) {
        throw new BadRequestException(
          `Receipt ${receipt.receiptNumber} is an advance created by credit note ${receipt.referenceNo}. Reverse the credit note instead of deleting this receipt.`,
        );
      }
      const previousStatus = String(receipt.status || 'POSTED');
      let result = { journals: [] as string[], invoices: [] as string[], ledgerDebit: 0 };
      const isLive = previousStatus.toUpperCase() === 'POSTED' && String(receipt.clearanceStatus).toUpperCase() !== 'BOUNCED';
      if (isLive) {
        result = await this.reverseReceiptCore(manager, ctx, receipt);
        receipt.status = 'REVERSED';
      }
      receipt.deletedAt = new Date();
      receipt.deletedBy = ctx.actorId || null;
      await manager.getRepository(CustomerReceipt).save(receipt);
      await this.audit(manager, ctx, {
        action: 'RECEIPT_DELETED',
        targetType: 'CUSTOMER_RECEIPT',
        targetId: receipt.id,
        targetName: receipt.receiptNumber,
        previousStatus,
        details:
          `Receipt ${receipt.receiptNumber} deleted${isLive ? ' after full reversal' : ''}. ` +
          `Invoices restored: ${result.invoices.join(', ') || 'none'}. GL journals reversed: ${result.journals.join(', ') || 'none'}.`,
      });
      return { id: receipt.id, receiptNumber: receipt.receiptNumber, status: receipt.status, deleted: true, ...result };
    });
  }

  /**
   * Reopen a reversed or cancelled receipt: the money is posted again as an
   * unallocated customer advance (GL: DR deposit account / CR 2100; ledger
   * credit), ready to be applied to invoices with Apply Advance.
   */
  async reopenReceipt(id: string, reason: unknown, req: any, companyId: string, allowedDivisionIds?: DivisionAccess) {
    const ctx = await this.begin(req, reason, companyId, allowedDivisionIds);
    return withTransaction(this.dataSource, async (manager) => {
      const receipt = await this.lockReceipt(manager, id, ctx);
      const previousStatus = String(receipt.status || '');
      if (String(receipt.remarks || '').startsWith(CREDIT_NOTE_ADVANCE_MARKER)) {
        throw new BadRequestException(
          `Receipt ${receipt.receiptNumber} is an advance created by credit note ${receipt.referenceNo}. It is restored only by reopening and re-posting the credit note.`,
        );
      }
      if (!['REVERSED', 'CANCELLED'].includes(previousStatus.toUpperCase())) {
        throw new BadRequestException(`Receipt ${receipt.receiptNumber} is ${previousStatus}. Only reversed or cancelled receipts can be reopened.`);
      }
      const amount = round2(Number(receipt.amount) || 0);
      const pending = String(receipt.clearanceStatus).toUpperCase() === 'PENDING_CLEARANCE';
      const journal = await this.autoPosting.postUnifiedCustomerReceipt({
        companyId: ctx.companyId,
        receiptId: receipt.id,
        receiptNumber: receipt.receiptNumber,
        receiptDate: new Date(),
        totalAmount: amount,
        invoiceAllocatedAmount: 0,
        advanceAmount: amount,
        debitAccountId: pending ? null : receipt.bankAccountId,
        debitAccountCode: pending ? '1020' : receipt.paymentMode === 'CASH' ? '1000' : '1010',
        customerId: receipt.customerId,
        divisionId: receipt.divisionId,
        paymentMode: receipt.paymentMode,
        chequeNumber: receipt.chequeNumber,
        actorId: ctx.actorId,
        manager,
      });
      await this.customerLedgerService.recordEntry(
        ctx.companyId,
        receipt.customerId,
        {
          transactionDate: todayIso(),
          documentType: CustomerDocumentType.ADVANCE_RECEIPT,
          documentNumber: `${receipt.receiptNumber}-REOPEN`,
          reference: `Receipt ${receipt.receiptNumber} reopened as unallocated advance`,
          debit: 0,
          credit: amount,
          currency: receipt.currency || 'PKR',
          divisionId: receipt.divisionId,
          receiptId: receipt.id,
          paymentMode: receipt.paymentMode,
          notes: `Receipt ${receipt.receiptNumber} reopened by Administrator: ${ctx.reason}`,
        },
        ctx.actorId,
        manager,
      );
      receipt.status = 'POSTED';
      receipt.receiptType = 'ADVANCE_PAYMENT' as any;
      receipt.allocatedAmount = 0;
      receipt.unallocatedAdvanceAmount = amount;
      receipt.journalId = journal?.id || receipt.journalId;
      receipt.updatedBy = ctx.actorId || null;
      receipt.remarks = `${receipt.remarks ? `${receipt.remarks} | ` : ''}REOPENED (${todayIso()}): ${ctx.reason}`.slice(0, 2000);
      await manager.getRepository(CustomerReceipt).save(receipt);
      await this.audit(manager, ctx, {
        action: 'RECEIPT_REOPENED',
        targetType: 'CUSTOMER_RECEIPT',
        targetId: receipt.id,
        targetName: receipt.receiptNumber,
        previousStatus,
        details: `Receipt ${receipt.receiptNumber} reopened as an unallocated advance of Rs ${amount.toLocaleString()} (journal ${journal?.journalNumber || '-'}).`,
      });
      return { id: receipt.id, receiptNumber: receipt.receiptNumber, status: receipt.status, journal: journal?.journalNumber || null };
    });
  }

  // ---------------------------------------------------------------------------
  // Sales Invoices
  // ---------------------------------------------------------------------------

  private async lockScopedInvoice(manager: EntityManager, id: string, ctx: ActionContext): Promise<SalesInvoice> {
    if (!isUuid(id)) throw new BadRequestException(`Invalid invoice ID format: ${id}`);
    const invoice = await this.lockInvoice(manager, id, ctx.companyId);
    let divisionId = invoice.divisionId;
    if (invoice.salesOrderId) {
      const so = await manager.query(`SELECT division_id FROM erp_sales.sales_orders WHERE id = $1`, [invoice.salesOrderId]);
      divisionId = so?.[0]?.division_id ?? divisionId;
    }
    assertDivisionInScope(divisionId, ctx.allowedDivisionIds);
    return invoice;
  }

  /** Active dependants that block a plain cancel: POSTED payment allocations and posted credit notes. */
  private async invoiceDependants(manager: EntityManager, invoice: SalesInvoice, companyId: string) {
    const allocations = await manager
      .getRepository(CustomerReceiptAllocation)
      .find({ where: { salesInvoiceId: invoice.id, companyId, status: 'POSTED' } });
    const creditNotes = await manager
      .getRepository(SalesReturn)
      .find({ where: { salesInvoiceId: invoice.id, companyId, creditPosted: true } });
    return {
      paymentTotal: round2(allocations.reduce((s, a) => s + (Number(a.allocatedAmount) || 0), 0)),
      receiptNumbers: [...new Set(allocations.map((a) => a.receiptId))],
      creditNotes,
    };
  }

  private async cancelInvoiceCore(manager: EntityManager, ctx: ActionContext, invoice: SalesInvoice, force: boolean) {
    const deps = await this.invoiceDependants(manager, invoice, ctx.companyId);
    if ((deps.paymentTotal > 0.009 || deps.creditNotes.length > 0) && !force) {
      throw new ConflictException({
        code: 'CASCADE_REVERSAL_REQUIRED',
        message:
          `Invoice ${invoice.invoiceNo} has Rs ${deps.paymentTotal.toLocaleString()} in active payments and ` +
          `${deps.creditNotes.length} posted credit note(s). Confirm a forced cascade reversal: payments are unallocated ` +
          '(the money stays with the customer as an advance) and the credit notes are reversed.',
        paymentTotal: deps.paymentTotal,
        creditNoteNumbers: deps.creditNotes.map((r) => r.creditNoteNumber).filter(Boolean),
      });
    }
    const cascadedCreditNotes: string[] = [];
    for (const ret of deps.creditNotes) {
      await this.reverseCreditNoteCore(manager, ctx, ret);
      ret.status = ret.stockPosted ? 'RECEIVED' : 'APPROVED';
      await manager.getRepository(SalesReturn).save(ret);
      cascadedCreditNotes.push(ret.creditNoteNumber || ret.returnNumber);
    }
    const unallocated = await this.unallocateInvoicePayments(manager, ctx, invoice);
    const { journals, ledgerCredit } = await this.reverseInvoiceCore(manager, ctx, invoice);
    invoice.status = 'Cancelled';
    invoice.paidAmount = 0;
    invoice.balance = 0;
    invoice.notes = `${invoice.notes ? `${invoice.notes}\n` : ''}Cancelled by Administrator (${todayIso()}): ${ctx.reason}`;
    await manager.getRepository(SalesInvoice).save(invoice);
    return { journals, ledgerCredit, unallocated, cascadedCreditNotes };
  }

  /** Cancel / reverse a posted, partially paid or paid invoice. */
  async cancelInvoice(id: string, reason: unknown, force: boolean, req: any, companyId: string, allowedDivisionIds?: DivisionAccess) {
    const ctx = await this.begin(req, reason, companyId, allowedDivisionIds);
    return withTransaction(this.dataSource, async (manager) => {
      const invoice = await this.lockScopedInvoice(manager, id, ctx);
      const previousStatus = String(invoice.status || 'Pending');
      if (previousStatus.toLowerCase() === 'cancelled') {
        throw new BadRequestException(`Invoice ${invoice.invoiceNo} is already cancelled.`);
      }
      const r = await this.cancelInvoiceCore(manager, ctx, invoice, Boolean(force));
      await this.audit(manager, ctx, {
        action: 'INVOICE_CANCELLED',
        targetType: 'SALES_INVOICE',
        targetId: invoice.id,
        targetName: invoice.invoiceNo,
        previousStatus,
        details:
          `Invoice ${invoice.invoiceNo} (Rs ${round2(Number(invoice.totalAmount)).toLocaleString()}) cancelled${force ? ' with forced cascade' : ''}. ` +
          `Payments unallocated to advances: Rs ${r.unallocated.toLocaleString()}. Credit notes reversed: ${r.cascadedCreditNotes.join(', ') || 'none'}. ` +
          `GL journals reversed: ${r.journals.join(', ') || 'none'}. Customer ledger credited Rs ${r.ledgerCredit.toLocaleString()}.`,
      });
      return { id: invoice.id, invoiceNo: invoice.invoiceNo, status: invoice.status, ...r };
    });
  }

  /** Delete an invoice: a live invoice is cancelled (reversed) first, then moved to the recycle bin. */
  async deleteInvoice(id: string, reason: unknown, force: boolean, req: any, companyId: string, allowedDivisionIds?: DivisionAccess) {
    const ctx = await this.begin(req, reason, companyId, allowedDivisionIds);
    return withTransaction(this.dataSource, async (manager) => {
      const invoice = await this.lockScopedInvoice(manager, id, ctx);
      const previousStatus = String(invoice.status || 'Pending');
      let r: any = { journals: [], ledgerCredit: 0, unallocated: 0, cascadedCreditNotes: [] };
      if (previousStatus.toLowerCase() !== 'cancelled') {
        r = await this.cancelInvoiceCore(manager, ctx, invoice, Boolean(force));
      }
      invoice.deletedAt = new Date();
      invoice.deletedBy = ctx.actorId || null;
      await manager.getRepository(SalesInvoice).save(invoice);
      await this.audit(manager, ctx, {
        action: 'INVOICE_DELETED',
        targetType: 'SALES_INVOICE',
        targetId: invoice.id,
        targetName: invoice.invoiceNo,
        previousStatus,
        details:
          `Invoice ${invoice.invoiceNo} moved to the recycle bin${previousStatus.toLowerCase() !== 'cancelled' ? ' after full reversal' : ''}. ` +
          `GL journals reversed: ${r.journals.join(', ') || 'none'}.`,
      });
      return { id: invoice.id, invoiceNo: invoice.invoiceNo, status: invoice.status, deleted: true, ...r };
    });
  }

  /**
   * Reopen a cancelled invoice. If it had been posted, it is posted again at
   * its current total (new GL journal + ledger debit) and returns to Posted;
   * otherwise it returns to Pending for editing.
   */
  async reopenInvoice(id: string, reason: unknown, req: any, companyId: string, allowedDivisionIds?: DivisionAccess) {
    const ctx = await this.begin(req, reason, companyId, allowedDivisionIds);
    return withTransaction(this.dataSource, async (manager) => {
      const invoice = await this.lockScopedInvoice(manager, id, ctx);
      const previousStatus = String(invoice.status || '');
      if (previousStatus.toLowerCase() !== 'cancelled') {
        throw new BadRequestException(`Invoice ${invoice.invoiceNo} is ${previousStatus}. Only cancelled invoices can be reopened.`);
      }
      const prior = await manager.query(
        `SELECT customer_id, division_id, due_date, payment_terms, soc_number FROM public.customer_ledger
         WHERE company_id = $1 AND document_type = 'SALES_INVOICE' AND debit > 0
           AND (sales_invoice_id = $2 OR (sales_invoice_id IS NULL AND document_number = $3))
         ORDER BY created_at DESC LIMIT 1`,
        [ctx.companyId, invoice.id, invoice.invoiceNo],
      );
      const total = round2(Number(invoice.totalAmount) || 0);
      let journalNumber: string | null = null;
      if (prior?.[0]) {
        const p = prior[0];
        const journal = await this.autoPosting.postSalesInvoice(
          ctx.companyId,
          invoice.invoiceNo,
          invoice.id,
          total,
          ctx.actorId,
          manager,
          new Date(),
          {
            subtotal: Number(invoice.subtotal || 0),
            taxAmount: Number(invoice.taxAmount || 0),
            divisionId: invoice.divisionId || p.division_id || null,
            customerId: p.customer_id,
          },
        );
        journalNumber = journal?.journalNumber || null;
        await this.customerLedgerService.recordEntry(
          ctx.companyId,
          p.customer_id,
          {
            transactionDate: todayIso(),
            documentType: CustomerDocumentType.SALES_INVOICE,
            documentNumber: invoice.invoiceNo,
            reference: `Sales invoice ${invoice.invoiceNo} reopened`,
            debit: total,
            credit: 0,
            currency: 'PKR',
            dueDate: invoice.dueDate || p.due_date || null,
            paymentTerms: invoice.paymentTerms || p.payment_terms || null,
            divisionId: invoice.divisionId || p.division_id || null,
            salesOrderId: invoice.salesOrderId || null,
            socNumber: p.soc_number || null,
            salesInvoiceId: invoice.id,
            notes: `Sales invoice ${invoice.invoiceNo} reopened by Administrator: ${ctx.reason}`,
          },
          ctx.actorId,
          manager,
        );
        invoice.paidAmount = 0;
        invoice.status = 'Posted';
        await this.refreshInvoice(manager, invoice);
      } else {
        invoice.paidAmount = 0;
        invoice.balance = total;
        invoice.status = 'Pending';
        await manager.getRepository(SalesInvoice).save(invoice);
      }
      await this.audit(manager, ctx, {
        action: 'INVOICE_REOPENED',
        targetType: 'SALES_INVOICE',
        targetId: invoice.id,
        targetName: invoice.invoiceNo,
        previousStatus,
        details: prior?.[0]
          ? `Invoice ${invoice.invoiceNo} reopened and re-posted at Rs ${total.toLocaleString()} (journal ${journalNumber || '-'}).`
          : `Invoice ${invoice.invoiceNo} reopened to Pending (it had never been posted).`,
      });
      return { id: invoice.id, invoiceNo: invoice.invoiceNo, status: invoice.status, journal: journalNumber };
    });
  }

  // ---------------------------------------------------------------------------
  // Credit Notes / Sales Returns
  // ---------------------------------------------------------------------------

  private async lockReturn(manager: EntityManager, id: string, ctx: ActionContext): Promise<SalesReturn> {
    if (!isUuid(id)) throw new BadRequestException(`Invalid sales return ID format: ${id}`);
    const ret = await manager.getRepository(SalesReturn).findOne({
      where: { id, companyId: ctx.companyId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!ret) throw new NotFoundException(`Sales return '${id}' not found`);
    if (ret.salesOrderId) {
      const so = await manager.query(`SELECT division_id FROM erp_sales.sales_orders WHERE id = $1`, [ret.salesOrderId]);
      assertDivisionInScope(so?.[0]?.division_id ?? null, ctx.allowedDivisionIds);
    }
    return ret;
  }

  /** Takes returned goods back out of stock (mirror of Receive Stock). */
  private async reverseReturnStock(manager: EntityManager, ctx: ActionContext, ret: SalesReturn): Promise<number> {
    if (!ret.stockPosted || !ret.warehouseId) return 0;
    const lines = await manager.getRepository(SalesReturnLine).find({ where: { returnId: ret.id } });
    let count = 0;
    for (const line of lines) {
      const qty = Number(line.quantity) || 0;
      if (!line.itemId || qty <= 0) continue;
      const isGood = String(line.condition || 'GOOD').toUpperCase() === 'GOOD';
      await this.stockLedgerService.create(
        {
          companyId: ctx.companyId,
          transactionType: 'SALES_RETURN_REVERSAL',
          transactionDate: new Date(),
          itemId: line.itemId,
          warehouseId: ret.warehouseId,
          quantity: qty,
          uomId: line.uomId!,
          direction: 'OUT',
          referenceType: 'SALES_RETURN_REVERSAL',
          referenceId: ret.id,
          referenceNumber: ret.returnNumber,
          notes: `Sales return ${ret.returnNumber} cancelled by Administrator - returned stock reversed: ${ctx.reason}`,
          createdBy: ctx.actorId,
        },
        manager,
      );
      if (isGood) {
        await this.balanceService.updateBalance(ctx.companyId, line.itemId, ret.warehouseId, null, null, line.uomId!, qty, 'OUT', manager);
      }
      count += 1;
    }
    ret.stockPosted = false;
    return count;
  }

  /**
   * REVERSE: undo the posted credit note only; the return goes back to
   * Received / Approved so a corrected credit note can be issued.
   * CANCEL: undo the credit note AND the returned stock; the return is Cancelled.
   */
  async reverseCreditNote(id: string, reason: unknown, req: any, companyId: string, allowedDivisionIds?: DivisionAccess, mode: 'REVERSE' | 'CANCEL' = 'REVERSE') {
    const ctx = await this.begin(req, reason, companyId, allowedDivisionIds);
    return withTransaction(this.dataSource, async (manager) => {
      const ret = await this.lockReturn(manager, id, ctx);
      const previousStatus = String(ret.status || '');
      const upper = previousStatus.toUpperCase();
      if (mode === 'REVERSE' && !ret.creditPosted) {
        throw new BadRequestException(`Sales return ${ret.returnNumber} has no posted credit note to reverse.`);
      }
      if (mode === 'CANCEL' && ['CANCELLED', 'REJECTED'].includes(upper)) {
        throw new BadRequestException(`Sales return ${ret.returnNumber} is already ${previousStatus}.`);
      }
      const creditNoteNumber = ret.creditNoteNumber;
      let journals: string[] = [];
      if (ret.creditPosted) journals = await this.reverseCreditNoteCore(manager, ctx, ret);
      let stockLines = 0;
      if (mode === 'CANCEL') {
        stockLines = await this.reverseReturnStock(manager, ctx, ret);
        ret.status = 'CANCELLED';
      } else {
        ret.status = ret.stockPosted ? 'RECEIVED' : 'APPROVED';
      }
      ret.updatedBy = ctx.actorId || null;
      await manager.getRepository(SalesReturn).save(ret);
      await this.audit(manager, ctx, {
        action: mode === 'CANCEL' ? 'SALES_RETURN_CANCELLED' : 'CREDIT_NOTE_REVERSED',
        targetType: 'SALES_RETURN',
        targetId: ret.id,
        targetName: creditNoteNumber || ret.returnNumber,
        previousStatus,
        details:
          `${mode === 'CANCEL' ? 'Sales return' : 'Credit note'} ${creditNoteNumber || ret.returnNumber} (Rs ${round2(Number(ret.totalAmount)).toLocaleString()}) ` +
          `${mode === 'CANCEL' ? 'cancelled' : 'reversed'}. GL journals reversed: ${journals.join(', ') || 'none'}.` +
          (mode === 'CANCEL' ? ` Stock lines reversed: ${stockLines}.` : '') +
          ` New status: ${ret.status}.`,
      });
      return { id: ret.id, returnNumber: ret.returnNumber, creditNoteNumber, status: ret.status, journals, stockLines };
    });
  }

  /** Reopen a cancelled or rejected sales return so it can be processed again. */
  async reopenReturn(id: string, reason: unknown, req: any, companyId: string, allowedDivisionIds?: DivisionAccess) {
    const ctx = await this.begin(req, reason, companyId, allowedDivisionIds);
    return withTransaction(this.dataSource, async (manager) => {
      const ret = await this.lockReturn(manager, id, ctx);
      const previousStatus = String(ret.status || '');
      const upper = previousStatus.toUpperCase();
      if (!['CANCELLED', 'REJECTED'].includes(upper)) {
        throw new BadRequestException(`Sales return ${ret.returnNumber} is ${previousStatus}. Only cancelled or rejected returns can be reopened.`);
      }
      ret.status = upper === 'REJECTED' ? 'SUBMITTED' : ret.stockPosted ? 'RECEIVED' : 'APPROVED';
      ret.updatedBy = ctx.actorId || null;
      await manager.getRepository(SalesReturn).save(ret);
      await this.audit(manager, ctx, {
        action: 'SALES_RETURN_REOPENED',
        targetType: 'SALES_RETURN',
        targetId: ret.id,
        targetName: ret.returnNumber,
        previousStatus,
        details: `Sales return ${ret.returnNumber} reopened to ${ret.status}.`,
      });
      return { id: ret.id, returnNumber: ret.returnNumber, status: ret.status };
    });
  }
}
