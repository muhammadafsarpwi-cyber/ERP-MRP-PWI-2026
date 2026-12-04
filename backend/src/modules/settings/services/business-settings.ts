import { BadRequestException } from '@nestjs/common';
import {
  DOCUMENT_NUMBER_TYPES,
  DOCUMENT_NUMBER_TYPE_KEYS,
  DOCUMENT_NUMBERING_SETTING_KEY,
  DOCUMENT_PADDING_MAX,
  DOCUMENT_PADDING_MIN,
  DOCUMENT_PREFIX_PATTERN,
  DocumentNumberRule,
  DocumentNumberTypeKey,
  coerceDocumentNumberRule,
  documentNumberStem,
  formatDocumentNumber,
} from '../../../common/utils/document-number.util';

/**
 * Settings Phase 2 — company-wide documents stored in `system_settings`:
 * Document Numbering, Tax & Currency, Payment Terms and Print Templates.
 *
 * Each key has defaults that match what the ERP did before (so nothing changes
 * until an Administrator saves), a strict normaliser that rejects malformed
 * input with a clear English message, and a short audit summary.
 */

export type BusinessSettingKey =
  | 'document_numbering'
  | 'tax_currency'
  | 'payment_terms'
  | 'print_templates'
  | 'inventory_store'
  | 'edit_lock'
  | 'security_session';

export interface BusinessSettingDefinition<T> {
  key: BusinessSettingKey;
  label: string;
  permission: string;
  defaults: () => T;
  /** Fills missing fields from the defaults (for reads; never throws). */
  coerce: (raw: any) => T;
  /** Validates input from PUT (throws 400). */
  normalize: (raw: any) => T;
}

const bad = (message: string): never => {
  throw new BadRequestException(message);
};

const isObject = (v: any): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

function text(v: any, field: string, max: number, required = false): string {
  if (v === undefined || v === null) {
    if (required) bad(`${field} is required.`);
    return '';
  }
  if (typeof v !== 'string') bad(`${field} must be text.`);
  const t = v.trim();
  if (required && !t) bad(`${field} is required.`);
  if (t.length > max) bad(`${field} must be ${max} characters or fewer.`);
  return t;
}

function num(v: any, field: string, min: number, max: number): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) bad(`${field} must be a number.`);
  if (n < min || n > max) bad(`${field} must be between ${min} and ${max}.`);
  return Math.round(n * 10000) / 10000;
}

function bool(v: any, field: string): boolean {
  if (typeof v !== 'boolean') bad(`${field} must be true or false.`);
  return v;
}

// ── Document Numbering ───────────────────────────────────────────────────

export interface DocumentNumberingSettings {
  rules: Record<DocumentNumberTypeKey, DocumentNumberRule>;
}

function numberingDefaults(): DocumentNumberingSettings {
  const rules = {} as Record<DocumentNumberTypeKey, DocumentNumberRule>;
  for (const t of DOCUMENT_NUMBER_TYPE_KEYS) rules[t] = coerceDocumentNumberRule(t, null);
  return { rules };
}

