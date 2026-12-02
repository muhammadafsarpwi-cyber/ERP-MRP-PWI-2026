import { FinanceAutoPostingService } from './finance-auto-posting.service';

/**
 * Procurement Phase 2 journal shapes (C12 / C14), checked at the line level
 * with postAutoJournal stubbed out.
 */
describe('FinanceAutoPostingService - procurement journals', () => {
  let service: FinanceAutoPostingService;
  let posted: any[];

  beforeEach(() => {
    service = Object.create(FinanceAutoPostingService.prototype);
    posted = [];
    (service as any).postAutoJournal = jest.fn(async (input: any) => {
      posted.push(input);
      return { id: 'journal-1' };
    });
  });

  const lineMap = (input: any) =>
    Object.fromEntries(input.lines.map((l: any) => [l.accountCode, { debit: l.debit, credit: l.credit }]));

  it('C14 - invoice clears 2010 only for the accrued value and debits the price variance to 5100', async () => {
    await service.postPurchaseInvoice('c-1', 'PINV-1', 'inv-1', 1298, 'u-1', undefined, {
      taxAmount: 198, grnClearingAmount: 1000, supplierId: 'sup-1',
    });
    const lines = lineMap(posted[0]);
    expect(lines['2010']).toEqual({ debit: 1000, credit: 0 });
    expect(lines['5100']).toEqual({ debit: 100, credit: 0 });
    expect(lines['1160']).toEqual({ debit: 198, credit: 0 });
    expect(lines['2000']).toEqual({ debit: 0, credit: 1298 });
    expect(posted[0].partyId).toBe('sup-1');
  });

  it('C14 - a cheaper invoice credits the favourable variance to 5100', async () => {
    await service.postPurchaseInvoice('c-1', 'PINV-2', 'inv-2', 900, 'u-1', undefined, { grnClearingAmount: 1000 });
    const lines = lineMap(posted[0]);
    expect(lines['2010']).toEqual({ debit: 1000, credit: 0 });
    expect(lines['5100']).toEqual({ debit: 0, credit: 100 });
    expect(lines['2000']).toEqual({ debit: 0, credit: 900 });
  });

  it('C14 - header discounts never unbalance the journal (net = total - tax)', async () => {
    await service.postPurchaseInvoice('c-1', 'PINV-3', 'inv-3', 1150, 'u-1', undefined, {
      subtotal: 1000, taxAmount: 180, grnClearingAmount: 970,
    });
    const debits = posted[0].lines.reduce((s: number, l: any) => s + l.debit, 0);
    const credits = posted[0].lines.reduce((s: number, l: any) => s + l.credit, 0);
    expect(Math.round(debits * 100) / 100).toBe(Math.round(credits * 100) / 100);
  });

  it('C12 - debit note credits 1210 Inventory, splits AP vs GRN Clearing and carries the supplier', async () => {
    await service.postPurchaseReturnDebitNote('c-1', 'RET-1', 'ret-1', 150, 'u-1', undefined, {
      supplierId: 'sup-1', useInventoryAsset: true, grnClearingAmount: 90,
    });
    const lines = lineMap(posted[0]);
    expect(lines['2000']).toEqual({ debit: 60, credit: 0 });
    expect(lines['2010']).toEqual({ debit: 90, credit: 0 });
    expect(lines['1210']).toEqual({ debit: 0, credit: 150 });
    expect(lines['5100']).toBeUndefined();
    expect(posted[0]).toEqual(expect.objectContaining({ partyType: 'SUPPLIER', partyId: 'sup-1', referenceType: 'PURCHASE_RETURN' }));
  });

  it('C8 - raw-material receipt accrual adjustments use their own reference types', async () => {
    (service as any).journalRepo = { findOne: jest.fn().mockResolvedValue(null) };
    await service.postGoodsReceiptAccrualAdjustment({
      companyId: 'c-1', grnId: 'rmr-1', grnNumber: 'RMR-1', amount: -250, kind: 'REVERSAL', sourceType: 'MATERIAL_RECEIPT',
    });
    expect(posted[0].referenceType).toBe('MATERIAL_RECEIPT_REVERSAL');
    expect(lineMap(posted[0])['2010']).toEqual({ debit: 250, credit: 0 });
    expect(lineMap(posted[0])['1210']).toEqual({ debit: 0, credit: 250 });
  });

  it('Phase 3 - reverses a document by mirroring every journal line, and never twice', async () => {
    const original = {
      journalNumber: 'JV-0007', journalType: 'PURCHASE_INVOICE', description: 'AP from purchase invoice PINV-1',
      divisionId: null, partyType: 'SUPPLIER', partyId: 'sup-1',
      lines: [
        { accountId: 'acc-2010', debit: 1000, credit: 0, description: 'GRN clearing', partyType: 'SUPPLIER', partyId: 'sup-1' },
        { accountId: 'acc-2000', debit: 0, credit: 1000, description: 'AP', partyType: 'SUPPLIER', partyId: 'sup-1' },
      ],
    };
    const prior: any[] = [];
    const journalRepo = {
      find: jest.fn(async ({ where }: any) => (String(where.referenceType).endsWith('_REVERSAL') ? prior : [original])),
    };
    const manager: any = { getRepository: () => journalRepo };

    const first = await service.reverseDocumentJournals({
      companyId: 'c-1', referenceType: 'PURCHASE_INVOICE', referenceId: 'inv-1', reason: 'invoice cancelled', manager,
    });
    expect(first).toEqual(['JV-0007']);
    expect(posted[0]).toEqual(expect.objectContaining({ referenceType: 'PURCHASE_INVOICE_REVERSAL', referenceId: 'inv-1', partyId: 'sup-1' }));
    expect(posted[0].lines).toEqual([
      expect.objectContaining({ accountId: 'acc-2010', debit: 0, credit: 1000 }),
      expect.objectContaining({ accountId: 'acc-2000', debit: 1000, credit: 0 }),
    ]);

    prior.push({ description: posted[0].description });
    const second = await service.reverseDocumentJournals({
      companyId: 'c-1', referenceType: 'PURCHASE_INVOICE', referenceId: 'inv-1', reason: 'again', manager,
    });
    expect(second).toEqual([]);
    expect(posted).toHaveLength(1);
  });
});
