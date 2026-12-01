import { ForbiddenException } from '@nestjs/common';
import { SupplierLedgerService } from './supplier-ledger.service';

/** C13 - the Supplier Ledger is read from posted AP (2000) / GRN Clearing (2010) lines. */
describe('SupplierLedgerService', () => {
  const COMPANY = 'company-1';
  const SUPPLIER = 'supplier-1';
  let query: jest.Mock;
  let service: SupplierLedgerService;

  beforeEach(() => {
    query = jest.fn(async (sql: string) => {
      const q = String(sql);
      if (q.includes('GROUP BY fl.party_id')) {
        return [{ supplier_id: SUPPLIER, balance_due: '1048.00', unbilled: '500.00' }];
      }
      if (q.includes('LEFT JOIN supplier_payments sp')) {
        return [
          { entry_date: '2026-12-01', journal_type: 'PURCHASE_INVOICE', reference_type: 'PURCHASE_INVOICE', journal_number: 'JV-1',
            debit: '0', credit: '1298', invoice_code: 'PINV-001', supplier_invoice_number: 'SUP-77', inv_currency: 'PKR', inv_total: '1298' },
          { entry_date: '2026-12-02', journal_type: 'PAYMENT', reference_type: 'PURCHASE_INVOICE', journal_number: 'PV-1',
            debit: '400', credit: '0', invoice_code: 'PINV-001', payment_number: 'SPAY-2026-00001', pay_currency: 'PKR', pay_amount: '400' },
          { entry_date: '2026-12-03', journal_type: 'PURCHASE_INVOICE', reference_type: 'PURCHASE_RETURN', journal_number: 'JV-2',
            debit: '150', credit: '0', return_code: 'RET-001', ret_currency: 'PKR', ret_total: '150' },
          { entry_date: '2026-12-04', journal_type: 'PURCHASE_INVOICE', reference_type: 'PURCHASE_INVOICE', journal_number: 'JV-3',
            debit: '0', credit: '300', invoice_code: 'PINV-002', inv_currency: 'CNY', inv_total: '7.5' },
        ];
      }
      if (q.includes('FROM purchase_invoices') && q.includes('payment_status')) {
        return [{ id: 'inv-1', invoice_code: 'PINV-001', status: 'POSTED', currency_code: 'PKR', total_amount: '1298', paid_amount: '400' }];
      }
      if (q.includes('FROM purchase_orders po')) {
        return [{ id: 'po-1', po_code: 'PO-1', status: 'FULLY_INVOICED', currency_code: 'PKR', total_amount: '1298', received_amount: '1000', invoiced_amount: '1298', paid_amount: '400' }];
      }
      return [];
    });
    const repo: any = {
      findOne: jest.fn(async () => ({ id: SUPPLIER, companyId: COMPANY, supplierCode: 'SUP-1', name: 'Supplier One', currencyCode: 'PKR' })),
      manager: { query },
    };
    service = new SupplierLedgerService(repo);
  });

  it('builds a running AP balance from invoices, payments and debit notes', async () => {
    const ledger = await service.getLedger(SUPPLIER, COMPANY);
    expect(ledger.entries.map((e) => [e.type, e.documentNumber, e.balance])).toEqual([
      ['INVOICE', 'PINV-001', 1298],
      ['PAYMENT', 'SPAY-2026-00001', 898],
      ['DEBIT_NOTE', 'RET-001', 748],
      ['INVOICE', 'PINV-002', 1048],
    ]);
    expect(ledger.entries[3]).toEqual(expect.objectContaining({ currencyCode: 'CNY', documentAmount: 7.5, credit: 300 }));
    expect(ledger.summary).toEqual(expect.objectContaining({
      totalInvoiced: 1598, totalPaid: 400, totalDebitNotes: 150, balanceDue: 1048, unbilledReceipts: 500,
    }));
    expect(ledger.openInvoices[0]).toEqual(expect.objectContaining({ invoiceCode: 'PINV-001', dueAmount: 898 }));
    expect(ledger.purchaseOrders[0]).toEqual(expect.objectContaining({ paidAmount: 400, dueAmount: 898 }));
  });

  it('only reads posted AP lines tagged with the supplier', async () => {
    await service.getLedger(SUPPLIER, COMPANY);
    const entrySql = query.mock.calls.map(([s]) => String(s)).find((s) => s.includes('LEFT JOIN supplier_payments sp'))!;
    expect(entrySql).toMatch(/fj\.status = 'POSTED'/);
    expect(entrySql).toMatch(/fl\.party_type = 'SUPPLIER'/);
    expect(entrySql).toMatch(/fa\.account_code = '2000'/);
  });

  it('returns per-supplier balances for the supplier list', async () => {
    await expect(service.getBalances(COMPANY)).resolves.toEqual([
      { supplierId: SUPPLIER, balanceDue: 1048, unbilledReceipts: 500 },
    ]);
  });

  it('refuses a supplier from another company', async () => {
    await expect(service.getLedger(SUPPLIER, 'other-company')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