export const documentNumberingSetting: BusinessSettingDefinition<DocumentNumberingSettings> = {
  key: 'document_numbering',
  label: 'Document Numbering',
  permission: 'settings.document_numbering.update',
  defaults: numberingDefaults,
  coerce: (raw) => {
    const rules = {} as Record<DocumentNumberTypeKey, DocumentNumberRule>;
    for (const t of DOCUMENT_NUMBER_TYPE_KEYS) rules[t] = coerceDocumentNumberRule(t, raw?.rules?.[t]);
    return { rules };
  },
  normalize: (raw) => {
    if (!isObject(raw) || !isObject(raw.rules)) bad('Numbering rules are missing.');
    for (const key of Object.keys(raw.rules)) {
      if (!(key in DOCUMENT_NUMBER_TYPES)) bad(`Unknown document type "${key.slice(0, 40)}".`);
    }
    const rules = {} as Record<DocumentNumberTypeKey, DocumentNumberRule>;
    const seen = new Map<string, string>();
    for (const t of DOCUMENT_NUMBER_TYPE_KEYS) {
      const label = DOCUMENT_NUMBER_TYPES[t].label;
      const r = raw.rules[t];
      if (r === undefined) {
        rules[t] = coerceDocumentNumberRule(t, null);
      } else {
        if (!isObject(r)) bad(`${label}: rule must be an object.`);
        const prefix = text(r.prefix, `${label} prefix`, 10, true).toUpperCase();
        if (!DOCUMENT_PREFIX_PATTERN.test(prefix)) {
          bad(`${label} prefix must start with a letter and use only letters and digits (1 to 10 characters).`);
        }
        const includeYear = bool(r.includeYear, `${label} "include year"`);
        const padding = num(r.padding, `${label} digits`, DOCUMENT_PADDING_MIN, DOCUMENT_PADDING_MAX);
        if (!Number.isInteger(padding)) bad(`${label} digits must be a whole number.`);
        rules[t] = { prefix, includeYear, padding };
      }
      // "PO" is the purchase order prefix (PO-<DIV>-YYYY-XXXX); only the
      // historical production order format PO-000001 may keep it.
      if (rules[t].prefix === 'PO' && !(t === 'productionOrder' && !rules[t].includeYear)) {
        bad(`${label} cannot use the prefix "PO" because purchase orders use it.`);
      }
      const other = seen.get(rules[t].prefix);
      if (other) bad(`${label} and ${other} cannot share the prefix "${rules[t].prefix}".`);
      seen.set(rules[t].prefix, label);
    }
    return { rules };
  },
};

/** Example of the next number format for each type, for the Settings screen. */
export function documentNumberingPreview(s: DocumentNumberingSettings, year = new Date().getFullYear()) {
  return DOCUMENT_NUMBER_TYPE_KEYS.map((t) => ({
    type: t,
    label: DOCUMENT_NUMBER_TYPES[t].label,
    module: DOCUMENT_NUMBER_TYPES[t].module,
    example: formatDocumentNumber(documentNumberStem(s.rules[t], year), 1, s.rules[t]),
  }));
}

// ── Tax & Currency ───────────────────────────────────────────────────────

export interface TaxRateEntry {
  code: string;
  name: string;
  rate: number;
  appliesTo: 'sales' | 'purchase' | 'both';
}

export interface CurrencyEntry {
  code: string;
  name: string;
  /** Units of base currency for one unit of this currency. */
  rateToBase: number;
}

export interface TaxCurrencySettings {
  defaultSalesTaxRate: number;
  defaultPurchaseTaxRate: number;
  taxRates: TaxRateEntry[];
  currencies: CurrencyEntry[];
}

function taxDefaults(): TaxCurrencySettings {
  return {
    defaultSalesTaxRate: 18,
    defaultPurchaseTaxRate: 18,
    taxRates: [
      { code: 'GST18', name: 'Sales Tax (GST) 18%', rate: 18, appliesTo: 'both' },
      { code: 'EXEMPT', name: 'Exempt / Zero-rated', rate: 0, appliesTo: 'both' },
    ],
    currencies: [],
  };
}

const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const APPLIES = ['sales', 'purchase', 'both'];

