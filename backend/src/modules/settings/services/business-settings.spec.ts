import { BadRequestException } from '@nestjs/common';
import {
  documentNumberSqlPattern,
  documentNumberStem,
  formatDocumentNumber,
  loadDocumentNumberRule,
  maxSequenceForStem,
} from '../../../common/utils/document-number.util';
import {
  diffSettingFields,
  documentNumberingPreview,
  documentNumberingSetting,
  paymentTermsSetting,
  printTemplatesSetting,
  taxCurrencySetting,
} from './business-settings';
import { SystemSettingsService } from './system-settings.service';

const COMPANY_ID = '7725aa04-a270-4314-9e82-90949cbe7791';
const ACTOR = { userId: '11111111-1111-4111-8111-111111111111', email: 'admin@pwi.test', ipAddress: null, userAgent: null };

describe('document numbering helper', () => {
  it('keeps the historical formats by default', async () => {
    const preview = documentNumberingPreview(documentNumberingSetting.defaults(), 2026);
    const byType = Object.fromEntries(preview.map((p) => [p.type, p.example]));
    expect(byType).toMatchObject({
      salesQuotation: 'QT-2026-00001',
      salesDelivery: 'DN-2026-00001',
      salesInvoice: 'SI-2026-00001',
      salesReturn: 'SR-2026-00001',
      creditNote: 'CN-2026-00001',
      customerReceipt: 'RCV-2026-00001',
      productionOrder: 'PO-000001',
    });
  });

  it('builds the SQL pattern and finds the highest running number for a stem', () => {
    expect(documentNumberSqlPattern('SI-2026-')).toBe('^SI-2026-([0-9]+)$');
    expect(maxSequenceForStem('PRD-', ['PRD-000009', 'PRD-2026-000050', 'PO-000099', null])).toBe(9);
    const rule = { prefix: 'INV', includeYear: true, padding: 6 };
    expect(formatDocumentNumber(documentNumberStem(rule, 2027), 42, rule)).toBe('INV-2027-000042');
  });

  it('reads the saved rule and falls back to the default when the setting is missing or unreadable', async () => {
    const saved = { query: jest.fn().mockResolvedValue([{ value: { rules: { salesInvoice: { prefix: 'INV', includeYear: false, padding: 4 } } } }]) };
    await expect(loadDocumentNumberRule(saved, COMPANY_ID, 'salesInvoice')).resolves.toEqual({ prefix: 'INV', includeYear: false, padding: 4 });
    await expect(loadDocumentNumberRule(saved, COMPANY_ID, 'salesQuotation')).resolves.toEqual({ prefix: 'QT', includeYear: true, padding: 5 });
    const failing = { query: jest.fn().mockRejectedValue(new Error('down')) };
    await expect(loadDocumentNumberRule(failing, COMPANY_ID, 'salesInvoice')).resolves.toEqual({ prefix: 'SI', includeYear: true, padding: 5 });
    await expect(loadDocumentNumberRule(undefined, COMPANY_ID, 'productionOrder')).resolves.toEqual({ prefix: 'PO', includeYear: false, padding: 6 });
  });
});

describe('Settings → Document Numbering validation', () => {
  const rules = () => documentNumberingSetting.defaults().rules;

  it('accepts a new prefix and upper-cases it', () => {
    const out = documentNumberingSetting.normalize({ rules: { ...rules(), salesInvoice: { prefix: 'inv', includeYear: true, padding: 6 } } });
    expect(out.rules.salesInvoice).toEqual({ prefix: 'INV', includeYear: true, padding: 6 });
  });

  it.each([
    [{ salesInvoice: { prefix: '1SI', includeYear: true, padding: 5 } }, /must start with a letter/],
    [{ salesInvoice: { prefix: 'QT', includeYear: true, padding: 5 } }, /cannot share the prefix "QT"/],
    [{ productionOrder: { prefix: 'PO', includeYear: true, padding: 6 } }, /purchase orders use it/],
    [{ salesInvoice: { prefix: 'SI', includeYear: true, padding: 12 } }, /between 3 and 8/],
    [{ unknownDoc: { prefix: 'X', includeYear: true, padding: 5 } }, /Unknown document type/],
  ])('rejects invalid rules %#', (patch, message) => {
    const input = { rules: { ...rules(), ...patch } };
    expect(() => documentNumberingSetting.normalize(input)).toThrow(BadRequestException);
    expect(() => documentNumberingSetting.normalize(input)).toThrow(message);
  });
});

