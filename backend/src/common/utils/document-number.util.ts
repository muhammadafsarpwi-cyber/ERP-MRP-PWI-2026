/**
 * Settings → Document Numbering.
 *
 * Each document type has a rule (prefix, whether the year is included, digit
 * padding) stored per company in `system_settings` under the key
 * `document_numbering`. The defaults below are exactly the formats the ERP has
 * always used, so nothing changes until an Administrator edits a rule.
 *
 * Generators keep their own "highest existing number" query; they only ask this
 * module for the stem (`SI-2026-`), the SQL pattern that extracts the running
 * number, and the final formatting.
 */

export const DOCUMENT_NUMBERING_SETTING_KEY = 'document_numbering';

export interface DocumentNumberRule {
  prefix: string;
  includeYear: boolean;
  padding: number;
}

export interface DocumentNumberType extends DocumentNumberRule {
  label: string;
  module: string;
}

export const DOCUMENT_NUMBER_TYPES = {
  salesQuotation: { label: 'Sales Quotation', module: 'Sales', prefix: 'QT', includeYear: true, padding: 5 },
  salesDelivery: { label: 'Delivery Note', module: 'Sales', prefix: 'DN', includeYear: true, padding: 5 },
  salesInvoice: { label: 'Sales Tax Invoice', module: 'Sales', prefix: 'SI', includeYear: true, padding: 5 },
  salesReturn: { label: 'Sales Return', module: 'Sales', prefix: 'SR', includeYear: true, padding: 5 },
  creditNote: { label: 'Credit Note', module: 'Sales', prefix: 'CN', includeYear: true, padding: 5 },
  customerReceipt: { label: 'Customer Receipt', module: 'Finance', prefix: 'RCV', includeYear: true, padding: 5 },
  productionOrder: { label: 'Production Order', module: 'Production', prefix: 'PO', includeYear: false, padding: 6 },
} as const satisfies Record<string, DocumentNumberType>;

export type DocumentNumberTypeKey = keyof typeof DOCUMENT_NUMBER_TYPES;

export const DOCUMENT_NUMBER_TYPE_KEYS = Object.keys(DOCUMENT_NUMBER_TYPES) as DocumentNumberTypeKey[];

export const DOCUMENT_PREFIX_PATTERN = /^[A-Z][A-Z0-9]{0,9}$/;
export const DOCUMENT_PADDING_MIN = 3;
export const DOCUMENT_PADDING_MAX = 8;

export function defaultDocumentNumberRule(type: DocumentNumberTypeKey): DocumentNumberRule {
  const d = DOCUMENT_NUMBER_TYPES[type];
  return { prefix: d.prefix, includeYear: d.includeYear, padding: d.padding };
}

/** A stored rule merged over the default; anything malformed falls back to the default. */
export function coerceDocumentNumberRule(type: DocumentNumberTypeKey, raw: any): DocumentNumberRule {
  const d = defaultDocumentNumberRule(type);
  if (!raw || typeof raw !== 'object') return d;
  const prefix = typeof raw.prefix === 'string' && DOCUMENT_PREFIX_PATTERN.test(raw.prefix) ? raw.prefix : d.prefix;
  const includeYear = typeof raw.includeYear === 'boolean' ? raw.includeYear : d.includeYear;
  const padding =
    Number.isInteger(raw.padding) && raw.padding >= DOCUMENT_PADDING_MIN && raw.padding <= DOCUMENT_PADDING_MAX
      ? raw.padding
      : d.padding;
  return { prefix, includeYear, padding };
}

/** `SI-2026-` or, without the year, `PO-`. */
export function documentNumberStem(rule: DocumentNumberRule, year: number = new Date().getFullYear()): string {
  return rule.includeYear ? `${rule.prefix}-${year}-` : `${rule.prefix}-`;
}

/** POSIX pattern for `SUBSTRING(col FROM pattern)` that returns the running number of a stem. */
export function documentNumberSqlPattern(stem: string): string {
  return `^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([0-9]+)$`;
}

export function formatDocumentNumber(stem: string, sequence: number, rule: DocumentNumberRule): string {
  return `${stem}${String(sequence).padStart(rule.padding, '0')}`;
}

/** Highest running number among `codes` that use this stem (in-memory variant). */
export function maxSequenceForStem(stem: string, codes: Array<string | null | undefined>): number {
  let max = 0;
  for (const code of codes) {
    if (!code || !code.startsWith(stem)) continue;
    const tail = code.slice(stem.length);
    if (/^\d+$/.test(tail)) max = Math.max(max, Number(tail));
  }
  return max;
}

interface Queryable {
  query?: (sql: string, params?: unknown[]) => Promise<any>;
}

/**
 * The company's rule for a document type. Never throws: when the setting is
 * missing or unreadable the historical default is returned.
 */
export async function loadDocumentNumberRule(
  db: Queryable | null | undefined,
  companyId: string | null | undefined,
  type: DocumentNumberTypeKey,
): Promise<DocumentNumberRule> {
  if (!db || typeof db.query !== 'function') return defaultDocumentNumberRule(type);
  try {
    const rows = await db.query(
      `SELECT value FROM system_settings
        WHERE setting_key = $1 AND ($2::uuid IS NULL OR company_id = $2::uuid)
        ORDER BY updated_at DESC LIMIT 1`,
      [DOCUMENT_NUMBERING_SETTING_KEY, companyId || null],
    );
    const value = Array.isArray(rows) ? rows[0]?.value : null;
    return coerceDocumentNumberRule(type, value?.rules?.[type]);
  } catch {
    return defaultDocumentNumberRule(type);
  }
}