export const taxCurrencySetting: BusinessSettingDefinition<TaxCurrencySettings> = {
  key: 'tax_currency',
  label: 'Tax & Currency',
  permission: 'settings.tax.update',
  defaults: taxDefaults,
  coerce: (raw) => {
    const d = taxDefaults();
    if (!isObject(raw)) return d;
    const rate = (v: any, fallback: number) => (typeof v === 'number' && v >= 0 && v <= 100 ? v : fallback);
    return {
      defaultSalesTaxRate: rate(raw.defaultSalesTaxRate, d.defaultSalesTaxRate),
      defaultPurchaseTaxRate: rate(raw.defaultPurchaseTaxRate, d.defaultPurchaseTaxRate),
      taxRates: Array.isArray(raw.taxRates) ? raw.taxRates : d.taxRates,
      currencies: Array.isArray(raw.currencies) ? raw.currencies : d.currencies,
    };
  },
  normalize: (raw) => {
    if (!isObject(raw)) bad('Tax & Currency settings are missing.');
    const defaultSalesTaxRate = num(raw.defaultSalesTaxRate, 'Default sales tax rate', 0, 100);
    const defaultPurchaseTaxRate = num(raw.defaultPurchaseTaxRate, 'Default purchase tax rate', 0, 100);
    if (!Array.isArray(raw.taxRates)) bad('Tax rates must be a list.');
    if (raw.taxRates.length > 50) bad('A maximum of 50 tax rates can be saved.');
    const codes = new Set<string>();
    const taxRates: TaxRateEntry[] = raw.taxRates.map((r: any, i: number) => {
      if (!isObject(r)) bad(`Tax rate ${i + 1} is invalid.`);
      const code = text(r.code, `Tax rate ${i + 1} code`, 20, true).toUpperCase();
      if (!CODE_PATTERN.test(code)) bad(`Tax rate code "${code}" may use only letters, digits, "-" and "_".`);
      if (codes.has(code)) bad(`Tax rate code "${code}" is used twice.`);
      codes.add(code);
      const appliesTo = r.appliesTo ?? 'both';
      if (!APPLIES.includes(appliesTo)) bad(`Tax rate "${code}" must apply to sales, purchase or both.`);
      return { code, name: text(r.name, `Tax rate "${code}" name`, 80, true), rate: num(r.rate, `Tax rate "${code}"`, 0, 100), appliesTo };
    });
    if (!Array.isArray(raw.currencies)) bad('Currencies must be a list.');
    if (raw.currencies.length > 30) bad('A maximum of 30 currencies can be saved.');
    const currencyCodes = new Set<string>();
    const currencies: CurrencyEntry[] = raw.currencies.map((c: any, i: number) => {
      if (!isObject(c)) bad(`Currency ${i + 1} is invalid.`);
      const code = text(c.code, `Currency ${i + 1} code`, 10, true).toUpperCase();
      if (!CURRENCY_PATTERN.test(code)) bad(`Currency code "${code}" must be a 3-letter ISO code such as USD.`);
      if (currencyCodes.has(code)) bad(`Currency "${code}" is listed twice.`);
      currencyCodes.add(code);
      return {
        code,
        name: text(c.name, `Currency "${code}" name`, 60),
        rateToBase: num(c.rateToBase, `Exchange rate for ${code}`, 0.000001, 1_000_000),
      };
    });
    return { defaultSalesTaxRate, defaultPurchaseTaxRate, taxRates, currencies };
  },
};

// ── Payment Terms ────────────────────────────────────────────────────────

export interface PaymentTermEntry {
  name: string;
  days: number;
  advancePercent: number;
}

export interface PaymentTermsSettings {
  terms: PaymentTermEntry[];
  defaultCustomerTerm: string;
  defaultSupplierTerm: string;
}

function termsDefaults(): PaymentTermsSettings {
  return {
    terms: [
      { name: 'Cash / Immediate', days: 0, advancePercent: 0 },
      { name: 'Net 7 Days', days: 7, advancePercent: 0 },
      { name: 'Net 15 Days', days: 15, advancePercent: 0 },
      { name: 'Net 30 Days', days: 30, advancePercent: 0 },
      { name: 'Net 45 Days', days: 45, advancePercent: 0 },
      { name: 'Net 60 Days', days: 60, advancePercent: 0 },
      { name: 'Net 90 Days', days: 90, advancePercent: 0 },
      { name: 'Bill-to-Bill', days: 0, advancePercent: 0 },
      { name: 'Advance Payment', days: 0, advancePercent: 100 },
    ],
    defaultCustomerTerm: 'Net 30 Days',
    defaultSupplierTerm: 'Net 30 Days',
  };
}

