import { useEffect, useState } from 'react';
import apiService from '../services/api';

/**
 * Settings Phase 2 — company-wide settings stored in PostgreSQL
 * (`system_settings`): Document Numbering, Tax & Currency, Payment Terms and
 * Print & PDF Templates.
 *
 * Forms and print templates read them synchronously through the helpers below.
 * The last server copy is kept in memory and in `localStorage` (a cache only;
 * the database is the source of truth) and is refreshed when the app starts,
 * when the window regains focus and right after an Administrator saves.
 * The defaults are exactly what the ERP used before these settings existed.
 */

export type BusinessSettingKey =
  | 'document_numbering'
  | 'tax_currency'
  | 'payment_terms'
  | 'print_templates'
  | 'inventory_store'
  | 'edit_lock'
  | 'security_session';

export const BUSINESS_SETTINGS_UPDATED_EVENT = 'pwi:business-settings-updated';
const CACHE_PREFIX = 'erp_business_setting_v1:';

const ENDPOINTS: Record<BusinessSettingKey, string> = {
  document_numbering: '/settings/document-numbering',
  tax_currency: '/settings/tax-currency',
  payment_terms: '/settings/payment-terms',
  print_templates: '/settings/print-templates',
  inventory_store: '/settings/inventory-store',
  edit_lock: '/settings/edit-lock',
  security_session: '/settings/security-session',
};

// ── Shapes (mirror backend/src/modules/settings/services/business-settings.ts) ──

export type DocumentNumberTypeKey =
  | 'salesQuotation'
  | 'salesDelivery'
  | 'salesInvoice'
  | 'salesReturn'
  | 'creditNote'
  | 'customerReceipt'
  | 'productionOrder';

export interface DocumentNumberRule {
  prefix: string;
  includeYear: boolean;
  padding: number;
}

export interface DocumentNumberingSettings {
  rules: Record<DocumentNumberTypeKey, DocumentNumberRule>;
}

export interface TaxRateEntry {
  code: string;
  name: string;
  rate: number;
  appliesTo: 'sales' | 'purchase' | 'both';
}

export interface CurrencyEntry {
  code: string;
  name: string;
  rateToBase: number;
}

export interface TaxCurrencySettings {
  defaultSalesTaxRate: number;
  defaultPurchaseTaxRate: number;
  taxRates: TaxRateEntry[];
  currencies: CurrencyEntry[];
}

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

export type PrintFooterType = 'salesInvoice' | 'purchaseOrder' | 'salesQuotation' | 'salesOrder' | 'deliveryNote';

export interface PrintTemplateSettings {
  showLogo: boolean;
  showTaxNumbers: boolean;
  footers: Record<PrintFooterType, string>;
  quotationTerms: string;
}

export interface InventoryStoreSettings {
  allowNegativeStock: boolean;
  lowStockBufferPercent: number;
}

export interface EditLockSettings {
  periodLockDate: string | null;
  adminEditWindowDays: number;
}

export interface SecuritySessionSettings {
  idleTimeoutMinutes: number;
  warningSeconds: number;
}

export interface BusinessSettingsMap {
  document_numbering: DocumentNumberingSettings;
  tax_currency: TaxCurrencySettings;
  payment_terms: PaymentTermsSettings;
  print_templates: PrintTemplateSettings;
  inventory_store: InventoryStoreSettings;
  edit_lock: EditLockSettings;
  security_session: SecuritySessionSettings;
}

export interface BusinessSettingEnvelope<K extends BusinessSettingKey> {
  value: BusinessSettingsMap[K];
  updatedAt: string | null;
  preview?: Array<{ type: DocumentNumberTypeKey; label: string; module: string; example: string }>;
}

export const DOCUMENT_NUMBER_TYPES: Array<{ key: DocumentNumberTypeKey; label: string; module: string }> = [
  { key: 'salesQuotation', label: 'Sales Quotation', module: 'Sales' },
  { key: 'salesDelivery', label: 'Delivery Note', module: 'Sales' },
  { key: 'salesInvoice', label: 'Sales Tax Invoice', module: 'Sales' },
  { key: 'salesReturn', label: 'Sales Return', module: 'Sales' },
  { key: 'creditNote', label: 'Credit Note', module: 'Sales' },
  { key: 'customerReceipt', label: 'Customer Receipt', module: 'Finance' },
  { key: 'productionOrder', label: 'Production Order', module: 'Production' },
];

