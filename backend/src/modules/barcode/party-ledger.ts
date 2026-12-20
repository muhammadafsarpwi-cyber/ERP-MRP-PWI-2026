import { ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { Party } from '../auth/party-access';

const customerLines = `
  SELECT l.transaction_date AS day, l.created_at, l.id, 0 AS sequence, l.currency,
    l.document_number AS reference, l.document_type AS kind, l.debit, l.credit,
    CASE WHEN l.document_type='SALES_INVOICE' THEN l.debit-l.credit ELSE 0 END AS billed,
    CASE WHEN l.document_type IN ('CUSTOMER_PAYMENT','ADVANCE_RECEIPT') THEN l.credit-l.debit ELSE 0 END AS paid
  FROM public.customer_ledger l
  WHERE l.company_id=$1 AND l.customer_id=$2 AND l.is_active AND l.status='POSTED'`;

// Supplier control account is in base currency. Source documents retain their own currency.
const supplierLines = `
  SELECT j.entry_date AS day, j.created_at, l.id, l.line_number AS sequence, 'PKR' AS currency,
    COALESCE(i.invoice_code, p.payment_number, j.journal_number) AS reference,
    CASE WHEN j.journal_type='PAYMENT' OR p.payment_number IS NOT NULL THEN 'SUPPLIER_PAYMENT'
      ELSE COALESCE(j.reference_type, j.journal_type) END AS kind,
    l.debit, l.credit,
    CASE WHEN j.journal_type<>'PAYMENT' AND p.payment_number IS NULL
      AND j.reference_type IN ('PURCHASE_INVOICE','PURCHASE_INVOICE_REVERSAL') THEN l.credit-l.debit ELSE 0 END AS billed,
    CASE WHEN j.journal_type='PAYMENT' OR p.payment_number IS NOT NULL THEN l.debit-l.credit ELSE 0 END AS paid
  FROM public.finance_journal_lines l
  JOIN public.finance_journals j ON j.id=l.journal_id
  JOIN public.finance_accounts a ON a.id=l.account_id AND a.company_id=j.company_id
  LEFT JOIN public.purchase_invoices i ON i.company_id=j.company_id AND i.supplier_id=l.party_id
    AND j.reference_type IN ('PURCHASE_INVOICE','PURCHASE_INVOICE_REVERSAL') AND i.id::text=j.reference_id::text
  LEFT JOIN LATERAL (
    SELECT payment_number FROM public.supplier_payments
    WHERE journal_id=j.id AND supplier_id=l.party_id AND company_id=j.company_id ORDER BY payment_number LIMIT 1
  ) p ON true
  WHERE j.company_id=$1 AND l.party_id=$2 AND l.party_type='SUPPLIER' AND j.status='POSTED' AND a.account_code='2000'`;

// Legacy sales customers can have a different UUID. Require explicit ownership and
// reject conflicting ledger links. Never infer identity from a party name.
const customerInvoices = `
  SELECT i.id, i.invoice_no AS reference, i.invoice_date AS day, i.status, i.total_amount AS amount, 'PKR' AS currency
  FROM erp_sales.sales_invoices i
  WHERE i.company_id=$1 AND i.deleted_at IS NULL
    AND lower(i.status) IN ('posted','partial','partially_paid','paid','settled','overdue')
    AND (i.customer_id=$2 OR (
      NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id=$1 AND c.id=i.customer_id)
      AND EXISTS (SELECT 1 FROM public.customer_ledger l WHERE l.company_id=$1 AND l.customer_id=$2
        AND l.sales_invoice_id=i.id AND l.document_type='SALES_INVOICE' AND l.status='POSTED' AND l.is_active)))
    AND NOT EXISTS (SELECT 1 FROM public.customer_ledger l WHERE l.company_id=$1
      AND l.sales_invoice_id=i.id AND l.customer_id<>$2)`;

const supplierInvoices = `
  SELECT id, invoice_code AS reference, invoice_date AS day, status, total_amount AS amount, currency_code AS currency
  FROM public.purchase_invoices WHERE company_id=$1 AND supplier_id=$2 AND status IN ('APPROVED','POSTED')`;

type Scan = { type?: string; code?: string };
type Invoice = { reference: string; date: string; amount: string; status: string; currency: string; highlighted: boolean };

export async function statement(manager: EntityManager, party: Party, scan: Scan) {
  const customer = party.type === 'CUSTOMER';
  const params = [party.companyId, party.id];
  const invoiceScan = scan.type === 'INVOICE' && customer;
  if (scan.type || scan.code) {
    if (!scan.code || (!invoiceScan && scan.type !== party.type)) throw new ForbiddenException();
    if (!invoiceScan && scan.code !== party.code && scan.code !== party.id) {
      const [match] = await manager.query(`SELECT 1 FROM public.barcodes WHERE company_id=$1 AND entity_id=$2
        AND entity_type=$3 AND barcode_value=$4 AND is_active AND status='ACTIVE'`, [...params, party.type, scan.code]);
      if (!match) throw new ForbiddenException();
    }
  }

  const invoices: Invoice[] = await manager.query(`WITH owned AS (${customer ? customerInvoices : supplierInvoices})
    SELECT reference, day::date::text AS date, status, amount, currency,
      ($3::text IS NOT NULL AND (reference=$3 OR id::text=$3 OR EXISTS (
        SELECT 1 FROM public.barcodes b WHERE b.company_id=$1 AND b.entity_type='INVOICE' AND b.entity_id=owned.id
          AND b.barcode_value=$3 AND b.is_active AND b.status='ACTIVE'))) AS highlighted
    FROM owned ORDER BY day, reference, id`, [...params, invoiceScan ? scan.code : null]);
  if (invoiceScan && invoices.filter(row => row.highlighted).length !== 1) throw new ForbiddenException();

  const lines = await manager.query(`WITH movements AS (${customer ? customerLines : supplierLines})
    SELECT day::date::text AS date, reference, kind, debit, credit, currency,
      SUM(${customer ? 'debit-credit' : 'credit-debit'}) OVER w AS balance,
      SUM(billed) OVER w AS billed, SUM(paid) OVER w AS paid
    FROM movements WINDOW w AS (PARTITION BY currency ORDER BY day, created_at, sequence, id ROWS UNBOUNDED PRECEDING)
    ORDER BY day, created_at, sequence, id`, params);
  return { name: party.name, type: party.type, code: party.code, lines, invoices };
}
