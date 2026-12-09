import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HrEmployee } from '../entities/hr-employee.entity';
import { HrEmployeeHistory } from '../entities/hr-employee-history.entity';
import { HrAllowanceType, HrEmployeeAllowance, HrPayrollSettings } from '../entities/hr-payroll.entities';
import {
  CreateHrAllowanceTypeDto, UpdateHrAllowanceTypeDto, UpdateHrEmployeeCompensationDto,
  UpdateHrPayrollSettingsDto, UpsertHrEmployeeAllowanceDto,
} from '../dto/hr-payroll.dto';
import { DEFAULT_HR_PAYROLL_RULES, HrPayrollRules, hourlyRateFor, round2, toNumberOrNull } from '../hr-payroll-rules';

/**
 * Payroll foundations (Phase 2): company attendance / overtime rules,
 * allowance master, and per-employee compensation & statutory fields.
 * Every method takes a company id the controller has already resolved from
 * the caller's own scope; permission checks live in the controller.
 */
@Injectable()
export class HrPayrollService {
  constructor(
    @InjectRepository(HrPayrollSettings) private readonly settingsRepo: Repository<HrPayrollSettings>,
    @InjectRepository(HrAllowanceType) private readonly allowanceTypeRepo: Repository<HrAllowanceType>,
    @InjectRepository(HrEmployeeAllowance) private readonly employeeAllowanceRepo: Repository<HrEmployeeAllowance>,
    @InjectRepository(HrEmployee) private readonly employeeRepo: Repository<HrEmployee>,
    @InjectRepository(HrEmployeeHistory) private readonly historyRepo: Repository<HrEmployeeHistory>,
  ) {}

  // ── rules ──────────────────────────────────────────────────────────────────

  /** The company's rules, or the defaults when none are saved. Never writes. */
  async getRules(companyId: string | null | undefined): Promise<HrPayrollRules> {
    if (!companyId) return { ...DEFAULT_HR_PAYROLL_RULES };
    const row = await this.settingsRepo.findOne({ where: { companyId } }).catch(() => null);
    if (!row) return { ...DEFAULT_HR_PAYROLL_RULES };
    return {
      lateGraceMinutes: Number(row.lateGraceMinutes),
      halfDayMinutes: Number(row.halfDayMinutes),
      absentMinutes: Number(row.absentMinutes),
      overtimeMultiplier: Number(row.overtimeMultiplier),
      monthlyWorkingDays: Number(row.monthlyWorkingDays),
      standardDailyHours: Number(row.standardDailyHours),
      currency: row.currency || 'PKR',
    };
  }

  async getSettings(companyId: string) {
    const rules = await this.getRules(companyId);
    const saved = await this.settingsRepo.findOne({ where: { companyId } });
    return { ...rules, saved: Boolean(saved), updatedAt: saved?.updatedAt ?? null };
  }

  async updateSettings(companyId: string, dto: UpdateHrPayrollSettingsDto, actorId: string | null) {
    let row = await this.settingsRepo.findOne({ where: { companyId } });
    if (!row) row = this.settingsRepo.create({ companyId, createdBy: actorId });
    const current = await this.getRules(companyId);
    const next = {
      lateGraceMinutes: dto.lateGraceMinutes ?? current.lateGraceMinutes,
      halfDayMinutes: dto.halfDayMinutes ?? current.halfDayMinutes,
      absentMinutes: dto.absentMinutes ?? current.absentMinutes,
      overtimeMultiplier: dto.overtimeMultiplier ?? current.overtimeMultiplier,
      monthlyWorkingDays: dto.monthlyWorkingDays ?? current.monthlyWorkingDays,
      standardDailyHours: dto.standardDailyHours ?? current.standardDailyHours,
    };
    if (next.absentMinutes > next.halfDayMinutes) {
      throw new BadRequestException('Absent threshold must not be greater than the half-day threshold');
    }
    Object.assign(row, {
      ...next,
      overtimeMultiplier: round2(next.overtimeMultiplier),
      standardDailyHours: round2(next.standardDailyHours),
      currency: 'PKR',
      updatedBy: actorId,
    });
    await this.settingsRepo.save(row);
    return this.getSettings(companyId);
  }

  // ── allowance master ─────────────────────────────────────────────────────────

  async listAllowanceTypes(companyId: string) {
    const rows = await this.allowanceTypeRepo.find({ where: { companyId, isActive: true }, order: { name: 'ASC' } });
    return rows.map(mapAllowanceType);
  }