export const PRINT_FOOTER_TYPES: Array<{ key: PrintFooterType; label: string }> = [
  { key: 'salesInvoice', label: 'Sales Tax Invoice' },
  { key: 'purchaseOrder', label: 'Purchase Order' },
  { key: 'salesQuotation', label: 'Sales Quotation' },
  { key: 'salesOrder', label: 'Sales Order' },
  { key: 'deliveryNote', label: 'Delivery Note' },
];

export const BUSINESS_SETTING_DEFAULTS: BusinessSettingsMap = {
  document_numbering: {
    rules: {
      salesQuotation: { prefix: 'QT', includeYear: true, padding: 5 },
      salesDelivery: { prefix: 'DN', includeYear: true, padding: 5 },
      salesInvoice: { prefix: 'SI', includeYear: true, padding: 5 },
      salesReturn: { prefix: 'SR', includeYear: true, padding: 5 },
      creditNote: { prefix: 'CN', includeYear: true, padding: 5 },
      customerReceipt: { prefix: 'RCV', includeYear: true, padding: 5 },
      productionOrder: { prefix: 'PO', includeYear: false, padding: 6 },
    },
  },
  tax_currency: {
    defaultSalesTaxRate: 18,
    defaultPurchaseTaxRate: 18,
    taxRates: [
      { code: 'GST18', name: 'Sales Tax (GST) 18%', rate: 18, appliesTo: 'both' },
      { code: 'EXEMPT', name: 'Exempt / Zero-rated', rate: 0, appliesTo: 'both' },
    ],
    currencies: [],
  },
  payment_terms: {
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
  },
  print_templates: {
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
  },
  inventory_store: { allowNegativeStock: false, lowStockBufferPercent: 0 },
  edit_lock: { periodLockDate: null, adminEditWindowDays: 0 },
  security_session: { idleTimeoutMinutes: 0, warningSeconds: 60 },
};

const memo: Partial<{ [K in BusinessSettingKey]: BusinessSettingEnvelope<K> }> = {};

function merge<K extends BusinessSettingKey>(key: K, raw: any): BusinessSettingsMap[K] {
  const d = BUSINESS_SETTING_DEFAULTS[key] as any;
  if (!raw || typeof raw !== 'object') return d;
  if (key === 'document_numbering') return { rules: { ...d.rules, ...(raw.rules || {}) } } as any;
  if (key === 'print_templates') return { ...d, ...raw, footers: { ...d.footers, ...(raw.footers || {}) } } as any;
  return { ...d, ...raw };
}

function envelope<K extends BusinessSettingKey>(key: K, raw: any): BusinessSettingEnvelope<K> {
  return {
    value: merge(key, raw?.value),
    updatedAt: raw?.updatedAt ?? null,
    ...(raw?.preview ? { preview: raw.preview } : {}),
  };
}

export function getBusinessSettingEnvelope<K extends BusinessSettingKey>(key: K): BusinessSettingEnvelope<K> {
  const hit = memo[key] as BusinessSettingEnvelope<K> | undefined;
  if (hit) return hit;
  let raw: any = null;
  try {
    const s = typeof window !== 'undefined' ? window.localStorage.getItem(CACHE_PREFIX + key) : null;
    raw = s ? JSON.parse(s) : null;
  } catch {
    raw = null;
  }
  const env = envelope(key, raw);
  (memo as any)[key] = env;
  return env;
}

/** The current value of a setting (synchronous; never throws). */
export function getBusinessSetting<K extends BusinessSettingKey>(key: K): BusinessSettingsMap[K] {
  return getBusinessSettingEnvelope(key).value;
}

/** Stores a server response and notifies every open screen. */
export function applyBusinessSetting<K extends BusinessSettingKey>(key: K, raw: any): BusinessSettingEnvelope<K> {
  const env = envelope(key, raw);
  (memo as any)[key] = env;
  try {
    window.localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(env));
  } catch {
    /* storage unavailable: the in-memory copy still applies */
  }
  try {
    window.dispatchEvent(new CustomEvent(BUSINESS_SETTINGS_UPDATED_EVENT, { detail: { key } }));
  } catch {
    /* CustomEvent unavailable */
  }
  return env;
}

