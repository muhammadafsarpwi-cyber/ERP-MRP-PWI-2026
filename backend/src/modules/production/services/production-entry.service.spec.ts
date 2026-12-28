import { getMetadataArgsStorage } from 'typeorm';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProductionEntryService, calcActualKg, calcScrapPct } from './production-entry.service';
import { ProductionEntry, ProductionEntryItem, ProductionEntryDowntime, Machine, Shift, DowntimeReason, ProductionOrder, ProductionOrderOperation } from '../entities';
import { Item, Uom, UomConversion } from '../../item/entities';
import { Division, Section, Department, Warehouse } from '../../organization/entities';
import { BillOfMaterials, BomLine } from '../../bom/entities';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { MachineTargetService } from '../../machine-target/services/machine-target.service';
import { ProductionRoutingService } from '../../production-routing/services/production-routing.service';
import { BarcodeService } from '../../barcode/services/barcode.service';

const COMPANY = '7725aa04-a270-4314-9e82-90949cbe7791';

const makeOrgMocks = () => {
  divisionRepo.findOne.mockResolvedValue({ id: 'div-1', name: 'Control Cable Division', status: 'ACTIVE' });
  sectionRepo.findOne.mockResolvedValue({ id: 'sec-1', name: 'Spiral', divisionId: 'div-1' });
  departmentRepo.findOne.mockResolvedValue({ id: 'dept-1', name: 'Spiral', divisionId: 'div-1', sectionId: 'sec-1', status: 'ACTIVE' });
};

let service: ProductionEntryService;
let entryRepo: any;
let machineRepo: any;
let shiftRepo: any;
let downtimeReasonRepo: any;
let itemRepo: any;
let uomConversionRepo: any;
let divisionRepo: any;
let sectionRepo: any;
let departmentRepo: any;
let productionOrderRepo: any;
let productionOrderOperationRepo: any;
let entryItemRepo: any;
let entryDowntimeRepo: any;
let stockLedgerService: any;
let balanceService: any;
let machineTargetService: any;
let productionRoutingService: any;
let bomRepo: any;
let bomLineRepo: any;
let warehouseRepo: any;
let uomRepo: any;

const validDto = () => ({
  divisionId: 'div-1',
  sectionId: 'sec-1',
  departmentId: 'dept-1',
  entryDate: '2026-08-21',
  shiftId: 'shift-1',
  machineNo: 'SR-01',
  operatorName: 'Ali Raza',
  supervisorName: 'Kamran Sheikh',
  itemId: 'item-1',
  uomId: 'uom-m',
  targetQuantity: 8000,
  actualQuantity: 7200,
  runningHours: 7,
  downtimeHours: 1,
  scrapQuantity: 150,
});

beforeEach(async () => {
  entryRepo = {
    create: jest.fn((x) => x),
    save: jest.fn(async (x) => ({ ...x, id: x.id ?? 'entry-1' })),
    findOne: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    createQueryBuilder: jest.fn(),
    // Minimal in-transaction manager so `entryRepo.manager.transaction(...)`
    // (used by atomic inventory posting) is exercised in unit tests.
    //
    // `query` backs `reverseInventoryPostings`/`readPostedMovements`, which now
    // run UNCONDITIONALLY on delete. An empty result set is the correct default:
    // it means "this document never posted anything", so the reversal is a
    // no-op and the tests that are not about inventory stay about their own
    // subject. Tests that DO exercise reversal override it with ledger rows.
    manager: {
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn(async (cb: (m: any) => Promise<any>) =>
        cb({
          query: jest.fn().mockResolvedValue([]),
          getRepository: jest.fn((e: any) => ({
            update: jest.fn().mockResolvedValue({ affected: 1 }),
            save: jest.fn((x: any) => ({ ...x, id: x.id ?? 'entry-1' })),
            findOne: jest.fn().mockResolvedValue(null),
          })),
        })),
    },
  };
  const machineQb = () => ({
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getOne: jest.fn().mockResolvedValue(null),
  });
  machineRepo = {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((x) => x),
    save: jest.fn(async (x) => x),
    createQueryBuilder: jest.fn(() => machineQb()),
  };
  shiftRepo = {
    findOne: jest.fn().mockResolvedValue({ id: 'shift-1', companyId: COMPANY, plannedHours: 8, isActive: true }),
    find: jest.fn().mockResolvedValue([]),
  };
  downtimeReasonRepo = { findOne: jest.fn().mockResolvedValue(null), find: jest.fn().mockResolvedValue([]) };
  itemRepo = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue({ id: 'item-1', companyId: COMPANY, itemCode: 'CC-SPIRAL', baseUomId: 'uom-m', status: 'ACTIVE' }),
  };
  uomConversionRepo = {
    findOne: jest.fn().mockResolvedValue(null),
    manager: { getRepository: jest.fn().mockReturnValue({ findOne: jest.fn().mockResolvedValue(null) }) },
  };
  divisionRepo = { findOne: jest.fn() };
  sectionRepo = { findOne: jest.fn() };
  departmentRepo = { findOne: jest.fn() };
  productionOrderRepo = { findOne: jest.fn() };
  productionOrderOperationRepo = { findOne: jest.fn() };
  entryItemRepo = { create: jest.fn((x) => x), save: jest.fn(async (x) => x), delete: jest.fn().mockResolvedValue({ affected: 0 }), find: jest.fn().mockResolvedValue([]) };
  entryDowntimeRepo = { create: jest.fn((x) => x), save: jest.fn(async (x) => x), delete: jest.fn().mockResolvedValue({ affected: 0 }), find: jest.fn().mockResolvedValue([]) };
  stockLedgerService = { create: jest.fn().mockResolvedValue({ id: 'ledger-ref-1' }) };
  balanceService = { updateBalance: jest.fn(), getAvailableStock: jest.fn() };
  bomRepo = { find: jest.fn().mockResolvedValue([]) };
  bomLineRepo = { find: jest.fn().mockResolvedValue([]) };
  warehouseRepo = { find: jest.fn().mockResolvedValue([]), findOne: jest.fn().mockResolvedValue(null) };
  uomRepo = { findOne: jest.fn().mockResolvedValue(null), find: jest.fn().mockResolvedValue([]) };
  machineTargetService = {
    resolveEffectiveEntity: jest.fn().mockResolvedValue({ target: null, usedGeneralFallback: false }),
    resolve: jest.fn().mockResolvedValue({ effectiveTargetRecordId: 'mt-1', usedGeneralFallback: false }),
  };
  productionRoutingService = {
    getEffectiveRouteForItem: jest.fn().mockRejectedValue(new NotFoundException('no routing')),
  };

  const moduleRef = await Test.createTestingModule({
    providers: [
      ProductionEntryService,
      { provide: getRepositoryToken(ProductionEntry), useValue: entryRepo },
      { provide: getRepositoryToken(Machine), useValue: machineRepo },
      { provide: getRepositoryToken(Shift), useValue: shiftRepo },
      { provide: getRepositoryToken(DowntimeReason), useValue: downtimeReasonRepo },
      { provide: getRepositoryToken(Item), useValue: itemRepo },
      { provide: getRepositoryToken(UomConversion), useValue: uomConversionRepo },
      { provide: getRepositoryToken(Division), useValue: divisionRepo },
      { provide: getRepositoryToken(Section), useValue: sectionRepo },
      { provide: getRepositoryToken(Department), useValue: departmentRepo },
      { provide: getRepositoryToken(ProductionOrder), useValue: productionOrderRepo },
      { provide: getRepositoryToken(ProductionOrderOperation), useValue: productionOrderOperationRepo },
      { provide: getRepositoryToken(ProductionEntryItem), useValue: entryItemRepo },
      { provide: getRepositoryToken(ProductionEntryDowntime), useValue: entryDowntimeRepo },
      { provide: getRepositoryToken(BillOfMaterials), useValue: bomRepo },
      { provide: getRepositoryToken(BomLine), useValue: bomLineRepo },
      { provide: getRepositoryToken(Warehouse), useValue: warehouseRepo },
      { provide: getRepositoryToken(Uom), useValue: uomRepo },
      { provide: StockLedgerService, useValue: stockLedgerService },
      { provide: InventoryBalanceService, useValue: balanceService },
      {
        provide: MachineTargetService,
        useValue: machineTargetService,
      },
      { provide: ProductionRoutingService, useValue: productionRoutingService },
      { provide: BarcodeService, useValue: { ensureBarcodeForEntity: jest.fn().mockResolvedValue({}), backfill: jest.fn().mockResolvedValue({}), generateBarcodeValue: jest.fn().mockResolvedValue('8901000000001') } },
    ],
  }).compile();

  service = moduleRef.get(ProductionEntryService);
});

describe('ProductionEntryService — calculations', () => {
  it('computes achievement % as actual/target×100 (7200/8000 = 90)', async () => {
    makeOrgMocks();
    const saved = await service.create(validDto() as any, COMPANY);
    expect(saved.achievementPercentage).toBe(90);
  });

  it('computes achievement with decimals (4500/5000 = 90; 5500/6000 = 91.67)', async () => {
    makeOrgMocks();
    const a = await service.create({ ...validDto(), actualQuantity: 4500, targetQuantity: 5000 } as any, COMPANY);
    expect(a.achievementPercentage).toBe(90);
    const b = await service.create({ ...validDto(), actualQuantity: 5500, targetQuantity: 6000 } as any, COMPANY);
    expect(b.achievementPercentage).toBe(91.67);
  });

  it('computes efficiency % from running hours vs shift planned hours (7/8 = 87.5)', async () => {
    makeOrgMocks();
    const saved = await service.create(validDto() as any, COMPANY);
    expect(saved.efficiencyPercentage).toBe(87.5);
  });

  it('falls back to running+downtime when shift has no planned hours', async () => {
    makeOrgMocks();
    shiftRepo.findOne.mockResolvedValue({ id: 'shift-1', companyId: COMPANY, plannedHours: 0, isActive: true });
    const saved = await service.create(validDto() as any, COMPANY);
    expect(saved.efficiencyPercentage).toBe(Math.round((7 / 8) * 100 * 100) / 100);
  });
});

/**
 * PHASE 4 — OVERTIME = total shift hours (running + downtime) − shift planned
 * hours. Breakdown time is duty time, so it must never eat overtime:
 * 12h duty (11h running + 1h breakdown) on an 8h shift = 4h OT, not 3h.
 */
describe('ProductionEntryService — PHASE 4 overtime derivation', () => {
  it('create: 12h duty (11 running + 1 breakdown) on an 8h shift = 4h OT, not 3h', async () => {
    makeOrgMocks();
    const saved = await service.create({ ...validDto(), runningHours: 11, downtimeHours: 1 } as any, COMPANY);
    expect(saved.overtimeHours).toBe(4);
    // the breakdown is reported as downtime, never folded into running hours
    expect(saved.runningHours).toBe(11);
    expect(saved.downtimeHours).toBe(1);
    // SIDE-EFFECT GUARD 1: OT 4 makes totalPlanned = 8 + 4 = 12 = duty, so the
    // effectiveRunning clamp has nothing to rewrite (Run 11 stays 11, not 10).
    // SIDE-EFFECT GUARD 2: efficiency divides by (planned + OT) = 12, not 8 —
    // it can no longer exceed 100% just because a breakdown ate the OT hour.
    expect(saved.efficiencyPercentage).toBe(Math.round((11 / 12) * 100 * 100) / 100);
    expect(saved.efficiencyPercentage).toBeLessThanOrEqual(100);
  });

  it('create: a duty that fits the shift plan is NOT overtime (7 + 1 on an 8h shift = 0h)', async () => {
    makeOrgMocks();
    const saved = await service.create(validDto() as any, COMPANY);
    expect(saved.overtimeHours).toBe(0);
  });

  it('create: a 12h shift is 8 regular hours + overtime (11 + 1 on a 12h shift = 4h)', async () => {
    // Rule since "New Production Entry" (26 Oct): on a 12-hour shift the first
    // 8 hours are regular time and everything beyond is overtime.
    makeOrgMocks();
    shiftRepo.findOne.mockResolvedValue({ id: 'shift-1', companyId: COMPANY, plannedHours: 12, isActive: true });
    const saved = await service.create({ ...validDto(), runningHours: 11, downtimeHours: 1 } as any, COMPANY);
    expect(saved.overtimeHours).toBe(4);
  });

  it('create: the standard is the shift plan, not a hardcoded 8 (9 + 1 on a 10h shift = 0h)', async () => {
    makeOrgMocks();
    shiftRepo.findOne.mockResolvedValue({ id: 'shift-1', companyId: COMPANY, plannedHours: 10, isActive: true });
    const saved = await service.create({ ...validDto(), runningHours: 9, downtimeHours: 1 } as any, COMPANY);
    expect(saved.overtimeHours).toBe(0);
  });

  it('create: 14h duty on an 8h shift = 6h OT (downtime included, not subtracted)', async () => {
    makeOrgMocks();
    const saved = await service.create({ ...validDto(), runningHours: 12, downtimeHours: 2 } as any, COMPANY);
    expect(saved.overtimeHours).toBe(6);
  });

  it('create: an explicit overtimeHours value still wins over the derivation', async () => {
    makeOrgMocks();
    const saved = await service.create(
      { ...validDto(), runningHours: 11, downtimeHours: 1, overtimeHours: 2 } as any,
      COMPANY,
    );
    expect(saved.overtimeHours).toBe(2);
  });

  it('create: legacy remarks `OT: 3h` still win over the derivation', async () => {
    makeOrgMocks();
    const saved = await service.create(
      { ...validDto(), runningHours: 11, downtimeHours: 1, remarks: 'Batch B | OT: 3h | Cartons: 9' } as any,
      COMPANY,
    );
    expect(saved.overtimeHours).toBe(3);
  });

  it('create: a shift without planned hours derives no overtime (no standard, no OT)', async () => {
    // With no shift plan the duty itself becomes the plan, so a normal-length
    // duty yields no overtime.
    makeOrgMocks();
    shiftRepo.findOne.mockResolvedValue({ id: 'shift-1', companyId: COMPANY, plannedHours: 0, isActive: true });
    const saved = await service.create({ ...validDto(), runningHours: 7, downtimeHours: 1 } as any, COMPANY);
    expect(saved.overtimeHours).toBe(0);
  });

  it('update: re-derives from total duty when the entry carries no OT (3h row → 4h)', async () => {
    makeOrgMocks();
    entryRepo.findOne
      .mockResolvedValueOnce({
        id: 'entry-1', companyId: COMPANY, isActive: true,
        divisionId: 'div-1', sectionId: 'sec-1', departmentId: 'dept-1',
        entryDate: '2026-08-21', shiftId: 'shift-1', machineNo: 'SR-01',
        itemId: 'item-1', uomId: 'uom-m', targetQuantity: 8000, actualQuantity: 7200,
        scrapQuantity: 0, runningHours: 11, downtimeHours: 1, overtimeHours: 0, remarks: null,
      })
      .mockResolvedValue(null);
    entryRepo.createQueryBuilder.mockReturnValue({
      where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getOne: jest.fn().mockResolvedValue(null),
    });
    const updated = await service.update('entry-1', { runningHours: 11, downtimeHours: 1 } as any, COMPANY);
    expect(updated.overtimeHours).toBe(4);
    // same side-effect guards as the create path: Run 11 preserved and the
    // efficiency denominator = planned (8) + OT (4) = 12 on UPDATE as well.
    expect(updated.runningHours).toBe(11);
    expect(updated.downtimeHours).toBe(1);
    expect(updated.efficiencyPercentage).toBe(Math.round((11 / 12) * 100 * 100) / 100);
  });

  it('update: an explicit overtimeHours value still wins over the derivation', async () => {
    makeOrgMocks();
    entryRepo.findOne
      .mockResolvedValueOnce({
        id: 'entry-1', companyId: COMPANY, isActive: true,
        divisionId: 'div-1', sectionId: 'sec-1', departmentId: 'dept-1',
        entryDate: '2026-08-21', shiftId: 'shift-1', machineNo: 'SR-01',
        itemId: 'item-1', uomId: 'uom-m', targetQuantity: 8000, actualQuantity: 7200,
        scrapQuantity: 0, runningHours: 11, downtimeHours: 1, overtimeHours: 5, remarks: null,
      })
      .mockResolvedValue(null);
    entryRepo.createQueryBuilder.mockReturnValue({
      where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getOne: jest.fn().mockResolvedValue(null),
    });
    const updated = await service.update('entry-1', { overtimeHours: 5 } as any, COMPANY);
    expect(updated.overtimeHours).toBe(5);
  });
});

