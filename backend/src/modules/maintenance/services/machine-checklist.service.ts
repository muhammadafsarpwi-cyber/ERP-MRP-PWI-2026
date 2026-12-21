import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { Machine } from '../../production/entities/machine.entity';
import {
  MachineChecklistItem, MachineChecklistLog, MachineChecklistLogItem, MachineChecklistTemplate,
  type ChecklistFrequency, type ChecklistOverallStatus,
} from '../entities/machine-checklist.entity';
import {
  ChecklistLogQueryDto, CopyChecklistDto, CreateChecklistItemDto, ReorderChecklistItemsDto, SubmitChecklistLogDto,
  UpdateChecklistItemDto,
} from '../dto/machine-checklist.dto';
import { ensureMachineChecklistSchema } from './machine-checklist.schema';

const FREQUENCY_ORDER: Record<string, number> = { DAILY: 0, WEEKLY: 1, MONTHLY: 2 };
const MAX_LOG_PAGE = 500;

/** Today's calendar date in Pakistan time. */
export const todayPkt = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' });
const naturalCompare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
const cleanShift = (shift?: string) => (shift || 'GENERAL').replace(/\s+/g, ' ').trim().toUpperCase() || 'GENERAL';

@Injectable()
export class MachineChecklistService implements OnModuleInit {
  private readonly logger = new Logger(MachineChecklistService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Machine) private readonly machineRepo: Repository<Machine>,
    @InjectRepository(MachineChecklistTemplate) private readonly templateRepo: Repository<MachineChecklistTemplate>,
    @InjectRepository(MachineChecklistItem) private readonly itemRepo: Repository<MachineChecklistItem>,
    @InjectRepository(MachineChecklistLog) private readonly logRepo: Repository<MachineChecklistLog>,
    @InjectRepository(MachineChecklistLogItem) private readonly logItemRepo: Repository<MachineChecklistLogItem>,
  ) {}

  private schemaReady: Promise<void> | null = null;

  /**
   * Creates the checklist tables when missing (idempotent; touches nothing else). A failed attempt is
   * forgotten, so the next request tries again instead of every query failing on a missing table.
   */
  private ensureReady(): Promise<void> {
    if (!this.schemaReady) {
      this.schemaReady = ensureMachineChecklistSchema(this.dataSource).catch((err) => {
        this.schemaReady = null;
        this.logger.error(`Machine checklist tables could not be verified: ${err}`);
        throw new ServiceUnavailableException('Machine checklists are not ready yet. Please try again in a moment.');
      });
    }
    return this.schemaReady;
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.ensureReady();
    } catch {
      // Logged above; the first checklist request retries.
    }
  }

  // ── Scope ────────────────────────────────────────────────────────────────

  /** The machine, when it exists and lies in the caller's divisions (undefined = unrestricted). */
  private async machineInScope(machineId: string, allowedDivisionIds?: string[], manager?: EntityManager): Promise<Machine> {
    if (!manager) await this.ensureReady();
    const repo = manager ? manager.getRepository(Machine) : this.machineRepo;
    const machine = await repo.findOne({ where: { id: machineId }, relations: ['division'] });
    if (!machine) throw new NotFoundException('Machine not found.');
    if (allowedDivisionIds && (!machine.divisionId || !allowedDivisionIds.includes(machine.divisionId))) {
      throw new ForbiddenException('This machine belongs to a division outside your access.');
    }
    return machine;
  }

  private divisionFilter(divisionId: string | undefined, allowedDivisionIds?: string[]): string[] | undefined {
    if (divisionId) {
      if (allowedDivisionIds && !allowedDivisionIds.includes(divisionId)) {
        throw new ForbiddenException('This division is outside your access.');
      }
      return [divisionId];
    }
    return allowedDivisionIds;
  }

  // ── Machines and templates ──────────────────────────────────────────────

  /** Active machines in scope with their checkpoint counts per frequency, in natural code order. */
  async listMachines(companyId: string, divisionId: string | undefined, allowedDivisionIds?: string[]) {
    await this.ensureReady();
    const divisions = this.divisionFilter(divisionId, allowedDivisionIds);
    if (divisions && !divisions.length) return [];
    const qb = this.machineRepo.createQueryBuilder('m')
      .leftJoinAndSelect('m.division', 'division')
      .where('m.companyId = :companyId', { companyId })
      .andWhere('m.isActive = true');
    if (divisions) qb.andWhere('m.divisionId IN (:...divisions)', { divisions });
    const machines = await qb.getMany();
    const ids = machines.map((m) => m.id);
    const counts = ids.length
      ? await this.itemRepo.createQueryBuilder('i')
        .select('i.machineId', 'machineId').addSelect('i.frequency', 'frequency').addSelect('COUNT(*)', 'count')
        .where('i.machineId IN (:...ids)', { ids }).andWhere('i.isActive = true')
        .groupBy('i.machineId').addGroupBy('i.frequency')
        .getRawMany<{ machineId: string; frequency: string; count: string }>()
      : [];
    const byMachine = new Map<string, Record<string, number>>();
    for (const c of counts) {
      const row = byMachine.get(c.machineId) ?? { DAILY: 0, WEEKLY: 0, MONTHLY: 0 };
      row[c.frequency] = Number(c.count) || 0;
      byMachine.set(c.machineId, row);
    }
    return machines
      .map((m) => {
        const c = byMachine.get(m.id) ?? { DAILY: 0, WEEKLY: 0, MONTHLY: 0 };
        return {
          id: m.id,
          machineCode: m.machineCode,
          name: m.name,
          companyId: m.companyId,
          divisionId: m.divisionId,
          divisionName: m.division?.name ?? null,
          divisionCode: m.division?.divisionCode ?? null,
          sectionId: (m as any).sectionId ?? null,
          departmentId: (m as any).departmentId ?? null,
          checkpoints: { daily: c.DAILY, weekly: c.WEEKLY, monthly: c.MONTHLY, total: c.DAILY + c.WEEKLY + c.MONTHLY },
        };
      })
      .sort((a, b) => naturalCompare(a.machineCode || a.name || '', b.machineCode || b.name || ''));
  }

  /** The machine's checklist: template header and checkpoints ordered by frequency then sequence. */
  async getChecklist(machineId: string, allowedDivisionIds?: string[], includeInactive = true) {
    const machine = await this.machineInScope(machineId, allowedDivisionIds);
    const template = await this.templateRepo.findOne({ where: { machineId } });
    const items = await this.itemRepo.find({ where: { machineId, ...(includeInactive ? {} : { isActive: true }) } });
    items.sort((a, b) => (FREQUENCY_ORDER[a.frequency] - FREQUENCY_ORDER[b.frequency]) || a.sequenceNo - b.sequenceNo);
    return {
      machine: { id: machine.id, machineCode: machine.machineCode, name: machine.name, divisionId: machine.divisionId, divisionName: machine.division?.name ?? null },
      template,
      items,
    };
  }

  private async templateFor(manager: EntityManager, machine: Machine, userId: string | null) {
    const repo = manager.getRepository(MachineChecklistTemplate);
    const existing = await repo.findOne({ where: { machineId: machine.id } });
    if (existing) return existing;
    return repo.save(repo.create({
      companyId: machine.companyId, machineId: machine.id, divisionId: machine.divisionId,
      title: `${machine.machineCode || machine.name} Preventive Checklist`, createdBy: userId, updatedBy: userId,
    }));
  }

  private async nextSequence(manager: EntityManager, machineId: string, frequency: ChecklistFrequency) {
    const row = await manager.getRepository(MachineChecklistItem).createQueryBuilder('i')
      .select('COALESCE(MAX(i.sequenceNo), 0)', 'max')
      .where('i.machineId = :machineId AND i.frequency = :frequency', { machineId, frequency })
      .getRawOne<{ max: string }>();
    return (Number(row?.max) || 0) + 1;
  }

  async createItem(machineId: string, dto: CreateChecklistItemDto, userId: string | null, allowedDivisionIds?: string[]) {
    await this.ensureReady();
    return this.dataSource.transaction(async (manager) => {
      const machine = await this.machineInScope(machineId, allowedDivisionIds, manager);
      const template = await this.templateFor(manager, machine, userId);
      const repo = manager.getRepository(MachineChecklistItem);
      return repo.save(repo.create({
        templateId: template.id,
        machineId,
        sequenceNo: dto.sequenceNo ?? await this.nextSequence(manager, machineId, dto.frequency),
        checkPointTitle: dto.checkPointTitle,
        inspectionMethodOrStandard: dto.inspectionMethodOrStandard || null,
        frequency: dto.frequency,
        isCritical: dto.isCritical ?? false,
        isActive: dto.isActive ?? true,
        createdBy: userId,
        updatedBy: userId,
      }));
    });
  }

  private async itemOf(machineId: string, itemId: string, manager?: EntityManager) {
    const repo = manager ? manager.getRepository(MachineChecklistItem) : this.itemRepo;
    const item = await repo.findOne({ where: { id: itemId, machineId } });
    if (!item) throw new NotFoundException('Checkpoint not found on this machine.');
    return item;
  }

  async updateItem(machineId: string, itemId: string, dto: UpdateChecklistItemDto, userId: string | null, allowedDivisionIds?: string[]) {
    await this.ensureReady();
    return this.dataSource.transaction(async (manager) => {
      await this.machineInScope(machineId, allowedDivisionIds, manager);
      const item = await this.itemOf(machineId, itemId, manager);
      if (dto.frequency && dto.frequency !== item.frequency) {
        item.frequency = dto.frequency;
        item.sequenceNo = await this.nextSequence(manager, machineId, dto.frequency);
      }
      if (dto.checkPointTitle !== undefined) item.checkPointTitle = dto.checkPointTitle;
      if (dto.inspectionMethodOrStandard !== undefined) item.inspectionMethodOrStandard = dto.inspectionMethodOrStandard || null;
      if (dto.isCritical !== undefined) item.isCritical = dto.isCritical;
      if (dto.isActive !== undefined) item.isActive = dto.isActive;
      item.updatedBy = userId;
      return manager.getRepository(MachineChecklistItem).save(item);
    });
  }

  /** Soft delete: past inspection logs keep their copied checkpoint text. */
  async removeItem(machineId: string, itemId: string, userId: string | null, allowedDivisionIds?: string[]) {
    await this.machineInScope(machineId, allowedDivisionIds);
    const item = await this.itemOf(machineId, itemId);
    await this.itemRepo.update(item.id, { deletedBy: userId, updatedBy: userId });
    await this.itemRepo.softDelete(item.id);
    return { id: item.id, deleted: true };
  }

  /** Renumbers the given checkpoints 1..n within each frequency, in the order sent. */
  async reorder(machineId: string, dto: ReorderChecklistItemsDto, userId: string | null, allowedDivisionIds?: string[]) {
    const ids = [...new Set(dto.itemIds)];
    await this.ensureReady();
    return this.dataSource.transaction(async (manager) => {
      await this.machineInScope(machineId, allowedDivisionIds, manager);
      const repo = manager.getRepository(MachineChecklistItem);
      const items = await repo.find({ where: { machineId, id: In(ids) } });
      if (items.length !== ids.length) throw new BadRequestException('Some checkpoints do not belong to this machine.');
      const byId = new Map(items.map((i) => [i.id, i]));
      const next: Record<string, number> = {};
      for (const id of ids) {
        const item = byId.get(id)!;
        next[item.frequency] = (next[item.frequency] ?? 0) + 1;
        await repo.update(item.id, { sequenceNo: next[item.frequency], updatedBy: userId });
      }
      return this.getChecklistWith(manager, machineId);
    });
  }

  private async getChecklistWith(manager: EntityManager, machineId: string) {
    const items = await manager.getRepository(MachineChecklistItem).find({ where: { machineId } });
    return items.sort((a, b) => (FREQUENCY_ORDER[a.frequency] - FREQUENCY_ORDER[b.frequency]) || a.sequenceNo - b.sequenceNo);
  }

  /** Copies the active checkpoints of a similar machine onto this one. */
  async copyFrom(machineId: string, sourceMachineId: string, dto: CopyChecklistDto, userId: string | null, allowedDivisionIds?: string[]) {
    if (machineId === sourceMachineId) throw new BadRequestException('Choose a different machine to copy from.');
    await this.ensureReady();
    return this.dataSource.transaction(async (manager) => {
      const target = await this.machineInScope(machineId, allowedDivisionIds, manager);
      const source = await this.machineInScope(sourceMachineId, allowedDivisionIds, manager);
      if (source.companyId !== target.companyId) throw new ForbiddenException('Both machines must belong to the same company.');
      const frequencies = dto.frequencies?.length ? dto.frequencies : (['DAILY', 'WEEKLY', 'MONTHLY'] as ChecklistFrequency[]);
      const repo = manager.getRepository(MachineChecklistItem);
      const sourceItems = (await repo.find({ where: { machineId: sourceMachineId, isActive: true, frequency: In(frequencies) } }))
        .sort((a, b) => (FREQUENCY_ORDER[a.frequency] - FREQUENCY_ORDER[b.frequency]) || a.sequenceNo - b.sequenceNo);
      if (!sourceItems.length) throw new BadRequestException('The source machine has no active checkpoints for these frequencies.');
      if (dto.replace) {
        const old = await repo.find({ where: { machineId, frequency: In(frequencies) } });
        if (old.length) {
          await repo.update({ id: In(old.map((o) => o.id)) }, { deletedBy: userId, updatedBy: userId });
          await repo.softDelete({ id: In(old.map((o) => o.id)) });
        }
      }
      const template = await this.templateFor(manager, target, userId);
      const next: Record<string, number> = {};
      for (const f of frequencies) next[f] = (await this.nextSequence(manager, machineId, f)) - 1;
      await repo.save(sourceItems.map((s) => repo.create({
        templateId: template.id,
        machineId,
        sequenceNo: (next[s.frequency] = next[s.frequency] + 1),
        checkPointTitle: s.checkPointTitle,
        inspectionMethodOrStandard: s.inspectionMethodOrStandard,
        frequency: s.frequency,
        isCritical: s.isCritical,
        isActive: true,
        createdBy: userId,
        updatedBy: userId,
      })));
      return { copied: sourceItems.length, items: await this.getChecklistWith(manager, machineId) };
    });
  }

  // ── Inspection logs ─────────────────────────────────────────────────────

  private static overall(counts: { attention: number; fail: number }): ChecklistOverallStatus {
    return counts.fail ? 'FAIL' : counts.attention ? 'ATTENTION' : 'PASS';
  }

  /** Validates the ticks against the machine's active checkpoints and writes the log with its items. */
  private async writeLog(
    manager: EntityManager, machine: Machine, dto: SubmitChecklistLogDto, userId: string | null, existing: MachineChecklistLog | null,
  ) {
    const inspectionDate = dto.inspectionDate || todayPkt();
    if (inspectionDate > todayPkt()) throw new BadRequestException('Inspection date cannot be in the future.');
    const shift = cleanShift(dto.shift);
    const itemRepo = manager.getRepository(MachineChecklistItem);
    const active = await itemRepo.find({ where: { machineId: machine.id, frequency: dto.frequency, isActive: true } });
    if (!active.length) throw new BadRequestException(`This machine has no active ${dto.frequency.toLowerCase()} checkpoints.`);
    const ticks = new Map<string, (typeof dto.items)[number]>();
    for (const t of dto.items) {
      if (ticks.has(t.itemId)) throw new BadRequestException('A checkpoint was ticked twice.');
      ticks.set(t.itemId, t);
    }
    const activeIds = new Set(active.map((a) => a.id));
    // Keep ticks for checkpoints that were part of the log being edited, even if since deactivated.
    const previous = existing ? await manager.getRepository(MachineChecklistLogItem).find({ where: { logId: existing.id } }) : [];
    const previousIds = new Set(previous.map((p) => p.itemId).filter(Boolean) as string[]);
    const unknown = [...ticks.keys()].filter((id) => !activeIds.has(id) && !previousIds.has(id));
    if (unknown.length) throw new BadRequestException('Some checkpoints do not belong to this machine\'s checklist.');
    const missing = active.filter((a) => !ticks.has(a.id));
    if (missing.length) {
      throw new BadRequestException(`Tick every checkpoint before saving. Missing: ${missing.slice(0, 3).map((m) => m.checkPointTitle).join(', ')}${missing.length > 3 ? '…' : ''}`);
    }

    const conflict = await manager.getRepository(MachineChecklistLog).findOne({
      where: { machineId: machine.id, inspectionDate, frequency: dto.frequency, shift },
    });
    if (conflict && conflict.id !== existing?.id) {
      if (existing) throw new ConflictException('Another inspection is already saved for this machine, date, frequency and shift.');
      existing = conflict; // Re-submitting the same run updates it.
    }

    const definitions = new Map<string, { sequenceNo: number; checkPointTitle: string; inspectionMethodOrStandard: string | null; isCritical: boolean }>();
    for (const p of previous) if (p.itemId) definitions.set(p.itemId, p);
    for (const a of active) definitions.set(a.id, a);
    const rows = [...ticks.values()].map((t) => ({ tick: t, def: definitions.get(t.itemId)! }))
      .sort((a, b) => a.def.sequenceNo - b.def.sequenceNo);
    const counts = { ok: 0, attention: 0, fail: 0 };
    for (const r of rows) counts[r.tick.status === 'OK' ? 'ok' : r.tick.status === 'FAIL' ? 'fail' : 'attention'] += 1;

    const logRepo = manager.getRepository(MachineChecklistLog);
    const template = await manager.getRepository(MachineChecklistTemplate).findOne({ where: { machineId: machine.id } });
    const log = existing ?? logRepo.create({ companyId: machine.companyId, machineId: machine.id, createdBy: userId });
    Object.assign(log, {
      divisionId: machine.divisionId,
      templateId: template?.id ?? null,
      inspectionDate,
      frequency: dto.frequency,
      shift,
      inspectedByName: dto.inspectedByName,
      remarks: dto.remarks || null,
      okCount: counts.ok,
      attentionCount: counts.attention,
      failCount: counts.fail,
      overallStatus: MachineChecklistService.overall(counts),
      updatedBy: userId,
    });
    let saved: MachineChecklistLog;
    try {
      saved = await logRepo.save(log);
    } catch (err: any) {
      if (String(err?.code) === '23505') throw new ConflictException('Another inspection is already saved for this machine, date, frequency and shift.');
      throw err;
    }
    const logItemRepo = manager.getRepository(MachineChecklistLogItem);
    await logItemRepo.delete({ logId: saved.id });
    await logItemRepo.save(rows.map(({ tick, def }) => logItemRepo.create({
      logId: saved.id,
      itemId: tick.itemId,
      sequenceNo: def.sequenceNo,
      checkPointTitle: def.checkPointTitle,
      inspectionMethodOrStandard: def.inspectionMethodOrStandard,
      isCritical: def.isCritical,
      status: tick.status,
      readingOrNote: tick.readingOrNote || null,
      createdBy: userId,
      updatedBy: userId,
    })));
    return saved.id;
  }

  /** Saves an inspection; a second save for the same machine, date, frequency and shift updates it. */
  async submitLog(machineId: string, dto: SubmitChecklistLogDto, userId: string | null, allowedDivisionIds?: string[]) {
    await this.ensureReady();
    const id = await this.dataSource.transaction(async (manager) => {
      const machine = await this.machineInScope(machineId, allowedDivisionIds, manager);
      return this.writeLog(manager, machine, dto, userId, null);
    });
    return this.findLog(machineId, id, allowedDivisionIds);
  }

  async updateLog(machineId: string, logId: string, dto: SubmitChecklistLogDto, userId: string | null, allowedDivisionIds?: string[]) {
    await this.ensureReady();
    const id = await this.dataSource.transaction(async (manager) => {
      const machine = await this.machineInScope(machineId, allowedDivisionIds, manager);
      const existing = await manager.getRepository(MachineChecklistLog).findOne({ where: { id: logId, machineId } });
      if (!existing) throw new NotFoundException('Inspection not found on this machine.');
      return this.writeLog(manager, machine, dto, userId, existing);
    });
    return this.findLog(machineId, id, allowedDivisionIds);
  }

  async findLog(machineId: string, logId: string, allowedDivisionIds?: string[]) {
    await this.machineInScope(machineId, allowedDivisionIds);
    const log = await this.logRepo.findOne({ where: { id: logId, machineId }, relations: ['machine', 'machine.division'] });
    if (!log) throw new NotFoundException('Inspection not found on this machine.');
    const items = await this.logItemRepo.find({ where: { logId }, order: { sequenceNo: 'ASC' } });
    return { ...log, items };
  }

  /** The saved run for a machine, date, frequency and shift, or null. */
  async lookupLog(machineId: string, inspectionDate: string, frequency: ChecklistFrequency, shift: string | undefined, allowedDivisionIds?: string[]) {
    await this.machineInScope(machineId, allowedDivisionIds);
    const log = await this.logRepo.findOne({ where: { machineId, inspectionDate, frequency, shift: cleanShift(shift) } });
    return log ? this.findLog(machineId, log.id, allowedDivisionIds) : null;
  }

  /** Records the job card raised from a failed inspection. */
  async linkJobCard(machineId: string, logId: string, jobCardId: string, userId: string | null, allowedDivisionIds?: string[]) {
    await this.machineInScope(machineId, allowedDivisionIds);
    const log = await this.logRepo.findOne({ where: { id: logId, machineId } });
    if (!log) throw new NotFoundException('Inspection not found on this machine.');
    const rows = await this.dataSource.query('SELECT machine_id FROM maintenance_job_cards WHERE id = $1 AND deleted_at IS NULL', [jobCardId]);
    if (!rows?.length) throw new NotFoundException('Job card not found.');
    if (rows[0].machine_id !== machineId) throw new BadRequestException('The job card belongs to a different machine.');
    await this.logRepo.update(log.id, { jobCardId, updatedBy: userId });
    return { id: log.id, jobCardId };
  }

  private applyLogFilters(qb: ReturnType<Repository<MachineChecklistLog>['createQueryBuilder']>, companyId: string, q: ChecklistLogQueryDto, allowedDivisionIds?: string[]) {
    qb.where('l.companyId = :companyId', { companyId });
    const divisions = this.divisionFilter(q.divisionId, allowedDivisionIds);
    if (divisions) {
      if (!divisions.length) qb.andWhere('1 = 0');
      else qb.andWhere('l.divisionId IN (:...divisions)', { divisions });
    }
    if (q.machineId) qb.andWhere('l.machineId = :machineId', { machineId: q.machineId });
    if (q.dateFrom) qb.andWhere('l.inspectionDate >= :dateFrom', { dateFrom: q.dateFrom });
    if (q.dateTo) qb.andWhere('l.inspectionDate <= :dateTo', { dateTo: q.dateTo });
    if (q.frequency) qb.andWhere('l.frequency = :frequency', { frequency: q.frequency });
    if (q.overallStatus) qb.andWhere('l.overallStatus = :overallStatus', { overallStatus: q.overallStatus });
    return qb;
  }

  /** Inspection history, newest first. */
  async listLogs(companyId: string, q: ChecklistLogQueryDto, allowedDivisionIds?: string[]) {
    await this.ensureReady();
    const limit = Math.min(q.limit ?? 50, MAX_LOG_PAGE);
    const page = q.page ?? 1;
    const qb = this.applyLogFilters(this.logRepo.createQueryBuilder('l'), companyId, q, allowedDivisionIds)
      .leftJoinAndSelect('l.machine', 'machine')
      .leftJoinAndSelect('machine.division', 'division')
      .orderBy('l.inspectionDate', 'DESC')
      .addOrderBy('l.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);
    const [data, total] = await qb.getManyAndCount();
    return { data, total, page, limit };
  }

  /**
   * Compliance KPIs for a date range (default: today).
   * Daily compliance = machines with active daily checkpoints × days in range (up to today),
   * against the distinct machine-days that have a saved daily inspection.
   */
  async summary(companyId: string, q: ChecklistLogQueryDto, allowedDivisionIds?: string[]) {
    await this.ensureReady();
    const today = todayPkt();
    const dateTo = q.dateTo && q.dateTo < today ? q.dateTo : today;
    const dateFrom = q.dateFrom && q.dateFrom <= dateTo ? q.dateFrom : dateTo;
    const divisions = this.divisionFilter(q.divisionId, allowedDivisionIds);
    const empty = { today, dateFrom, dateTo, machines: 0, machinesWithDailyChecklist: 0, machinesCheckedToday: 0, dailyExpected: 0, dailyDone: 0, compliance: null as number | null, runs: 0, passRuns: 0, attentionRuns: 0, failRuns: 0, attentionPoints: 0, failedPoints: 0 };
    if (divisions && !divisions.length) return empty;
    const params: any[] = [companyId, dateFrom, dateTo, today];
    const divisionSql = divisions ? `AND m.division_id = ANY($5::uuid[])` : '';
    if (divisions) params.push(divisions);
    const machineSql = q.machineId ? `AND m.id = $${params.push(q.machineId)}` : '';
    const scope = `m.company_id = $1 AND m.is_active = true ${divisionSql} ${machineSql}`;
    const [row] = await this.dataSource.query(`
      WITH scoped AS (SELECT m.id FROM machines m WHERE ${scope}),
      daily AS (
        SELECT DISTINCT i.machine_id FROM machine_checklist_items i
        JOIN scoped s ON s.id = i.machine_id
        WHERE i.frequency = 'DAILY' AND i.is_active = true AND i.deleted_at IS NULL
      ),
      logs AS (
        SELECT l.* FROM machine_checklist_logs l JOIN scoped s ON s.id = l.machine_id
        WHERE l.deleted_at IS NULL AND l.inspection_date BETWEEN $2 AND $3
      )
      SELECT
        (SELECT COUNT(*) FROM scoped)::int AS machines,
        (SELECT COUNT(*) FROM daily)::int AS daily_machines,
        (SELECT COUNT(DISTINCT machine_id) FROM machine_checklist_logs l JOIN scoped s ON s.id = l.machine_id
          WHERE l.deleted_at IS NULL AND l.inspection_date = $4)::int AS checked_today,
        (SELECT COUNT(DISTINCT (l.machine_id, l.inspection_date)) FROM logs l JOIN daily d ON d.machine_id = l.machine_id
          WHERE l.frequency = 'DAILY')::int AS daily_done,
        (SELECT COUNT(*) FROM logs)::int AS runs,
        (SELECT COUNT(*) FROM logs WHERE overall_status = 'PASS')::int AS pass_runs,
        (SELECT COUNT(*) FROM logs WHERE overall_status = 'ATTENTION')::int AS attention_runs,
        (SELECT COUNT(*) FROM logs WHERE overall_status = 'FAIL')::int AS fail_runs,
        (SELECT COALESCE(SUM(attention_count), 0) FROM logs)::int AS attention_points,
        (SELECT COALESCE(SUM(fail_count), 0) FROM logs)::int AS failed_points
    `, params);
    const days = Math.round((Date.parse(dateTo) - Date.parse(dateFrom)) / 86_400_000) + 1;
    const dailyExpected = (row?.daily_machines ?? 0) * days;
    const dailyDone = row?.daily_done ?? 0;
    return {
      ...empty,
      machines: row?.machines ?? 0,
      machinesWithDailyChecklist: row?.daily_machines ?? 0,
      machinesCheckedToday: row?.checked_today ?? 0,
      dailyExpected,
      dailyDone,
      compliance: dailyExpected ? Math.min(100, (dailyDone / dailyExpected) * 100) : null,
      runs: row?.runs ?? 0,
      passRuns: row?.pass_runs ?? 0,
      attentionRuns: row?.attention_runs ?? 0,
      failRuns: row?.fail_runs ?? 0,
      attentionPoints: row?.attention_points ?? 0,
      failedPoints: row?.failed_points ?? 0,
    };
  }
}
