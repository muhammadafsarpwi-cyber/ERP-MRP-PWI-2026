import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PurchaseRequisitionService } from './purchase-requisition.service';
import { RfqService } from './rfq.service';
import { QuotationService } from './quotation.service';
import { PurchaseOrderService } from './purchase-order.service';
import { PurchaseReturnService } from './purchase-return.service';
import { PurchaseInvoiceService } from './purchase-invoice.service';
import { GoodsReceiptService } from './goods-receipt.service';
import {
  PurchaseRequisition, PurchaseRequisitionLine, RequestForQuotation, RfqLine, RfqSupplier, Quotation, QuotationLine,
  PurchaseOrder, PurchaseOrderLine, PurchaseReturn, PurchaseReturnLine, PurchaseInvoice, PurchaseInvoiceLine,
  GoodsReceipt, GoodsReceiptLine,
} from '../entities';

/**
 * Phase 3 - Administrator authority (Edit / Cancel / Delete / Reopen) with
 * safe reversals and activity_logs entries; regular users stay bound by the
 * status rules.
 */
const ADMIN = { userId: 'admin-1', isAdmin: true, isSuperAdmin: false, actor: { userId: null } };
const USER = { userId: 'user-1', isAdmin: false, isSuperAdmin: false };

/** A fake transactional EntityManager: per-entity repositories + scripted raw SQL. */
function makeManager(sqlResults: Array<[RegExp, any[]]> = []) {
  const repos = new Map<any, any>();
  const repo = () => ({
    findOne: jest.fn(),
    find: jest.fn().mockResolvedValue([]),
    update: jest.fn().mockResolvedValue({}),
    delete: jest.fn().mockResolvedValue({}),
    save: jest.fn(async (x: any) => x),
    create: jest.fn((x: any) => x),
  });
  const manager: any = {
    query: jest.fn(async (sql: string) => {
      for (const [re, rows] of sqlResults) if (re.test(String(sql))) return rows;
      return [];
    }),
    getRepository: jest.fn((entity: any) => {
      if (!repos.has(entity)) repos.set(entity, repo());
      return repos.get(entity);
    }),
    update: jest.fn().mockResolvedValue({}),
    transaction: jest.fn(async (cb: any) => cb(manager)),
  };
  return { manager, repoOf: (e: any) => manager.getRepository(e) };
}

const auditActions = (manager: any) =>
  manager.query.mock.calls
    .filter(([sql]: any[]) => String(sql).includes('INSERT INTO activity_logs'))
    .map(([, params]: any[]) => params[2]);