export const paymentTermsSetting: BusinessSettingDefinition<PaymentTermsSettings> = {
  key: 'payment_terms',
  label: 'Payment Terms',
  permission: 'settings.payment_terms.update',
  defaults: termsDefaults,
  coerce: (raw) => {
    const d = termsDefaults();
    if (!isObject(raw) || !Array.isArray(raw.terms) || !raw.terms.length) return d;
    return {
      terms: raw.terms,
      defaultCustomerTerm: typeof raw.defaultCustomerTerm === 'string' ? raw.defaultCustomerTerm : raw.terms[0].name,
      defaultSupplierTerm: typeof raw.defaultSupplierTerm === 'string' ? raw.defaultSupplierTerm : raw.terms[0].name,
    };
  },
  normalize: (raw) => {
    if (!isObject(raw) || !Array.isArray(raw.terms)) bad('Payment terms must be a list.');
    if (!raw.terms.length) bad('At least one payment term is required.');
    if (raw.terms.length > 40) bad('A maximum of 40 payment terms can be saved.');
    const names = new Set<string>();
    const terms: PaymentTermEntry[] = raw.terms.map((t: any, i: number) => {
      if (!isObject(t)) bad(`Payment term ${i + 1} is invalid.`);
      // Stored on documents in varchar(60) columns.
      const name = text(t.name, `Payment term ${i + 1} name`, 60, true);
      const k = name.toLowerCase();
      if (names.has(k)) bad(`Payment term "${name}" is listed twice.`);
      names.add(k);
      const days = num(t.days ?? 0, `Days for "${name}"`, 0, 365);
      if (!Number.isInteger(days)) bad(`Days for "${name}" must be a whole number.`);
      return { name, days, advancePercent: num(t.advancePercent ?? 0, `Advance % for "${name}"`, 0, 100) };
    });
    const pick = (v: any, field: string) => {
      const name = text(v, field, 60, true);
      const match = terms.find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (!match) bad(`${field} "${name}" is not in the list of payment terms.`);
      return match!.name;
    };
    return {
      terms,
      defaultCustomerTerm: pick(raw.defaultCustomerTerm, 'Default customer term'),
      defaultSupplierTerm: pick(raw.defaultSupplierTerm, 'Default supplier term'),
    };
  },
};

// ── Print Templates ──────────────────────────────────────────────────────

export const PRINT_FOOTER_TYPES = ['salesInvoice', 'purchaseOrder', 'salesQuotation', 'salesOrder', 'deliveryNote'] as const;
export type PrintFooterType = (typeof PRINT_FOOTER_TYPES)[number];

export interface PrintTemplateSettings {
  showLogo: boolean;
  showTaxNumbers: boolean;
  footers: Record<PrintFooterType, string>;
  quotationTerms: string;
}

function printDefaults(): PrintTemplateSettings {
  return {
    showLogo: true,
    showTaxNumbers: true,
    footers: {
      salesInvoice:
        'Goods once dispatched will be accepted back only with formal RMA authorization. Computer-generated Sales Tax Invoice.',
      purchaseOrder: 'This is a computer-generated Purchase Order. Supplies are subject to terms and inspection.',
      salesQuotation: '',
      salesOrder: '',
      deliveryNote: '',
    },
    quotationTerms: '',
  };
}

