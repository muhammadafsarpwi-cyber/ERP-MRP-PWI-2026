import { EntityManager } from 'typeorm';
import { AdminAuditActor } from './admin-override.util';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ActivityLogEntry {
  actor?: AdminAuditActor | null;
  /** Fallback actor id when no request is available (e.g. service-to-service calls). */
  actorId?: string | null;
  action: string;
  targetType: string;
  targetId: string;
  targetName?: string | null;
  details: string;
}

/**
 * Writes an `activity_logs` row with the caller's manager. Pass the
 * transaction's manager so the audit row commits or rolls back together with
 * the business change. Unlike the best-effort admin-override audit, a failure
 * here is NOT swallowed: an action that cannot be audited must not commit.
 *
 * No-op only when no query-capable manager is supplied (isolated unit tests).
 */
export async function recordActivityLog(manager: EntityManager | undefined | null, entry: ActivityLogEntry): Promise<void> {
  if (!manager || typeof (manager as any).query !== 'function') return;
  const rawId = entry.actor?.userId ?? entry.actorId ?? null;
  const actorId = rawId && UUID_RE.test(String(rawId)) ? String(rawId) : null;
  const ip = entry.actor?.ipAddress ? String(entry.actor.ipAddress).split(',')[0].trim().slice(0, 45) : null;
  await manager.query(
    `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      actorId,
      entry.actor?.email || null,
      entry.action,
      entry.targetType,
      String(entry.targetId),
      entry.targetName || null,
      entry.details,
      ip,
      entry.actor?.userAgent || null,
    ],
  );
}

/** Builds the audit actor (ERP user, e-mail, IP, user agent) from an HTTP request. */
export function auditActorFromRequest(req: any): AdminAuditActor {
  const forwarded = req?.headers?.['x-forwarded-for'];
  return {
    userId: req?.erpUser?.id ?? null,
    email: req?.erpUser?.email ?? req?.user?.email ?? null,
    ipAddress: (Array.isArray(forwarded) ? forwarded[0] : forwarded) || req?.ip || null,
    userAgent: req?.headers?.['user-agent'] ?? null,
  };
}
