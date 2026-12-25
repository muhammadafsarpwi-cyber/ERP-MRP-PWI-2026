import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  BadRequestException, ConflictException, ForbiddenException,
} from '@nestjs/common';
import {
  PurchaseInvoiceService, computeThreeWayMatch,
} from './purchase-invoice.service';
import {
  PurchaseInvoice, PurchaseInvoiceLine,
  PurchaseOrder, PurchaseOrderLine, GoodsReceipt, GoodsReceiptLine, SupplierPayment,
} from '../entities';
import { FinanceAutoPostingService } from '../../finance/services/finance-auto-posting.service';

const COMPANY = 'company-1';
const PO = 'po-1';
const PO_LINE = 'po-line-1';
const ITEM = 'item-1';
const INVOICE = 'invoice-1';

describe('PurchaseInvoiceService - three-way matching, GL clearing, FX, locks & payments', () => {
  let service: PurchaseInvoiceService;
  let repo: any;
  let lineRepo: any;
  let poRepo: any;
  let grRepo: any;
  let grLineRepo: any;
  let autoPosting: any;
  let managerStub: any;
  let state: any;
  let invRepoInManager: any;
  let poRepoInManager: any;
  let poLineRepoInManager: any;
  let paymentRepoInManager: any;

  const baseInvoice = () => ({
    id: INVOICE,
    companyId: COMPANY,
    invoiceCode: 'INV-001',
    poId: PO,
    supplierId: 'supplier-1',
    subtotal: 1100,
    taxAmount: 198,
    totalAmount: 1298,
    paidAmount: 0,
    status: 'APPROVED',
    currencyCode: 'PKR',
    exchangeRate: null,
    invoiceDate: '2026-12-01',
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    state = {
      invoice: baseInvoice(),
      invLines: [{ id: 'il-1', invoiceId: INVOICE, poLineId: PO_LINE, itemId: ITEM, quantity: 10, unitPrice: 110 }],
      po: { id: PO, companyId: COMPANY, poCode: 'PO-001', totalAmount: 1298, receivedAmount: 1000, invoicedAmount: 0, status: 'FULLY_RECEIVED', currencyCode: 'PKR', exchangeRate: null },
      poLines: [{ id: PO_LINE, poId: PO, itemId: ITEM, quantity: 10, unitPrice: 100, receivedQuantity: 10, invoicedQuantity: 0 }],
      grnRows: [{ po_line_id: PO_LINE, qty: '10', val: '1000' }],
      invoicedRows: [],
      accrued2010: 1000,
      cleared: 0,
      alreadyNet: 0,
      lastPaymentNumber: null,
    };

    invRepoInManager = {
      findOne: jest.fn(async () => (state.invoice ? { ...state.invoice } : null)),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn((r: any) => ({ id: INVOICE, ...r })),
      save: jest.fn(async (r: any) => r),
    };
    poRepoInManager = { findOne: jest.fn(async () => ({ ...state.po })), update: jest.fn().mockResolvedValue({}) };
    poLineRepoInManager = {
      find: jest.fn(async () => state.poLines.map((l: any) => ({ ...l }))),
      findOne: jest.fn(async ({ where }: any) => state.poLines.find((l: any) => l.id === where.id)),
      update: jest.fn().mockResolvedValue({}),
    };
    paymentRepoInManager = { create: jest.fn((r: any) => r), save: jest.fn(async (r: any) => r) };
    lineRepo = { create: jest.fn(), save: jest.fn(async (l: any) => l) };
    grLineRepo = { createQueryBuilder: jest.fn() };

    managerStub = {
      query: jest.fn(async (sql: string) => {
        const q = String(sql);
        if (q.includes('FROM finance_journal_lines')) return [{ amount: state.accrued2010 }];
        if (q.includes('SUM(grn_clearing_amount)')) return [{ amount: state.cleared }];
        if (q.includes('SUM(total_amount - COALESCE(tax_amount')) return [{ net: state.alreadyNet }];
        if (q.includes('FROM purchase_invoice_lines pil')) return state.invoicedRows;
        if (q.includes('FROM goods_receipt_lines gl')) return state.grnRows;
        if (q.includes('FROM supplier_payments')) return state.lastPaymentNumber ? [{ payment_number: state.lastPaymentNumber }] : [];
        return [];
      }),
      getRepository: jest.fn((entity: any) => {
        if (entity === PurchaseInvoice) return invRepoInManager;
        if (entity === PurchaseInvoiceLine) return { find: jest.fn(async () => state.invLines), create: (r: any) => r, save: lineRepo.save };
        if (entity === PurchaseOrder) return poRepoInManager;
        if (entity === PurchaseOrderLine) return poLineRepoInManager;
        if (entity === GoodsReceipt) return { find: jest.fn().mockResolvedValue([]) };
        if (entity === GoodsReceiptLine) return grLineRepo;
        if (entity === SupplierPayment) return paymentRepoInManager;
        return {};
      }),
    };

    poRepo = {
      findOne: jest.fn(async () => ({ ...state.po })),
      findByIds: jest.fn(async () => [state.po]),
      manager: { query: managerStub.query },
    };
    repo = {
      create: jest.fn(),
      save: jest.fn().mockImplementation((r) => Promise.resolve(r)),
      findOne: jest.fn(async () => ({ ...state.invoice, po: { ...state.po } })),
      manager: { transaction: jest.fn(async (cb: any) => cb(managerStub)) },
    };
    grRepo = { find: jest.fn().mockResolvedValue([]) };
    autoPosting = {
      postPurchaseInvoice: jest.fn().mockResolvedValue({ id: 'journal-1' }),
      postSupplierPayment: jest.fn().mockResolvedValue({ id: 'journal-pay-1' }),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        PurchaseInvoiceService,
        { provide: getRepositoryToken(PurchaseInvoice), useValue: repo },
        { provide: getRepositoryToken(PurchaseInvoiceLine), useValue: lineRepo },
        { provide: getRepositoryToken(PurchaseOrder), useValue: poRepo },
        { provide: getRepositoryToken(PurchaseOrderLine), useValue: { find: poLineRepoInManager.find } },
        { provide: getRepositoryToken(GoodsReceipt), useValue: grRepo },
        { provide: getRepositoryToken(GoodsReceiptLine), useValue: grLineRepo },
        { provide: FinanceAutoPostingService, useValue: autoPosting },
      ],
    }).compile();
    service = moduleRef.get(PurchaseInvoiceService);
  });

  describe('computeThreeWayMatch', () => {
    it('MATCHED when the invoice settles the remaining PO value and goods were received', () => {
      expect(computeThreeWayMatch(1000, 0, 1000, 1000)).toEqual(expect.objectContaining({ status: 'MATCHED', variance: 0 }));
    });
    it('PARTIALLY_MATCHED when the invoice settles only part of the PO value', () => {
      expect(computeThreeWayMatch(400, 0, 1000, 400).status).toBe('PARTIALLY_MATCHED');
    });
    it('OVER_INVOICED when the cumulative invoiced value would exceed the PO', () => {
      expect(computeThreeWayMatch(600, 500, 1000, 500).status).toBe('OVER_INVOICED');
    });
    it('UNRECEIVED when no goods have been received against the PO', () => {
      expect(computeThreeWayMatch(1000, 0, 1000, 0).status).toBe('UNRECEIVED');
    });

    it('C14 - a fully received 18% GST PO is MATCHED when tax is compared like-for-like', () => {
      // PO gross 1,180 (1,000 + 18% GST); received value is held net (1,000).
      expect(computeThreeWayMatch(1180, 0, 1180, 1000, { invoiceNet: 1000 }).status).toBe('MATCHED');
    });

    it('C14 - (regression) the old gross-vs-net comparison falsely flagged it OVER_RECEIVED', () => {
      expect(computeThreeWayMatch(1180, 0, 1180, 1000).status).toBe('OVER_RECEIVED');
    });

    it('C14 - OVER_RECEIVED when the cumulative NET billed exceeds the net received value', () => {
      const m = computeThreeWayMatch(590, 590, 1180, 1000, { invoiceNet: 500, alreadyInvoicedNet: 600 });
      expect(m.status).toBe('OVER_RECEIVED');
      expect(m.variance).toBe(100);
    });
  });

  describe('create', () => {
    it('rejects a duplicate invoice code within the company', async () => {
      managerStub.query.mockImplementation(async (sql: string) =>
        String(sql).includes('"codeUsed"') ? [{ last: 0, codeUsed: true, sequenceUsed: false }] : []);
      await expect(service.create({ companyId: COMPANY, invoiceCode: 'INV-001', poId: PO, supplierId: 's-1' } as any, COMPANY))
        .rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects a client companyId outside the resolved scope', async () => {
      await expect(service.create({ companyId: 'other-company', invoiceCode: 'INV-001', poId: PO, supplierId: 's-1' } as any, COMPANY))
        .rejects.toBeInstanceOf(ForbiddenException);
    });

    it('computes UNRECEIVED for a PO with nothing received', async () => {
      state.po = { ...state.po, receivedAmount: 0 };
      state.poLines = [{ ...state.poLines[0], receivedQuantity: 0 }];
      repo.findOne.mockResolvedValueOnce(null);
      await service.create({ companyId: COMPANY, invoiceCode: 'INV-009', poId: PO, supplierId: 's-1', totalAmount: 1000 } as any, COMPANY);
      expect(invRepoInManager.save).toHaveBeenLastCalledWith(expect.objectContaining({ matchingStatus: 'UNRECEIVED' }));
    });

    it('C2 - never filters on the non-existent deleted_at columns', async () => {
      repo.findOne.mockResolvedValueOnce(null);
      await service.create({
        companyId: COMPANY, invoiceCode: 'INV-002', poId: PO, supplierId: 's-1',
        lines: [{ poLineId: PO_LINE, itemId: ITEM, uomId: 'u-1', quantity: 5, unitPrice: 100 }],
      } as any, COMPANY);
      expect(managerStub.query).toHaveBeenCalled();
      for (const [sql] of managerStub.query.mock.calls) expect(String(sql)).not.toMatch(/deleted_at/);
      expect(lineRepo.save).toHaveBeenCalledTimes(1);
    });

    it('C2 - a failed line validation persists nothing (no orphan DRAFT header)', async () => {
      state.poLines = [{ ...state.poLines[0], receivedQuantity: 5 }];
      repo.findOne.mockResolvedValueOnce(null);
      await expect(service.create({
        companyId: COMPANY, invoiceCode: 'INV-003', poId: PO, supplierId: 's-1',
        lines: [{ poLineId: PO_LINE, itemId: ITEM, uomId: 'u-1', quantity: 10, unitPrice: 100 }],
      } as any, COMPANY)).rejects.toBeInstanceOf(BadRequestException);
      expect(invRepoInManager.save).not.toHaveBeenCalled();
      expect(lineRepo.save).not.toHaveBeenCalled();
    });

    it('C8 - raw-material receipts count as received (line match uses the PO line received qty)', async () => {
      // No posted GRN at all - the goods arrived through raw-material receipts.
      state.grnRows = [];
      repo.findOne.mockResolvedValueOnce(null);
      await expect(service.create({
        companyId: COMPANY, invoiceCode: 'INV-004', poId: PO, supplierId: 's-1',
        lines: [{ poLineId: PO_LINE, itemId: ITEM, uomId: 'u-1', quantity: 11, unitPrice: 100 }],
      } as any, COMPANY)).rejects.toThrow(/exceeds the received quantity/);
    });
  });

  describe('post', () => {
    it('C14 - locks invoice + PO and debits 2010 only for the accrued received value; the variance goes to 5100', async () => {
      await service.post(INVOICE, COMPANY, 'user-1');

      expect(invRepoInManager.findOne).toHaveBeenCalledWith(expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
      expect(poRepoInManager.findOne).toHaveBeenCalledWith(expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
      expect(autoPosting.postPurchaseInvoice).toHaveBeenCalledWith(
        COMPANY, 'INV-001', INVOICE, 1298, 'user-1', managerStub,
        expect.objectContaining({ subtotal: 1100, taxAmount: 198, grnClearingAmount: 1000, supplierId: 'supplier-1' }),
      );
      expect(invRepoInManager.update).toHaveBeenCalledWith(
        INVOICE,
        // Invoice priced 10% above the PO: flagged (net billed 1,100 > net received 1,000) but postable.
        expect.objectContaining({ status: 'POSTED', matchingStatus: 'OVER_RECEIVED', grnClearingAmount: 1000, priceVarianceAmount: 100 }),
      );
      expect(poRepoInManager.update).toHaveBeenCalledWith(PO, { invoicedAmount: 1298, status: 'FULLY_INVOICED' });
      expect(poLineRepoInManager.update).toHaveBeenCalledWith(PO_LINE, { invoicedQuantity: 10 });
    });

    it('C14 - never clears more 2010 than is open for the PO (e.g. no accrual was ever posted)', async () => {
      state.accrued2010 = 0;
      await service.post(INVOICE, COMPANY, 'user-1');
      expect(autoPosting.postPurchaseInvoice).toHaveBeenCalledWith(
        COMPANY, 'INV-001', INVOICE, 1298, 'user-1', managerStub, expect.objectContaining({ grnClearingAmount: 0 }),
      );
    });

    it('C7 - converts a CNY invoice to PKR at the PO exchange rate', async () => {
      state.po = { ...state.po, currencyCode: 'CNY', exchangeRate: 40 };
      state.invoice = { ...state.invoice, currencyCode: 'CNY' };
      state.grnRows = [{ po_line_id: PO_LINE, qty: '10', val: '40000' }];
      state.accrued2010 = 40000;
      await service.post(INVOICE, COMPANY, 'user-1');
      expect(autoPosting.postPurchaseInvoice).toHaveBeenCalledWith(
        COMPANY, 'INV-001', INVOICE, 51920, 'user-1', managerStub,
        expect.objectContaining({ subtotal: 44000, taxAmount: 7920, grnClearingAmount: 40000 }),
      );
      expect(invRepoInManager.update).toHaveBeenCalledWith(INVOICE, expect.objectContaining({ exchangeRate: 40, currencyCode: 'CNY' }));
    });

    it('C7 - refuses a foreign-currency invoice without an exchange rate', async () => {
      state.po = { ...state.po, currencyCode: 'USD', exchangeRate: null };
      state.invoice = { ...state.invoice, currencyCode: 'USD' };
      await expect(service.post(INVOICE, COMPANY, 'user-1')).rejects.toThrow(/exchange rate/);
      expect(autoPosting.postPurchaseInvoice).not.toHaveBeenCalled();
    });

    it('refuses an OVER_INVOICED invoice with no AP journal and no PO change', async () => {
      state.po = { ...state.po, totalAmount: 500 };
      await expect(service.post(INVOICE, COMPANY, 'user-1')).rejects.toBeInstanceOf(BadRequestException);
      expect(autoPosting.postPurchaseInvoice).not.toHaveBeenCalled();
      expect(poRepoInManager.update).not.toHaveBeenCalled();
    });

    it('C14 - a second post (double click) is refused under the row lock', async () => {
      state.invoice = { ...state.invoice, status: 'POSTED' };
      await expect(service.post(INVOICE, COMPANY, 'user-1')).rejects.toThrow(/APPROVED/);
      expect(autoPosting.postPurchaseInvoice).not.toHaveBeenCalled();
    });

    it('blocks an invoice belonging to another company', async () => {
      state.invoice = { ...state.invoice, companyId: 'other-company' };
      await expect(service.post(INVOICE, COMPANY, 'user-1')).rejects.toBeInstanceOf(ForbiddenException);
      expect(autoPosting.postPurchaseInvoice).not.toHaveBeenCalled();
    });

    it('is atomic: a failing AP journal rejects the whole transaction', async () => {
      autoPosting.postPurchaseInvoice.mockRejectedValue(new Error('AP account 2000 missing'));
      await expect(service.post(INVOICE, COMPANY, 'user-1')).rejects.toThrow('AP account 2000 missing');
    });
  });

  describe('recordPayment', () => {
    it('C14 - refuses a payment against a DRAFT invoice', async () => {
      state.invoice = { ...state.invoice, status: 'DRAFT' };
      await expect(service.recordPayment(INVOICE, 100, COMPANY, 'user-1')).rejects.toThrow(/APPROVED or POSTED/);
      expect(autoPosting.postSupplierPayment).not.toHaveBeenCalled();
    });

    it('C13 - persists the payment (supplier_payments) with its journal, under a row lock', async () => {
      state.invoice = { ...state.invoice, status: 'POSTED' };
      state.lastPaymentNumber = 'SPAY-2026-00007';
      await service.recordPayment(INVOICE, 400, COMPANY, 'user-1', { paymentMode: 'BANK_TRANSFER', paymentDate: '2026-12-02', reference: 'TRX-1' });

      expect(invRepoInManager.findOne).toHaveBeenCalledWith(expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
      expect(invRepoInManager.update).toHaveBeenCalledWith(INVOICE, expect.objectContaining({ paidAmount: 400, paymentStatus: 'PARTIAL' }));
      expect(autoPosting.postSupplierPayment).toHaveBeenCalledWith(
        COMPANY, 'INV-001', INVOICE, 400, 'user-1', managerStub,
        expect.objectContaining({ supplierId: 'supplier-1', paymentMode: 'BANK_TRANSFER' }),
      );
      expect(paymentRepoInManager.save).toHaveBeenCalledWith(expect.objectContaining({
        paymentNumber: 'SPAY-2026-00008',
        supplierId: 'supplier-1',
        invoiceId: INVOICE,
        amount: 400,
        amountBase: 400,
        journalId: 'journal-pay-1',
        reference: 'TRX-1',
      }));
    });

    it('C7 - converts a CNY payment to PKR for the journal and the ledger', async () => {
      state.invoice = { ...state.invoice, status: 'POSTED', currencyCode: 'CNY', exchangeRate: 40 };
      await service.recordPayment(INVOICE, 100, COMPANY, 'user-1');
      expect(autoPosting.postSupplierPayment).toHaveBeenCalledWith(
        COMPANY, 'INV-001', INVOICE, 4000, 'user-1', managerStub, expect.anything(),
      );
      expect(paymentRepoInManager.save).toHaveBeenCalledWith(expect.objectContaining({ amount: 100, amountBase: 4000, currencyCode: 'CNY' }));
    });

    it('rejects a payment above the outstanding balance', async () => {
      await expect(service.recordPayment(INVOICE, 5000, COMPANY, 'user-1')).rejects.toBeInstanceOf(BadRequestException);
      expect(autoPosting.postSupplierPayment).not.toHaveBeenCalled();
    });
  });

  it('findOne rejects an invoice outside the company scope', async () => {
    repo.findOne.mockResolvedValue({ ...state.invoice, companyId: 'other-company' });
    await expect(service.findOne(INVOICE, COMPANY)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
