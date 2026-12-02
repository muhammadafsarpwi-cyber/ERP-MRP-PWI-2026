import { BadRequestException } from '@nestjs/common';
import { FinanceService } from './finance.service';
import { FinanceJournal, JournalStatus, JournalType } from '../entities';

/**
 * Manual journal reversal must never double-count: the original stays POSTED,
 * exactly one POSTED mirror journal is added (reports only sum POSTED), a
 * reversal cannot itself be reversed, a journal cannot be reversed twice and
 * every reversal writes an activity_logs row inside the same transaction.
 */
describe('FinanceService.reverseJournal', () => {
  const COMPANY = '7725aa04-a270-4314-9e82-90949cbe7791';
  const ACTOR = 'a1000000-0000-4000-8000-000000000001';

  const original = () => ({
    id: 'j-1',
    companyId: COMPANY,
    journalNumber: 'JV-000010',
    journalType: JournalType.GENERAL,
    status: JournalStatus.POSTED,
    description: 'Manual adjustment',
    referenceType: null as string | null,
    referenceId: null as string | null,
    totalDebit: 1500,
    totalCredit: 1500,
    periodId: 'p-1',
    fiscalYearId: 'fy-1',
    divisionId: 'div-1',
    lines: [
      { lineNumber: 1, accountId: 'acc-1100', debit: 1500, credit: 0, description: 'AR', partyType: 'CUSTOMER', partyId: 'cust-1', divisionId: 'div-1' },
      { lineNumber: 2, accountId: 'acc-4000', debit: 0, credit: 1500, description: 'Sales', partyType: null, partyId: null, divisionId: 'div-1' },
    ],
  });

  const build = (opts: { journal?: any; existing?: any[] } = {}) => {
    const journal = opts.journal ?? original();
    const saved: any[] = [];
    const managerQuery = jest.fn().mockResolvedValue([]);
    const jRepo: any = {
      createQueryBuilder: jest.fn(() => ({
        setLock: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue(journal),
      })),
      findOne: jest.fn().mockResolvedValue(journal),
      find: jest.fn().mockResolvedValue(opts.existing ?? []),
      create: jest.fn((x) => x),
    };
    const manager: any = {
      getRepository: jest.fn((e: any) => (e === FinanceJournal ? jRepo : {})),
      save: jest.fn(async (x) => {
        saved.push(x);
        return x;
      }),
      query: managerQuery,
    };
    const runner: any = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      isTransactionActive: true,
      manager,
    };
    const dataSource: any = {
      createQueryRunner: jest.fn(() => runner),
      query: jest.fn(async (sql: string) => (sql.includes('MAX(CAST') ? [{ max_num: 41 }] : [])),
    };
    const journalRepo: any = { findOne: jest.fn().mockResolvedValue(journal) };
    const lineRepo: any = { create: jest.fn((x) => x) };
    const service = new FinanceService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      journalRepo,
      lineRepo,
      dataSource,
      {} as any,
    );
    return { service, saved, managerQuery, runner, journal };
  };

  it('keeps the original POSTED and adds one balanced POSTED mirror journal with an audit row', async () => {
    const { service, saved, managerQuery, runner, journal } = build();

    await service.reverseJournal('j-1', ACTOR, COMPANY, 'Posted to wrong account');

    expect(journal.status).toBe(JournalStatus.POSTED);
    expect(saved).toHaveLength(1);
    const rev = saved[0];
    expect(rev.status).toBe(JournalStatus.POSTED);
    expect(rev.referenceType).toBe('REVERSAL');
    expect(rev.referenceId).toBe('j-1');
    expect(rev.journalNumber).toBe('JV-000042');
    expect(rev.description).toBe('Reversal of JV-000010 - Posted to wrong account');
    expect(rev.totalDebit).toBe(1500);
    expect(rev.totalCredit).toBe(1500);
    // Lines are mirrored and keep the customer party so the subledger nets to zero.
    expect(rev.lines[0]).toEqual(expect.objectContaining({ accountId: 'acc-1100', debit: 0, credit: 1500, partyType: 'CUSTOMER', partyId: 'cust-1' }));
    expect(rev.lines[1]).toEqual(expect.objectContaining({ accountId: 'acc-4000', debit: 1500, credit: 0 }));

    const audit = managerQuery.mock.calls.find((c: any[]) => String(c[0]).includes('INSERT INTO activity_logs'));
    expect(audit?.[1]?.[0]).toBe(ACTOR);
    expect(audit?.[1]?.[2]).toBe('JOURNAL_REVERSED');
    expect(runner.commitTransaction).toHaveBeenCalled();
  });

  it('uses <type>_REVERSAL for document journals', async () => {
    const j = { ...original(), referenceType: 'SALES_INVOICE', referenceId: 'inv-1' };
    const { service, saved } = build({ journal: j });
    await service.reverseJournal('j-1', ACTOR, COMPANY);
    expect(saved[0].referenceType).toBe('SALES_INVOICE_REVERSAL');
    expect(saved[0].referenceId).toBe('inv-1');
    expect(saved[0].description).toBe('Reversal of JV-000010');
  });

  it('rejects a second reversal of the same journal', async () => {
    const { service, saved, runner } = build({
      existing: [{ status: JournalStatus.POSTED, description: 'Reversal of JV-000010 - earlier' }],
    });
    await expect(service.reverseJournal('j-1', ACTOR, COMPANY)).rejects.toThrow(BadRequestException);
    expect(saved).toHaveLength(0);
    expect(runner.rollbackTransaction).toHaveBeenCalled();
  });

  it('rejects reversing a reversal journal', async () => {
    const j = { ...original(), description: 'Reversal of JV-000009', referenceType: 'REVERSAL' };
    const { service, saved } = build({ journal: j });
    await expect(service.reverseJournal('j-1', ACTOR, COMPANY)).rejects.toThrow(/itself a reversal/);
    expect(saved).toHaveLength(0);
  });

  it('rejects journals that are not posted', async () => {
    const j = { ...original(), status: JournalStatus.DRAFT };
    const { service, saved } = build({ journal: j });
    await expect(service.reverseJournal('j-1', ACTOR, COMPANY)).rejects.toThrow('Only posted journals can be reversed');
    expect(saved).toHaveLength(0);
  });

  it('rolls back when the audit row cannot be written', async () => {
    const { service, managerQuery, runner } = build();
    managerQuery.mockRejectedValueOnce(new Error('activity_logs unavailable'));
    await expect(service.reverseJournal('j-1', ACTOR, COMPANY)).rejects.toThrow('activity_logs unavailable');
    expect(runner.commitTransaction).not.toHaveBeenCalled();
    expect(runner.rollbackTransaction).toHaveBeenCalled();
  });
});