  async createAllowanceType(companyId: string, dto: CreateHrAllowanceTypeDto, actorId: string | null) {
    const code = dto.code.trim().toUpperCase();
    const exists = await this.allowanceTypeRepo.findOne({ where: { companyId, code } });
    if (exists) throw new ConflictException(`Allowance code ${code} already exists`);
    const saved = await this.allowanceTypeRepo.save(this.allowanceTypeRepo.create({
      companyId,
      code,
      name: dto.name.trim(),
      defaultAmount: round2(dto.defaultAmount ?? 0),
      isTaxable: dto.isTaxable ?? false,
      status: 'ACTIVE',
      createdBy: actorId,
      updatedBy: actorId,
    }));
    return mapAllowanceType(saved);
  }

  async updateAllowanceType(companyId: string, id: string, dto: UpdateHrAllowanceTypeDto, actorId: string | null) {
    const row = await this.allowanceTypeRepo.findOne({ where: { id, companyId, isActive: true } });
    if (!row) throw new NotFoundException('Allowance type not found');
    if (dto.name !== undefined) row.name = dto.name.trim();
    if (dto.defaultAmount !== undefined) row.defaultAmount = round2(dto.defaultAmount);
    if (dto.isTaxable !== undefined) row.isTaxable = dto.isTaxable;
    if (dto.status !== undefined) row.status = dto.status;
    row.updatedBy = actorId;
    return mapAllowanceType(await this.allowanceTypeRepo.save(row));
  }

  // ── employee compensation ────────────────────────────────────────────────────

  private async loadEmployee(companyId: string, employeeId: string) {
    const emp = await this.employeeRepo.findOne({ where: { id: employeeId, companyId } });
    if (!emp) throw new NotFoundException('Employee not found');
    return emp;
  }

  async getCompensation(companyId: string, employeeId: string) {
    const [emp, rules, allowances] = await Promise.all([
      this.loadEmployee(companyId, employeeId),
      this.getRules(companyId),
      this.employeeAllowanceRepo.find({
        where: { companyId, employeeId, isActive: true },
        relations: ['allowanceType'],
        order: { createdAt: 'ASC' },
      }),
    ]);
    const rows = allowances.map((a) => ({
      id: a.id,
      allowanceTypeId: a.allowanceTypeId,
      code: a.allowanceType?.code ?? null,
      name: a.allowanceType?.name ?? null,
      amount: round2(a.amount),
      effectiveFrom: a.effectiveFrom ?? null,
      remarks: a.remarks ?? null,
    }));
    const totalAllowances = round2(rows.reduce((s, r) => s + r.amount, 0));
    const baseRate = toNumberOrNull(emp.baseRate) ?? (emp.payType === 'MONTHLY' ? toNumberOrNull(emp.monthlySalary) : null);
    return {
      employeeId: emp.id,
      employeeCode: emp.employeeCode,
      name: `${emp.firstName} ${emp.lastName ?? ''}`.trim(),
      payType: emp.payType || 'MONTHLY',
      baseRate: baseRate === null ? null : round2(baseRate),
      currency: emp.currency || 'PKR',
      bankName: emp.bankName ?? null,
      bankAccountNo: emp.bankAccountNo ?? null,
      eobiEnabled: Boolean(emp.eobiEnabled),
      eobiNo: emp.eobiNo ?? null,
      sessiEnabled: Boolean(emp.sessiEnabled),
      sessiNo: emp.sessiNo ?? null,
      hourlyRate: hourlyRateFor(emp, rules),
      overtimeMultiplier: rules.overtimeMultiplier,
      allowances: rows,
      totalAllowances,
      monthlyGross: emp.payType === 'MONTHLY' && baseRate !== null ? round2(baseRate + totalAllowances) : null,
    };
  }