describe('Settings → Tax & Currency, Payment Terms, Print Templates validation', () => {
  it('validates tax rates and currencies', () => {
    const ok = taxCurrencySetting.normalize({
      defaultSalesTaxRate: 18,
      defaultPurchaseTaxRate: '17',
      taxRates: [{ code: 'gst18', name: 'GST 18%', rate: 18, appliesTo: 'sales' }],
      currencies: [{ code: 'usd', name: 'US Dollar', rateToBase: 280.5 }],
    });
    expect(ok.defaultPurchaseTaxRate).toBe(17);
    expect(ok.taxRates[0].code).toBe('GST18');
    expect(ok.currencies[0]).toEqual({ code: 'USD', name: 'US Dollar', rateToBase: 280.5 });
    expect(() => taxCurrencySetting.normalize({ ...ok, defaultSalesTaxRate: 120 })).toThrow(/between 0 and 100/);
    expect(() => taxCurrencySetting.normalize({ ...ok, currencies: [{ code: 'DOLLAR', rateToBase: 1 }] })).toThrow(/3-letter/);
  });

  it('requires the default terms to be in the list', () => {
    const terms = [{ name: 'Net 30 Days', days: 30 }, { name: 'Cash', days: 0 }];
    expect(paymentTermsSetting.normalize({ terms, defaultCustomerTerm: 'cash', defaultSupplierTerm: 'Net 30 Days' }).defaultCustomerTerm).toBe('Cash');
    expect(() => paymentTermsSetting.normalize({ terms, defaultCustomerTerm: 'Net 99', defaultSupplierTerm: 'Cash' })).toThrow(/not in the list/);
    expect(() => paymentTermsSetting.normalize({ terms: [...terms, { name: 'cash', days: 0 }], defaultCustomerTerm: 'Cash', defaultSupplierTerm: 'Cash' })).toThrow(/listed twice/);
  });

  it('keeps the existing invoice and PO footers as defaults and limits footer length', () => {
    const d = printTemplatesSetting.defaults();
    expect(d.footers.salesInvoice).toMatch(/Computer-generated Sales Tax Invoice/);
    expect(() => printTemplatesSetting.normalize({ ...d, footers: { ...d.footers, salesInvoice: 'x'.repeat(501) } })).toThrow(/500 characters/);
  });

  it('lists changed fields for the audit log', () => {
    expect(diffSettingFields({ a: 1, footers: { x: '1', y: '2' } }, { a: 2, footers: { x: '1', y: '3' } })).toEqual(['a', 'footers.y']);
  });
});

