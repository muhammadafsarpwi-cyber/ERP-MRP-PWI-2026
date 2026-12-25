import { ConflictException } from '@nestjs/common';
import { EntityManager, Repository } from 'typeorm';
import { PurchaseRequisition } from '../entities';

const MAX_ATTEMPTS = 10;

/** Requisition code without stray spaces: "PR-2026-0044 " and "PR-2026-0044" are the same number. */
export const normalizeRequisitionCode = (value?: string | null): string =>
  String(value ?? '').trim().replace(/\s+/g, ' ');

/** "PR-2026-" for a running number such as PR-2026-0044, otherwise null. */
export const requisitionCodeStem = (code: string): string | null =>
  /^(PR-\d{4}-)\d{1,6}$/i.exec(code)?.[1].toUpperCase() ?? null;

/** Next number after the highest PR-YYYY-NNNN in use. */
export async function nextRequisitionCode(manager: EntityManager, companyId: string, stem: string): Promise<string> {
  const [row] = await manager.query(
    `SELECT MAX(SUBSTRING(BTRIM(requisition_code) FROM $3::int)::int) AS last
       FROM purchase_requisitions
      WHERE company_id = $1 AND UPPER(BTRIM(requisition_code)) ~ ('^' || $2 || '[0-9]{1,6}$')`,
    [companyId, stem, stem.length + 1],
  );
  return `${stem}${String((Number(row?.last) || 0) + 1).padStart(4, '0')}`;
}

const isCodeConflict = (error: any): boolean => {
  const cause = error?.driverError ?? error;
  return cause?.code === '23505' && `${cause.constraint ?? ''} ${cause.detail ?? ''}`.includes('requisition_code');
};

/**
 * Inserts a new requisition. The unique index decides who gets a number: when
 * another user took it first, the next free one is used and the insert is tried
 * again. Call it outside a transaction, because a failed insert would abort it.
 */
export async function insertRequisition(
  repo: Repository<PurchaseRequisition>,
  requisition: PurchaseRequisition,
  nextCode: () => Promise<string>,
): Promise<PurchaseRequisition> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await repo.save(requisition);
    } catch (error) {
      if (!isCodeConflict(error)) throw error;
      requisition.requisitionCode = await nextCode();
    }
  }
  throw new ConflictException('A free requisition number could not be assigned. Save the requisition again.');
}