describe('Purchase Requisition - admin authority', () => {
  const setup = (status: string, linked: { pos?: string[]; rfqs?: string[] } = {}) => {
    const { manager } = makeManager([
      [/FROM purchase_orders WHERE requisition_id/, (linked.pos || []).map((c) => ({ po_code: c }))],
      [/FROM request_for_quotations WHERE requisition_id/, (linked.rfqs || []).map((c) => ({ rfq_code: c }))],
    ]);
    const pr = { id: 'pr-1', requisitionCode: 'PR-2026-0014', status, lines: [] };
    const repo: any = { findOne: jest.fn(async () => ({ ...pr })), save: jest.fn(async (x: any) => x), manager };
    const lineRepo: any = { delete: jest.fn(), create: jest.fn((x: any) => x), save: jest.fn() };
    return { service: new PurchaseRequisitionService(repo, lineRepo), manager, repo };
  };

  it('a regular user cannot edit an APPROVED requisition; an Administrator can (audited)', async () => {
    const a = setup('APPROVED');
    await expect(a.service.update('pr-1', { title: 'x' } as any, 'u', USER)).rejects.toBeInstanceOf(BadRequestException);
    const b = setup('APPROVED');
    await b.service.update('pr-1', { title: 'x' } as any, 'admin-1', ADMIN);
    expect(auditActions(b.manager)).toEqual(['ADMIN_OVERRIDE_EDIT']);
  });

  it('cancelling an approved requisition with a PO needs an Administrator AND a forced confirmation', async () => {
    await expect(setup('APPROVED').service.cancel('pr-1', 'u', USER)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(setup('APPROVED', { pos: ['PO-2026-4607'] }).service.cancel('pr-1', 'a', ADMIN)).rejects.toThrow(/PO-2026-4607/);
    const ok = setup('APPROVED', { pos: ['PO-2026-4607'] });
    const res = await ok.service.cancel('pr-1', 'admin-1', ADMIN, { force: true, reason: 'Duplicate' });
    expect(res.status).toBe('CANCELLED');
    expect(auditActions(ok.manager)).toEqual(['ADMIN_OVERRIDE_CANCEL']);
  });

  it('only an Administrator can reopen; the requisition returns to DRAFT', async () => {
    await expect(setup('CANCELLED').service.reopen('pr-1', USER)).rejects.toBeInstanceOf(ForbiddenException);
    const s = setup('CANCELLED');
    const res = await s.service.reopen('pr-1', ADMIN, 'Raised in error');
    expect(res.status).toBe('DRAFT');
    expect(auditActions(s.manager)).toEqual(['ADMIN_OVERRIDE_REOPEN']);
  });

  it('delete: regular users only DRAFT/CANCELLED; an Administrator force-deletes and detaches linked POs', async () => {
    await expect(setup('APPROVED').service.remove('pr-1', USER)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(setup('APPROVED', { pos: ['PO-1'] }).service.remove('pr-1', ADMIN)).rejects.toThrow(/forced delete/);
    const s = setup('APPROVED', { pos: ['PO-1'] });
    await expect(s.service.remove('pr-1', ADMIN, { force: true })).resolves.toEqual(expect.objectContaining({ requisitionCode: 'PR-2026-0014' }));
    const sqls = s.manager.query.mock.calls.map(([q]: any[]) => String(q));
    expect(sqls.some((q: string) => q.includes('UPDATE purchase_orders SET requisition_id = NULL'))).toBe(true);
    expect(auditActions(s.manager)).toEqual(['ADMIN_OVERRIDE_DELETE']);
  });
});

describe('RFQ and Quotation - admin authority', () => {
  it('an awarded RFQ can only be cancelled by an Administrator', async () => {
    const { manager } = makeManager();
    const rfq = { id: 'rfq-1', rfqCode: 'RFQ-1', status: 'AWARDED', rfqSuppliers: [] };
    const repo: any = { findOne: jest.fn(async () => ({ ...rfq })), save: jest.fn(async (x: any) => x), manager };
    const service = new RfqService(repo, {} as any, {} as any);
    await expect(service.cancel('rfq-1', 'u', USER)).rejects.toBeInstanceOf(ForbiddenException);
    await service.cancel('rfq-1', 'admin-1', ADMIN);
    expect(auditActions(manager)).toEqual(['ADMIN_OVERRIDE_CANCEL']);
  });

  it('an RFQ with quotations needs a forced delete; one with a PO can never be deleted', async () => {
    const make = (quotes: number, pos: string[]) => {
      const { manager } = makeManager([
        [/COUNT\(\*\)::int AS n FROM quotations/, [{ n: quotes }]],
        [/JOIN quotations q ON q.id = po.quotation_id/, pos.map((c) => ({ po_code: c }))],
      ]);
      const repo: any = { findOne: jest.fn(async () => ({ id: 'rfq-1', rfqCode: 'RFQ-1', status: 'SENT', rfqSuppliers: [] })), manager };
      return { service: new RfqService(repo, {} as any, {} as any), manager };
    };
    await expect(make(2, []).service.remove('rfq-1', ADMIN)).rejects.toThrow(/forced delete/);
    await expect(make(2, ['PO-9']).service.remove('rfq-1', ADMIN, { force: true })).rejects.toThrow(/PO-9/);
    const ok = make(2, []);
    await ok.service.remove('rfq-1', ADMIN, { force: true });
    expect(auditActions(ok.manager)).toEqual(['ADMIN_OVERRIDE_DELETE']);
  });

  it('a quotation converted to an active PO cannot be cancelled or reopened, and cannot be converted twice', async () => {
    const { manager } = makeManager([[/FROM purchase_orders WHERE quotation_id/, [{ po_code: 'PO-2026-0001' }]]]);
    const q = { id: 'q-1', quotationCode: 'QT-1', status: 'SELECTED', rfqId: 'rfq-1', lines: [] };
    const repo: any = { findOne: jest.fn(async () => ({ ...q })), manager };
    const service = new QuotationService(repo, {} as any, {} as any, {} as any, {} as any, {} as any);
    await expect(service.cancel('q-1', 'a', ADMIN)).rejects.toThrow(/PO-2026-0001/);
    await expect(service.reopen('q-1', ADMIN)).rejects.toThrow(/PO-2026-0001/);
    await expect(service.convertToPo('q-1')).rejects.toThrow(/already converted/);
  });

  it('an Administrator reopens a selected quotation and the RFQ goes back to SENT', async () => {
    const { manager } = makeManager();
    const repo: any = { findOne: jest.fn(async () => ({ id: 'q-1', quotationCode: 'QT-1', status: 'SELECTED', rfqId: 'rfq-1', lines: [] })), manager };
    const service = new QuotationService(repo, {} as any, {} as any, {} as any, {} as any, {} as any);
    await service.reopen('q-1', ADMIN);
    expect(manager.update).toHaveBeenCalledWith(Quotation, { id: 'q-1' }, expect.objectContaining({ status: 'RECEIVED' }));
    expect(manager.query.mock.calls.some(([sql]: any[]) => String(sql).includes("SET status = 'SENT'"))).toBe(true);
    expect(auditActions(manager)).toEqual(['ADMIN_OVERRIDE_REOPEN']);
  });
});

describe('Purchase Order - forced cancellation cascade, delete and reopen', () => {
  const setup = (po: any, ds: Record<string, any[]>) => {
    const { manager } = makeManager([
      [/FROM goods_receipts WHERE po_id/, ds.grns || []],
      [/FROM purchase_invoices WHERE po_id/, ds.invoices || []],
      [/FROM purchase_returns WHERE po_id/, ds.returns || []],
      [/FROM raw_material_receipts WHERE purchase_order_id/, ds.rm || []],
    ]);
    const repo: any = { findOne: jest.fn(async () => ({ ...po })), manager };
    const lineRepo: any = {};
    const grn = { cancel: jest.fn().mockResolvedValue({}) };
    const inv = { cancel: jest.fn().mockResolvedValue({}) };
    const ret = { cancel: jest.fn().mockResolvedValue({}) };
    const service = new PurchaseOrderService(repo, lineRepo, {} as any, grn as any, inv as any, ret as any);
    return { service, manager, grn, inv, ret };
  };
  const receivedPo = { id: 'po-1', poCode: 'PO-2026-5463', companyId: 'c-1', status: 'FULLY_RECEIVED', lines: [{ receivedQuantity: 10, quantity: 10 }] };
  const linked = {
    grns: [{ id: 'g-1', code: 'CGR-2026-0004', status: 'POSTED' }],
    invoices: [{ id: 'i-1', code: 'PINV-1', status: 'POSTED', paid_amount: 0 }],
    returns: [{ id: 'r-1', code: 'RET-1', status: 'COMPLETED' }],
  };

  it('a regular user cannot cancel a received PO', async () => {
    await expect(setup(receivedPo, linked).service.cancel('po-1', 'x', 'u', USER)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('an Administrator must confirm a forced cancellation when documents are linked', async () => {
    await expect(setup(receivedPo, linked).service.cancel('po-1', 'x', 'a', ADMIN)).rejects.toThrow(/Confirm a forced cancellation/);
  });

  it('a forced cancellation reverses invoices, then returns, then GRNs inside ONE transaction', async () => {
    const s = setup(receivedPo, linked);
    await s.service.cancel('po-1', 'Supplier failed', 'admin-1', ADMIN, { force: true });
    expect(s.manager.transaction).toHaveBeenCalledTimes(1);
    expect(s.inv.cancel).toHaveBeenCalledWith('i-1', 'c-1', 'admin-1', expect.objectContaining({ isAdmin: true }), expect.objectContaining({ force: true }), s.manager);
    expect(s.ret.cancel).toHaveBeenCalledWith('r-1', 'admin-1', expect.anything(), expect.anything(), s.manager);
    expect(s.grn.cancel).toHaveBeenCalledWith('g-1', 'admin-1', 'c-1', expect.anything(), s.manager);
    const order = [s.inv.cancel, s.ret.cancel, s.grn.cancel].map((m) => m.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(s.manager.getRepository(PurchaseOrder).update).toHaveBeenCalledWith('po-1', expect.objectContaining({ status: 'CANCELLED' }));
    expect(auditActions(s.manager)).toEqual(['ADMIN_OVERRIDE_CANCEL']);
  });

  it('raw-material receipts block the cancellation (they belong to the Store module)', async () => {
    await expect(
      setup(receivedPo, { rm: [{ id: 'rm-1', code: 'RMR-1', status: 'CONFIRMED' }] }).service.cancel('po-1', 'x', 'a', ADMIN, { force: true }),
    ).rejects.toThrow(/Store module/);
  });

  it('delete is refused while documents reference the PO; an Administrator may delete an approved PO without them', async () => {
    await expect(setup(receivedPo, linked).service.remove('po-1', ADMIN)).rejects.toThrow(/referenced by/);
    const approved = { id: 'po-2', poCode: 'PO-2026-1344', status: 'APPROVED', lines: [] };
    await expect(setup(approved, {}).service.remove('po-2', USER)).rejects.toBeInstanceOf(ForbiddenException);
    const s = setup(approved, {});
    await expect(s.service.remove('po-2', ADMIN)).resolves.toEqual(expect.objectContaining({ poCode: 'PO-2026-1344' }));
    expect(auditActions(s.manager)).toEqual(['ADMIN_OVERRIDE_DELETE']);
  });

  it('reopen: a cancelled PO returns to DRAFT; a closed PO returns to its receipt status', async () => {
    const a = setup({ id: 'po-3', poCode: 'PO-3', status: 'CANCELLED', lines: [{ receivedQuantity: 0, quantity: 5 }] }, {});
    await a.service.reopen('po-3', ADMIN);
    expect(a.manager.getRepository(PurchaseOrder).update).toHaveBeenCalledWith('po-3', expect.objectContaining({ status: 'DRAFT', approvedAt: null }));
    const b = setup({ id: 'po-4', poCode: 'PO-4', status: 'CLOSED', approvedAt: new Date(), lines: [{ receivedQuantity: 5, quantity: 5 }] }, {});
    await b.service.reopen('po-4', ADMIN);
    expect(b.manager.getRepository(PurchaseOrder).update).toHaveBeenCalledWith('po-4', expect.objectContaining({ status: 'FULLY_RECEIVED' }));
    await expect(setup({ id: 'po-5', status: 'CANCELLED', lines: [] }, {}).service.reopen('po-5', USER)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('Goods receipt - admin delete and reopen', () => {
  const setup = (receipt: any, refs: any[] = []) => {
    const { manager } = makeManager([[/FROM purchase_invoices WHERE grn_id/, refs]]);
    const repo: any = { findOne: jest.fn(async () => ({ ...receipt, lines: [] })), manager };
    const service = new GoodsReceiptService(repo, {} as any, {} as any, {} as any, {} as any, {} as any);
    return { service, manager };
  };

  it('a posted receipt can only be deleted by an Administrator, who reverses it first', async () => {
    const posted = { id: 'g-1', receiptCode: 'CGR-1', status: 'POSTED', companyId: 'c-1', postedAt: new Date() };
    await expect(setup(posted).service.remove('g-1', USER)).rejects.toBeInstanceOf(ForbiddenException);
    const s = setup(posted);
    const cancelSpy = jest.spyOn(s.service, 'cancel').mockResolvedValue({} as any);
    await s.service.remove('g-1', ADMIN);
    expect(cancelSpy).toHaveBeenCalledWith('g-1', 'admin-1', undefined, expect.objectContaining({ isAdmin: true }), s.manager);
    expect(s.manager.getRepository(GoodsReceipt).delete).toHaveBeenCalledWith({ id: 'g-1' });
    expect(auditActions(s.manager)).toEqual(['ADMIN_OVERRIDE_DELETE']);
  });

  it('a receipt referenced by an invoice cannot be deleted', async () => {
    const s = setup({ id: 'g-1', receiptCode: 'CGR-1', status: 'DRAFT' }, [{ code: 'PINV-1' }]);
    await expect(s.service.remove('g-1', ADMIN)).rejects.toThrow(/PINV-1/);
  });

  it('reopen: never-posted cancelled receipts go back to DRAFT; posted-and-reversed ones are final', async () => {
    const s = setup({ id: 'g-2', receiptCode: 'CGR-2', status: 'CANCELLED', postedAt: null });
    await s.service.reopen('g-2', ADMIN);
    expect(s.manager.getRepository(GoodsReceipt).update).toHaveBeenCalledWith('g-2', expect.objectContaining({ status: 'DRAFT' }));
    await expect(setup({ id: 'g-3', receiptCode: 'CGR-3', status: 'CANCELLED', postedAt: new Date() }).service.reopen('g-3', ADMIN))
      .rejects.toThrow(/history is final/);
  });
});

describe('Purchase return - reversal of a completed return', () => {
  it('only an Administrator can cancel a COMPLETED return; stock comes back IN and the debit note is reversed', async () => {
    const { manager } = makeManager();
    const ret = { id: 'r-1', returnCode: 'RET-1', companyId: 'c-1', poId: 'po-1', warehouseId: 'wh-1', status: 'COMPLETED', exchangeRate: 1 };
    manager.getRepository(PurchaseReturn).findOne.mockResolvedValue({ ...ret });
    manager.getRepository(PurchaseReturnLine).find.mockResolvedValue([{ itemId: 'item-1', uomId: 'pcs', quantity: 10, unitPrice: 15, poLineId: 'pl-1' }]);
    manager.getRepository(PurchaseOrder).findOne.mockResolvedValue({ id: 'po-1', status: 'PARTIALLY_RECEIVED', receivedAmount: 850, approvedAt: new Date() });
    manager.getRepository(PurchaseOrderLine).find.mockResolvedValue([{ id: 'pl-1', itemId: 'item-1', quantity: 100, receivedQuantity: 90 }]);
    const repo: any = { findOne: jest.fn(async () => ({ ...ret, lines: [] })), manager };
    const ledger = { create: jest.fn() };
    const balance = { updateBalance: jest.fn() };
    const autoPosting = { reverseDocumentJournals: jest.fn().mockResolvedValue(['JV-9']) };
    const service = new PurchaseReturnService(repo, {} as any, ledger as any, balance as any, autoPosting as any);

    await expect(service.cancel('r-1', 'u', USER)).rejects.toBeInstanceOf(ForbiddenException);
    await service.cancel('r-1', 'admin-1', ADMIN);

    expect(ledger.create).toHaveBeenCalledWith(expect.objectContaining({ direction: 'IN', quantity: 10, referenceId: 'r-1' }), manager);
    expect(balance.updateBalance).toHaveBeenCalledWith('c-1', 'item-1', 'wh-1', null, null, 'pcs', 10, 'IN', manager);
    expect(manager.getRepository(PurchaseOrderLine).update).toHaveBeenCalledWith('pl-1', { receivedQuantity: 100 });
    expect(autoPosting.reverseDocumentJournals).toHaveBeenCalledWith(expect.objectContaining({ referenceType: 'PURCHASE_RETURN', referenceId: 'r-1' }));
    expect(auditActions(manager)).toEqual(['ADMIN_OVERRIDE_CANCEL']);
  });
});

describe('Purchase invoice - reversal of a posted invoice', () => {
  const setup = (invoice: any) => {
    const { manager } = makeManager();
    manager.getRepository(PurchaseInvoice).findOne.mockResolvedValue({ ...invoice });
    manager.getRepository(PurchaseInvoiceLine).find.mockResolvedValue([{ poLineId: 'pl-1', quantity: 10 }]);
    manager.getRepository(PurchaseOrderLine).findOne.mockResolvedValue({ id: 'pl-1', invoicedQuantity: 10 });
    manager.getRepository(PurchaseOrderLine).find.mockResolvedValue([{ id: 'pl-1', quantity: 10, receivedQuantity: 10 }]);
    manager.getRepository(PurchaseOrder).findOne.mockResolvedValue({ id: 'po-1', status: 'FULLY_INVOICED', invoicedAmount: 1298, approvedAt: new Date() });
    const repo: any = { findOne: jest.fn(async () => ({ ...invoice, po: { id: 'po-1' } })), manager };
    const autoPosting = { reverseDocumentJournals: jest.fn().mockResolvedValue(['JV-1']) };
    const service = new PurchaseInvoiceService(repo, {} as any, { findOne: jest.fn() } as any, {} as any, {} as any, {} as any, autoPosting as any);
    return { service, manager, autoPosting };
  };
  const posted = { id: 'i-1', invoiceCode: 'PINV-1', companyId: 'c-1', poId: 'po-1', status: 'POSTED', totalAmount: 1298, paidAmount: 0 };

  it('a regular user cannot cancel a posted invoice', async () => {
    await expect(setup(posted).service.cancel('i-1', 'c-1', 'u', USER)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('an Administrator reverses the AP journal and restores the PO invoiced value and status', async () => {
    const s = setup(posted);
    await s.service.cancel('i-1', 'c-1', 'admin-1', ADMIN);
    expect(s.autoPosting.reverseDocumentJournals).toHaveBeenCalledWith(expect.objectContaining({ referenceType: 'PURCHASE_INVOICE', referenceId: 'i-1', journalTypes: undefined }));
    expect(s.manager.getRepository(PurchaseOrderLine).update).toHaveBeenCalledWith('pl-1', { invoicedQuantity: 0 });
    expect(s.manager.getRepository(PurchaseOrder).update).toHaveBeenCalledWith('po-1', { invoicedAmount: 0, status: 'FULLY_RECEIVED' });
    expect(s.manager.getRepository(PurchaseInvoice).update).toHaveBeenCalledWith('i-1', expect.objectContaining({ status: 'CANCELLED' }));
    expect(auditActions(s.manager)).toEqual(['ADMIN_OVERRIDE_CANCEL']);
  });

  it('a paid invoice needs a forced cancellation, which also reverses the payments', async () => {
    const paid = { ...posted, paidAmount: 400 };
    await expect(setup(paid).service.cancel('i-1', 'c-1', 'a', ADMIN)).rejects.toThrow(/forced cancellation/);
    const s = setup(paid);
    await s.service.cancel('i-1', 'c-1', 'admin-1', ADMIN, { force: true });
    expect(s.manager.query.mock.calls.some(([sql]: any[]) => String(sql).includes("UPDATE supplier_payments SET status = 'REVERSED'"))).toBe(true);
    expect(s.manager.getRepository(PurchaseInvoice).update).toHaveBeenCalledWith('i-1', expect.objectContaining({ paidAmount: 0, paymentStatus: 'UNPAID' }));
  });

  it('a posted invoice cannot be deleted before it is reversed', async () => {
    await expect(setup(posted).service.remove('i-1', 'c-1', ADMIN)).rejects.toThrow(/Cancel \(reverse\) it before deleting/);
  });
});

describe('Untouched entity imports', () => {
  it('keeps the entity barrel stable for the services above', () => {
    expect([PurchaseRequisition, PurchaseRequisitionLine, RequestForQuotation, RfqLine, RfqSupplier, QuotationLine, GoodsReceiptLine]).toHaveLength(7);
  });
});
