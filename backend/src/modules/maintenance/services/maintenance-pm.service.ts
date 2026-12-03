import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  Logger,
  Inject,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, EntityManager } from 'typeorm';
import { MaintenancePmPlan } from '../entities/maintenance-pm-plan.entity';
import { MaintenancePmSchedule } from '../entities/maintenance-pm-schedule.entity';
import { MaintenanceJobCard } from '../entities/maintenance-job-card.entity';
import { MaintenancePriority, MaintenanceType } from '../enums';
import { CreatePmPlanDto, UpdatePmPlanDto, GenerateScheduleDto } from '../dto';
import { ActivityLogService } from '../../audit/services/activity-log.service';
import { MaintenanceUserResolverService } from './maintenance-user-resolver.service';
import { MaintenanceActorContext, MaintenanceJobCardService, MAINTENANCE_REASON_MIN } from './maintenance-job-card.service';
import { ToolLifecycleService } from '../../machine-tooling/services/tool-lifecycle.service';
import { withTransaction } from '../../../common/transaction.util';
import { recordActivityLog } from '../../../common/utils/activity-log.util';
import { FINISHED_JOB_CARD_STATUSES } from './maintenance-kpi.util';
import { nextPmDate, toDateOnly } from './pm-completion.util';

/** Statuses a PM schedule can be in. JOB_CARD_RAISED is shown from generatedJobCardId, not stored. */
export const PM_SCHEDULE_DONE_STATUSES = ['COMPLETED', 'SKIPPED', 'CANCELLED'];

/** Level at which a component life alarm can raise a PM job card. */
const RAISABLE_ALARM_LEVELS = ['WARNING', 'CRITICAL'];

@Injectable()
export class MaintenancePmService {
  private readonly logger = new Logger(MaintenancePmService.name);

  constructor(
    @InjectRepository(MaintenancePmPlan)
    private readonly planRepo: Repository<MaintenancePmPlan>,
    @InjectRepository(MaintenancePmSchedule)
    private readonly scheduleRepo: Repository<MaintenancePmSchedule>,
    @InjectRepository(MaintenanceJobCard)
    private readonly jobCardRepo: Repository<MaintenanceJobCard>,
    private readonly activityLog: ActivityLogService,
    private readonly userResolver: MaintenanceUserResolverService,
    private readonly dataSource: DataSource,
    @Optional() @Inject(forwardRef(() => MaintenanceJobCardService))
    private readonly jobCardService?: MaintenanceJobCardService,
    @Optional() @Inject(forwardRef(() => ToolLifecycleService))
    private readonly toolLifecycle?: ToolLifecycleService,
  ) {}

  // ---------------------------------------------------------------- helpers

  private requireReason(reason: string | null | undefined, prompt: string): string {
    const text = String(reason ?? '').trim();
    if (text.length < MAINTENANCE_REASON_MIN) {
      throw new BadRequestException(`${prompt} (at least ${MAINTENANCE_REASON_MIN} characters).`);
    }
    return text.slice(0, 500);
  }

  private requireAdmin(ctx: MaintenanceActorContext | undefined, action: string): void {
    if (!ctx?.isAdmin) {
      throw new ForbiddenException(`Only an Administrator or Super Administrator can ${action}.`);
    }
  }

  private async auditTx(
    manager: EntityManager,
    erpUserId: string | null,
    ctx: MaintenanceActorContext | undefined,
    entry: { action: string; targetType: string; targetId: string; targetName?: string | null; details: string; reason?: string | null },
  ): Promise<void> {
    await recordActivityLog(manager, {
      actor: ctx?.actor ?? null,
      actorId: erpUserId,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      targetName: entry.targetName ?? null,
      details: entry.reason ? `${entry.details} Reason: ${entry.reason}` : entry.details,
    });
  }

  private async findSchedule(scheduleId: string): Promise<MaintenancePmSchedule> {
    const schedule = await this.scheduleRepo.findOne({ where: { id: scheduleId }, relations: ['pmPlan'] });
    if (!schedule) throw new NotFoundException(`PM Schedule '${scheduleId}' not found`);
    return schedule;
  }

