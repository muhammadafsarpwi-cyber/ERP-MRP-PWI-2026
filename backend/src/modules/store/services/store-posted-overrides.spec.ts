import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { StoreService, STORE_GL_REFERENCE, STORE_CONSUMPTION_ACCOUNT } from './store.service';
import { MaterialIssue } from '../entities/material-issue.entity';
import { MaterialIssueLine } from '../entities/material-issue-line.entity';
import { MaterialReturn } from '../entities/material-return.entity';
import { MaterialReturnLine } from '../entities/material-return-line.entity';
import { Store } from '../entities/store.entity';

/**
 * Phase 1 Store fixes:
 *  C1 - SIN / Material Return post balanced GL journals in the stock transaction.
 *  C2 - scrap returns never write usable-stock ledger rows; reversals mirror the ledger exactly.
 *  C3 - only an Administrator may change a POSTED document, always with a reason and an audit row.
 */
describe('StoreService - posted documents (C1 / C2 / C3)', () => {
  const COMPANY = 'company-1';
  const ADMIN = { userId: 'admin-1', isAdmin: true, actor: { userId: 'admin-1', email: 'admin@example.test' } };
  const USER = { userId: 'user-1', isAdmin: false };
  const REASON = 'Wrong machine selected on the note';

  let service: StoreService;
  let manager: any;
  let ledger: any;
  let balance: any;
  let autoPosting: any;
  let repos: Map<any, any>;
  let ledgerNets: any[];
  let issueValue: number;

  const issue: any = {
    id: 'sin-1',
    companyId: COMPANY,
    issueNumber: 'SIN-1',
    issueDate: '2026-11-20',
    status: 'POSTED',
    storeId: 'store-1',
    divisionId: 'div-1',
    sectionId: null,
    departmentId: 'dept-1',
    issuedToDepartmentId: null,
    requestId: null,
    lines: [{ id: 'l-1', itemId: 'item-1', uomId: 'uom-1', quantity: 2, oldItemReturnedQty: 0 }],
  };

  const makeRepo = (overrides: any = {}) => ({
    findOne: jest.fn().mockResolvedValue(null),
    find: jest.fn().mockResolvedValue([]),
    save: jest.fn().mockImplementation(async (r: any) => r),
    update: jest.fn().mockResolvedValue({}),
    delete: jest.fn().mockResolvedValue({}),
    create: jest.fn().mockImplementation((r: any) => r),
    createQueryBuilder: jest.fn().mockReturnValue({
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue({ ...issue }),
      getMany: jest.fn().mockResolvedValue([]),
    }),
    ...overrides,
  });

  beforeEach(() => {
    ledgerNets = [];
    issueValue = 0;
    repos = new Map();
    repos.set(MaterialIssue, makeRepo());
    repos.set(MaterialIssueLine, makeRepo({ find: jest.fn().mockResolvedValue(issue.lines) }));
    repos.set(Store, makeRepo({ findOne: jest.fn().mockResolvedValue({ id: 'store-1', warehouseId: 'wh-1' }) }));
    manager = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('GROUP BY item_id, warehouse_id, batch_id, uom_id')) return ledgerNets;
        if (sql.includes('AS value')) return [{ value: String(issueValue) }];
        if (sql.includes('FROM warehouses')) return [{ name: 'Main Store', code: 'WH-01' }];
        if (sql.includes('FROM departments')) return [{ name: 'Spoke' }];
        return [];
      }),
      getRepository: jest.fn((entity: any) => {
        if (!repos.has(entity)) repos.set(entity, makeRepo());
        return repos.get(entity);
      }),
      transaction: jest.fn(async (cb: any) => cb(manager)),
    };
    ledger = { create: jest.fn().mockImplementation(async (r: any) => ({ id: 'sl-new', ...r })) };
    balance = { updateBalance: jest.fn().mockResolvedValue({}), getEffectiveUnitCost: jest.fn().mockResolvedValue(0) };
    autoPosting = { syncInventoryDocumentJournal: jest.fn().mockResolvedValue({ id: 'j-1' }) };

    service = Object.create(StoreService.prototype);
    Object.assign(service as any, {
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
      stockLedgerService: ledger,
      inventoryBalanceService: balance,
      autoPosting,
      materialIssueRepo: { manager },
      materialReturnRepo: { manager },
      storeRepo: { findOne: jest.fn().mockResolvedValue({ id: 'store-1', warehouseId: 'wh-1' }), manager },
    });
    (service as any).findMaterialIssueById = jest.fn().mockResolvedValue({ ...issue });
    (service as any).convertToBaseUom = jest.fn(async (_m: any, _i: string, uomId: string, q: number) => ({
      postQty: q,
      postUomId: uomId,
      itemName: 'Belt',
    }));
  });

  const auditCall = () => manager.query.mock.calls.find(([sql]: [string]) => sql.includes('INSERT INTO activity_logs'));

  describe('C3 - Administrator authority', () => {
    it('refuses cancel / reopen / delete of a Store Issue Note for a regular user', async () => {
      await expect(service.adminCancelMaterialIssue('sin-1', REASON, USER)).rejects.toThrow(ForbiddenException);
      await expect(service.adminReopenMaterialIssue('sin-1', REASON, USER)).rejects.toThrow(ForbiddenException);
      await expect(service.adminDeleteMaterialIssue('sin-1', REASON, USER)).rejects.toThrow(ForbiddenException);
      expect(manager.transaction).not.toHaveBeenCalled();
    });

    it('requires a reason of at least 5 characters', async () => {
      await expect(service.adminCancelMaterialIssue('sin-1', 'no', ADMIN)).rejects.toThrow(BadRequestException);
      await expect(service.adminCancelMaterialReturn('ret-1', '', ADMIN)).rejects.toThrow(BadRequestException);
    });

    it('blocks a regular user from editing a POSTED Store Issue Note', async () => {
      await expect(
        service.updateMaterialIssue('sin-1', { remarks: 'x' } as any, 'user-1', COMPANY, undefined, USER, REASON),
      ).rejects.toThrow(ForbiddenException);
    });

    it('blocks a regular user from editing a POSTED Material Return', async () => {
      (service as any).findMaterialReturnById = jest.fn().mockResolvedValue({ id: 'ret-1', status: 'POSTED' });
      await expect(
        service.updateMaterialReturn('ret-1', [{ itemId: 'item-1', quantity: 1, uomId: 'uom-1' }] as any, 'user-1', COMPANY, undefined, USER, REASON),
      ).rejects.toThrow(ForbiddenException);
    });

    it('Administrator cancel of a POSTED SIN reverses stock, re-books GL to zero and audits the reason atomically', async () => {
      ledgerNets = [
        { item_id: 'item-1', warehouse_id: 'wh-1', batch_id: null, uom_id: 'uom-1', net_qty: '-2', net_cost: '-900', has_cost: true },
      ];
      issueValue = 0; // after the mirror IN row the document nets to zero

      await service.adminCancelMaterialIssue('sin-1', REASON, ADMIN, COMPANY);

      expect(manager.transaction).toHaveBeenCalledTimes(1);
      expect(ledger.create).toHaveBeenCalledWith(
        expect.objectContaining({
          transactionType: 'ADJUSTMENT_IN',
          direction: 'IN',
          quantity: 2,
          totalCost: 900,
          unitCost: 450,
          referenceType: 'MATERIAL_ISSUE',
          referenceId: 'sin-1',
        }),
        manager,
      );
      expect(balance.updateBalance).toHaveBeenCalledWith(COMPANY, 'item-1', 'wh-1', null, null, 'uom-1', 2, 'IN', manager);

      const gl = autoPosting.syncInventoryDocumentJournal.mock.calls[0][0];
      expect(gl.manager).toBe(manager);
      expect(gl.referenceType).toBe(STORE_GL_REFERENCE.ISSUE);
      expect(gl.offsetAccountCode).toBe(STORE_CONSUMPTION_ACCOUNT);
      expect(gl.targetInventoryChange).toBe(0);
      expect(gl.reason).toBe(REASON);
      expect(gl.memo).toContain('Main Store');
      expect(gl.memo).toContain('Spoke');

      expect(repos.get(MaterialIssue).update).toHaveBeenCalledWith('sin-1', expect.objectContaining({ status: 'CANCELLED' }));
      const audit = auditCall();
      expect(audit[1][2]).toBe('ADMIN_OVERRIDE_CANCEL');
      expect(audit[1][3]).toBe('STORE_ISSUE_NOTE');
      expect(audit[1][6]).toContain(REASON);
    });

    it('a failed stock reversal rolls back: no status change and no audit row', async () => {
      ledgerNets = [{ item_id: 'item-1', warehouse_id: 'wh-1', batch_id: null, uom_id: 'uom-1', net_qty: '-2', net_cost: '-900', has_cost: true }];
      balance.updateBalance.mockRejectedValueOnce(new BadRequestException('Insufficient stock'));
      await expect(service.adminCancelMaterialIssue('sin-1', REASON, ADMIN, COMPANY)).rejects.toThrow('Insufficient stock');
      expect(repos.get(MaterialIssue).update).not.toHaveBeenCalled();
      expect(auditCall()).toBeUndefined();
    });

    it('reopen only accepts a CANCELLED note and returns it to DRAFT', async () => {
      await expect(service.adminReopenMaterialIssue('sin-1', REASON, ADMIN)).rejects.toThrow(BadRequestException);
      (service as any).findMaterialIssueById = jest.fn().mockResolvedValue({ ...issue, status: 'CANCELLED' });
      await service.adminReopenMaterialIssue('sin-1', REASON, ADMIN, COMPANY);
      expect(repos.get(MaterialIssue).update).toHaveBeenCalledWith('sin-1', expect.objectContaining({ status: 'DRAFT', postedAt: null }));
      expect(auditCall()[1][2]).toBe('ADMIN_OVERRIDE_REOPEN');
    });
  });

  describe('C2 - Material Return stock movements', () => {
    const ret: any = { id: 'ret-1', companyId: COMPANY, returnNumber: 'RET-1', issueId: 'sin-1', conditionCode: 'GOOD', divisionId: null, sectionId: null };

    it('a scrap / damaged return line goes to the pool only and writes no stock_ledger row', async () => {
      const pool = jest.spyOn(service as any, 'addToScrapOrQuarantinePool').mockResolvedValue(undefined);
      await (service as any).applyReturnLines(manager, ret, [{ itemId: 'item-1', uomId: 'uom-1', quantity: 3, conditionCode: 'SCRAP' }], 'wh-1', 'u');
      expect(pool).toHaveBeenCalledWith(manager, COMPANY, 'item-1', 'wh-1', 'uom-1', 3, 'scrap');
      expect(ledger.create).not.toHaveBeenCalled();
      expect(balance.updateBalance).not.toHaveBeenCalled();
    });

    it('a usable return is valued at the cost it was issued at', async () => {
      manager.query.mockImplementation(async (sql: string) => {
        if (sql.includes("reference_type = 'MATERIAL_ISSUE'") && sql.includes('unit_cost')) return [{ unit_cost: '450' }];
        return [];
      });
      await (service as any).applyReturnLines(manager, ret, [{ itemId: 'item-1', uomId: 'uom-1', quantity: 2, conditionCode: 'GOOD' }], 'wh-1', 'u');
      expect(ledger.create).toHaveBeenCalledWith(
        expect.objectContaining({ transactionType: 'MATERIAL_RETURN', direction: 'IN', quantity: 2, unitCost: 450, totalCost: 900 }),
        manager,
      );
      expect(balance.updateBalance).toHaveBeenCalledWith(COMPANY, 'item-1', 'wh-1', null, undefined, 'uom-1', 2, 'IN', manager);
    });
  });

  describe('C1 - GL sync of a store document', () => {
    it('passes the ledger value of the document as the GL target', async () => {
      issueValue = -1350;
      await (service as any).syncStoreDocumentGl(manager, 'ISSUE', {
        id: 'sin-1', companyId: COMPANY, number: 'SIN-1', date: '2026-11-20', divisionId: 'div-1', departmentId: 'dept-1', warehouseId: 'wh-1',
      }, 'u-1');
      const gl = autoPosting.syncInventoryDocumentJournal.mock.calls[0][0];
      expect(gl.targetInventoryChange).toBe(-1350);
      expect(gl.documentLabel).toBe('Store Issue Note');
      expect(gl.divisionId).toBe('div-1');
      expect(gl.entryDate.getFullYear()).toBe(2026);
    });

    it('a Material Return uses its own GL reference type', async () => {
      issueValue = 900;
      await (service as any).syncStoreDocumentGl(manager, 'RETURN', { id: 'ret-1', companyId: COMPANY, number: 'RET-1' }, 'u-1');
      const gl = autoPosting.syncInventoryDocumentJournal.mock.calls[0][0];
      expect(gl.referenceType).toBe(STORE_GL_REFERENCE.RETURN);
      expect(gl.targetInventoryChange).toBe(900);
    });
  });

  describe('Stock vs Ledger reconciliation', () => {
    it('reports only the item / warehouse pairs that differ', async () => {
      (service as any).storeRepo = {
        createQueryBuilder: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([{ id: 'store-1', warehouseId: 'wh-1' }]),
        }),
        manager: {
          query: jest.fn().mockResolvedValue([
            { item_id: 'a', warehouse_id: 'wh-1', item_code: 'A', ledger_qty: '10', on_hand: '10' },
            { item_id: 'b', warehouse_id: 'wh-1', item_code: 'B', ledger_qty: '0', on_hand: '75' },
          ]),
        },
      };
      const res = await service.getStockReconciliation(COMPANY);
      expect(res.pairs).toBe(2);
      expect(res.inSync).toBe(1);
      expect(res.driftCount).toBe(1);
      expect(res.drifted[0]).toEqual(expect.objectContaining({ itemCode: 'B', ledgerQty: 0, onHand: 75, difference: 75 }));
    });
  });
});
