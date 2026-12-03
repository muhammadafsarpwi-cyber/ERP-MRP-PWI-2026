import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { MaintenancePmService } from './maintenance-pm.service';
import { completePmForClosedJobCardTx, nextPmDate, toDateOnly } from './pm-completion.util';
import { scopeLookups } from '../guards/maintenance-company-scope.guard';
import { MachineService } from '../../machine/services/machine.service';

const ADMIN = { isAdmin: true, actor: { userId: '11111111-1111-1111-1111-111111111111' } as any };
const USER = { isAdmin: false };

function makeManager() {
  const queries: Array<{ sql: string; params: any[] }> = [];
  const saved: any[] = [];
  const manager: any = {
    query: jest.fn(async (sql: string, params: any[] = []) => {
      queries.push({ sql, params });
      return [];
    }),
    getRepository: jest.fn(() => ({ save: jest.fn(async (x: any) => { saved.push({ ...x }); return x; }) })),
  };
  return { manager, queries, saved };
}

function makePmService(opts: { schedule?: any; toolRows?: any[]; jobCard?: any; runRow?: any } = {}) {
  const { manager, queries, saved } = makeManager();
  const dataSource: any = {
    createQueryRunner: () => ({
      connect: jest.fn(), startTransaction: jest.fn(), commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(), release: jest.fn(), manager,
      isTransactionActive: true,
    }),
    query: jest.fn(async (sql: string) => {
      if (/FROM component_changes/.test(sql)) return opts.runRow ? [opts.runRow] : [];
      if (/FROM machines/.test(sql)) return [{ id: 'm1', company_id: 'c1', division_id: 'd1', section_id: 's1', machine_code: 'M-01' }];
      return [];
    }),
  };
  const scheduleRepo: any = { findOne: jest.fn(async () => opts.schedule ?? null) };
  const jobCardRepo: any = { findOne: jest.fn(async () => opts.jobCard ?? null) };
  const jobCardService: any = { create: jest.fn(async (dto: any) => ({ id: 'jc-new', jobCardNo: 'JC-0100', ...dto })) };
  const toolLifecycle: any = { activeTools: jest.fn(async () => ({ data: opts.toolRows || [] })) };
  const userResolver: any = { resolve: jest.fn(async () => 'erp-user') };
  const service = new MaintenancePmService(
    {} as any, scheduleRepo, jobCardRepo, { log: jest.fn() } as any, userResolver, dataSource, jobCardService, toolLifecycle,
  );
  return { service, queries, saved, jobCardService, toolLifecycle };
}

describe('Phase 2 - PM schedule completion and next due date', () => {
  it('moves the next PM date one frequency step forward', () => {
    const base = new Date(Date.UTC(2026, 0, 31));
    expect(toDateOnly(nextPmDate(base, 'WEEKLY', 2))).toBe('2026-02-14');
    expect(toDateOnly(nextPmDate(base, 'DAILY', 3))).toBe('2026-02-03');
    expect(toDateOnly(nextPmDate(new Date(Date.UTC(2026, 0, 15)), 'QUARTERLY', 1))).toBe('2026-04-15');
  });

  it('completes the schedule that raised a closed PM job card and updates next_due_date', async () => {
    const manager: any = {
      query: jest.fn(async (sql: string) =>
        /SELECT s.id/.test(sql) ? [{ id: 'sch1', pm_plan_id: 'plan1', frequency_type: 'MONTHLY', frequency_value: 1 }] : []),
    };
    const res = await completePmForClosedJobCardTx(manager, 'jc1', new Date(Date.UTC(2026, 2, 10)));
    expect(res).toEqual({ schedulesCompleted: 1, nextDueDates: ['2026-04-10'] });
    const sqls = manager.query.mock.calls.map((c: any[]) => c[0]);
    expect(sqls.some((q: string) => /UPDATE maintenance_pm_schedules SET status = 'COMPLETED'/.test(q))).toBe(true);
    expect(manager.query.mock.calls.some((c: any[]) => /next_due_date/.test(c[0]) && c[1][1] === '2026-04-10')).toBe(true);
  });
});