  // ------------------------------------------------------------------ plans

  async createPlan(dto: CreatePmPlanDto, userId: string): Promise<MaintenancePmPlan> {
    const erpUserId = await this.userResolver.resolve(userId);
    const existing = await this.planRepo.findOne({ where: { planCode: dto.planCode } });
    if (existing) {
      throw new ConflictException(`PM Plan with code '${dto.planCode}' already exists`);
    }
    const plan = this.planRepo.create({ ...dto, createdBy: erpUserId, updatedBy: erpUserId });
    const saved = await this.planRepo.save(plan);
    await this.activityLog.log({ action: 'PM_PLAN_CREATED', targetType: 'maintenance_pm_plans', targetId: saved.id, actorUserId: erpUserId, targetName: saved.planCode });
    return saved;
  }

  async findAllPlans(companyId?: string): Promise<MaintenancePmPlan[]> {
    const where: any = { isActive: true };
    if (companyId) where.companyId = companyId;
    return this.planRepo.find({ where, relations: ['machine', 'assignedTeam'], order: { planName: 'ASC' } });
  }

  async findOnePlan(id: string): Promise<MaintenancePmPlan> {
    const plan = await this.planRepo.findOne({ where: { id }, relations: ['machine', 'assignedTeam'] });
    if (!plan) throw new NotFoundException(`PM Plan '${id}' not found`);
    return plan;
  }

  async updatePlan(id: string, dto: UpdatePmPlanDto, userId: string): Promise<MaintenancePmPlan> {
    const erpUserId = await this.userResolver.resolve(userId);
    const plan = await this.findOnePlan(id);
    Object.assign(plan, dto, { updatedBy: erpUserId });
    const saved = await this.planRepo.save(plan);
    await this.activityLog.log({ action: 'PM_PLAN_UPDATED', targetType: 'maintenance_pm_plans', targetId: id, actorUserId: erpUserId, details: JSON.stringify(dto) });
    return saved;
  }

  async removePlan(id: string, userId: string, reason?: string, ctx?: MaintenanceActorContext): Promise<void> {
    const erpUserId = await this.userResolver.resolve(userId);
    const plan = await this.planRepo.findOne({ where: { id } });
    if (!plan) throw new NotFoundException(`PM Plan '${id}' not found`);
    const why = reason ? this.requireReason(reason, 'Enter a reason for deleting this PM plan') : null;
    await withTransaction(this.dataSource, async (manager) => {
      plan.isActive = false;
      // Archive + trash together, so a plan deactivated from the PM screen turns
      // up in the Recycle Bin and can be brought back without re-creating it.
      plan.deletedAt = new Date();
      plan.deletedBy = erpUserId;
      plan.updatedBy = erpUserId;
      await manager.getRepository(MaintenancePmPlan).save(plan);
      await this.auditTx(manager, erpUserId, ctx, {
        action: 'PM_PLAN_DEACTIVATED',
        targetType: 'maintenance_pm_plans',
        targetId: id,
        targetName: plan.planCode,
        details: `PM plan ${plan.planCode} moved to the Recycle Bin.`,
        reason: why,
      });
    });
  }