describe('ProductionEntryService — validation', () => {
  it('rejects invalid Division → Section chain', async () => {
    divisionRepo.findOne.mockResolvedValue({ id: 'div-1', name: 'D', status: 'ACTIVE' });
    sectionRepo.findOne.mockResolvedValue({ id: 'sec-1', name: 'S', divisionId: 'OTHER-DIVISION' });
    await expect(service.create(validDto() as any, COMPANY)).rejects.toThrow(BadRequestException);
  });

  it('rejects Department outside the selected Section/Division', async () => {
    makeOrgMocks();
    departmentRepo.findOne.mockResolvedValue({ id: 'dept-1', name: 'X', divisionId: 'div-1', sectionId: 'OTHER-SECTION', status: 'ACTIVE' });
    await expect(service.create(validDto() as any, COMPANY)).rejects.toThrow(BadRequestException);
  });

  it('rejects unknown division', async () => {
    divisionRepo.findOne.mockResolvedValue(null);
    await expect(service.create(validDto() as any, COMPANY)).rejects.toThrow(NotFoundException);
  });

  it('rejects inactive division', async () => {
    divisionRepo.findOne.mockResolvedValue({ id: 'div-1', name: 'D', status: 'INACTIVE' });
    await expect(service.create(validDto() as any, COMPANY)).rejects.toThrow(BadRequestException);
  });

  it('rejects item not found in company (company isolation on items)', async () => {
    makeOrgMocks();
    itemRepo.findOne.mockResolvedValue(null);
    await expect(service.create(validDto() as any, COMPANY)).rejects.toThrow(NotFoundException);
  });

  it('rejects UOM that is neither the item base UOM nor convertible', async () => {
    makeOrgMocks();
    await expect(service.create({ ...validDto(), uomId: 'uom-bad' } as any, COMPANY)).rejects.toThrow(BadRequestException);
  });

  it('accepts a UOM that has an inverse conversion defined to base UOM', async () => {
    makeOrgMocks();
    uomConversionRepo.findOne.mockImplementation(async (opts: { where: { fromUomId: string; toUomId: string } }) =>
      opts.where.fromUomId === 'item-1-base-x' ? null : { id: 'conv', conversionFactor: 2 });
    itemRepo.findOne.mockResolvedValue({ id: 'item-1', companyId: COMPANY, itemCode: 'CC', baseUomId: 'item-1-base-x', status: 'ACTIVE' });
    const saved = await service.create(validDto() as any, COMPANY);
    expect(saved.uomId).toBe('uom-m');
  });

  it('rejects targetQuantity <= 0', async () => {
    makeOrgMocks();
    await expect(service.create({ ...validDto(), targetQuantity: 0 } as any, COMPANY)).rejects.toThrow(BadRequestException);
    await expect(service.create({ ...validDto(), targetQuantity: -5 } as any, COMPANY)).rejects.toThrow(BadRequestException);
  });

  it('rejects negative actual/scrap/hours', async () => {
    makeOrgMocks();
    await expect(service.create({ ...validDto(), actualQuantity: -1 } as any, COMPANY)).rejects.toThrow(BadRequestException);
    await expect(service.create({ ...validDto(), scrapQuantity: -1 } as any, COMPANY)).rejects.toThrow(BadRequestException);
    await expect(service.create({ ...validDto(), runningHours: -1 } as any, COMPANY)).rejects.toThrow(BadRequestException);
    await expect(service.create({ ...validDto(), downtimeHours: -1 } as any, COMPANY)).rejects.toThrow(BadRequestException);
  });

  it('rejects downtime exceeding the shift planned hours (13h downtime on an 8h shift)', async () => {
    makeOrgMocks();
    await expect(
      service.create({ ...validDto(), runningHours: 0, downtimeHours: 9 } as any, COMPANY),
    ).rejects.toThrow(/cannot exceed the selected shift's planned hours/);
  });

  it('accepts downtime equal to the shift planned hours boundary (running becomes 0)', async () => {
    makeOrgMocks();
    const saved = await service.create({ ...validDto(), runningHours: 0, downtimeHours: 8 } as any, COMPANY);
    expect(saved.efficiencyPercentage).toBe(0);
  });

  it('rejects duplicate submission for same dept/date/shift/machine/item', async () => {
    makeOrgMocks();
    entryRepo.findOne.mockImplementation(async (opts: { where: { itemId?: string } }) =>
      opts.where.itemId ? { id: 'existing-entry' } : null);
    await expect(service.create(validDto() as any, COMPANY)).rejects.toThrow(ConflictException);
  });
});

describe('ProductionEntryService — production order linkage', () => {
  it('rejects order linkage when order not found in company', async () => {
    makeOrgMocks();
    productionOrderRepo.findOne.mockResolvedValue(null);
    await expect(service.create({ ...validDto(), productionOrderId: 'po-x' } as any, COMPANY)).rejects.toThrow(NotFoundException);
  });

  it('rejects entry whose item differs from the production order product', async () => {
    makeOrgMocks();
    productionOrderRepo.findOne.mockResolvedValue({ id: 'po-x', companyId: COMPANY, productId: 'other-product' });
    await expect(service.create({ ...validDto(), productionOrderId: 'po-x' } as any, COMPANY)).rejects.toThrow(BadRequestException);
  });

  it('accepts valid order linkage and validates operation belongs to the order', async () => {
    makeOrgMocks();
    productionOrderRepo.findOne.mockResolvedValue({ id: 'po-x', companyId: COMPANY, productId: 'item-1' });
    await expect(
      service.create({ ...validDto(), productionOrderId: 'po-x', productionOrderOperationId: 'op-x' } as any, COMPANY),
    ).rejects.toThrow(NotFoundException);
    productionOrderOperationRepo.findOne.mockResolvedValue({ id: 'op-x', productionOrderId: 'po-x' });
    await service.create({ ...validDto(), productionOrderId: 'po-x', productionOrderOperationId: 'op-x' } as any, COMPANY);
    expect(entryRepo.save).toHaveBeenCalled();
  });

  it('rejects postToInventory together with a production order (double-posting guard)', async () => {
    makeOrgMocks();
    productionOrderRepo.findOne.mockResolvedValue({ id: 'po-x', companyId: COMPANY, productId: 'item-1' });
    await expect(
      service.create({ ...validDto(), productionOrderId: 'po-x', postToInventory: true, warehouseId: 'wh-1' } as any, COMPANY),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('ProductionEntryService — inventory integration (make-to-stock)', () => {
  it('posts PRODUCTION_RECEIPT IN via the existing ledger when postToInventory is true (output scrap stays on the entry)', async () => {
    makeOrgMocks();
    const saved = await service.create({ ...validDto(), postToInventory: true, warehouseId: 'wh-1' } as any, COMPANY);
    // The destination store receives net good pieces; finished-goods scrap is
    // audited on the production entry, not as a PRODUCTION_SCRAP ledger row.
    expect(stockLedgerService.create).toHaveBeenCalledTimes(1);
    expect(stockLedgerService.create.mock.calls[0][0]).toMatchObject({
      transactionType: 'PRODUCTION_RECEIPT',
      direction: 'IN',
      itemId: 'item-1',
      warehouseId: 'wh-1',
      quantity: 7200,
      referenceType: 'PRODUCTION_ENTRY',
    });
    expect(stockLedgerService.create.mock.calls.some((c: any[]) => c[0]?.transactionType === 'PRODUCTION_SCRAP')).toBe(false);
    expect(balanceService.updateBalance).toHaveBeenCalledWith(COMPANY, 'item-1', 'wh-1', null, null, 'uom-m', 7200, 'IN', expect.anything());
    expect(saved.id).toBe('entry-1');
  });

  it('requires warehouse when postToInventory is true and skips posting otherwise', async () => {
    makeOrgMocks();
    await expect(service.create({ ...validDto(), postToInventory: true } as any, COMPANY)).rejects.toThrow(BadRequestException);
    await service.create(validDto() as any, COMPANY);
    expect(stockLedgerService.create).not.toHaveBeenCalled();
  });

  it('skips scrap ledger entry when scrap is zero', async () => {
    makeOrgMocks();
    await service.create({ ...validDto(), scrapQuantity: 0, postToInventory: true, warehouseId: 'wh-1' } as any, COMPANY);
    expect(stockLedgerService.create).toHaveBeenCalledTimes(1);
  });
});

describe('ProductionEntryService — queries & masters', () => {
  it('findAll applies filters and company isolation', async () => {
    const qbMock = {
      leftJoin: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({}),
      getRawMany: jest.fn().mockResolvedValue([]),
      addSelect: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      setParameter: jest.fn().mockReturnThis(),
      setParameters: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[{ id: 'e1' }], 1]),
    };
    // findAll builds the list query first, then a separate summary query
    // (totals for the KPI strip) with the same filters; count the list's only.
    const summaryMock = { ...qbMock, andWhere: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis() };
    Object.keys(summaryMock).forEach((k) => {
      const fn = (summaryMock as any)[k];
      if (jest.isMockFunction(fn) && !['getRawOne', 'getRawMany', 'getManyAndCount'].includes(k)) {
        (summaryMock as any)[k] = jest.fn().mockReturnValue(summaryMock);
      }
    });
    entryRepo.createQueryBuilder.mockReturnValueOnce(qbMock).mockReturnValue(summaryMock);
    const res = await service.findAll(COMPANY, { departmentId: 'dept-1', dateFrom: '2026-08-01', dateTo: '2026-08-21', shiftId: 'shift-1', machineNo: 'SR', itemId: 'item-1', productionOrderId: 'po-1', divisionId: 'div-1', sectionId: 'sec-1' });
    expect(res.total).toBe(1);
    expect(qbMock.where).toHaveBeenCalledWith('pe.companyId = :companyId', { companyId: COMPANY });
    expect(qbMock.andWhere).toHaveBeenCalledTimes(10);
  });

  it('findOne enforces company isolation', async () => {
    entryRepo.findOne.mockResolvedValue(null);
    await expect(service.findOne('e1', COMPANY)).rejects.toThrow(NotFoundException);
  });

  it('machine master rejects duplicate code per company', async () => {
    machineRepo.findOne.mockResolvedValueOnce({ id: 'm1', machineCode: 'SR-01' });
    await expect(service.createMachine({ machineCode: 'SR-01', name: 'Spiral 1' } as any, COMPANY)).rejects.toThrow(ConflictException);
  });

  it('machine master creates machine scoped to company + department', async () => {
    departmentRepo.findOne.mockResolvedValue({ id: 'dept-1', status: 'ACTIVE', name: 'Spiral' });
    await service.createMachine({ machineCode: 'SR-09', name: 'Spiral 9', departmentId: 'dept-1' } as any, COMPANY);
    expect(machineRepo.save).toHaveBeenCalled();
  });
});

describe('ProductionEntryService — update & delete', () => {
  it('update recalculates metrics and validates merged values', async () => {
    makeOrgMocks();
    entryRepo.findOne
      .mockResolvedValueOnce({
        id: 'entry-1', companyId: COMPANY, isActive: true,
        divisionId: 'div-1', sectionId: 'sec-1', departmentId: 'dept-1',
        entryDate: '2026-08-21', shiftId: 'shift-1', machineNo: 'SR-01',
        itemId: 'item-1', uomId: 'uom-m', targetQuantity: 8000, actualQuantity: 4000,
        scrapQuantity: 0, runningHours: 4, downtimeHours: 4,
      })
      .mockResolvedValue(null);
    const qbMock = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(null),
    };
    entryRepo.createQueryBuilder.mockReturnValue(qbMock);

    const updated = await service.update('entry-1', { actualQuantity: 8000 } as any, COMPANY);
    expect(updated.achievementPercentage).toBe(100);
    expect(updated.actualQuantity).toBe(8000);
    expect(updated.targetQuantity).toBe(8000); // target never overwritten by update of other fields
  });

  it('update keeps target separate from actual (target never overwritten silently)', async () => {
    makeOrgMocks();
    entryRepo.findOne
      .mockResolvedValueOnce({
        id: 'entry-1', companyId: COMPANY, isActive: true,
        divisionId: 'div-1', sectionId: 'sec-1', departmentId: 'dept-1',
        entryDate: '2026-08-21', shiftId: 'shift-1', machineNo: 'SR-01',
        itemId: 'item-1', uomId: 'uom-m', targetQuantity: 8000, actualQuantity: 7000,
        scrapQuantity: 10, runningHours: 7, downtimeHours: 1,
      })
      .mockResolvedValue(null);
    entryRepo.createQueryBuilder.mockReturnValue({
      where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getOne: jest.fn().mockResolvedValue(null),
    });
    const updated = await service.update('entry-1', { runningHours: 6 } as any, COMPANY);
    expect(updated.targetQuantity).toBe(8000);
    expect(updated.actualQuantity).toBe(7000);
    expect(updated.runningHours).toBe(6);
    expect(updated.efficiencyPercentage).toBe(75);
  });

  /**
   * Install an in-transaction manager double and expose the pieces the
   * removal tests assert on.
   *
   * `remove()` writes through `manager`, not the outer repository, so every
   * one of these tests needs the same three things: a `query` that returns the
   * ledger rows the entry is holding, a repository that records the soft
   * delete, and a query builder for the child-line stamp.
   */
  const useTxManager = (ledgerRows: any[] = []) => {
    const managerQuery = jest.fn().mockResolvedValue(ledgerRows);
    const childQb = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const txRepo = {
      save: jest.fn(async (x: any) => x),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      findOne: jest.fn().mockResolvedValue(null),
      createQueryBuilder: jest.fn(() => childQb),
    };
    (entryRepo.manager.transaction as jest.Mock).mockImplementation(async (cb: any) =>
      cb({ query: managerQuery, getRepository: jest.fn(() => txRepo) }));
    return { managerQuery, txRepo, childQb };
  };

  it('soft-deletes instead of hard delete', async () => {
    const entry = { id: 'entry-1', companyId: COMPANY, isActive: true, entryDate: '2026-01-01', machineNo: 'M-04' };
    entryRepo.findOne.mockResolvedValue(entry);
    const { txRepo } = useTxManager();

    const res = await service.remove('entry-1', COMPANY);

    expect(res).toBeUndefined();
    expect(txRepo.save).toHaveBeenCalledWith(expect.objectContaining({ isActive: false }));
    // A recoverable delete, not a destroy: the row is stamped for the bin so
    // live queries stop seeing it while the document stays intact.
    expect(txRepo.save).toHaveBeenCalledWith(expect.objectContaining({ deletedAt: expect.any(Date) }));
    expect(entryRepo.findOne).toHaveBeenCalled();
  });

  it('remove ALWAYS runs the stock reversal, even when the posted flag is NULL', async () => {
    // THE DEFECT THIS FIXES. The old gate was `if (entry.inventoryReferenceId)`,
    // so any entry whose flag had been cleared — by a ledger-row delete, by a
    // prior delete, or by a posting that never wrote the flag — skipped its
    // reversal entirely. Its stock stayed on `inventory_balances` forever and
    // surfaced as "SYSTEM BOOK STOCK" on the Production Item Open Stock matrix
    // with no document left to explain it.
    const entry = {
      id: 'entry-1',
      companyId: COMPANY,
      isActive: true,
      inventoryReferenceId: null, // the flag is NULL — this is the case
      entryDate: '2026-01-01',
      machineNo: 'M-04',
    };
    entryRepo.findOne.mockResolvedValue(entry);

    // The ledger still holds an unreversed receipt for this entry.
    const { managerQuery } = useTxManager([
      {
        id: 'led-1',
        transaction_type: 'PRODUCTION_RECEIPT',
        direction: 'IN',
        quantity: 250,
        item_id: 'item-1',
        warehouse_id: 'wh-1',
        uom_id: 'uom-m',
        location_id: null,
        batch_id: null,
      },
    ]);

    await service.remove('entry-1', COMPANY);

    // The ledger was read...
    expect(managerQuery).toHaveBeenCalledWith(expect.stringContaining('FROM stock_ledger'), expect.any(Array));
    // ...and a reversal was written to undo the receipt.
    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        transactionType: 'PRODUCTION_REVERSAL',
        direction: 'OUT',
        quantity: 250,
        itemId: 'item-1',
        warehouseId: 'wh-1',
      }),
      expect.anything(),
    );
    // ...and the balance was put back in the same transaction.
    expect(balanceService.updateBalance).toHaveBeenCalledWith(
      COMPANY, 'item-1', 'wh-1', null, null, 'uom-m', 250, 'OUT', expect.anything(), true,
    );
  });

  it('remove reverses NET of what was already undone, never the full original', async () => {
    // An entry edited down already carries a partial reversal. Re-posting the
    // full original would take the family past zero and corrupt the balance —
    // which is how a delete could over-state stock and then need a manual
    // "Adjust". Netting is idempotent: 100 in − 40 reversed = 60 still held.
    const entry = { id: 'entry-1', companyId: COMPANY, isActive: true, entryDate: '2026-01-01', machineNo: 'M-04' };
    entryRepo.findOne.mockResolvedValue(entry);

    useTxManager([
      { id: 'a', transaction_type: 'PRODUCTION_RECEIPT', direction: 'IN', quantity: 100, item_id: 'item-1', warehouse_id: 'wh-1', uom_id: 'uom-m', location_id: null, batch_id: null },
      { id: 'b', transaction_type: 'PRODUCTION_REVERSAL', direction: 'OUT', quantity: 40, item_id: 'item-1', warehouse_id: 'wh-1', uom_id: 'uom-m', location_id: null, batch_id: null, notes: 'Reversal of PRODUCTION_RECEIPT for production entry (M-04, 2026-01-01)' },
    ]);

    await service.remove('entry-1', COMPANY);

    expect(stockLedgerService.create).toHaveBeenCalledTimes(1);
    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({ transactionType: 'PRODUCTION_REVERSAL', quantity: 60, direction: 'OUT' }),
      expect.anything(),
    );
  });

  it('remove nets the BALANCE to zero while still walking every family back on the ledger', async () => {
    // Receipt 100 in, consumption 100 out: the balance is already square, so
    // the net correction must be nil. But the document is going away, so BOTH
    // families have to be walked back to zero on the journal — otherwise
    // `readPostedMovements` keeps seeing 100 of movement attributed to an
    // entry that no longer exists.
    //
    // The two balance writes are exact opposites (OUT 100, IN 100), which is
    // what makes the net nil. Asserting the SUM rather than "never called" is
    // the point: it pins that the reversal is balanced, not merely absent.
    const entry = { id: 'entry-1', companyId: COMPANY, isActive: true, entryDate: '2026-01-01', machineNo: 'M-04' };
    entryRepo.findOne.mockResolvedValue(entry);

    useTxManager([
      { id: 'a', transaction_type: 'PRODUCTION_RECEIPT', direction: 'IN', quantity: 100, item_id: 'item-1', warehouse_id: 'wh-1', uom_id: 'uom-m', location_id: null, batch_id: null },
      { id: 'b', transaction_type: 'PRODUCTION_CONSUMPTION', direction: 'OUT', quantity: 100, item_id: 'item-1', warehouse_id: 'wh-1', uom_id: 'uom-m', location_id: null, batch_id: null },
    ]);

    await service.remove('entry-1', COMPANY);

    // Both families reversed on the journal...
    expect(stockLedgerService.create).toHaveBeenCalledTimes(2);
    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({ transactionType: 'PRODUCTION_REVERSAL', direction: 'OUT', quantity: 100 }),
      expect.anything(),
    );
    expect(stockLedgerService.create).toHaveBeenCalledWith(
      expect.objectContaining({ transactionType: 'PRODUCTION_REVERSAL', direction: 'IN', quantity: 100 }),
      expect.anything(),
    );
    // ...and the balance comes back exactly where it started.
    const net = balanceService.updateBalance.mock.calls.reduce(
      (sum: number, c: any[]) => sum + (c[7] === 'OUT' ? -c[6] : c[6]),
      0,
    );
    expect(net).toBe(0);
  });

  it('remove is idempotent — a second delete reverses nothing more', async () => {
    // Netting is what makes this safe. A repeated delete, or a delete after an
    // edit already reversed part of the document, must never emit a second
    // correction: that is precisely how a balance could be driven negative and
    // then need a manual "Adjust".
    const entry = { id: 'entry-1', companyId: COMPANY, isActive: true, entryDate: '2026-01-01', machineNo: 'M-04' };
    entryRepo.findOne.mockResolvedValue(entry);

    // Already fully reversed: the ledger holds the receipt AND its reversal.
    useTxManager([
      { id: 'a', transaction_type: 'PRODUCTION_RECEIPT', direction: 'IN', quantity: 100, item_id: 'item-1', warehouse_id: 'wh-1', uom_id: 'uom-m', location_id: null, batch_id: null },
      { id: 'b', transaction_type: 'PRODUCTION_REVERSAL', direction: 'OUT', quantity: 100, item_id: 'item-1', warehouse_id: 'wh-1', uom_id: 'uom-m', location_id: null, batch_id: null, notes: 'Reversal of PRODUCTION_RECEIPT for production entry (M-04, 2026-01-01)' },
    ]);

    await service.remove('entry-1', COMPANY);

    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(balanceService.updateBalance).not.toHaveBeenCalled();
  });

  it('remove never invents stock from a scrap row (audit trail only)', async () => {
    const entry = { id: 'entry-1', companyId: COMPANY, isActive: true, entryDate: '2026-01-01', machineNo: 'M-04' };
    entryRepo.findOne.mockResolvedValue(entry);

    useTxManager([
      { id: 's', transaction_type: 'PRODUCTION_SCRAP', direction: 'OUT', quantity: 150, item_id: 'item-1', warehouse_id: 'wh-1', uom_id: 'uom-m', location_id: null, batch_id: null },
    ]);

    await service.remove('entry-1', COMPANY);

    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(balanceService.updateBalance).not.toHaveBeenCalled();
  });

  it('remove enforces company isolation', async () => {
    entryRepo.findOne.mockResolvedValue(null);
    await expect(service.remove('e-other-company', COMPANY)).rejects.toThrow(NotFoundException);
  });

  it('remove refuses to touch an entry from another division, and reverses nothing', async () => {
    entryRepo.findOne.mockResolvedValue({ id: 'entry-1', companyId: COMPANY, isActive: true, divisionId: 'div-other' });
    const managerQuery = jest.fn();
    (entryRepo.manager.transaction as jest.Mock).mockImplementation(async (cb: any) =>
      cb({ query: managerQuery, getRepository: jest.fn(() => ({ save: jest.fn(), update: jest.fn(), findOne: jest.fn() })) }));

    await expect(service.remove('entry-1', COMPANY, 'u1', ['div-mine']))
      .rejects.toThrow(ForbiddenException);
    // §19: an out-of-scope document must not have its stock reversed either.
    expect(managerQuery).not.toHaveBeenCalled();
    expect(stockLedgerService.create).not.toHaveBeenCalled();
  });
});

