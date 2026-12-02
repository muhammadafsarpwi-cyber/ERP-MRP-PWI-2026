import { ToolLifecycleService } from './tool-lifecycle.service';
import { ComponentChange, ToolLifecycleStatus } from '../entities/component-change.entity';
import { MachineComponent } from '../entities/machine-component.entity';
import { Machine } from '../../production/entities/machine.entity';
import { Item } from '../../item/entities/item.entity';
import { slotKey } from '../../store/services/store-posting.util';

/**
 * H2: Store Issue Note -> machine tool runs.
 * One open run per machine + item + slot; each new issue closes the open run
 * with its final production and starts Run #N+1, under a machine row lock,
 * inside the caller's transaction.
 */
describe('ToolLifecycleService - SIN tool runs per machine + slot (H2)', () => {
  const COMPANY = 'company-1';
  const machine = { id: 'machine-1', companyId: COMPANY, machineCode: 'SPK-01', isActive: true };

  let service: ToolLifecycleService;
  let em: any;
  let runs: any[];
  let counter: number;
  let machineLocks: number;
  let runLocks: number;
  let nextId: number;

  const matchRuns = (state: { wheres: string[]; params: any }) =>
    runs.filter(
      (r) =>
        r.companyId === state.params.companyId &&
        r.machineId === state.params.machineId &&
        r.componentId === state.params.componentId &&
        r.isActive &&
        slotKey(r.slotLabel) === state.params.key &&
        (state.wheres.some((w) => w.includes('closed_at IS NULL')) ? r.closedAt == null : true),
    );

  const queryBuilder = (entity: any) => {
    const state = { wheres: [] as string[], params: {} as any, lock: false };
    const qb: any = {
      setLock: () => {
        state.lock = true;
        if (entity === Machine) machineLocks += 1;
        if (entity === ComponentChange) runLocks += 1;
        return qb;
      },
      where: (sql: string, p?: any) => {
        state.wheres.push(sql);
        Object.assign(state.params, p || {});
        return qb;
      },
      select: () => qb,
      addSelect: () => qb,
      getOne: async () => (entity === Machine ? machine : matchRuns(state)[0] ?? null),
      getRawOne: async () => {
        const found = matchRuns(state);
        return { maxRun: Math.max(0, ...found.map((r) => r.runNumber || 0)), cnt: found.length };
      },
    };
    qb.andWhere = qb.where;
    return qb;
  };

  const issue = (n: number, lines: any[], referenceDocument: string | null = null) =>
    service.handlePostedMaterialIssue({
      companyId: COMPANY,
      issueId: `sin-${n}`,
      issueNumber: `SIN-${n}`,
      issueDate: `2026-11-0${n}`,
      referenceDocument,
      lines,
      userId: 'u-1',
      manager: em,
    });

  const belt = (extra: any = {}) => ({ itemId: 'belt-1', quantity: 1, uomId: 'uom-pcs', machineId: 'machine-1', ...extra });
  const runsFor = (slot: string | null) =>
    runs.filter((r) => slotKey(r.slotLabel) === slotKey(slot)).sort((a, b) => a.runNumber - b.runNumber);

  beforeEach(() => {
    runs = [];
    counter = 0;
    machineLocks = 0;
    runLocks = 0;
    nextId = 0;
    const repos = new Map<any, any>([
      [Machine, { createQueryBuilder: () => queryBuilder(Machine) }],
      [
        ComponentChange,
        {
          createQueryBuilder: () => queryBuilder(ComponentChange),
          create: (r: any) => ({ ...r }),
          save: async (r: any) => {
            if (!r.id) {
              r.id = `run-${++nextId}`;
              runs.push(r);
            }
            return r;
          },
        },
      ],
      [
        MachineComponent,
        {
          findOne: async () => ({ id: 'comp-belt', companyId: COMPANY, itemId: 'belt-1', machineIds: ['machine-1'] }),
          save: async (c: any) => c,
          create: (c: any) => c,
        },
      ],
      [Item, { findOne: async () => ({ id: 'belt-1', itemCode: 'SP-216021', name: 'Spoke Belt', baseUomId: 'uom-pcs' }) }],
    ]);
    em = {
      getRepository: (entity: any) => repos.get(entity),
      query: jest.fn(async (sql: string) => (sql.includes('SUM(actual_quantity)') ? [{ counter_value: String(counter) }] : [])),
    };
    service = Object.create(ToolLifecycleService.prototype);
    Object.assign(service as any, {
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
      changeRepo: { manager: em },
      machineRepo: repos.get(Machine),
    });
    (service as any).resolveToolSnapshotCost = jest.fn().mockResolvedValue(450);
  });

  it('Run #1 -> #2 -> #3 on the same machine + slot, each closed with its final lifetime production', async () => {
    await issue(1, [belt({ slotLabel: 'Belt Slot 1' })]);
    counter = 1000;
    await issue(2, [belt({ slotLabel: 'Belt Slot 1' })]);
    counter = 2500;
    const res = await issue(3, [belt({ slotLabel: 'belt slot 1' })]);

    const slotRuns = runsFor('Belt Slot 1');
    expect(slotRuns.map((r) => r.runNumber)).toEqual([1, 2, 3]);
    expect(slotRuns[0]).toEqual(expect.objectContaining({ lifecycleStatus: ToolLifecycleStatus.CLOSED, productionSincePrevious: '1000' }));
    expect(slotRuns[0].closedAt).toBeInstanceOf(Date);
    expect(slotRuns[1]).toEqual(expect.objectContaining({ lifecycleStatus: ToolLifecycleStatus.CLOSED, productionSincePrevious: '1500' }));
    expect(slotRuns[2]).toEqual(
      expect.objectContaining({
        lifecycleStatus: ToolLifecycleStatus.ACTIVE,
        closedAt: null,
        productionCounterAfter: '2500',
        newToolCode: 'SP-216021 · belt slot 1 · Run #3',
        storeIssueId: 'sin-3',
        changeDate: '2026-11-03',
      }),
    );
    expect(res.runs).toEqual([{ machineId: 'machine-1', itemId: 'belt-1', slotLabel: 'belt slot 1', runNumber: 3, closedRunNumber: 2 }]);
    expect(runs.filter((r) => r.closedAt == null)).toHaveLength(1);
  });

  it('locks the machine row and the open run before closing and numbering (no colliding Run #)', async () => {
    await issue(1, [belt({ slotLabel: 'Belt Slot 1' })]);
    await issue(2, [belt({ slotLabel: 'Belt Slot 1' })]);
    expect(machineLocks).toBe(2);
    expect(runLocks).toBe(2);
  });

  it('keeps an independent Run # sequence per slot and splits a quantity of 2 into two positions', async () => {
    await issue(1, [belt({ slotLabel: 'Belt Slot 1' })]);
    counter = 800;
    await issue(2, [belt({ quantity: 2, slotLabel: 'Belt Slot' })]);

    expect(runsFor('Belt Slot 1').map((r) => [r.runNumber, r.lifecycleStatus])).toEqual([
      [1, ToolLifecycleStatus.CLOSED],
      [2, ToolLifecycleStatus.ACTIVE],
    ]);
    expect(runsFor('Belt Slot 2').map((r) => [r.runNumber, r.lifecycleStatus])).toEqual([[1, ToolLifecycleStatus.ACTIVE]]);
    expect(runs.filter((r) => r.closedAt == null)).toHaveLength(2);
  });

  it('a run without a slot (whole machine) never closes a slotted run', async () => {
    await issue(1, [belt({ slotLabel: 'Belt Slot 1' })]);
    await issue(2, [belt()]);
    expect(runsFor('Belt Slot 1')[0].closedAt).toBeNull();
    expect(runsFor(null).map((r) => r.runNumber)).toEqual([1]);
  });

  it('falls back to the legacy "Machine: CODE" header when lines carry no machine', async () => {
    const res = await issue(1, [{ itemId: 'belt-1', quantity: 1, uomId: 'uom-pcs' }], 'Machine: SPK-01 — Spoke Machine SPK-01');
    expect(res.startedCount).toBe(1);
    expect(runs[0].machineId).toBe('machine-1');
  });

  it('starts nothing for lines that are not issued to a machine', async () => {
    const res = await issue(1, [{ itemId: 'belt-1', quantity: 1, uomId: 'uom-pcs', machineId: null }], 'General / Plant Allocation');
    expect(res.startedCount).toBe(0);
    expect(runs).toHaveLength(0);
  });

  it('Life History reports frozen totals for closed runs and the live cumulative total for active runs', async () => {
    em.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM component_changes cc')) {
        return [
          {
            id: 'run-1', machine_id: 'machine-1', machine_code: 'SPK-01', machine_name: 'Spoke 1', item_id: 'belt-1',
            item_code: 'SP-216021', item_name: 'Spoke Belt', slot_label: 'Belt Slot 1', run_number: 1,
            change_date: '2026-11-01', closed_at: '2026-11-02T10:00:00.000Z', lifecycle_status: 'CLOSED',
            production_counter_after: '0', accumulated_life_before_current_session: '1000', production_since_previous: '1000',
            store_issue_id: 'sin-1', issue_number: 'SIN-1', reason: 'Replaced by new issue SIN-2', production_uom: 'PCS',
          },
          {
            id: 'run-2', machine_id: 'machine-1', machine_code: 'SPK-01', machine_name: 'Spoke 1', item_id: 'belt-1',
            item_code: 'SP-216021', item_name: 'Spoke Belt', slot_label: 'Belt Slot 1', run_number: 2,
            change_date: '2026-11-02', closed_at: null, lifecycle_status: 'ACTIVE',
            production_counter_after: '1000', accumulated_life_before_current_session: '0', production_since_previous: '0',
            store_issue_id: 'sin-2', issue_number: 'SIN-2', reason: 'Issued via SIN-2', production_uom: 'PCS',
          },
        ];
      }
      if (sql.includes('actual_quantity')) return [{ machine_id: 'machine-1', counter_value: '1800' }];
      return [];
    });

    const res = await service.runHistory(COMPANY, {});
    expect(res.summary).toEqual({ runs: 2, active: 1, closed: 1, machines: 1 });
    expect(res.data.map((d) => [d.runNumber, d.status, d.totalProduction, d.productionUom])).toEqual([
      [1, 'CLOSED', 1000, 'PCS'],
      [2, 'ACTIVE', 800, 'PCS'],
    ]);
  });
});
