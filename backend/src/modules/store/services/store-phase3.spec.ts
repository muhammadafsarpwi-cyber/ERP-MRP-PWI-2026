import { BadRequestException } from '@nestjs/common';
import { StoreService, StoreActorContext } from './store.service';
import { MaterialIssue } from '../entities/material-issue.entity';
import { MaterialIssueLine } from '../entities/material-issue-line.entity';
import { MaterialRequest } from '../entities/material-request.entity';
import { MaterialRequestLine } from '../entities/material-request-line.entity';
import { MaterialReturnLine } from '../entities/material-return-line.entity';

/**
 * Phase 3 medium findings:
 *  M1  scrap / damaged returns never inflate available stock;
 *  M2  return qty <= issued - already returned on the linked SIN;
 *  M3  SIN qty <= approved - already issued on the linked Material Request;
 *  M7  approver notes kept apart from requester remarks; GM can reject;
 *  M8  no bulk regex UPDATE at boot.
 */
describe('StoreService - Phase 3 (M1, M2, M3, M7, M8)', () => {
  const admin: StoreActorContext = { userId: 'admin-1', isAdmin: true };
  const user: StoreActorContext = { userId: 'user-1', isAdmin: false };

  let service: StoreService;
  let manager: any;
  let repos: Map<any, any>;
  let sql: Array<{ text: string; params: any[] }>;
  let request: any;
  let mrLines: any[];
  let issue: any;
  let issueLines: any[];
  let otherReturns: Array<{ id: string }>;
  let otherReturnLines: any[];

  const audits = () => sql.filter((q) => q.text.includes('INSERT INTO activity_logs'));

  beforeEach(() => {
    sql = [];
    request = { id: 'mr-1', requestNumber: 'MR-1', status: 'APPROVED' };
    mrLines = [{ id: 'mrl-1', requestId: 'mr-1', itemId: 'belt-1', uomId: 'uom-pcs', requestedQuantity: 10, issuedQuantity: 4 }];
    issue = { id: 'sin-1', issueNumber: 'SIN-1', status: 'POSTED' };
    issueLines = [{ id: 'il-1', issueId: 'sin-1', itemId: 'belt-1', uomId: 'uom-pcs', quantity: 5 }];
    otherReturns = [{ id: 'ret-0' }];
    otherReturnLines = [{ id: 'rl-0', returnId: 'ret-0', itemId: 'belt-1', uomId: 'uom-pcs', quantity: 3 }];

    repos = new Map();
    repos.set(MaterialRequest, { findOne: jest.fn(async () => request) });
    repos.set(MaterialRequestLine, { find: jest.fn(async () => mrLines) });
    repos.set(MaterialIssue, { findOne: jest.fn(async () => issue) });
    repos.set(MaterialIssueLine, { find: jest.fn(async () => issueLines) });
    repos.set(MaterialReturnLine, { find: jest.fn(async () => otherReturnLines) });
    manager = {
      query: jest.fn(async (text: string, params: any[] = []) => {
        sql.push({ text, params });
        if (text.includes('FROM items WHERE id = ANY')) return [{ id: 'belt-1', item_code: 'SP-1', name: 'Spoke Belt' }];
        if (text.includes('FROM material_returns')) return otherReturns;
        return [];
      }),
      getRepository: jest.fn((entity: any) => repos.get(entity)),
      transaction: jest.fn(async (cb: any) => cb(manager)),
    };
    service = Object.create(StoreService.prototype);
    Object.assign(service as any, {
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
      materialIssueRepo: { manager },
      materialReturnRepo: { manager },
      materialRequestRepo: { manager, save: jest.fn(async (r: any) => r) },
    });
    // 1 BOX = 10 PCS; everything else is already in PCS (the item's base unit).
    (service as any).convertToBaseUom = jest.fn(async (_m: any, _i: string, uomId: string, qty: number) => ({
      postQty: uomId === 'uom-box' ? qty * 10 : qty,
      postUomId: 'uom-pcs',
      itemName: 'Spoke Belt',
    }));
    (service as any).convertBetweenUoms = jest.fn(async (_m: any, _i: string, from: string, to: string, qty: number) =>
      from === 'uom-box' && to === 'uom-pcs' ? qty * 10 : qty,
    );
  });

  describe('M3 - SIN quantity against the Material Request', () => {
    it('allows up to the open quantity (approved 10, issued 4 -> 6 open)', async () => {
      await expect(
        service.requestIssueViolations(manager, 'mr-1', [{ itemId: 'belt-1', uomId: 'uom-pcs', quantity: 6 }]),
      ).resolves.toEqual([]);
    });

    it('reports an issue above the open quantity, converting units first', async () => {
      const v = await service.requestIssueViolations(manager, 'mr-1', [{ itemId: 'belt-1', uomId: 'uom-box', quantity: 1 }]);
      expect(v).toHaveLength(1);
      expect(v[0]).toContain('SP-1 - Spoke Belt: issuing 10 exceeds the open quantity 6');
      expect(v[0]).toContain('approved 10, already issued 4');
    });

    it('rejects an item that is not on the request and a request that is not approved', async () => {
      request.status = 'SUBMITTED';
      const v = await service.requestIssueViolations(manager, 'mr-1', [{ itemId: 'other-1', uomId: 'uom-pcs', quantity: 1 }]);
      expect(v.join(' ')).toContain('MR-1 is SUBMITTED; only an approved request can be issued against.');
      expect(v.join(' ')).toContain('is not on Material Request MR-1');
    });

    it('ignores a SIN with no linked request', async () => {
      await expect(service.requestIssueViolations(manager, null, [{ itemId: 'belt-1', uomId: 'uom-pcs', quantity: 99 }])).resolves.toEqual([]);
    });
  });

  describe('M2 - return quantity against the Store Issue Note', () => {
    it('allows up to issued minus already returned (5 - 3 = 2)', async () => {
      await expect(
        service.returnIssueViolations(manager, 'sin-1', 'ret-1', [{ itemId: 'belt-1', uomId: 'uom-pcs', quantity: 2 }]),
      ).resolves.toEqual([]);
    });

    it('reports a return above the returnable quantity', async () => {
      const v = await service.returnIssueViolations(manager, 'sin-1', 'ret-1', [{ itemId: 'belt-1', uomId: 'uom-pcs', quantity: 3 }]);
      expect(v[0]).toContain('returning 3 exceeds the returnable quantity 2 on Store Issue Note SIN-1 (issued 5, already returned 3)');
      // Earlier returns are read excluding the return being posted.
      const q = sql.find((x) => x.text.includes('FROM material_returns'))!;
      expect(q.params).toEqual(['sin-1', 'ret-1']);
    });

    it('rejects returns against an unposted note or for an item that was not issued', async () => {
      issue.status = 'DRAFT';
      const v = await service.returnIssueViolations(manager, 'sin-1', null, [{ itemId: 'other-1', uomId: 'uom-pcs', quantity: 1 }]);
      expect(v.join(' ')).toContain('SIN-1 is DRAFT; only a posted note can be returned against.');
      expect(v.join(' ')).toContain('was not issued on Store Issue Note SIN-1');
    });
  });

  describe('Administrator override of a quantity limit', () => {
    const enforce = (violations: string[], ctx: StoreActorContext, reason?: string | null, withAudit = true) =>
      (service as any).enforceQuantityLimits(
        violations,
        ctx,
        reason,
        withAudit ? { manager, targetType: 'STORE_ISSUE_NOTE', targetId: 'sin-9', targetName: 'SIN-9', previousStatus: 'DRAFT' } : undefined,
      );

    it('blocks a regular user even with a reason', async () => {
      await expect(enforce(['Too much.'], user, 'Urgent breakdown')).rejects.toThrow(BadRequestException);
      expect(audits()).toHaveLength(0);
    });

    it('asks an Administrator for a reason, then posts and audits the override', async () => {
      await expect(enforce(['Too much.'], admin, '')).rejects.toThrow(/An Administrator can post it with an override reason\./);
      await expect(enforce(['Too much.'], admin, 'no')).rejects.toThrow(/at least 5 characters/);
      await enforce(['Too much.'], admin, 'Urgent breakdown');
      expect(audits()).toHaveLength(1);
      expect(audits()[0].params).toEqual(expect.arrayContaining(['ADMIN_OVERRIDE_QTY_LIMIT', 'STORE_ISSUE_NOTE', 'sin-9', 'SIN-9']));
      expect(String(audits()[0].params[6])).toContain('Reason: Urgent breakdown');
    });

    it('lets an Administrator save a draft; the limit is enforced again at posting', async () => {
      await expect(enforce(['Too much.'], admin, null, false)).resolves.toBeUndefined();
      expect(audits()).toHaveLength(0);
    });

    it('does nothing when there is no violation', async () => {
      await expect(enforce([], user, null)).resolves.toBeUndefined();
    });
  });

  describe('M1 - scrap and damaged returns', () => {
    it('puts scrap / damaged lines in the scrap or quarantine pool only, never in available stock or the ledger', async () => {
      const ledger = { create: jest.fn() };
      const balance = { updateBalance: jest.fn() };
      Object.assign(service as any, { stockLedgerService: ledger, inventoryBalanceService: balance });
      const pool = jest.fn(async () => undefined);
      (service as any).addToScrapOrQuarantinePool = pool;
      (service as any).resolveStoreUnitCost = jest.fn(async () => 100);

      await (service as any).applyReturnLines(
        manager,
        { id: 'ret-1', companyId: 'c-1', returnNumber: 'RET-1', returnDate: '2026-12-01', issueId: null, conditionCode: 'GOOD' },
        [
          { itemId: 'belt-1', uomId: 'uom-pcs', quantity: 2, conditionCode: 'SCRAP' },
          { itemId: 'belt-1', uomId: 'uom-pcs', quantity: 1, conditionCode: 'DAMAGED' },
          { itemId: 'belt-1', uomId: 'uom-pcs', quantity: 4, conditionCode: 'GOOD' },
        ],
        'wh-1',
        'u-1',
      );

      expect(pool).toHaveBeenCalledWith(manager, 'c-1', 'belt-1', 'wh-1', 'uom-pcs', 2, 'scrap');
      expect(pool).toHaveBeenCalledWith(manager, 'c-1', 'belt-1', 'wh-1', 'uom-pcs', 1, 'quarantine');
      // Only the usable line reaches the ledger and available stock.
      expect(ledger.create).toHaveBeenCalledTimes(1);
      expect(ledger.create.mock.calls[0][0]).toEqual(expect.objectContaining({ quantity: 4, direction: 'IN' }));
      expect(balance.updateBalance).toHaveBeenCalledTimes(1);
      expect(balance.updateBalance.mock.calls[0][6]).toBe(4);
    });
  });

  describe('M7 - Material Request approval notes and GM rejection', () => {
    const base = () => ({
      id: 'mr-1',
      requestNumber: 'MR-1',
      status: 'SUBMITTED',
      createdBy: 'requester-1',
      remarks: 'Needed for SPK-01 belt change',
      approvalRemarks: null as string | null,
      prId: null,
      poId: null,
    });

    it('keeps the requester remarks and stores the approver note separately', async () => {
      const mr: any = base();
      (service as any).findMaterialRequestById = jest.fn(async () => mr);
      await service.approveMaterialRequest('mr-1', 'manager-1', 'Approved for this week');
      expect(mr.remarks).toBe('Needed for SPK-01 belt change');
      expect(mr.approvalRemarks).toMatch(/^Manager approval \(\d{4}-\d{2}-\d{2}\): Approved for this week$/);

      await service.gmApproveMaterialRequest('mr-1', 'gm-1', 'OK');
      expect(mr.remarks).toBe('Needed for SPK-01 belt change');
      expect(mr.approvalRemarks.split('\n')).toHaveLength(2);
      expect(mr.approvalRemarks).toContain('GM approval');
    });

    it('lets the GM reject a manager-approved request with a note', async () => {
      const mr: any = { ...base(), status: 'APPROVED', gmApprovedBy: 'gm-0', gmApprovedAt: new Date() };
      (service as any).findMaterialRequestById = jest.fn(async () => mr);
      await expect(service.gmRejectMaterialRequest('mr-1', 'gm-1', '')).rejects.toThrow('A rejection note is required.');
      await service.gmRejectMaterialRequest('mr-1', 'gm-1', 'Budget on hold');
      expect(mr.status).toBe('REJECTED');
      expect(mr.rejectedBy).toBe('gm-1');
      expect(mr.gmApprovedBy).toBeNull();
      expect(mr.remarks).toBe('Needed for SPK-01 belt change');
      expect(mr.approvalRemarks).toContain('GM rejection');
    });

    it('refuses a GM rejection after conversion, of a draft, or of the GM own request', async () => {
      (service as any).findMaterialRequestById = jest.fn(async () => ({ ...base(), status: 'APPROVED', prId: 'pr-1' }));
      await expect(service.gmRejectMaterialRequest('mr-1', 'gm-1', 'No')).rejects.toThrow(/converted to a purchase requisition/);
      (service as any).findMaterialRequestById = jest.fn(async () => ({ ...base(), status: 'DRAFT' }));
      await expect(service.gmRejectMaterialRequest('mr-1', 'gm-1', 'No')).rejects.toThrow(/only a submitted or approved/);
      (service as any).findMaterialRequestById = jest.fn(async () => ({ ...base(), createdBy: 'gm-1' }));
      await expect(service.gmRejectMaterialRequest('mr-1', 'gm-1', 'No')).rejects.toThrow(/your own request/);
    });
  });

  describe('M8 - startup work', () => {
    it('verifies schema only: no bulk regex UPDATE on boot', async () => {
      await service.onModuleInit();
      const updates = sql.filter((q) => /^\s*UPDATE/i.test(q.text));
      expect(updates).toHaveLength(0);
      expect(sql.some((q) => q.text.includes('REGEXP_REPLACE'))).toBe(false);
    });
  });
});
