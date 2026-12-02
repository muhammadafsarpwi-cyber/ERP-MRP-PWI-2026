import { of } from 'rxjs';
import { ProcurementAuditInterceptor, resolveProcurementAudit } from './procurement-audit.interceptor';

describe('Procurement audit trail (activity_logs)', () => {
  it.each([
    ['POST', '/api/v1/procurement/orders', 'CREATE', 'PURCHASE_ORDER'],
    ['PATCH', '/api/v1/procurement/orders/po-1', 'UPDATE', 'PURCHASE_ORDER'],
    ['PATCH', '/api/v1/procurement/orders/po-1/approve', 'APPROVE', 'PURCHASE_ORDER'],
    ['PATCH', '/api/v1/procurement/orders/po-1/cancel', 'CANCEL', 'PURCHASE_ORDER'],
    ['PATCH', '/api/v1/procurement/orders/po-1/reopen', 'REOPEN', 'PURCHASE_ORDER'],
    ['DELETE', '/api/v1/procurement/orders/po-1?force=true', 'DELETE', 'PURCHASE_ORDER'],
    ['PATCH', '/api/v1/procurement/receipts/g-1/post', 'POST', 'GOODS_RECEIPT'],
    ['PATCH', '/api/v1/procurement/invoices/i-1/record-payment', 'PAYMENT', 'PURCHASE_INVOICE'],
    ['PATCH', '/api/v1/procurement/returns/r-1/complete', 'COMPLETE', 'PURCHASE_RETURN'],
    ['POST', '/api/v1/procurement/quotations/q-1/convert-to-po', 'CONVERT_TO_PO', 'QUOTATION'],
    ['PATCH', '/api/v1/procurement/requisitions/pr-1/submit', 'SUBMIT', 'PURCHASE_REQUISITION'],
    ['PATCH', '/api/v1/procurement/rfqs/rfq-1/send', 'SEND', 'RFQ'],
    ['POST', '/api/v1/inventory/receipts/gate-pass', 'CREATE', 'RAW_MATERIAL_RECEIPT'],
    ['DELETE', '/api/v1/inventory/receipts/gate-pass/rm-1', 'DELETE', 'RAW_MATERIAL_RECEIPT'],
    ['DELETE', '/api/v1/procurement/orders/po-1/lines/l-1', 'DELETE_LINE', 'PURCHASE_ORDER'],
  ])('%s %s -> %s on %s', (method, path, action, targetType) => {
    expect(resolveProcurementAudit(method, path)).toEqual(expect.objectContaining({ action, targetType }));
  });

  it.each([
    ['GET', '/api/v1/procurement/orders'],
    ['POST', '/api/v1/inventory/receipts/return'],
    ['POST', '/api/v1/inventory/receipts/gate-pass/rm-1/documents'],
    ['POST', '/api/v1/inventory/receipts/gate-pass/rm-1/whatsapp-share'],
    ['POST', '/api/v1/sales/orders'],
  ])('does not audit %s %s', (method, path) => {
    expect(resolveProcurementAudit(method, path)).toBeNull();
  });

  const contextFor = (req: any) => ({
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req }),
  }) as any;

  it('writes the real ERP user, the document code and the resulting status after success', async () => {
    const dataSource: any = { query: jest.fn().mockResolvedValue([]) };
    const interceptor = new ProcurementAuditInterceptor(dataSource);
    const req = {
      method: 'PATCH',
      originalUrl: '/api/v1/procurement/orders/0b1e8c6a-1111-4222-8333-944455556666/cancel',
      params: { id: '0b1e8c6a-1111-4222-8333-944455556666' },
      body: { reason: 'Supplier failed', force: true },
      erpUser: { id: '9f0e8c6a-1111-4222-8333-944455556666', email: 'admin@example.com' },
      headers: { 'user-agent': 'jest' },
    };
    await new Promise<void>((resolve) =>
      interceptor.intercept(contextFor(req), { handle: () => of({ success: true, data: { poCode: 'PO-2026-5463', status: 'CANCELLED' } }) })
        .subscribe({ complete: () => resolve() }),
    );
    await new Promise((r) => setImmediate(r));
    const [sql, params] = dataSource.query.mock.calls[0];
    expect(sql).toContain('INSERT INTO activity_logs');
    expect(params[0]).toBe('9f0e8c6a-1111-4222-8333-944455556666');
    expect(params[2]).toBe('PROCUREMENT_CANCEL');
    expect(params[3]).toBe('PURCHASE_ORDER');
    expect(params[5]).toBe('PO-2026-5463');
    expect(params[6]).toContain('status: CANCELLED');
    expect(params[6]).toContain('Reason: Supplier failed');
    expect(params[6]).toContain('Forced by an administrator');
  });

  it('never logs a failed request', async () => {
    const dataSource: any = { query: jest.fn() };
    const interceptor = new ProcurementAuditInterceptor(dataSource);
    const req = { method: 'POST', originalUrl: '/api/v1/procurement/orders', params: {}, body: {} };
    await new Promise<void>((resolve) =>
      interceptor.intercept(contextFor(req), {
        handle: () => new (require('rxjs').Observable)((sub: any) => sub.error(new Error('boom'))),
      }).subscribe({ error: () => resolve() }),
    );
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});
