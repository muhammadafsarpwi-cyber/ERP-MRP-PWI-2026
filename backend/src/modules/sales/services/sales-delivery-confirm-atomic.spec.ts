import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException } from '@nestjs/common';
import { SalesDeliveryService } from './sales-delivery.service';
import { SalesDelivery, SalesDeliveryLine, SalesCustomer, SalesOrder, SalesOrderItem, SalesInvoice } from '../entities';
import { Item, Uom, UomConversion } from '../../item/entities';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { StockLedger } from '../../inventory/entities/stock-ledger.entity';

/**
 * C4 — delivery confirmation must deduct stock exactly once, atomically.
 *
 * The fake transaction behaves like Postgres for what matters here:
 *  - `SELECT … FOR UPDATE` on the delivery waits until the previous holder
 *    commits or rolls back (serializes concurrent confirms);
 *  - writes go to the transaction's own copy of the data and become real
 *    only if the callback completes (COMMIT); a throw discards them.
 */
describe('SalesDeliveryService.confirm — atomic stock deduction (C4)', () => {
  const DN = 'c0000000-0000-0000-0000-000000000001';
  const CO = 'c0000000-0000-0000-0000-000000000010';
  const USER = 'c0000000-0000-0000-0000-000000000030';
  const ITEM_A = 'c0000000-0000-0000-0000-0000000000a1';
  const ITEM_B = 'c0000000-0000-0000-0000-0000000000b2';
  const UOM = 'c0000000-0000-0000-0000-000000000050';
  const WH = 'c0000000-0000-0000-0000-000000000060';

  type State = { status: string; ledger: Array<{ itemId: string; referenceId: string }>; onHand: Record<string, number> };
  let db: State;
  let rowLock: Promise<void>;
  let lines: any[];
  let service: SalesDeliveryService;
  let ledgerCreate: jest.Mock;
  let updateBalance: jest.Mock;

  const line = (id: string, itemId: string, qty: number, lineNumber: number) => ({
    id, deliveryId: DN, lineNumber, itemId, description: null, quantity: qty, uomId: UOM, warehouseId: WH,
    unitPrice: 1, taxAmount: 0, lineTotal: qty,
  });

  async function transaction(cb: (m: any) => Promise<any>) {
    const previousHolder = rowLock;
    let release!: () => void;
    rowLock = new Promise<void>((r) => (release = r));
    const manager: any = {
      queryRunner: { isTransactionActive: true },
      tx: null as State | null,
      query: jest.fn(),
      update: async (_entity: any, _id: string, patch: any) => {
        manager.tx.status = patch.status;
      },
      getRepository: (entity: any) => {
        if (entity === SalesDelivery) {
          const qb: any = {
            setLock: jest.fn(() => qb),
            where: jest.fn(() => qb),
            getOne: async () => {
              await previousHolder; // FOR UPDATE blocks until the other tx ends
              manager.tx = JSON.parse(JSON.stringify(db));
              return { id: DN, status: manager.tx.status };
            },
          };
          return { createQueryBuilder: () => qb };
        }
        if (entity === StockLedger) {
          return { count: async () => manager.tx.ledger.filter((l: any) => l.referenceId === DN).length };
        }
        throw new Error('unexpected repository');
      },
    };
    try {
      const result = await cb(manager);
      db = manager.tx; // COMMIT
      return result;
    } finally {
      release(); // COMMIT / ROLLBACK releases the row lock
    }
  }

  beforeEach(async () => {
    db = { status: 'DELIVERED', ledger: [], onHand: { [ITEM_A]: 100, [ITEM_B]: 100 } };
    rowLock = Promise.resolve();
    lines = [line('l1', ITEM_A, 10, 1), line('l2', ITEM_B, 20, 2)];

    ledgerCreate = jest.fn(async (data: any, manager: any) => {
      if (!manager?.tx) throw new Error('ledger write outside the transaction');
      manager.tx.ledger.push({ itemId: data.itemId, referenceId: data.referenceId });
      return data;
    });
    updateBalance = jest.fn(
      async (_co: string, itemId: string, _wh: string, _loc: any, _batch: any, _uom: string, qty: number, dir: string, manager: any) => {
        if (!manager?.tx) throw new Error('balance write outside the transaction');
        if (dir === 'OUT' && manager.tx.onHand[itemId] < qty) throw new BadRequestException('Insufficient stock');
        manager.tx.onHand[itemId] -= qty;
      },
    );

    const repoFor = (overrides: any = {}) => ({
      find: jest.fn(async () => []),
      findOne: jest.fn(async () => null),
      save: jest.fn(async (x: any) => x),
      update: jest.fn(),
      create: jest.fn((x: any) => x),
      ...overrides,
    });
    const deliveryRepo = repoFor({
      // findOne reads the last COMMITTED state (outside any transaction)
      findOne: jest.fn(async () => ({
        id: DN, companyId: CO, customerId: null, salesOrderId: null, deliveryNumber: 'DN-1',
        deliveryDate: '2026-11-28', warehouseId: WH, status: db.status, totalAmount: 30, lines: [],
      })),
      manager: { transaction: (cb: any) => transaction(cb) },
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SalesDeliveryService,
        { provide: getRepositoryToken(SalesDelivery), useValue: deliveryRepo },
        { provide: getRepositoryToken(SalesDeliveryLine), useValue: repoFor({ find: jest.fn(async () => lines) }) },
        { provide: getRepositoryToken(SalesCustomer), useValue: repoFor() },
        { provide: getRepositoryToken(SalesOrder), useValue: repoFor() },
        { provide: getRepositoryToken(SalesOrderItem), useValue: repoFor() },
        { provide: getRepositoryToken(SalesInvoice), useValue: repoFor() },
        { provide: getRepositoryToken(Item), useValue: repoFor() },
        { provide: getRepositoryToken(Uom), useValue: repoFor() },
        { provide: getRepositoryToken(UomConversion), useValue: repoFor() },
        { provide: InventoryBalanceService, useValue: { updateBalance } },
        { provide: StockLedgerService, useValue: { create: ledgerCreate } },
      ],
    }).compile();
    service = module.get(SalesDeliveryService);
  });

  it('deducts every line once and marks the delivery CONFIRMED', async () => {
    const result = await service.confirm(DN, USER);
    expect(result.status).toBe('CONFIRMED');
    expect(db.status).toBe('CONFIRMED');
    expect(db.onHand).toEqual({ [ITEM_A]: 90, [ITEM_B]: 80 });
    expect(db.ledger).toHaveLength(2);
  });

  it('confirming again does not deduct stock a second time', async () => {
    await service.confirm(DN, USER);
    await service.confirm(DN, USER);
    expect(db.onHand).toEqual({ [ITEM_A]: 90, [ITEM_B]: 80 });
    expect(db.ledger).toHaveLength(2);
  });

  it('two simultaneous confirms (double-click) deduct stock only once', async () => {
    const results = await Promise.all([service.confirm(DN, USER), service.confirm(DN, USER)]);
    expect(results.map((r) => r.status)).toEqual(['CONFIRMED', 'CONFIRMED']);
    expect(db.onHand).toEqual({ [ITEM_A]: 90, [ITEM_B]: 80 });
    expect(db.ledger).toHaveLength(2);
    expect(updateBalance).toHaveBeenCalledTimes(2);
  });

  it('a failing line rolls back everything; a retry then deducts every line', async () => {
    db.onHand[ITEM_B] = 5; // line 2 needs 20
    await expect(service.confirm(DN, USER)).rejects.toThrow(BadRequestException);
    expect(db.status).toBe('DELIVERED');
    expect(db.ledger).toHaveLength(0);
    expect(db.onHand).toEqual({ [ITEM_A]: 100, [ITEM_B]: 5 });

    db.onHand[ITEM_B] = 50; // restocked
    await service.confirm(DN, USER);
    expect(db.status).toBe('CONFIRMED');
    expect(db.onHand).toEqual({ [ITEM_A]: 90, [ITEM_B]: 30 });
    expect(db.ledger).toHaveLength(2);
  });

  it('deducts in a fixed item order (consistent lock order between deliveries)', async () => {
    lines = [line('l2', ITEM_B, 20, 1), line('l1', ITEM_A, 10, 2)];
    await service.confirm(DN, USER);
    expect(updateBalance.mock.calls.map((c) => c[1])).toEqual([ITEM_A, ITEM_B]);
  });

  it('does not deduct again for older deliveries that already have ledger rows', async () => {
    db.ledger.push({ itemId: ITEM_A, referenceId: DN });
    await service.confirm(DN, USER);
    expect(updateBalance).not.toHaveBeenCalled();
    expect(db.status).toBe('CONFIRMED');
  });
});
