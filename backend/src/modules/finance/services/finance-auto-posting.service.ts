import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, EntityManager } from 'typeorm';
import { FinanceJournal, FinanceJournalLine, JournalStatus, JournalType } from '../entities';
import { FinanceAccount, AccountType, NormalBalance } from '../entities/finance-account.entity';
import { FinanceAccountGroup } from '../entities/finance-account-group.entity';
import { FinanceAccountingPeriod } from '../entities/finance-accounting-period.entity';
import { FinanceFiscalYear } from '../entities/finance-fiscal-year.entity';

export interface AutoPostingLine {
  accountId?: string | null;
  accountCode: string;
  accountCodes?: string[];
  debit: number;
  credit: number;
  description?: string;
  divisionId?: string | null;
  partyType?: string | null;
  partyId?: string | null;
  /** Line-level source link; defaults to the journal's reference. */
  referenceType?: string | null;
  referenceId?: string | null;
}

/** Line reference that links a reversal line to the exact journal it reverses (M1). */
export const JOURNAL_REVERSAL_LINK = 'JOURNAL_REVERSAL';

const toCents = (n: unknown): number => Math.round((Number(n) || 0) * 100);

interface CorporateCoaSeedItem {
  code: string;
  name: string;
  type: AccountType;
  nb: NormalBalance;
  groupClass: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  parentCode?: string;
  isBankCash?: boolean;
  isAr?: boolean;
  isAp?: boolean;
}

/** Current-asset account for employee advances and loans (never customer AR 1100). */
export const EMPLOYEE_ADVANCES_ACCOUNT_CODE = '1180';

