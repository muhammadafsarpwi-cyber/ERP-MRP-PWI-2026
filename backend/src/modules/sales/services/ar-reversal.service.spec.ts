import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { ArReversalService } from './ar-reversal.service';
import { deriveInvoiceStatus, requireReversalReason } from './ar-reversal.util';
import { CustomerReceipt, CustomerReceiptAllocation, SalesInvoice, SalesReturn } from '../entities';
import { CustomerDocumentType, CustomerLedgerEntry } from '../../customer/entities/customer-ledger.entity';

let mockIsAdmin = true;
jest.mock('../../../common/utils/admin-override.util', () => ({
  isAdministratorRequest: jest.fn(async () => mockIsAdmin),
  extractAuditActor: jest.fn(() => ({ email: 'admin@example.test', ipAddress: '127.0.0.1', userAgent: 'jest' })),
}));
jest.mock('../../../common/transaction.util', () => ({
  withTransaction: jest.fn(async (ds: any, work: any) => work(ds.__manager)),
}));

const COMPANY = 'company-1';
const RECEIPT_ID = '11111111-1111-4111-8111-111111111111';
const INV_A = '22222222-2222-4222-8222-222222222222';
const INV_B = '33333333-3333-4333-8333-333333333333';
const ADMIN_REQ = { user: { id: '44444444-4444-4444-8444-444444444444' } };

/** Minimal in-memory EntityManager: find by equality, save, locked getOne by id. */
function buildManager(tables: Map<any, any[]>) {
  const queries: Array<{ sql: string; params: any[] }> = [];
  const repo = (entity: any) => {
    const rows = tables.get(entity) ?? [];
    tables.set(entity, rows);
    const matches = (row: any, where: any) => Object.entries(where || {}).every(([k, v]) => row[k] === v);
    return {
      find: jest.fn(async (opts: any) => rows.filter((r) => matches(r, opts?.where))),
      findOne: jest.fn(async (opts: any) => rows.find((r) => matches(r, opts?.where)) ?? null),
      save: jest.fn(async (row: any) => {
        if (!rows.includes(row)) rows.push(row);
        return row;
      }),
      createQueryBuilder: jest.fn(() => {
        const params: any = {};
        const qb: any = {
          setLock: () => qb,
          withDeleted: () => qb,
          where: (_: string, p: any) => Object.assign(params, p) && qb,
          andWhere: (_: string, p: any) => Object.assign(params, p) && qb,
          getOne: async () => rows.find((r) => r.id === params.id) ?? null,
        };
        return qb;
      }),
    };
  };
  const manager: any = {
    getRepository: jest.fn((entity: any) => repo(entity)),
    query: jest.fn(async (sql: string, params: any[]) => {
      queries.push({ sql, params });
      return [];
    }),
  };
  return { manager, queries };
}

describe('ar-reversal.util', () => {
  it('requires a reason of at least 5 characters', () => {
    expect(() => requireReversalReason('')).toThrow(BadRequestException);
    expect(() => requireReversalReason('  ab ')).toThrow(BadRequestException);
    expect(requireReversalReason('  Wrong customer  ')).toBe('Wrong customer');
  });

  it('derives Posted / Partial / Paid from paid amount and credit notes', () => {
    expect(deriveInvoiceStatus(1000, 0, 0)).toEqual({ balance: 1000, status: 'Posted' });
    expect(deriveInvoiceStatus(1000, 400, 100)).toEqual({ balance: 500, status: 'Partial' });
    expect(deriveInvoiceStatus(1000, 900, 100)).toEqual({ balance: 0, status: 'Paid' });
  });
});

