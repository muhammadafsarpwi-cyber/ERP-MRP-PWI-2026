import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ToolLifecycleService, ToolRunActorContext } from './tool-lifecycle.service';
import { ComponentChange, ToolLifecycleStatus } from '../entities/component-change.entity';
import { Machine } from '../../production/entities/machine.entity';

/**
 * Administrator overrides on machine tooling runs: close / reopen / void / edit.
 * Machine row locked, mandatory reason, activity_logs row in the same transaction.
 */
describe('ToolLifecycleService - Administrator tool-run overrides', () => {
  const COMPANY = 'company-1';
  const admin: ToolRunActorContext = { userId: 'admin-1', isAdmin: true };
  const user: ToolRunActorContext = { userId: 'user-1', isAdmin: false };
  const machine = { id: 'machine-1', companyId: COMPANY, machineCode: 'SPK-01', isActive: true };

  let service: ToolLifecycleService;
  let em: any;
  let runs: any[];
  let counter: number;
  let machineLocks: number;
  let audits: any[][];

  const run = (n: number, extra: any = {}) => ({
    id: `run-${n}`,
    companyId: COMPANY,
    machineId: 'machine-1',
    componentId: 'comp-1',
    slotLabel: 'Base 1',
    runNumber: n,
    newToolCode: `SP-1 · Base 1 · Run #${n}`,
    changeDate: '2026-11-01',
    productionCounterAfter: '100',
    accumulatedLifeBeforeCurrentSession: '0',
    mountingSessions: [{ sessionNo: 1, machineId: 'machine-1', mountedAt: '2026-11-01', startCounter: 100, sessionProduction: 0, action: 'MOUNTED' }],
    lifecycleStatus: ToolLifecycleStatus.ACTIVE,
    closedAt: null,
    isActive: true,
    remarks: null,
    ...extra,
  });

  const runQb = () => {
    const state: { wheres: string[]; params: any } = { wheres: [], params: {} };
    const qb: any = {
      setLock: () => qb,
      where: (s: string, p?: any) => {
        state.wheres.push(s);
        Object.assign(state.params, p || {});
        return qb;
      },
      orderBy: () => qb,
      addOrderBy: () => qb,
      getOne: async () => {
        let list = runs.filter((r) => r.isActive && r.companyId === COMPANY);
        if (state.params.runId) list = list.filter((r) => r.id === state.params.runId);
        if (state.params.componentId) list = list.filter((r) => r.componentId === state.params.componentId);
        if ('slot' in state.params) list = list.filter((r) => String(r.slotLabel || '').toUpperCase() === String(state.params.slot || '').toUpperCase());
        if (state.wheres.some((w) => w.includes('closed_at IS NULL'))) list = list.filter((r) => r.closedAt == null);
        if (state.wheres.some((w) => w.includes('closed_at IS NOT NULL'))) list = list.filter((r) => r.closedAt != null);
        if (state.params.excludeId) list = list.filter((r) => r.id !== state.params.excludeId);
        if (state.params.id) list = list.filter((r) => r.id !== state.params.id);
        if (state.params.n) list = list.filter((r) => r.runNumber === state.params.n);
        list.sort((a, b) => (b.runNumber || 0) - (a.runNumber || 0));
        return list[0] ?? null;
      },
    };
    qb.andWhere = qb.where;
    return qb;
  };

  beforeEach(() => {
    counter = 600;
    machineLocks = 0;
    audits = [];
    runs = [];
    const changeRepo = {
      findOne: jest.fn(async ({ where }: any) => runs.find((r) => r.id === where.id && (where.isActive === undefined || r.isActive === where.isActive)) ?? null),
      createQueryBuilder: jest.fn(() => runQb()),
      save: jest.fn(async (r: any) => {
        const i = runs.findIndex((x) => x.id === r.id);
        runs[i] = { ...r };
        return r;
      }),
    };
    const machineRepo = {
      createQueryBuilder: jest.fn(() => {
        const qb: any = { setLock: () => { machineLocks += 1; return qb; }, where: () => qb, getOne: async () => machine };
        return qb;
      }),
    };
    em = {
      query: jest.fn(async (sql: string, params: any[]) => {
        if (sql.includes('INSERT INTO activity_logs')) audits.push(params);
        if (sql.includes('counter_value')) return [{ counter_value: String(counter) }];
        return [];
      }),
      getRepository: jest.fn((entity: any) => (entity === ComponentChange ? changeRepo : entity === Machine ? machineRepo : {})),
      transaction: jest.fn(async (cb: any) => cb(em)),
    };
    service = Object.create(ToolLifecycleService.prototype);
    Object.assign(service as any, {
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
      changeRepo: { ...changeRepo, manager: em },
    });
  });

  it('is Administrator-only and needs a reason', async () => {
    runs = [run(1)];
    await expect(service.adminCloseRun(COMPANY, 'run-1', 'Belt broke', user)).rejects.toThrow(ForbiddenException);
    await expect(service.adminCloseRun(COMPANY, 'run-1', 'no', admin)).rejects.toThrow(/at least 5 characters/);
    expect(em.transaction).not.toHaveBeenCalled();
  });

  it('closes an active run with its final production, under a machine lock, with an audit row', async () => {
    runs = [run(1)];
    await service.adminCloseRun(COMPANY, 'run-1', 'Belt broke early', admin);
    const closed = runs[0];
    expect(closed.closedAt).toBeInstanceOf(Date);
    expect(closed.lifecycleStatus).toBe(ToolLifecycleStatus.CLOSED);
    expect(Number(closed.accumulatedLifeBeforeCurrentSession)).toBe(500);
    expect(closed.reason).toBe('Closed by Administrator: Belt broke early');
    expect(machineLocks).toBe(1);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toEqual(expect.arrayContaining(['ADMIN_OVERRIDE_CLOSE', 'MACHINE_TOOLING_RUN', 'run-1']));
  });

  it('reopens a closed run only when no other run is active on the same position', async () => {
    runs = [run(1, { closedAt: new Date(), lifecycleStatus: ToolLifecycleStatus.CLOSED }), run(2)];
    await expect(service.adminReopenRun(COMPANY, 'run-1', 'Closed by mistake', admin)).rejects.toThrow(/Run #2.*is active/);
    expect(audits).toHaveLength(0);

    runs = [
      run(1, {
        closedAt: new Date(),
        lifecycleStatus: ToolLifecycleStatus.CLOSED,
        accumulatedLifeBeforeCurrentSession: '500',
        mountingSessions: [{ sessionNo: 1, mountedAt: '2026-11-01', startCounter: 100, endCounter: 600, sessionProduction: 500, action: 'CLOSED', unmountedAt: 'x' }],
      }),
    ];
    await service.adminReopenRun(COMPANY, 'run-1', 'Closed by mistake', admin);
    expect(runs[0].closedAt).toBeNull();
    expect(runs[0].lifecycleStatus).toBe(ToolLifecycleStatus.ACTIVE);
    expect(Number(runs[0].accumulatedLifeBeforeCurrentSession)).toBe(0);
    expect(runs[0].mountingSessions[0].unmountedAt).toBeNull();
    expect(audits[0]).toEqual(expect.arrayContaining(['ADMIN_OVERRIDE_REOPEN']));
  });

  it('voids the active run and re-opens the run it replaced (Run #2 voided -> Run #1 active again)', async () => {
    runs = [
      run(1, {
        closedAt: new Date(),
        lifecycleStatus: ToolLifecycleStatus.CLOSED,
        accumulatedLifeBeforeCurrentSession: '300',
        mountingSessions: [{ sessionNo: 1, mountedAt: '2026-11-01', startCounter: 100, endCounter: 400, sessionProduction: 300, action: 'CLOSED', unmountedAt: 'x' }],
      }),
      run(2),
    ];
    const res = await service.adminVoidRun(COMPANY, 'run-2', 'Issued to wrong machine', admin);
    expect(runs[1].isActive).toBe(false);
    expect(runs[0].closedAt).toBeNull();
    expect(res.reopenedRun).toContain('Run #1');
    expect(audits[0]).toEqual(expect.arrayContaining(['ADMIN_OVERRIDE_DELETE', 'run-2']));
  });

  it('edits position and run number, refusing a duplicate run number', async () => {
    runs = [run(1, { closedAt: new Date(), lifecycleStatus: ToolLifecycleStatus.CLOSED }), run(2)];
    await expect(service.adminEditRun(COMPANY, 'run-2', { runNumber: 1 }, 'Renumber run', admin)).rejects.toThrow(/Run #1 already exists/);

    await service.adminEditRun(COMPANY, 'run-2', { slotLabel: 'Base 2', remarks: 'Corrected' }, 'Wrong position', admin);
    expect(runs[1].slotLabel).toBe('Base 2');
    expect(runs[1].remarks).toBe('Corrected');
    expect(String(audits[0][6])).toContain('position "Base 1" -> "Base 2"');
  });

  it('rejects an edit with no changes', async () => {
    runs = [run(1)];
    await expect(service.adminEditRun(COMPANY, 'run-1', { slotLabel: 'Base 1' }, 'Nothing really', admin)).rejects.toThrow(
      BadRequestException,
    );
  });
});
