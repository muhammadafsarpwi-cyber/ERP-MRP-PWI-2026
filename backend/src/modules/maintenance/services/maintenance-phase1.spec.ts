import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { MaintenanceJobCardService } from './maintenance-job-card.service';
import { MaintenanceJobCard } from '../entities/maintenance-job-card.entity';
import { MaintenanceJobCardPart } from '../entities/maintenance-job-card-part.entity';
import { MaintenanceJobCardWorkLog } from '../entities/maintenance-job-card-work-log.entity';
import { MaintenanceJobCardStatusHistory } from '../entities/maintenance-job-card-status-history.entity';
import { JobCardStatus } from '../enums';
import { syncMachineMaintenanceStatus, getMachineBreakdownState } from './machine-breakdown.util';
import { computeJobCardTimeMetrics } from './job-card-time-metrics.util';

/**
 * Maintenance Phase 1:
 *  C1 - spare parts reach the machine only through Store (posted SIN, linked SIN, or a request line).
 *  C2 - removing a part / cancelling / deleting a card reverses Store stock + GL atomically;
 *       closed and cancelled cards are locked except for an Administrator with a reason.
 *  C3 - breakdown job cards drive machine status; production is guarded on breakdown days.
 */
describe('MaintenanceJobCardService - Phase 1 (C1 / C2 / C3)', () => {
  const ADMIN = { isAdmin: true, actor: { userId: 'erp-admin', email: 'admin@example.test' } };
  const USER = { isAdmin: false };
  const ITEM = '11111111-1111-4111-8111-111111111111';
  const STORE = '22222222-2222-4222-8222-222222222222';
  const LINE = '33333333-3333-4333-8333-333333333333';

  let service: MaintenanceJobCardService;
  let storeService: any;
  let manager: any;
  let repos: Map<any, any>;
  let queries: Array<{ sql: string; params: any[] }>;
  let card: any;
  let queryHandler: (sql: string, params: any[]) => any;

  const makeRepo = () => ({
    findOne: jest.fn().mockResolvedValue(null),
    find: jest.fn().mockResolvedValue([]),
    save: jest.fn().mockImplementation(async (r: any) => ({ id: r.id || 'new-id', ...r })),
    update: jest.fn().mockResolvedValue({}),
    create: jest.fn().mockImplementation((r: any) => r),
    createQueryBuilder: jest.fn().mockImplementation(() => ({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockImplementation(async () => ({ ...card })),
    })),
  });

  beforeEach(() => {
    card = {
      id: 'jc-1',
      jobCardNo: 'JC-202612-0001',
      companyId: 'co-1',
      machineId: 'm-1',
      divisionId: 'd-1',
      sectionId: 's-1',
      assignedDepartmentId: 'dep-1',
      currentStatus: JobCardStatus.IN_PROGRESS,
    };
    queries = [];
    queryHandler = (sql: string) => {
      if (sql.includes('FROM items')) return [{ ok: true, label: 'BRG-6205', name: 'Bearing 6205', item_code: 'BRG-6205', uom_id: 'uom-1', uom_code: 'Pcs' }];
      return [];
    };
    repos = new Map();
    const repo = (e: any) => {
      if (!repos.has(e)) repos.set(e, makeRepo());
      return repos.get(e);
    };
    manager = {
      getRepository: jest.fn().mockImplementation(repo),
      save: jest.fn().mockImplementation(async (r: any) => r),
      create: jest.fn().mockImplementation((_e: any, r: any) => r),
      query: jest.fn().mockImplementation(async (sql: string, params: any[] = []) => {
        queries.push({ sql, params });
        return queryHandler(sql, params);
      }),
    };
    const runner = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      isTransactionActive: true,
      manager,
    };
    const dataSource: any = {
      createQueryRunner: () => runner,
      query: manager.query,
      manager,
    };
    storeService = {
      issueForMaintenanceTx: jest.fn().mockResolvedValue({
        issueId: 'sin-1',
        issueNumber: 'SIN-20261202-1001',
        lineId: 'sin-line-1',
        warehouseId: 'wh-1',
        uomId: 'uom-1',
        unitCost: 1250,
        totalCost: 2500,
      }),
      reverseMaintenanceIssueTx: jest.fn().mockResolvedValue(true),
      findLinkableIssueLinesForMachine: jest.fn().mockResolvedValue([]),
    };
    const userResolver = { resolve: jest.fn().mockResolvedValue('erp-user') };
    const technicianMaster = makeRepo();
    service = new MaintenanceJobCardService(
      makeRepo() as any, makeRepo() as any, makeRepo() as any, makeRepo() as any, makeRepo() as any, makeRepo() as any,
      makeRepo() as any, makeRepo() as any, makeRepo() as any, makeRepo() as any, makeRepo() as any, makeRepo() as any,
      makeRepo() as any, makeRepo() as any, technicianMaster as any, makeRepo() as any,
      dataSource, { log: jest.fn() } as any, {} as any, userResolver as any, { emit: jest.fn() } as any, {} as any,
      storeService,
    );
    (service as any).maintenanceTechnicianRepoMock = technicianMaster;
    jest.spyOn(service, 'findOne').mockImplementation(async () => ({ ...card }) as any);
  });

  const audits = () => queries.filter((q) => q.sql.includes('INSERT INTO activity_logs')).map((q) => q.params[2]);

  // ---------------------------------------------------------------- C1
  describe('C1 - spare parts through Store', () => {
    it('requires a Store Item and a Store; no raw warehouse id path', async () => {
      await expect(service.addPart('jc-1', { quantity: 1, partName: 'Bearing' } as any, 'u', USER)).rejects.toThrow(
        'Select a Store Item',
      );
      await expect(
        service.addPart('jc-1', { quantity: 1, itemId: ITEM, issuedFrom: STORE } as any, 'u', USER),
      ).rejects.toThrow('Select the Store');
      expect(storeService.issueForMaintenanceTx).not.toHaveBeenCalled();
    });

    it('rejects an item that is not a Store Item', async () => {
      queryHandler = (sql) => (sql.includes('FROM items') ? [{ ok: false, label: 'RM-PVC' }] : []);
      await expect(
        service.addPart('jc-1', { quantity: 1, itemId: ITEM, storeId: STORE } as any, 'u', USER),
      ).rejects.toThrow('is not a Store Item');
    });

    it('posts a Store Issue Note and records its valuation cost (not the typed cost)', async () => {
      const part: any = await service.addPart(
        'jc-1',
        { quantity: 2, itemId: ITEM, storeId: STORE, unitCost: 1 } as any,
        'u',
        USER,
      );
      expect(storeService.issueForMaintenanceTx).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ storeId: STORE, itemId: ITEM, quantity: 2, machineId: 'm-1', jobCardNo: 'JC-202612-0001' }),
      );
      expect(part).toEqual(
        expect.objectContaining({
          issueSource: 'SIN',
          storeIssueId: 'sin-1',
          storeIssueLineId: 'sin-line-1',
          issuedFrom: 'wh-1',
          unitCost: 1250,
          totalCost: 2500,
        }),
      );
      expect(audits()).toContain('JOB_CARD_PART_ADDED');
    });

    it('links an existing SIN line issued to the machine without a second stock deduction', async () => {
      storeService.findLinkableIssueLinesForMachine.mockResolvedValue([
        { lineId: LINE, issueId: 'sin-9', issueNumber: 'SIN-9', storeId: STORE, itemId: ITEM, itemCode: 'BRG', itemName: 'Bearing', quantity: 3, uomId: 'uom-1', uomCode: 'Pcs', unitCost: 100, totalCost: 300 },
      ]);
      const part: any = await service.addPart('jc-1', { quantity: 1, storeIssueLineId: LINE } as any, 'u', USER);
      expect(storeService.findLinkableIssueLinesForMachine).toHaveBeenCalledWith(manager, 'co-1', 'm-1', LINE);
      expect(storeService.issueForMaintenanceTx).not.toHaveBeenCalled();
      expect(part).toEqual(expect.objectContaining({ issueSource: 'LINKED_SIN', storeIssueLineId: LINE, quantity: 3, totalCost: 300 }));
    });

    it('refuses to link a SIN line that is not linkable (already linked / other machine)', async () => {
      await expect(service.addPart('jc-1', { quantity: 1, storeIssueLineId: LINE } as any, 'u', USER)).rejects.toThrow(
        'cannot be linked',
      );
    });

    it('records an out-of-stock part as a request line with no stock movement and no cost', async () => {
      const part: any = await service.addPart(
        'jc-1',
        { quantity: 1, itemId: ITEM, stockStatus: 'OUT_OF_STOCK', unitCost: 999 } as any,
        'u',
        USER,
      );
      expect(storeService.issueForMaintenanceTx).not.toHaveBeenCalled();
      expect(part).toEqual(expect.objectContaining({ issueSource: 'REQUESTED', unitCost: null, totalCost: null }));
    });

    it('never creates parts on Complete / Submit (unsaved parts are rejected)', async () => {
      await expect(
        (service as any).syncPartsListTx(manager, 'jc-1', [{ id: 'temp-123', partName: 'Shaft' }], 'erp-user'),
      ).rejects.toThrow('has not been saved on this job card');
    });

    it('records work logs as time only - no labour cost', async () => {
      const log: any = await service.addWorkLog(
        'jc-1',
        { workDescription: 'Replaced bearing', startedAt: '2026-12-02T08:00:00Z', endedAt: '2026-12-02T09:30:00Z' } as any,
        'u',
        USER,
      );
      expect(log.durationMinutes).toBe(90);
      expect(log).not.toHaveProperty('labourCost');
      expect(log).not.toHaveProperty('hourlyRate');
    });

    it('accepts raw material / fabricated material for a repair, and checks it with the material rule', async () => {
      await service.addPart('jc-1', { quantity: 1.5, itemId: ITEM, storeId: STORE } as any, 'u', USER);
      const check = queries.find((q) => q.sql.includes('FROM items'))!;
      expect(check.sql).toContain("'RAW_MATERIAL'");
      expect(check.sql).toContain("'SEMI_FINISHED'");
      expect(storeService.issueForMaintenanceTx).toHaveBeenCalled();
    });

    it('lists every part issued to the machine, including reversed lines, with SIN numbers', async () => {
      queryHandler = (sql) =>
        sql.includes('WHERE jc.machine_id = $1')
          ? [
              { id: 'p-1', jobCardNo: 'JC-1', partName: 'Bolt M12', quantity: '4', totalCost: '120', issueNumber: 'SIN-20261202-1001', reversedAt: null },
              { id: 'p-2', jobCardNo: 'JC-0', partName: 'Bearing', quantity: '1', totalCost: '1250', issueNumber: 'SIN-20261201-1002', reversedAt: new Date(), reversalReason: 'Wrong size' },
            ]
          : [];
      const history = await service.getMachinePartsHistory('m-1');
      expect(history).toHaveLength(2);
      expect(history[0]).toEqual(expect.objectContaining({ quantity: 4, totalCost: 120, issueNumber: 'SIN-20261202-1001', reversed: false }));
      expect(history[1].reversed).toBe(true);
      const sql = queries.find((q) => q.sql.includes('WHERE jc.machine_id = $1'))!.sql;
      expect(sql).not.toContain('p.deleted_at IS NULL');
    });

    it('rejects a work log that ends before it starts', async () => {
      await expect(
        service.addWorkLog('jc-1', { workDescription: 'x', startedAt: '2026-12-02T09:00:00Z', endedAt: '2026-12-02T08:00:00Z' } as any, 'u', USER),
      ).rejects.toThrow('End time cannot be earlier');
    });
  });

  // ---------------------------------------------------------------- C2
  describe('C2 - reversal and locking', () => {
    const sinPart = { id: 'p-1', jobCardId: 'jc-1', issueSource: 'SIN', storeIssueId: 'sin-1', partName: 'Bearing', partCode: 'BRG', quantity: 2 };

    beforeEach(() => {
      (service as any).partRepo.findOne = jest.fn().mockResolvedValue({ ...sinPart });
    });

    it('removing a SIN part reverses the Store Issue Note and keeps the part as a reversed record', async () => {
      repos.set(MaintenanceJobCardPart, { ...makeRepo(), findOne: jest.fn().mockResolvedValue({ ...sinPart }) });
      await service.removePart('jc-1', 'p-1', 'u', 'Wrong bearing size', USER);
      expect(storeService.reverseMaintenanceIssueTx).toHaveBeenCalledWith(
        manager,
        'sin-1',
        'Wrong bearing size',
        expect.objectContaining({ userId: 'erp-user' }),
        'JC-202612-0001',
      );
      expect(repos.get(MaintenanceJobCardPart).update).toHaveBeenCalledWith(
        'p-1',
        expect.objectContaining({ deletedBy: 'erp-user', reversedBy: 'erp-user', reversalReason: 'Wrong bearing size' }),
      );
      expect(audits()).toContain('JOB_CARD_PART_REMOVED');
    });

    it('unlinking a linked SIN line does not cancel the Store document', async () => {
      repos.set(MaintenanceJobCardPart, {
        ...makeRepo(),
        findOne: jest.fn().mockResolvedValue({ ...sinPart, issueSource: 'LINKED_SIN', storeIssueId: 'sin-9' }),
      });
      await service.removePart('jc-1', 'p-1', 'u', undefined, USER);
      expect(storeService.reverseMaintenanceIssueTx).not.toHaveBeenCalled();
    });

    it('a closed job card is locked for regular users', async () => {
      card.currentStatus = JobCardStatus.CLOSED;
      await expect(service.removePart('jc-1', 'p-1', 'u', 'reason here', USER)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.addPart('jc-1', { quantity: 1, itemId: ITEM, storeId: STORE } as any, 'u', USER),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.update('jc-1', { complaint: 'x' } as any, 'u', USER)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('an Administrator needs a reason on a closed card, and the override is audited', async () => {
      card.currentStatus = JobCardStatus.CLOSED;
      repos.set(MaintenanceJobCardPart, { ...makeRepo(), findOne: jest.fn().mockResolvedValue({ ...sinPart }) });
      await expect(service.removePart('jc-1', 'p-1', 'u', '', ADMIN)).rejects.toBeInstanceOf(BadRequestException);
      await service.removePart('jc-1', 'p-1', 'u', 'Part returned unused', ADMIN);
      expect(storeService.reverseMaintenanceIssueTx).toHaveBeenCalled();
      expect(audits()).toContain('ADMIN_OVERRIDE_PART_REMOVE');
    });

    it('deleting a job card reverses every issued part and requires a reason', async () => {
      await expect(service.remove('jc-1', 'u', '', USER)).rejects.toThrow('Enter a reason');
      repos.set(MaintenanceJobCardPart, {
        ...makeRepo(),
        find: jest.fn().mockResolvedValue([{ ...sinPart }, { ...sinPart, id: 'p-2', storeIssueId: 'sin-2' }]),
      });
      await service.remove('jc-1', 'u', 'Duplicate job card', USER);
      expect(storeService.reverseMaintenanceIssueTx).toHaveBeenCalledTimes(2);
      expect(repos.get(MaintenanceJobCard).update).toHaveBeenCalledWith('jc-1', expect.objectContaining({ isActive: false, deletedBy: 'erp-user' }));
      expect(audits()).toContain('JOB_CARD_DELETED');
    });

    it('cancelling an in-progress card needs an Administrator; the parts are reversed', async () => {
      await expect(service.cancel('jc-1', 'u', 'Machine replaced', USER)).rejects.toBeInstanceOf(ForbiddenException);
      repos.set(MaintenanceJobCardPart, { ...makeRepo(), find: jest.fn().mockResolvedValue([{ ...sinPart }]) });
      await service.cancel('jc-1', 'u', 'Machine replaced', ADMIN);
      expect(storeService.reverseMaintenanceIssueTx).toHaveBeenCalledTimes(1);
      expect(repos.get(MaintenanceJobCard).update).toHaveBeenCalledWith(
        'jc-1',
        expect.objectContaining({ currentStatus: JobCardStatus.CANCELLED, cancelReason: 'Machine replaced' }),
      );
      expect(audits()).toContain('ADMIN_OVERRIDE_CANCEL');
    });

    it('an OPEN card can be cancelled by a regular user', async () => {
      card.currentStatus = JobCardStatus.OPEN;
      await service.cancel('jc-1', 'u', 'Reported by mistake', USER);
      expect(audits()).toContain('JOB_CARD_CANCELLED');
      expect(manager.save).toHaveBeenCalledWith(expect.objectContaining({ toStatus: JobCardStatus.CANCELLED }));
    });
  });

  // ---------------------------------------------------------------- C3
  describe('C3 - machine status sync', () => {
    it('an open breakdown card puts an ACTIVE machine into MAINTENANCE', async () => {
      queryHandler = (sql) => {
        if (sql.startsWith('SELECT id, status, machine_code FROM machines')) return [{ id: 'm-1', status: 'ACTIVE', machine_code: 'SP-01' }];
        if (sql.includes('SELECT id, job_card_no FROM maintenance_job_cards')) return [{ id: 'jc-1', job_card_no: 'JC-1' }];
        return [];
      };
      const change = await syncMachineMaintenanceStatus(manager, 'm-1', { actorId: 'erp-user', source: 'test' });
      expect(change).toEqual(expect.objectContaining({ from: 'ACTIVE', to: 'MAINTENANCE' }));
      expect(queries.some((q) => q.sql.startsWith('UPDATE machines SET status') && q.params[1] === 'MAINTENANCE')).toBe(true);
      expect(queries.some((q) => q.sql.includes('SET holds_machine_status = true'))).toBe(true);
      expect(audits()).toContain('MACHINE_STATUS_AUTO_UPDATED');
    });

    it('restores ACTIVE once no breakdown card is open and a card held the machine', async () => {
      queryHandler = (sql) => {
        if (sql.startsWith('SELECT id, status, machine_code FROM machines')) return [{ id: 'm-1', status: 'MAINTENANCE', machine_code: 'SP-01' }];
        if (sql.includes('holds_machine_status = true') && sql.startsWith('SELECT')) return [{ id: 'jc-1' }];
        return [];
      };
      const change = await syncMachineMaintenanceStatus(manager, 'm-1', { actorId: 'erp-user', source: 'test' });
      expect(change).toEqual(expect.objectContaining({ from: 'MAINTENANCE', to: 'ACTIVE' }));
    });

    it('never overrides a machine set to MAINTENANCE by hand or INACTIVE', async () => {
      queryHandler = (sql) => {
        if (sql.startsWith('SELECT id, status, machine_code FROM machines')) return [{ id: 'm-1', status: 'MAINTENANCE', machine_code: 'SP-01' }];
        return [];
      };
      expect(await syncMachineMaintenanceStatus(manager, 'm-1', { source: 'test' })).toBeNull();
      queryHandler = (sql) => {
        if (sql.startsWith('SELECT id, status, machine_code FROM machines')) return [{ id: 'm-1', status: 'INACTIVE', machine_code: 'SP-01' }];
        if (sql.includes('SELECT id, job_card_no')) return [{ id: 'jc-1', job_card_no: 'JC-1' }];
        return [];
      };
      expect(await syncMachineMaintenanceStatus(manager, 'm-1', { source: 'test' })).toBeNull();
    });

    it('closing a breakdown card syncs the machine status in the same transaction', async () => {
      card.currentStatus = JobCardStatus.PENDING_VERIFICATION;
      await service.approve('jc-1', 'u', 'Repair verified', { costConfirmed: true, confirmedTotalCost: 0 });
      expect(repos.get(MaintenanceJobCard).save).toHaveBeenCalled();
      expect(manager.save).toHaveBeenCalledWith(expect.objectContaining({ toStatus: JobCardStatus.CLOSED }));
      expect(queries.some((q) => q.sql.startsWith('SELECT id, status, machine_code FROM machines'))).toBe(true);
    });

    it('reports a machine under breakdown on a date with an open breakdown card', async () => {
      queryHandler = (sql) => {
        if (sql.startsWith('SELECT id, status, machine_code FROM machines')) return [{ id: 'm-1', status: 'ACTIVE', machine_code: 'SP-01' }];
        if (sql.includes('FROM maintenance_job_cards'))
          return [{ id: 'jc-1', job_card_no: 'JC-1', current_status: 'IN_PROGRESS', maintenance_type: 'BREAKDOWN', priority: 'HIGH', complaint: 'Motor', requested_at: new Date('2026-12-01T05:00:00Z') }];
        return [];
      };
      const state = await getMachineBreakdownState(manager, 'co-1', 'm-1', '2026-12-02');
      expect(state.inBreakdown).toBe(true);
      expect(state.message).toContain('Machine SP-01 is under breakdown maintenance on 2026-12-02');
      const sql = queries.find((q) => q.sql.includes('FROM maintenance_job_cards'))!;
      expect(sql.sql).toContain("current_status <> 'CANCELLED'");
      expect(sql.params).toEqual(['co-1', 'm-1', '2026-12-02']);
    });

    it('a machine with no breakdown card and ACTIVE status is available', async () => {
      queryHandler = (sql) =>
        sql.startsWith('SELECT id, status, machine_code FROM machines') ? [{ id: 'm-1', status: 'ACTIVE', machine_code: 'SP-01' }] : [];
      const state = await getMachineBreakdownState(manager, 'co-1', 'm-1', '2026-12-02');
      expect(state.inBreakdown).toBe(false);
      expect(state.message).toBeNull();
    });
  });

  it('uses the statuses and entities the workflow relies on', () => {
    expect(MaintenanceJobCardWorkLog).toBeDefined();
    expect(MaintenanceJobCardStatusHistory).toBeDefined();
  });
  // ---------------------------------------------------------------- Phase 1b
  describe('One active job card per machine', () => {
    const machine = { id: 'm-1', machineCode: 'SP-01', companyId: 'co-1', divisionId: 'd-1', sectionId: 's-1', departmentId: 'dep-1' };
    const activeRow = [{ id: 'jc-0', job_card_no: 'JC-202612-0000', current_status: 'IN_PROGRESS' }];

    const prepareCreate = () => {
      (service as any).machineRepo.findOne = jest.fn().mockResolvedValue(machine);
      (service as any).divisionRepo.findOne = jest.fn().mockResolvedValue({ id: 'd-1', companyId: 'co-1' });
      (service as any).sectionRepo.findOne = jest.fn().mockResolvedValue({ id: 's-1', divisionId: 'd-1' });
      (service as any).departmentRepo.findOne = jest.fn().mockResolvedValue({ id: 'dep-1', companyId: 'co-1' });
      (service as any).generateJobCardNo = jest.fn().mockResolvedValue('JC-202612-0002');
      (service as any).logActivity = jest.fn();
      (service as any).emitJobCardEvent = jest.fn();
      (service as any).barcodeService = { ensureBarcodeForEntity: jest.fn() };
    };
    const dto: any = { companyId: 'co-1', divisionId: 'd-1', sectionId: 's-1', machineId: 'm-1', complaint: 'Motor noise' };

    it('blocks a second active job card for a regular user and points to the existing one', async () => {
      prepareCreate();
      queryHandler = (sql) => (sql.includes('current_status = ANY') ? activeRow : []);
      const err: any = await service.create(dto, 'u', USER).catch((e) => e);
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toEqual(expect.objectContaining({ code: 'ACTIVE_JOB_CARD_EXISTS', existingJobCardNo: 'JC-202612-0000' }));
      expect(err.message).toContain('Add remarks, work logs or spare parts to that job card instead');
      expect((service as any).generateJobCardNo).not.toHaveBeenCalled();
    });

    it('checks only active statuses and excludes deleted cards', async () => {
      prepareCreate();
      await service.create(dto, 'u', USER);
      const check = queries.find((q) => q.sql.includes('current_status = ANY'))!;
      expect(check.params[1]).toEqual(['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'WAITING_FOR_PARTS']);
      expect(check.sql).toContain('deleted_at IS NULL');
      // re-checked under a machine row lock inside the transaction
      expect(queries.some((q) => q.sql.includes('FROM machines WHERE id = $1 FOR UPDATE'))).toBe(true);
    });

    it('an Administrator needs a reason, and the override is audited', async () => {
      prepareCreate();
      queryHandler = (sql) => (sql.includes('current_status = ANY') ? activeRow : []);
      await expect(service.create(dto, 'u', ADMIN)).rejects.toThrow('override reason of at least 5 characters');
      await service.create({ ...dto, adminReason: 'Second fault on the gearbox' }, 'u', ADMIN);
      expect(audits()).toContain('ADMIN_OVERRIDE_SECOND_ACTIVE_JOB_CARD');
    });
  });

  describe('Pre-close cost confirmation', () => {
    // Parts / material lines on the job card (no labour cost).
    const costs = (...lineCosts: number[]) => {
      queryHandler = (sql) =>
        sql.includes('FROM maintenance_job_card_parts p') && sql.includes('WHERE p.job_card_id = $1')
          ? lineCosts.map((c, i) => ({ id: `p-${i}`, partName: `Part ${i}`, quantity: '1', totalCost: String(c), issueSource: 'SIN', issueNumber: `SIN-${i}` }))
          : [];
    };

    it('refuses to close without a reviewed cost breakdown, even at Rs 0.00', async () => {
      card.currentStatus = JobCardStatus.PENDING_VERIFICATION;
      costs();
      await expect(service.verify('jc-1', 'u')).rejects.toThrow('Review and confirm the spare parts and material cost');
      await expect(service.verify('jc-1', 'u', undefined, { costConfirmed: true, confirmedTotalCost: 0 })).resolves.toBeDefined();
    });

    it('rejects a confirmation whose total no longer matches the parts / material lines', async () => {
      card.currentStatus = JobCardStatus.PENDING_VERIFICATION;
      costs(2500, 750);
      await expect(
        service.approve('jc-1', 'u', undefined, { costConfirmed: true, confirmedTotalCost: 2500 }),
      ).rejects.toThrow('has changed since it was reviewed');
    });

    it('stamps the confirmed amounts and writes them to the status history', async () => {
      card.currentStatus = JobCardStatus.PENDING_VERIFICATION;
      costs(2500, 750);
      await service.approve('jc-1', 'u', 'Done', { costConfirmed: true, confirmedTotalCost: 3250 });
      const saved = repos.get(MaintenanceJobCard).save.mock.calls[0][0];
      expect(saved).toEqual(expect.objectContaining({ confirmedPartsCost: 3250, confirmedTotalCost: 3250, costConfirmedBy: 'erp-user' }));
      expect(saved).not.toHaveProperty('confirmedLabourCost');
      const history = manager.save.mock.calls.map((c: any[]) => c[0]).find((r: any) => r.toStatus === JobCardStatus.CLOSED);
      expect(history.remarks).toContain('Parts / material cost confirmed: Rs 3,250.00 (2 issued line(s))');
    });

    it('the technician Close Job (complete) also requires the cost review', async () => {
      card.currentStatus = JobCardStatus.IN_PROGRESS;
      costs();
      await expect(service.complete('jc-1', {} as any, 'u')).rejects.toThrow('before you close');
    });
  });

  describe('Administrator reopen', () => {
    it('is refused for a regular user', async () => {
      card.currentStatus = JobCardStatus.CLOSED;
      await expect(service.reopen('jc-1', 'u', 'Fault came back', USER)).rejects.toThrow(ForbiddenException);
    });

    it('reopens a closed card to In Progress with history, machine sync and audit', async () => {
      card.currentStatus = JobCardStatus.CLOSED;
      await service.reopen('jc-1', 'u', 'Fault came back after one hour', ADMIN);
      const update = repos.get(MaintenanceJobCard).update.mock.calls[0][1];
      expect(update).toEqual(expect.objectContaining({ currentStatus: JobCardStatus.IN_PROGRESS, closedAt: null, reopenReason: 'Fault came back after one hour' }));
      expect(manager.save).toHaveBeenCalledWith(expect.objectContaining({ fromStatus: JobCardStatus.CLOSED, toStatus: JobCardStatus.IN_PROGRESS }));
      expect(queries.some((q) => q.sql.startsWith('SELECT id, status, machine_code FROM machines'))).toBe(true);
      expect(audits()).toContain('ADMIN_OVERRIDE_REOPEN');
    });

    it('reopens a cancelled card to Open and requires a reason', async () => {
      card.currentStatus = JobCardStatus.CANCELLED;
      await expect(service.reopen('jc-1', 'u', 'no', ADMIN)).rejects.toThrow(BadRequestException);
      await service.reopen('jc-1', 'u', 'Cancelled by mistake', ADMIN);
      expect(repos.get(MaintenanceJobCard).update.mock.calls[0][1].currentStatus).toBe(JobCardStatus.OPEN);
    });

    it('refuses to reopen a card that is still open', async () => {
      card.currentStatus = JobCardStatus.IN_PROGRESS;
      await expect(service.reopen('jc-1', 'u', 'Nothing to reopen', ADMIN)).rejects.toThrow('does not need to be reopened');
    });
  });

  describe('Work Completed / Closed Date & Time', () => {
    beforeEach(() => {
      Object.assign(card, {
        currentStatus: JobCardStatus.PENDING_VERIFICATION,
        requestedAt: new Date('2026-12-01T09:00:00Z'),
        startedAt: new Date('2026-12-01T09:30:00Z'),
        completedAt: new Date('2026-12-01T11:15:00Z'),
      });
      jest.spyOn(service as any, 'confirmCostForClose').mockResolvedValue('');
    });
    const saved = () => repos.get(MaintenanceJobCard).save.mock.calls[0][0];

    it('approving later keeps the entered completion time as the closing time', async () => {
      await service.verify('jc-1', 'u', undefined, {});
      expect(saved()).toMatchObject({ closedAt: card.completedAt, downtimeEnd: card.completedAt, downtimeMinutes: 135 });
      expect(saved().approvedAt.getTime()).toBeGreaterThan(card.completedAt.getTime());
    });

    it('stores the exact closing time entered at approval', async () => {
      await service.verify('jc-1', 'u', undefined, { closedAt: '2026-12-01T10:00:00.000Z' });
      expect(saved()).toMatchObject({ closedAt: new Date('2026-12-01T10:00:00Z'), downtimeMinutes: 60 });
    });

    it('rejects a closing time before the start time', async () => {
      await expect(service.verify('jc-1', 'u', undefined, { closedAt: '2026-12-01T08:00:00.000Z' })).rejects.toThrow('cannot be earlier than');
    });
  });

  describe('Time metrics', () => {
    const t = (hhmm: string) => new Date(`2026-12-01T${hhmm}:00Z`);
    const history = [
      { toStatus: 'OPEN', createdAt: t('08:00') },
      { toStatus: 'IN_PROGRESS', createdAt: t('08:30') },
      { toStatus: 'WAITING_FOR_PARTS', createdAt: t('09:30') },
      { toStatus: 'IN_PROGRESS', createdAt: t('11:00') },
      { toStatus: 'ON_HOLD', createdAt: t('12:00') },
      { toStatus: 'IN_PROGRESS', createdAt: t('12:15') },
      { toStatus: 'PENDING_VERIFICATION', createdAt: t('13:15') },
      { toStatus: 'CLOSED', createdAt: t('14:00') },
    ];

    it('splits a closed card into waiting, parts hold, on hold, working and total time', () => {
      const m = computeJobCardTimeMetrics(
        { requestedAt: t('08:00'), closedAt: t('14:00'), currentStatus: 'CLOSED' },
        history,
        t('20:00'),
      );
      expect(m).toEqual(
        expect.objectContaining({
          ongoing: false,
          waitingMinutes: 30,
          partsHoldMinutes: 90,
          onHoldMinutes: 15,
          activeWorkMinutes: 180,
          totalClosureMinutes: 360,
        }),
      );
    });

    it('runs the clock until now while the card is open', () => {
      const m = computeJobCardTimeMetrics(
        { requestedAt: t('08:00'), currentStatus: 'WAITING_FOR_PARTS' },
        history.slice(0, 3),
        t('10:30'),
      );
      expect(m.ongoing).toBe(true);
      expect(m.partsHoldMinutes).toBe(60);
      expect(m.activeWorkMinutes).toBe(60);
      expect(m.totalClosureMinutes).toBe(150);
    });

    it('stops the clock at the entered completion time while the card waits for review', () => {
      const m = computeJobCardTimeMetrics(
        { requestedAt: t('08:00'), completedAt: t('13:15'), currentStatus: 'PENDING_VERIFICATION' },
        history.slice(0, 7),
        t('23:00'),
      );
      expect(m).toMatchObject({ ongoing: false, activeWorkMinutes: 180, totalClosureMinutes: 315 });
    });

    it('treats an unstarted card as still waiting', () => {
      const m = computeJobCardTimeMetrics({ requestedAt: t('08:00'), currentStatus: 'OPEN' }, [], t('09:00'));
      expect(m.waitingMinutes).toBe(60);
      expect(m.activeWorkMinutes).toBe(0);
    });
  });

});