/** Fetches one setting from PostgreSQL. Throws on failure. */
export async function fetchBusinessSetting<K extends BusinessSettingKey>(key: K): Promise<BusinessSettingEnvelope<K>> {
  const res = await apiService.get<{ success: boolean; data: any }>(ENDPOINTS[key], undefined, { silent: true });
  return applyBusinessSetting(key, res?.data);
}

/** Saves one setting (Administrator only). Throws with the server's message on failure. */
export async function saveBusinessSetting<K extends BusinessSettingKey>(
  key: K,
  value: BusinessSettingsMap[K],
): Promise<BusinessSettingEnvelope<K>> {
  const res = await apiService.put<{ success: boolean; data: any }>(ENDPOINTS[key], value);
  return applyBusinessSetting(key, (res as any)?.data);
}

/** Best-effort background refresh of all four settings. */
export async function refreshBusinessSettings(): Promise<void> {
  await Promise.all(
    (Object.keys(ENDPOINTS) as BusinessSettingKey[]).map((k) => fetchBusinessSetting(k).catch(() => undefined)),
  );
}

/** React hook: the live value, re-rendering when it changes. */
export function useBusinessSetting<K extends BusinessSettingKey>(key: K): BusinessSettingsMap[K] {
  const [value, setValue] = useState<BusinessSettingsMap[K]>(() => getBusinessSetting(key));
  useEffect(() => {
    const onUpdate = (e: Event) => {
      const k = (e as CustomEvent)?.detail?.key;
      if (!k || k === key) setValue(getBusinessSetting(key));
    };
    window.addEventListener(BUSINESS_SETTINGS_UPDATED_EVENT, onUpdate);
    return () => window.removeEventListener(BUSINESS_SETTINGS_UPDATED_EVENT, onUpdate);
  }, [key]);
  return value;
}

// ── Helpers used by forms and print templates ─────────────────────────────

/** Payment term names for selects. `current` is kept when it is not in the list (older records). */
export function getPaymentTermNames(current?: string | null): string[] {
  const names = getBusinessSetting('payment_terms').terms.map((t) => t.name);
  const c = String(current ?? '').trim();
  if (c && !names.some((n) => n.toLowerCase() === c.toLowerCase())) names.push(c);
  return names;
}

export function getPaymentTermOptions(current?: string | null): Array<{ value: string; label: string }> {
  return getPaymentTermNames(current).map((n) => ({ value: n, label: n }));
}

export function getDefaultCustomerPaymentTerm(): string {
  return getBusinessSetting('payment_terms').defaultCustomerTerm;
}

export function getDefaultSupplierPaymentTerm(): string {
  return getBusinessSetting('payment_terms').defaultSupplierTerm;
}

/** Credit days of a payment term, matched by name (case-insensitive), or null when unknown. */
export function getPaymentTermDays(name?: string | null): number | null {
  const n = String(name ?? '').trim().toLowerCase();
  if (!n) return null;
  const hit = getBusinessSetting('payment_terms').terms.find((t) => t.name.toLowerCase() === n);
  return hit ? hit.days : null;
}

export function getDefaultSalesTaxRate(): number {
  return getBusinessSetting('tax_currency').defaultSalesTaxRate;
}

export function getDefaultPurchaseTaxRate(): number {
  return getBusinessSetting('tax_currency').defaultPurchaseTaxRate;
}

export function getPrintTemplateSettings(): PrintTemplateSettings {
  return getBusinessSetting('print_templates');
}

/** Footer text for a printed document ('' hides the footer). */
export function getPrintFooter(type: PrintFooterType): string {
  return getPrintTemplateSettings().footers[type] || '';
}

/** Example number for a rule, e.g. `SI-2026-00001`. */
export function exampleDocumentNumber(rule: DocumentNumberRule, year = new Date().getFullYear()): string {
  const stem = rule.includeYear ? `${rule.prefix}-${year}-` : `${rule.prefix}-`;
  return `${stem}${String(1).padStart(rule.padding, '0')}`;
}

export function getSecuritySessionSettings(): SecuritySessionSettings {
  return getBusinessSetting('security_session');
}