describe('ProductionEntryService — multi-item & multi-downtime child persistence', () => {
  it('create persists production item lines (multi-item production)', async () => {
    makeOrgMocks();
    entryItemRepo.save.mockClear();
    entryItemRepo.create.mockClear();

    await service.create({
      ...validDto(),
      items: [
        { lineNumber: 1, itemId: 'item-1', uomId: 'uom-m', targetQuantity: 5000, actualQuantity: 4500, scrapQuantity: 100, runningHours: 7, remarks: 'spool 1' },
        { lineNumber: 2, itemId: 'item-2', uomId: 'uom-m', targetQuantity: 3000, actualQuantity: 2700, scrapQuantity: 50, runningHours: 7, remarks: 'spool 2' },
      ],
    } as any, COMPANY);

    expect(entryItemRepo.save).toHaveBeenCalledTimes(1);
    const rows = entryItemRepo.create.mock.calls.map((c: any) => c[0]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ lineNumber: 1, itemId: 'item-1', actualQuantity: 4500, scrapQuantity: 100 });
    expect(rows[1]).toMatchObject({ lineNumber: 2, itemId: 'item-2', actualQuantity: 2700 });
  });

  it('create persists downtime lines (multi-downtime shift)', async () => {
    makeOrgMocks();
    entryDowntimeRepo.save.mockClear();
    entryDowntimeRepo.create.mockClear();

    await service.create({
      ...validDto(),
      downtimeHours: 3,
      downtimes: [
        { lineNumber: 1, downtimeReasonId: 'reason-setup', downtimeReason: null, downtimeHours: 1, remarks: 'setup' },
        { lineNumber: 2, downtimeReasonId: 'reason-power', downtimeReason: null, downtimeHours: 1, remarks: 'power failure' },
        { lineNumber: 3, downtimeReasonId: 'reason-maint', downtimeReason: null, downtimeHours: 1, remarks: 'maintenance' },
      ],
    } as any, COMPANY);

    expect(entryDowntimeRepo.save).toHaveBeenCalledTimes(1);
    const rows = entryDowntimeRepo.create.mock.calls.map((c: any) => c[0]);
    expect(rows).toHaveLength(3);
    expect(rows.reduce((s: number, r: any) => s + Number(r.downtimeHours), 0)).toBe(3);
    expect(rows[0]).toMatchObject({ downtimeReasonId: 'reason-setup', downtimeHours: 1 });
  });

  it('create persists an "Other" downtime reason text', async () => {
    makeOrgMocks();
    entryDowntimeRepo.create.mockClear();
    await service.create({
      ...validDto(),
      downtimeHours: 0.5,
      downtimes: [{ lineNumber: 1, downtimeReasonId: 'reason-other', downtimeReason: 'custom fault', downtimeHours: 0.5, remarks: '' }],
    } as any, COMPANY);
    const rows = entryDowntimeRepo.create.mock.calls.map((c: any) => c[0]);
    expect(rows[0]).toMatchObject({ downtimeReasonText: 'custom fault' });
  });

  it('findOne attaches child production item + downtime lines ordered by line number', async () => {
    makeOrgMocks();
    entryRepo.findOne.mockResolvedValue({
      id: 'entry-1', companyId: COMPANY, isActive: true, itemId: 'item-1',
      runningHours: 5, downtimeHours: 3,
    });
    entryItemRepo.find.mockResolvedValue([
      { id: 'item-line-1', lineNumber: 1, itemId: 'item-1', actualQuantity: 20, scrapQuantity: 0 },
      { id: 'item-line-2', lineNumber: 2, itemId: 'item-2', actualQuantity: 30, scrapQuantity: 0 },
    ]);
    entryDowntimeRepo.find.mockResolvedValue([
      { id: 'dt-1', lineNumber: 1, downtimeReasonId: 'reason-maint', downtimeReason: { name: 'Machine Maintenance' }, downtimeHours: 1, remarks: 'maintenance' },
      { id: 'dt-2', lineNumber: 2, downtimeReasonId: 'reason-power', downtimeReason: { name: 'Power Failure' }, downtimeHours: 1, remarks: null },
      { id: 'dt-3', lineNumber: 3, downtimeReasonId: 'reason-manpower', downtimeReason: { name: 'Manpower Unavailable' }, downtimeHours: 1, remarks: 'no operator' },
    ]);

    const found: any = await service.findOne('entry-1', COMPANY);

    expect(found.items).toHaveLength(2);
    expect(found.items[0]).toMatchObject({ lineNumber: 1, actualQuantity: 20 });
    expect(found.downtimes).toHaveLength(3);
    expect(found.downtimes.reduce((s: number, d: any) => s + Number(d.downtimeHours), 0)).toBe(3);
    // The reason relation is loaded so the View can show the human-readable name.
    expect(found.downtimes[0].downtimeReason.name).toBe('Machine Maintenance');
    expect(entryDowntimeRepo.find).toHaveBeenCalledWith(expect.objectContaining({
      where: { productionEntryId: 'entry-1' },
      relations: ['downtimeReason'],
    }));
  });

  it('update replaces child lines (delete then re-save)', async () => {
    makeOrgMocks();
    entryRepo.findOne
      .mockResolvedValueOnce({
        id: 'entry-1', companyId: COMPANY, isActive: true,
        divisionId: 'div-1', sectionId: 'sec-1', departmentId: 'dept-1',
        entryDate: '2026-08-21', shiftId: 'shift-1', machineNo: 'SR-01',
        itemId: 'item-1', uomId: 'uom-m', targetQuantity: 8000, actualQuantity: 7200,
        scrapQuantity: 150, runningHours: 7, downtimeHours: 1,
      })
      .mockResolvedValue(null);
    entryRepo.createQueryBuilder.mockReturnValue({
      where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getOne: jest.fn().mockResolvedValue(null),
    });
    entryItemRepo.delete.mockClear();
    entryDowntimeRepo.delete.mockClear();
    entryItemRepo.save.mockClear();
    entryDowntimeRepo.save.mockClear();

    await service.update('entry-1', {
      runningHours: 6,
      items: [{ lineNumber: 1, itemId: 'item-1', uomId: 'uom-m', targetQuantity: 8000, actualQuantity: 6000, scrapQuantity: 0, runningHours: 6, remarks: null }],
      downtimes: [{ lineNumber: 1, downtimeReasonId: 'reason-setup', downtimeReason: null, downtimeHours: 2, remarks: null }],
    } as any, COMPANY);

    expect(entryItemRepo.delete).toHaveBeenCalledWith({ productionEntryId: 'entry-1' });
    expect(entryDowntimeRepo.delete).toHaveBeenCalledWith({ productionEntryId: 'entry-1' });
    expect(entryItemRepo.save).toHaveBeenCalledTimes(1);
    expect(entryDowntimeRepo.save).toHaveBeenCalledTimes(1);
  });

  it('TASK39-B1: remarks-only PATCH preserves every persisted child row (items + downtimes are NOT wiped)', async () => {
    makeOrgMocks();
    entryRepo.findOne
      .mockResolvedValueOnce({
        id: 'entry-1', companyId: COMPANY, isActive: true,
        divisionId: 'div-1', sectionId: 'sec-1', departmentId: 'dept-1',
        entryDate: '2026-08-21', shiftId: 'shift-1', machineNo: 'SR-01',
        itemId: 'item-1', uomId: 'uom-m', targetQuantity: 8000, actualQuantity: 7200,
        scrapQuantity: 150, runningHours: 7, downtimeHours: 1, remarks: 'old remarks',
      })
      .mockResolvedValue(null);
    entryRepo.createQueryBuilder.mockReturnValue({
      where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getOne: jest.fn().mockResolvedValue(null),
    });
    entryItemRepo.delete.mockClear();
    entryDowntimeRepo.delete.mockClear();
    entryItemRepo.save.mockClear();
    entryDowntimeRepo.save.mockClear();

    const updated = await service.update('entry-1', { remarks: 'Updated remarks' } as any, COMPANY);

    expect(updated.remarks).toBe('Updated remarks');
    // The destructive wipe that previously deleted all child lines must NOT fire.
    expect(entryItemRepo.delete).not.toHaveBeenCalled();
    expect(entryDowntimeRepo.delete).not.toHaveBeenCalled();
    // Nothing must be re-saved either — the child rows are left exactly as stored.
    expect(entryItemRepo.save).not.toHaveBeenCalled();
    expect(entryDowntimeRepo.save).not.toHaveBeenCalled();
  });

  it('TASK39-B2: update carrying both child arrays still replaces them (full round-trip PUT keeps working)', async () => {
    makeOrgMocks();
    entryRepo.findOne
      .mockResolvedValueOnce({
        id: 'entry-1', companyId: COMPANY, isActive: true,
        divisionId: 'div-1', sectionId: 'sec-1', departmentId: 'dept-1',
        entryDate: '2026-08-21', shiftId: 'shift-1', machineNo: 'SR-01',
        itemId: 'item-1', uomId: 'uom-m', targetQuantity: 8000, actualQuantity: 7200,
        scrapQuantity: 150, runningHours: 7, downtimeHours: 1,
      })
      .mockResolvedValue(null);
    entryRepo.createQueryBuilder.mockReturnValue({
      where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getOne: jest.fn().mockResolvedValue(null),
    });
    entryItemRepo.delete.mockClear();
    entryDowntimeRepo.delete.mockClear();
    entryItemRepo.create.mockClear();
    entryDowntimeRepo.create.mockClear();

    await service.update('entry-1', {
      runningHours: 6,
      items: [{ lineNumber: 1, itemId: 'item-1', uomId: 'uom-m', targetQuantity: 8000, actualQuantity: 6000, scrapQuantity: 0, runningHours: 6, remarks: null }],
      downtimes: [{ lineNumber: 1, downtimeReasonId: 'reason-setup', downtimeReason: null, downtimeHours: 2, remarks: null }],
    } as any, COMPANY);

    expect(entryItemRepo.delete).toHaveBeenCalledWith({ productionEntryId: 'entry-1' });
    expect(entryDowntimeRepo.delete).toHaveBeenCalledWith({ productionEntryId: 'entry-1' });
    const itemRows = entryItemRepo.create.mock.calls.map((c: any) => c[0]);
    const downtimeRows = entryDowntimeRepo.create.mock.calls.map((c: any) => c[0]);
    expect(itemRows).toHaveLength(1);
    expect(itemRows[0]).toMatchObject({ itemId: 'item-1', actualQuantity: 6000 });
    expect(downtimeRows).toHaveLength(1);
    expect(downtimeRows[0]).toMatchObject({ downtimeReasonId: 'reason-setup', downtimeHours: 2 });
  });

  it('round-trip: create persists child lines that findOne later returns (genuine save→load flow, not aggregate-derived)', async () => {
    makeOrgMocks();
    entryDowntimeRepo.create.mockClear();
    entryItemRepo.create.mockClear();
    entryDowntimeRepo.find.mockClear();
    entryItemRepo.find.mockClear();

    // Simulate the DB rows that create()'s persistChildren actually writes:
    // capture the objects handed to the child repos' create()+save().
    const persistedDowntimes: any[] = [];
    const persistedItems: any[] = [];
    entryDowntimeRepo.create.mockImplementation((row: any) => ({ id: `dt-${row.lineNumber}`, ...row }));
    entryDowntimeRepo.save.mockImplementation(async (rows: any) => (Array.isArray(rows) ? rows : rows));
    entryItemRepo.create.mockImplementation((row: any) => ({ id: `il-${row.lineNumber}`, ...row }));
    entryItemRepo.save.mockImplementation(async (rows: any) => (Array.isArray(rows) ? rows : rows));

    await service.create({
      ...validDto(),
      itemId: 'item-1', uomId: 'uom-m',
      runningHours: 5, downtimeHours: 3,
      items: [
        { lineNumber: 1, itemId: 'item-1', uomId: 'uom-m', targetQuantity: 5000, actualQuantity: 4500, scrapQuantity: 100, runningHours: 5, remarks: 'spool 1' },
        { lineNumber: 2, itemId: 'item-2', uomId: 'uom-m', targetQuantity: 3000, actualQuantity: 2700, scrapQuantity: 50, runningHours: 5, remarks: 'spool 2' },
      ],
      downtimes: [
        { lineNumber: 1, downtimeReasonId: 'reason-maint', downtimeReason: null, downtimeHours: 2, remarks: 'maintenance' },
        { lineNumber: 2, downtimeReasonId: 'reason-power', downtimeReason: null, downtimeHours: 1, remarks: 'power failure' },
      ],
    } as any, COMPANY);

    persistedDowntimes.push(...entryDowntimeRepo.create.mock.calls.map((c: any) => c[0]).flat());
    persistedItems.push(...entryItemRepo.create.mock.calls.map((c: any) => c[0]).flat());

    // Now the DB holds the persisted child rows; findOne must return exactly those.
    entryRepo.findOne.mockResolvedValue({ id: 'e-1', companyId: COMPANY, isActive: true, itemId: 'item-1', runningHours: 5, downtimeHours: 3 });
    entryItemRepo.find.mockResolvedValue(persistedItems.sort((a: any, b: any) => a.lineNumber - b.lineNumber));
    entryDowntimeRepo.find.mockResolvedValue(
      persistedDowntimes.sort((a: any, b: any) => a.lineNumber - b.lineNumber)
    );

    const found: any = await service.findOne('e-1', COMPANY);

    // The View renders these persisted child lines directly (not the aggregate downtimeHours).
    expect(found.downtimes).toHaveLength(2);
    expect(found.downtimes.reduce((s: number, d: any) => s + Number(d.downtimeHours), 0)).toBe(3);
    expect(found.items).toHaveLength(2);
    expect(found.items[0]).toMatchObject({ lineNumber: 1, actualQuantity: 4500, remarks: 'spool 1' });
    // The persisted downtime reason ids survive the full create→findOne round-trip.
    expect(found.downtimes.map((d: any) => d.downtimeReasonId).sort()).toEqual(['reason-maint', 'reason-power']);
    expect(found.downtimes.map((d: any) => d.remarks).sort()).toEqual(['maintenance', 'power failure']);
  });
});