  async generateSchedules(planId: string, dto: GenerateScheduleDto, userId: string): Promise<MaintenancePmSchedule[]> {
    const erpUserId = await this.userResolver.resolve(userId);
    const plan = await this.findOnePlan(planId);
    const startDate = plan.startDate ? new Date(plan.startDate) : new Date();
    const endDate = new Date(startDate);
    endDate.setMonth(endDate.getMonth() + dto.monthsAhead);

    const existingSchedules = await this.scheduleRepo.find({
      where: { pmPlanId: planId },
      select: ['scheduledDate'],
    });
    const existingDates = new Set(existingSchedules.map(s => s.scheduledDate));

    const schedules: MaintenancePmSchedule[] = [];
    let currentDate = new Date(startDate);

    while (currentDate <= endDate) {
      const dateStr = toDateOnly(currentDate);
      if (!existingDates.has(dateStr)) {
        const schedule = this.scheduleRepo.create({
          pmPlanId: planId,
          machineId: plan.machineId,
          scheduledDate: dateStr,
          status: 'SCHEDULED',
        });
        const saved = await this.scheduleRepo.save(schedule);
        schedules.push(saved);
      }

      currentDate = nextPmDate(currentDate, plan.frequencyType, plan.frequencyValue);
    }

    plan.nextDueDate = schedules.length > 0 ? schedules[0].scheduledDate : null;
    plan.lastGeneratedAt = new Date();
    plan.updatedBy = erpUserId;
    await this.planRepo.save(plan);

    await this.activityLog.log({ action: 'PM_SCHEDULES_GENERATED', targetType: 'maintenance_pm_plans', targetId: planId, actorUserId: erpUserId, details: `Generated ${schedules.length} schedules, ${dto.monthsAhead} months ahead` });

    return schedules;
  }

  // -------------------------------------------------------------- schedules

  async findSchedules(companyId?: string): Promise<MaintenancePmSchedule[]> {
    const qb = this.scheduleRepo.createQueryBuilder('s');
    qb.leftJoinAndSelect('s.pmPlan', 'plan');
    qb.leftJoinAndSelect('s.machine', 'machine');
    qb.leftJoinAndSelect('s.generatedJobCard', 'generatedJobCard');
    if (companyId) {
      qb.where('plan.companyId = :companyId', { companyId });
    }
    qb.orderBy('s.scheduledDate', 'ASC');
    return qb.getMany();
  }

  async completeSchedule(scheduleId: string, userId: string): Promise<MaintenancePmSchedule> {
    const erpUserId = await this.userResolver.resolve(userId);
    const schedule = await this.scheduleRepo.findOne({ where: { id: scheduleId } });
    if (!schedule) throw new NotFoundException(`PM Schedule '${scheduleId}' not found`);
    if (schedule.status === 'COMPLETED') throw new BadRequestException('Schedule already completed');

    const saved = await this.dataSource.transaction(async (manager) => {
      schedule.status = 'COMPLETED';
      schedule.completedAt = new Date();
      const sched = await manager.getRepository(MaintenancePmSchedule).save(schedule);

      const plan = await this.findOnePlan(schedule.pmPlanId);
      // Next due date counts from the day the PM was actually done.
      plan.nextDueDate = toDateOnly(nextPmDate(schedule.completedAt, plan.frequencyType, plan.frequencyValue));
      plan.updatedBy = erpUserId;
      await manager.getRepository(MaintenancePmPlan).save(plan);

      return { sched, plan };
    });

    await this.activityLog.log({ action: 'PM_SCHEDULE_COMPLETED', targetType: 'maintenance_pm_schedules', targetId: scheduleId, actorUserId: erpUserId, details: `Schedule ${saved.sched.scheduledDate} completed for plan ${saved.plan.planCode}. Next due ${saved.plan.nextDueDate}.` });
    return saved.sched;
  }

  async skipSchedule(scheduleId: string, userId: string): Promise<MaintenancePmSchedule> {
    const erpUserId = await this.userResolver.resolve(userId);
    const schedule = await this.scheduleRepo.findOne({ where: { id: scheduleId } });
    if (!schedule) throw new NotFoundException(`PM Schedule '${scheduleId}' not found`);
    if (schedule.status === 'COMPLETED') throw new BadRequestException('Cannot skip a completed schedule');

    schedule.status = 'SKIPPED';
    const saved = await this.scheduleRepo.save(schedule);

    await this.activityLog.log({ action: 'PM_SCHEDULE_SKIPPED', targetType: 'maintenance_pm_schedules', targetId: scheduleId, actorUserId: erpUserId });
    return saved;
  }

