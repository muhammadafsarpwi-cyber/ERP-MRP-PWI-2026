import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Supplier } from '../entities';
import { BASE_CURRENCY, round2 } from '../utils/procurement-fx.util';

export type SupplierLedgerEntryType = 'INVOICE' | 'PAYMENT' | 'DEBIT_NOTE' | 'REVERSAL' | 'ADJUSTMENT';

export interface SupplierLedgerEntry {
  date: string;
  type: SupplierLedgerEntryType;
  documentNumber: string;
  reference: string | null;
  description: string;
  /** Document currency and amount (e.g. CNY 12,000) for foreign-currency documents. */
  currencyCode: string;
  documentAmount: number | null;
  /** Base currency (PKR). Debit reduces what we owe; credit increases it. */
  debit: number;
  credit: number;
  balance: number;
}

export interface SupplierBalance {
  supplierId: string;
  /** Accounts Payable (2000) balance owed to the supplier, base currency. */
  balanceDue: number;
  /** Goods received but not yet invoiced (GRN Clearing 2010), base currency. */
  unbilledReceipts: number;
}

/**
 * Supplier Ledger (AP subledger).
 *
 * Read straight from the posted general-ledger lines tagged with the supplier
 * (party_type = 'SUPPLIER'), so it always reconciles with the GL:
 *   - Accounts Payable (2000): purchase invoices (credit), supplier payments
 *     and purchase-return debit notes (debit)  -> balance due;
 *   - GRN Clearing (2010): goods received but not yet invoiced -> unbilled receipts.
 * Document numbers / currencies are joined from invoices, returns and the
 * persisted supplier_payments table. All amounts are in the base currency (PKR).
 */
@Injectable()
export class SupplierLedgerService {
  constructor(
    @InjectRepository(Supplier)
    private readonly supplierRepo: Repository<Supplier>,
  ) {}

  private q(sql: string, params: unknown[]): Promise<any[]> {
    return this.supplierRepo.manager.query(sql, params);
  }

  async getBalances(companyId: string): Promise<SupplierBalance[]> {
    const rows = await this.q(
      `SELECT fl.party_id AS supplier_id,
              COALESCE(SUM(CASE WHEN fa.account_code = '2000' THEN fl.credit - fl.debit ELSE 0 END), 0) AS balance_due,
              COALESCE(SUM(CASE WHEN fa.account_code = '2010' THEN fl.credit - fl.debit ELSE 0 END), 0) AS unbilled
         FROM finance_journal_lines fl
         JOIN finance_journals fj ON fj.id = fl.journal_id
         JOIN finance_accounts fa ON fa.id = fl.account_id
        WHERE fj.company_id = $1
          AND fj.status = 'POSTED'
          AND fl.party_type = 'SUPPLIER'
          AND fl.party_id IS NOT NULL
          AND fa.account_code IN ('2000', '2010')
        GROUP BY fl.party_id`,
      [companyId],
    );
    return (rows || []).map((r) => ({
      supplierId: String(r.supplier_id),
      balanceDue: round2(Number(r.balance_due || 0)),
      unbilledReceipts: round2(Number(r.unbilled || 0)),
    }));
  }

