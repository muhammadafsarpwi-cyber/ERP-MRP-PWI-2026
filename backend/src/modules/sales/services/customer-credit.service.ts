import { Injectable, BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Customer } from '../../customer/entities/customer.entity';
import { extractAuditActor, isAdministratorRequest } from '../../../common/utils/admin-override.util';
import { recordActivityLog } from '../../../common/utils/activity-log.util';

export interface CreditPolicyEvaluation {
  customerId: string;
  customerCode: string;
  customerName: string;
  creditHold: boolean;
  creditHoldReason: string | null;
  creditLimit: number;
  creditDays: number;
  paymentTerms: string;
  billToBill: boolean;
  currentLedgerBalance: number;
  unpostedInvoicesBalance: number;
  /** Ledger balance + posted-but-unledgered invoices. */
  currentBalance: number;
  /** Confirmed deliveries that have not been invoiced yet. */
  uninvoicedDeliveriesExposure: number;
  /** Undelivered value of confirmed / in-progress sales orders. */
  openOrdersExposure: number;
  /** currentBalance + uninvoiced deliveries + open orders. */
  totalExposure: number;
  unadjustedAdvanceBalance: number;
  openInvoiceCount: number;
  proposedAmount: number;
  projectedBalance: number;
  availableCredit: number | null;
  overdueAmount: number;
  overdueCount: number;
  exceedsCreditLimit: boolean;
  /** Bill-to-Bill customer with an unsettled previous invoice. */
  billToBillViolation: boolean;
  allowedWithoutOverride: boolean;
  violationReason: string | null;
}

/** Minimum length of an Administrator credit-override reason. */
export const MIN_CREDIT_OVERRIDE_REASON = 5;

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

/** True for Bill-to-Bill payment terms (each invoice must be settled before the next supply). */
export function isBillToBillTerms(terms: string | null | undefined): boolean {
  return /bill\s*[-_ ]?\s*to\s*[-_ ]?\s*bill/i.test(String(terms || ''));
}

/**
 * Pure policy decision, shared by the service and unit tests.
 * - Credit hold always blocks.
 * - With `enforceLimit` (deliveries / dispatch): credit limit on total exposure,
 *   overdue invoices and Bill-to-Bill terms also block.
 */
export function decideCreditBlock(
  e: Pick<CreditPolicyEvaluation, 'creditHold' | 'exceedsCreditLimit' | 'overdueCount' | 'billToBillViolation'>,
  enforceLimit: boolean,
): boolean {
  if (e.creditHold) return true;
  if (!enforceLimit) return false;
  return e.exceedsCreditLimit || e.overdueCount > 0 || e.billToBillViolation;
}

@Injectable()
export class CustomerCreditService {
  private readonly logger = new Logger(CustomerCreditService.name);

  constructor(
    @InjectRepository(Customer)
    private readonly customerRepo: Repository<Customer>,
  ) {}

  async evaluatePolicy(
    companyId: string,
    customerId: string,
    proposedAmount = 0,
    manager?: EntityManager,
  ): Promise<CreditPolicyEvaluation> {
    const repo = manager ? manager.getRepository(Customer) : this.customerRepo;
    const customer =
      (await repo.findOne({ where: { id: customerId, companyId } })) || (await repo.findOne({ where: { id: customerId } }));
    if (!customer) {
      return {
        customerId,
        customerCode: '-',
        customerName: 'Customer',
        creditHold: false,
        creditHoldReason: null,
        creditLimit: 0,
        creditDays: 0,
        paymentTerms: 'Cash / Immediate',
        billToBill: false,
        currentLedgerBalance: 0,
        unpostedInvoicesBalance: 0,
        currentBalance: 0,
        uninvoicedDeliveriesExposure: 0,
        openOrdersExposure: 0,
        totalExposure: 0,
        unadjustedAdvanceBalance: 0,
        openInvoiceCount: 0,
        proposedAmount: round2(proposedAmount),
        projectedBalance: round2(proposedAmount),
        availableCredit: null,
        overdueAmount: 0,
        overdueCount: 0,
        exceedsCreditLimit: false,
        billToBillViolation: false,
        allowedWithoutOverride: true,
        violationReason: null,
      };
    }
    return this.computeEvaluation(customer, companyId, proposedAmount, manager);
  }

