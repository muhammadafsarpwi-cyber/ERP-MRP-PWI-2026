import { EntityManager } from 'typeorm';

export interface AdminAuditActor {
  userId?: string | null;
  email?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

// Role names / codes that unlock Admin Override Edit. Names are matched
// exactly (case-insensitive) so a role such as "Admin & Security" does NOT
// inherit override rights just because its name contains "admin".
const ADMIN_ROLE_NAMES = new Set([
  'administrator',
  'super administrator',
  'system administrator',
  'super admin',
  'superadmin',
  'admin',
]);
const ADMIN_ROLE_CODES = new Set(['ADMIN', 'SUPER_ADMIN', 'SYSTEM_ADMIN', 'ADMINISTRATOR']);

export function isAdminRoleIdentifier(nameOrCode: unknown): boolean {
  const raw = String(nameOrCode ?? '').trim();
  if (!raw) return false;
  return ADMIN_ROLE_NAMES.has(raw.toLowerCase()) || ADMIN_ROLE_CODES.has(raw.toUpperCase());
}

/**
 * Checks whether the current HTTP request belongs to an Administrator role.
 * Checks fast-path request user metadata first, then verifies against DB user_roles/roles.
 */
export async function isAdministratorRequest(req: any, manager?: EntityManager): Promise<boolean> {
  if (!req) return false;

  const directRoles: string[] = [];
  const collectRoles = (r: any) => {
    if (!r) return;
    if (typeof r === 'string') {
      directRoles.push(r);
    } else if (Array.isArray(r)) {
      r.forEach(collectRoles);
    } else if (typeof r === 'object') {
      // Skip user_roles links that were deactivated.
      if (r.isActive === false || (r.status && String(r.status).toUpperCase() !== 'ACTIVE')) return;
      for (const src of [r, r.role]) {
        if (!src) continue;
        if (src.name) directRoles.push(String(src.name));
        if (src.code) directRoles.push(String(src.code));
        if (src.roleCode) directRoles.push(String(src.roleCode));
        if (src.role_code) directRoles.push(String(src.role_code));
      }
    }
  };

  collectRoles(req.erpUser?.role);
  collectRoles(req.erpUser?.roles);
  collectRoles(req.erpUser?.userRoles);
  collectRoles(req.user?.role);
  collectRoles(req.user?.roles);

  if (directRoles.some(isAdminRoleIdentifier)) {
    return true;
  }

  const erpUserId = req.erpUser?.id;
  const authUserId = req.user?.id;
  if (!manager || (!erpUserId && !authUserId)) return false;

  try {
    const rows = await manager.query(
      `SELECT r.name, r.role_code
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       JOIN erp_users u ON u.id = ur.user_id
       WHERE (u.id::text = $1 OR u.auth_user_id::text = $2)
         AND u.status = 'ACTIVE'
         AND COALESCE(ur.status, 'ACTIVE') = 'ACTIVE'
       LIMIT 20`,
      [String(erpUserId || ''), String(authUserId || '')],
    );
    return (rows || []).some(
      (row: any) => isAdminRoleIdentifier(row.name) || isAdminRoleIdentifier(row.role_code),
    );
  } catch {
    return false;
  }
}

// Super Administrator only (a plain "Admin" / "Administrator" does NOT qualify).
// Used for emergency overrides that bypass a hard business control.
const SUPER_ADMIN_ROLE_NAMES = new Set(['super administrator', 'super admin', 'superadmin']);
const SUPER_ADMIN_ROLE_CODES = new Set(['SUPER_ADMIN', 'SUPERADMIN']);

export function isSuperAdminRoleIdentifier(nameOrCode: unknown): boolean {
  const raw = String(nameOrCode ?? '').trim();
  if (!raw) return false;
  return SUPER_ADMIN_ROLE_NAMES.has(raw.toLowerCase()) || SUPER_ADMIN_ROLE_CODES.has(raw.toUpperCase());
}

/**
 * True only when the request belongs to a Super Administrator: request user
 * metadata first, then the active user_roles / roles rows (same sources as
 * `isAdministratorRequest`).
 */
export async function isSuperAdministratorRequest(req: any, manager?: EntityManager): Promise<boolean> {
  if (!req) return false;
  const names: string[] = [];
  const collect = (r: any) => {
    if (!r) return;
    if (typeof r === 'string') names.push(r);
    else if (Array.isArray(r)) r.forEach(collect);
    else if (typeof r === 'object') {
      if (r.isActive === false || (r.status && String(r.status).toUpperCase() !== 'ACTIVE')) return;
      for (const src of [r, r.role]) {
        if (!src) continue;
        if (src.name) names.push(String(src.name));
        if (src.code) names.push(String(src.code));
        if (src.roleCode) names.push(String(src.roleCode));
        if (src.role_code) names.push(String(src.role_code));
      }
    }
  };
  collect(req.erpUser?.role);
  collect(req.erpUser?.roles);
  collect(req.erpUser?.userRoles);
  collect(req.user?.role);
  collect(req.user?.roles);
  if (names.some(isSuperAdminRoleIdentifier)) return true;

  const erpUserId = req.erpUser?.id;
  const authUserId = req.user?.id;
  if (!manager || typeof manager.query !== 'function' || (!erpUserId && !authUserId)) return false;
  try {
    const rows = await manager.query(
      `SELECT r.name, r.role_code
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       JOIN erp_users u ON u.id = ur.user_id
       WHERE (u.id::text = $1 OR u.auth_user_id::text = $2)
         AND u.status = 'ACTIVE'
         AND COALESCE(ur.status, 'ACTIVE') = 'ACTIVE'
       LIMIT 20`,
      [String(erpUserId || ''), String(authUserId || '')],
    );
    return (rows || []).some(
      (row: any) => isSuperAdminRoleIdentifier(row.name) || isSuperAdminRoleIdentifier(row.role_code),
    );
  } catch {
    return false;
  }
}

export function extractAuditActor(req: any): AdminAuditActor {
  return {
    userId: req?.erpUser?.id || req?.user?.id || null,
    email: req?.erpUser?.email || req?.user?.email || null,
    ipAddress: req?.ip || req?.headers?.['x-forwarded-for'] || null,
    userAgent: req?.headers?.['user-agent'] || null,
  };
}

/**
 * Persists an ADMIN_OVERRIDE_EDIT audit entry to `activity_logs`.
 * Safe no-op in isolated unit tests where `manager.query` is mocked or absent.
 */
export async function recordAdminOverrideAudit(
  manager: EntityManager | undefined,
  params: {
    actor?: AdminAuditActor;
    action?: string;
    targetType:
      | 'SALES_QUOTATION'
      | 'SALES_ORDER'
      | 'SALES_DELIVERY'
      | 'SALES_INVOICE'
      | 'CUSTOMER_RECEIPT'
      | 'SALES_RETURN'
      | 'DISPATCH_PACKAGE'
      | 'PURCHASE_ORDER'
      | 'GOODS_RECEIPT'
      | 'PURCHASE_INVOICE'
      | 'PURCHASE_REQUISITION'
      | 'RFQ'
      | 'QUOTATION'
      | 'PURCHASE_RETURN'
      | 'RAW_MATERIAL_RECEIPT'
      | 'SUPPLIER';
    targetId: string;
    targetName: string;
    previousStatus: string;
    details: string;
  },
): Promise<void> {
  if (!manager || typeof manager.query !== 'function') return;
  try {
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const safeActorId =
      params.actor?.userId && uuidRe.test(String(params.actor.userId)) ? String(params.actor.userId) : null;
    await manager.query(
      `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        safeActorId,
        params.actor?.email || null,
        params.action || 'ADMIN_OVERRIDE_EDIT',
        params.targetType,
        params.targetId,
        params.targetName,
        `[Status: ${params.previousStatus}] ${params.details}`,
        params.actor?.ipAddress ? String(params.actor.ipAddress).slice(0, 45) : null,
        params.actor?.userAgent || null,
      ],
    );
  } catch (err) {
    // Non-blocking outside a transaction. Inside one, a failed INSERT has
    // already aborted the transaction (COMMIT would silently roll back), so the
    // error must surface and the whole action must fail with its audit entry.
    if ((manager as any)?.queryRunner?.isTransactionActive) throw err;
  }
}

/**
 * Human-readable "before -> after" summary of document lines for the
 * ADMIN_OVERRIDE_EDIT activity log entry, e.g.
 * "Lines changed: SPI-FG-SPK-005 x200 -> SPI-FG-SPK-007 x200".
 * Returns '' when nothing changed. Never throws.
 */
export async function describeLineChanges(
  manager: EntityManager | undefined,
  before: Array<{ itemId?: string | null; quantity?: any }>,
  after: Array<{ itemId?: string | null; quantity?: any }>,
): Promise<string> {
  try {
    const key = (rows: Array<{ itemId?: string | null; quantity?: any }>) => {
      const m = new Map<string, number>();
      for (const r of rows) {
        if (!r?.itemId) continue;
        m.set(String(r.itemId), (m.get(String(r.itemId)) || 0) + Number(r.quantity || 0));
      }
      return m;
    };
    const b = key(before);
    const a = key(after);
    const ids = new Set<string>([...b.keys(), ...a.keys()]);
    const changed = [...ids].filter((id) => Math.abs((b.get(id) || 0) - (a.get(id) || 0)) > 0.0001);
    if (changed.length === 0) return '';

    const codes = new Map<string, string>();
    if (manager && typeof manager.query === 'function') {
      const rows = await manager
        .query(`SELECT id, item_code FROM items WHERE id = ANY($1::uuid[])`, [changed])
        .catch(() => []);
      for (const r of rows || []) codes.set(String(r.id), String(r.item_code || r.id));
    }
    const label = (id: string) => codes.get(id) || id.slice(0, 8);
    const fmt = (n: number) => String(Math.round(n * 10000) / 10000);
    const parts = changed.map((id) => {
      const from = b.get(id) || 0;
      const to = a.get(id) || 0;
      if (from === 0) return `added ${label(id)} x${fmt(to)}`;
      if (to === 0) return `removed ${label(id)} x${fmt(from)}`;
      return `${label(id)} ${fmt(from)} -> ${fmt(to)}`;
    });
    return `Lines changed: ${parts.join('; ')}`;
  } catch {
    return '';
  }
}