describe('ArReversalService', () => {
  let tables: Map<any, any[]>;
  let manager: any;
  let queries: Array<{ sql: string; params: any[] }>;
  let autoPosting: any;
  let ledger: any;
  let service: ArReversalService;

  beforeEach(() => {
    mockIsAdmin = true;
    tables = new Map();
    ({ manager, queries } = buildManager(tables));
    autoPosting = {
      reverseDocumentJournals: jest.fn(async ({ referenceType }: any) =>
        referenceType === 'CUSTOMER_RECEIPT' ? ['JV-0001'] : [],
      ),
      postAutoJournal: jest.fn(async () => ({ journalNumber: 'JV-0002' })),
    };
    ledger = { recordEntry: jest.fn(async () => ({})) };
    const dataSource: any = { manager: {}, __manager: manager };
    service = new ArReversalService(dataSource, autoPosting, ledger, {} as any, {} as any);
  });

  const seedReceipt = () => {
    const receipt: any = {
      id: RECEIPT_ID, companyId: COMPANY, customerId: 'cust-1', receiptNumber: 'RCPT-0001', status: 'POSTED',
      clearanceStatus: 'CLEARED', amount: 100000, allocatedAmount: 100000, unallocatedAdvanceAmount: 0,
      currency: 'PKR', paymentMode: 'CASH', divisionId: null,
    };
    tables.set(CustomerReceipt, [receipt]);
    tables.set(SalesInvoice, [
      { id: INV_A, companyId: COMPANY, invoiceNo: 'SI-A', totalAmount: 100000, paidAmount: 60000, balance: 40000, status: 'Partial' },
      { id: INV_B, companyId: COMPANY, invoiceNo: 'SI-B', totalAmount: 40000, paidAmount: 40000, balance: 0, status: 'Paid' },
    ]);
    tables.set(CustomerReceiptAllocation, [
      { receiptId: RECEIPT_ID, salesInvoiceId: INV_A, companyId: COMPANY, status: 'POSTED', allocatedAmount: 60000 },
      { receiptId: RECEIPT_ID, salesInvoiceId: INV_B, companyId: COMPANY, status: 'POSTED', allocatedAmount: 40000 },
    ]);
    tables.set(CustomerLedgerEntry, [
      { companyId: COMPANY, receiptId: RECEIPT_ID, documentType: CustomerDocumentType.CUSTOMER_PAYMENT, debit: 0, credit: 100000 },
    ]);
    tables.set(SalesReturn, []);
    return receipt;
  };

  it('rejects a missing or short reason before touching data', async () => {
    seedReceipt();
    await expect(service.reverseReceipt(RECEIPT_ID, 'no', ADMIN_REQ, COMPANY)).rejects.toThrow(BadRequestException);
    expect(autoPosting.reverseDocumentJournals).not.toHaveBeenCalled();
  });

  it('rejects users who are not Administrators', async () => {
    seedReceipt();
    mockIsAdmin = false;
    await expect(service.reverseReceipt(RECEIPT_ID, 'Duplicate entry', { user: {} }, COMPANY)).rejects.toThrow(ForbiddenException);
    expect(queries).toHaveLength(0);
  });

  it('reverses a receipt: restores invoices, reverses GL, debits the ledger and writes an audit row', async () => {
    const receipt = seedReceipt();
    const res = await service.reverseReceipt(RECEIPT_ID, 'Posted to the wrong customer', ADMIN_REQ, COMPANY);

    const [a, b] = tables.get(SalesInvoice)!;
    expect(a).toMatchObject({ paidAmount: 0, balance: 100000, status: 'Posted' });
    expect(b).toMatchObject({ paidAmount: 0, balance: 40000, status: 'Posted' });
    expect(tables.get(CustomerReceiptAllocation)!.every((x) => x.status === 'REVERSED')).toBe(true);
    expect(receipt).toMatchObject({ status: 'REVERSED', allocatedAmount: 0, unallocatedAdvanceAmount: 0 });

    const types = autoPosting.reverseDocumentJournals.mock.calls.map((c: any[]) => c[0].referenceType);
    expect(types).toEqual(['CUSTOMER_RECEIPT', 'ADVANCE_ADJUSTMENT', 'CUSTOMER_RECEIPT_CLEAR', 'RECEIPT_UNALLOCATION']);

    expect(ledger.recordEntry).toHaveBeenCalledTimes(1);
    const entry = ledger.recordEntry.mock.calls[0][2];
    expect(entry).toMatchObject({ documentNumber: 'REV-RCPT-0001', debit: 100000, credit: 0 });

    const audit = queries.find((q) => q.sql.includes('INSERT INTO activity_logs'));
    expect(audit?.params[2]).toBe('RECEIPT_REVERSED');
    expect(audit?.params[6]).toContain('Reason: Posted to the wrong customer');
    expect(res).toMatchObject({ receiptNumber: 'RCPT-0001', status: 'REVERSED', ledgerDebit: 100000, journals: ['JV-0001'] });
  });

  it('refuses to cancel an invoice with payments unless a forced cascade is confirmed', async () => {
    seedReceipt();
    let caught: any;
    try {
      await service.cancelInvoice(INV_A, 'Customer disputes invoice', false, ADMIN_REQ, COMPANY);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ConflictException);
    expect(caught.getResponse()).toMatchObject({ code: 'CASCADE_REVERSAL_REQUIRED', paymentTotal: 60000 });
    expect(tables.get(SalesInvoice)![0].status).toBe('Partial');
    expect(queries.some((q) => q.sql.includes('activity_logs'))).toBe(false);
  });

  it('forced cancel moves payments to the customer advance and reverses the invoice', async () => {
    const receipt = seedReceipt();
    manager.query.mockImplementation(async (sql: string, params: any[]) => {
      queries.push({ sql, params });
      return sql.includes('FROM public.customer_ledger') ? [{ customer_id: 'cust-1', division_id: null, net: '100000' }] : [];
    });
    const res = await service.cancelInvoice(INV_A, 'Customer disputes invoice', true, ADMIN_REQ, COMPANY);

    expect(res.unallocated).toBe(60000);
    expect(receipt).toMatchObject({ allocatedAmount: 40000, unallocatedAdvanceAmount: 60000 });
    const unallocJv = autoPosting.postAutoJournal.mock.calls.find((c: any[]) => c[0].referenceType === 'RECEIPT_UNALLOCATION');
    expect(unallocJv[0].lines).toEqual([
      expect.objectContaining({ accountCode: '1100', debit: 60000, credit: 0 }),
      expect.objectContaining({ accountCode: '2100', debit: 0, credit: 60000 }),
    ]);
    expect(tables.get(SalesInvoice)![0]).toMatchObject({ status: 'Cancelled', paidAmount: 0, balance: 0 });
    expect(res.ledgerCredit).toBe(100000);
    expect(ledger.recordEntry).toHaveBeenCalledWith(
      COMPANY, 'cust-1', expect.objectContaining({ documentNumber: 'REV-SI-A', debit: 0, credit: 100000 }), expect.anything(), manager,
    );
    const audit = queries.find((q) => q.sql.includes('INSERT INTO activity_logs'));
    expect(audit?.params[2]).toBe('INVOICE_CANCELLED');
  });

  describe('H3 credit note advances', () => {
    const RETURN_ID = '55555555-5555-4555-8555-555555555555';
    const ADV_ID = '66666666-6666-4666-8666-666666666666';
    const seedCreditNote = (allocatedAmount: number) => {
      const ret: any = {
        id: RETURN_ID, companyId: COMPANY, returnNumber: 'SR-0001', creditNoteNumber: 'CN-0001',
        status: 'CREDITED', creditPosted: true, stockPosted: true, salesInvoiceId: null, salesOrderId: null,
      };
      const adv: any = {
        id: ADV_ID, companyId: COMPANY, customerId: 'cust-1', receiptNumber: 'RCV-2026-00009', referenceNo: 'CN-0001',
        status: 'POSTED', amount: 550, allocatedAmount, unallocatedAdvanceAmount: 550 - allocatedAmount,
        remarks: '[Credit note advance] Excess credit from CN-0001',
      };
      tables.set(SalesReturn, [ret]);
      tables.set(CustomerReceipt, [adv]);
      tables.set(CustomerLedgerEntry, []);
      return { ret, adv };
    };

    it('refuses to reverse a credit note whose advance was already applied to invoices', async () => {
      const { ret, adv } = seedCreditNote(200);
      await expect(service.reverseCreditNote(RETURN_ID, 'Wrong quantity returned', ADMIN_REQ, COMPANY)).rejects.toThrow(ConflictException);
      expect(adv.status).toBe('POSTED');
      expect(ret.creditPosted).toBe(true);
    });

    it('voids an unapplied credit-note advance together with the credit note', async () => {
      const { ret, adv } = seedCreditNote(0);
      await service.reverseCreditNote(RETURN_ID, 'Wrong quantity returned', ADMIN_REQ, COMPANY);
      const types = autoPosting.reverseDocumentJournals.mock.calls.map((c: any[]) => c[0].referenceType);
      expect(types).toEqual(['SALES_RETURN', 'CREDIT_NOTE_ADVANCE']);
      expect(adv).toMatchObject({ status: 'REVERSED', unallocatedAdvanceAmount: 0 });
      expect(ret.creditPosted).toBe(false);
      const audit = queries.find((q) => q.sql.includes('INSERT INTO activity_logs'));
      expect(audit?.params[2]).toBe('CREDIT_NOTE_REVERSED');
    });

    it('does not allow a credit-note advance receipt to be deleted directly', async () => {
      seedCreditNote(0);
      await expect(service.deleteReceipt(ADV_ID, 'Remove duplicate advance', ADMIN_REQ, COMPANY)).rejects.toThrow(/Reverse the credit note instead/);
    });
  });
});
