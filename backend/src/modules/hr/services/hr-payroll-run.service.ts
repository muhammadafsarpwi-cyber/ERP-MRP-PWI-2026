import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { HrPayrollLine, HrPayrollRun, PayrollAdvanceItem, PayrollAllowanceItem } from '../entities/hr-payroll-run.entities';
import { HrAdvance } from '../entities/hr-advance.entity';
import { HrAdvanceHistory } from '../entities/hr-advance-history.entity';
import { HrPayrollService } from './hr-payroll.service';
import { FinanceAutoPostingService, EMPLOYEE_ADVANCES_ACCOUNT_CODE } from '../../finance/services/finance-auto-posting.service';
import { JournalStatus, JournalType } from '../../finance/entities/finance-journal.entity';
import { DivisionAccess, isUnrestricted, toDivisionList } from '../../../common/division-scope.util';
import { round2, toNumberOrNull } from '../hr-payroll-rules';
import { CreatePayrollRunDto, UpdatePayrollLineDto } from '../dto/hr-payroll-run.dto';

/** GL mapping for a posted payroll (fallback codes in brackets). */
export const PAYROLL_ACCOUNTS = {
  salaries: ['5300'],
  overtime: ['5310', '5300'],
  allowances: ['5320', '5300'],
  advances: [EMPLOYEE_ADVANCES_ACCOUNT_CODE],
  otherDeductions: ['2110'],
  payable: ['2120'],
} as const;

const NIL_DIVISION = '00000000-0000-0000-0000-000000000000';
const OPEN_ADVANCE = ['DISBURSED', 'PARTIALLY_RECOVERED'];

interface ManualInputs { paidDays?: number; units?: number; otherEarnings?: number; otherDeductions?: number; remarks?: string | null }

/**
 * Payroll engine (Phase 3).
 *
 *  DRAFT    – lines are calculated from employee pay, allowances, approved
 *             overtime and open advance / loan installments; paid days,
 *             units, other earnings / deductions are editable.
 *  APPROVED – frozen. Can be reopened to DRAFT before posting.
 *  POSTED   – one balanced GL journal + advance recoveries, in one
 *             transaction. Final.
 *
 * Net pay can never be negative: advance installments are capped at the
 * pay left after other deductions, and other deductions above gross pay are
 * rejected. A month can be run only once per division (DB unique index), and
 * an employee can be paid only once per month across all runs.
 */
