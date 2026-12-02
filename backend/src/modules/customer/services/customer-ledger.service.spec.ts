import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CustomerLedgerService } from './customer-ledger.service';
import { CustomerLedgerEntry, CustomerDocumentType } from '../entities/customer-ledger.entity';
import { Customer } from '../entities/customer.entity';

describe('CustomerLedgerService', () => {
  let service: CustomerLedgerService;
  let ledgerRepo: jest.Mocked<Repository<CustomerLedgerEntry>>;
  let customerRepo: jest.Mocked<Repository<Customer>>;

  const mockCustomer = {
    id: 'cust-001',
    companyId: 'company-001',
    customerCode: 'CUS-000001',
    name: 'Test Customer',
    currencyCode: 'PKR',
  } as Customer;

  const mockEntry: CustomerLedgerEntry = {
    id: 'ledger-001',
    companyId: 'company-001',
    customerId: 'cust-001',
    transactionDate: new Date('2026-01-01'),
    documentType: CustomerDocumentType.OPENING_BALANCE,
    documentNumber: 'OPB-001',
    reference: 'Opening balance import',
    debit: 50000,
    credit: 0,
    runningBalance: 50000,
    currency: 'PKR',
    dueDate: null,
    paymentTerms: null,
    status: 'POSTED',
    notes: 'Initial opening balance',
    createdAt: new Date(),
    updatedAt: new Date(),
    createdBy: 'system',
    updatedBy: 'system',
    isActive: true,
    customer: null as never,
  };

  let mockEntriesList: CustomerLedgerEntry[] = [];

  const mockQueryBuilder = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockImplementation(() => Promise.resolve(mockEntriesList)),
  };

  beforeEach(async () => {
    mockEntriesList = [];
    const mockLedgerRepo = {
      find: jest.fn(),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockReturnValue(mockEntry),
      save: jest.fn().mockResolvedValue(mockEntry),
      remove: jest.fn(),
      createQueryBuilder: jest.fn(() => mockQueryBuilder),
    };

    const mockCustomerRepo = {
      find: jest.fn(),
      findOne: jest.fn().mockResolvedValue(mockCustomer),
      create: jest.fn(),
      save: jest.fn(),
      remove: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CustomerLedgerService,
        { provide: getRepositoryToken(CustomerLedgerEntry), useValue: mockLedgerRepo },
        { provide: getRepositoryToken(Customer), useValue: mockCustomerRepo },
      ],
    }).compile();

    service = module.get<CustomerLedgerService>(CustomerLedgerService);
    ledgerRepo = module.get(getRepositoryToken(CustomerLedgerEntry));
    customerRepo = module.get(getRepositoryToken(Customer));
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getLedger', () => {
    it('should compute running balances chronologically and return summary', async () => {
      mockEntriesList = [
        { ...mockEntry, id: '1', debit: 10000, credit: 0, runningBalance: 0 },
        { ...mockEntry, id: '2', debit: 0, credit: 4000, runningBalance: 0 },
        { ...mockEntry, id: '3', debit: 5000, credit: 0, runningBalance: 0 },
      ];

      const result = await service.getLedger('cust-001', 'company-001');
      expect(result.data).toHaveLength(3);
      expect(result.data[0].runningBalance).toBe(10000);
      expect(result.data[1].runningBalance).toBe(6000);
      expect(result.data[2].runningBalance).toBe(11000);
      expect(result.summary.outstandingBalance).toBe(11000);
    });

    // C5: a date filter must carry the earlier balance forward instead of restarting at zero.
    it('brings the balance forward before fromDate and runs every row from it', async () => {
      mockEntriesList = [
        { ...mockEntry, id: 'ob', documentType: CustomerDocumentType.OPENING_BALANCE, debit: 100000, credit: 0, transactionDate: new Date(2026, 0, 1) },
        { ...mockEntry, id: 'i1', documentType: CustomerDocumentType.SALES_INVOICE, debit: 50000, credit: 0, transactionDate: new Date(2026, 1, 10) },
        { ...mockEntry, id: 'r1', documentType: CustomerDocumentType.CUSTOMER_PAYMENT, debit: 0, credit: 30000, transactionDate: new Date(2026, 2, 5) },
        { ...mockEntry, id: 'i2', documentType: CustomerDocumentType.SALES_INVOICE, debit: 20000, credit: 0, transactionDate: new Date(2026, 3, 1) },
      ];

      const result = await service.getLedger('cust-001', 'company-001', { fromDate: '2026-03-01', toDate: '2026-03-31' });
      expect(result.summary.openingBalanceBroughtForward).toBe(150000);
      expect(result.summary.openingBalance).toBe(150000);
      expect(result.data.map((r: any) => r.id)).toEqual(['r1']);
      expect(result.data[0].runningBalance).toBe(120000);
      expect(result.summary.closingBalance).toBe(120000);
      expect(result.summary.fullBalance).toBe(140000);
    });

    it('keeps true running balances when a document-type or search filter hides rows', async () => {
      mockEntriesList = [
        { ...mockEntry, id: 'i1', documentType: CustomerDocumentType.SALES_INVOICE, documentNumber: 'SI-1', debit: 50000, credit: 0, transactionDate: new Date(2026, 0, 1) },
        { ...mockEntry, id: 'r1', documentType: CustomerDocumentType.CUSTOMER_PAYMENT, documentNumber: 'RCV-1', debit: 0, credit: 20000, transactionDate: new Date(2026, 0, 2) },
        { ...mockEntry, id: 'i2', documentType: CustomerDocumentType.SALES_INVOICE, documentNumber: 'SI-2', debit: 10000, credit: 0, transactionDate: new Date(2026, 0, 3) },
      ];

      const byType = await service.getLedger('cust-001', 'company-001', { documentType: CustomerDocumentType.SALES_INVOICE });
      expect(byType.data.map((r: any) => r.runningBalance)).toEqual([50000, 40000]);
      expect(byType.summary.closingBalance).toBe(40000);

      const bySearch = await service.getLedger('cust-001', 'company-001', { search: 'rcv' });
      expect(bySearch.data).toHaveLength(1);
      expect(bySearch.data[0].runningBalance).toBe(30000);
    });

    // C4: aging uses posted invoices only and always reconciles to the ledger balance.
    describe('aging (C4)', () => {
      const setQuery = (openInvoices: any[], advances: any[] = []) => {
        const query = jest.fn((sql: string, params?: any[]) => {
          if (sql.includes('FROM public.divisions')) return Promise.resolve([]);
          if (sql.includes('FROM erp_sales.sales_invoices')) {
            const statuses: string[] = params?.[2] || [];
            return Promise.resolve(openInvoices.filter((i) => statuses.includes(String(i.status).toLowerCase())));
          }
          if (sql.includes('FROM erp_sales.customer_receipts')) return Promise.resolve(advances);
          return Promise.resolve([]);
        });
        (ledgerRepo as any).manager = { query };
        return query;
      };
      const inv = (no: string, status: string, balance: number, due: string) => ({
        id: no, invoice_no: no, invoice_date: due, due_date: due, status, total_amount: balance, paid_amount: 0, balance,
      });

      it('excludes Pending invoices from aging (CUS-ASA-005 case)', async () => {
        mockEntriesList = [
          { ...mockEntry, id: 'i4', documentType: CustomerDocumentType.SALES_INVOICE, documentNumber: 'SI-2026-00004', debit: 472000, credit: 0 },
        ];
        const query = setQuery([
          inv('SI-2026-00004', 'Posted', 472000, '2099-01-01'),
          inv('SI-2026-00006', 'Pending', 1100000, '2099-01-01'),
        ]);
        const { summary } = await service.getLedger('cust-001', 'company-001');
        const invoiceCall = query.mock.calls.find(([sql]) => String(sql).includes('FROM erp_sales.sales_invoices'));
        expect(invoiceCall?.[1]?.[2]).not.toContain('pending');
        expect(summary.aging.totalOpenBalance).toBe(472000);
        expect(summary.aging.openInvoiceCount).toBe(1);
        expect(summary.openInvoices.map((i: any) => i.invoiceNo)).toEqual(['SI-2026-00004']);
      });

      it('adds an un-invoiced opening balance to Current even when open invoices exist', async () => {
        mockEntriesList = [
          { ...mockEntry, id: 'ob', documentType: CustomerDocumentType.OPENING_BALANCE, debit: 125000, credit: 0 },
          { ...mockEntry, id: 'i1', documentType: CustomerDocumentType.SALES_INVOICE, documentNumber: 'SI-1', debit: 50000, credit: 0 },
        ];
        setQuery([inv('SI-1', 'Posted', 50000, '2099-01-01')]);
        const { summary } = await service.getLedger('cust-001', 'company-001');
        expect(summary.aging.unappliedDebits).toBe(125000);
        expect(summary.aging.current).toBe(175000);
        expect(summary.aging.totalOpenBalance).toBe(summary.netReceivableBalance);
      });

      it('shows unallocated credits as a negative line so aging equals the ledger balance', async () => {
        mockEntriesList = [
          { ...mockEntry, id: 'i1', documentType: CustomerDocumentType.SALES_INVOICE, documentNumber: 'SI-1', debit: 50000, credit: 0 },
          { ...mockEntry, id: 'a1', documentType: CustomerDocumentType.ADVANCE_RECEIPT, documentNumber: 'RCV-1', debit: 0, credit: 80000 },
        ];
        setQuery([inv('SI-1', 'Posted', 50000, '2099-01-01')]);
        const { summary } = await service.getLedger('cust-001', 'company-001');
        expect(summary.aging.unappliedCredits).toBe(-80000);
        expect(summary.aging.totalOpenBalance).toBe(-30000);
        expect(summary.netReceivableBalance).toBe(-30000);
      });
    });
  });

  describe('getSummary', () => {
    it('should calculate total debit, credit, net balance, and last transaction date', async () => {
      mockEntriesList = [
        { ...mockEntry, debit: 20000, credit: 0, transactionDate: new Date('2026-01-01') },
        { ...mockEntry, debit: 0, credit: 5000, transactionDate: new Date('2026-02-01') },
      ];

      const summary = await service.getSummary('cust-001', 'company-001');
      expect(summary.totalDebit).toBe(20000);
      expect(summary.totalCredit).toBe(5000);
      expect(summary.outstandingBalance).toBe(15000);
      expect(summary.lastTransactionDate).toEqual(new Date('2026-02-01'));
    });

    it('should return 0 balances if customer has no ledger entries', async () => {
      mockEntriesList = [];

      const summary = await service.getSummary('cust-001', 'company-001');
      expect(summary.totalDebit).toBe(0);
      expect(summary.totalCredit).toBe(0);
      expect(summary.outstandingBalance).toBe(0);
      expect(summary.lastTransactionDate).toBeNull();
    });
  });

  describe('recordOpeningBalance', () => {
    it('should create opening balance debit entry', async () => {
      customerRepo.findOne.mockResolvedValue(mockCustomer);
      ledgerRepo.findOne.mockResolvedValue(null);

      const res = await service.recordOpeningBalance(
        'company-001',
        'cust-001',
        50000,
        'DEBIT',
        'user-001',
      );

      expect(res).toBeDefined();
      expect(ledgerRepo.save).toHaveBeenCalled();
    });
  });
});