describe('Phase 2 - Administrator authority on PM schedules (H3 / H4)', () => {
  const schedule = { id: 'sch1', pmPlanId: 'plan1', machineId: 'm1', scheduledDate: '2026-03-01', status: 'COMPLETED', generatedJobCardId: null };

  it('only an Administrator can reopen, and a reason is mandatory and audited', async () => {
    const { service, queries } = makePmService({ schedule: { ...schedule } });
    await expect(service.reopenSchedule('sch1', 'valid reason', 'u', USER)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.reopenSchedule('sch1', 'no', 'u', ADMIN)).rejects.toBeInstanceOf(BadRequestException);
    const out: any = await service.reopenSchedule('sch1', 'PM was not actually done', 'u', ADMIN);
    expect(out.status).toBe('SCHEDULED');
    const log = queries.find((q) => /INSERT INTO activity_logs/.test(q.sql));
    expect(log?.params[2]).toBe('ADMIN_PM_SCHEDULE_REOPENED');
    expect(String(log?.params[6])).toContain('Reason: PM was not actually done');
  });

  it('cancelling a completed schedule needs an Administrator; edit date is Administrator-only', async () => {
    const { service } = makePmService({ schedule: { ...schedule } });
    await expect(service.cancelSchedule('sch1', 'duplicate schedule', 'u', USER)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.adminUpdateSchedule('sch1', { scheduledDate: '2026-04-01', reason: 'moved by plant' }, 'u', USER)).rejects.toBeInstanceOf(ForbiddenException);
    const edited: any = await service.adminUpdateSchedule('sch1', { scheduledDate: '2026-04-01', reason: 'moved by plant' }, 'u', ADMIN);
    expect(edited.scheduledDate).toBe('2026-04-01');
  });

  it('deleting a schedule that raised a job card is blocked for users and allowed for an Administrator with a reason', async () => {
    const raised = { ...schedule, status: 'SCHEDULED', generatedJobCardId: 'jc1' };
    const a = makePmService({ schedule: { ...raised } });
    await expect(a.service.removeSchedule('sch1', 'u', 'not needed', USER)).rejects.toBeInstanceOf(BadRequestException);
    const b = makePmService({ schedule: { ...raised } });
    await expect(b.service.removeSchedule('sch1', 'u', undefined, ADMIN)).rejects.toBeInstanceOf(BadRequestException);
    const c = makePmService({ schedule: { ...raised } });
    const out: any = await c.service.removeSchedule('sch1', 'u', 'raised by mistake', ADMIN);
    expect(out.deletedAt).toBeInstanceOf(Date);
    expect(c.queries.find((q) => /activity_logs/.test(q.sql))?.params[2]).toBe('ADMIN_PM_SCHEDULE_DELETED');
  });

  it('raises a PREVENTIVE job card for a PM schedule and links it', async () => {
    const { service, jobCardService, queries } = makePmService({
      schedule: { ...schedule, status: 'SCHEDULED', pmPlan: { planCode: 'PM-01', planName: 'Monthly lube' } },
    });
    const card = await service.raiseScheduleJobCard('sch1', 'u');
    expect(card.jobCardNo).toBe('JC-0100');
    expect(jobCardService.create.mock.calls[0][0]).toMatchObject({ maintenanceType: 'PREVENTIVE', machineId: 'm1' });
    expect(queries.some((q) => /generated_job_card_id = \$2/.test(q.sql) && q.params[1] === 'jc-new')).toBe(true);
  });
});