  /**
   * Move a generated PM schedule instance to the Recycle Bin.
   *
   * A schedule is a planning row — deleting one is how the store retires an
   * occurrence that should never have been generated. A schedule that already
   * raised a JOB CARD, or was COMPLETED, is maintenance history: only an
   * Administrator may delete it, with a reason that is audited.
   */
  async removeSchedule(scheduleId: string, userId: string, reason?: string, ctx?: MaintenanceActorContext): Promise<MaintenancePmSchedule> {
    const erpUserId = await this.userResolver.resolve(userId);
    const schedule = await this.scheduleRepo.findOne({ where: { id: scheduleId } });
    if (!schedule) throw new NotFoundException(`PM Schedule '${scheduleId}' not found`);
    const isHistory = !!schedule.generatedJobCardId || schedule.status === 'COMPLETED';
    let why: string | null = null;
    if (isHistory) {
      if (!ctx?.isAdmin) {
        throw new BadRequestException(
          schedule.generatedJobCardId
            ? 'This schedule already raised a job card and is part of the maintenance history. Skip it instead, or ask an Administrator to delete it with a reason.'
            : 'A completed schedule records work that was performed. Only an Administrator can delete it, with a reason.',
        );
      }
      why = this.requireReason(reason, 'An Administrator reason is required to delete this PM schedule');
    } else if (reason) {
      why = this.requireReason(reason, 'Enter a reason for deleting this PM schedule');
    }

    return withTransaction(this.dataSource, async (manager) => {
      schedule.deletedAt = new Date();
      schedule.deletedBy = erpUserId;
      const saved = await manager.getRepository(MaintenancePmSchedule).save(schedule);
      await this.auditTx(manager, erpUserId, ctx, {
        action: isHistory ? 'ADMIN_PM_SCHEDULE_DELETED' : 'PM_SCHEDULE_RECYCLED',
        targetType: 'maintenance_pm_schedules',
        targetId: scheduleId,
        targetName: schedule.scheduledDate,
        details: `PM schedule ${schedule.scheduledDate} moved to the Recycle Bin.`,
        reason: why,
      });
      return saved;
    });
  }

  /** Administrator reschedule of a PM schedule, with a mandatory reason. */
  async adminUpdateSchedule(
    scheduleId: string,
    dto: { scheduledDate: string; reason?: string },
    userId: string,
    ctx?: MaintenanceActorContext,
  ): Promise<MaintenancePmSchedule> {
    this.requireAdmin(ctx, 'edit a PM schedule');
    const reason = this.requireReason(dto.reason, 'Enter a reason for editing this PM schedule');
    const erpUserId = await this.userResolver.resolve(userId);
    const schedule = await this.findSchedule(scheduleId);
    const previous = schedule.scheduledDate;
    return withTransaction(this.dataSource, async (manager) => {
      schedule.scheduledDate = dto.scheduledDate;
      const saved = await manager.getRepository(MaintenancePmSchedule).save(this.detach(schedule));
      if (schedule.status === 'SCHEDULED') {
        await manager.query(
          `UPDATE maintenance_pm_plans p
              SET next_due_date = (SELECT MIN(s.scheduled_date) FROM maintenance_pm_schedules s
                                    WHERE s.pm_plan_id = p.id AND s.status = 'SCHEDULED' AND s.deleted_at IS NULL)
            WHERE p.id = $1`,
          [schedule.pmPlanId],
        );
      }
      await this.auditTx(manager, erpUserId, ctx, {
        action: 'ADMIN_PM_SCHEDULE_EDITED',
        targetType: 'maintenance_pm_schedules',
        targetId: scheduleId,
        targetName: dto.scheduledDate,
        details: `PM schedule moved from ${previous} to ${dto.scheduledDate}.`,
        reason,
      });
      return saved;
    });
  }