export const printTemplatesSetting: BusinessSettingDefinition<PrintTemplateSettings> = {
  key: 'print_templates',
  label: 'Print & PDF Templates',
  permission: 'settings.print_templates.update',
  defaults: printDefaults,
  coerce: (raw) => {
    const d = printDefaults();
    if (!isObject(raw)) return d;
    const footers = { ...d.footers };
    for (const t of PRINT_FOOTER_TYPES) if (typeof raw.footers?.[t] === 'string') footers[t] = raw.footers[t];
    return {
      showLogo: typeof raw.showLogo === 'boolean' ? raw.showLogo : d.showLogo,
      showTaxNumbers: typeof raw.showTaxNumbers === 'boolean' ? raw.showTaxNumbers : d.showTaxNumbers,
      footers,
      quotationTerms: typeof raw.quotationTerms === 'string' ? raw.quotationTerms : d.quotationTerms,
    };
  },
  normalize: (raw) => {
    if (!isObject(raw)) bad('Print template settings are missing.');
    if (!isObject(raw.footers)) bad('Footers must be an object.');
    for (const key of Object.keys(raw.footers)) {
      if (!(PRINT_FOOTER_TYPES as readonly string[]).includes(key)) bad(`Unknown document footer "${key.slice(0, 40)}".`);
    }
    const footers = {} as Record<PrintFooterType, string>;
    for (const t of PRINT_FOOTER_TYPES) footers[t] = text(raw.footers[t] ?? '', 'Footer text', 500);
    return {
      showLogo: bool(raw.showLogo, 'Show logo'),
      showTaxNumbers: bool(raw.showTaxNumbers, 'Show NTN / STRN'),
      footers,
      quotationTerms: text(raw.quotationTerms ?? '', 'Quotation terms', 2000),
    };
  },
};

// ── Inventory & Store Options ───────────────────────────────────────────

export interface InventoryStoreSettings {
  /** Company-wide default; an item / warehouse inventory policy still overrides it. */
  allowNegativeStock: boolean;
  /** Items count as low stock up to this % above their minimum stock level (0 = at or below minimum). */
  lowStockBufferPercent: number;
}

function inventoryDefaults(): InventoryStoreSettings {
  return { allowNegativeStock: false, lowStockBufferPercent: 0 };
}

export const inventoryStoreSetting: BusinessSettingDefinition<InventoryStoreSettings> = {
  key: 'inventory_store',
  label: 'Inventory & Store Options',
  permission: 'settings.inventory.update',
  defaults: inventoryDefaults,
  coerce: (raw) => {
    const d = inventoryDefaults();
    if (!isObject(raw)) return d;
    const pct = raw.lowStockBufferPercent;
    return {
      allowNegativeStock: typeof raw.allowNegativeStock === 'boolean' ? raw.allowNegativeStock : d.allowNegativeStock,
      lowStockBufferPercent: typeof pct === 'number' && pct >= 0 && pct <= 500 ? pct : d.lowStockBufferPercent,
    };
  },
  normalize: (raw) => {
    if (!isObject(raw)) bad('Inventory & Store settings are missing.');
    return {
      allowNegativeStock: bool(raw.allowNegativeStock, 'Allow negative stock'),
      lowStockBufferPercent: num(raw.lowStockBufferPercent, 'Low-stock alert buffer', 0, 500),
    };
  },
};

// ── Edit Lock & Approval Rules ──────────────────────────────────────────

export interface EditLockSettings {
  /** Documents dated on or before this day (YYYY-MM-DD) cannot be edited or cancelled. null = no closed period. */
  periodLockDate: string | null;
  /** Administrators may change posted documents only within this many days of the document date. 0 = no limit. */
  adminEditWindowDays: number;
}

function editLockDefaults(): EditLockSettings {
  return { periodLockDate: null, adminEditWindowDays: 0 };
}

const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export const editLockSetting: BusinessSettingDefinition<EditLockSettings> = {
  key: 'edit_lock',
  label: 'Edit Lock & Approval Rules',
  permission: 'settings.edit_lock.update',
  defaults: editLockDefaults,
  coerce: (raw) => {
    const d = editLockDefaults();
    if (!isObject(raw)) return d;
    const days = raw.adminEditWindowDays;
    return {
      periodLockDate: typeof raw.periodLockDate === 'string' && ISO_DATE.test(raw.periodLockDate) ? raw.periodLockDate : null,
      adminEditWindowDays: Number.isInteger(days) && days >= 0 && days <= 3650 ? days : d.adminEditWindowDays,
    };
  },
  normalize: (raw) => {
    if (!isObject(raw)) bad('Edit lock settings are missing.');
    let periodLockDate: string | null = null;
    if (raw.periodLockDate !== null && raw.periodLockDate !== undefined && raw.periodLockDate !== '') {
      periodLockDate = text(raw.periodLockDate, 'Closed period date', 10);
      if (!ISO_DATE.test(periodLockDate)) bad('Closed period date must be a valid date (YYYY-MM-DD).');
      if (periodLockDate > new Date().toISOString().slice(0, 10)) bad('Closed period date cannot be in the future.');
    }
    const adminEditWindowDays = num(raw.adminEditWindowDays ?? 0, 'Administrator edit window', 0, 3650);
    if (!Number.isInteger(adminEditWindowDays)) bad('Administrator edit window must be a whole number of days.');
    return { periodLockDate, adminEditWindowDays };
  },
};

