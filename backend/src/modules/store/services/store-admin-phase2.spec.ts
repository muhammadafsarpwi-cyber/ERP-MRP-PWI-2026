import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { StoreService, StoreActorContext } from './store.service';
import { MaterialIssue } from '../entities/material-issue.entity';
import { MaterialRequest } from '../entities/material-request.entity';
import { MaterialRequestLine } from '../entities/material-request-line.entity';

/**
 * Phase 2 Administrator authority on Material Requests and Store Items:
 * Administrator only, mandatory reason, one transaction, atomic reversal of
 * the posted Store Issue Notes behind a request, and an activity_logs row.
 */
describe('StoreService - Administrator overrides (Material Requests, Store Items)', () => {
  const COMPANY = 'company-1';
  const admin: StoreActorContext = { userId: 'admin-1', isAdmin: true };
  const user: StoreActorContext = { userId: 'user-1', isAdmin: false };

  let service: StoreService;
  let manager: any;
  let repos: Map<any, any>;
  let request: any;
  let linkedIssues: any[];
  let requestLines: any[];
  let sql: Array<{ text: string; params: any[] }>;
  let itemRow: any;

  const audits = () => sql.filter((q) => q.text.includes('INSERT INTO activity_logs'));

  const lockingQb = (result: () => any) => ({
    setLock: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getOne: jest.fn(async () => result()),
    getMany: jest.fn(async () => linkedIssues),
  });

  beforeEach(() => {
    sql = [];
    request = { id: 'mr-1', companyId: COMPANY, requestNumber: 'MR-1', status: 'APPROVED', prId: null };
    linkedIssues = [
      { id: 'sin-1', issueNumber: 'SIN-1', status: 'POSTED', requestId: 'mr-1' },
      { id: 'sin-2', issueNumber: 'SIN-2', status: 'DRAFT', requestId: 'mr-1' },
    ];
    requestLines = [{ id: 'l-1', requestId: 'mr-1', itemId: 'belt-1', requestedQuantity: 10, issuedQuantity: 4 }];
    itemRow = { id: 'belt-1', item_code: 'SP-1', name: 'Belt', item_type: 'SPARE_PART', is_store_item: true, is_active: true, company_id: COMPANY };

    repos = new Map();
    repos.set(MaterialRequest, { createQueryBuilder: jest.fn(() => lockingQb(() => ({ ...request }))), update: jest.fn(async () => ({})) });
    repos.set(MaterialIssue, { createQueryBuilder: jest.fn(() => lockingQb(() => null)), update: jest.fn(async () => ({})) });
    repos.set(MaterialRequestLine, {
      find: jest.fn(async () => requestLines),
      delete: jest.fn(async () => ({})),
      update: jest.fn(async () => ({})),
      create: jest.fn((r: any) => r),
      save: jest.fn(async (r: any) => ({ id: `new-${r.lineNumber}`, ...r })),
    });
    manager = {
      query: jest.fn(async (text: string, params: any[] = []) => {
        sql.push({ text, params });
        if (text.includes('FROM items WHERE id = $1 FOR UPDATE')) return [itemRow];
        if (text.includes('FROM inventory_balances')) return [{ qty: '7' }];
        return [];
      }),
      getRepository: jest.fn((entity: any) => repos.get(entity) || { update: jest.fn(), find: jest.fn(async () => []) }),
      transaction: jest.fn(async (cb: any) => cb(manager)),
    };

    service = Object.create(StoreService.prototype);
    Object.assign(service as any, {
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
      materialRequestRepo: { manager },
      storeItemRepo: { manager },
    });
    (service as any).findMaterialRequestById = jest.fn(async () => ({ ...request }));
    (service as any).reversePostedIssue = jest.fn(async () => undefined);
    (service as any).assertStoreItems = jest.fn(async () => undefined);
  });

  describe('Material Requests', () => {
    it('is Administrator-only and needs a reason', async () => {
      await expect(service.adminCancelMaterialRequest('mr-1', 'Wrong request', user, COMPANY)).rejects.toThrow(ForbiddenException);
      await expect(service.adminCancelMaterialRequest('mr-1', 'no', admin, COMPANY)).rejects.toThrow(/at least 5 characters/);
      expect(manager.transaction).not.toHaveBeenCalled();
    });

    it('cancels an APPROVED request and atomically reverses its posted Store Issue Notes', async () => {
      await service.adminCancelMaterialRequest('mr-1', 'Duplicate request', admin, COMPANY);

      expect(manager.transaction).toHaveBeenCalledTimes(1);
      expect((service as any).reversePostedIssue).toHaveBeenCalledTimes(1);
      expect((service as any).reversePostedIssue.mock.calls[0][1]).toEqual(expect.objectContaining({ id: 'sin-1' }));
      expect(repos.get(MaterialIssue).update).toHaveBeenCalledWith('sin-1', expect.objectContaining({ status: 'CANCELLED' }));
      expect(repos.get(MaterialIssue).update).toHaveBeenCalledWith('sin-2', expect.objectContaining({ status: 'CANCELLED' }));
      expect(repos.get(MaterialRequest).update).toHaveBeenCalledWith('mr-1', expect.objectContaining({ status: 'CANCELLED', cancelledBy: 'admin-1' }));
      // One audit row per cancelled SIN plus one for the request.
      expect(audits()).toHaveLength(3);
      expect(audits()[2].params).toEqual(expect.arrayContaining(['ADMIN_OVERRIDE_CANCEL', 'MATERIAL_REQUEST', 'mr-1', 'MR-1']));
      expect(String(audits()[2].params[6])).toContain('Reason: Duplicate request');
    });

    it('rolls back when a reversal fails (no request update, no audit outside the transaction)', async () => {
      (service as any).reversePostedIssue = jest.fn(async () => {
        throw new BadRequestException('Insufficient stock to reverse');
      });
      await expect(service.adminCancelMaterialRequest('mr-1', 'Duplicate request', admin, COMPANY)).rejects.toThrow(/Insufficient stock/);
      expect(repos.get(MaterialRequest).update).not.toHaveBeenCalled();
    });

    it('reopens only a cancelled or rejected request, clearing approvals', async () => {
      await expect(service.adminReopenMaterialRequest('mr-1', 'Needs re-approval', admin, COMPANY)).rejects.toThrow(
        /Only a cancelled or rejected/,
      );
      request.status = 'REJECTED';
      await service.adminReopenMaterialRequest('mr-1', 'Needs re-approval', admin, COMPANY);
      expect(repos.get(MaterialRequest).update).toHaveBeenCalledWith(
        'mr-1',
        expect.objectContaining({ status: 'DRAFT', approvedBy: null, gmApprovedBy: null, rejectedBy: null }),
      );
      expect(audits()[0].params).toEqual(expect.arrayContaining(['ADMIN_OVERRIDE_REOPEN']));
    });

    it('deletes a request in any status after reversing and deleting its Store Issue Notes', async () => {
      const res = await service.adminDeleteMaterialRequest('mr-1', 'Entered by mistake', admin, COMPANY);
      expect(res).toEqual(expect.objectContaining({ deleted: true }));
      expect(repos.get(MaterialIssue).update).toHaveBeenCalledWith('sin-1', expect.objectContaining({ deletedBy: 'admin-1' }));
      expect(repos.get(MaterialRequest).update).toHaveBeenCalledWith('mr-1', expect.objectContaining({ deletedBy: 'admin-1' }));
    });

    it('edits a submitted request but never below the quantity already issued', async () => {
      await expect(
        service.adminEditMaterialRequest(
          'mr-1',
          { adminReason: 'Qty correction', lines: [{ itemId: 'belt-1', requestedQuantity: 3, uomId: 'uom-pcs' }] } as any,
          admin,
          COMPANY,
        ),
      ).rejects.toThrow(/cannot be below the issued quantity/);

      await service.adminEditMaterialRequest(
        'mr-1',
        { adminReason: 'Qty correction', lines: [{ itemId: 'belt-1', requestedQuantity: 6, uomId: 'uom-pcs' }] } as any,
        admin,
        COMPANY,
      );
      const lineRepo = repos.get(MaterialRequestLine);
      expect(lineRepo.delete).toHaveBeenCalledWith({ requestId: 'mr-1' });
      // The issued quantity stays on the item's new line.
      expect(lineRepo.update).toHaveBeenCalledWith('new-1', { issuedQuantity: 4 });
      expect(audits()[0].params).toEqual(expect.arrayContaining(['ADMIN_OVERRIDE_EDIT', 'MATERIAL_REQUEST']));
    });

    it('rejects an Administrator edit from a regular user', async () => {
      await expect(
        service.adminEditMaterialRequest('mr-1', { adminReason: 'Qty correction' } as any, user, COMPANY),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Store Items', () => {
    it('deactivates and reactivates a Store Item with an audit row', async () => {
      await service.adminSetStoreItemStatus('belt-1', false, 'Obsolete part', admin, COMPANY);
      expect(sql.some((q) => q.text.startsWith('UPDATE items SET is_active') && q.params[1] === false)).toBe(true);
      expect(audits()[0].params).toEqual(expect.arrayContaining(['ADMIN_OVERRIDE_CANCEL', 'STORE_ITEM', 'belt-1']));

      itemRow.is_active = false;
      await service.adminSetStoreItemStatus('belt-1', true, 'Back in use', admin, COMPANY);
      expect(audits()[1].params).toEqual(expect.arrayContaining(['ADMIN_OVERRIDE_REOPEN']));
    });

    it('removes an item from Store Items, keeping stock and recording the on-hand quantity', async () => {
      await service.adminDeleteStoreItem('belt-1', 'Moved to RM store', admin, COMPANY);
      expect(sql.some((q) => q.text.includes('SET is_store_item = false'))).toBe(true);
      expect(sql.some((q) => q.text.startsWith('DELETE FROM store_items'))).toBe(true);
      expect(sql.some((q) => q.text.includes('DELETE FROM inventory_balances'))).toBe(false);
      expect(String(audits()[0].params[6])).toContain('on hand at removal: 7');
    });

    it('is Administrator-only', async () => {
      await expect(service.adminDeleteStoreItem('belt-1', 'Moved to RM store', user, COMPANY)).rejects.toThrow(ForbiddenException);
      await expect(service.adminSetStoreItemStatus('belt-1', false, 'Obsolete part', user, COMPANY)).rejects.toThrow(ForbiddenException);
    });

    it('rejects an item from another company', async () => {
      itemRow.company_id = 'company-2';
      await expect(service.adminDeleteStoreItem('belt-1', 'Moved to RM store', admin, COMPANY)).rejects.toThrow(/not found/);
    });
  });

  describe('Machine Tooling Runs (delegation)', () => {
    it('blocks a regular user before reaching the tooling service', async () => {
      const tooling = { adminCloseRun: jest.fn() };
      (service as any).toolLifecycleService = tooling;
      await expect(service.adminToolRun('close', COMPANY, 'run-1', 'Belt broke', user)).rejects.toThrow(ForbiddenException);
      expect(tooling.adminCloseRun).not.toHaveBeenCalled();
    });

    it('passes the Administrator context and edit fields through', async () => {
      const tooling = { adminEditRun: jest.fn(async () => ({})) };
      (service as any).toolLifecycleService = tooling;
      await service.adminToolRun('edit', COMPANY, 'run-1', 'Wrong slot', admin, { slotLabel: 'Base 2', runNumber: 3 });
      expect(tooling.adminEditRun).toHaveBeenCalledWith(
        COMPANY,
        'run-1',
        expect.objectContaining({ slotLabel: 'Base 2', runNumber: 3 }),
        'Wrong slot',
        admin,
      );
    });
  });
});
