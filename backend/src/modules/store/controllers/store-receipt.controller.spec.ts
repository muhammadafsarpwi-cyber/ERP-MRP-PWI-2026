import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { StoreReceiptController } from './store-receipt.controller';

/**
 * H1 - Store Material Receipts: every by-id action is company-scoped, and a
 * receipt that reached stock can only be cancelled / deleted / reopened by an
 * Administrator with a reason (audited in activity_logs).
 */
describe('StoreReceiptController (H1 / C3)', () => {
  let service: any;
  let em: any;
  let controller: StoreReceiptController;
  const req = (overrides: any = {}) => ({ erpUser: { id: 'u-1', defaultCompanyId: 'company-1' }, headers: {}, ...overrides });

  beforeEach(() => {
    service = {
      findOne: jest.fn().mockResolvedValue({ id: 'grn-1', status: 'DRAFT', receiptCode: 'GRN-1', postedAt: null }),
      remove: jest.fn().mockResolvedValue({}),
      cancel: jest.fn().mockResolvedValue({ id: 'grn-1', status: 'CANCELLED' }),
      reopen: jest.fn().mockResolvedValue({ id: 'grn-1', status: 'DRAFT' }),
      findAll: jest.fn().mockResolvedValue({ data: [] }),
      buildOverrideContext: jest.fn().mockResolvedValue({ isAdmin: false }),
    };
    em = { query: jest.fn().mockResolvedValue([]) };
    controller = new StoreReceiptController(service, em);
  });

  it('DELETE looks the receipt up with the caller company and passes it to the engine', async () => {
    await controller.remove('grn-1', undefined, req());
    expect(service.findOne).toHaveBeenCalledWith('grn-1', 'company-1');
    expect(service.remove).toHaveBeenCalledWith('grn-1', expect.objectContaining({ userId: 'u-1' }), 'company-1');
  });

  it('DELETE of a receipt from another company is refused before anything is deleted', async () => {
    service.findOne.mockRejectedValue(new ForbiddenException('Goods receipt belongs to a different company'));
    await expect(controller.remove('grn-x', 'reason text', req())).rejects.toThrow(ForbiddenException);
    expect(service.remove).not.toHaveBeenCalled();
  });

  it('a regular user cannot delete or cancel a POSTED receipt', async () => {
    service.findOne.mockResolvedValue({ id: 'grn-1', status: 'POSTED', receiptCode: 'GRN-1', postedAt: new Date() });
    await expect(controller.remove('grn-1', 'Duplicate receipt', req())).rejects.toThrow(ForbiddenException);
    await expect(controller.cancel('grn-1', { reason: 'Duplicate receipt' }, req())).rejects.toThrow(ForbiddenException);
    expect(service.remove).not.toHaveBeenCalled();
    expect(service.cancel).not.toHaveBeenCalled();
  });

  it('an Administrator must give a reason, and the reason is audited', async () => {
    service.findOne.mockResolvedValue({ id: 'grn-1', status: 'POSTED', receiptCode: 'GRN-1', postedAt: new Date() });
    service.buildOverrideContext.mockResolvedValue({ isAdmin: true });
    await expect(controller.cancel('grn-1', { reason: '' }, req())).rejects.toThrow(BadRequestException);

    await controller.cancel('grn-1', { reason: 'Supplier sent wrong grade' }, req());
    expect(service.cancel).toHaveBeenCalledWith('grn-1', 'u-1', 'company-1', expect.objectContaining({ isAdmin: true }));
    const [sql, params] = em.query.mock.calls[0];
    expect(sql).toContain('INSERT INTO activity_logs');
    expect(params[2]).toBe('ADMIN_OVERRIDE_CANCEL');
    expect(params[3]).toBe('STORE_MATERIAL_RECEIPT');
    expect(params[6]).toContain('Supplier sent wrong grade');
  });

  it('reopen is Administrator-only', async () => {
    await expect(controller.reopen('grn-1', { reason: 'Re-enter quantities' }, req())).rejects.toThrow(ForbiddenException);
    expect(service.reopen).not.toHaveBeenCalled();
  });

  it('the list always uses the caller company, never a different one from the query string', async () => {
    await controller.findAll(1, 20, undefined, 'company-2', undefined, undefined, undefined, undefined, req());
    expect(service.findAll).toHaveBeenCalledWith(expect.objectContaining({ companyId: 'company-1' }));
  });
});