  private async computeEvaluation(
    customer: Customer,
    companyId: string,
    proposedAmount: number,
    manager?: EntityManager,
  ): Promise<CreditPolicyEvaluation> {
    let currentLedgerBalance = 0;
    let unpostedInvoicesBalance = 0;
    let uninvoicedDeliveriesExposure = 0;
    let openOrdersExposure = 0;
    let unadjustedAdvanceBalance = 0;
    let overdueAmount = 0;
    let overdueCount = 0;
    let openInvoiceCount = 0;

    const q: any = manager || this.customerRepo.manager;
    if (typeof q?.query === 'function') {
      // Inside a transaction a failed query aborts it, so queries run sequentially
      // and errors propagate (the caller's transaction rolls back) instead of
      // silently evaluating with zero exposure.
      const ledRows: any[] = await q.query(
        `SELECT COALESCE(SUM(debit - credit), 0) AS net_bal
         FROM public.customer_ledger WHERE company_id = $1 AND customer_id = $2`,
        [companyId, customer.id],
      );
      const invRows: any[] = await q.query(
        `SELECT si.id, si.balance, si.due_date, si.status,
                EXISTS (SELECT 1 FROM public.customer_ledger cl
                        WHERE cl.customer_id = $2 AND cl.document_type = 'SALES_INVOICE'
                          AND cl.document_number = si.invoice_no AND cl.debit > 0) AS has_ledger_row
         FROM erp_sales.sales_invoices si
         WHERE si.company_id = $1 AND si.customer_id = $2 AND si.deleted_at IS NULL
           AND LOWER(COALESCE(si.status, 'pending')) IN ('posted', 'partial', 'partially_paid', 'overdue')
           AND COALESCE(si.balance, 0) > 0.009`,
        [companyId, customer.id],
      );
      const delRows: any[] = await q.query(
        `SELECT COALESCE(SUM(d.total_amount), 0) AS uninvoiced
         FROM erp_sales.sales_deliveries d
         WHERE d.company_id = $1 AND d.customer_id = $2 AND d.deleted_at IS NULL
           AND UPPER(COALESCE(d.status, '')) = 'CONFIRMED'
           AND NOT EXISTS (SELECT 1 FROM erp_sales.sales_invoices si
                           WHERE si.sales_delivery_id = d.id AND si.deleted_at IS NULL
                             AND LOWER(COALESCE(si.status, '')) <> 'cancelled')`,
        [companyId, customer.id],
      );
      const soRows: any[] = await q.query(
        `SELECT COALESCE(SUM(GREATEST(so.total_amount - COALESCE(dl.delivered, 0), 0)), 0) AS open_orders_total
         FROM erp_sales.sales_orders so
         LEFT JOIN (SELECT sales_order_id, SUM(total_amount) AS delivered
                    FROM erp_sales.sales_deliveries
                    WHERE deleted_at IS NULL AND UPPER(COALESCE(status, '')) <> 'CANCELLED'
                    GROUP BY sales_order_id) dl ON dl.sales_order_id = so.id
         WHERE so.company_id = $1 AND so.customer_id = $2 AND so.deleted_at IS NULL
           AND LOWER(COALESCE(so.status, 'draft')) IN ('confirmed', 'processing', 'approved', 'in progress', 'partially delivered')`,
        [companyId, customer.id],
      );
      const advRows: any[] = await q.query(
        `SELECT COALESCE(SUM(unallocated_advance_amount), 0) AS unalloc
         FROM erp_sales.customer_receipts
         WHERE company_id = $1 AND customer_id = $2 AND deleted_at IS NULL
           AND status = 'POSTED' AND COALESCE(clearance_status, 'CLEARED') <> 'BOUNCED'`,
        [companyId, customer.id],
      );

      currentLedgerBalance = round2(Number(ledRows?.[0]?.net_bal || 0));
      uninvoicedDeliveriesExposure = round2(Number(delRows?.[0]?.uninvoiced || 0));
      openOrdersExposure = round2(Number(soRows?.[0]?.open_orders_total || 0));
      unadjustedAdvanceBalance = round2(Number(advRows?.[0]?.unalloc || 0));

      const today = new Date();
      const todayDay = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
      for (const inv of invRows || []) {
        const bal = round2(Number(inv.balance || 0));
        openInvoiceCount += 1;
        if (!inv.has_ledger_row) unpostedInvoicesBalance = round2(unpostedInvoicesBalance + bal);
        if (inv.due_date) {
          const d = new Date(inv.due_date);
          const dueDay = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
          if (dueDay < todayDay) {
            overdueAmount = round2(overdueAmount + bal);
            overdueCount += 1;
          }
        }
      }
    }

    const creditHold = Boolean(customer.creditHold);
    const creditLimit = round2(Number(customer.creditLimit) || 0);
    const creditDays = Number(customer.creditDays) || 0;
    const paymentTerms = customer.paymentTerms || (creditDays > 0 ? `Net ${creditDays} Days` : 'Cash / Immediate');
    const billToBill = isBillToBillTerms(paymentTerms);

    const currentBalance = round2(currentLedgerBalance + unpostedInvoicesBalance);
    const totalExposure = round2(currentBalance + uninvoicedDeliveriesExposure + openOrdersExposure);
    const addAmt = round2(Number(proposedAmount) || 0);
    const projectedBalance = round2(totalExposure + addAmt);
    const availableCredit = creditLimit > 0 ? round2(creditLimit - totalExposure) : null;
    const exceedsCreditLimit = creditLimit > 0 && projectedBalance > creditLimit;
    const billToBillViolation = billToBill && openInvoiceCount > 0;

    const reasons: string[] = [];
    if (creditHold) {
      reasons.push(`Customer ${customer.name} is on credit hold${customer.creditHoldReason ? ` (${customer.creditHoldReason})` : ''}`);
    }
    if (exceedsCreditLimit) {
      reasons.push(
        `Credit limit exceeded for ${customer.name}: exposure Rs ${totalExposure.toLocaleString()} ` +
          `(ledger and invoices Rs ${currentBalance.toLocaleString()}, un-invoiced deliveries Rs ${uninvoicedDeliveriesExposure.toLocaleString()}, ` +
          `open orders Rs ${openOrdersExposure.toLocaleString()}) + this document Rs ${addAmt.toLocaleString()} = Rs ${projectedBalance.toLocaleString()} ` +
          `> credit limit Rs ${creditLimit.toLocaleString()}`,
      );
    }
    if (overdueCount > 0) {
      reasons.push(`${customer.name} has ${overdueCount} overdue invoice(s) totalling Rs ${overdueAmount.toLocaleString()}`);
    }
    if (billToBillViolation) {
      reasons.push(`${customer.name} is on Bill-to-Bill terms and has ${openInvoiceCount} unsettled invoice(s); the previous bill must be paid first`);
    }

    const base = { creditHold, exceedsCreditLimit, overdueCount, billToBillViolation };
    return {
      customerId: customer.id,
      customerCode: customer.customerCode,
      customerName: customer.name,
      creditHold,
      creditHoldReason: customer.creditHoldReason || null,
      creditLimit,
      creditDays,
      paymentTerms,
      billToBill,
      currentLedgerBalance,
      unpostedInvoicesBalance,
      currentBalance,
      uninvoicedDeliveriesExposure,
      openOrdersExposure,
      totalExposure,
      unadjustedAdvanceBalance,
      openInvoiceCount,
      proposedAmount: addAmt,
      projectedBalance,
      availableCredit,
      overdueAmount,
      overdueCount,
      exceedsCreditLimit,
      billToBillViolation,
      allowedWithoutOverride: !decideCreditBlock(base, true),
      violationReason: reasons.length > 0 ? reasons.join('. ') : null,
    };
  }