  /** Cancel a PM schedule with a reason. A schedule that raised a job card or was completed needs an Administrator. */
  async cancelSchedule(scheduleId: string, reasonInput: string | undefined, userId: string, ctx?: MaintenanceActorContext): Promise<MaintenancePmSchedule> {
    const reason = this.requireReason(reasonInput, 'Enter a reason for cancelling this PM schedule');
    const erpUserId = await this.userResolver.resolve(userId);
    const schedule = await this.findSchedule(scheduleId);
    if (schedule.status === 'CANCELLED') throw new BadRequestException('This PM schedule is already cancelled.');
    if ((schedule.status === 'COMPLETED' || schedule.generatedJobCardId) && !ctx?.isAdmin) {
      throw new ForbiddenException('Only an Administrator can cancel a PM schedule that was completed or already raised a job card.');
    }
    const previous = schedule.status;
    return withTransaction(this.dataSource, async (manager) => {
      schedule.status = 'CANCELLED';
      const saved = await manager.getRepository(MaintenancePmSchedule).save(this.detach(schedule));
      await this.auditTx(manager, erpUserId, ctx, {
        action: ctx?.isAdmin ? 'ADMIN_PM_SCHEDULE_CANCELLED' : 'PM_SCHEDULE_CANCELLED',
        targetType: 'maintenance_pm_schedules',
        targetId: scheduleId,
        targetName: schedule.scheduledDate,
        details: `PM schedule ${schedule.scheduledDate} cancelled (was ${previous}).`,
        reason,
      });
      return saved;
    });
  }

  /** Administrator reopen of a completed / skipped / cancelled PM schedule back to SCHEDULED. */
  async reopenSchedule(scheduleId: string, reasonInput: string | undefined, userId: string, ctx?: MaintenanceActorContext): Promise<MaintenancePmSchedule> {
    this.requireAdmin(ctx, 'reopen a PM schedule');
    const reason = this.requireReason(reasonInput, 'Enter a reason for reopening this PM schedule');
    const erpUserId = await this.userResolver.resolve(userId);
    const schedule = await this.findSchedule(scheduleId);
    if (!PM_SCHEDULE_DONE_STATUSES.includes(schedule.status)) {
      throw new BadRequestException('Only a completed, skipped or cancelled PM schedule can be reopened.');
    }
    const previous = schedule.status;
    return withTransaction(this.dataSource, async (manager) => {
      schedule.status = 'SCHEDULED';
      schedule.completedAt = null as any;
      const saved = await manager.getRepository(MaintenancePmSchedule).save(this.detach(schedule));
      await this.auditTx(manager, erpUserId, ctx, {
        action: 'ADMIN_PM_SCHEDULE_REOPENED',
        targetType: 'maintenance_pm_schedules',
        targetId: scheduleId,
        targetName: schedule.scheduledDate,
        details: `PM schedule ${schedule.scheduledDate} reopened (was ${previous}).`,
        reason,
      });
      return saved;
    });
  }

  private detach(schedule: MaintenancePmSchedule): MaintenancePmSchedule {
    const s: any = schedule;
    delete s.pmPlan;
    delete s.machine;
    delete s.generatedJobCard;
    return schedule;
  }

  // ------------------------------------------------- PM job card generation

  private async createPmJobCard(
    machineId: string,
    complaint: string,
    description: string,
    priority: MaintenancePriority,
    userId: string,
    ctx: MaintenanceActorContext | undefined,
    adminReason?: string,
  ): Promise<MaintenanceJobCard> {
    if (!this.jobCardService) throw new BadRequestException('Job card service is not available.');
    const rows = await this.dataSource.query(
      `SELECT id, company_id, division_id, section_id, machine_code FROM machines WHERE id = $1`,
      [machineId],
    );
    const m = rows?.[0];
    if (!m) throw new NotFoundException(`Machine '${machineId}' not found`);
    if (!m.division_id || !m.section_id) {
      throw new BadRequestException(`Machine ${m.machine_code || ''} has no division or section, so a job card cannot be raised for it. Update the machine first.`);
    }
    return this.jobCardService.create(
      {
        companyId: m.company_id,
        divisionId: m.division_id,
        sectionId: m.section_id,
        machineId,
        complaint,
        description,
        priority,
        maintenanceType: MaintenanceType.PREVENTIVE,
        adminReason,
      } as any,
      userId,
      ctx,
    );
  }