describe('ProductionEntryService — machine entry status (duplicate pre-check)', () => {
  const machines = [
    { id: 'm-uuid-1', machineId: 'MCH001', machineCode: 'SR-01', name: 'Spiral 1', isActive: true, divisionId: 'div-1', sectionId: 'sec-1', departmentId: 'dept-1', department: { id: 'dept-1', name: 'Spiral' } },
    { id: 'm-uuid-2', machineId: 'MCH002', machineCode: 'SR-02', name: 'Spiral 2', isActive: true, divisionId: 'div-1', sectionId: 'sec-1', departmentId: 'dept-1', department: { id: 'dept-1', name: 'Spiral' } },
    { id: 'm-uuid-3', machineId: 'MCH003', machineCode: 'BL-01', name: 'Barrel 1', isActive: true, divisionId: 'div-1', sectionId: 'sec-1', departmentId: 'dept-2', department: { id: 'dept-2', name: 'Plating' } },
  ];

  const mockQbs = (entryRows: any[]) => {
    const machineQb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(machines),
    };
    const entryQb = {
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(entryRows),
    };
    machineRepo.createQueryBuilder.mockReturnValue(machineQb);
    entryRepo.createQueryBuilder.mockReturnValue(entryQb);
    return { machineQb, entryQb };
  };

  it('flags machines with an active entry as ENTERED and the rest ENTRY_REQUIRED with correct counts', async () => {
    const rows = [
      { id: 'e1', machineNo: 'SR-01', itemId: 'item-1', targetQuantity: '100', actualQuantity: '80', item: { name: 'Cable A' } },
    ];
    mockQbs(rows);

    const res = await service.getMachineEntryStatus(COMPANY, { entryDate: '2026-08-23', shiftId: 'shift-1' });

    expect(res.data).toHaveLength(3);
    expect(res.data.find((m) => m.machineCode === 'SR-01')!.status).toBe('ENTERED');
    expect(res.data.find((m) => m.machineCode === 'SR-01')!.entryCount).toBe(1);
    expect(res.data.find((m) => m.machineCode === 'SR-01')!.entries[0].itemName).toBe('Cable A');
    expect(res.data.find((m) => m.machineCode === 'SR-02')!.status).toBe('ENTRY_REQUIRED');
    expect(res.data.find((m) => m.machineCode === 'BL-01')!.status).toBe('ENTRY_REQUIRED');
    expect(res.meta).toEqual({
      totalMachines: 3, enteredCount: 1, entryRequiredCount: 2,
      entryDate: '2026-08-23', shiftId: 'shift-1',
    });
  });

  it('matches machine_no case-insensitively and groups multiple entries per machine', async () => {
    const rows = [
      { id: 'e1', machineNo: 'sr-02', itemId: 'item-1', targetQuantity: '10', actualQuantity: '5', item: null },
      { id: 'e2', machineNo: 'SR-02', itemId: 'item-2', targetQuantity: '20', actualQuantity: '9', item: null },
    ];
    mockQbs(rows);

    const res = await service.getMachineEntryStatus(COMPANY, { entryDate: '2026-08-23', shiftId: 'shift-1' });

    const sr2 = res.data.find((m) => m.machineCode === 'SR-02')!;
    expect(sr2.status).toBe('ENTERED');
    expect(sr2.entryCount).toBe(2);
    expect(sr2.entries.map((e) => e.id)).toEqual(['e1', 'e2']);
  });

  it('applies organizational filters to both machines and entries queries', async () => {
    const { entryQb } = mockQbs([]);

    await service.getMachineEntryStatus(COMPANY, {
      entryDate: '2026-08-23', shiftId: 'shift-1',
      divisionId: 'div-1', sectionId: 'sec-1', departmentId: 'dept-1',
    });

    const entryAndWheres = entryQb.andWhere.mock.calls.map((c) => c[0] as string);
    expect(entryAndWheres.some((s) => s.includes('pe.divisionId'))).toBe(true);
    expect(entryAndWheres.some((s) => s.includes('pe.sectionId'))).toBe(true);
    expect(entryAndWheres.some((s) => s.includes('pe.departmentId'))).toBe(true);
    expect(entryAndWheres.some((s) => s.includes('pe.entryDate'))).toBe(true);
    expect(entryAndWheres.some((s) => s.includes('pe.shiftId'))).toBe(true);
  });

  it('rejects an unknown shift for this company', async () => {
    shiftRepo.findOne.mockResolvedValue(null);
    mockQbs([]);
    await expect(
      service.getMachineEntryStatus(COMPANY, { entryDate: '2026-08-23', shiftId: 'shift-x' }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('ProductionEntryService — PROMPT-11: item-scoped target resolution', () => {
  const machineLinkedDto = () => ({
    ...validDto(),
    machineId: 'm-1',
    machineNo: undefined as unknown as string,
    uomId: 'uom-kg',
    targetQuantity: undefined as unknown as number,
    runningHours: 8,
  });

  const mockLinkedMachine = () => {
    machineRepo.findOne.mockResolvedValue({ id: 'm-1', companyId: COMPANY, machineCode: 'NP-02', isActive: true, departmentId: 'dept-1' });
  };

  it('prefers the item-scoped target (resolveEffectiveEntity called with itemId)', async () => {
    makeOrgMocks();
    mockLinkedMachine();
    machineTargetService.resolveEffectiveEntity.mockImplementation(async (_c: string, _m: string, _s: string, _d: string, _fb: boolean, _u: string | undefined, itemId?: string) =>
      itemId === 'item-1'
        ? { target: { id: 'mt-item', itemId: 'item-1', uomId: 'uom-kg', targetQuantity: 5000, standardHours: 8, item: { itemCode: 'WIRE' } }, usedGeneralFallback: false }
        : { target: null, usedGeneralFallback: false });
    const saved = await service.create(machineLinkedDto() as any, COMPANY);
    const firstCall = machineTargetService.resolveEffectiveEntity.mock.calls[0];
    expect(firstCall[6]).toBe('item-1');
    expect(saved.targetQuantity).toBe(5000); // 8h working hours = full standard target
    expect(saved.uomId).toBe('uom-kg'); // target UOM is authoritative
    expect(saved.machineTargetId).toBe('mt-item');
    expect(saved.calculatedTarget).toBe(5000);
  });

  it('falls back to the legacy generic target when the item has no specific one', async () => {
    makeOrgMocks();
    mockLinkedMachine();
    machineTargetService.resolveEffectiveEntity
      .mockResolvedValueOnce({ target: null, usedGeneralFallback: false }) // item-specific pass: miss
      .mockResolvedValueOnce({
        target: { id: 'mt-generic', itemId: null, uomId: 'uom-kg', targetQuantity: 4000, standardHours: 8 },
        usedGeneralFallback: false,
      }); // legacy pass: hit
    const saved = await service.create(machineLinkedDto() as any, COMPANY);
    expect(machineTargetService.resolveEffectiveEntity).toHaveBeenCalledTimes(2);
    expect(machineTargetService.resolveEffectiveEntity.mock.calls[1][6]).toBeUndefined();
    expect(saved.targetQuantity).toBe(4000);
    expect(saved.machineTargetId).toBe('mt-generic');
  });

  it('prorates the resolved target for partial working hours (6h of an 8h/5000 shift → 3750)', async () => {
    makeOrgMocks();
    mockLinkedMachine();
    machineTargetService.resolveEffectiveEntity.mockImplementation(async (_c: string, _m: string, _s: string, _d: string, _fb: boolean, _u: string | undefined, itemId?: string) =>
      itemId === 'item-1'
        ? { target: { id: 'mt-item', itemId: 'item-1', uomId: 'uom-kg', targetQuantity: 5000, standardHours: 8 }, usedGeneralFallback: false }
        : { target: null, usedGeneralFallback: false });
    const saved = await service.create({ ...machineLinkedDto(), runningHours: 6 } as any, COMPANY);
    expect(saved.targetQuantity).toBe(3750);
  });

  it('ignores a manually entered targetQuantity when a machine target governs the entry (Machine Target Master wins)', async () => {
    makeOrgMocks();
    mockLinkedMachine();
    machineTargetService.resolveEffectiveEntity.mockImplementation(async (_c: string, _m: string, _s: string, _d: string, _fb: boolean, _u: string | undefined, itemId?: string) =>
      itemId === 'item-1'
        ? { target: { id: 'mt-item', itemId: 'item-1', uomId: 'uom-kg', targetQuantity: 5000, standardHours: 8 }, usedGeneralFallback: false }
        : { target: null, usedGeneralFallback: false });
    // Since 16 Oct the client-echoed target no longer blocks the entry; the
    // calculated machine target replaces it.
    const saved = await service.create({ ...machineLinkedDto(), runningHours: 7, targetQuantity: 9999 } as any, COMPANY);
    expect(saved.targetQuantity).not.toBe(9999);
    expect(Number(saved.targetQuantity)).toBeGreaterThan(0);
  });

  it('rejects entries when no target exists at all for the machine+shift', async () => {
    makeOrgMocks();
    mockLinkedMachine();
    await expect(service.create(machineLinkedDto() as any, COMPANY)).rejects.toThrow(/No active target is configured/);
  });

  it('rejects an entry whose requested UOM differs from the resolved target UOM', async () => {
    makeOrgMocks();
    mockLinkedMachine();
    machineTargetService.resolveEffectiveEntity.mockResolvedValue({
      target: { id: 'mt-item', itemId: 'item-1', uomId: 'uom-kg', targetQuantity: 5000, standardHours: 8, item: { itemCode: 'WIRE' } },
      usedGeneralFallback: false,
    });
    await expect(
      service.create({ ...machineLinkedDto(), uomId: 'uom-meter' } as any, COMPANY),
    ).rejects.toThrow(/Incompatible UOM/);
  });
});

describe('ProductionEntryService — PROMPT-11: derived-UOM validation (PROMPT-09 calculator)', () => {
  const uomById = (id: string) => {
    const map: Record<string, { code: string; uomType: string }> = {
      'uom-m': { code: 'M', uomType: 'LENGTH' },
      'uom-kg': { code: 'KG', uomType: 'WEIGHT' },
      'uom-pcs': { code: 'PCS', uomType: 'COUNT' },
    };
    return map[id] ?? null;
  };

  const enableCalculatorUoms = () => {
    uomConversionRepo.manager.getRepository = jest.fn().mockReturnValue({
      findOne: jest.fn(async (opts: { where: { id: string } }) => uomById(opts.where.id)),
    });
  };

  it('accepts KG production recorded in PCS when the item carries piecesPerKg (derived conversion, no table row)', async () => {
    makeOrgMocks();
    enableCalculatorUoms();
    itemRepo.findOne.mockResolvedValue({
      id: 'item-1', companyId: COMPANY, itemCode: 'WIRE', status: 'ACTIVE',
      baseUomId: 'uom-kg', piecesPerKg: 10.672,
    });
    const saved = await service.create({ ...validDto(), uomId: 'uom-pcs' } as any, COMPANY);
    expect(saved.uomId).toBe('uom-pcs');
  });

  it('accepts a same-family alternative UOM without any conversion data', async () => {
    makeOrgMocks();
    enableCalculatorUoms();
    itemRepo.findOne.mockResolvedValue({
      id: 'item-1', companyId: COMPANY, itemCode: 'ROD', status: 'ACTIVE',
      baseUomId: 'uom-kg',
    });
    // uom-pcs vs KG would fail, but another WEIGHT-family UOM passes via familyOf identity.
    uomConversionRepo.manager.getRepository = jest.fn().mockReturnValue({
      findOne: jest.fn(async (opts: { where: { id: string } }) =>
        opts.where.id === 'uom-kg' ? { code: 'KG', uomType: 'WEIGHT' } : opts.where.id === 'uom-lb' ? { code: 'LB', uomType: 'WEIGHT' } : null),
    });
    const saved = await service.create({ ...validDto(), uomId: 'uom-lb' } as any, COMPANY);
    expect(saved.uomId).toBe('uom-lb');
  });

  it('rejects PCS with a clear missing-data message when the LENGTH-based item has no piece data', async () => {
    makeOrgMocks();
    enableCalculatorUoms();
    itemRepo.findOne.mockResolvedValue({
      id: 'item-1', companyId: COMPANY, itemCode: 'NIPPLE', status: 'ACTIVE',
      baseUomId: 'uom-m', piecesPerKg: 400,
    });
    await expect(
      service.create({ ...validDto(), uomId: 'uom-pcs' } as any, COMPANY),
    ).rejects.toThrow(/requires conversion data that item 'NIPPLE' does not have/);
  });

  it('still rejects UOMs outside the production families entirely', async () => {
    makeOrgMocks();
    enableCalculatorUoms();
    itemRepo.findOne.mockResolvedValue({
      id: 'item-1', companyId: COMPANY, itemCode: 'WIRE', status: 'ACTIVE',
      baseUomId: 'uom-kg', piecesPerKg: 10,
    });
    await expect(
      service.create({ ...validDto(), uomId: 'uom-bad' } as any, COMPANY),
    ).rejects.toThrow(/not valid for item 'WIRE'/);
  });
});

describe('ProductionEntryService — PROMPT-11: enriched entry-context preview', () => {
  it('returns the target resolution plus shift plannedHours and the effective route', async () => {
    machineTargetService.resolve.mockResolvedValue({ effectiveTargetRecordId: 'mt-9', usedGeneralFallback: false, standardTarget: 5000 });
    productionRoutingService.getEffectiveRouteForItem.mockResolvedValue({
      id: 'route-1', routingCode: 'RT-1', name: 'Wire line',
      operations: [{ id: 'op-1', sequenceNo: 10 }],
    });
    const res = await service.resolveEntryContext(COMPANY, {
      machineId: 'm-1', shiftId: 'shift-1', productionDate: '2026-08-24', itemId: 'item-1',
    });
    expect(res.effectiveTargetRecordId).toBe('mt-9');
    expect(res.plannedHours).toBe(8);
    expect(res.route.routingCode).toBe('RT-1');
    expect(productionRoutingService.getEffectiveRouteForItem).toHaveBeenCalledWith('item-1', COMPANY);
  });

  it('treats a missing route as non-fatal (route: null) and skips lookup without an item', async () => {
    machineTargetService.resolve.mockResolvedValue({ effectiveTargetRecordId: 'mt-9', usedGeneralFallback: false });
    productionRoutingService.getEffectiveRouteForItem.mockRejectedValue(new NotFoundException('no routing'));
    const withItem = await service.resolveEntryContext(COMPANY, {
      machineId: 'm-1', shiftId: 'shift-1', productionDate: '2026-08-24', itemId: 'item-x',
    });
    expect(withItem.route).toBeNull();
    const noItem = await service.resolveEntryContext(COMPANY, {
      machineId: 'm-1', shiftId: 'shift-1', productionDate: '2026-08-24',
    });
    expect(noItem.route).toBeNull();
    expect(productionRoutingService.getEffectiveRouteForItem).toHaveBeenCalledTimes(1);
  });

  it('findAll supports the new machineId/uomId/search filters', async () => {
    const qbMock = {
      leftJoin: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({}),
      getRawMany: jest.fn().mockResolvedValue([]),
      addSelect: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      setParameter: jest.fn().mockReturnThis(),
      setParameters: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    };
    entryRepo.createQueryBuilder.mockReturnValue(qbMock);
    await service.findAll(COMPANY, { machineId: 'm-1', uomId: 'uom-kg', search: 'ali' });
    const wheres = qbMock.andWhere.mock.calls.map((c: any[]) => c[0] as string);
    expect(wheres.some((w) => w.includes('pe.machineId'))).toBe(true);
    expect(wheres.some((w) => w.includes('pe.uomId'))).toBe(true);
    expect(wheres.some((w) => w.includes('ILIKE :search'))).toBe(true);
  });
});

describe('ProductionEntryService — automatic BOM consumption', () => {
  const setupBom = (opts?: { baseQuantity?: number; lines?: Array<any> }) => {
    const baseQuantity = opts?.baseQuantity ?? 1;
    bomRepo.find.mockResolvedValue([{ id: 'bom-1', productId: 'item-1', baseQuantity, status: 'ACTIVE', effectiveFrom: null, effectiveTo: null }]);
    bomLineRepo.find.mockResolvedValue(opts?.lines ?? [
      { id: 'bl-1', lineNumber: 1, itemId: 'raw-a', quantity: 0.8, uomId: 'uom-kg', scrapFactor: 0, yieldPercentage: 100 },
      { id: 'bl-2', lineNumber: 2, itemId: 'raw-b', quantity: 0.1, uomId: 'uom-kg', scrapFactor: 0, yieldPercentage: 100 },
    ]);
    itemRepo.findOne.mockImplementation(({ where }: any) =>
      where.id === 'item-1'
        ? Promise.resolve({ id: 'item-1', companyId: COMPANY, itemCode: 'FG-SPIRAL', baseUomId: 'uom-m', status: 'ACTIVE' })
        : Promise.resolve({ id: where.id, companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE' }),
    );
    uomRepo.findOne.mockResolvedValue({ id: 'uom-kg', code: 'kg' });
    warehouseRepo.findOne.mockResolvedValue({ id: 'rw-wh-1', status: 'ACTIVE' });
  };
  const entry = () => ({ ...validDto(), postToInventory: true, warehouseId: 'wh-1', rawMaterialWarehouseId: 'rw-wh-1' } as any);

  it('consumes all ACTIVE BOM components and then posts the production receipt', async () => {
    makeOrgMocks();
    setupBom();
    balanceService.getAvailableStock.mockResolvedValue(100000);
    const saved = await service.create(entry(), COMPANY);

    const consumes = stockLedgerService.create.mock.calls.filter((c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION');
    expect(consumes.length).toBe(2);
    // Consumption basis = good output + scrap = 7200 + 150 = 7350 (raw material
    // is consumed for the rejected output too): 0.8×7350 and 0.1×7350.
    expect(consumes[0][0]).toMatchObject({ itemId: 'raw-a', quantity: 5880, direction: 'OUT', uomId: 'uom-kg', referenceType: 'PRODUCTION_ENTRY', referenceId: 'entry-1', warehouseId: 'rw-wh-1' });
    expect(consumes[1][0]).toMatchObject({ itemId: 'raw-b', quantity: 735 });

    const receipt = stockLedgerService.create.mock.calls.find((c: any) => c[0].transactionType === 'PRODUCTION_RECEIPT');
    expect(receipt[0]).toMatchObject({ itemId: 'item-1', direction: 'IN', warehouseId: 'wh-1', quantity: 7200 });

    const outs = balanceService.updateBalance.mock.calls.filter((c: any) => c[7] === 'OUT');
    expect(outs.length).toBe(2);
    expect(outs[0]).toEqual([COMPANY, 'raw-a', 'rw-wh-1', null, null, 'uom-kg', 5880, 'OUT', expect.anything()]);
    expect(saved.rawMaterialWarehouseId).toBe('rw-wh-1');
  });

  it('rejects production when a component is insufficient — no partial deduction, no receipt', async () => {
    makeOrgMocks();
    setupBom();
    balanceService.getAvailableStock.mockImplementation((_c: any, itemId: string) =>
      Promise.resolve(itemId === 'raw-a' ? 100 : 100000));
    await expect(service.create(entry(), COMPANY)).rejects.toThrow('Raw material stock is insufficient');
    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(balanceService.updateBalance).not.toHaveBeenCalled();
  });

  it('rejects when the production item has no ACTIVE BOM', async () => {
    makeOrgMocks();
    bomRepo.find.mockResolvedValue([]);
    warehouseRepo.findOne.mockResolvedValue({ id: 'rw-wh-1', status: 'ACTIVE' });
    await expect(service.create(entry(), COMPANY)).rejects.toThrow('No ACTIVE BOM exists');
    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(balanceService.updateBalance).not.toHaveBeenCalled();
  });

  it('computes requirement from BOM base quantity, scrap factor and yield %', async () => {
    makeOrgMocks();
    setupBom({ baseQuantity: 2, lines: [
      { id: 'bl-1', lineNumber: 1, itemId: 'raw-a', quantity: 0.5, uomId: 'uom-kg', scrapFactor: 0.1, yieldPercentage: 80 },
    ] });
    balanceService.getAvailableStock.mockResolvedValue(100000);
    await service.create(entry(), COMPANY);
    const consumes = stockLedgerService.create.mock.calls.filter((c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION');
    // units = (7200 + 150) / 2 = 3675; req = 3675 * 0.5 * (1.1) / 0.8 = 2526.5625
    expect(consumes[0][0].quantity).toBe(2526.5625);
  });

  it('rejects an invalid raw-material source warehouse', async () => {
    makeOrgMocks();
    setupBom();
    warehouseRepo.findOne.mockResolvedValue(null);
    await expect(service.create(entry(), COMPANY)).rejects.toThrow('Raw Material Source Warehouse not found');
  });

  it('TASK34B-J: consumes the exact Item Master IN Item even when the ACTIVE BOM does not list it', async () => {
    makeOrgMocks();
    setupBom();
    itemRepo.findOne.mockImplementation(({ where }: any) => {
      if (where.id === 'item-1') return Promise.resolve({ id: 'item-1', companyId: COMPANY, itemCode: 'FG-SPIRAL', baseUomId: 'uom-m', status: 'ACTIVE', productionInItemId: 'raw-x' });
      if (where.id === 'raw-a') return Promise.resolve({ id: 'raw-a', companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE' });
      if (where.id === 'raw-b') return Promise.resolve({ id: 'raw-b', companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE' });
      if (where.id === 'raw-x') return Promise.resolve({ id: 'raw-x', companyId: COMPANY, baseUomId: 'uom-m', status: 'ACTIVE' });
      return Promise.resolve({ id: where.id, companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE' });
    });
    balanceService.getAvailableStock.mockResolvedValue(100000);
    await service.create(entry(), COMPANY);

    const consumes = stockLedgerService.create.mock.calls.filter((c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION');
    // BOM lines (raw-a, raw-b) PLUS the authoritative Item Master IN Item (raw-x)
    // at 1:1 per unit (scrap-inclusive: 7200 + 150 = 7350 units).
    expect(consumes.length).toBe(3);
    expect(consumes[0][0]).toMatchObject({ itemId: 'raw-a', quantity: 5880, direction: 'OUT', warehouseId: 'rw-wh-1' });
    expect(consumes[1][0]).toMatchObject({ itemId: 'raw-b', quantity: 735 });
    expect(consumes[2][0]).toMatchObject({ itemId: 'raw-x', quantity: 7350, uomId: 'uom-m', direction: 'OUT' });
  });

  it('TASK34B-K: consumes the exact Item Master IN Item even when no BOM exists', async () => {
    makeOrgMocks();
    bomRepo.find.mockResolvedValue([]);
    warehouseRepo.findOne.mockResolvedValue({ id: 'rw-wh-1', status: 'ACTIVE' });
    itemRepo.findOne.mockImplementation(({ where }: any) => {
      if (where.id === 'item-1') return Promise.resolve({ id: 'item-1', companyId: COMPANY, itemCode: 'FG-SPIRAL', baseUomId: 'uom-m', status: 'ACTIVE', productionInItemId: 'raw-x' });
      if (where.id === 'raw-x') return Promise.resolve({ id: 'raw-x', companyId: COMPANY, baseUomId: 'uom-m', status: 'ACTIVE' });
      return Promise.resolve({ id: where.id, companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE' });
    });
    uomRepo.findOne.mockResolvedValue({ id: 'uom-m', code: 'M' });
    balanceService.getAvailableStock.mockResolvedValue(100000);
    await service.create(entry(), COMPANY);

    const consumes = stockLedgerService.create.mock.calls.filter((c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION');
    expect(consumes.length).toBe(1);
    expect(consumes[0][0]).toMatchObject({ itemId: 'raw-x', quantity: 7350, direction: 'OUT', uomId: 'uom-m', referenceId: 'entry-1' });

    const receipt = stockLedgerService.create.mock.calls.find((c: any) => c[0].transactionType === 'PRODUCTION_RECEIPT');
    expect(receipt[0]).toMatchObject({ itemId: 'item-1', direction: 'IN', warehouseId: 'wh-1', quantity: 7200 });
  });

  it('WIP-CS-006 (2,010 M, routing path): consumes 74.37 KG of FLAT-STRIP-005 (0.037) and 90.45 KG of FLAT-STRIP-006 (0.045) instead of product 0.0820 or 50/50', async () => {
    makeOrgMocks();
    bomRepo.find.mockResolvedValue([]);
    warehouseRepo.findOne.mockResolvedValue({ id: 'wh-ccd-ft', warehouseCode: 'CCD-FT-001', status: 'ACTIVE' });
    productionRoutingService.getEffectiveRouteForItem.mockResolvedValue({
      routingCode: 'RT-CS-006',
      operations: [
        {
          outputs: [{ itemId: 'item-cs-006' }],
          inputs: [
            { itemId: 'strip-005', uomId: 'uom-kg', quantity: 1, sourceWarehouseId: 'wh-ccd-ft' },
            { itemId: 'strip-006', uomId: 'uom-kg', quantity: 1, sourceWarehouseId: 'wh-ccd-ft' },
          ],
        },
      ],
    });
    itemRepo.findOne.mockImplementation(({ where }: any) => {
      const id = where?.id;
      if (id === 'item-cs-006') {
        return Promise.resolve({
          id: 'item-cs-006',
          companyId: COMPANY,
          itemCode: 'WIP-CS-006',
          name: 'Spiral Core 5.75 mm DS',
          baseUomId: 'uom-m',
          baseUom: { id: 'uom-m', code: 'M', uomType: 'LENGTH' },
          weightPerMeter: 0.0820,
          productionInItemId: 'strip-005',
          productionInItemId2: 'strip-006',
          status: 'ACTIVE',
        });
      }
      if (id === 'strip-005') {
        return Promise.resolve({
          id: 'strip-005',
          companyId: COMPANY,
          itemCode: 'FLAT-STRIP-005',
          name: 'Flat Strip T 0.80 × W 1.85 mm',
          baseUomId: 'uom-kg',
          baseUom: { id: 'uom-kg', code: 'KG', uomType: 'WEIGHT' },
          weightPerMeter: 0.037,
          status: 'ACTIVE',
        });
      }
      if (id === 'strip-006') {
        return Promise.resolve({
          id: 'strip-006',
          companyId: COMPANY,
          itemCode: 'FLAT-STRIP-006',
          name: 'Flat Strip T 0.95 × W 2.10 mm',
          baseUomId: 'uom-kg',
          baseUom: { id: 'uom-kg', code: 'KG', uomType: 'WEIGHT' },
          weightPerMeter: 0.045,
          status: 'ACTIVE',
        });
      }
      return Promise.resolve(null);
    });
    uomRepo.findOne.mockImplementation(({ where }: any) =>
      where?.id === 'uom-m'
        ? Promise.resolve({ id: 'uom-m', code: 'M' })
        : Promise.resolve({ id: 'uom-kg', code: 'KG' }),
    );
    balanceService.getAvailableStock.mockResolvedValue(10000);

    await service.create(
      {
        ...validDto(),
        itemId: 'item-cs-006',
        uomId: 'uom-m',
        targetQuantity: 2010,
        actualQuantity: 2010,
        scrapQuantity: 0,
        postToInventory: true,
        warehouseId: 'wh-cs',
        rawMaterialWarehouseId: 'wh-ccd-ft',
      } as any,
      COMPANY,
    );

    const consumes = stockLedgerService.create.mock.calls.filter(
      (c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION',
    );
    expect(consumes).toHaveLength(2);
    expect(consumes[0][0]).toMatchObject({ itemId: 'strip-005', quantity: 74.37, direction: 'OUT', warehouseId: 'wh-ccd-ft' });
    expect(consumes[1][0]).toMatchObject({ itemId: 'strip-006', quantity: 90.45, direction: 'OUT', warehouseId: 'wh-ccd-ft' });
    expect(Math.round((consumes[0][0].quantity + consumes[1][0].quantity) * 100) / 100).toBe(164.82);
  });

  it('WIP-CS-006 (2,010 M, non-routing Item Master / BOM path): consumes 74.37 KG of FLAT-STRIP-005 and 90.45 KG of FLAT-STRIP-006', async () => {
    makeOrgMocks();
    productionRoutingService.getEffectiveRouteForItem.mockResolvedValue(null);
    bomRepo.find.mockResolvedValue([]);
    warehouseRepo.findOne.mockResolvedValue({ id: 'wh-ccd-ft', warehouseCode: 'CCD-FT-001', status: 'ACTIVE' });
    itemRepo.findOne.mockImplementation(({ where }: any) => {
      const id = where?.id;
      const code = where?.itemCode;
      if (id === 'item-cs-006') {
        return Promise.resolve({
          id: 'item-cs-006',
          companyId: COMPANY,
          itemCode: 'WIP-CS-006',
          name: 'Spiral Core 5.75 mm DS',
          baseUomId: 'uom-m',
          baseUom: { id: 'uom-m', code: 'M', uomType: 'LENGTH' },
          weightPerMeter: 0.0820,
          productionInItemId: 'strip-005',
          productionInItemId2: 'strip-006',
          status: 'ACTIVE',
        });
      }
      if (id === 'strip-005' || code === 'FLAT-STRIP-005') {
        return Promise.resolve({
          id: 'strip-005',
          companyId: COMPANY,
          itemCode: 'FLAT-STRIP-005',
          baseUomId: 'uom-kg',
          baseUom: { id: 'uom-kg', code: 'KG', uomType: 'WEIGHT' },
          weightPerMeter: 0.037,
          status: 'ACTIVE',
        });
      }
      if (id === 'strip-006' || code === 'FLAT-STRIP-006') {
        return Promise.resolve({
          id: 'strip-006',
          companyId: COMPANY,
          itemCode: 'FLAT-STRIP-006',
          baseUomId: 'uom-kg',
          baseUom: { id: 'uom-kg', code: 'KG', uomType: 'WEIGHT' },
          weightPerMeter: 0.045,
          status: 'ACTIVE',
        });
      }
      return Promise.resolve(null);
    });
    uomRepo.findOne.mockResolvedValue({ id: 'uom-m', code: 'M' });
    balanceService.getAvailableStock.mockResolvedValue(10000);

    await service.create(
      {
        ...validDto(),
        itemId: 'item-cs-006',
        uomId: 'uom-m',
        targetQuantity: 2010,
        actualQuantity: 2010,
        scrapQuantity: 0,
        postToInventory: true,
        warehouseId: 'wh-cs',
        rawMaterialWarehouseId: 'wh-ccd-ft',
      } as any,
      COMPANY,
    );

    const consumes = stockLedgerService.create.mock.calls.filter(
      (c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION',
    );
    expect(consumes).toHaveLength(2);
    expect(consumes[0][0]).toMatchObject({ itemId: 'strip-005', quantity: 74.37, direction: 'OUT', warehouseId: 'wh-ccd-ft' });
    expect(consumes[1][0]).toMatchObject({ itemId: 'strip-006', quantity: 90.45, direction: 'OUT', warehouseId: 'wh-ccd-ft' });
  });

  it('WIP-CS-006 (PE-2026-04231: 1,050 M good + 10.98 M scrap = 1,060.98 M): deducts 39.2563 KG from FLAT-STRIP-005 and 47.7441 KG from FLAT-STRIP-006 (total 87.0004 KG, preserves CCD-FT-022, blocks stale combined weight)', async () => {
    makeOrgMocks();
    bomRepo.find.mockResolvedValue([]);
    warehouseRepo.findOne.mockImplementation(async ({ where }: any) => {
      if (where?.id === 'wh-ft-022') {
        return { id: 'wh-ft-022', companyId: COMPANY, warehouseCode: 'CCD-FT-022', name: 'CCD Flattening Warehouse', status: 'ACTIVE' };
      }
      if (where?.warehouseCode === 'CCD-FT-001') {
        return { id: 'wh-wrong-001', companyId: COMPANY, warehouseCode: 'CCD-FT-001', status: 'ACTIVE' };
      }
      return { id: where?.id || 'wh-ft-022', companyId: COMPANY, status: 'ACTIVE' };
    });
    productionRoutingService.getEffectiveRouteForItem.mockResolvedValue({
      id: 'rtg-109',
      routingCode: 'RTG-109',
      operations: [
        {
          id: 'op-50',
          sequenceNo: 50,
          operationName: 'Spiral',
          inputs: [
            // Even if a stale routing row held the combined 0.082 weight, per-component weightPerMeter must win!
            { itemId: 'strip-005', uomId: 'uom-kg', quantity: 0.082, sourceWarehouseId: null },
            { itemId: 'strip-006', uomId: 'uom-kg', quantity: 0.082, sourceWarehouseId: null },
          ],
          outputs: [{ itemId: 'item-cs-006', quantity: 1 }],
        },
      ],
    });
    itemRepo.findOne.mockImplementation(({ where }: any) => {
      const id = where?.id;
      const code = where?.itemCode;
      if (id === 'item-cs-006') {
        return Promise.resolve({
          id: 'item-cs-006',
          companyId: COMPANY,
          itemCode: 'WIP-CS-006',
          name: 'Spiral Core 5.75 mm DS',
          baseUomId: 'uom-m',
          baseUom: { id: 'uom-m', code: 'M', uomType: 'LENGTH' },
          weightPerMeter: 0.082,
          productionInItemId: 'strip-005',
          productionInItemId2: 'strip-006',
          status: 'ACTIVE',
        });
      }
      if (id === 'strip-005' || code === 'FLAT-STRIP-005') {
        return Promise.resolve({
          id: 'strip-005',
          companyId: COMPANY,
          itemCode: 'FLAT-STRIP-005',
          baseUomId: 'uom-kg',
          baseUom: { id: 'uom-kg', code: 'KG', uomType: 'WEIGHT' },
          weightPerMeter: 0.037,
          status: 'ACTIVE',
        });
      }
      if (id === 'strip-006' || code === 'FLAT-STRIP-006') {
        return Promise.resolve({
          id: 'strip-006',
          companyId: COMPANY,
          itemCode: 'FLAT-STRIP-006',
          baseUomId: 'uom-kg',
          baseUom: { id: 'uom-kg', code: 'KG', uomType: 'WEIGHT' },
          weightPerMeter: 0.045,
          status: 'ACTIVE',
        });
      }
      return Promise.resolve(null);
    });
    uomRepo.findOne.mockResolvedValue({ id: 'uom-m', code: 'M' });
    balanceService.getAvailableStock.mockResolvedValue(10000);

    await service.create(
      {
        ...validDto(),
        itemId: 'item-cs-006',
        uomId: 'uom-m',
        targetQuantity: 1300,
        actualQuantity: 1050,
        scrapQuantity: 10.98,
        postToInventory: true,
        warehouseId: 'wh-cs-033',
        rawMaterialWarehouseId: 'wh-ft-022',
      } as any,
      COMPANY,
    );

    const consumes = stockLedgerService.create.mock.calls.filter(
      (c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION',
    );
    expect(consumes).toHaveLength(2);
    expect(consumes[0][0]).toMatchObject({ itemId: 'strip-005', quantity: 39.2563, direction: 'OUT', warehouseId: 'wh-ft-022' });
    expect(consumes[1][0]).toMatchObject({ itemId: 'strip-006', quantity: 47.7441, direction: 'OUT', warehouseId: 'wh-ft-022' });
    expect(Math.round((consumes[0][0].quantity + consumes[1][0].quantity) * 1000) / 1000).toBe(87);
  });

  it('honors explicit componentConsumptions quantities from Entry Form payload', async () => {
    makeOrgMocks();
    bomRepo.find.mockResolvedValue([]);
    warehouseRepo.findOne.mockResolvedValue({ id: 'wh-ft-022', companyId: COMPANY, warehouseCode: 'CCD-FT-022', status: 'ACTIVE' });
    productionRoutingService.getEffectiveRouteForItem.mockResolvedValue({
      id: 'rtg-109',
      routingCode: 'RTG-109',
      operations: [
        {
          id: 'op-50',
          sequenceNo: 50,
          operationName: 'Spiral',
          inputs: [
            { itemId: 'strip-005', uomId: 'uom-kg', quantity: 1, sourceWarehouseId: null },
            { itemId: 'strip-006', uomId: 'uom-kg', quantity: 1, sourceWarehouseId: null },
          ],
          outputs: [{ itemId: 'item-cs-006', quantity: 1 }],
        },
      ],
    });
    itemRepo.findOne.mockImplementation(({ where }: any) => {
      if (where?.id === 'item-cs-006') {
        return Promise.resolve({
          id: 'item-cs-006',
          companyId: COMPANY,
          itemCode: 'WIP-CS-006',
          baseUomId: 'uom-m',
          baseUom: { id: 'uom-m', code: 'M', uomType: 'LENGTH' },
          weightPerMeter: 0.082,
          productionInItemId: 'strip-005',
          productionInItemId2: 'strip-006',
          status: 'ACTIVE',
        });
      }
      if (where?.id === 'strip-005') {
        return Promise.resolve({ id: 'strip-005', itemCode: 'FLAT-STRIP-005', baseUomId: 'uom-kg', baseUom: { code: 'KG', uomType: 'WEIGHT' }, weightPerMeter: 0.037, status: 'ACTIVE' });
      }
      if (where?.id === 'strip-006') {
        return Promise.resolve({ id: 'strip-006', itemCode: 'FLAT-STRIP-006', baseUomId: 'uom-kg', baseUom: { code: 'KG', uomType: 'WEIGHT' }, weightPerMeter: 0.045, status: 'ACTIVE' });
      }
      return Promise.resolve(null);
    });
    balanceService.getAvailableStock.mockResolvedValue(10000);

    await service.create(
      {
        ...validDto(),
        itemId: 'item-cs-006',
        uomId: 'uom-m',
        targetQuantity: 1300,
        actualQuantity: 1050,
        scrapQuantity: 10.98,
        postToInventory: true,
        warehouseId: 'wh-cs-033',
        rawMaterialWarehouseId: 'wh-ft-022',
        componentConsumptions: [
          { itemId: 'strip-005', quantity: 39.256, uomId: 'uom-kg', warehouseId: 'wh-ft-022' },
          { itemId: 'strip-006', quantity: 47.744, uomId: 'uom-kg', warehouseId: 'wh-ft-022' },
        ],
      } as any,
      COMPANY,
    );

    const consumes = stockLedgerService.create.mock.calls.filter(
      (c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION',
    );
    expect(consumes).toHaveLength(2);
    expect(consumes[0][0]).toMatchObject({ itemId: 'strip-005', quantity: 39.256, direction: 'OUT', warehouseId: 'wh-ft-022' });
    expect(consumes[1][0]).toMatchObject({ itemId: 'strip-006', quantity: 47.744, direction: 'OUT', warehouseId: 'wh-ft-022' });
  });

  it('ignores a stale client consumption for PCS → PCS routing inputs and deducts good + scrap (PE-2026-04517)', async () => {
    makeOrgMocks();
    bomRepo.find.mockResolvedValue([]);
    warehouseRepo.findOne.mockResolvedValue({ id: 'wh-st', companyId: COMPANY, status: 'ACTIVE' });
    productionRoutingService.getEffectiveRouteForItem.mockResolvedValue({
      id: 'rtg-spk-018',
      routingCode: 'RTG-SPK-018',
      operations: [
        {
          id: 'op-spoke-050',
          sequenceNo: 50,
          operationName: 'Spoke Outer',
          inputs: [{ itemId: 'st-016', uomId: 'uom-pcs', quantity: 1, sourceWarehouseId: 'wh-st' }],
          outputs: [{ itemId: 'spk-018', quantity: 1 }],
        },
      ],
    });
    itemRepo.findOne.mockImplementation(({ where }: any) => {
      if (where?.id === 'spk-018') {
        return Promise.resolve({
          id: 'spk-018', companyId: COMPANY, itemCode: 'WIP-SPK-018', name: 'DS 225*17 Outer Straight',
          baseUomId: 'uom-pcs', baseUom: { id: 'uom-pcs', code: 'PCS', uomType: 'COUNT' },
          weightPerPiece: 0.0084, productionInItemId: 'st-016', status: 'ACTIVE',
        });
      }
      if (where?.id === 'st-016') {
        return Promise.resolve({
          id: 'st-016', companyId: COMPANY, itemCode: 'WIP-ST-016', name: '225*17 Outer Straight',
          baseUomId: 'uom-pcs', baseUom: { id: 'uom-pcs', code: 'PCS', uomType: 'COUNT' },
          weightPerPiece: 0.0084, status: 'ACTIVE',
        });
      }
      return Promise.resolve(null);
    });
    balanceService.getAvailableStock.mockResolvedValue(17728.3095);

    await service.create(
      {
        ...validDto(),
        itemId: 'spk-018',
        uomId: 'uom-pcs',
        targetQuantity: 20000,
        actualQuantity: 17662,
        scrapQuantity: 66,
        postToInventory: true,
        warehouseId: 'wh-spk',
        rawMaterialWarehouseId: 'wh-st',
        // The entry form's snapshot lagged one keystroke: 1,766 + 66.
        componentConsumptions: [{ itemId: 'st-016', quantity: 1832, uomId: 'uom-pcs', warehouseId: 'wh-st' }],
      } as any,
      COMPANY,
    );

    const consumes = stockLedgerService.create.mock.calls.filter(
      (c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION',
    );
    expect(consumes).toHaveLength(1);
    expect(consumes[0][0]).toMatchObject({ itemId: 'st-016', quantity: 17728, direction: 'OUT', warehouseId: 'wh-st' });
  });

  describe('consumption figure sent by the entry form', () => {
    const item = (id: string, code: string, uom: 'M' | 'KG', extra: Record<string, unknown> = {}) => ({
      id, companyId: COMPANY, itemCode: code, name: code, status: 'ACTIVE',
      baseUomId: `uom-${uom.toLowerCase()}`,
      baseUom: { id: `uom-${uom.toLowerCase()}`, code: uom, uomType: uom === 'M' ? 'LENGTH' : 'WEIGHT' },
      ...extra,
    });

    const consumedQty = async (output: any, input: any, sent: number, good: number, scrap: number, withRouting = true) => {
      makeOrgMocks();
      bomRepo.find.mockResolvedValue([]);
      warehouseRepo.findOne.mockResolvedValue({ id: 'wh-src', companyId: COMPANY, warehouseCode: 'CCD-FT-022', status: 'ACTIVE' });
      productionRoutingService.getEffectiveRouteForItem.mockResolvedValue(
        withRouting
          ? {
              id: 'rtg-1', routingCode: 'RTG-1',
              operations: [{
                id: 'op-1', sequenceNo: 10, operationName: 'Op',
                inputs: [{ itemId: input.id, uomId: input.baseUomId, quantity: 1, sourceWarehouseId: 'wh-src' }],
                outputs: [{ itemId: output.id, quantity: 1 }],
              }],
            }
          : null,
      );
      itemRepo.findOne.mockImplementation(({ where }: any) =>
        Promise.resolve([output, input].find((i) => i.id === where?.id) ?? null));
      balanceService.getAvailableStock.mockResolvedValue(1000000);

      await service.create(
        {
          ...validDto(), itemId: output.id, uomId: output.baseUomId, targetQuantity: good,
          actualQuantity: good, scrapQuantity: scrap, postToInventory: true,
          warehouseId: 'wh-out', rawMaterialWarehouseId: 'wh-src',
          componentConsumptions: [{ itemId: input.id, quantity: sent, uomId: input.baseUomId, warehouseId: 'wh-src' }],
        } as any,
        COMPANY,
      );
      const consumes = stockLedgerService.create.mock.calls.filter((c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION');
      expect(consumes).toHaveLength(1);
      return consumes[0][0].quantity;
    };

    const strip = item('strip-1', 'FLAT-STRIP-001', 'KG', { weightPerMeter: 0.032 });
    const core = item('cs-3', 'WIP-CS-003', 'M', { weightPerMeter: 0.033, productionInItemId: 'strip-1' });
    const pvc = item('pvc-3', 'WIP-PVC-003', 'M', { productionInItemId: 'cs-3' });

    it.each([true, false])('M to M: deducts good + scrap when the form is a digit behind (PE-2026-05644, routing %s)', async (withRouting) => {
      expect(await consumedQty(pvc, core, 964.95, 9288, 36.95, withRouting)).toBeCloseTo(9324.95, 4);
    });

    it('M to KG: replaces a figure that is a digit short (PE-2026-05636)', async () => {
      expect(await consumedQty(core, strip, 4.4072, 1290, 6.55)).toBeCloseTo(41.4896, 4);
    });

    it('M to KG: replaces a figure that is a digit too high', async () => {
      expect(await consumedQty(core, strip, 427.86, 1290, 6.55)).toBeCloseTo(41.4896, 4);
    });

    it('M to KG: keeps a figure that only differs by the weight per metre', async () => {
      expect(await consumedQty(core, strip, 42.7862, 1290, 6.55)).toBe(42.7862);
    });
  });

  it('consumes raw material converted from PCS to KG using weightPerPiece (50,000 PCS @ 0.01049 kg/pc = 524.5 KG)', async () => {
    makeOrgMocks();
    bomRepo.find.mockResolvedValue([]);
    warehouseRepo.findOne.mockResolvedValue({ id: 'rw-wh-1', status: 'ACTIVE' });
    itemRepo.findOne.mockImplementation(({ where }: any) => {
      if (where.id === 'item-pcs') {
        return Promise.resolve({
          id: 'item-pcs', companyId: COMPANY, itemCode: 'WIP-ST-011',
          baseUomId: 'uom-pcs', baseUom: { code: 'PCS', uomType: 'COUNT' },
          weightPerPiece: 0.01049, status: 'ACTIVE', productionInItemId: 'raw-wire-kg',
        });
      }
      if (where.id === 'raw-wire-kg') {
        return Promise.resolve({
          id: 'raw-wire-kg', companyId: COMPANY, itemCode: 'RM-WIRE-008',
          baseUomId: 'uom-kg', baseUom: { code: 'KG', uomType: 'WEIGHT' },
          status: 'ACTIVE',
        });
      }
      return Promise.resolve({ id: where.id, companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE' });
    });
    uomRepo.findOne.mockResolvedValue({ id: 'uom-kg', code: 'KG' });
    balanceService.getAvailableStock.mockResolvedValue(1000);

    const pcsEntry = {
      ...validDto(),
      itemId: 'item-pcs',
      uomId: 'uom-pcs',
      actualQuantity: 50000,
      scrapQuantity: 0,
      postToInventory: true,
      warehouseId: 'wh-1',
      rawMaterialWarehouseId: 'rw-wh-1',
    } as any;

    await service.create(pcsEntry, COMPANY);

    const consumes = stockLedgerService.create.mock.calls.filter((c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION');
    expect(consumes.length).toBe(1);
    // 50,000 PCS × 0.01049 kg/pc = 524.5 KG
    expect(consumes[0][0]).toMatchObject({
      itemId: 'raw-wire-kg',
      quantity: 524.5,
      direction: 'OUT',
      warehouseId: 'rw-wh-1',
    });
  });
});

describe('ProductionEntryService — atomic create (no orphan entries)', () => {
  const setupBom = () => {
    bomRepo.find.mockResolvedValue([{ id: 'bom-1', productId: 'item-1', baseQuantity: 1, status: 'ACTIVE', effectiveFrom: null, effectiveTo: null }]);
    bomLineRepo.find.mockResolvedValue([
      { id: 'bl-1', lineNumber: 1, itemId: 'raw-a', quantity: 1, uomId: 'uom-m', scrapFactor: 0, yieldPercentage: 100 },
    ]);
    itemRepo.findOne.mockImplementation(({ where }: any) =>
      where.id === 'item-1'
        ? Promise.resolve({ id: 'item-1', companyId: COMPANY, itemCode: 'FG', baseUomId: 'uom-m', status: 'ACTIVE' })
        : Promise.resolve({ id: where.id, companyId: COMPANY, baseUomId: 'uom-m', status: 'ACTIVE' }),
    );
    uomRepo.findOne.mockResolvedValue({ id: 'uom-m', code: 'M' });
    warehouseRepo.findOne.mockResolvedValue({ id: 'rw-wh-1', status: 'ACTIVE' });
  };
  const entryDto = () => ({ ...validDto(), postToInventory: true, warehouseId: 'wh-1', rawMaterialWarehouseId: 'rw-wh-1' } as any);

  it('failed posting leaves NO orphan production entry (entry save is inside the atomic transaction)', async () => {
    makeOrgMocks();
    setupBom();
    balanceService.getAvailableStock.mockResolvedValue(0); // insufficient
    entryRepo.save.mockClear();

    await expect(service.create(entryDto(), COMPANY)).rejects.toThrow('Raw material stock is insufficient');

    // The entry must NOT have been committed via the plain repository —
    // it is only saved inside the transaction, which rolled back.
    expect(entryRepo.save).not.toHaveBeenCalled();
    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(balanceService.updateBalance).not.toHaveBeenCalled();
  });

  it('retry after a failed posting succeeds once stock is available (no permanent duplicate block)', async () => {
    makeOrgMocks();
    setupBom();

    // First attempt: insufficient stock → rejected, no entry committed.
    balanceService.getAvailableStock.mockResolvedValue(0);
    await expect(service.create(entryDto(), COMPANY)).rejects.toThrow('Raw material stock is insufficient');
    expect(entryRepo.save).not.toHaveBeenCalled();

    // Second attempt: stock available → succeeds.
    balanceService.getAvailableStock.mockResolvedValue(100000);
    const saved = await service.create(entryDto(), COMPANY);
    expect(saved.id).toBe('entry-1');
    const receipt = stockLedgerService.create.mock.calls.find((c: any) => c[0].transactionType === 'PRODUCTION_RECEIPT');
    expect(receipt[0]).toMatchObject({ itemId: 'item-1', direction: 'IN', quantity: 7200 });
  });

  it('successful posting commits the entry once and sets inventory_reference_id', async () => {
    makeOrgMocks();
    setupBom();
    balanceService.getAvailableStock.mockResolvedValue(100000);
    entryRepo.save.mockClear();

    const saved = await service.create(entryDto(), COMPANY);
    // Atomic path: entry persisted through the transactional manager.
    expect(entryRepo.save).not.toHaveBeenCalled();
    expect(saved.inventoryReferenceId).toBeDefined();
  });

  it('TASK35-A: posting is idempotent — an entry with inventoryReferenceId does NOT create new stock movements', async () => {
    makeOrgMocks();
    setupBom();
    balanceService.getAvailableStock.mockResolvedValue(100000);
    stockLedgerService.create.mockClear();

    // The in-transaction save already returns a persisted entry with a ledger
    // reference (simulating a prior post/crash-retry). The idempotency guard in
    // postInventoryAndConsume must short-circuit BEFORE any ledger write.
    const originalTransaction = entryRepo.manager.transaction;
    entryRepo.manager.transaction = jest.fn(async (cb: (m: any) => Promise<any>) =>
      cb({
        getRepository: jest.fn(() => ({
          save: jest.fn((x: any) => ({ ...x, id: x.id ?? 'entry-1', inventoryReferenceId: 'ledger-already-posted' })),
          update: jest.fn().mockResolvedValue({ affected: 1 }),
          findOne: jest.fn().mockResolvedValue(null),
        })),
      }),
    );

    const saved = await service.create(entryDto(), COMPANY);
    expect(saved.inventoryReferenceId).toBe('ledger-already-posted');
    // No PRODUCTION_RECEIPT, no PRODUCTION_CONSUMPTION, no PRODUCTION_SCRAP created.
    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(balanceService.updateBalance).not.toHaveBeenCalled();

    entryRepo.manager.transaction = originalTransaction;
  });

  it('TASK35-B: movement references the entry and the input is the exact Item Master IN Item', async () => {
    makeOrgMocks();
    bomRepo.find.mockResolvedValue([]);
    itemRepo.findOne.mockImplementation(({ where }: any) => {
      if (where.id === 'item-1') return Promise.resolve({ id: 'item-1', companyId: COMPANY, itemCode: 'FG-SPIRAL', baseUomId: 'uom-m', status: 'ACTIVE', productionInItemId: 'raw-source' });
      if (where.id === 'raw-source') return Promise.resolve({ id: 'raw-source', companyId: COMPANY, itemCode: '1.20mm-B4', baseUomId: 'uom-m', status: 'ACTIVE' });
      return Promise.resolve({ id: where.id, companyId: COMPANY, baseUomId: 'uom-m', status: 'ACTIVE' });
    });
    uomRepo.findOne.mockResolvedValue({ id: 'uom-m', code: 'M' });
    balanceService.getAvailableStock.mockResolvedValue(100000);
    stockLedgerService.create.mockClear();
    warehouseRepo.findOne.mockResolvedValue({ id: 'rw-wh-1', status: 'ACTIVE' });

    await service.create(entryDto(), COMPANY);

    const consume = stockLedgerService.create.mock.calls.find((c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION');
    expect(consume[0]).toMatchObject({
      itemId: 'raw-source',          // exact IN from Item Master (no BOM)
      warehouseId: 'rw-wh-1',        // source/store warehouse, NOT the production warehouse
      direction: 'OUT', referenceType: 'PRODUCTION_ENTRY', referenceId: 'entry-1',
    });
    const receipt = stockLedgerService.create.mock.calls.find((c: any) => c[0].transactionType === 'PRODUCTION_RECEIPT');
    expect(receipt[0]).toMatchObject({
      itemId: 'item-1',             // output = the current production item
      direction: 'IN', warehouseId: 'wh-1', referenceId: 'entry-1',
    });
  });
});

describe('ProductionEntry entity — column mapping regression', () => {
  it('TASK37: maps raw_material_warehouse_id (persisted by migration 1789500000000)', () => {
    const cols = getMetadataArgsStorage().columns.filter(
      (c) => c.target === ProductionEntry,
    );
    const mapped = cols.map((c) => c.propertyName);
    expect(mapped).toContain('rawMaterialWarehouseId');
    expect(mapped).toContain('inventoryReferenceId');
  });
});

describe('ProductionEntryService — TASK #37 real production inventory posting', () => {
  const setupFlow = () => {
    makeOrgMocks();
    // RAW Material store + finished warehouse (organization-level records).
    warehouseRepo.find.mockResolvedValue([
      { id: 'rw-store-1', companyId: COMPANY, warehouseType: 'RAW_MATERIAL', status: 'ACTIVE' },
    ]);
    warehouseRepo.findOne.mockImplementation(({ where }: any) =>
      Promise.resolve(where.id === 'rw-store-1'
        ? { id: 'rw-store-1', companyId: COMPANY, warehouseType: 'RAW_MATERIAL', status: 'ACTIVE' }
        : null),
    );
    // Item Master chain: RM-WIRE-001 (raw) → FLAT-WIRE-001 (output), and an
    // independent second output item for the 2-item case.
    itemRepo.findOne.mockImplementation(({ where }: any) => {
      const map: Record<string, any> = {
        'out-flat': { id: 'out-flat', companyId: COMPANY, itemCode: 'FLAT-WIRE-001', baseUomId: 'uom-kg', status: 'ACTIVE', productionInItemId: 'in-rm' },
        'in-rm': { id: 'in-rm', companyId: COMPANY, itemCode: 'RM-WIRE-001', baseUomId: 'uom-kg', status: 'ACTIVE', productionInItemId: null },
        'out-2': { id: 'out-2', companyId: COMPANY, itemCode: 'OUT-2', baseUomId: 'uom-kg', status: 'ACTIVE', productionInItemId: 'in-rm2' },
        'in-rm2': { id: 'in-rm2', companyId: COMPANY, itemCode: 'RM-WIRE-002', baseUomId: 'uom-kg', status: 'ACTIVE', productionInItemId: null },
      };
      return Promise.resolve(map[where.id] ?? { id: where.id, companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE' });
    });
    uomRepo.findOne.mockResolvedValue({ id: 'uom-kg', code: 'KG' });
    bomRepo.find.mockResolvedValue([]);
  };

  it('TASK37-A: auto-resolves an ACTIVE RAW_MATERIAL source store when the client omits rawMaterialWarehouseId', async () => {
    setupFlow();
    balanceService.getAvailableStock.mockResolvedValue(1000);
    const saved = await service.create({
      ...validDto(),
      itemId: 'out-flat',
      uomId: 'uom-kg',
      actualQuantity: 48,
      scrapQuantity: 2,
      postToInventory: true,
      warehouseId: 'wh-goods',
    } as any, COMPANY);

    // Input consumed from the auto-resolved RAW MATERIAL store.
    const consume = stockLedgerService.create.mock.calls.find((c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION');
    expect(consume[0]).toMatchObject({ itemId: 'in-rm', warehouseId: 'rw-store-1', direction: 'OUT', quantity: 50 });
    // Output received into the finished-goods warehouse.
    expect(balanceService.updateBalance).toHaveBeenCalledWith(COMPANY, 'in-rm', 'rw-store-1', null, null, 'uom-kg', 50, 'OUT', expect.anything());
    expect(balanceService.updateBalance).toHaveBeenCalledWith(COMPANY, 'out-flat', 'wh-goods', null, null, 'uom-kg', 48, 'IN', expect.anything());
    expect(saved.rawMaterialWarehouseId).toBe('rw-store-1');
  });

  it('TASK37-H: insufficient stock rejects posting with the shortage BEFORE any deduction or receipt', async () => {
    setupFlow();
    // RM-WIRE-001 only has 40 KG but 50 KG are required — SHORT by 10.
    balanceService.getAvailableStock.mockImplementation((_c: any, itemId: string) =>
      Promise.resolve(itemId === 'in-rm' ? 40 : 1000));
    await expect(service.create({
      ...validDto(),
      itemId: 'out-flat',
      uomId: 'uom-kg',
      actualQuantity: 48,
      scrapQuantity: 2,
      postToInventory: true,
      warehouseId: 'wh-goods',
    } as any, COMPANY)).rejects.toThrow('Raw material stock is insufficient');
    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(balanceService.updateBalance).not.toHaveBeenCalled();
  });

  it('TASK37-D: a maximum of 4 production items is enforced server-side', async () => {
    setupFlow();
    const fallbackItem = () => Promise.resolve({ id: 'in-rm', companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE' });
    itemRepo.findOne.mockImplementation(({ where }: any) => {
      const map: Record<string, any> = {
        'out-flat': { id: 'out-flat', companyId: COMPANY, itemCode: 'FLAT-WIRE-001', baseUomId: 'uom-kg', status: 'ACTIVE', productionInItemId: 'in-rm' },
        'in-rm': { id: 'in-rm', companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE' },
        'out-2': { id: 'out-2', companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE', productionInItemId: 'in-rm' },
        'out-3': { id: 'out-3', companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE', productionInItemId: 'in-rm' },
        'out-4': { id: 'out-4', companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE', productionInItemId: 'in-rm' },
        'out-5': { id: 'out-5', companyId: COMPANY, baseUomId: 'uom-kg', status: 'ACTIVE', productionInItemId: 'in-rm' },
      };
      return Promise.resolve(map[where.id] ?? fallbackItem());
    });
    balanceService.getAvailableStock.mockResolvedValue(1000);
    // main item + 4 extra rows = 5 lines → one over the ceiling of 4.
    await expect(service.create({
      ...validDto(),
      itemId: 'out-flat',
      uomId: 'uom-kg',
      actualQuantity: 10,
      postToInventory: true,
      warehouseId: 'wh-goods',
      items: [
        { itemId: 'out-2', uomId: 'uom-kg', actualQuantity: 10 },
        { itemId: 'out-3', uomId: 'uom-kg', actualQuantity: 10 },
        { itemId: 'out-4', uomId: 'uom-kg', actualQuantity: 10 },
        { itemId: 'out-5', uomId: 'uom-kg', actualQuantity: 10 },
      ],
    } as any, COMPANY)).rejects.toThrow('A maximum of 4 production items per entry is allowed');
    expect(stockLedgerService.create).not.toHaveBeenCalled();
  });

  it('TASK37-F: each production item posts its OWN input OUT + output IN independently', async () => {
    setupFlow();
    balanceService.getAvailableStock.mockResolvedValue(1000);
    const saved = await service.create({
      ...validDto(),
      itemId: 'out-flat',
      uomId: 'uom-kg',
      actualQuantity: 48,
      scrapQuantity: 2,
      postToInventory: true,
      warehouseId: 'wh-goods',
      items: [
        { itemId: 'out-2', uomId: 'uom-kg', actualQuantity: 30, scrapQuantity: 0 },
      ],
    } as any, COMPANY);

    const consumes = stockLedgerService.create.mock.calls.filter((c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION');
    // out-flat consumes RM-WIRE-001 (48+2=50); out-2 consumes RM-WIRE-002 (30).
    expect(consumes.map((c: any) => c[0].itemId)).toEqual(expect.arrayContaining(['in-rm', 'in-rm2']));
    expect(consumes.find((c: any) => c[0].itemId === 'in-rm')[0].quantity).toBe(50);
    expect(consumes.find((c: any) => c[0].itemId === 'in-rm2')[0].quantity).toBe(30);

    const receipts = stockLedgerService.create.mock.calls.filter((c: any) => c[0].transactionType === 'PRODUCTION_RECEIPT');
    expect(receipts.map((c: any) => ({ itemId: c[0].itemId, qty: c[0].quantity }))).toEqual(
      expect.arrayContaining([
        { itemId: 'out-flat', qty: 48 },
        { itemId: 'out-2', qty: 30 },
      ]),
    );
    expect(saved.inventoryReferenceId).toBeDefined();
  });

  it('TASK37-I: per-item posting is still idempotent once inventoryReferenceId is set', async () => {
    setupFlow();
    stockLedgerService.create.mockClear();
    const originalTransaction = entryRepo.manager.transaction;
    entryRepo.manager.transaction = jest.fn(async (cb: (m: any) => Promise<any>) =>
      cb({
        getRepository: jest.fn(() => ({
          save: jest.fn((x: any) => ({ ...x, id: x.id ?? 'entry-1', inventoryReferenceId: 'ledger-already-posted' })),
          update: jest.fn().mockResolvedValue({ affected: 1 }),
          findOne: jest.fn().mockResolvedValue(null),
        })),
      }),
    );
    const saved = await service.create({
      ...validDto(),
      itemId: 'out-flat',
      uomId: 'uom-kg',
      actualQuantity: 48,
      scrapQuantity: 2,
      postToInventory: true,
      warehouseId: 'wh-goods',
    } as any, COMPANY);
    expect(saved.inventoryReferenceId).toBe('ledger-already-posted');
    expect(stockLedgerService.create).not.toHaveBeenCalled();
    expect(balanceService.updateBalance).not.toHaveBeenCalled();
    entryRepo.manager.transaction = originalTransaction;
  });
});

describe('ProductionEntryService — WITHOUT_NIPPLE deferred receipt & completeNipple', () => {
  it('defers Finished Goods PRODUCTION_RECEIPT when packing WITHOUT_NIPPLE', async () => {
    makeOrgMocks();
    itemRepo.findOne.mockImplementation(async ({ where }: any) => {
      const id = Array.isArray(where) ? where[0]?.id : where?.id;
      const code = Array.isArray(where) ? where[0]?.itemCode : where?.itemCode;
      if (id === 'fg-spk-11' || code === 'SPI-FG-SPK-011') {
        return { id: 'fg-spk-11', companyId: COMPANY, itemCode: 'SPI-FG-SPK-011', name: 'Spoke 011', status: 'ACTIVE', baseUomId: 'uom-pcs', baseUom: { code: 'PCS' } };
      }
      if (id === 'comp-inn') {
        return { id: 'comp-inn', companyId: COMPANY, itemCode: 'WIP-SPL-013', name: 'Inner', status: 'ACTIVE', baseUomId: 'uom-pcs', baseUom: { code: 'PCS' } };
      }
      if (id === 'comp-out') {
        return { id: 'comp-out', companyId: COMPANY, itemCode: 'WIP-SPL-014', name: 'Outer', status: 'ACTIVE', baseUomId: 'uom-pcs', baseUom: { code: 'PCS' } };
      }
      if (id === 'comp-np') {
        return { id: 'comp-np', companyId: COMPANY, itemCode: 'FG-NP-005', name: 'Nipple', status: 'ACTIVE', baseUomId: 'uom-pcs', baseUom: { code: 'PCS' } };
      }
      return { id: id || 'fg-spk-11', status: 'ACTIVE', baseUomId: 'uom-pcs', baseUom: { code: 'PCS' } };
    });
    bomRepo.find.mockResolvedValue([{ id: 'bom-1', finishedGoodId: 'fg-spk-11', baseQuantity: 1, status: 'ACTIVE' }]);
    bomLineRepo.find.mockResolvedValue([
      { itemId: 'comp-inn', uomId: 'uom-pcs', quantity: 760, lineNumber: 1 },
      { itemId: 'comp-out', uomId: 'uom-pcs', quantity: 760, lineNumber: 2 },
      { itemId: 'comp-np', uomId: 'uom-pcs', quantity: 1520, lineNumber: 3 },
    ]);
    warehouseRepo.findOne.mockImplementation(async ({ where }: any) => ({
      id: where?.id || 'wh-plating',
      warehouseCode: where?.id === 'wh-fg' ? 'SPI-FGDW-007' : 'SPI-PL-004',
      status: 'ACTIVE',
    }));
    balanceService.getAvailableStock.mockResolvedValue(500000);
    uomRepo.findOne.mockResolvedValue({ id: 'uom-pcs', code: 'PCS' });

    const saved = await service.create({
      ...validDto(),
      machineNo: 'HAND-PACK-PKG-TEST-1',
      itemId: 'fg-spk-11',
      uomId: 'uom-pcs',
      actualQuantity: 7600,
      targetQuantity: 7600,
      scrapQuantity: 0,
      packingMode: 'WITHOUT_NIPPLE',
      postToInventory: true,
      warehouseId: 'wh-fg',
      rawMaterialWarehouseId: 'wh-plating',
      remarks: '[HAND PACKING] Batch: PKG-TEST-1 | SOC: SOC-2026-05806 | Cartons: 5 (52.78 Gross / 7600 PCS) | SpokePackingMode: WITHOUT_NIPPLE | NippleCode: FG-NP-005',
    } as any, COMPANY);

    expect(saved.inventoryReferenceId ?? null).toBeNull();
    const receiptCalls = stockLedgerService.create.mock.calls.filter(
      (c: any) => c[0].transactionType === 'PRODUCTION_RECEIPT',
    );
    const consumptionCalls = stockLedgerService.create.mock.calls.filter(
      (c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION',
    );
    expect(receiptCalls).toHaveLength(0);
    expect(consumptionCalls).toHaveLength(2);
    expect(balanceService.updateBalance).not.toHaveBeenCalledWith(
      COMPANY, 'fg-spk-11', 'wh-fg', null, null, 'uom-pcs', 7600, 'IN', expect.anything(),
    );
  });

  it('completeNipple (partial) posts ONLY +IN PRODUCTION_RECEIPT and NEVER posts PRODUCTION_REVERSAL', async () => {
    const parentEntry: any = {
      id: 'entry-wo-nip',
      companyId: COMPANY,
      entryNumber: 'PE-2026-01957',
      entryDate: '2026-11-05',
      itemId: 'fg-spk-11',
      uomId: 'uom-pcs',
      warehouseId: 'wh-fg',
      rawMaterialWarehouseId: 'wh-plating',
      actualQuantity: 71440,
      targetQuantity: 71440,
      packingMode: 'WITHOUT_NIPPLE',
      divisionId: 'div-1',
      sectionId: 'sec-1',
      departmentId: 'dept-1',
      shiftId: 'shift-1',
      machineNo: 'HAND-PACK-PKG-2026-0956',
      operatorName: 'Ali',
      remarks:
        '[HAND PACKING] Batch: PKG-2026-0956 | SOC: SOC-2026-05806 | Customer: ALI SHAH AUTOS | Cartons: 47 (496.11 Gross / 71440 PCS) | Weight: 1144.9 KG | SpokePackingMode: WITHOUT_NIPPLE | NippleCode: FG-NP-005 | Pending Nipple: FG-NP-005 (496.11 GRS / 71440 PCS)',
    };
    entryRepo.findOne.mockResolvedValue(parentEntry);
    itemRepo.findOne.mockImplementation(async ({ where }: any) => {
      const id = Array.isArray(where) ? where[0]?.id : where?.id;
      const code = Array.isArray(where) ? where[0]?.itemCode : where?.itemCode;
      if (code === 'FG-NP-005') {
        return { id: 'item-np-5', itemCode: 'FG-NP-005', baseUomId: 'uom-pcs', weightPerPiece: 0.0035 };
      }
      if (id === 'fg-spk-11') {
        return { id: 'fg-spk-11', itemCode: 'SPI-FG-SPK-011', name: 'Spoke 011', baseUomId: 'uom-pcs' };
      }
      return null;
    });
    stockLedgerService.create.mockImplementation(async (x: any) => ({ id: `ledger-${x.transactionType}-${x.itemId}`, ...x }));
    (entryItemRepo as any).createQueryBuilder = jest.fn(() => ({
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      delete: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    }));
    // Completion now runs in one transaction with the batch row locked, and
    // validates the chosen store as a nipple store (wh-np is one).
    const lockQb: any = {
      setLock: jest.fn(() => lockQb),
      where: jest.fn(() => lockQb),
      getOne: jest.fn(async () => parentEntry),
    };
    const txEntryRepo: any = {
      createQueryBuilder: jest.fn(() => lockQb),
      create: jest.fn((x: any) => ({ ...x })),
      save: jest.fn(async (x: any) => ({ id: x.id ?? 'entry-completed', ...x, ...(x.id ? {} : { id: 'entry-completed' }) })),
      update: jest.fn(),
    };
    (entryRepo as any).manager.transaction = jest.fn(async (cb: (m: any) => Promise<any>) =>
      cb({
        getRepository: jest.fn((e: any) => (e === ProductionEntry ? txEntryRepo : entryItemRepo)),
        query: jest.fn(async (sql: string) => (sql.includes('FROM warehouses w') ? [{ id: 'wh-np' }] : [])),
      }),
    );

    const result = await service.completePendingNippleBatch(
      'entry-wo-nip',
      { warehouseId: 'wh-np', completionDate: '2026-11-19', completedCartons: 42 },
      COMPANY,
      'user-1',
    );

    expect(result.success).toBe(true);
    expect(result.isPartial).toBe(true);
    expect(result.deductedPcs).toBe(63840);

    const reversalCalls = stockLedgerService.create.mock.calls.filter(
      (c: any) => c[0].transactionType === 'PRODUCTION_REVERSAL',
    );
    const receiptCalls = stockLedgerService.create.mock.calls.filter(
      (c: any) => c[0].transactionType === 'PRODUCTION_RECEIPT',
    );
    const nippleOutCalls = stockLedgerService.create.mock.calls.filter(
      (c: any) => c[0].transactionType === 'PRODUCTION_CONSUMPTION',
    );

    expect(reversalCalls).toHaveLength(0);
    expect(nippleOutCalls).toHaveLength(1);
    expect(nippleOutCalls[0][0]).toMatchObject({ itemId: 'item-np-5', direction: 'OUT', quantity: 63840 });
    // Nipples belong to the split-off completed entry, not the parent batch.
    expect(nippleOutCalls[0][0]).toMatchObject({ referenceType: 'PRODUCTION_ENTRY_NIPPLE', warehouseId: 'wh-np' });
    expect(nippleOutCalls[0][0].referenceId).not.toBe('entry-wo-nip');
    expect(receiptCalls).toHaveLength(1);
    expect(receiptCalls[0][0]).toMatchObject({
      itemId: 'fg-spk-11',
      warehouseId: 'wh-fg',
      direction: 'IN',
      quantity: 63840,
    });
    expect(balanceService.updateBalance).toHaveBeenCalledWith(
      COMPANY, 'fg-spk-11', 'wh-fg', null, null, 'uom-pcs', 63840, 'IN', expect.anything(),
    );
  });
});

describe('Production report weight calculations (Actual KG + Scrap % on Actual KG)', () => {
  it('PCS: Actual KG = Actual PCS × weight_per_piece (50000 × 0.01261 = 630.5)', () => {
    expect(calcActualKg('PCS', 50000, 0.01261, null)).toBe(630.5);
  });
  it('PCS without a master weight → null (no invented conversion)', () => {
    expect(calcActualKg('PCS', 50000, null, null)).toBeNull();
  });
  it('MTR/METRE/M: Actual KG = Actual × weight_per_meter (1000 M × 0.25 = 250)', () => {
    expect(calcActualKg('M', 1000, null, 0.25)).toBe(250);
    expect(calcActualKg('MTR', 500, null, 2)).toBe(1000);
    expect(calcActualKg('METRE', 120, null, 0.05)).toBe(6);
  });
  it('KG: Actual KG remains the existing Actual quantity (never re-multiplied)', () => {
    expect(calcActualKg('KG', 2170, 5, 2)).toBe(2170);
    expect(calcActualKg('KGS', 523.5, 5, null)).toBe(523.5);
  });
  it('other UOM (L/ROLL) with no item weights: no conversion, returns null', () => {
    expect(calcActualKg('L', 10, null, null)).toBeNull();
    expect(calcActualKg('ROLL', 4, null, null)).toBeNull();
  });
  it('other UOM with a configured item weight uses that weight (per metre first, then per piece)', () => {
    expect(calcActualKg('L', 10, 1, 1)).toBe(10);
    expect(calcActualKg('ROLL', 4, 2.5, null)).toBe(10);
  });
  it('Scrap % = Scrap KG ÷ Actual KG × 100 (5 ÷ 630.5 = 0.79)', () => {
    expect(calcScrapPct(5, 630.5)).toBe(0.79);
  });
  it('zero/empty Actual KG → null Scrap % (never Inf/NaN)', () => {
    expect(calcScrapPct(5, 0)).toBeNull();
    expect(calcScrapPct(5, null)).toBeNull();
    expect(calcScrapPct(0, 630.5)).toBe(0);
    expect(() => calcScrapPct(5, 0)).not.toThrow();
  });
});
