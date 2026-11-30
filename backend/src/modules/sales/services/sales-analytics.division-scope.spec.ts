import { scopeDocsToDivisionOrders } from './sales-analytics.service';
import { SalesAnalyticsController } from '../controllers/sales-analytics.controller';

describe('scopeDocsToDivisionOrders', () => {
  const docs = {
    deliveries: [
      { id: 'd-spoke', salesOrderId: 'so-spoke' },
      { id: 'd-ccd', salesOrderId: 'so-ccd' },
      { id: 'd-none', salesOrderId: null },
    ],
    invoices: [
      { id: 'i-spoke-order', salesOrderId: 'so-spoke', divisionId: null },
      { id: 'i-ccd-order', salesOrderId: 'so-ccd', divisionId: null },
      { id: 'i-spoke-own-division', salesOrderId: null, divisionId: 'div-spoke' },
      { id: 'i-ccd-own-division', salesOrderId: 'so-spoke', divisionId: 'div-ccd' },
    ],
    returns: [
      { id: 'r-spoke', salesOrderId: 'so-spoke' },
      { id: 'r-ccd', salesOrderId: 'so-ccd' },
    ],
  };

  it('returns every document unchanged for company-wide access', () => {
    const result = scopeDocsToDivisionOrders(undefined, [], docs);
    expect(result.restricted).toBe(false);
    expect(result.deliveries).toHaveLength(3);
    expect(result.invoices).toHaveLength(4);
    expect(result.returns).toHaveLength(2);
    expect(scopeDocsToDivisionOrders('ALL', [], docs).restricted).toBe(false);
  });

  it('keeps only documents raised against the division’s sales orders', () => {
    const result = scopeDocsToDivisionOrders(['div-spoke'], [{ id: 'so-spoke' }], docs);
    expect(result.restricted).toBe(true);
    expect(result.deliveries.map((d) => d.id)).toEqual(['d-spoke']);
    expect(result.returns.map((r) => r.id)).toEqual(['r-spoke']);
  });

  it('uses an invoice’s own division when it has one, else its sales order', () => {
    const result = scopeDocsToDivisionOrders(['div-spoke'], [{ id: 'so-spoke' }], docs);
    expect(result.invoices.map((i) => i.id).sort()).toEqual(['i-spoke-order', 'i-spoke-own-division']);
  });

  it('returns nothing for an empty (deny-all) scope', () => {
    const result = scopeDocsToDivisionOrders([], [], docs);
    expect(result.deliveries).toHaveLength(0);
    expect(result.invoices).toHaveLength(0);
    expect(result.returns).toHaveLength(0);
  });
});

describe('SalesAnalyticsController division scope', () => {
  const controller = new SalesAnalyticsController({} as any, {} as any);
  const scope = (allowed: unknown, divisionId?: string) =>
    (controller as any).divisionScope({ allowedDivisionIds: allowed }, divisionId ? { divisionId } : {});

  it('narrows a company-wide caller to the requested division', () => {
    expect(scope('ALL', 'div-ccd')).toEqual(['div-ccd']);
  });

  it('keeps the caller’s own scope when no division (or ALL) is requested', () => {
    expect(scope('ALL')).toBeUndefined();
    expect(scope(['div-spoke', 'div-ccd'])).toEqual(['div-spoke', 'div-ccd']);
    expect(scope(['div-spoke'], 'ALL')).toEqual(['div-spoke']);
  });

  it('narrows a restricted caller to a requested division inside their scope', () => {
    expect(scope(['div-spoke', 'div-ccd'], 'div-spoke')).toEqual(['div-spoke']);
  });

  it('denies a requested division outside a restricted caller’s scope', () => {
    expect(scope(['div-spoke'], 'div-ccd')).toEqual([]);
  });
});
