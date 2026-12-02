import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { PurchaseOrderController } from './purchase-order.controller';
import { PurchaseOrderService } from '../services/purchase-order.service';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard, SKIP_DIVISION_SCOPE_KEY } from '../../auth/guards/division-scope.guard';

const CO = 'c0000000-0000-0000-0000-00000000000a';
const OTHER_CO = 'c0000000-0000-0000-0000-00000000000b';
const DIV_A = 'd0000000-0000-0000-0000-00000000000a';
const DIV_B = 'd0000000-0000-0000-0000-00000000000b';

describe('PurchaseOrderController — company & division scope (H4/H5)', () => {
  const pos: Record<string, any> = {
    mine: { id: 'mine', companyId: CO, divisionId: DIV_A },
    otherDivision: { id: 'otherDivision', companyId: CO, divisionId: DIV_B },
    noDivision: { id: 'noDivision', companyId: CO, divisionId: null },
    otherCompany: { id: 'otherCompany', companyId: OTHER_CO, divisionId: null },
  };
  let service: any;
  let controller: PurchaseOrderController;
  const restricted = { user: { id: 'auth-1' }, erpUser: { defaultCompanyId: CO }, orgScopes: [{ companyId: CO }], allowedDivisionIds: [DIV_A] };

  beforeEach(() => {
    service = {
      findOne: jest.fn(async (id: string) => pos[id]),
      findAll: jest.fn(async () => ({ data: [], total: 0 })),
      submit: jest.fn(async (id: string) => pos[id]),
      approve: jest.fn(),
      cancel: jest.fn(),
      close: jest.fn(),
      remove: jest.fn(),
      update: jest.fn(async (id: string) => pos[id]),
      addLine: jest.fn(),
      removeLine: jest.fn(),
      getImportUpdates: jest.fn(async () => []),
      addImportUpdate: jest.fn(),
      create: jest.fn(async (dto: any) => dto),
    };
    controller = new PurchaseOrderController(service as PurchaseOrderService);
  });

  it('runs OrgScopeGuard and DivisionScopeGuard on every route', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, PurchaseOrderController)).toEqual(
      expect.arrayContaining([OrgScopeGuard, DivisionScopeGuard]),
    );
  });

  it('list is always company-filtered and carries the caller\'s division access', async () => {
    await controller.findAll(1, 20, undefined, undefined, undefined, undefined, undefined, undefined, undefined, restricted);
    expect(service.findAll).toHaveBeenCalledWith(expect.objectContaining({ companyId: CO, allowedDivisionIds: [DIV_A] }));
  });

  it('list refuses another company', async () => {
    await expect(
      controller.findAll(1, 20, undefined, OTHER_CO, undefined, undefined, undefined, undefined, undefined, restricted),
    ).rejects.toThrow(ForbiddenException);
  });

  it('by-id: own division and company-wide (no division) POs are allowed', async () => {
    await expect(controller.findOne(restricted, 'mine')).resolves.toMatchObject({ data: pos.mine });
    await expect(controller.findOne(restricted, 'noDivision')).resolves.toMatchObject({ data: pos.noDivision });
  });

  it.each([
    ['findOne', (c: PurchaseOrderController, id: string) => c.findOne(restricted, id)],
    ['submit', (c: PurchaseOrderController, id: string) => c.submit(restricted, id)],
    ['approve', (c: PurchaseOrderController, id: string) => c.approve(restricted, id)],
    ['cancel', (c: PurchaseOrderController, id: string) => c.cancel(restricted, id, { reason: 'x' })],
    ['close', (c: PurchaseOrderController, id: string) => c.close(restricted, id)],
    ['update', (c: PurchaseOrderController, id: string) => c.update(restricted, id, {} as any)],
    ['addLine', (c: PurchaseOrderController, id: string) => c.addLine(restricted, id, {})],
    ['removeLine', (c: PurchaseOrderController, id: string) => c.removeLine(restricted, id, 'l1')],
    ['remove', (c: PurchaseOrderController, id: string) => c.remove(restricted, id)],
    ['getImportUpdates', (c: PurchaseOrderController, id: string) => c.getImportUpdates(restricted, id)],
    ['addImportUpdate', (c: PurchaseOrderController, id: string) => c.addImportUpdate(id, {} as any, restricted)],
  ])('%s refuses another division\'s PO and another company\'s PO without touching it', async (name, call) => {
    await expect(call(controller, 'otherDivision')).rejects.toThrow(ForbiddenException);
    await expect(call(controller, 'otherCompany')).rejects.toThrow(ForbiddenException);
    const method = name === 'findOne' ? null : service[name];
    if (method) expect(method).not.toHaveBeenCalled();
  });

  it('unrestricted callers (allowedDivisionIds = ALL) can open any division\'s PO in their company', async () => {
    await expect(controller.findOne({ ...restricted, allowedDivisionIds: 'ALL' }, 'otherDivision')).resolves.toBeDefined();
  });

  it('create stamps the caller\'s company and refuses another', async () => {
    await controller.create(restricted, {} as any);
    expect(service.create).toHaveBeenCalledWith(expect.objectContaining({ companyId: CO }), undefined);
    await expect(controller.create(restricted, { companyId: OTHER_CO } as any)).rejects.toThrow(ForbiddenException);
  });
});

describe('DivisionScopeGuard @SkipDivisionScope', () => {
  it('lets an opted-out handler through without resolving access', async () => {
    const service = { isEnforcementEnabled: jest.fn(() => true), resolveForRequest: jest.fn(async () => []) };
    const guard = new DivisionScopeGuard(new Reflector(), service as any);
    const handler = () => undefined;
    Reflect.defineMetadata(SKIP_DIVISION_SCOPE_KEY, true, handler);
    const context: any = { getHandler: () => handler, getClass: () => class {}, switchToHttp: () => ({ getRequest: () => ({}) }) };
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(service.resolveForRequest).not.toHaveBeenCalled();
  });

  it('still denies a no-access caller on normal handlers', async () => {
    const service = { isEnforcementEnabled: jest.fn(() => true), resolveForRequest: jest.fn(async () => []) };
    const guard = new DivisionScopeGuard(new Reflector(), service as any);
    const context: any = { getHandler: () => () => undefined, getClass: () => class {}, switchToHttp: () => ({ getRequest: () => ({ query: {} }) }) };
    await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
  });
});