@Injectable()
export class HrPayrollRunService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly payrollService: HrPayrollService,
    private readonly financePostingService: FinanceAutoPostingService,
  ) {}

  // ── scope ───────────────────────────────────────────────────────────────────

  /** Employees with no division sit in the "unassigned" run, visible only to all-division users. */
  private assertDivisionAccess(access: DivisionAccess | undefined, divisionId: string | null) {
    if (isUnrestricted(access)) return;
    if (!divisionId) throw new ForbiddenException('Only users with access to all divisions can manage the unassigned payroll');
    if (!toDivisionList(access).includes(divisionId)) {
      throw new ForbiddenException('This division is outside your access');
    }
  }

  private async loadRun(manager: EntityManager, companyId: string, id: string, lock = false) {
    const run = await manager.findOne(HrPayrollRun, {
      where: { id, companyId, isActive: true },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!run) throw new NotFoundException('Payroll run not found');
    return run;
  }

  // ── read ────────────────────────────────────────────────────────────────────

  async listRunDivisions(companyId: string, access: DivisionAccess | undefined) {
    return this.dataSource.query(
      `SELECT id, name FROM public.divisions
        WHERE company_id = $1 AND is_active AND status = 'ACTIVE'
          AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
        ORDER BY name`,
      [companyId, isUnrestricted(access) ? null : toDivisionList(access)],
    );
  }

  async listRuns(companyId: string, access: DivisionAccess | undefined, q: { year?: number; status?: string; divisionId?: string }) {
    const params: unknown[] = [companyId];
    let where = 'r.company_id = $1 AND r.is_active';
    if (q.year) { params.push(q.year); where += ` AND r.year = $${params.length}`; }
    if (q.status) { params.push(q.status); where += ` AND r.status = $${params.length}`; }
    if (q.divisionId) { params.push(q.divisionId); where += ` AND r.division_id = $${params.length}`; }
    if (!isUnrestricted(access)) {
      params.push(toDivisionList(access));
      where += ` AND r.division_id = ANY($${params.length}::uuid[])`;
    }
    const rows = await this.dataSource.query(
      `SELECT r.*, dv.name AS division_name, cu.display_name AS created_by_name,
              au.display_name AS approved_by_name, pu.display_name AS posted_by_name, j.journal_number
         FROM public.payroll_runs r
         LEFT JOIN public.divisions dv ON dv.id = r.division_id
         LEFT JOIN public.erp_users cu ON cu.id = r.created_by
         LEFT JOIN public.erp_users au ON au.id = r.approved_by
         LEFT JOIN public.erp_users pu ON pu.id = r.posted_by
         LEFT JOIN public.finance_journals j ON j.id = r.journal_id
        WHERE ${where}
        ORDER BY r.year DESC, r.month DESC, dv.name NULLS LAST`,
      params,
    );
    return rows.map(mapRunRow);
  }

  async getRun(companyId: string, access: DivisionAccess | undefined, id: string, includeBankAccount = false) {
    const runs = await this.dataSource.query(
      `SELECT r.*, dv.name AS division_name, cu.display_name AS created_by_name,
              au.display_name AS approved_by_name, pu.display_name AS posted_by_name, j.journal_number
         FROM public.payroll_runs r
         LEFT JOIN public.divisions dv ON dv.id = r.division_id
         LEFT JOIN public.erp_users cu ON cu.id = r.created_by
         LEFT JOIN public.erp_users au ON au.id = r.approved_by
         LEFT JOIN public.erp_users pu ON pu.id = r.posted_by
         LEFT JOIN public.finance_journals j ON j.id = r.journal_id
        WHERE r.id = $1 AND r.company_id = $2 AND r.is_active`,
      [id, companyId],
    );
    if (!runs.length) throw new NotFoundException('Payroll run not found');
    const run = mapRunRow(runs[0]);
    this.assertDivisionAccess(access, run.divisionId);
    const lines = await this.dataSource.getRepository(HrPayrollLine).find({
      where: { runId: id, companyId, isActive: true },
      order: { employeeCode: 'ASC' },
    });
    return { ...run, lines: lines.map((line) => mapLine(line, includeBankAccount)) };
  }

  /**
   * Read-only period / division totals for Product Costing reconciliation:
   * salaries (basic + other earnings), overtime and allowances in PKR.
   * POSTED runs only unless `includeApproved` is set.
   */
  async costingSummary(
    companyId: string,
    access: DivisionAccess | undefined,
    q: { from?: string; to?: string; divisionId?: string; includeApproved?: boolean },
  ) {
    const parse = (v: string | undefined, fallback: string) => {
      const s = v || fallback;
      if (!/^\d{4}-\d{2}$/.test(s)) throw new BadRequestException('Periods must be in YYYY-MM format');
      return Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7)) - 1;
    };
    const now = new Date();
    const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const from = parse(q.from, `${now.getFullYear()}-01`);
    const to = parse(q.to, thisMonth);
    if (from > to) throw new BadRequestException('From period must not be after to period');

    const params: unknown[] = [companyId, from, to, q.includeApproved ? ['POSTED', 'APPROVED'] : ['POSTED']];
    let where = `r.company_id = $1 AND r.is_active AND (r.year * 12 + r.month - 1) BETWEEN $2 AND $3 AND r.status = ANY($4)`;
    if (q.divisionId) { params.push(q.divisionId); where += ` AND r.division_id = $${params.length}`; }
    if (!isUnrestricted(access)) {
      params.push(toDivisionList(access));
      where += ` AND r.division_id = ANY($${params.length}::uuid[])`;
    }
    const rows = await this.dataSource.query(
      `SELECT r.year, r.month, r.division_id, dv.name AS division_name, r.status, r.run_no,
              (r.total_basic + r.total_other_earnings) AS salaries, r.total_overtime AS overtime,
              r.total_allowances AS allowances, r.total_gross AS gross, r.employee_count
         FROM public.payroll_runs r
         LEFT JOIN public.divisions dv ON dv.id = r.division_id
        WHERE ${where}
        ORDER BY r.year, r.month, dv.name NULLS LAST`,
      params,
    );
    const items = rows.map((r: any) => ({
      period: `${r.year}-${String(r.month).padStart(2, '0')}`,
      divisionId: r.division_id ?? null,
      divisionName: r.division_name ?? 'Unassigned',
      runNo: r.run_no,
      status: r.status,
      employeeCount: Number(r.employee_count) || 0,
      salaries: round2(r.salaries),
      overtime: round2(r.overtime),
      allowances: round2(r.allowances),
      total: round2(r.gross),
    }));
    const sum = (k: 'salaries' | 'overtime' | 'allowances' | 'total') => round2(items.reduce((s: number, i: any) => s + i[k], 0));
    return {
      currency: 'PKR',
      basis: q.includeApproved ? 'POSTED_AND_APPROVED' : 'POSTED',
      items,
      totals: { salaries: sum('salaries'), overtime: sum('overtime'), allowances: sum('allowances'), total: sum('total') },
    };
  }

  // ── create / recalculate / delete ───────────────────────────────────────────

  async createRun(companyId: string, access: DivisionAccess | undefined, dto: CreatePayrollRunDto, actorId: string | null) {
    const divisionId = dto.divisionId || null;
    this.assertDivisionAccess(access, divisionId);
    if (divisionId) {
      const [div] = await this.dataSource.query(`SELECT id FROM public.divisions WHERE id = $1 AND company_id = $2 AND is_active AND status = 'ACTIVE'`, [divisionId, companyId]);
      if (!div) throw new BadRequestException('Division not found in the current company');
    }
    const now = new Date();
    if (dto.year * 12 + dto.month > now.getFullYear() * 12 + now.getMonth() + 1) {
      throw new BadRequestException('Payroll cannot be run for a future month');
    }
    const { start, end } = periodOf(dto.year, dto.month);

    try {
      const runId = await this.dataSource.transaction(async (manager) => {
        const existing = await manager.query(
          `SELECT run_no, status FROM public.payroll_runs
            WHERE company_id = $1 AND COALESCE(division_id, $2::uuid) = COALESCE($3::uuid, $2::uuid) AND year = $4 AND month = $5`,
          [companyId, NIL_DIVISION, divisionId, dto.year, dto.month],
        );
        if (existing.length) {
          throw new ConflictException(`Payroll for this division and month already exists (${existing[0].run_no}, ${existing[0].status})`);
        }
        const runNo = `PR-${dto.year}${String(dto.month).padStart(2, '0')}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
        const run = await manager.save(HrPayrollRun, manager.create(HrPayrollRun, {
          companyId, divisionId, runNo, year: dto.year, month: dto.month,
          periodStart: start, periodEnd: end, status: 'DRAFT', currency: 'PKR',
          remarks: dto.remarks ?? null, createdBy: actorId, updatedBy: actorId,
        }));
        await this.calculateLines(manager, run, new Map(), actorId);
        return run.id;
      });
      return this.getRun(companyId, access, runId);
    } catch (err: any) {
      if (err?.code === '23505') {
        throw new ConflictException('Payroll for this division and month already exists, or an employee is already paid in another run this month');
      }
      throw err;
    }
  }

  /** Re-pull pay data into a DRAFT run, keeping manual inputs for employees still in it. */
  async recalculate(companyId: string, access: DivisionAccess | undefined, id: string, actorId: string | null) {
    await this.dataSource.transaction(async (manager) => {
      const run = await this.loadRun(manager, companyId, id, true);
      this.assertDivisionAccess(access, run.divisionId);
      if (run.status !== 'DRAFT') throw new BadRequestException('Only a draft payroll can be recalculated');
      const old = await manager.find(HrPayrollLine, { where: { runId: run.id } });
      const manual = new Map<string, ManualInputs>(old.map((l) => [l.employeeId, {
        paidDays: Number(l.paidDays), units: Number(l.units),
        otherEarnings: Number(l.otherEarnings), otherDeductions: Number(l.otherDeductions), remarks: l.remarks,
      }]));
      await manager.delete(HrPayrollLine, { runId: run.id });
      await this.calculateLines(manager, run, manual, actorId);
    });
    return this.getRun(companyId, access, id);
  }

  async deleteRun(companyId: string, access: DivisionAccess | undefined, id: string) {
    await this.dataSource.transaction(async (manager) => {
      const run = await this.loadRun(manager, companyId, id, true);
      this.assertDivisionAccess(access, run.divisionId);
      if (run.status !== 'DRAFT') throw new BadRequestException('Only a draft payroll can be deleted');
      await manager.delete(HrPayrollLine, { runId: run.id });
      await manager.delete(HrPayrollRun, { id: run.id });
    });
    return { id, deleted: true };
  }

  // ── line edits (DRAFT only) ─────────────────────────────────────────────────

  async updateLine(companyId: string, access: DivisionAccess | undefined, runId: string, lineId: string, dto: UpdatePayrollLineDto, actorId: string | null) {
    await this.dataSource.transaction(async (manager) => {
      const run = await this.loadRun(manager, companyId, runId, true);
      this.assertDivisionAccess(access, run.divisionId);
      if (run.status !== 'DRAFT') throw new BadRequestException('Lines are locked once the payroll is approved');
      const line = await manager.findOne(HrPayrollLine, { where: { id: lineId, runId, companyId, isActive: true } });
      if (!line) throw new NotFoundException('Payroll line not found');

      if (dto.paidDays !== undefined) {
        if (line.payType === 'PIECE_RATE') throw new BadRequestException('Paid days do not apply to piece-rate pay');
        const max = line.payType === 'MONTHLY' ? Number(line.workingDays) : daysInMonth(run.year, run.month);
        if (dto.paidDays > max) throw new BadRequestException(`Paid days cannot exceed ${max}`);
        line.paidDays = round2(dto.paidDays);
      }
      if (dto.units !== undefined) {
        if (line.payType !== 'PIECE_RATE') throw new BadRequestException('Units apply only to piece-rate pay');
        line.units = round2(dto.units);
      }
      if (dto.otherEarnings !== undefined) line.otherEarnings = round2(dto.otherEarnings);
      if (dto.otherDeductions !== undefined) line.otherDeductions = round2(dto.otherDeductions);
      if (dto.remarks !== undefined) line.remarks = dto.remarks || null;

      recomputeLine(line);
      line.updatedBy = actorId;
      await manager.save(HrPayrollLine, line);
      await this.refreshTotals(manager, run, actorId);
    });
    return this.getRun(companyId, access, runId);
  }

  // ── approve / reopen / post ─────────────────────────────────────────────────

  async approve(companyId: string, access: DivisionAccess | undefined, id: string, actorId: string) {
    await this.dataSource.transaction(async (manager) => {
      const run = await this.loadRun(manager, companyId, id, true);
      this.assertDivisionAccess(access, run.divisionId);
      if (run.status !== 'DRAFT') throw new BadRequestException('Only a draft payroll can be approved');
      if (run.createdBy && run.createdBy === actorId) {
        throw new ForbiddenException('You cannot approve a payroll you prepared. Another approver must approve it.');
      }
      if (!run.employeeCount) throw new BadRequestException('A payroll with no employees cannot be approved');
      run.status = 'APPROVED';
      run.approvedBy = actorId;
      run.approvedAt = new Date();
      run.updatedBy = actorId;
      await manager.save(HrPayrollRun, run);
    });
    return this.getRun(companyId, access, id);
  }

  async reopen(companyId: string, access: DivisionAccess | undefined, id: string, actorId: string) {
    await this.dataSource.transaction(async (manager) => {
      const run = await this.loadRun(manager, companyId, id, true);
      this.assertDivisionAccess(access, run.divisionId);
      if (run.status !== 'APPROVED') throw new BadRequestException('Only an approved, unposted payroll can be returned to draft');
      run.status = 'DRAFT';
      run.approvedBy = null;
      run.approvedAt = null;
      run.updatedBy = actorId;
      await manager.save(HrPayrollRun, run);
    });
    return this.getRun(companyId, access, id);
  }

  /**
   * APPROVED -> POSTED in one transaction:
   *  - recovers each advance installment (balances re-checked under lock),
   *  - posts one balanced journal:
   *      DR 5300 salaries (basic + other earnings), DR 5310 overtime, DR 5320 allowances
   *      CR 1180 employee advances, CR 2110 deductions payable, CR 2120 salaries payable (net)
   */
  async post(companyId: string, access: DivisionAccess | undefined, id: string, actorId: string) {
    await this.dataSource.transaction(async (manager) => {
      const run = await this.loadRun(manager, companyId, id, true);
      this.assertDivisionAccess(access, run.divisionId);
      if (run.status !== 'APPROVED') throw new BadRequestException('Only an approved payroll can be posted');
      const lines = await manager.find(HrPayrollLine, { where: { runId: run.id, companyId, isActive: true } });
      if (!lines.length) throw new BadRequestException('A payroll with no employees cannot be posted');

      // Validate each approved recovery against the current loan under a row lock.
      const recoveries = lines.flatMap((line) => {
        const items = (line.advanceBreakdown ?? []).filter((item) => item.amount > 0);
        if (round2(items.reduce((sum, item) => sum + item.amount, 0)) !== round2(line.advanceDeductions)) {
          throw new ConflictException('Advance deductions do not match the approved payroll. Return it to draft and recalculate.');
        }
        return items.map((item) => ({ ...item, employeeId: line.employeeId }));
      }).sort((a, b) => a.advanceId.localeCompare(b.advanceId));

      if (new Set(recoveries.map(({ advanceId }) => advanceId)).size !== recoveries.length) {
        throw new ConflictException('An advance appears more than once in this payroll. Return it to draft and recalculate.');
      }
      for (const { advanceId, amount, refNo, employeeId, installment } of recoveries) {
        const adv = await manager.findOne(HrAdvance, {
          where: { id: advanceId, companyId, employeeId, isActive: true },
          lock: { mode: 'pessimistic_write' },
        });
        if (!adv || !OPEN_ADVANCE.includes(adv.status) || adv.deductionStatus !== 'ACTIVE') {
          throw new ConflictException(`Advance ${refNo} is closed or paused. Return the payroll to draft and recalculate.`);
        }
        const outstanding = round2(Number(adv.disbursedAmount) - Number(adv.recoveredAmount));
        const currentInstallment = toNumberOrNull(adv.installmentAmount);
        if (adv.currency !== 'PKR' || currentInstallment !== installment || amount > Math.min(outstanding, currentInstallment ?? outstanding)) {
          throw new ConflictException(`Advance ${refNo} terms or balance changed. Return the payroll to draft and recalculate.`);
        }
        const fromStatus = adv.status;
        adv.recoveredAmount = round2(Number(adv.recoveredAmount) + amount);
        adv.status = Number(adv.recoveredAmount) >= Number(adv.disbursedAmount) - 0.005 ? 'RECOVERED' : 'PARTIALLY_RECOVERED';
        adv.recoveredBy = actorId;
        adv.recoveredAt = new Date();
        adv.updatedBy = actorId;
        await manager.save(HrAdvance, adv);
        await manager.save(HrAdvanceHistory, manager.create(HrAdvanceHistory, {
          companyId, advanceId: adv.id, eventType: 'PAYROLL_RECOVERY', fromStatus, toStatus: adv.status,
          amount, requestedAmount: adv.requestedAmount, approvedAmount: adv.approvedAmount,
          disbursedAmount: adv.disbursedAmount, recoveredAmount: adv.recoveredAmount,
          remarks: `Deducted in payroll ${run.runNo}`, changedFields: ['recovered_amount', 'status'], createdBy: actorId,
        }));
      }

      // 2. One balanced journal.
      const sum = (f: (l: HrPayrollLine) => unknown) => round2(lines.reduce((s, l) => s + Number(f(l) || 0), 0));
      const salaries = sum((l) => Number(l.basicPay) + Number(l.otherEarnings));
      const overtime = sum((l) => l.overtimeAmount);
      const allowances = sum((l) => l.allowancesTotal);
      const advances = sum((l) => l.advanceDeductions);
      const other = sum((l) => l.otherDeductions);
      const net = sum((l) => l.netPay);
      if (Math.abs(round2(salaries + overtime + allowances) - round2(advances + other + net)) > 0.005) {
        throw new BadRequestException('Payroll totals do not balance. Return the payroll to draft and recalculate.');
      }
      const period = `${run.year}-${String(run.month).padStart(2, '0')}`;
      const line = (codes: readonly string[], debit: number, credit: number, description: string) => ({
        accountCode: codes[0], accountCodes: [...codes], debit, credit, description, divisionId: run.divisionId,
      });
      const jLines = [
        salaries > 0 && line(PAYROLL_ACCOUNTS.salaries, salaries, 0, `Salaries & wages ${period}`),
        overtime > 0 && line(PAYROLL_ACCOUNTS.overtime, overtime, 0, `Overtime ${period}`),
        allowances > 0 && line(PAYROLL_ACCOUNTS.allowances, allowances, 0, `Allowances ${period}`),
        advances > 0 && line(PAYROLL_ACCOUNTS.advances, 0, advances, `Advance / loan recoveries ${period}`),
        other > 0 && line(PAYROLL_ACCOUNTS.otherDeductions, 0, other, `Other payroll deductions ${period}`),
        net > 0 && line(PAYROLL_ACCOUNTS.payable, 0, net, `Net salaries payable ${period}`),
      ].filter(Boolean) as Array<ReturnType<typeof line>>;
      if (!jLines.length) throw new BadRequestException('This payroll has no amounts to post');

      const journal = await this.financePostingService.postAutoJournal({
        companyId,
        journalType: JournalType.GENERAL,
        voucherType: 'JV',
        entryDate: new Date(`${run.periodEnd}T12:00:00`),
        description: `Payroll ${run.runNo} (${period})`,
        referenceType: 'PAYROLL_RUN',
        referenceId: run.id,
        divisionId: run.divisionId,
        lines: jLines,
        actorId: actorId ?? undefined,
        manager,
      });

      if (!journal?.id || journal.status !== JournalStatus.POSTED
          || round2(journal.totalDebit) !== round2(salaries + overtime + allowances)
          || round2(journal.totalCredit) !== round2(advances + other + net)) {
        throw new ConflictException('The posted journal does not match the approved payroll.');
      }
      run.status = 'POSTED';
      run.postedBy = actorId;
      run.postedAt = new Date();
      run.journalId = journal.id;
      run.updatedBy = actorId;
      await manager.save(HrPayrollRun, run);
    });
    return this.getRun(companyId, access, id);
  }

  // ── calculation ─────────────────────────────────────────────────────────────

  private async calculateLines(manager: EntityManager, run: HrPayrollRun, manual: Map<string, ManualInputs>, actorId: string | null) {
    const rules = await this.payrollService.getRules(run.companyId);
    const { start, end } = periodOf(run.year, run.month);
    const monthDays = daysInMonth(run.year, run.month);

    const employees: any[] = await manager.query(
      `SELECT e.id, e.employee_code, e.first_name, e.last_name, e.pay_type, e.base_rate, e.monthly_salary,
              e.join_date::text AS join_date, e.termination_date::text AS termination_date, e.currency,
              e.bank_name, e.bank_account_no, d.name AS department_name,
              COALESCE(des.designation_name, e.job_title) AS designation_name
         FROM public.hr_employees e
         LEFT JOIN public.departments d ON d.id = e.department_id AND d.company_id = e.company_id
         LEFT JOIN public.hr_designations des ON des.id = e.designation_id
        WHERE e.company_id = $1 AND e.is_active
          AND (e.status = 'ACTIVE' OR e.termination_date BETWEEN $4::date AND $3::date)
          -- Division run: that division; unassigned run (nil id): no department / division.
          AND COALESCE(d.division_id, $2::uuid) = $2::uuid
          AND (e.join_date IS NULL OR e.join_date <= $3::date)
          AND (e.termination_date IS NULL OR e.termination_date >= $4::date)
          AND NOT EXISTS (
            SELECT 1 FROM public.payroll_lines pl
             WHERE pl.company_id = e.company_id AND pl.employee_id = e.id
               AND pl.year = $5 AND pl.month = $6 AND pl.run_id <> $7
          )
        ORDER BY e.employee_code`,
      [run.companyId, run.divisionId ?? NIL_DIVISION, end, start, run.year, run.month, run.id],
    );
    const nonPkrEmployees = employees.filter((employee) => (employee.currency || 'PKR').toUpperCase() !== 'PKR');
    if (nonPkrEmployees.length) {
      throw new BadRequestException(`Set compensation in PKR before calculating payroll for ${nonPkrEmployees.map((employee) => employee.employee_code).join(', ')}.`);
    }
    const ids = employees.map((e) => e.id);

    const [allowanceRows, overtimeRows, attendanceRows, advanceRows] = ids.length ? await Promise.all([
      manager.query(
        `SELECT ea.employee_id, ea.allowance_type_id, t.name, ea.amount
           FROM public.hr_employee_allowances ea JOIN public.hr_allowance_types t ON t.id = ea.allowance_type_id AND t.company_id = ea.company_id
          WHERE ea.company_id = $1 AND ea.is_active AND t.is_active AND t.status = 'ACTIVE' AND ea.employee_id = ANY($2::uuid[])
            AND (ea.effective_from IS NULL OR ea.effective_from <= $3::date)
          ORDER BY t.name`,
        [run.companyId, ids, end],
      ),
      manager.query(
        `SELECT employee_id, COALESCE(SUM(approved_hours), 0) AS hours, COALESCE(SUM(approved_amount), 0) AS amount,
                COUNT(*) FILTER (WHERE approved_amount IS NULL) AS unpriced,
                COUNT(*) FILTER (WHERE COALESCE(currency, 'PKR') <> 'PKR') AS non_pkr
           FROM public.hr_overtime
          WHERE company_id = $1 AND is_active AND status = 'APPROVED' AND employee_id = ANY($2::uuid[])
            AND overtime_date BETWEEN $3::date AND $4::date
          GROUP BY employee_id`,
        [run.companyId, ids, start, end],
      ),
      manager.query(
        `SELECT daily.employee_id, SUM(daily.paid_day) AS days
           FROM (
             SELECT a.employee_id, a.attendance_date,
                    MAX(CASE WHEN a.status IN ('PRESENT', 'LATE') THEN 1 WHEN a.status = 'HALF_DAY' THEN 0.5 ELSE 0 END) AS paid_day
               FROM public.hr_attendance a
               JOIN public.hr_employees e ON e.id = a.employee_id AND e.company_id = a.company_id
              WHERE a.company_id = $1 AND a.is_active AND a.employee_id = ANY($2::uuid[])
                AND a.attendance_date BETWEEN $3::date AND $4::date
                AND (e.join_date IS NULL OR a.attendance_date >= e.join_date)
                AND (e.termination_date IS NULL OR a.attendance_date <= e.termination_date)
              GROUP BY a.employee_id, a.attendance_date
           ) daily
          GROUP BY daily.employee_id`,
        [run.companyId, ids, start, end],
      ),
      manager.query(
        `SELECT id, employee_id, ref_no, advance_type, installment_amount, currency,
                (disbursed_amount - recovered_amount) AS outstanding
           FROM public.hr_advances
          WHERE company_id = $1 AND is_active AND status = ANY($3) AND deduction_status = 'ACTIVE'
            AND employee_id = ANY($2::uuid[]) AND disbursed_amount - recovered_amount > 0
            AND (disbursed_at IS NULL OR disbursed_at < ($4::date + 1))
          ORDER BY request_date, created_at, id`,
        [run.companyId, ids, OPEN_ADVANCE, end],
      ),
    ]) : [[], [], [], []];

    const group = <T extends { employee_id: string }>(rows: T[]) => {
      const m = new Map<string, T[]>();
      rows.forEach((r) => m.set(r.employee_id, [...(m.get(r.employee_id) ?? []), r]));
      return m;
    };
    const allowancesBy = group(allowanceRows);
    const advancesBy = group(advanceRows);
    const otBy = new Map<string, any>(overtimeRows.map((r: any) => [r.employee_id, r]));
    const daysBy = new Map<string, number>(attendanceRows.map((r: any) => [r.employee_id, Number(r.days) || 0]));

    const lines: HrPayrollLine[] = [];
    for (const e of employees) {
      const prior = manual.get(e.id) ?? {};
      const payType = (e.pay_type || 'MONTHLY') as string;
      const rate = toNumberOrNull(e.base_rate) ?? (payType === 'MONTHLY' ? toNumberOrNull(e.monthly_salary) : null);
      const notes: string[] = [];
      if (rate === null || rate <= 0) notes.push('No base rate set');

      // Days employed in the month (joiners / leavers are pro-rated).
      const fromDay = e.join_date && e.join_date > start ? Number(e.join_date.slice(8, 10)) : 1;
      const toDay = e.termination_date && e.termination_date < end ? Number(e.termination_date.slice(8, 10)) : monthDays;
      const employedDays = Math.max(0, toDay - fromDay + 1);
      if (employedDays < monthDays) notes.push(`Employed ${employedDays} of ${monthDays} days`);

      const workingDays = payType === 'MONTHLY' ? rules.monthlyWorkingDays : monthDays;
      let paidDays = 0;
      if (payType === 'MONTHLY') {
        paidDays = prior.paidDays ?? round2(rules.monthlyWorkingDays * employedDays / monthDays);
      } else if (payType === 'DAILY') {
        paidDays = prior.paidDays ?? round2(daysBy.get(e.id) ?? 0);
        if (prior.paidDays === undefined && !daysBy.has(e.id)) notes.push('No attendance found; enter paid days');
      }
      const units = payType === 'PIECE_RATE' ? (prior.units ?? 0) : 0;
      if (payType === 'PIECE_RATE' && !units) notes.push('Enter units produced');

      const ot = otBy.get(e.id);
      if (Number(ot?.non_pkr) > 0 || (advancesBy.get(e.id) ?? []).some((advance: any) => advance.currency !== 'PKR')) {
        throw new BadRequestException(`Overtime and advance recoveries must be in PKR for ${e.employee_code}.`);
      }
      if (ot && Number(ot.unpriced) > 0) notes.push(`${ot.unpriced} approved overtime request(s) have no amount`);

      const outstandingAdvances: PayrollAdvanceItem[] = (advancesBy.get(e.id) ?? []).map((a: any) => {
        const outstanding = round2(a.outstanding);
        const installment = toNumberOrNull(a.installment_amount);
        return { advanceId: a.id, refNo: a.ref_no, advanceType: a.advance_type, outstanding, installment, amount: 0 };
      });

      const line = manager.create(HrPayrollLine, {
        runId: run.id, companyId: run.companyId, employeeId: e.id, year: run.year, month: run.month,
        employeeCode: e.employee_code,
        employeeName: `${e.first_name} ${e.last_name ?? ''}`.trim(),
        departmentName: e.department_name ?? null,
        designationName: e.designation_name ?? null,
        payType,
        baseRate: round2(rate ?? 0),
        workingDays,
        paidDays,
        units,
        allowances: (allowancesBy.get(e.id) ?? []).map((a: any): PayrollAllowanceItem => ({
          allowanceTypeId: a.allowance_type_id, name: a.name, amount: round2(a.amount),
        })),
        overtimeHours: round2(ot?.hours ?? 0),
        overtimeAmount: round2(ot?.amount ?? 0),
        otherEarnings: round2(prior.otherEarnings ?? 0),
        otherDeductions: round2(prior.otherDeductions ?? 0),
        advanceBreakdown: outstandingAdvances,
        bankName: e.bank_name ?? null,
        bankAccountNo: e.bank_account_no ?? null,
        notes,
        remarks: prior.remarks ?? null,
        createdBy: actorId,
        updatedBy: actorId,
      });
      recomputeLine(line);
      lines.push(line);
    }
    if (lines.length) await manager.save(HrPayrollLine, lines);
    run.calculatedAt = new Date();
    await this.refreshTotals(manager, run, actorId);
  }

  private async refreshTotals(manager: EntityManager, run: HrPayrollRun, actorId: string | null) {
    const [t] = await manager.query(
      `SELECT COUNT(*)::int AS n,
              COALESCE(SUM(basic_pay), 0) AS basic, COALESCE(SUM(allowances_total), 0) AS allowances,
              COALESCE(SUM(overtime_amount), 0) AS overtime, COALESCE(SUM(other_earnings), 0) AS other_earnings,
              COALESCE(SUM(gross_pay), 0) AS gross, COALESCE(SUM(advance_deductions), 0) AS advances,
              COALESCE(SUM(other_deductions), 0) AS other_deductions, COALESCE(SUM(net_pay), 0) AS net
         FROM public.payroll_lines WHERE run_id = $1 AND is_active`,
      [run.id],
    );
    Object.assign(run, {
      employeeCount: Number(t.n) || 0,
      totalBasic: round2(t.basic),
      totalAllowances: round2(t.allowances),
      totalOvertime: round2(t.overtime),
      totalOtherEarnings: round2(t.other_earnings),
      totalGross: round2(t.gross),
      totalAdvanceDeductions: round2(t.advances),
      totalOtherDeductions: round2(t.other_deductions),
      totalNet: round2(t.net),
      updatedBy: actorId,
    });
    await manager.save(HrPayrollRun, run);
  }
}

// ── pure helpers ─────────────────────────────────────────────────────────────

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function periodOf(year: number, month: number) {
  const mm = String(month).padStart(2, '0');
  return { start: `${year}-${mm}-01`, end: `${year}-${mm}-${String(daysInMonth(year, month)).padStart(2, '0')}` };
}

/**
 * Recomputes a line's money from its inputs. Advance installments are
 * allocated oldest first and capped so net pay never goes below zero.
 */
function recomputeLine(line: HrPayrollLine) {
  const rate = Number(line.baseRate) || 0;
  const working = Number(line.workingDays) || 0;
  const paid = Number(line.paidDays) || 0;
  let ratio = 1;
  let basic = 0;
  if (line.payType === 'MONTHLY') {
    ratio = working > 0 ? Math.min(paid, working) / working : 0;
    basic = round2(rate * ratio);
  } else if (line.payType === 'DAILY') {
    basic = round2(rate * paid);
  } else {
    basic = round2(rate * (Number(line.units) || 0));
  }
  // Salaried allowances follow the same paid-day ratio; others are paid in full.
  const allowances = (line.allowances ?? []).map((a) => ({ ...a }));
  const allowancesTotal = round2(allowances.reduce((s, a) => s + a.amount, 0) * (line.payType === 'MONTHLY' ? ratio : 1));
  const gross = round2(basic + allowancesTotal + (Number(line.overtimeAmount) || 0) + (Number(line.otherEarnings) || 0));

  const other = round2(Number(line.otherDeductions) || 0);
  if (other - gross > 0.005) {
    throw new BadRequestException(`Other deductions for ${line.employeeCode} cannot exceed gross pay (${gross.toFixed(2)})`);
  }
  let available = round2(gross - other);
  const notes = (line.notes ?? []).filter((n) => !n.startsWith('Advance deduction capped'));
  const breakdown = (line.advanceBreakdown ?? []).map((a) => {
    const planned = round2(Math.min(a.installment ?? a.outstanding, a.outstanding));
    const amount = round2(Math.max(0, Math.min(planned, available)));
    available = round2(available - amount);
    if (amount < planned) notes.push(`Advance deduction capped for ${a.refNo} (${amount.toFixed(2)} of ${planned.toFixed(2)})`);
    return { ...a, amount };
  });
  const advances = round2(breakdown.reduce((s, a) => s + a.amount, 0));

  line.basicPay = basic;
  line.allowancesTotal = allowancesTotal;
  line.grossPay = gross;
  line.advanceBreakdown = breakdown;
  line.advanceDeductions = advances;
  line.totalDeductions = round2(advances + other);
  line.netPay = round2(gross - advances - other);
  line.notes = notes;
}

function mapRunRow(r: any) {
  return {
    id: r.id,
    runNo: r.run_no,
    divisionId: (r.division_id as string | null) ?? null,
    divisionName: (r.division_name as string | null) ?? 'Unassigned',
    year: Number(r.year),
    month: Number(r.month),
    period: `${r.year}-${String(r.month).padStart(2, '0')}`,
    periodStart: String(r.period_start).slice(0, 10),
    periodEnd: String(r.period_end).slice(0, 10),
    status: r.status as 'DRAFT' | 'APPROVED' | 'POSTED',
    currency: r.currency ?? 'PKR',
    employeeCount: Number(r.employee_count) || 0,
    totals: {
      basic: round2(r.total_basic),
      allowances: round2(r.total_allowances),
      overtime: round2(r.total_overtime),
      otherEarnings: round2(r.total_other_earnings),
      gross: round2(r.total_gross),
      advanceDeductions: round2(r.total_advance_deductions),
      otherDeductions: round2(r.total_other_deductions),
      net: round2(r.total_net),
    },
    remarks: r.remarks ?? null,
    journalNumber: r.journal_number ?? null,
    audit: {
      createdBy: r.created_by_name ?? null,
      createdAt: r.created_at ?? null,
      calculatedAt: r.calculated_at ?? null,
      approvedBy: r.approved_by_name ?? null,
      approvedAt: r.approved_at ?? null,
      postedBy: r.posted_by_name ?? null,
      postedAt: r.posted_at ?? null,
    },
  };
}

function mapLine(l: HrPayrollLine, includeBankAccount: boolean) {
  return {
    id: l.id,
    employeeId: l.employeeId,
    employeeCode: l.employeeCode,
    employeeName: l.employeeName,
    departmentName: l.departmentName,
    designationName: l.designationName,
    payType: l.payType,
    baseRate: round2(l.baseRate),
    workingDays: round2(l.workingDays),
    paidDays: round2(l.paidDays),
    units: round2(l.units),
    basicPay: round2(l.basicPay),
    allowances: l.allowances ?? [],
    allowancesTotal: round2(l.allowancesTotal),
    overtimeHours: round2(l.overtimeHours),
    overtimeAmount: round2(l.overtimeAmount),
    otherEarnings: round2(l.otherEarnings),
    grossPay: round2(l.grossPay),
    advanceDeductions: round2(l.advanceDeductions),
    advanceBreakdown: (l.advanceBreakdown ?? []).filter((a) => a.amount > 0),
    otherDeductions: round2(l.otherDeductions),
    totalDeductions: round2(l.totalDeductions),
    netPay: round2(l.netPay),
    bankName: l.bankName,
    bankAccountNo: includeBankAccount || !l.bankAccountNo ? l.bankAccountNo : `****${l.bankAccountNo.slice(-4)}`,
    notes: l.notes ?? [],
    remarks: l.remarks,
  };
}
