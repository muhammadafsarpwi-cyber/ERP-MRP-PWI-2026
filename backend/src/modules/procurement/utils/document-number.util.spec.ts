import { assignDocumentNumber, previewDocumentNumber, saveNumbered } from './document-number.util';

const SPOKE = { name: 'Spoke Division', division_code: 'DIV-001-SPI' };

const fakeManager = (usage: { last?: number; codeUsed?: boolean; sequenceUsed?: boolean }, division: any = SPOKE) => {
  const manager: any = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM divisions')) return division ? [division] : [];
      if (sql.includes('company_id = $1')) return [{ last: 0, codeUsed: false, sequenceUsed: false, ...usage }];
      return [];
    }),
  };
  manager.transaction = jest.fn(async (run: any) => run(manager));
  return manager;
};

const RFQ = { type: 'RFQ' as const, companyId: 'c-1', divisionId: 'd-1', date: '2026-12-25' };

describe('document-number.util', () => {
  it('continues the running number under the document date', async () => {
    await expect(previewDocumentNumber(fakeManager({ last: 6 }), RFQ)).resolves.toBe('RFQ-SPD-20261225-0007');
    await expect(previewDocumentNumber(fakeManager({ last: 6 }), { ...RFQ, date: '2026-12-26' })).resolves.toBe('RFQ-SPD-20261226-0007');
  });

  it('leaves out the division when it is unknown', async () => {
    await expect(previewDocumentNumber(fakeManager({}, null), RFQ)).resolves.toBe('RFQ-20261225-0001');
  });

  it('keeps a free number and moves a used running number on', async () => {
    await expect(assignDocumentNumber(fakeManager({ last: 6 }), RFQ, ' RFQ-SPD-20261225-0007 ')).resolves.toBe('RFQ-SPD-20261225-0007');
    await expect(assignDocumentNumber(fakeManager({ last: 7, sequenceUsed: true }), RFQ, 'RFQ-CCD-20261224-0007')).resolves.toBe('RFQ-CCD-20261224-0008');
  });

  it('never restarts at 0001 once numbers exist', async () => {
    await expect(assignDocumentNumber(fakeManager({ last: 6 }), RFQ, 'RFQ-20261225-0001')).resolves.toBe('RFQ-SPD-20261225-0007');
    await expect(assignDocumentNumber(fakeManager({}), RFQ, 'RFQ-SPD-20261225-0001')).resolves.toBe('RFQ-SPD-20261225-0001');
  });

  it('refuses any other code that is in use', async () => {
    await expect(assignDocumentNumber(fakeManager({ codeUsed: true }), RFQ, 'RFQ-SPECIAL')).rejects.toThrow(/already in use/);
  });

  it('tries again only when the number itself was taken', async () => {
    const taken = { code: '23505', detail: 'Key (rfq_code, company_id) already exists.' };
    const save = jest.fn().mockRejectedValueOnce(taken).mockResolvedValueOnce('saved');
    await expect(saveNumbered(fakeManager({}), RFQ, null, save)).resolves.toBe('saved');
    expect(save).toHaveBeenCalledTimes(2);

    const other = jest.fn().mockRejectedValue({ code: '23505', detail: 'Key (other) already exists.' });
    await expect(saveNumbered(fakeManager({}), RFQ, null, other)).rejects.toEqual(expect.objectContaining({ code: '23505' }));
    expect(other).toHaveBeenCalledTimes(1);
  });
});
