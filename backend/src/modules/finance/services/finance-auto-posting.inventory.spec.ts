import { FinanceAutoPostingService } from './finance-auto-posting.service';
import { JournalType } from '../entities';

/**
 * C1 - store inventory journals (Store Issue Note, Material Return, Opening
 * Stock). The sync posts only the difference between the document's ledger
 * value and what is already booked to 1210, so post / edit / cancel always net
 * to the right balance.
 */
describe('FinanceAutoPostingService.syncInventoryDocumentJournal', () => {
  let service: FinanceAutoPostingService;
  let posted: any[];
  let booked: { net: number; cnt: number };
  let manager: any;

  beforeEach(() => {
    posted = [];
    booked = { net: 0, cnt: 0 };
    service = Object.create(FinanceAutoPostingService.prototype);
    (service as any).postAutoJournal = jest.fn(async (input: any) => {
      posted.push(input);
      return { id: `j-${posted.length}` };
    });
    manager = { query: jest.fn(async () => [{ net: String(booked.net), cnt: String(booked.cnt) }]) };
  });

  const base = {
    companyId: 'c-1',
    referenceType: 'STORE_ISSUE_NOTE',
    referenceId: 'sin-1',
    documentNumber: 'SIN-1',
    documentLabel: 'Store Issue Note',
    entryDate: new Date('2026-11-20T00:00:00'),
    offsetAccountCode: '5210',
    divisionId: 'div-1',
    memo: 'Warehouse: WH-01 Main Store | Department: Spoke',
  };
  const lines = (input: any) =>
    Object.fromEntries(input.lines.map((l: any) => [l.accountCode, { debit: l.debit, credit: l.credit }]));

  it('posting a SIN books DR 5210 / CR 1210 for the issued value', async () => {
    await service.syncInventoryDocumentJournal({ ...base, manager, targetInventoryChange: -1350 });
    expect(posted).toHaveLength(1);
    expect(lines(posted[0])).toEqual({ '5210': { debit: 1350, credit: 0 }, '1210': { debit: 0, credit: 1350 } });
    expect(posted[0].referenceType).toBe('STORE_ISSUE_NOTE');
    expect(posted[0].journalType).toBe(JournalType.INVENTORY);
    expect(posted[0].divisionId).toBe('div-1');
    expect(posted[0].manager).toBe(manager);
    expect(posted[0].lines[0].description).toContain('Department: Spoke');
  });

  it('cancelling a posted SIN books the exact reversal as an adjustment', async () => {
    booked = { net: -1350, cnt: 1 };
    await service.syncInventoryDocumentJournal({ ...base, manager, targetInventoryChange: 0, reason: 'Wrong machine' });
    expect(lines(posted[0])).toEqual({ '1210': { debit: 1350, credit: 0 }, '5210': { debit: 0, credit: 1350 } });
    expect(posted[0].referenceType).toBe('STORE_ISSUE_NOTE_ADJUSTMENT');
    expect(posted[0].description).toContain('Reason: Wrong machine');
  });

  it('an edit posts only the difference', async () => {
    booked = { net: -1350, cnt: 1 };
    await service.syncInventoryDocumentJournal({ ...base, manager, targetInventoryChange: -1800 });
    expect(lines(posted[0])).toEqual({ '5210': { debit: 450, credit: 0 }, '1210': { debit: 0, credit: 450 } });
  });

  it('does nothing when the GL already matches (idempotent re-sync, zero-cost document)', async () => {
    booked = { net: -1350, cnt: 1 };
    await service.syncInventoryDocumentJournal({ ...base, manager, targetInventoryChange: -1350 });
    booked = { net: 0, cnt: 0 };
    await service.syncInventoryDocumentJournal({ ...base, manager, targetInventoryChange: 0 });
    expect(posted).toHaveLength(0);
  });

  it('opening stock books DR 1210 / CR 3900', async () => {
    await service.syncInventoryDocumentJournal({
      ...base,
      manager,
      referenceType: 'OPENING_STOCK',
      documentLabel: 'Opening Stock',
      offsetAccountCode: '3900',
      targetInventoryChange: 2500,
    });
    expect(lines(posted[0])).toEqual({ '1210': { debit: 2500, credit: 0 }, '3900': { debit: 0, credit: 2500 } });
  });

  it('reads the booked amount from every journal of the document on account 1210 only', async () => {
    await service.syncInventoryDocumentJournal({ ...base, manager, targetInventoryChange: -10 });
    const [sql, params] = manager.query.mock.calls[0];
    expect(sql).toContain("j.status = 'POSTED'");
    expect(params).toEqual(['c-1', 'sin-1', 'STORE_ISSUE_NOTE', 'STORE_ISSUE_NOTE_ADJUSTMENT', 'STORE_ISSUE_NOTE_REVERSAL', '1210']);
  });
});
