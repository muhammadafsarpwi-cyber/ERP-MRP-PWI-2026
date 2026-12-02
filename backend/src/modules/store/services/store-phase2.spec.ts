import { BadRequestException } from '@nestjs/common';
import { StoreService } from './store.service';
import { MaterialIssue } from '../entities/material-issue.entity';
import { MaterialIssueLine } from '../entities/material-issue-line.entity';
import { MaterialRequestLine } from '../entities/material-request-line.entity';
import { Item, UomConversion } from '../../item/entities';
import { InventoryBalance } from '../../inventory/entities';
import { localDateKey } from './store-posting.util';

/**
 * Phase 2 Store fixes:
 *  - Store Department documents accept Item Master Store Items only.
 *  - H2: machine tool runs are written inside the SIN posting transaction.
 *  - H3: ledger rows carry the document date.
 *  - H4: ledger rows carry a valuation cost whenever the item has one.
 *  - H5: a missing UOM conversion is rejected; request quantities are converted.
 */
describe('StoreService - Phase 2 (store items, H2 - H5)', () => {
  const COMPANY = 'company-1';

  let service: StoreService;
  let manager: any;
  let repos: Map<any, any>;
  let ledger: any;
  let balance: any;
  let toolLifecycle: any;
  let nonStoreItems: Array<{ item_code: string; name: string }>;
  let conversions: Array<{ fromUomId: string; toUomId: string; conversionFactor: number }>;
  let items: Record<string, any>;
  let callOrder: string[];

  const draftIssue: any = {
    id: 'sin-9',
    companyId: COMPANY,
    issueNumber: 'SIN-9',
    issueDate: '2026-10-05',
    status: 'DRAFT',
    storeId: 'store-1',
    divisionId: 'div-1',
    sectionId: null,
    departmentId: 'dept-1',
    issuedToDepartmentId: null,
    requestId: null,
    referenceDocument: 'Machine: SPK-01 — Spoke Machine SPK-01',
  };
  const issueLines: any[] = [
    {
      id: 'line-1',
      issueId: 'sin-9',
      lineNumber: 1,
      itemId: 'belt-1',
      uomId: 'uom-pcs',
      quantity: 2,
      oldItemReturnedQty: 0,
      machineId: 'machine-1',
      slotLabel: 'Belt Slot',
      remarks: null,
    },
  ];

  const makeRepo = (overrides: any = {}) => ({
    findOne: jest.fn().mockResolvedValue(null),
    find: jest.fn().mockResolvedValue([]),
    save: jest.fn().mockImplementation(async (r: any) => ({ id: 'saved-1', ...r })),
    update: jest.fn().mockImplementation(async () => {
      callOrder.push('update');
      return {};
    }),
    delete: jest.fn().mockResolvedValue({}),
    create: jest.fn().mockImplementation((r: any) => r),
    createQueryBuilder: jest.fn().mockReturnValue({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue({ ...draftIssue }),
      getMany: jest.fn().mockResolvedValue([]),
    }),
    ...overrides,
  });

  beforeEach(() => {
    callOrder = [];
    nonStoreItems = [];
    conversions = [];
    items = {
      'belt-1': { id: 'belt-1', itemCode: 'SP-216021', name: 'Spoke Belt', baseUomId: 'uom-pcs', costPrice: 450 },
      'wire-1': { id: 'wire-1', itemCode: 'RM-WIRE-001', name: 'Wire', baseUomId: 'uom-kg', costPrice: 300 },
    };
    repos = new Map();
    repos.set(MaterialIssue, makeRepo());
    repos.set(MaterialIssueLine, makeRepo({ find: jest.fn().mockResolvedValue(issueLines.map((l) => ({ ...l }))) }));
    repos.set(
      InventoryBalance,
      makeRepo({
        createQueryBuilder: jest.fn().mockReturnValue({
          setLock: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([{ available: 10, averageCost: 0, unitCost: 0 }]),
        }),
      }),
    );
    repos.set(Item, makeRepo({ findOne: jest.fn(async ({ where }: any) => items[where.id] || null) }));
    repos.set(
      UomConversion,
      makeRepo({
        findOne: jest.fn(async ({ where }: any) =>
          conversions.find((c) => c.fromUomId === where.fromUomId && c.toUomId === where.toUomId) || null,
        ),
      }),
    );
    manager = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('is_store_item')) return nonStoreItems;
        if (sql.includes('FROM uoms')) return [{ id: 'uom-box', code: 'BOX' }, { id: 'uom-pcs', code: 'PCS' }];
        if (sql.includes('AS avg_cost')) return [{ avg_cost: null }];
        return [];
      }),
      getRepository: jest.fn((entity: any) => {
        if (!repos.has(entity)) repos.set(entity, makeRepo());
        return repos.get(entity);
      }),
      transaction: jest.fn(async (cb: any) => cb(manager)),
    };
    ledger = { create: jest.fn().mockImplementation(async (r: any) => ({ id: 'sl-1', ...r })) };
    balance = { updateBalance: jest.fn().mockResolvedValue({}), getEffectiveUnitCost: jest.fn().mockResolvedValue(0) };
    toolLifecycle = {
      handlePostedMaterialIssue: jest.fn(async () => {
        callOrder.push('toolRuns');
        return { closedCount: 1, startedCount: 2, machineCode: 'SPK-01', runs: [] };
      }),
    };

    service = Object.create(StoreService.prototype);
    Object.assign(service as any, {
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
      stockLedgerService: ledger,
      inventoryBalanceService: balance,
      toolLifecycleService: toolLifecycle,
      materialIssueRepo: { manager, save: jest.fn(async (r: any) => ({ id: 'new-sin', ...r })), create: jest.fn((r: any) => r) },
      materialIssueLineRepo: { create: jest.fn((r: any) => r), save: jest.fn(async (r: any) => r), delete: jest.fn() },
      materialReturnRepo: { manager },
      storeRepo: { findOne: jest.fn().mockResolvedValue({ id: 'store-1', warehouseId: 'wh-1' }), manager },
    });
    (service as any).findMaterialIssueById = jest.fn().mockResolvedValue({ ...draftIssue, lines: issueLines });
    (service as any).syncStoreDocumentGl = jest.fn().mockResolvedValue(null);
  });

  describe('Store Item filter (is_store_item)', () => {
    it('rejects a Store Issue Note that contains a non-store item and saves nothing', async () => {
      nonStoreItems = [{ item_code: 'RM-WIRE-001', name: 'Wire' }];
      await expect(
        service.createMaterialIssue({ storeId: 'store-1', lines: [{ itemId: 'wire-1', quantity: 1, uomId: 'uom-kg' }] } as any, 'u-1'),
      ).rejects.toThrow(/Only Store Items can be used on Store documents.*RM-WIRE-001/);
      expect((service as any).materialIssueRepo.save).not.toHaveBeenCalled();
    });

    it('accepts Store Items and stores the machine and slot on the line', async () => {
      (service as any).findMaterialIssueById = jest.fn().mockResolvedValue({ id: 'new-sin' });
      await service.createMaterialIssue(
        {
          storeId: 'store-1',
          lines: [{ itemId: 'belt-1', quantity: 1, uomId: 'uom-pcs', machineId: 'machine-1', slotLabel: ' Belt Slot 1 ' }],
        } as any,
        'u-1',
      );
      expect((service as any).materialIssueLineRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ machineId: 'machine-1', slotLabel: 'Belt Slot 1' }),
      );
    });

    it('rejects posting a draft whose lines are not Store Items', async () => {
      nonStoreItems = [{ item_code: 'RM-WIRE-001', name: 'Wire' }];
      await expect(service.postMaterialIssue('sin-9', 'u-1', COMPANY)).rejects.toThrow(BadRequestException);
      expect(ledger.create).not.toHaveBeenCalled();
    });
  });

  describe('postMaterialIssue - H2 / H3 / H4', () => {
    it('dates the ledger row on the Issue Date and values it at the Item Master cost when no balance cost exists', async () => {
      await service.postMaterialIssue('sin-9', 'u-1', COMPANY);

      const row = ledger.create.mock.calls[0][0];
      expect(localDateKey(row.transactionDate)).toBe('2026-10-05');
      expect(row.unitCost).toBe(450);
      expect(row.totalCost).toBe(900);
    });

    it('runs the machine tool-run lifecycle inside the posting transaction, before the note is marked POSTED', async () => {
      await service.postMaterialIssue('sin-9', 'u-1', COMPANY);

      expect(toolLifecycle.handlePostedMaterialIssue).toHaveBeenCalledTimes(1);
      const args = toolLifecycle.handlePostedMaterialIssue.mock.calls[0][0];
      expect(args.manager).toBe(manager);
      expect(args.issueDate).toBe('2026-10-05');
      expect(args.lines[0]).toEqual(
        expect.objectContaining({ lineId: 'line-1', machineId: 'machine-1', slotLabel: 'Belt Slot', quantity: 2 }),
      );
      const postedAt = callOrder.lastIndexOf('update');
      expect(callOrder.indexOf('toolRuns')).toBeLessThan(postedAt);
    });

    it('rolls the whole posting back when the tool runs cannot be written', async () => {
      toolLifecycle.handlePostedMaterialIssue.mockRejectedValueOnce(new BadRequestException('Machine is inactive'));
      await expect(service.postMaterialIssue('sin-9', 'u-1', COMPANY)).rejects.toThrow('Machine is inactive');
      const issueRepo = repos.get(MaterialIssue);
      expect(issueRepo.update).not.toHaveBeenCalledWith('sin-9', expect.objectContaining({ status: 'POSTED' }));
    });
  });

  describe('voiding tool runs - H2', () => {
    const { ComponentChange } = jest.requireActual('../../machine-tooling/entities/component-change.entity');
    const prevRun = () => ({
      id: 'run-1', machineId: 'machine-1', componentId: 'comp-1', slotLabel: 'Belt Slot 1', closedAt: new Date('2026-11-02'),
      lifecycleStatus: 'CLOSED', accumulatedLifeBeforeCurrentSession: '1000',
      mountingSessions: [{ sessionNo: 1, unmountedAt: '2026-11-02', sessionProduction: 1000 }],
    });

    const setup = (ownRun: any, prev: any) => {
      const ccRepo = makeRepo({
        find: jest.fn().mockResolvedValue([ownRun]),
        createQueryBuilder: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([prev]),
        }),
      });
      repos.set(ComponentChange, ccRepo);
      return ccRepo;
    };

    it('re-opens the previous run when the voided run is still mounted', async () => {
      const prev = prevRun();
      setup({ id: 'run-2', machineId: 'machine-1', componentId: 'comp-1', slotLabel: 'Belt Slot 1', closedAt: null }, prev);
      await (service as any).voidToolRunsForIssue(manager, COMPANY, 'sin-2', 'SIN-2', 'Wrong machine', 'cancelled');
      expect(prev.closedAt).toBeNull();
      expect(prev.lifecycleStatus).toBe('ACTIVE');
      expect(prev.accumulatedLifeBeforeCurrentSession).toBe('0');
    });

    it('never re-opens an older run when a later note already replaced the voided run', async () => {
      const prev = prevRun();
      setup({ id: 'run-2', machineId: 'machine-1', componentId: 'comp-1', slotLabel: 'Belt Slot 1', closedAt: new Date('2026-11-05') }, prev);
      await (service as any).voidToolRunsForIssue(manager, COMPANY, 'sin-2', 'SIN-2', 'Wrong machine', 'cancelled');
      expect(prev.closedAt).toEqual(new Date('2026-11-02'));
      expect(prev.lifecycleStatus).toBe('CLOSED');
    });
  });

  describe('UOM conversion - H5', () => {
    it('rejects a line whose unit has no conversion to the base unit instead of posting the raw quantity', async () => {
      await expect((service as any).convertToBaseUom(manager, 'belt-1', 'uom-box', 3)).rejects.toThrow(
        /No unit conversion from BOX to PCS/,
      );
    });

    it('uses the inverse of a reverse conversion when only base -> unit is defined', async () => {
      conversions = [{ fromUomId: 'uom-pcs', toUomId: 'uom-box', conversionFactor: 0.1 }];
      const r = await (service as any).convertToBaseUom(manager, 'belt-1', 'uom-box', 3);
      expect(r).toEqual(expect.objectContaining({ postQty: 30, postUomId: 'uom-pcs' }));
    });

    it('updates the linked Material Request in its own unit and accumulates repeated items', async () => {
      conversions = [{ fromUomId: 'uom-dozen', toUomId: 'uom-pcs', conversionFactor: 12 }];
      const mrRepo = makeRepo({
        find: jest.fn().mockResolvedValue([{ id: 'mr-line-1', itemId: 'belt-1', uomId: 'uom-dozen', issuedQuantity: 1 }]),
      });
      repos.set(MaterialRequestLine, mrRepo);

      await (service as any).updateRequestIssuedQuantity(
        'mr-1',
        [
          { itemId: 'belt-1', uomId: 'uom-pcs', quantity: 12 },
          { itemId: 'belt-1', uomId: 'uom-pcs', quantity: 24 },
        ],
        manager,
      );
      expect(mrRepo.update).toHaveBeenCalledTimes(1);
      expect(mrRepo.update).toHaveBeenCalledWith('mr-line-1', { issuedQuantity: 4 });

      mrRepo.find.mockResolvedValue([{ id: 'mr-line-1', itemId: 'belt-1', uomId: 'uom-dozen', issuedQuantity: 4 }]);
      await (service as any).reverseRequestIssuedQuantity(manager, 'mr-1', [{ itemId: 'belt-1', uomId: 'uom-pcs', quantity: 24 }]);
      expect(mrRepo.update).toHaveBeenLastCalledWith('mr-line-1', { issuedQuantity: 2 });
    });
  });

  describe('valuation cost - H4', () => {
    it('prefers the warehouse weighted average, then the costed ledger receipts, then the Item Master cost', async () => {
      expect(
        await (service as any).resolveStoreUnitCost(manager, COMPANY, 'belt-1', 'wh-1', [{ averageCost: 410 }]),
      ).toBe(410);

      manager.query.mockImplementationOnce(async () => [{ avg_cost: '425.5' }]);
      expect(await (service as any).resolveStoreUnitCost(manager, COMPANY, 'belt-1', 'wh-1', [])).toBe(425.5);

      expect(await (service as any).resolveStoreUnitCost(manager, COMPANY, 'belt-1', 'wh-1', [])).toBe(450);
    });
  });
});