  /**
   * Validates credit policy before Order / Delivery creation or confirmation.
   * - `enforceCreditLimit` true (default; deliveries / dispatch): credit hold,
   *   credit limit on total exposure, overdue invoices and Bill-to-Bill terms block.
   * - `enforceCreditLimit` false (sales orders): only credit hold blocks.
   * A block can be overridden ONLY by a Super Administrator / Administrator
   * with a reason of at least 5 characters; the override is written to
   * `activity_logs` with the caller's manager (inside its transaction).
   */
  async assertAllowedOrOverride(options: {
    companyId: string;
    customerId: string;
    proposedAmount: number;
    documentLabel: string;
    creditOverride?: boolean;
    creditOverrideReason?: string;
    userId?: string;
    enforceCreditLimit?: boolean;
    req?: any;
    manager?: EntityManager;
    targetType?: string;
    targetId?: string;
  }): Promise<{ evaluation: CreditPolicyEvaluation; overrideAuditNote: string | null }> {
    const evaluation = await this.evaluatePolicy(options.companyId, options.customerId, options.proposedAmount, options.manager);
    const enforceLimit = options.enforceCreditLimit !== false;
    if (!decideCreditBlock(evaluation, enforceLimit)) {
      return { evaluation, overrideAuditNote: null };
    }

    const blockingReason = enforceLimit
      ? evaluation.violationReason || 'Credit policy restriction'
      : `Customer ${evaluation.customerName} is on credit hold${evaluation.creditHoldReason ? ` (${evaluation.creditHoldReason})` : ''}`;

    if (!options.creditOverride) {
      throw new BadRequestException({
        message: `${blockingReason}. Only a Super Administrator or Administrator can override this with a reason.`,
        code: 'CREDIT_POLICY_VIOLATION',
        policy: evaluation,
      });
    }

    const auditManager: any = options.manager || this.customerRepo.manager;
    const isAdmin = options.req ? await isAdministratorRequest(options.req, auditManager) : false;
    if (!isAdmin) {
      throw new ForbiddenException('Only a Super Administrator or Administrator can override the customer credit policy.');
    }
    const reasonText = String(options.creditOverrideReason || '').trim();
    if (reasonText.length < MIN_CREDIT_OVERRIDE_REASON) {
      throw new BadRequestException(`A credit override reason of at least ${MIN_CREDIT_OVERRIDE_REASON} characters is required.`);
    }

    const actor = extractAuditActor(options.req);
    const ts = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const auditNote = `[Credit override on ${options.documentLabel} at ${ts} by ${actor.email || options.userId || 'Administrator'}]: ${reasonText} (${blockingReason})`;
    await recordActivityLog(auditManager, {
      actor,
      actorId: options.userId,
      action: 'CREDIT_OVERRIDE',
      targetType: options.targetType || 'CUSTOMER',
      targetId: options.targetId || evaluation.customerId,
      targetName: options.documentLabel,
      details:
        `Credit policy overridden for ${evaluation.customerName} (${evaluation.customerCode}) on ${options.documentLabel}. ` +
        `Blocked by: ${blockingReason}. Reason: ${reasonText}`,
    });
    return { evaluation, overrideAuditNote: auditNote };
  }
}