  /** One click: raise a PREVENTIVE job card for a PM schedule. Closing that card completes the schedule. */
  async raiseScheduleJobCard(scheduleId: string, userId: string, ctx?: MaintenanceActorContext, adminReason?: string): Promise<MaintenanceJobCard> {
    const erpUserId = await this.userResolver.resolve(userId);
    const schedule = await this.findSchedule(scheduleId);
    if (PM_SCHEDULE_DONE_STATUSES.includes(schedule.status)) {
      throw new BadRequestException(`This PM schedule is ${schedule.status.toLowerCase()}; a job card cannot be raised for it.`);
    }
    if (schedule.generatedJobCardId) {
      const existing = await this.jobCardRepo.findOne({ where: { id: schedule.generatedJobCardId } });
      if (existing && !FINISHED_JOB_CARD_STATUSES.includes(existing.currentStatus)) {
        throw new ConflictException(`Job card ${existing.jobCardNo} is already open for this PM schedule.`);
      }
    }
    const plan: any = schedule.pmPlan || (await this.findOnePlan(schedule.pmPlanId));
    const card = await this.createPmJobCard(
      schedule.machineId,
      `Preventive maintenance: ${plan.planName} (${plan.planCode}) due ${schedule.scheduledDate}`,
      plan.description || `Scheduled preventive maintenance from plan ${plan.planCode}.`,
      MaintenancePriority.MEDIUM,
      userId,
      ctx,
      adminReason,
    );
    await withTransaction(this.dataSource, async (manager) => {
      await manager.query(`UPDATE maintenance_pm_schedules SET generated_job_card_id = $2 WHERE id = $1`, [scheduleId, card.id]);
      await this.auditTx(manager, erpUserId, ctx, {
        action: 'PM_SCHEDULE_JOB_CARD_RAISED',
        targetType: 'maintenance_pm_schedules',
        targetId: scheduleId,
        targetName: schedule.scheduledDate,
        details: `Job card ${card.jobCardNo} raised for PM plan ${plan.planCode} due ${schedule.scheduledDate}.`,
      });
    });
    return card;
  }

  /** Active component runs at WARNING (>= 85 %) or CRITICAL (>= 100 %) life, with any PM job card already raised. */
  async componentLifeAlarms(companyId: string, opts: { machineId?: string; level?: string } = {}): Promise<any[]> {
    if (!this.toolLifecycle) return [];
    const res = await this.toolLifecycle.activeTools(companyId, { machineId: opts.machineId, limit: 500 });
    const wanted = opts.level && RAISABLE_ALARM_LEVELS.includes(opts.level) ? [opts.level] : RAISABLE_ALARM_LEVELS;
    const rows = (res.data || []).filter((r: any) => wanted.includes(r.alarmLevel));
    rows.sort((a: any, b: any) => (b.lifeProgressPct ?? 0) - (a.lifeProgressPct ?? 0));
    return rows;
  }