  async updateCompensation(companyId: string, employeeId: string, dto: UpdateHrEmployeeCompensationDto, actorId: string | null) {
    await this.employeeRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(HrEmployee);
      const emp = await repo.findOne({ where: { id: employeeId, companyId }, lock: { mode: 'pessimistic_write' } });
      if (!emp) throw new NotFoundException('Employee not found');

      const history: Array<{ changeType: string; fromValue: string | null; toValue: string | null }> = [];
      const fmtMoney = (v: unknown) => (toNumberOrNull(v) === null ? null : round2(v).toFixed(2));

      if (dto.payType !== undefined && dto.payType !== emp.payType) {
        history.push({ changeType: 'PAY_TYPE_CHANGE', fromValue: emp.payType ?? null, toValue: dto.payType });
        emp.payType = dto.payType;
      }
      if (dto.baseRate !== undefined) {
        const next = round2(dto.baseRate);
        if (fmtMoney(emp.baseRate) !== next.toFixed(2)) {
          history.push({ changeType: 'SALARY_CHANGE', fromValue: fmtMoney(emp.baseRate), toValue: next.toFixed(2) });
        }
        emp.baseRate = next;
      }
      // Salaried staff: keep the legacy monthly_salary column in step with base_rate.
      if (emp.payType === 'MONTHLY' && toNumberOrNull(emp.baseRate) !== null) {
        emp.monthlySalary = round2(emp.baseRate);
      }
      if (dto.bankName !== undefined) emp.bankName = dto.bankName.trim() || null;
      if (dto.bankAccountNo !== undefined) {
        const next = dto.bankAccountNo.trim() || null;
        if (next !== (emp.bankAccountNo ?? null)) {
          history.push({ changeType: 'BANK_ACCOUNT_CHANGE', fromValue: maskAccount(emp.bankAccountNo), toValue: maskAccount(next) });
        }
        emp.bankAccountNo = next;
      }
      if (dto.eobiEnabled !== undefined) emp.eobiEnabled = dto.eobiEnabled;
      if (dto.eobiNo !== undefined) emp.eobiNo = dto.eobiNo.trim() || null;
      if (dto.sessiEnabled !== undefined) emp.sessiEnabled = dto.sessiEnabled;
      if (dto.sessiNo !== undefined) emp.sessiNo = dto.sessiNo.trim() || null;
      if (emp.eobiEnabled && !emp.eobiNo) throw new BadRequestException('EOBI number is required when EOBI is enabled');
      if (emp.sessiEnabled && !emp.sessiNo) throw new BadRequestException('SESSI number is required when SESSI is enabled');
      emp.currency = emp.currency || 'PKR';
      emp.updatedBy = actorId;
      await repo.save(emp);

      const historyRepo = manager.getRepository(HrEmployeeHistory);
      for (const h of history) {
        await historyRepo.save(historyRepo.create({
          employeeId, ...h, changeDate: new Date(), remarks: 'Compensation update', createdBy: actorId,
        }));
      }
    });
    return this.getCompensation(companyId, employeeId);
  }

  async upsertEmployeeAllowance(companyId: string, employeeId: string, dto: UpsertHrEmployeeAllowanceDto, actorId: string | null) {
    await this.loadEmployee(companyId, employeeId);
    const type = await this.allowanceTypeRepo.findOne({ where: { id: dto.allowanceTypeId, companyId, isActive: true } });
    if (!type) throw new BadRequestException('Allowance type not found in the current company');
    if (type.status !== 'ACTIVE') throw new BadRequestException('Allowance type is inactive');

    let row = await this.employeeAllowanceRepo.findOne({ where: { companyId, employeeId, allowanceTypeId: type.id, isActive: true } });
    const before = row ? round2(row.amount).toFixed(2) : null;
    if (!row) row = this.employeeAllowanceRepo.create({ companyId, employeeId, allowanceTypeId: type.id, createdBy: actorId });
    row.amount = round2(dto.amount);
    if (dto.effectiveFrom !== undefined) row.effectiveFrom = dto.effectiveFrom || null;
    if (dto.remarks !== undefined) row.remarks = dto.remarks || null;
    row.updatedBy = actorId;
    await this.employeeAllowanceRepo.save(row);
    if (before !== round2(dto.amount).toFixed(2)) {
      await this.historyRepo.save(this.historyRepo.create({
        employeeId, changeType: 'ALLOWANCE_CHANGE', fromValue: before, toValue: round2(dto.amount).toFixed(2),
        changeDate: new Date(), remarks: type.name, createdBy: actorId,
      }));
    }
    return this.getCompensation(companyId, employeeId);
  }

  async removeEmployeeAllowance(companyId: string, employeeId: string, allowanceId: string, actorId: string | null) {
    const row = await this.employeeAllowanceRepo.findOne({
      where: { id: allowanceId, companyId, employeeId, isActive: true },
      relations: ['allowanceType'],
    });
    if (!row) throw new NotFoundException('Allowance assignment not found');
    row.isActive = false;
    row.updatedBy = actorId;
    await this.employeeAllowanceRepo.save(row);
    await this.historyRepo.save(this.historyRepo.create({
      employeeId, changeType: 'ALLOWANCE_CHANGE', fromValue: round2(row.amount).toFixed(2), toValue: null,
      changeDate: new Date(), remarks: `${row.allowanceType?.name ?? 'Allowance'} removed`, createdBy: actorId,
    }));
    return this.getCompensation(companyId, employeeId);
  }
}

function mapAllowanceType(t: HrAllowanceType) {
  return {
    id: t.id,
    code: t.code,
    name: t.name,
    defaultAmount: round2(t.defaultAmount),
    isTaxable: Boolean(t.isTaxable),
    status: t.status,
  };
}

/** Keeps only the last 4 characters of an account number for history. */
function maskAccount(v: string | null | undefined): string | null {
  if (!v) return null;
  const s = String(v);
  return s.length <= 4 ? s : `****${s.slice(-4)}`;
}