describe('SystemSettingsService — Phase 2 save', () => {
  function harness() {
    const rows: any[] = [];
    const activity: any[][] = [];
    const repo = {
      findOne: jest.fn(async ({ where }: any) => rows.find((r) => r.companyId === where.companyId && r.settingKey === where.settingKey) || null),
      create: jest.fn((v: any) => ({ ...v })),
      save: jest.fn(async (v: any) => {
        if (!rows.includes(v)) rows.push({ ...v, updatedAt: new Date() });
        return v;
      }),
    };
    const manager: any = {
      query: jest.fn(async (sql: string, params: any[]) => {
        if (sql.startsWith('INSERT INTO activity_logs')) activity.push(params);
        if (sql.includes('FROM companies')) return [{ id: COMPANY_ID }];
        return [];
      }),
      getRepository: jest.fn(() => repo),
    };
    const dataSource: any = { manager, getRepository: jest.fn(() => repo), transaction: jest.fn(async (fn: any) => fn(manager)) };
    return { service: new SystemSettingsService(dataSource, {} as any), rows, activity };
  }

  it('returns defaults before anything is saved', async () => {
    const { service } = harness();
    const res = await service.getBusinessSetting('payment_terms', COMPANY_ID);
    expect(res.value.defaultSupplierTerm).toBe('Net 30 Days');
    expect(res.updatedAt).toBeNull();
  });

  it('saves one row per company and key and records one audit entry', async () => {
    const { service, rows, activity } = harness();
    const d = printTemplatesSetting.defaults();
    await service.saveBusinessSetting('print_templates', { ...d, showTaxNumbers: false }, ACTOR, COMPANY_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ companyId: COMPANY_ID, settingKey: 'print_templates', updatedBy: ACTOR.userId });
    expect(activity).toHaveLength(1);
    expect(activity[0][2]).toBe('settings.print_templates.updated');
    expect(activity[0][6]).toBe('Changed: showTaxNumbers');
  });

  it('writes nothing when validation fails', async () => {
    const { service, rows, activity } = harness();
    await expect(service.saveBusinessSetting('tax_currency', { defaultSalesTaxRate: 'abc' }, ACTOR, COMPANY_ID)).rejects.toBeInstanceOf(BadRequestException);
    expect(rows).toHaveLength(0);
    expect(activity).toHaveLength(0);
  });
});

describe('Settings Phase 3 rules', () => {
  // Imported lazily to keep the Phase 2 imports above unchanged.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const p3 = require('./business-settings');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const lock = require('../../../common/utils/company-settings.util');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const themePref = require('./theme-preference');

  it('validates inventory, edit lock and security settings', () => {
    expect(p3.inventoryStoreSetting.normalize({ allowNegativeStock: true, lowStockBufferPercent: 25 })).toEqual({
      allowNegativeStock: true,
      lowStockBufferPercent: 25,
    });
    expect(() => p3.editLockSetting.normalize({ periodLockDate: '2999-01-01', adminEditWindowDays: 0 })).toThrow(/future/);
    expect(() => p3.securitySessionSetting.normalize({ idleTimeoutMinutes: 3, warningSeconds: 60 })).toThrow(/at least 5 minutes/);
    expect(p3.securitySessionSetting.normalize({ idleTimeoutMinutes: 0, warningSeconds: 60 }).idleTimeoutMinutes).toBe(0);
  });

  it('blocks edits inside the closed period and outside the Administrator window', () => {
    const today = new Date('2026-12-04T10:00:00Z');
    const base = { documentLabel: 'Sales invoice SI-1', isDraft: false, isAdmin: true };
    expect(lock.editLockViolation({ periodLockDate: '2026-11-30' }, { ...base, documentDate: '2026-11-15' }, today)).toMatch(/closed period/);
    expect(lock.editLockViolation({ periodLockDate: '2026-11-30' }, { ...base, documentDate: '2026-12-01' }, today)).toBeNull();
    expect(lock.editLockViolation({ adminEditWindowDays: 7 }, { ...base, documentDate: '2026-11-20' }, today)).toMatch(/within 7 days/);
    expect(lock.editLockViolation({ adminEditWindowDays: 7 }, { ...base, isDraft: true, documentDate: '2026-11-20' }, today)).toBeNull();
    expect(lock.editLockViolation(null, { ...base, documentDate: '2020-01-01' }, today)).toBeNull();
  });

  it('validates a user theme preference', () => {
    const ok = { mode: 'dark', paletteId: 'ocean', cornerStyle: 'standard', glass: true, glassBlur: 12, glassOpacity: 0.6, customAccent: null };
    expect(themePref.normalizeThemePreference(ok)).toEqual(ok);
    expect(() => themePref.normalizeThemePreference({ ...ok, mode: 'neon' })).toThrow(/light, dark or system/);
    expect(themePref.coerceThemePreference({ ...ok, customAccent: 'red' })).toBeNull();
  });
});
