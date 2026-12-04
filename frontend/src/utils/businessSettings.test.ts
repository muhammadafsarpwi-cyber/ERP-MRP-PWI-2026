import {
  applyBusinessSetting,
  BUSINESS_SETTING_DEFAULTS,
  exampleDocumentNumber,
  getDefaultCustomerPaymentTerm,
  getDefaultPurchaseTaxRate,
  getDefaultSalesTaxRate,
  getPaymentTermDays,
  getPaymentTermNames,
  getPrintFooter,
} from './businessSettings';

jest.mock('../services/api');

describe('businessSettings (Settings Phase 2 values used by forms and prints)', () => {
  afterEach(() => {
    localStorage.clear();
    applyBusinessSetting('payment_terms', null);
    applyBusinessSetting('tax_currency', null);
    applyBusinessSetting('print_templates', null);
  });

  it('uses the historical defaults until an Administrator saves', () => {
    expect(getDefaultSalesTaxRate()).toBe(18);
    expect(getDefaultPurchaseTaxRate()).toBe(18);
    expect(getDefaultCustomerPaymentTerm()).toBe('Net 30 Days');
    expect(getPrintFooter('salesInvoice')).toMatch(/Computer-generated Sales Tax Invoice/);
    expect(exampleDocumentNumber(BUSINESS_SETTING_DEFAULTS.document_numbering.rules.productionOrder)).toBe('PO-000001');
  });

  it('applies saved server values', () => {
    applyBusinessSetting('tax_currency', { value: { ...BUSINESS_SETTING_DEFAULTS.tax_currency, defaultSalesTaxRate: 17 } });
    applyBusinessSetting('payment_terms', {
      value: { terms: [{ name: 'Net 45 Days', days: 45, advancePercent: 0 }], defaultCustomerTerm: 'Net 45 Days', defaultSupplierTerm: 'Net 45 Days' },
    });
    applyBusinessSetting('print_templates', { value: { footers: { salesInvoice: '' } } });
    expect(getDefaultSalesTaxRate()).toBe(17);
    expect(getPaymentTermDays('net 45 days')).toBe(45);
    expect(getPaymentTermDays('Unknown')).toBeNull();
    expect(getPrintFooter('salesInvoice')).toBe('');
    // Missing fields fall back to the defaults.
    expect(getPrintFooter('purchaseOrder')).toMatch(/computer-generated Purchase Order/);
  });

  it('keeps an older free-text term in the options so editing a record does not lose it', () => {
    expect(getPaymentTermNames('Net 30 (old)')).toContain('Net 30 (old)');
    expect(getPaymentTermNames('net 30 days').filter((n) => n.toLowerCase() === 'net 30 days')).toHaveLength(1);
  });
});
