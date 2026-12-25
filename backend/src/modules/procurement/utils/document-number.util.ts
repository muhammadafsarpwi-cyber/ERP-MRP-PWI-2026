import { ConflictException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { PoNumberQueryable, divisionPoPrefix, normalizePoNumber, resolvePoDivisionId } from './po-number.util';

/**
 * Numbers of the seven procurement documents: <PREFIX>-<DIV>-YYYYMMDD-NNNN, or
 * <PREFIX>-YYYYMMDD-NNNN without a division. NNNN never restarts with the date.
 * It continues from the highest number in the company. Purchase orders continue
 * per division.
 */
const DOCUMENTS = {
  PR: { table: 'purchase_requisitions', column: 'requisition_code', older: [] },
  RFQ: { table: 'request_for_quotations', column: 'rfq_code', older: [] },
  QT: { table: 'quotations', column: 'quotation_code', older: ['PQ'] },
  PO: { table: 'purchase_orders', column: 'po_code', older: [] },
  GRN: { table: 'goods_receipts', column: 'receipt_code', older: ['CGR'] },
  PRET: { table: 'purchase_returns', column: 'return_code', older: ['PRT', 'PRN'] },
  INV: { table: 'purchase_invoices', column: 'invoice_code', older: ['PINV'] },
} as const;

export type DocumentType = keyof typeof DOCUMENTS;
export const DOCUMENT_TYPES = Object.keys(DOCUMENTS) as DocumentType[];

export interface DocumentNumberInput {
  type: DocumentType;
  companyId: string;
  divisionId?: string | null;
  /** Gives the division when `divisionId` is empty. */
  warehouseId?: string | null;
  /** Document date, YYYY-MM-DD. Defaults to today in Pakistan. */
  date?: string | null;
}

const MAX_ATTEMPTS = 5;

/** YYYYMMDD of a document date, or of today in Pakistan. */
function dateStamp(date?: string | null): string {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(String(date ?? ''))?.[0]
    ?? new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
  return day.replace(/-/g, '');
}

/** Running numbers of a type, both YYYYMMDD and the older YYYY ones. `division` narrows purchase orders. */
function numberPattern(type: DocumentType, division?: string): string {
  const prefixes = [type, ...DOCUMENTS[type].older].join('|');
  const div = division === undefined ? '([A-Z][A-Z0-9]{0,5}-)?' : division ? `${division}-` : '';
  return `^(${prefixes})-${div}([0-9]{4}|[0-9]{8})-[0-9]{4,6}$`;
}

const divisionOf = (code: string) => /^[A-Z]+-([A-Z][A-Z0-9]{0,5})-\d/.exec(code)?.[1] ?? '';
const sequenceOf = (code: string) => Number(/(\d+)$/.exec(code)?.[1]);

/** Highest running number, and whether `code` or its running number is already in use. */
async function readUsage(db: PoNumberQueryable, type: DocumentType, companyId: string, division: string, code = '') {
  const { table, column } = DOCUMENTS[type];
  const pattern = numberPattern(type, type === 'PO' ? division : undefined);
  const [row] = await db.query(
    `SELECT COALESCE(MAX(seq), 0)::int AS last,
            COALESCE(BOOL_OR(code = $3), false) AS "codeUsed",
            COALESCE(BOOL_OR(seq = $4::int), false) AS "sequenceUsed"
       FROM (SELECT code, CASE WHEN code ~ $2 THEN SUBSTRING(code FROM '([0-9]+)$')::int END AS seq
               FROM (SELECT UPPER(BTRIM(${column})) AS code FROM ${table} WHERE company_id = $1) codes) numbers`,
    [companyId, pattern, code, new RegExp(pattern).test(code) ? sequenceOf(code) : -1],
  );
  return { last: Number(row?.last) || 0, codeUsed: !!row?.codeUsed, sequenceUsed: !!row?.sequenceUsed };
}

async function divisionPrefix(db: PoNumberQueryable, input: DocumentNumberInput): Promise<string> {
  const divisionId = await resolvePoDivisionId(db, input);
  if (!divisionId) return '';
  const [row] = await db.query('SELECT name, division_code FROM divisions WHERE id = $1 LIMIT 1', [divisionId]);
  return row ? divisionPoPrefix(row.name, row.division_code) : '';
}

const stemOf = (type: DocumentType, division: string, date?: string | null) =>
  [type, division, dateStamp(date)].filter(Boolean).join('-');
const withSequence = (stem: string, sequence: number) => `${stem}-${String(sequence).padStart(4, '0')}`;

/** Next free number, for display in a form. It is not reserved. */
export async function previewDocumentNumber(db: PoNumberQueryable, input: DocumentNumberInput): Promise<string> {
  const division = await divisionPrefix(db, input);
  const { last } = await readUsage(db, input.type, input.companyId, division);
  return withSequence(stemOf(input.type, division, input.date), last + 1);
}

/**
 * The number a new document is saved under. Call it inside the transaction that
 * inserts the document: the lock is held until commit, so two users can never
 * get the same running number, not even in different divisions.
 *
 * A running number from the form that is already in use, or that restarts at 0001,
 * moves on to the next one.
 * Any other code in use is refused.
 */
export async function assignDocumentNumber(
  manager: EntityManager,
  input: DocumentNumberInput,
  entered?: string | null,
): Promise<string> {
  await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`document-number:${input.type}:${input.companyId}`]);
  const typed = normalizePoNumber(entered);
  if (!typed) return previewDocumentNumber(manager, input);

  const code = typed.toUpperCase();
  const running = new RegExp(numberPattern(input.type)).test(code);
  const division = divisionOf(code);
  const usage = await readUsage(manager, input.type, input.companyId, division, code);
  // A form shows 0001 when it could not load the next number. The sequence never restarts.
  if (running && sequenceOf(code) === 1 && usage.last > 0) return previewDocumentNumber(manager, input);
  if (!usage.codeUsed && !(running && usage.sequenceUsed)) return typed;
  if (!running) throw new ConflictException(`Number '${typed}' is already in use. Enter a different number.`);
  // Keep the division and date shown in the form. Older YYYY numbers continue in the current format.
  const stem = /^(.+-\d{8})-\d+$/.exec(code)?.[1];
  return stem ? withSequence(stem, usage.last + 1) : previewDocumentNumber(manager, input);
}

const isNumberConflict = (error: any, type: DocumentType): boolean => {
  const cause = error?.driverError ?? error;
  return cause?.code === '23505' && `${cause.constraint ?? ''} ${cause.detail ?? ''}`.includes(DOCUMENTS[type].column);
};

/** Assigns the number and runs `save` in one transaction. Starts again if another writer took the number first. */
export async function saveNumbered<T>(
  manager: EntityManager,
  input: DocumentNumberInput,
  entered: string | null | undefined,
  save: (manager: EntityManager, code: string) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await manager.transaction(async (tx) => save(tx, await assignDocumentNumber(tx, input, entered)));
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !isNumberConflict(error, input.type)) throw error;
    }
  }
}