describe('Phase 2 - usage-based component PM job card (H2)', () => {
  const run = { id: 'cc1', company_id: 'c1', machine_id: 'm1', component_id: 'k1', pm_job_card_id: null, closed_at: null, is_active: true };
  const lifeRow = (level: string, pct: number) => ({
    id: 'cc1', alarmLevel: level, lifeProgressPct: pct, usedByInstalled: pct * 10, lifeUnit: 'KG',
    component: { componentCode: 'BRG-6204', componentName: 'Bearing 6204', expectedLifeQuantity: 1000 }, autoPmOnLifeEnd: true,
  });

  it('refuses below the 85% warning level', async () => {
    const { service } = makePmService({ runRow: run, toolRows: [lifeRow('OK', 50)] });
    await expect(service.raiseComponentPmJobCard('cc1', 'u')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('raises a HIGH priority PREVENTIVE card at Life Reached and links it to the run', async () => {
    const { service, jobCardService, queries } = makePmService({ runRow: run, toolRows: [lifeRow('CRITICAL', 104)] });
    await service.raiseComponentPmJobCard('cc1', 'u');
    const dto = jobCardService.create.mock.calls[0][0];
    expect(dto).toMatchObject({ maintenanceType: 'PREVENTIVE', priority: 'HIGH' });
    expect(dto.complaint).toContain('Life reached - replace component');
    expect(dto.description).toContain('KG');
    expect(queries.some((q) => /pm_job_card_id = \$2/.test(q.sql))).toBe(true);
  });

  it('never duplicates an open PM job card for the same run', async () => {
    const { service } = makePmService({
      runRow: { ...run, pm_job_card_id: 'jc9' },
      jobCard: { id: 'jc9', jobCardNo: 'JC-0009', currentStatus: 'IN_PROGRESS' },
      toolRows: [lifeRow('CRITICAL', 120)],
    });
    await expect(service.raiseComponentPmJobCard('cc1', 'u')).rejects.toBeInstanceOf(ConflictException);
  });

  it('auto-raise only acts on components with auto-PM switched on and no PM card yet', async () => {
    const { service, jobCardService } = makePmService({
      runRow: run,
      toolRows: [lifeRow('CRITICAL', 101), { ...lifeRow('CRITICAL', 130), id: 'cc2', autoPmOnLifeEnd: false }],
    });
    const raised = await service.autoRaiseComponentPm('c1', 'm1', 'u');
    expect(raised).toEqual(['JC-0100']);
    expect(jobCardService.create).toHaveBeenCalledTimes(1);
  });
});

describe('Phase 2 - company scoping of Maintenance records (H5)', () => {
  it('looks up the owning company for each record type', () => {
    expect(scopeLookups('job_card', 'master-data/maintenance/job-cards/:id', { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' })[0].sql).toContain('maintenance_job_cards');
    expect(scopeLookups('pm', 'master-data/maintenance/pm/schedules/:id/cancel', { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' })[0].sql).toContain('maintenance_pm_schedules');
    expect(scopeLookups('pm', 'master-data/maintenance/pm/plans/:id', { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' })[0].sql).toContain('maintenance_pm_plans');
    expect(scopeLookups('pm', 'master-data/maintenance/pm/component-life/:id/raise-job-card', { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' })[0].sql).toContain('component_changes');
    expect(scopeLookups('job_card', 'x/machine/:machineId/parts-history', { machineId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' })[0].sql).toContain('FROM machines');
    expect(scopeLookups('job_card', 'x/:id', { id: 'not-a-uuid' })).toEqual([]);
  });
});

describe('Phase 2 - Administrator authority on Machines (H3)', () => {
  function makeMachineService(refs: number) {
    const svc: any = Object.create(MachineService.prototype);
    const machine = { id: 'm1', machineCode: 'M-01', isActive: true, status: 'ACTIVE', companyId: 'c1' };
    svc.logger = { warn: jest.fn() };
    svc.machineRepo = {
      findOne: jest.fn(async () => ({ ...machine })),
      save: jest.fn(async (x: any) => x),
      manager: { query: jest.fn(async () => []) },
    };
    svc.productionEntryRepo = { count: jest.fn(async () => refs) };
    return svc as any;
  }

  it('blocks deleting a machine with production history for a normal user', async () => {
    const svc = makeMachineService(4);
    await expect(svc.remove('m1', 'c1', 'u', USER, 'old machine')).rejects.toBeInstanceOf(ConflictException);
  });

  it('lets an Administrator delete it with a mandatory reason, audited', async () => {
    const svc = makeMachineService(4);
    await expect(svc.remove('m1', 'c1', 'u', ADMIN)).rejects.toBeInstanceOf(BadRequestException);
    await svc.remove('m1', 'c1', 'u', ADMIN, 'machine scrapped');
    const [, params] = svc.machineRepo.manager.query.mock.calls.at(-1);
    expect(params[2]).toBe('ADMIN_MACHINE_DELETED');
    expect(String(params[6])).toContain('Reason: machine scrapped');
  });

  it('restore is Administrator-only', async () => {
    const svc = makeMachineService(0);
    await expect(svc.restore('m1', 'c1', 'u', USER, 'back in service')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