describe('CustomerLedgerService.syncOpeningBalanceGl (C3)', () => {
  const build = (ledgerNet: number, glNet: number) => {
    const query = jest.fn(async (sql: string) =>
      sql.includes('public.customer_ledger')
        ? [{ net: String(ledgerNet), first_date: new Date(2026, 0, 1), division_id: null }]
        : [{ net: String(glNet) }],
    );
    const autoPosting = { postAutoJournal: jest.fn(async () => ({})) };
    const ledgerRepo: any = { manager: { query } };
    const service = new CustomerLedgerService(ledgerRepo, {} as any, autoPosting as any);
    return { service, autoPosting };
  };

  it('posts DR 1100 / CR Opening Balance Equity tagged with the customer', async () => {
    const { service, autoPosting } = build(125000, 0);
    await expect(service.syncOpeningBalanceGl('company-001', 'cust-001', 'user-1')).resolves.toBe(125000);
    const call = (autoPosting.postAutoJournal.mock.calls[0] as any[])[0];
    expect(call).toMatchObject({
      referenceType: 'CUSTOMER_OPENING_BALANCE', referenceId: 'cust-001', partyType: 'CUSTOMER', partyId: 'cust-001',
    });
    expect(call.lines).toEqual([
      expect.objectContaining({ accountCode: '1100', debit: 125000, credit: 0 }),
      expect.objectContaining({ accountCode: '3900', debit: 0, credit: 125000 }),
    ]);
  });

  it('is idempotent when the GL already matches the ledger', async () => {
    const { service, autoPosting } = build(45000, 45000);
    await expect(service.syncOpeningBalanceGl('company-001', 'cust-002')).resolves.toBe(0);
    expect(autoPosting.postAutoJournal).not.toHaveBeenCalled();
  });

  it('posts only the difference, reversing sides when the opening balance was reduced', async () => {
    const { service, autoPosting } = build(30000, 45000);
    await expect(service.syncOpeningBalanceGl('company-001', 'cust-002')).resolves.toBe(-15000);
    const lines = (autoPosting.postAutoJournal.mock.calls[0] as any[])[0].lines;
    expect(lines).toEqual([
      expect.objectContaining({ accountCode: '3900', debit: 15000, credit: 0 }),
      expect.objectContaining({ accountCode: '1100', debit: 0, credit: 15000 }),
    ]);
  });
});