  async getLedger(supplierId: string, companyId: string, range?: { from?: string; to?: string }) {
    const supplier = await this.supplierRepo.findOne({ where: { id: supplierId } });
    if (!supplier) throw new NotFoundException(`Supplier with ID '${supplierId}' not found`);
    if (companyId && supplier.companyId !== companyId) {
      throw new ForbiddenException('Supplier is outside your organization scope');
    }

    const params: unknown[] = [supplier.companyId, supplierId];
    let dateFilter = '';
    if (range?.from) { params.push(range.from); dateFilter += ` AND fj.entry_date >= $${params.length}`; }
    if (range?.to) { params.push(range.to); dateFilter += ` AND fj.entry_date <= $${params.length}`; }

    // Opening balance = everything before the "from" date.
    let opening = 0;
    if (range?.from) {
      const o = await this.q(
        `SELECT COALESCE(SUM(fl.credit - fl.debit), 0) AS amount
           FROM finance_journal_lines fl
           JOIN finance_journals fj ON fj.id = fl.journal_id
           JOIN finance_accounts fa ON fa.id = fl.account_id
          WHERE fj.company_id = $1 AND fj.status = 'POSTED'
            AND fl.party_type = 'SUPPLIER' AND fl.party_id = $2
            AND fa.account_code = '2000' AND fj.entry_date < $3`,
        [supplier.companyId, supplierId, range.from],
      );
      opening = round2(Number(o?.[0]?.amount || 0));
    }

    const rows = await this.q(
      `SELECT fj.id AS journal_id, fj.entry_date, fj.journal_type, fj.reference_type, fj.reference_id,
              fj.journal_number, fl.debit, fl.credit, fl.description,
              pi.invoice_code, pi.supplier_invoice_number, pi.currency_code AS inv_currency, pi.total_amount AS inv_total,
              pr.return_code, pr.currency_code AS ret_currency, pr.total_amount AS ret_total,
              sp.payment_number, sp.currency_code AS pay_currency, sp.amount AS pay_amount, sp.reference AS pay_reference
         FROM finance_journal_lines fl
         JOIN finance_journals fj ON fj.id = fl.journal_id
         JOIN finance_accounts fa ON fa.id = fl.account_id
         LEFT JOIN supplier_payments sp ON sp.journal_id = fj.id
         LEFT JOIN purchase_invoices pi ON fj.reference_type IN ('PURCHASE_INVOICE', 'PURCHASE_INVOICE_REVERSAL') AND pi.id::text = fj.reference_id::text
         LEFT JOIN purchase_returns pr ON fj.reference_type IN ('PURCHASE_RETURN', 'PURCHASE_RETURN_REVERSAL') AND pr.id::text = fj.reference_id::text
        WHERE fj.company_id = $1 AND fj.status = 'POSTED'
          AND fl.party_type = 'SUPPLIER' AND fl.party_id = $2
          AND fa.account_code = '2000' ${dateFilter}
        ORDER BY fj.entry_date ASC, fj.created_at ASC, fl.line_number ASC`,
      params,
    );

    let balance = opening;
    let totalInvoiced = 0;
    let totalPaid = 0;
    let totalDebitNotes = 0;
    const entries: SupplierLedgerEntry[] = (rows || []).map((r) => {
      const debit = round2(Number(r.debit || 0));
      const credit = round2(Number(r.credit || 0));
      let type: SupplierLedgerEntryType = 'ADJUSTMENT';
      let documentNumber = r.journal_number;
      let reference: string | null = null;
      let currencyCode = BASE_CURRENCY;
      let documentAmount: number | null = null;

      const isReversal = String(r.reference_type || '').endsWith('_REVERSAL');
      if (isReversal) {
        // Reversal of an invoice / payment / debit note: shown as its own line,
        // netted out of the total it reverses.
        type = 'REVERSAL';
        documentNumber = r.invoice_code || r.return_code || r.journal_number;
        reference = r.journal_number;
        currencyCode = r.inv_currency || r.ret_currency || BASE_CURRENCY;
        if (r.journal_type === 'PAYMENT') totalPaid += debit - credit;
        else if (r.reference_type === 'PURCHASE_RETURN_REVERSAL') totalDebitNotes += debit - credit;
        else totalInvoiced += credit - debit;
      } else if (r.payment_number || r.journal_type === 'PAYMENT') {
        type = 'PAYMENT';
        documentNumber = r.payment_number || r.journal_number;
        reference = r.invoice_code || r.pay_reference || null;
        currencyCode = r.pay_currency || r.inv_currency || BASE_CURRENCY;
        documentAmount = r.pay_amount !== null && r.pay_amount !== undefined ? Number(r.pay_amount) : null;
        totalPaid += debit - credit;
      } else if (r.reference_type === 'PURCHASE_RETURN') {
        type = 'DEBIT_NOTE';
        documentNumber = r.return_code || r.journal_number;
        currencyCode = r.ret_currency || BASE_CURRENCY;
        documentAmount = r.ret_total !== null && r.ret_total !== undefined ? Number(r.ret_total) : null;
        totalDebitNotes += debit - credit;
      } else if (r.reference_type === 'PURCHASE_INVOICE') {
        type = 'INVOICE';
        documentNumber = r.invoice_code || r.journal_number;
        reference = r.supplier_invoice_number || null;
        currencyCode = r.inv_currency || BASE_CURRENCY;
        documentAmount = r.inv_total !== null && r.inv_total !== undefined ? Number(r.inv_total) : null;
        totalInvoiced += credit - debit;
      }
      balance = round2(balance + credit - debit);
      return {
        date: String(r.entry_date instanceof Date ? r.entry_date.toISOString() : r.entry_date).slice(0, 10),
        type,
        documentNumber,
        reference,
        description: r.description || '',
        currencyCode,
        documentAmount,
        debit,
        credit,
        balance,
      };
    });

    const [balances] = await Promise.all([this.getBalances(supplier.companyId)]);
    const own = balances.find((b) => b.supplierId === supplierId);

    const openInvoices = await this.q(
      `SELECT id, invoice_code, supplier_invoice_number, invoice_date, due_date, status, currency_code,
              exchange_rate, total_amount, paid_amount, payment_status
         FROM purchase_invoices
        WHERE company_id = $1 AND supplier_id = $2
          AND status IN ('APPROVED', 'POSTED')
          AND COALESCE(total_amount, 0) - COALESCE(paid_amount, 0) > 0.005
        ORDER BY invoice_date ASC NULLS LAST, created_at ASC`,
      [supplier.companyId, supplierId],
    );

    const purchaseOrders = await this.q(
      `SELECT po.id, po.po_code, po.status, po.order_date, po.currency_code, po.exchange_rate,
              po.total_amount, po.received_amount, po.invoiced_amount,
              COALESCE((SELECT SUM(pi.paid_amount) FROM purchase_invoices pi
                         WHERE pi.po_id = po.id AND pi.status <> 'CANCELLED'), 0) AS paid_amount
         FROM purchase_orders po
        WHERE po.company_id = $1 AND po.supplier_id = $2
        ORDER BY po.order_date DESC NULLS LAST, po.created_at DESC`,
      [supplier.companyId, supplierId],
    );

    return {
      supplier: { id: supplier.id, supplierCode: supplier.supplierCode, name: supplier.name, currencyCode: supplier.currencyCode },
      baseCurrency: BASE_CURRENCY,
      summary: {
        openingBalance: opening,
        totalInvoiced: round2(totalInvoiced),
        totalPaid: round2(totalPaid),
        totalDebitNotes: round2(totalDebitNotes),
        balanceDue: range?.from || range?.to ? balance : round2(own?.balanceDue ?? balance),
        unbilledReceipts: round2(own?.unbilledReceipts ?? 0),
      },
      entries,
      openInvoices: (openInvoices || []).map((i) => ({
        id: i.id,
        invoiceCode: i.invoice_code,
        supplierInvoiceNumber: i.supplier_invoice_number,
        invoiceDate: i.invoice_date,
        dueDate: i.due_date,
        status: i.status,
        currencyCode: i.currency_code || BASE_CURRENCY,
        totalAmount: Number(i.total_amount || 0),
        paidAmount: Number(i.paid_amount || 0),
        dueAmount: round2(Number(i.total_amount || 0) - Number(i.paid_amount || 0)),
        paymentStatus: i.payment_status,
      })),
      purchaseOrders: (purchaseOrders || []).map((p) => ({
        id: p.id,
        poCode: p.po_code,
        status: p.status,
        orderDate: p.order_date,
        currencyCode: p.currency_code || BASE_CURRENCY,
        totalAmount: Number(p.total_amount || 0),
        receivedAmount: Number(p.received_amount || 0),
        invoicedAmount: Number(p.invoiced_amount || 0),
        paidAmount: Number(p.paid_amount || 0),
        dueAmount: round2(Math.max(0, Number(p.total_amount || 0) - Number(p.paid_amount || 0))),
      })),
    };
  }
}
