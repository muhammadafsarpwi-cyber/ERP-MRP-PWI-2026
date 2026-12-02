import { ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  AdminAuditActor,
  extractAuditActor,
  isAdministratorRequest,
  isSuperAdministratorRequest,
  recordAdminOverrideAudit,
} from '../../../common/utils/admin-override.util';

/**
 * Who is acting on a procurement document. Built ONLY from the authenticated
 * request (never from client flags): Administrator / Super Administrator roles
 * unlock audited overrides of the normal status rules.
 */
export interface ProcurementActorContext {
  userId?: string | null;
  /** Administrator or Super Administrator. */
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
  actor?: AdminAuditActor;
}

export type ProcurementTargetType =
  | 'PURCHASE_REQUISITION'
  | 'RFQ'
  | 'QUOTATION'
  | 'PURCHASE_ORDER'
  | 'GOODS_RECEIPT'
  | 'PURCHASE_RETURN'
  | 'PURCHASE_INVOICE'
  | 'RAW_MATERIAL_RECEIPT'
  | 'SUPPLIER';

export async function buildActorContext(req: any, manager?: EntityManager): Promise<ProcurementActorContext> {
  const [isAdmin, isSuperAdmin] = await Promise.all([
    isAdministratorRequest(req, manager),
    isSuperAdministratorRequest(req, manager),
  ]);
  return {
    userId: req?.erpUser?.id || null,
    isAdmin: isAdmin || isSuperAdmin,
    isSuperAdmin,
    actor: extractAuditActor(req),
  };
}

/** Throw unless the caller is an Administrator / Super Administrator. */
export function assertAdmin(ctx: ProcurementActorContext | undefined, message: string): void {
  if (!ctx?.isAdmin) throw new ForbiddenException(message);
}

/** Write an ADMIN_OVERRIDE_* entry to activity_logs (inside the caller's transaction when given). */
export async function auditAdminOverride(
  manager: EntityManager | undefined,
  ctx: ProcurementActorContext | undefined,
  entry: {
    action: string;
    targetType: ProcurementTargetType;
    targetId: string;
    targetName: string;
    previousStatus: string;
    details: string;
  },
): Promise<void> {
  await recordAdminOverrideAudit(manager, {
    actor: ctx?.actor || { userId: ctx?.userId || null },
    action: entry.action,
    targetType: entry.targetType as any,
    targetId: entry.targetId,
    targetName: entry.targetName,
    previousStatus: entry.previousStatus,
    details: entry.details,
  });
}