export const CORPORATE_COA_SEED: CorporateCoaSeedItem[] = [
  { code: '1000', name: 'Cash in Hand', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET', isBankCash: true },
  { code: '1010', name: 'Bank Accounts', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET', isBankCash: true },
  { code: '1011', name: 'Bank Account - Primary Current (PKR)', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET', parentCode: '1010', isBankCash: true },
  { code: '1012', name: 'Bank Account - Secondary Collection (PKR)', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET', parentCode: '1010', isBankCash: true },
  { code: '1020', name: 'Cheques in Hand (Uncleared)', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET' },
  { code: '1100', name: 'Accounts Receivable', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET', isAr: true },
  { code: '1160', name: 'Input Sales Tax (GST Receivable)', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET' },
  { code: '1170', name: 'Advance Income Tax (WHT)', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET' },
  // Staff advances / loans receivable — kept apart from customer AR (1100).
  { code: '1180', name: 'Employee Advances', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET' },
  { code: '1200', name: 'Inventory Control', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET' },
  { code: '1210', name: 'Raw Material Inventory', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET', parentCode: '1200' },
  { code: '1220', name: 'WIP Inventory', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET', parentCode: '1200' },
  { code: '1230', name: 'Finished Goods Inventory', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET', parentCode: '1200' },
  { code: '1300', name: 'Fixed Assets', type: AccountType.ASSET, nb: NormalBalance.DEBIT, groupClass: 'ASSET' },
  { code: '2000', name: 'Accounts Payable', type: AccountType.LIABILITY, nb: NormalBalance.CREDIT, groupClass: 'LIABILITY', isAp: true },
  { code: '2010', name: 'GRN Clearing (Unbilled Purchases)', type: AccountType.LIABILITY, nb: NormalBalance.CREDIT, groupClass: 'LIABILITY' },
  { code: '2100', name: 'Customer Advances Liability', type: AccountType.LIABILITY, nb: NormalBalance.CREDIT, groupClass: 'LIABILITY' },
  { code: '2110', name: 'Accrued Expenses', type: AccountType.LIABILITY, nb: NormalBalance.CREDIT, groupClass: 'LIABILITY' },
  { code: '2150', name: 'Sales Tax / GST Payable', type: AccountType.LIABILITY, nb: NormalBalance.CREDIT, groupClass: 'LIABILITY' },
  { code: '2160', name: 'Withholding Tax (WHT) Payable', type: AccountType.LIABILITY, nb: NormalBalance.CREDIT, groupClass: 'LIABILITY' },
  { code: '2200', name: 'Short-term Loans', type: AccountType.LIABILITY, nb: NormalBalance.CREDIT, groupClass: 'LIABILITY' },
  { code: '3000', name: "Owner's Capital", type: AccountType.EQUITY, nb: NormalBalance.CREDIT, groupClass: 'EQUITY' },
  { code: '3100', name: 'Retained Earnings', type: AccountType.EQUITY, nb: NormalBalance.CREDIT, groupClass: 'EQUITY' },
  { code: '3900', name: 'Opening Balance Equity', type: AccountType.EQUITY, nb: NormalBalance.CREDIT, groupClass: 'EQUITY' },
  { code: '4000', name: 'Local Sales Revenue', type: AccountType.REVENUE, nb: NormalBalance.CREDIT, groupClass: 'REVENUE' },
  { code: '4090', name: 'Sales Returns & Allowances', type: AccountType.REVENUE, nb: NormalBalance.DEBIT, groupClass: 'REVENUE' },
  { code: '4100', name: 'Scrap & By-Product Sales', type: AccountType.REVENUE, nb: NormalBalance.CREDIT, groupClass: 'REVENUE' },
  { code: '4200', name: 'Other Income', type: AccountType.REVENUE, nb: NormalBalance.CREDIT, groupClass: 'REVENUE' },
  { code: '5000', name: 'Cost of Goods Sold (COGS)', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
  { code: '5100', name: 'Raw Material Purchases', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
  { code: '5210', name: 'Store Consumption Expense', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
  { code: '5200', name: 'Factory Overheads', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
  { code: '5300', name: 'Salaries & Wages', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
  { code: '5350', name: 'Factory & Office Rent', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
  { code: '5400', name: 'Utilities & Fuel', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
  { code: '5500', name: 'Freight & Carriage', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
  { code: '5600', name: 'Repairs & Maintenance', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
  { code: '5700', name: 'Office Expenses', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
  { code: '5800', name: 'Bank Charges', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
  { code: '5900', name: 'Depreciation', type: AccountType.EXPENSE, nb: NormalBalance.DEBIT, groupClass: 'EXPENSE' },
];

/**
 * Central accounting integration service.
 * Every automatic journal must balance, reference the source transaction,
 * be auditable, respect the accounting period and be protected after posting.
 *
 * Accounting mapping (PKR corporate COA):
 *   Sales Invoice posted      -> DR AR (1100), CR Local Sales Revenue (4000) + CR GST Payable (2150)
 *   Sales Return Credit Note  -> DR Sales Returns (4090) + DR GST Payable (2150), CR AR (1100)
 *   Customer receipt          -> DR Selected Cash/Bank (or 1020 PDC), CR AR (1100) + CR Advances (2100/2050)
 *   Advance adjustment        -> DR Customer Advances (2100/2050), CR AR (1100)
 *   Cheque cleared            -> DR Selected Bank (1011/1010), CR Cheques in Hand (1020)
 *   GRN posted                -> DR Raw Material Inventory (1210), CR GRN Clearing (2010)
 *   Purchase Invoice posted   -> DR GRN Clearing (2010) / Purchases (5100) + DR Input GST (1160), CR AP (2000)
 *   Supplier payment          -> DR AP (2000), CR Cash/Bank + CR WHT Payable (2160)
 *   Store Issue Note posted   -> DR Store Consumption Expense (5210), CR Raw Material Inventory (1210)
 *   Store Material Return     -> DR Raw Material Inventory (1210), CR Store Consumption Expense (5210)
 *   Opening Stock posted      -> DR Raw Material Inventory (1210), CR Opening Balance Equity (3900)
 */
@Injectable()
export class FinanceAutoPostingService {
  private readonly logger = new Logger(FinanceAutoPostingService.name);
  private readonly ensuredCompanies = new Set<string>();

  constructor(
    @InjectRepository(FinanceJournal) private readonly journalRepo: Repository<FinanceJournal>,
    @InjectRepository(FinanceJournalLine) private readonly lineRepo: Repository<FinanceJournalLine>,
    @InjectRepository(FinanceAccount) private readonly accountRepo: Repository<FinanceAccount>,
    @InjectRepository(FinanceAccountingPeriod) private readonly periodRepo: Repository<FinanceAccountingPeriod>,
    @InjectRepository(FinanceFiscalYear) private readonly fyRepo: Repository<FinanceFiscalYear>,
  ) {}

  async ensureSystemArAccounts(
    companyId: string,
    manager?: EntityManager,
    force = false,
  ): Promise<{ seededCount: number; totalAccounts: number }> {
    if (!companyId) return { seededCount: 0, totalAccounts: 0 };
    const accountRepo = manager ? manager.getRepository(FinanceAccount) : this.accountRepo;
    if (!accountRepo || typeof accountRepo.find !== 'function') {
      return { seededCount: 0, totalAccounts: 0 };
    }

    if (!force && this.ensuredCompanies.has(companyId)) {
      return { seededCount: 0, totalAccounts: 0 };
    }

    const existingList = await accountRepo.find({ where: { companyId } }).catch(() => []);
    const byCode = new Map<string, FinanceAccount>(
      (existingList || []).map((a) => [a.accountCode, a]),
    );

    const missing = CORPORATE_COA_SEED.filter((def) => !byCode.has(def.code));
    if (missing.length === 0) {
      this.ensuredCompanies.add(companyId);
      return { seededCount: 0, totalAccounts: existingList.length };
    }

    const groupRepo = manager
      ? manager.getRepository(FinanceAccountGroup)
      : accountRepo.manager?.getRepository?.(FinanceAccountGroup);
    const groups = groupRepo && typeof groupRepo.find === 'function'
      ? await groupRepo.find({ where: { companyId } }).catch(() => [])
      : [];

    const groupByClass = new Map<string, string>();
    for (const g of groups || []) {
      const cls = String((g as any).groupClass || '').toUpperCase();
      if (cls) groupByClass.set(cls, g.id);
    }

    let seededCount = 0;
    for (const def of missing) {
      if (byCode.has(def.code)) continue;
      const parentId = def.parentCode ? byCode.get(def.parentCode)?.id ?? null : null;
      const entity = accountRepo.create({
        companyId,
        accountCode: def.code,
        accountName: def.name,
        accountType: def.type,
        normalBalance: def.nb,
        groupId: groupByClass.get(def.groupClass) ?? null,
        parentAccountId: parentId,
        currency: 'PKR',
        isBankCash: def.isBankCash ?? false,
        isAr: def.isAr ?? false,
        isAp: def.isAp ?? false,
        status: 'ACTIVE',
      });
      const saved = await accountRepo.save(entity).catch(() => null);
      if (saved) {
        byCode.set(def.code, saved);
        seededCount += 1;
      }
    }

    this.ensuredCompanies.add(companyId);
    return { seededCount, totalAccounts: byCode.size };
  }

  private async nextJournalNumber(
    companyId: string,
    manager?: EntityManager,
    prefix = 'JV-AUTO-',
  ): Promise<string> {
    const repo = manager ? manager.getRepository(FinanceJournal) : this.journalRepo;
    const r = await repo
      .createQueryBuilder('j')
      .select("MAX(CAST(NULLIF(SUBSTRING(j.journal_number FROM '([0-9]+)$'), '') AS INT))", 'maxNum')
      .addSelect('COUNT(*)::int', 'cnt')
      .where('j.company_id = :companyId', { companyId })
      .getRawOne();
    const nextNum = Math.max(Number(r?.maxNum) || 0, Number(r?.cnt) || 0) + 1;
    return `${prefix}${String(nextNum).padStart(6, '0')}`;
  }

  /**
   * H2: automatic journals must land in an OPEN accounting period that
   * covers the entry date. No period, or a closed period / fiscal year,
   * rejects the posting (and the caller's transaction) instead of leaving
   * period_id empty.
   */
  private async resolvePeriod(
    companyId: string,
    entryDate: Date,
    manager?: EntityManager,
  ): Promise<{ periodId: string | null; fiscalYearId: string | null }> {
    const d = entryDate instanceof Date ? entryDate : new Date(String(entryDate));
    const dateStr = Number.isNaN(d.getTime())
      ? String(entryDate).slice(0, 10)
      : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const periodRepo = manager ? manager.getRepository(FinanceAccountingPeriod) : this.periodRepo;
    const period = await periodRepo
      .createQueryBuilder('p')
      .innerJoinAndSelect('p.fiscalYear', 'fy')
      .where('fy.company_id = :companyId', { companyId })
      .andWhere('p.start_date <= :d AND p.end_date >= :d', { d: dateStr })
      .orderBy('p.start_date', 'DESC')
      .getOne();
    if (!period) {
      throw new BadRequestException(`No accounting period covers ${dateStr}. Create the fiscal year for this date first.`);
    }
    const fyStatus = String((period as any).fiscalYear?.status || 'OPEN').toUpperCase();
    if (String(period.status).toUpperCase() !== 'OPEN' || fyStatus !== 'OPEN') {
      throw new ForbiddenException(`Accounting period ${period.periodName || period.periodCode} is closed for ${dateStr}`);
    }
    return { periodId: period.id, fiscalYearId: period.fiscalYearId };
  }

  private async resolveLineAccount(
    companyId: string,
    line: AutoPostingLine,
    accountRepo: Repository<FinanceAccount>,
    manager?: EntityManager,
  ): Promise<FinanceAccount | null> {
    if (line.accountId) {
      const byId = await accountRepo.findOne({ where: { id: line.accountId, companyId } });
      if (byId) return byId;
    }

    const candidates = Array.from(
      new Set([...(line.accountCodes || []), line.accountCode].filter(Boolean)),
    );
    for (const code of candidates) {
      const found = await accountRepo.findOne({ where: { companyId, accountCode: code } });
      if (found) return found;
    }

    await this.ensureSystemArAccounts(companyId, manager, true);
    for (const code of candidates) {
      const found = await accountRepo.findOne({ where: { companyId, accountCode: code } });
      if (found) return found;
    }
    return null;
  }

  private deriveVoucherType(journalType: JournalType, explicit?: string | null): string {
    if (explicit) return explicit;
    if (journalType === JournalType.PAYMENT) return 'PV';
    if (journalType === JournalType.RECEIPT) return 'RV';
    if (journalType === JournalType.CONTRA) return 'CV';
    return 'JV';
  }

  /**
   * M4: audit columns hold the ERP user id. Callers may pass the login
   * (Supabase) id; it is mapped to the ERP user. Unknown ids become null.
   */
  async resolveErpUserId(id?: string | null, manager?: EntityManager): Promise<string | null> {
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    const runner: any = manager ?? this.journalRepo?.manager;
    if (!runner || typeof runner.query !== 'function') return id;
    const rows = await runner
      .query(`SELECT id FROM public.erp_users WHERE id = $1 OR auth_user_id = $1 ORDER BY (id = $1) DESC LIMIT 1`, [id])
      .catch(() => null);
    if (!rows) return id;
    return rows[0]?.id ?? null;
  }

  /** True when other accounts roll up into this one (a header / group account). */
  async isHeaderAccount(accountId: string, manager?: EntityManager): Promise<boolean> {
    const repo = manager ? manager.getRepository(FinanceAccount) : this.accountRepo;
    if (!repo || typeof repo.count !== 'function') return false;
    return (await repo.count({ where: { parentAccountId: accountId } })) > 0;
  }

  /**
   * M5: automatic postings never hit a header account. A system code that
   * resolves to a header (e.g. 1010 Bank Accounts) is redirected to its first
   * active sub-account; a header with none is rejected.
   */
  private async postableAccount(account: FinanceAccount, accountRepo: Repository<FinanceAccount>): Promise<FinanceAccount> {
    if (typeof accountRepo?.find !== 'function') return account;
    const children = await accountRepo.find({
      where: { parentAccountId: account.id, companyId: account.companyId },
      order: { accountCode: 'ASC' },
    });
    if (!children?.length) return account;
    const child = children.find((c) => !c.status || c.status === 'ACTIVE');
    if (!child) {
      throw new Error(`Account ${account.accountCode} is a header account with no active sub-account to post to`);
    }
    this.logger.warn(`Header account ${account.accountCode} redirected to ${child.accountCode}`);
    return child;
  }

  /**
   * M5: rejects a posting that would leave any cash / bank account below
   * zero. Locks the affected accounts so concurrent postings are serialized.
   * Pass only lines of a journal that is not yet POSTED.
   */
  async assertCashNotNegative(
    manager: EntityManager | undefined,
    companyId: string,
    lines: Array<{ accountId: string; debit: number; credit: number }>,
  ): Promise<void> {
    const runner: any = manager ?? this.journalRepo?.manager;
    if (!runner || typeof runner.query !== 'function') return;
    const net = new Map<string, number>();
    for (const l of lines) net.set(l.accountId, (net.get(l.accountId) ?? 0) + toCents(l.debit) - toCents(l.credit));
    const outflows = [...net.entries()].filter(([, v]) => v < 0).map(([k]) => k);
    if (!outflows.length) return;
    const accounts: Array<{ id: string; account_code: string; account_name: string }> = await runner.query(
      `SELECT id, account_code, account_name FROM public.finance_accounts
        WHERE company_id = $1 AND id = ANY($2::uuid[]) AND is_bank_cash
        ORDER BY id FOR UPDATE`,
      [companyId, outflows],
    );
    for (const a of accounts || []) {
      const [row] = await runner.query(
        `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS bal
           FROM public.finance_journal_lines l
           JOIN public.finance_journals j ON j.id = l.journal_id
          WHERE j.company_id = $1 AND j.status = 'POSTED' AND l.account_id = $2`,
        [companyId, a.id],
      );
      const after = toCents(row?.bal) + (net.get(a.id) ?? 0);
      if (after < 0) {
        throw new BadRequestException(
          `${a.account_code} ${a.account_name} would go negative (available Rs ${(toCents(row?.bal) / 100).toFixed(2)})`,
        );
      }
    }
  }

  /**
   * Creates and immediately posts a balanced automatic journal.
   */
  async postAutoJournal(input: {
    companyId: string;
    journalType: JournalType;
    voucherType?: string | null;
    entryDate: Date;
    description: string;
    referenceType: string;
    referenceId: string;
    lines: AutoPostingLine[];
    divisionId?: string | null;
    partyType?: string | null;
    partyId?: string | null;
    paymentMode?: string | null;
    chequeNumber?: string | null;
    chequeDate?: Date | null;
    bankAccountId?: string | null;
    actorId?: string;
    manager?: EntityManager;
  }): Promise<FinanceJournal> {
    const {
      companyId,
      journalType,
      voucherType,
      entryDate,
      description,
      referenceType,
      referenceId,
      lines,
      divisionId,
      partyType,
      partyId,
      paymentMode,
      chequeNumber,
      chequeDate,
      bankAccountId,
      actorId,
      manager,
    } = input;

    const journalRepo = manager ? manager.getRepository(FinanceJournal) : this.journalRepo;
    const lineRepo = manager ? manager.getRepository(FinanceJournalLine) : this.lineRepo;
    const accountRepo = manager ? manager.getRepository(FinanceAccount) : this.accountRepo;

    // M2: lines are posted in whole paisa (2 decimals) and the journal must
    // balance exactly. The unrounded source must already balance (within half
    // a paisa); a rounding residual of at most one paisa per line is absorbed
    // by the largest line on the heavier side.
    const rawDebit = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
    const rawCredit = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
    if (Math.abs(rawDebit - rawCredit) >= 0.005) {
      throw new Error(`Auto-journal unbalanced: debit ${rawDebit} <> credit ${rawCredit}`);
    }
    const rounded = lines
      .map((l) => ({ ...l, dc: toCents(l.debit), cc: toCents(l.credit) }))
      .filter((l) => l.dc !== 0 || l.cc !== 0);
    let residual = rounded.reduce((s, l) => s + l.dc - l.cc, 0);
    if (residual !== 0) {
      if (Math.abs(residual) > rounded.length) {
        throw new Error(`Auto-journal unbalanced after rounding by ${residual / 100}`);
      }
      const side = residual > 0 ? 'dc' : 'cc';
      const target = rounded.filter((l) => l[side] > 0).sort((a, b) => b[side] - a[side])[0];
      if (!target) throw new Error('Auto-journal cannot be balanced to 2 decimals');
      target[side] -= Math.abs(residual);
      residual = 0;
    }
    const nonZeroLines = rounded.filter((l) => l.dc !== 0 || l.cc !== 0);
    if (nonZeroLines.length === 0) {
      throw new Error('Auto-journal has no amounts');
    }
    const totalDebit = nonZeroLines.reduce((s, l) => s + l.dc, 0) / 100;
    const totalCredit = nonZeroLines.reduce((s, l) => s + l.cc, 0) / 100;
    const actor = await this.resolveErpUserId(actorId, manager);

    const journalLines: FinanceJournalLine[] = [];
    let lineNumber = 1;
    for (const l of nonZeroLines) {
      const resolved = await this.resolveLineAccount(companyId, l, accountRepo, manager);
      if (!resolved) {
        throw new Error(`Auto-journal account ${l.accountCode} not found for company ${companyId}`);
      }
      const account = await this.postableAccount(resolved, accountRepo);
      journalLines.push(
        lineRepo.create({
          lineNumber: lineNumber++,
          accountId: account.id,
          description: l.description ?? description,
          debit: l.dc / 100,
          credit: l.cc / 100,
          referenceType: l.referenceType ?? referenceType,
          referenceId: l.referenceId ?? referenceId,
          divisionId: l.divisionId ?? divisionId ?? null,
          partyType: l.partyType ?? partyType ?? null,
          partyId: l.partyId ?? partyId ?? null,
          createdBy: actor,
        }),
      );
    }
    // M5: supplier / expense payments may not drive a cash or bank account below zero.
    if (journalType === JournalType.PAYMENT || journalType === JournalType.EXPENSE) {
      await this.assertCashNotNegative(
        manager,
        companyId,
        journalLines.map((jl) => ({ accountId: jl.accountId, debit: Number(jl.debit), credit: Number(jl.credit) })),
      );
    }

    const { periodId, fiscalYearId } = await this.resolvePeriod(companyId, entryDate, manager);
    const journalNumber = await this.nextJournalNumber(companyId, manager);

    const journal = journalRepo.create({
      companyId,
      journalNumber,
      journalType,
      voucherType: this.deriveVoucherType(journalType, voucherType),
      entryDate,
      periodId,
      fiscalYearId,
      description,
      referenceType,
      referenceId,
      divisionId: divisionId ?? null,
      partyType: partyType ?? null,
      partyId: partyId ?? null,
      paymentMode: paymentMode ?? null,
      chequeNumber: chequeNumber ?? null,
      chequeDate: chequeDate ?? null,
      bankAccountId: bankAccountId ?? null,
      status: JournalStatus.POSTED,
      totalDebit,
      totalCredit,
      postedAt: new Date(),
      postedBy: actor,
      createdBy: actor,
      lines: journalLines,
    });

    const saved = await journalRepo.save(journal);
    this.logger.log(`Auto-journal ${journalNumber} posted (${referenceType}:${referenceId})`);
    return saved;
  }

  /**
   * Sales Invoice posted -> DR AR (1100), CR Local Sales Revenue (4000), CR GST Payable (2150 when taxAmount > 0)
   */
  async postSalesInvoice(
    companyId: string,
    invoiceNo: string,
    invoiceId: string,
    amount: number,
    actorId?: string,
    manager?: EntityManager,
    entryDate?: Date,
    opts?: {
      subtotal?: number;
      taxAmount?: number;
      divisionId?: string | null;
      customerId?: string | null;
    },
  ) {
    const journalRepo = manager ? manager.getRepository(FinanceJournal) : this.journalRepo;
    const existing = await this.findActiveJournal(journalRepo, companyId, 'SALES_INVOICE', invoiceId, JournalType.SALES_INVOICE);
    if (existing) return existing;

    let subtotal = opts?.subtotal;
    let taxAmount = opts?.taxAmount;
    let divisionId = opts?.divisionId ?? null;
    let customerId = opts?.customerId ?? null;

    // Enrich missing tax/division/party metadata safely from sales_invoices when executing against real DB
    if ((taxAmount === undefined || !divisionId || !customerId) && invoiceId) {
      const qryMgr = manager || this.journalRepo.manager;
      if (qryMgr && typeof qryMgr.query === 'function') {
        const rows: any[] = await qryMgr
          .query(
            `SELECT subtotal, tax_amount, total_amount, division_id, customer_id
             FROM erp_sales.sales_invoices
             WHERE id = $1 LIMIT 1`,
            [invoiceId],
          )
          .catch(() => []);
        if (rows?.length) {
          const r = rows[0];
          if (taxAmount === undefined && Number(r.tax_amount) > 0) {
            taxAmount = Number(r.tax_amount);
            subtotal = Number(r.subtotal || amount - taxAmount);
          }
          if (!divisionId && r.division_id) divisionId = r.division_id;
          if (!customerId && r.customer_id) customerId = r.customer_id;
        }
      }
    }

    const total = Math.round(Number(amount || 0) * 10000) / 10000;
    const gst = Math.round(Number(taxAmount || 0) * 10000) / 10000;
    const netRevenue =
      gst > 0.005
        ? Math.round((subtotal !== undefined ? Number(subtotal) : total - gst) * 10000) / 10000
        : total;

    const lines: AutoPostingLine[] = [
      { accountCode: '1100', debit: total, credit: 0, description: `AR - invoice ${invoiceNo}` },
      {
        accountCode: '4000',
        debit: 0,
        credit: netRevenue,
        description: gst > 0.005 ? `Local sales revenue (excl. GST) - ${invoiceNo}` : `Sales revenue - invoice ${invoiceNo}`,
      },
    ];
    if (gst > 0.005) {
      lines.push({
        accountCode: '2150',
        debit: 0,
        credit: gst,
        description: `Output Sales Tax / GST (18%) - ${invoiceNo}`,
      });
    }

    return this.postAutoJournal({
      companyId,
      journalType: JournalType.SALES_INVOICE,
      voucherType: 'JV',
      entryDate: entryDate || new Date(),
      description: `AR from sales invoice ${invoiceNo}`,
      referenceType: 'SALES_INVOICE',
      referenceId: invoiceId,
      divisionId,
      partyType: customerId ? 'CUSTOMER' : null,
      partyId: customerId,
      actorId,
      manager,
      lines,
    });
  }

  /** Legacy single-invoice receipt helper */
  async postCustomerReceipt(
    companyId: string,
    invoiceNo: string,
    invoiceId: string,
    amount: number,
    actorId?: string,
    manager?: EntityManager,
  ) {
    return this.postAutoJournal({
      companyId,
      journalType: JournalType.RECEIPT,
      voucherType: 'RV',
      entryDate: new Date(),
      description: `Customer payment against invoice ${invoiceNo}`,
      // M1: own reference type so reversing the invoice never reverses this receipt.
      referenceType: 'SALES_INVOICE_RECEIPT',
      referenceId: invoiceId,
      actorId,
      manager,
      lines: [
        { accountCode: '1000', debit: amount, credit: 0, description: `Cash received - invoice ${invoiceNo}` },
        { accountCode: '1100', debit: 0, credit: amount, description: `AR reduction - invoice ${invoiceNo}` },
      ],
    });
  }

  /** Unified Customer Receipt / Advance Voucher -> DR Cash/Bank/PDC, CR AR (1100) + CR Customer Advances (2100/2050) */
  async postUnifiedCustomerReceipt(input: {
    companyId: string;
    receiptId: string;
    receiptNumber: string;
    receiptDate: Date;
    totalAmount: number;
    invoiceAllocatedAmount: number;
    advanceAmount: number;
    debitAccountId?: string | null;
    debitAccountCode?: string;
    customerId?: string | null;
    customerName?: string;
    divisionId?: string | null;
    paymentMode?: string | null;
    chequeNumber?: string | null;
    chequeDate?: Date | null;
    invoiceNumbers?: string[];
    actorId?: string;
    manager?: EntityManager;
  }) {
    const lines: AutoPostingLine[] = [
      {
        accountId: input.debitAccountId || undefined,
        accountCode: input.debitAccountCode || '1011',
        accountCodes: input.debitAccountCode ? [input.debitAccountCode, '1010'] : ['1011', '1010'],
        debit: input.totalAmount,
        credit: 0,
        description: `Receipt ${input.receiptNumber}${input.customerName ? ` from ${input.customerName}` : ''}`,
      },
    ];
    if (input.invoiceAllocatedAmount > 0.0001) {
      lines.push({
        accountCode: '1100',
        debit: 0,
        credit: input.invoiceAllocatedAmount,
        description: `AR settlement (${input.invoiceNumbers?.join(', ') || input.receiptNumber})`,
      });
    }
    if (input.advanceAmount > 0.0001) {
      lines.push({
        accountCode: '2100',
        accountCodes: ['2100', '2050'],
        debit: 0,
        credit: input.advanceAmount,
        description: `Unallocated customer advance - ${input.receiptNumber}`,
      });
    }

    return this.postAutoJournal({
      companyId: input.companyId,
      journalType: JournalType.RECEIPT,
      voucherType: 'RV',
      entryDate: input.receiptDate,
      description: `Customer Receipt ${input.receiptNumber}${input.customerName ? ` - ${input.customerName}` : ''}`,
      referenceType: 'CUSTOMER_RECEIPT',
      referenceId: input.receiptId,
      divisionId: input.divisionId ?? null,
      partyType: input.customerId ? 'CUSTOMER' : null,
      partyId: input.customerId ?? null,
      paymentMode: input.paymentMode ?? null,
      chequeNumber: input.chequeNumber ?? null,
      chequeDate: input.chequeDate ?? null,
      bankAccountId: input.debitAccountId ?? null,
      actorId: input.actorId,
      manager: input.manager,
      lines,
    });
  }

  /** Advance Adjustment -> DR Customer Advances (2100/2050), CR Accounts Receivable (1100) */
  async postAdvanceAdjustment(input: {
    companyId: string;
    referenceId: string;
    receiptNumber: string;
    invoiceNumbers: string[];
    adjustmentDate: Date;
    amount: number;
    customerId?: string | null;
    customerName?: string;
    divisionId?: string | null;
    actorId?: string;
    manager?: EntityManager;
  }) {
    const invSummary = input.invoiceNumbers.join(', ');
    return this.postAutoJournal({
      companyId: input.companyId,
      journalType: JournalType.GENERAL,
      voucherType: 'JV',
      entryDate: input.adjustmentDate,
      description: `Advance ${input.receiptNumber} adjusted against ${invSummary}`,
      referenceType: 'ADVANCE_ADJUSTMENT',
      referenceId: input.referenceId,
      divisionId: input.divisionId ?? null,
      partyType: input.customerId ? 'CUSTOMER' : null,
      partyId: input.customerId ?? null,
      actorId: input.actorId,
      manager: input.manager,
      lines: [
        {
          accountCode: '2100',
          accountCodes: ['2100', '2050'],
          debit: input.amount,
          credit: 0,
          description: `Advance utilized (${input.receiptNumber})`,
        },
        {
          accountCode: '1100',
          debit: 0,
          credit: input.amount,
          description: `AR settled from advance (${invSummary})`,
        },
      ],
    });
  }

  /** Cheque Clearance -> DR Bank (selected or 1011/1010), CR Cheques in Hand (1020) */
  async postChequeClearance(input: {
    companyId: string;
    receiptId: string;
    receiptNumber: string;
    clearanceDate: Date;
    amount: number;
    bankAccountId?: string | null;
    customerId?: string | null;
    divisionId?: string | null;
    actorId?: string;
    manager?: EntityManager;
  }) {
    return this.postAutoJournal({
      companyId: input.companyId,
      journalType: JournalType.CONTRA,
      voucherType: 'CV',
      entryDate: input.clearanceDate,
      description: `Cheque cleared for Receipt ${input.receiptNumber}`,
      referenceType: 'CUSTOMER_RECEIPT_CLEAR',
      referenceId: input.receiptId,
      divisionId: input.divisionId ?? null,
      partyType: input.customerId ? 'CUSTOMER' : null,
      partyId: input.customerId ?? null,
      bankAccountId: input.bankAccountId ?? null,
      actorId: input.actorId,
      manager: input.manager,
      lines: [
        {
          accountId: input.bankAccountId || undefined,
          accountCode: '1011',
          accountCodes: ['1011', '1010'],
          debit: input.amount,
          credit: 0,
          description: `Bank deposit cleared - ${input.receiptNumber}`,
        },
        {
          accountCode: '1020',
          debit: 0,
          credit: input.amount,
          description: `Cheques in hand cleared - ${input.receiptNumber}`,
        },
      ],
    });
  }

  /** Cheque Bounce Reversal -> DR AR (1100) + DR Advances (2100/2050), CR Bank/Cash/1020 */
  async postChequeBounce(input: {
    companyId: string;
    receiptId: string;
    receiptNumber: string;
    bounceDate: Date;
    totalAmount: number;
    reversedInvoiceAmount: number;
    reversedAdvanceAmount: number;
    creditAccountId?: string | null;
    creditAccountCode?: string;
    customerId?: string | null;
    divisionId?: string | null;
    actorId?: string;
    manager?: EntityManager;
  }) {
    const lines: AutoPostingLine[] = [];
    if (input.reversedInvoiceAmount > 0.0001) {
      lines.push({
        accountCode: '1100',
        debit: input.reversedInvoiceAmount,
        credit: 0,
        description: `AR reinstated (Cheque bounced ${input.receiptNumber})`,
      });
    }
    if (input.reversedAdvanceAmount > 0.0001) {
      lines.push({
        accountCode: '2100',
        accountCodes: ['2100', '2050'],
        debit: input.reversedAdvanceAmount,
        credit: 0,
        description: `Advance reversed (Cheque bounced ${input.receiptNumber})`,
      });
    }
    lines.push({
      accountId: input.creditAccountId || undefined,
      accountCode: input.creditAccountCode || '1020',
      debit: 0,
      credit: input.totalAmount,
      description: `Bounced cheque reversal - ${input.receiptNumber}`,
    });

    return this.postAutoJournal({
      companyId: input.companyId,
      journalType: JournalType.GENERAL,
      voucherType: 'JV',
      entryDate: input.bounceDate,
      description: `Bounced Cheque Reversal for Receipt ${input.receiptNumber}`,
      referenceType: 'CUSTOMER_RECEIPT_BOUNCE',
      referenceId: input.receiptId,
      divisionId: input.divisionId ?? null,
      partyType: input.customerId ? 'CUSTOMER' : null,
      partyId: input.customerId ?? null,
      bankAccountId: input.creditAccountId ?? null,
      actorId: input.actorId,
      manager: input.manager,
      lines,
    });
  }

  /** Sales Return Credit Note -> DR Sales Returns (4090) + DR GST Payable (2150), CR AR (1100) */
  async postSalesReturnCreditNote(input: {
    companyId: string;
    returnId: string;
    returnNumber: string;
    creditNoteNumber: string;
    creditDate: Date;
    subtotal: number;
    taxAmount: number;
    totalAmount: number;
    customerId?: string | null;
    customerName?: string;
    divisionId?: string | null;
    actorId?: string;
    manager?: EntityManager;
  }) {
    const journalRepo = input.manager ? input.manager.getRepository(FinanceJournal) : this.journalRepo;
    const existing = await this.findActiveJournal(journalRepo, input.companyId, 'SALES_RETURN', input.returnId, JournalType.SALES_RETURN);
    if (existing) return existing;

    const total = Math.round(Number(input.totalAmount || 0) * 10000) / 10000;
    const gst = Math.round(Number(input.taxAmount || 0) * 10000) / 10000;
    const netReturn =
      gst > 0.005
        ? Math.round((Number(input.subtotal || 0) || total - gst) * 10000) / 10000
        : total;

    const lines: AutoPostingLine[] = [
      {
        accountCode: '4090',
        debit: netReturn,
        credit: 0,
        description: `Sales return credit note ${input.creditNoteNumber} (${input.returnNumber})`,
      },
    ];
    if (gst > 0.005) {
      lines.push({
        accountCode: '2150',
        debit: gst,
        credit: 0,
        description: `GST reversal on credit note ${input.creditNoteNumber}`,
      });
    }
    lines.push({
      accountCode: '1100',
      debit: 0,
      credit: total,
      description: `AR credit note ${input.creditNoteNumber} (${input.customerName || input.returnNumber})`,
    });

    return this.postAutoJournal({
      companyId: input.companyId,
      journalType: JournalType.SALES_RETURN,
      voucherType: 'JV',
      entryDate: input.creditDate,
      description: `Credit Note ${input.creditNoteNumber} for Sales Return ${input.returnNumber}`,
      referenceType: 'SALES_RETURN',
      referenceId: input.returnId,
      divisionId: input.divisionId ?? null,
      partyType: input.customerId ? 'CUSTOMER' : null,
      partyId: input.customerId ?? null,
      actorId: input.actorId,
      manager: input.manager,
      lines,
    });
  }

  /** Goods Receipt (GRN) posted -> DR Raw Material Inventory (1210), CR GRN Clearing (2010) */
  async postGoodsReceiptAccrual(input: {
    companyId: string;
    grnId: string;
    grnNumber: string;
    receiptDate: Date;
    amount: number;
    supplierId?: string | null;
    supplierName?: string;
    divisionId?: string | null;
    actorId?: string;
    manager?: EntityManager;
    /** Source document type; raw-material receipts use MATERIAL_RECEIPT. */
    referenceType?: string;
  }) {
    const amount = Math.round(Number(input.amount || 0) * 10000) / 10000;
    if (amount <= 0.005) return null;
    const accrualReferenceType = input.referenceType || 'GOODS_RECEIPT';

    const journalRepo = input.manager ? input.manager.getRepository(FinanceJournal) : this.journalRepo;
    const existing = await journalRepo.findOne({
      where: {
        companyId: input.companyId,
        referenceType: accrualReferenceType,
        referenceId: input.grnId,
        journalType: JournalType.GRN_ACCRUAL,
      },
    });
    if (existing) return existing;

    return this.postAutoJournal({
      companyId: input.companyId,
      journalType: JournalType.GRN_ACCRUAL,
      voucherType: 'JV',
      entryDate: input.receiptDate,
      description: `GRN inventory accrual ${input.grnNumber}${input.supplierName ? ` (${input.supplierName})` : ''}`,
      referenceType: accrualReferenceType,
      referenceId: input.grnId,
      divisionId: input.divisionId ?? null,
      partyType: input.supplierId ? 'SUPPLIER' : null,
      partyId: input.supplierId ?? null,
      actorId: input.actorId,
      manager: input.manager,
      lines: [
        {
          accountCode: '1210',
          debit: amount,
          credit: 0,
          description: `Raw material received - ${input.grnNumber}`,
        },
        {
          accountCode: '2010',
          debit: 0,
          credit: amount,
          description: `Unbilled GRN clearing - ${input.grnNumber}`,
        },
      ],
    });
  }

  /**
   * Goods Receipt accrual adjustment / reversal.
   *  - amount > 0 (more goods accepted on an edited GRN): DR 1210 Inventory / CR 2010 GRN Clearing
   *  - amount < 0 (GRN quantity reduced, or GRN cancelled): DR 2010 GRN Clearing / CR 1210 Inventory
   *
   * A full cancellation uses referenceType GOODS_RECEIPT_REVERSAL and is idempotent
   * (a GRN can only be reversed once). Partial edits use GOODS_RECEIPT_ADJUSTMENT and
   * each produces its own audit-traceable journal.
   */
  async postGoodsReceiptAccrualAdjustment(input: {
    companyId: string;
    grnId: string;
    grnNumber: string;
    amount: number;
    kind: 'ADJUSTMENT' | 'REVERSAL';
    entryDate?: Date;
    supplierId?: string | null;
    divisionId?: string | null;
    reason?: string;
    actorId?: string;
    manager?: EntityManager;
    /** Source document type prefix; raw-material receipts use MATERIAL_RECEIPT. */
    sourceType?: string;
  }) {
    const signed = Math.round(Number(input.amount || 0) * 10000) / 10000;
    const amount = Math.abs(signed);
    if (amount <= 0.005) return null;
    const source = input.sourceType || 'GOODS_RECEIPT';
    const referenceType = input.kind === 'REVERSAL' ? `${source}_REVERSAL` : `${source}_ADJUSTMENT`;

    if (input.kind === 'REVERSAL') {
      const journalRepo = input.manager ? input.manager.getRepository(FinanceJournal) : this.journalRepo;
      const existing = await journalRepo.findOne({
        where: { companyId: input.companyId, referenceType, referenceId: input.grnId },
      });
      if (existing) return existing;
    }

    const increase = signed > 0;
    const label = input.kind === 'REVERSAL' ? 'GRN cancellation reversal' : 'GRN quantity adjustment';
    return this.postAutoJournal({
      companyId: input.companyId,
      journalType: JournalType.GRN_ACCRUAL,
      voucherType: 'JV',
      entryDate: input.entryDate || new Date(),
      description: `${label} ${input.grnNumber}${input.reason ? ` - ${input.reason}` : ''}`,
      referenceType,
      referenceId: input.grnId,
      divisionId: input.divisionId ?? null,
      partyType: input.supplierId ? 'SUPPLIER' : null,
      partyId: input.supplierId ?? null,
      actorId: input.actorId,
      manager: input.manager,
      lines: increase
        ? [
            { accountCode: '1210', debit: amount, credit: 0, description: `${label} - inventory increase - ${input.grnNumber}` },
            { accountCode: '2010', debit: 0, credit: amount, description: `${label} - GRN clearing - ${input.grnNumber}` },
          ]
        : [
            { accountCode: '2010', debit: amount, credit: 0, description: `${label} - GRN clearing - ${input.grnNumber}` },
            { accountCode: '1210', debit: 0, credit: amount, description: `${label} - inventory reduction - ${input.grnNumber}` },
          ],
    });
  }

  /**
   * Idempotency lookup for document postings: returns a POSTED journal of the
   * document that has NOT been reversed by reverseDocumentJournals. A
   * document that was cancelled (reversed) and later re-posted therefore gets
   * a fresh journal instead of silently reusing the reversed one.
   */
  async findActiveJournal(
    journalRepo: Repository<FinanceJournal>,
    companyId: string,
    referenceType: string,
    referenceId: string,
    journalType?: JournalType,
  ): Promise<FinanceJournal | null> {
    const where: any = { companyId, referenceType, referenceId, ...(journalType ? { journalType } : {}) };
    if (!journalRepo || typeof journalRepo.find !== 'function') {
      return (await journalRepo?.findOne?.({ where })) || null;
    }
    const found = (await journalRepo.find({ where, order: { createdAt: 'ASC' } })) || [];
    const posted = found.filter((j) => !j.status || j.status === JournalStatus.POSTED);
    if (!posted.length) return null;
    const reversed = await this.reversedJournalIds(journalRepo, posted.map((j) => j.id));
    return posted.find((j) => !reversed.has(j.id)) || null;
  }

  /**
   * Reverse every POSTED journal of a source document by posting an exact
   * mirror journal (debits <-> credits, same accounts, divisions and party).
   * The originals stay POSTED and the reversals are POSTED under
   * `${referenceType}_REVERSAL`, so every report that sums POSTED journals nets
   * the document to zero. Idempotent: a journal already reversed is skipped.
   * Returns the journal numbers that were reversed.
   */
  /**
   * M1: ids (of `journalIds`) that already have a POSTED reversal, found by
   * the explicit line link (reference_type JOURNAL_REVERSAL, reference_id =
   * reversed journal id), never by description text.
   */
  async reversedJournalIds(repoOrManager: any, journalIds: string[]): Promise<Set<string>> {
    if (!journalIds.length) return new Set();
    const runner: any = repoOrManager?.manager ?? repoOrManager;
    if (!runner || typeof runner.query !== 'function') return new Set();
    const rows: Array<{ id: string }> = await runner.query(
      `SELECT DISTINCT l.reference_id AS id
         FROM public.finance_journal_lines l
         JOIN public.finance_journals j ON j.id = l.journal_id AND j.status = 'POSTED'
        WHERE l.reference_type = $1 AND l.reference_id = ANY($2::uuid[])`,
      [JOURNAL_REVERSAL_LINK, journalIds],
    );
    return new Set((rows || []).map((r) => r.id));
  }

  async reverseDocumentJournals(input: {
    companyId: string;
    referenceType: string;
    referenceId: string;
    reason: string;
    journalTypes?: string[];
    actorId?: string;
    manager: EntityManager;
    entryDate?: Date;
  }): Promise<string[]> {
    const journalRepo = input.manager.getRepository(FinanceJournal);
    const originals = await journalRepo.find({
      where: {
        companyId: input.companyId,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        status: JournalStatus.POSTED,
      },
      relations: ['lines'],
      order: { createdAt: 'ASC' },
    });
    // M1: an invoice reversal never takes the customer receipts recorded
    // against it (legacy receipts used the invoice's reference type).
    const defaultTypes = input.referenceType === 'SALES_INVOICE' ? [JournalType.SALES_INVOICE as string] : undefined;
    const types = input.journalTypes ?? defaultTypes;
    const candidates = (originals || []).filter((j) => !types || types.includes(String(j.journalType)));
    if (!candidates.length) return [];

    const reversalType = `${input.referenceType}_REVERSAL`;
    const alreadyReversed = await this.reversedJournalIds(input.manager, candidates.map((j) => j.id));

    const reversed: string[] = [];
    for (const j of candidates) {
      if (alreadyReversed.has(j.id)) continue;
      await this.postAutoJournal({
        companyId: input.companyId,
        journalType: j.journalType,
        voucherType: 'JV',
        entryDate: input.entryDate || new Date(),
        description: `Reversal of ${j.journalNumber} - ${input.reason}`,
        referenceType: reversalType,
        referenceId: input.referenceId,
        divisionId: j.divisionId ?? null,
        partyType: j.partyType ?? null,
        partyId: j.partyId ?? null,
        actorId: input.actorId,
        manager: input.manager,
        lines: (j.lines || []).map((l) => ({
          accountId: l.accountId,
          accountCode: '',
          debit: Number(l.credit || 0),
          credit: Number(l.debit || 0),
          description: `Reversal: ${l.description || j.description || ''}`.slice(0, 255),
          referenceType: JOURNAL_REVERSAL_LINK,
          referenceId: j.id,
          divisionId: l.divisionId ?? null,
          partyType: l.partyType ?? null,
          partyId: l.partyId ?? null,
        })),
      });
      reversed.push(j.journalNumber);
    }
    return reversed;
  }

  /**
   * Bring the GL value of a store inventory document (Store Issue Note,
   * Material Return, Opening Stock batch) to `targetInventoryChange`.
   *
   * `targetInventoryChange` is the document's current signed effect on the
   * inventory account, computed by the caller from its own `stock_ledger`
   * rows (positive = inventory increased, negative = inventory consumed).
   * The method compares it with the net amount already booked to the
   * inventory account by every POSTED journal of the document
   * (`referenceType`, `${referenceType}_ADJUSTMENT`, `${referenceType}_REVERSAL`)
   * and posts only the difference:
   *   delta > 0 -> DR inventory / CR offset
   *   delta < 0 -> DR offset / CR inventory
   * The first journal of a document uses `referenceType`; later corrections
   * (admin edit, cancel, delete) use `${referenceType}_ADJUSTMENT`, so a
   * cancelled document nets to exactly zero in the GL and every step stays
   * traceable. Must run inside the caller's transaction.
   */
  async syncInventoryDocumentJournal(input: {
    manager: EntityManager;
    companyId: string;
    referenceType: string;
    referenceId: string;
    documentNumber: string;
    documentLabel: string;
    entryDate: Date;
    targetInventoryChange: number;
    offsetAccountCode: string;
    inventoryAccountCode?: string;
    divisionId?: string | null;
    memo?: string | null;
    reason?: string | null;
    actorId?: string | null;
  }): Promise<FinanceJournal | null> {
    const inventoryCode = input.inventoryAccountCode || '1210';
    const target = Math.round(Number(input.targetInventoryChange || 0) * 100) / 100;

    const bookedRows: Array<{ net: string | number | null; cnt: string | number }> = await input.manager.query(
      `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS net, COUNT(DISTINCT j.id) AS cnt
         FROM finance_journals j
         JOIN finance_journal_lines l ON l.journal_id = j.id
         JOIN finance_accounts a ON a.id = l.account_id
        WHERE j.company_id = $1
          AND j.reference_id = $2
          AND j.reference_type IN ($3, $4, $5)
          AND j.status = 'POSTED'
          AND a.account_code = $6`,
      [
        input.companyId,
        input.referenceId,
        input.referenceType,
        `${input.referenceType}_ADJUSTMENT`,
        `${input.referenceType}_REVERSAL`,
        inventoryCode,
      ],
    );
    const booked = Math.round(Number(bookedRows?.[0]?.net || 0) * 100) / 100;
    const priorJournals = Number(bookedRows?.[0]?.cnt || 0);
    const delta = Math.round((target - booked) * 100) / 100;
    if (Math.abs(delta) < 0.01) return null;

    const amount = Math.abs(delta);
    const isFirst = priorJournals === 0;
    const memo = input.memo ? ` | ${input.memo}` : '';
    const reasonText = input.reason ? ` - Reason: ${input.reason}` : '';
    const description = isFirst
      ? `${input.documentLabel} ${input.documentNumber}${memo}`
      : `${input.documentLabel} ${input.documentNumber} adjustment${reasonText}${memo}`;

    const inventoryLine = {
      accountCode: inventoryCode,
      debit: delta > 0 ? amount : 0,
      credit: delta > 0 ? 0 : amount,
      description: `${delta > 0 ? 'Inventory increase' : 'Inventory reduction'} - ${input.documentNumber}${memo}`.slice(0, 255),
    };
    const offsetLine = {
      accountCode: input.offsetAccountCode,
      debit: delta > 0 ? 0 : amount,
      credit: delta > 0 ? amount : 0,
      description: `${input.documentLabel} ${input.documentNumber}${memo}`.slice(0, 255),
    };

    return this.postAutoJournal({
      companyId: input.companyId,
      journalType: JournalType.INVENTORY,
      voucherType: 'JV',
      entryDate: input.entryDate,
      description: description.slice(0, 500),
      referenceType: isFirst ? input.referenceType : `${input.referenceType}_ADJUSTMENT`,
      referenceId: input.referenceId,
      divisionId: input.divisionId ?? null,
      actorId: input.actorId || undefined,
      manager: input.manager,
      lines: delta > 0 ? [inventoryLine, offsetLine] : [offsetLine, inventoryLine],
    });
  }

  /**
   * One-off, idempotent GL backfill for POSTED Store Issue Notes that were
   * posted before inventory journals could be stored (journal type
   * INVENTORY). Uses the same delta sync and reference type
   * (STORE_ISSUE_NOTE, keyed by the issue id) as the Store module, so a later
   * edit / cancel of the issue books only the difference, and re-running
   * this books nothing. DR 5210 Store Consumption (5600 for maintenance job
   * cards) / CR 1210 Raw Material Inventory at the issue's stock-ledger cost.
   */
  async backfillStoreIssueJournals(input: {
    manager: EntityManager;
    companyId: string;
    issueIds: string[];
    actorId?: string | null;
  }): Promise<Array<{ issueId: string; issueNumber: string; amount: number; journalNumber: string | null }>> {
    const issues: Array<any> = await input.manager.query(
      `SELECT mi.id, mi.issue_number, mi.issue_date::text AS issue_date, mi.division_id, mi.reference_document,
              mi.status, w.name AS warehouse_name, w.warehouse_code, d.name AS department_name,
              COALESCE((SELECT SUM(CASE WHEN sl.direction = 'IN' THEN COALESCE(sl.total_cost, 0) ELSE -COALESCE(sl.total_cost, 0) END)
                          FROM stock_ledger sl
                         WHERE sl.company_id = mi.company_id AND sl.reference_type = 'MATERIAL_ISSUE'
                           AND sl.reference_id = mi.id AND sl.transaction_type <> 'MATERIAL_RETURN_SCRAP'), 0) AS value
         FROM material_issues mi
         LEFT JOIN stores st ON st.id = mi.store_id
         LEFT JOIN warehouses w ON w.id = st.warehouse_id
         LEFT JOIN departments d ON d.id = COALESCE(mi.department_id, mi.issued_to_department_id)
        WHERE mi.company_id = $1 AND mi.id = ANY($2::uuid[])
        ORDER BY mi.issue_date, mi.issue_number`,
      [input.companyId, input.issueIds],
    );
    if (issues.length !== input.issueIds.length) {
      throw new Error(`Expected ${input.issueIds.length} store issues, found ${issues.length}`);
    }
    const out: Array<{ issueId: string; issueNumber: string; amount: number; journalNumber: string | null }> = [];
    for (const i of issues) {
      if (i.status !== 'POSTED') throw new Error(`${i.issue_number} is ${i.status}, not POSTED`);
      const memoParts = [
        i.warehouse_name ? `Warehouse: ${i.warehouse_code ? `${i.warehouse_code} ` : ''}${i.warehouse_name}` : null,
        i.department_name ? `Department: ${i.department_name}` : null,
      ].filter(Boolean);
      const offset = String(i.reference_document || '').startsWith('Job Card:') ? '5600' : '5210';
      const journal = await this.syncInventoryDocumentJournal({
        manager: input.manager,
        companyId: input.companyId,
        referenceType: 'STORE_ISSUE_NOTE',
        referenceId: i.id,
        documentNumber: i.issue_number,
        documentLabel: 'Store Issue Note',
        entryDate: new Date(`${String(i.issue_date).slice(0, 10)}T00:00:00`),
        targetInventoryChange: Number(i.value) || 0,
        offsetAccountCode: offset,
        divisionId: i.division_id ?? null,
        memo: memoParts.length ? memoParts.join(' | ') : null,
        reason: 'GL backfill',
        actorId: input.actorId ?? null,
      });
      out.push({
        issueId: i.id,
        issueNumber: i.issue_number,
        amount: Math.abs(Math.round(Number(i.value) * 100) / 100),
        journalNumber: journal?.journalNumber ?? null,
      });
    }
    return out;
  }

  /**
   * Purchase Invoice posted -> DR GRN Clearing (2010) or Purchases (5100) + DR Input GST (1160), CR AP (2000)
   */
  async postPurchaseInvoice(
    companyId: string,
    invoiceCode: string,
    invoiceId: string,
    amount: number,
    actorId?: string,
    manager?: EntityManager,
    opts?: {
      subtotal?: number;
      taxAmount?: number;
      hasGrnAccrual?: boolean;
      /**
       * Base-currency GRN Clearing (2010) value matched by this invoice (the
       * accrued value of the received quantity being billed). When given, only
       * this amount is debited to 2010 and the difference to the invoice net
       * is a purchase price variance routed to 5100 (debit if the invoice is
       * dearer, credit if cheaper). Overrides `hasGrnAccrual`.
       */
      grnClearingAmount?: number;
      divisionId?: string | null;
      supplierId?: string | null;
      entryDate?: Date;
    },
  ) {
    const total = Math.round(Number(amount || 0) * 10000) / 10000;
    const tax = Math.round(Number(opts?.taxAmount || 0) * 10000) / 10000;
    // Net = gross - tax, so header discounts never unbalance the journal.
    const netAmount = Math.round((tax > 0.005 ? total - tax : total) * 10000) / 10000;

    const lines: AutoPostingLine[] = [];
    if (opts?.grnClearingAmount !== undefined && opts?.grnClearingAmount !== null) {
      const clearing = Math.max(0, Math.round(Number(opts.grnClearingAmount || 0) * 10000) / 10000);
      const variance = Math.round((netAmount - clearing) * 10000) / 10000;
      if (clearing > 0.005) {
        lines.push({
          accountCode: '2010',
          debit: clearing,
          credit: 0,
          description: `GRN clearing matched - invoice ${invoiceCode}`,
        });
      }
      if (variance > 0.005) {
        lines.push({
          accountCode: '5100',
          debit: variance,
          credit: 0,
          description: clearing > 0.005
            ? `Purchase price variance - invoice ${invoiceCode}`
            : `Purchases (not received) - invoice ${invoiceCode}`,
        });
      } else if (variance < -0.005) {
        lines.push({
          accountCode: '5100',
          debit: 0,
          credit: -variance,
          description: `Purchase price variance (favourable) - invoice ${invoiceCode}`,
        });
      }
    } else {
      lines.push({
        accountCode: opts?.hasGrnAccrual ? '2010' : '5100',
        debit: netAmount,
        credit: 0,
        description: opts?.hasGrnAccrual
          ? `GRN clearing matched - invoice ${invoiceCode}`
          : `Purchases - invoice ${invoiceCode}`,
      });
    }
    if (tax > 0.005) {
      lines.push({
        accountCode: '1160',
        debit: tax,
        credit: 0,
        description: `Input Sales Tax / GST - invoice ${invoiceCode}`,
      });
    }
    lines.push({
      accountCode: '2000',
      debit: 0,
      credit: total,
      description: `AP - invoice ${invoiceCode}`,
    });

    return this.postAutoJournal({
      companyId,
      journalType: JournalType.PURCHASE_INVOICE,
      voucherType: 'JV',
      entryDate: opts?.entryDate || new Date(),
      description: `AP from purchase invoice ${invoiceCode}`,
      referenceType: 'PURCHASE_INVOICE',
      referenceId: invoiceId,
      divisionId: opts?.divisionId ?? null,
      partyType: opts?.supplierId ? 'SUPPLIER' : null,
      partyId: opts?.supplierId ?? null,
      actorId,
      manager,
      lines,
    });
  }

  /** Supplier payment -> DR AP (2000), CR Cash/Bank + optional CR WHT Payable (2160) */
  async postSupplierPayment(
    companyId: string,
    invoiceCode: string,
    invoiceId: string,
    amount: number,
    actorId?: string,
    manager?: EntityManager,
    opts?: {
      bankAccountId?: string | null;
      paymentMode?: string | null;
      whtAmount?: number;
      chequeNumber?: string | null;
      chequeDate?: Date | null;
      divisionId?: string | null;
      supplierId?: string | null;
      entryDate?: Date;
    },
  ) {
    const grossSettlement = Math.round(Number(amount || 0) * 10000) / 10000;
    const wht = Math.round(Math.max(0, Number(opts?.whtAmount || 0)) * 10000) / 10000;
    const netDisbursed = Math.round(Math.max(0, grossSettlement - wht) * 10000) / 10000;

    const mode = String(opts?.paymentMode || 'CASH').toUpperCase();
    const isCash = mode === 'CASH';
    const creditCode = isCash ? '1000' : '1011';
    const creditCodes = isCash ? ['1000'] : ['1011', '1010'];

    const lines: AutoPostingLine[] = [
      {
        accountCode: '2000',
        debit: grossSettlement,
        credit: 0,
        description: `AP reduction - invoice ${invoiceCode}`,
      },
      {
        accountId: opts?.bankAccountId || undefined,
        accountCode: creditCode,
        accountCodes: creditCodes,
        debit: 0,
        credit: netDisbursed,
        description: `${isCash ? 'Cash' : 'Bank'} paid - invoice ${invoiceCode}`,
      },
    ];
    if (wht > 0.005) {
      lines.push({
        accountCode: '2160',
        debit: 0,
        credit: wht,
        description: `Withholding Tax deducted - invoice ${invoiceCode}`,
      });
    }

    return this.postAutoJournal({
      companyId,
      journalType: JournalType.PAYMENT,
      voucherType: 'PV',
      entryDate: opts?.entryDate || new Date(),
      description: `Supplier payment against invoice ${invoiceCode}`,
      referenceType: 'PURCHASE_INVOICE',
      referenceId: invoiceId,
      divisionId: opts?.divisionId ?? null,
      partyType: opts?.supplierId ? 'SUPPLIER' : null,
      partyId: opts?.supplierId ?? null,
      paymentMode: opts?.paymentMode ?? null,
      chequeNumber: opts?.chequeNumber ?? null,
      chequeDate: opts?.chequeDate ?? null,
      bankAccountId: opts?.bankAccountId ?? null,
      actorId,
      manager,
      lines,
    });
  }

  /** Purchase return debit note -> DR AP (2000), CR Purchases (5100) */
  /**
   * Purchase return completed (goods sent back to the supplier).
   *  - DR 2000 Accounts Payable  : value of returned goods that were already
   *    invoiced (a supplier debit note - reduces the supplier balance);
   *  - DR 2010 GRN Clearing      : value of returned goods not yet invoiced
   *    (reverses the open GRN accrual instead of creating a false receivable);
   *  - CR 1210 Inventory (or 5100 Purchases when useInventoryAsset is false).
   * `amount` is the total in base currency; `grnClearingAmount` the 2010 part.
   */
  async postPurchaseReturnDebitNote(
    companyId: string,
    returnCode: string,
    returnId: string,
    amount: number,
    actorId?: string,
    manager?: EntityManager,
    opts?: {
      supplierId?: string | null;
      divisionId?: string | null;
      useInventoryAsset?: boolean;
      grnClearingAmount?: number;
      entryDate?: Date;
    },
  ) {
    const total = Math.round(Number(amount || 0) * 10000) / 10000;
    const clearing = Math.min(total, Math.max(0, Math.round(Number(opts?.grnClearingAmount || 0) * 10000) / 10000));
    const apAmount = Math.round((total - clearing) * 10000) / 10000;
    const lines: AutoPostingLine[] = [];
    if (apAmount > 0.005) {
      lines.push({ accountCode: '2000', debit: apAmount, credit: 0, description: `AP debit note - return ${returnCode}` });
    }
    if (clearing > 0.005) {
      lines.push({ accountCode: '2010', debit: clearing, credit: 0, description: `GRN clearing reversed (not yet invoiced) - return ${returnCode}` });
    }
    lines.push({
      accountCode: opts?.useInventoryAsset ? '1210' : '5100',
      debit: 0,
      credit: total,
      description: `Purchase return - inventory reduction - ${returnCode}`,
    });
    return this.postAutoJournal({
      companyId,
      journalType: JournalType.PURCHASE_INVOICE,
      voucherType: 'JV',
      entryDate: opts?.entryDate || new Date(),
      description: `Debit note from purchase return ${returnCode}`,
      referenceType: 'PURCHASE_RETURN',
      referenceId: returnId,
      divisionId: opts?.divisionId ?? null,
      partyType: opts?.supplierId ? 'SUPPLIER' : null,
      partyId: opts?.supplierId ?? null,
      actorId,
      manager,
      lines,
    });
  }

}
