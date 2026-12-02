import { CustomerCreditService, decideCreditBlock, isBillToBillTerms } from './customer-credit.service';
import { splitCreditNoteAmount } from './ar-reversal.util';
import { recordActivityLog } from '../../../common/utils/activity-log.util';

describe('AR Phase 2 policies', () => {
  describe('H4 credit policy decision', () => {
    const base = { creditHold: false, exceedsCreditLimit: false, overdueCount: 0, billToBillViolation: false };

    it('credit hold always blocks', () => {
      expect(decideCreditBlock({ ...base, creditHold: true }, false)).toBe(true);
      expect(decideCreditBlock({ ...base, creditHold: true }, true)).toBe(true);
    });

    it('limit, overdue invoices and Bill-to-Bill only block when the limit is enforced', () => {
      for (const flag of [{ exceedsCreditLimit: true }, { overdueCount: 2 }, { billToBillViolation: true }]) {
        expect(decideCreditBlock({ ...base, ...flag }, true)).toBe(true);
        expect(decideCreditBlock({ ...base, ...flag }, false)).toBe(false);
      }
      expect(decideCreditBlock(base, true)).toBe(false);
    });

    it('recognises Bill-to-Bill payment terms', () => {
      expect(isBillToBillTerms('Bill to Bill')).toBe(true);
      expect(isBillToBillTerms('bill-to-bill')).toBe(true);
      expect(isBillToBillTerms('BILL_TO_BILL')).toBe(true);
      expect(isBillToBillTerms('Net 30 Days')).toBe(false);
      expect(isBillToBillTerms(null)).toBe(false);
    });

    it('exposure includes confirmed un-invoiced deliveries and open sales orders', async () => {
      const customer = { id: 'c-1', companyId: 'co-1', customerCode: 'C001', name: 'Acme', creditLimit: 100000, creditDays: 30, creditHold: false };
      const query = jest.fn(async (sql: string) => {
        if (sql.includes('net_bal')) return [{ net_bal: 40000 }];
        if (sql.includes('uninvoiced')) return [{ uninvoiced: 35000 }];
        if (sql.includes('open_orders_total')) return [{ open_orders_total: 20000 }];
        return [];
      });
      const manager: any = { getRepository: () => ({ findOne: jest.fn().mockResolvedValue(customer) }), query };
      const service = new CustomerCreditService({} as any);

      const e = await service.evaluatePolicy('co-1', 'c-1', 10000, manager);

      expect(e.uninvoicedDeliveriesExposure).toBe(35000);
      expect(e.openOrdersExposure).toBe(20000);
      expect(e.totalExposure).toBe(95000);
      expect(e.projectedBalance).toBe(105000);
      expect(e.exceedsCreditLimit).toBe(true);
      expect(e.allowedWithoutOverride).toBe(false);
    });

    it('propagates query failures instead of evaluating with zero exposure', async () => {
      const customer = { id: 'c-1', companyId: 'co-1', creditLimit: 100000 };
      const manager: any = {
        getRepository: () => ({ findOne: jest.fn().mockResolvedValue(customer) }),
        query: jest.fn().mockRejectedValue(new Error('relation missing')),
      };
      const service = new CustomerCreditService({} as any);
      await expect(service.evaluatePolicy('co-1', 'c-1', 1000, manager)).rejects.toThrow('relation missing');
    });
  });

  describe('H3 credit note split', () => {
    it('applies up to the open balance and returns the excess', () => {
      expect(splitCreditNoteAmount(3000, 10000, 4000, 1000)).toEqual({ applied: 3000, excess: 0, openBefore: 5000 });
      expect(splitCreditNoteAmount(3000, 10000, 8000, 0)).toEqual({ applied: 2000, excess: 1000, openBefore: 2000 });
      expect(splitCreditNoteAmount(550, 5000, 5000, 0)).toEqual({ applied: 0, excess: 550, openBefore: 0 });
    });

    it('applies the full amount when there is no linked invoice', () => {
      expect(splitCreditNoteAmount(750, null, 0, 0)).toEqual({ applied: 750, excess: 0, openBefore: 0 });
    });
  });

  describe('H5 activity log helper', () => {
    it('writes a row with the actor, action and target', async () => {
      const manager: any = { query: jest.fn().mockResolvedValue([]) };
      await recordActivityLog(manager, {
        actorId: 'a1000000-0000-4000-8000-000000000001',
        action: 'CHEQUE_BOUNCED',
        targetType: 'CUSTOMER_RECEIPT',
        targetId: 'r-1',
        targetName: 'RCV-2026-00001',
        details: 'Cheque bounced',
      });
      const [sql, params] = manager.query.mock.calls[0];
      expect(sql).toContain('INSERT INTO activity_logs');
      expect(params.slice(0, 7)).toEqual([
        'a1000000-0000-4000-8000-000000000001',
        null,
        'CHEQUE_BOUNCED',
        'CUSTOMER_RECEIPT',
        'r-1',
        'RCV-2026-00001',
        'Cheque bounced',
      ]);
    });

    it('drops a non-UUID actor id and never swallows a failure', async () => {
      const manager: any = { query: jest.fn().mockRejectedValue(new Error('insert failed')) };
      await expect(
        recordActivityLog(manager, { actorId: 'system', action: 'X', targetType: 'T', targetId: '1', details: 'd' }),
      ).rejects.toThrow('insert failed');
      expect(manager.query.mock.calls[0][1][0]).toBeNull();
    });
  });
});
