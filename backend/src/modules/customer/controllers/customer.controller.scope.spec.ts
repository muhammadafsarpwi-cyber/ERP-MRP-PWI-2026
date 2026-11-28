import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CustomerController } from './customer.controller';

const CO = 'c0000000-0000-0000-0000-00000000000a';
const OTHER_CO = 'c0000000-0000-0000-0000-00000000000b';
const DIV_A = 'd0000000-0000-0000-0000-00000000000a';
const DIV_B = 'd0000000-0000-0000-0000-00000000000b';

describe('CustomerController — company & division scope (H4/H5)', () => {
  const customers: Record<string, any> = {
    mine: { id: 'mine', companyId: CO, divisionId: DIV_A, contacts: [{ id: 'ct-mine' }], addresses: [{ id: 'ad-mine' }] },
    companyWide: { id: 'companyWide', companyId: CO, divisionId: null, contacts: [], addresses: [] },
    otherDivision: { id: 'otherDivision', companyId: CO, divisionId: DIV_B, contacts: [{ id: 'ct-other' }], addresses: [] },
    otherCompany: { id: 'otherCompany', companyId: OTHER_CO, divisionId: null, contacts: [], addresses: [] },
  };
  const restricted = { user: { id: 'auth-1' }, erpUser: { id: 'erp-1', defaultCompanyId: CO }, orgScopes: [{ companyId: CO }], allowedDivisionIds: [DIV_A] };
  let service: any;
  let ledger: any;
  let controller: CustomerController;

  beforeEach(() => {
    service = {
      findOne: jest.fn(async (id: string) => customers[id]),
      findAll: jest.fn(async () => ({ data: [], total: 0 })),
      create: jest.fn(async (dto: any) => dto),
      update: jest.fn(), activate: jest.fn(), deactivate: jest.fn(), remove: jest.fn(),
      addContact: jest.fn(), updateContact: jest.fn(), removeContact: jest.fn(),
      addAddress: jest.fn(), updateAddress: jest.fn(), removeAddress: jest.fn(),
    };
    ledger = {
      getTopCustomers: jest.fn(async () => []), getItemAnalysis: jest.fn(async () => []),
      getSummary: jest.fn(async () => ({})), getLedger: jest.fn(async () => ({})),
    };
    controller = new CustomerController(service, ledger);
  });

  it('list is filtered to the caller\'s company and carries division access', async () => {
    await controller.findAll(1, 20, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, restricted);
    expect(service.findAll).toHaveBeenCalledWith(expect.objectContaining({ companyId: CO, allowedDivisionIds: [DIV_A] }));
  });

  it('analytics use the caller\'s company (was always undefined before)', async () => {
    await controller.getTopCustomers(5, restricted);
    expect(ledger.getTopCustomers).toHaveBeenCalledWith(CO, 5);
  });

  it('create stamps the caller\'s company and refuses another', async () => {
    await controller.create({} as any, restricted);
    expect(service.create).toHaveBeenCalledWith(expect.objectContaining({ companyId: CO }), 'erp-1');
    await expect(controller.create({ companyId: OTHER_CO } as any, restricted)).rejects.toThrow(ForbiddenException);
  });

  it('by-id: own division and company-wide customers are visible', async () => {
    await expect(controller.findOne('mine', restricted)).resolves.toBeDefined();
    await expect(controller.findOne('companyWide', restricted)).resolves.toBeDefined();
  });

  it.each(['otherDivision', 'otherCompany'])('by-id reads and writes refuse %s', async (id) => {
    await expect(controller.findOne(id, restricted)).rejects.toThrow(ForbiddenException);
    await expect(controller.getLedgerSummary(id, restricted)).rejects.toThrow(ForbiddenException);
    await expect(controller.update(id, {}, restricted)).rejects.toThrow(ForbiddenException);
    await expect(controller.remove(id, restricted)).rejects.toThrow(ForbiddenException);
    await expect(controller.activate(id, restricted)).rejects.toThrow(ForbiddenException);
    expect(service.update).not.toHaveBeenCalled();
    expect(service.remove).not.toHaveBeenCalled();
    expect(service.activate).not.toHaveBeenCalled();
  });

  it('a contact can only be changed through the customer it belongs to', async () => {
    await controller.updateContact('mine', 'ct-mine', {}, restricted);
    expect(service.updateContact).toHaveBeenCalledWith('ct-mine', {}, 'auth-1');
    // another customer's contact id via my customer → not found
    await expect(controller.updateContact('mine', 'ct-other', {}, restricted)).rejects.toThrow(NotFoundException);
    await expect(controller.removeContact('mine', 'ct-other', restricted)).rejects.toThrow(NotFoundException);
    // via the other division's customer → forbidden
    await expect(controller.removeContact('otherDivision', 'ct-other', restricted)).rejects.toThrow(ForbiddenException);
    expect(service.removeContact).not.toHaveBeenCalled();
  });

  it('an address can only be changed through the customer it belongs to', async () => {
    await expect(controller.removeAddress('companyWide', 'ad-mine', restricted)).rejects.toThrow(NotFoundException);
    await controller.removeAddress('mine', 'ad-mine', restricted);
    expect(service.removeAddress).toHaveBeenCalledWith('ad-mine');
  });
});