  /**
   * Raise a PREVENTIVE job card for a component run whose life is at WARNING
   * or CRITICAL. A run gets at most one open PM card, and the one-active-card
   * rule on the machine still applies (Administrator override with a reason).
   */
  async raiseComponentPmJobCard(
    changeId: string,
    userId: string,
    ctx?: MaintenanceActorContext,
    opts: { adminReason?: string; auto?: boolean } = {},
  ): Promise<MaintenanceJobCard> {
    const erpUserId = await this.userResolver.resolve(userId);
    const runRows = await this.dataSource.query(
      `SELECT cc.id, cc.company_id, cc.machine_id, cc.component_id, cc.pm_job_card_id, cc.closed_at, cc.is_active
         FROM component_changes cc WHERE cc.id = $1`,
      [changeId],
    );
    const run = runRows?.[0];
    if (!run || run.is_active === false) throw new NotFoundException(`Component run '${changeId}' not found`);
    if (run.closed_at) throw new BadRequestException('This component run is already closed.');
    if (run.pm_job_card_id) {
      const existing = await this.jobCardRepo.findOne({ where: { id: run.pm_job_card_id } });
      if (existing && !FINISHED_JOB_CARD_STATUSES.includes(existing.currentStatus)) {
        throw new ConflictException(`Preventive maintenance job card ${existing.jobCardNo} is already open for this component.`);
      }
    }
    const alarms = this.toolLifecycle
      ? (await this.toolLifecycle.activeTools(run.company_id, { machineId: run.machine_id, componentId: run.component_id, limit: 500 })).data
      : [];
    const life: any = (alarms || []).find((r: any) => r.id === changeId);
    if (!life || !RAISABLE_ALARM_LEVELS.includes(life.alarmLevel)) {
      throw new BadRequestException('Component life is below the 85% warning level, so a preventive maintenance job card is not due yet.');
    }
    const comp = life.component || {};
    const unit = life.lifeUnit || 'PCS';
    const fmt = (n: any) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const critical = life.alarmLevel === 'CRITICAL';
    const complaint = `${critical ? 'Life reached - replace component' : 'Component life due soon'}: ${comp.componentName || comp.componentCode || 'Component'} (${life.lifeProgressPct}% of target life)`;
    const description =
      `Usage-based preventive maintenance for ${comp.componentCode || ''} ${comp.componentName || ''}`.trim() +
      `. Used ${fmt(life.usedByInstalled)} ${unit} of ${fmt(comp.expectedLifeQuantity)} ${unit} target life` +
      (life.installedToolCode ? `; installed tool ${life.installedToolCode}` : '') +
      (opts.auto ? '. Raised automatically when the component reached its target life.' : '.');
    const card = await this.createPmJobCard(
      run.machine_id,
      complaint,
      description,
      critical ? MaintenancePriority.HIGH : MaintenancePriority.MEDIUM,
      userId,
      ctx,
      opts.adminReason,
    );
    await withTransaction(this.dataSource, async (manager) => {
      await manager.query(`UPDATE component_changes SET pm_job_card_id = $2, pm_raised_at = NOW() WHERE id = $1`, [changeId, card.id]);
      await this.auditTx(manager, erpUserId, ctx, {
        action: opts.auto ? 'COMPONENT_PM_JOB_CARD_AUTO_RAISED' : 'COMPONENT_PM_JOB_CARD_RAISED',
        targetType: 'component_changes',
        targetId: changeId,
        targetName: comp.componentCode || null,
        details: `Job card ${card.jobCardNo} raised at ${life.lifeProgressPct}% life (${fmt(life.usedByInstalled)} / ${fmt(comp.expectedLifeQuantity)} ${unit}).`,
      });
    });
    return card;
  }

  /**
   * Auto-trigger: after production is posted on a machine, raise a PM job card
   * for every component run that reached 100 % life, has "Auto-raise PM job
   * card" switched on, and has no PM card yet. Never overrides the
   * one-active-card rule; failures are logged and never block production.
   */
  async autoRaiseComponentPm(companyId: string, machineId: string, userId: string): Promise<string[]> {
    if (!this.toolLifecycle || !machineId) return [];
    const raised: string[] = [];
    try {
      const rows = await this.componentLifeAlarms(companyId, { machineId, level: 'CRITICAL' });
      for (const r of rows) {
        if (!r.autoPmOnLifeEnd || r.pmJobCardId) continue;
        try {
          const card = await this.raiseComponentPmJobCard(r.id, userId, undefined, { auto: true });
          raised.push(card.jobCardNo);
        } catch (err: any) {
          this.logger.warn(`Auto PM job card skipped for component run ${r.id}: ${err?.message || err}`);
        }
      }
    } catch (err: any) {
      this.logger.warn(`Auto PM scan failed for machine ${machineId}: ${err?.message || err}`);
    }
    return raised;
  }
}
