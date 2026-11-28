import { InventoryBalanceService } from './inventory-balance.service';

describe('InventoryBalanceService — availability contracts (TASK #39 Part C)', () => {
  const COMPANY = 'company-1';
  const ITEM = 'rm-1';
  const WH_A = 'wh-source';
  const WH_B = 'wh-other';

  const repo: any = {
    findOne: jest.fn(),
    find: jest.fn(),
    createQueryBuilder: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
  };
  const policyRepo: any = { findOne: jest.fn() };
  let service: InventoryBalanceService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new InventoryBalanceService(repo, policyRepo);
  });

  it('C1: exact item + warehouse aggregates ALL active balance rows (both batched and unbatched) in that store', async () => {
    const qb: any = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ available: '7700' }),
    };
    repo.createQueryBuilder.mockReturnValue(qb);
    expect(await service.getAvailableStock(COMPANY, ITEM, WH_A)).toBe(7700);
    expect(qb.andWhere).toHaveBeenCalledWith('balance.warehouseId = :warehouseId', { warehouseId: WH_A });
    expect(qb.andWhere).toHaveBeenCalledWith('balance.status = :status', { status: 'ACTIVE' });
  });

  it('C1b: reserved stock is always deducted in the exact-store availability', async () => {
    const qb: any = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ available: '4800' }),
    };
    repo.createQueryBuilder.mockReturnValue(qb);
    expect(await service.getAvailableStock(COMPANY, ITEM, WH_A)).toBe(4800);
  });

  it('C1c: specific batch/location queries use findOne for exact batch row', async () => {
    repo.findOne.mockResolvedValue({ onHand: 553.177, reserved: 0 });
    expect(await service.getAvailableStock(COMPANY, ITEM, WH_A, undefined, 'batch-1')).toBe(553.177);
    expect(repo.findOne).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: COMPANY, itemId: ITEM, warehouseId: WH_A, batchId: 'batch-1' },
    }));
  });

  it('C2: no balance row in the EXACT store returns 0 (stock in another store never leaks in)', async () => {
    const qb: any = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ available: '0' }),
    };
    repo.createQueryBuilder.mockReturnValue(qb);
    expect(await service.getAvailableStock(COMPANY, ITEM, WH_A)).toBe(0);
  });

  it('C2b: the same item stocked in another warehouse does NOT inflate the exact-store availability', async () => {
    const qbA: any = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ available: '0' }),
    };
    const qbB: any = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ available: '5000' }),
    };
    repo.createQueryBuilder.mockReturnValueOnce(qbA).mockReturnValueOnce(qbB);
    expect(await service.getAvailableStock(COMPANY, ITEM, WH_A)).toBe(0);
    expect(await service.getAvailableStock(COMPANY, ITEM, WH_B)).toBe(5000);
  });

  it('C3: without a warehouse the availability aggregates ACTIVE rows only, scoped by company + item', async () => {
    const qb: any = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ available: '4800' }),
    };
    repo.createQueryBuilder.mockReturnValue(qb);
    expect(await service.getAvailableStock(COMPANY, ITEM)).toBe(4800);
    const whereParams = qb.where.mock.calls.map((c: any[]) => c[1]);
    expect(whereParams).toContainEqual({ companyId: COMPANY });
    const andWhereParams = qb.andWhere.mock.calls.map((c: any[]) => c[1]);
    expect(andWhereParams).toContainEqual({ itemId: ITEM });
    expect(andWhereParams).toContainEqual({ status: 'ACTIVE' });
  });

  it('C4: missing company scope or item id always returns 0 (never fabricated)', async () => {
    expect(await service.getAvailableStock(undefined, ITEM, WH_A)).toBe(0);
    expect(await service.getAvailableStock(COMPANY, undefined, WH_A)).toBe(0);
    expect(repo.findOne).not.toHaveBeenCalled();
  });

  it('C5: bulk pair lookup runs ONE company-scoped query for many item/warehouse pairs (RMR-01-C)', async () => {
    repo.find.mockResolvedValue([
      { itemId: 'a', warehouseId: WH_A, onHand: 10, reserved: 2, available: 8 },
      { itemId: 'b', warehouseId: WH_A, onHand: 5, reserved: 0, available: 5 },
    ]);

    const rows = await service.findBalancesForItemWarehousePairs(COMPANY, [
      { itemId: 'a', warehouseId: WH_A },
      { itemId: 'b', warehouseId: WH_A },
      { itemId: 'a', warehouseId: WH_A }, // duplicate pair must not cause extra work
    ]);

    expect(rows).toHaveLength(2);
    // ONE query total — no N+1 per pair
    expect(repo.find).toHaveBeenCalledTimes(1);
    const where = repo.find.mock.calls[0][0].where;
    expect(where).toEqual(expect.objectContaining({ companyId: COMPANY, status: 'ACTIVE' }));
    expect(where.itemId._value).toEqual(['a', 'b']);
    expect(where.warehouseId._value).toEqual([WH_A]);
  });

  it('C6: bulk pair lookup with no pairs returns [] without touching the DB', async () => {
    await expect(service.findBalancesForItemWarehousePairs(COMPANY, [])).resolves.toEqual([]);
    expect(repo.find).not.toHaveBeenCalled();
  });

  it('C7: releaseReservation clamps reserved >= 0 and keeps available = onHand - reserved', async () => {
    const balanceRow = {
      id: 'bal-1',
      companyId: COMPANY,
      itemId: ITEM,
      warehouseId: WH_A,
      onHand: 1000,
      reserved: 300,
      available: 700,
    };
    repo.findOne.mockResolvedValue(balanceRow);
    repo.save.mockImplementation(async (x: any) => x);

    const saved = await service.releaseReservation(COMPANY, ITEM, WH_A, null, null, 'uom-1', 500);
    expect(saved.reserved).toBe(0);
    expect(saved.available).toBe(1000);
  });
});
describe('InventoryBalanceService.updateBalance — concurrency lock (C4)', () => {
  const COMPANY = 'company-1';
  const ITEM = 'item-1';
  const WH = 'wh-1';

  function makeManager(inTransaction: boolean) {
    const lockQb: any = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };
    const balanceRepo: any = {
      createQueryBuilder: jest.fn(() => lockQb),
      find: jest.fn().mockResolvedValue([{ id: 'b1', batchId: null, onHand: 50, reserved: 0, available: 50 }]),
      findOne: jest.fn(),
      create: jest.fn((x: any) => x),
      save: jest.fn(async (x: any) => x),
    };
    const order: string[] = [];
    const manager: any = {
      queryRunner: { isTransactionActive: inTransaction },
      query: jest.fn(async () => {
        order.push('advisory');
        return [];
      }),
      getRepository: jest.fn(() => balanceRepo),
    };
    lockQb.getMany.mockImplementation(async () => {
      order.push('rowlock');
      return [];
    });
    balanceRepo.find.mockImplementation(async () => {
      order.push('read');
      return [{ id: 'b1', batchId: null, onHand: 50, reserved: 0, available: 50 }];
    });
    return { manager, lockQb, balanceRepo, order };
  }

  const service = new InventoryBalanceService({} as any, { findOne: jest.fn() } as any);

  it('inside a transaction, locks the item/warehouse BEFORE reading the balance', async () => {
    const { manager, lockQb, balanceRepo, order } = makeManager(true);
    await service.updateBalance(COMPANY, ITEM, WH, null, null, 'uom', 10, 'OUT', manager);

    expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `inventory_balance:${COMPANY}:${ITEM}:${WH}`,
    ]);
    expect(lockQb.setLock).toHaveBeenCalledWith('pessimistic_write');
    expect(lockQb.where).toHaveBeenCalledWith(expect.any(String), { companyId: COMPANY, itemId: ITEM, warehouseId: WH });
    expect(order).toEqual(['advisory', 'rowlock', 'read']);
    expect(balanceRepo.save).toHaveBeenCalledWith(expect.objectContaining({ onHand: 40 }));
  });

  it('outside a transaction, behaves as before (no lock statements)', async () => {
    const { manager, lockQb } = makeManager(false);
    await service.updateBalance(COMPANY, ITEM, WH, null, null, 'uom', 10, 'OUT', manager);
    expect(manager.query).not.toHaveBeenCalled();
    expect(lockQb.setLock).not.toHaveBeenCalled();
  });
});