// ── Security & Session Policy ───────────────────────────────────────────

export interface SecuritySessionSettings {
  /** Sign users out after this many minutes without activity. 0 = never. */
  idleTimeoutMinutes: number;
  /** Seconds of warning shown before the automatic sign-out. */
  warningSeconds: number;
}

function securityDefaults(): SecuritySessionSettings {
  return { idleTimeoutMinutes: 0, warningSeconds: 60 };
}

export const securitySessionSetting: BusinessSettingDefinition<SecuritySessionSettings> = {
  key: 'security_session',
  label: 'Security & Session Policy',
  permission: 'settings.security.update',
  defaults: securityDefaults,
  coerce: (raw) => {
    const d = securityDefaults();
    if (!isObject(raw)) return d;
    const idle = raw.idleTimeoutMinutes;
    const warn = raw.warningSeconds;
    return {
      idleTimeoutMinutes: Number.isInteger(idle) && (idle === 0 || (idle >= 5 && idle <= 720)) ? idle : d.idleTimeoutMinutes,
      warningSeconds: Number.isInteger(warn) && warn >= 15 && warn <= 300 ? warn : d.warningSeconds,
    };
  },
  normalize: (raw) => {
    if (!isObject(raw)) bad('Security settings are missing.');
    const idleTimeoutMinutes = num(raw.idleTimeoutMinutes ?? 0, 'Idle sign-out', 0, 720);
    if (!Number.isInteger(idleTimeoutMinutes)) bad('Idle sign-out must be a whole number of minutes.');
    if (idleTimeoutMinutes !== 0 && idleTimeoutMinutes < 5) bad('Idle sign-out must be 0 (off) or at least 5 minutes.');
    const warningSeconds = num(raw.warningSeconds ?? 60, 'Warning time', 15, 300);
    if (!Number.isInteger(warningSeconds)) bad('Warning time must be a whole number of seconds.');
    return { idleTimeoutMinutes, warningSeconds };
  },
};

export const BUSINESS_SETTINGS: Record<BusinessSettingKey, BusinessSettingDefinition<any>> = {
  document_numbering: documentNumberingSetting,
  tax_currency: taxCurrencySetting,
  payment_terms: paymentTermsSetting,
  print_templates: printTemplatesSetting,
  inventory_store: inventoryStoreSetting,
  edit_lock: editLockSetting,
  security_session: securitySessionSetting,
};

// Keep the shared key constant and this registry in step.
if (documentNumberingSetting.key !== DOCUMENT_NUMBERING_SETTING_KEY) {
  throw new Error('document_numbering key mismatch');
}

/** Top-level fields whose JSON differs, for the audit log. */
export function diffSettingFields(before: Record<string, any>, after: Record<string, any>): string[] {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  const changed: string[] = [];
  for (const k of keys) {
    const a = before?.[k];
    const b = after?.[k];
    if (isObject(a) && isObject(b)) {
      for (const sub of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (JSON.stringify(a[sub]) !== JSON.stringify(b[sub])) changed.push(`${k}.${sub}`);
      }
    } else if (JSON.stringify(a) !== JSON.stringify(b)) {
      changed.push(k);
    }
  }
  return changed.sort();
}
