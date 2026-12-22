import { BadRequestException } from '@nestjs/common';
import { PO_STAGE_STATUSES, PurchaseOrderService } from './purchase-order.service';

const DIVISION = 'd1000000-0000-0000-0000-000000000001';

/** Records every condition; raw results are served in call order (statuses, then money). */
function setup(raw: any[][] = [[], []]) {
  const conditions: Array<{ sql: string; params?: any }>[] = [];
  const orders: string[][] = [];
  const repo: any = {
    createQueryBuilder: jest.fn(() => {
      const mine: Array<{ sql: string; params?: any }> = [];
      const order: string[] = [];
      conditions.push(mine);
      orders.push(order);
      const qb: any = {};
      for (const m of ['leftJoin', 'leftJoinAndSelect', 'select', 'addSelect', 'groupBy', 'skip', 'take']) qb[m] = jest.fn(() => qb);
      for (const m of ['where', 'andWhere']) qb[m] = jest.fn((sql: string, params?: any) => { mine.push({ sql, params }); return qb; });
      for (const m of ['orderBy', 'addOrderBy']) qb[m] = jest.fn((column: string) => { order.push(column); return qb; });
      qb.getManyAndCount = jest.fn(async () => [[], 0]);
      qb.getRawMany = jest.fn(async () => raw.shift() || []);
      return qb;
    }),
    manager: { query: jest.fn().mockResolvedValue([]) },
  };
  return { service: new PurchaseOrderService(repo, {} as any, {} as any), conditions, orders };
}

const has = (list: Array<{ sql: string }>, text: string) => list.some((c) => c.sql.includes(text));

describe('PurchaseOrderService.findAll', () => {
  it('keeps the plain list free of summary queries', async () => {
    const { service, conditions } = setup();
    expect(await service.findAll({})).toEqual({ data: [], total: 0 });
    expect(conditions).toHaveLength(1);
  });

  it('never adds currencies together and lists PKR first', async () => {
    const { service } = setup([
      [{ status: 'DRAFT', count: '2' }, { status: 'CLOSED', count: '1' }, { status: 'CANCELLED', count: '1' }],
      [
        { currency: 'CNY', orders: '1', total: '50.5', paid: '0', due: '50.5' },
        { currency: 'PKR', orders: '2', total: '1000.10', paid: '400', due: '600.10' },
      ],
    ]);
    const { summary } = await service.findAll({ includeSummary: true });
    expect(summary!.currencies).toEqual([
      { currencyCode: 'PKR', orders: 2, total: 1000.1, paid: 400, due: 600.1 },
      { currencyCode: 'CNY', orders: 1, total: 50.5, paid: 0, due: 50.5 },
    ]);
    expect(summary!.stageCounts).toEqual({ ALL: 4, PENDING: 2, PARTIAL: 0, RECEIVED: 1, CANCELLED: 1 });
  });

  it('applies the division to list, counts and totals, and the stage to all but the counts', async () => {
    const { service, conditions } = setup();
    await service.findAll({ divisionId: DIVISION, stage: 'PENDING', includeSummary: true });
    const [list, counts, money] = conditions;
    for (const query of [list, counts, money]) expect(has(query, 'warehouse.divisionId) = :divisionId')).toBe(true);
    expect(list.find((c) => c.sql.includes('stageStatuses'))!.params.stageStatuses).toEqual(PO_STAGE_STATUSES.PENDING);
    expect(has(counts, 'stageStatuses')).toBe(false);
    expect(has(money, 'stageStatuses')).toBe(true);
    expect(has(money, `<> 'CANCELLED'`)).toBe(true);
  });

  it('still enforces the caller division scope', async () => {
    const { service, conditions } = setup();
    await service.findAll({ allowedDivisionIds: [DIVISION], includeSummary: true });
    for (const query of conditions) expect(has(query, 'allowedDivisionIds')).toBe(true);
  });

  it('sorts amounts inside each currency', async () => {
    const { service, orders } = setup();
    await service.findAll({ sortField: 'totalAmount' });
    expect(orders[0]).toEqual(['po.currencyCode', 'po.totalAmount', 'po.id']);
  });

  it.each([{ stage: 'OPEN' }, { payment: 'X' }, { dateFrom: '31/12/2026' }])('rejects %o', async (filter) => {
    await expect(setup().service.findAll(filter)).rejects.toThrow(BadRequestException);
  });
});
