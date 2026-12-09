/**
 * Finance audit M7 — role / permission cleanup (declarative, idempotent).
 *
 * GRANTS make the Finance role a working finance desk. Voucher create and
 * post stay two separate permissions: the self-posting guard (aa2b778)
 * then forces a second Finance user to post what the first one prepared.
 * Reverse / delete remain Administrator-only.
 *
 * REVOKES remove finance rights that leak ledger data (including posted
 * payroll totals) to operational departments. Revocation follows the
 * permission matrix convention: the role_permissions row is set INACTIVE,
 * never deleted, so history and the matrix UI stay consistent.
 *
 * Administrator / Super Administrator are never touched.
 */
export const FINANCE_ROLE_PERMISSION_SYNC: {
  grant: Record<string, string[]>;
  revoke: Record<string, string[]>;
} = {
  grant: {
    FINANCE: [
      'finance.account.view',
      'finance.journal.view',
      'finance.journal.create',
      'finance.journal.post',
      'finance.journal.print',
      'finance.report.trial_balance',
      'finance.report.general_ledger',
      'finance.report.pl',
      'finance.report.balance_sheet',
      'finance.report.ar',
      'finance.report.ap',
      'finance.report.cash_bank_book',
    ],
  },
  revoke: {
    PRODUCTION: ['finance.journal.create', 'finance.account.create', 'finance.account.update', 'finance.journal.view'],
    HR: ['finance.journal.view', 'finance.report.ap'],
    QUALITY_CONTROL: ['finance.journal.view', 'finance.report.ap'],
    SALES: ['finance.journal.view', 'finance.report.ap'],
    PROCUREMENT: ['finance.journal.view'],
  },
};

const PROTECTED_ROLES = ['ADMIN', 'SUPER_ADMIN'];

export interface RolePermissionChange {
  role: string;
  permission: string;
  change: 'ADDED' | 'REACTIVATED' | 'REMOVED' | 'UNCHANGED';
  before: 'ACTIVE' | 'INACTIVE' | 'NONE';
  after: 'ACTIVE' | 'INACTIVE' | 'NONE';
}

type QueryRunnerLike = { query: (sql: string, params?: unknown[]) => Promise<any> };

/**
 * Applies FINANCE_ROLE_PERMISSION_SYNC through `runner` (run it inside a
 * transaction). Fails fast when a role or permission code is unknown, so
 * a typo can never half-apply. Returns one row per (role, permission).
 */
export async function syncFinanceRolePermissions(
  runner: QueryRunnerLike,
  actorId: string | null = null,
): Promise<RolePermissionChange[]> {
  const spec = FINANCE_ROLE_PERMISSION_SYNC;
  const roleCodes = [...new Set([...Object.keys(spec.grant), ...Object.keys(spec.revoke)])];
  if (roleCodes.some((r) => PROTECTED_ROLES.includes(r))) {
    throw new Error('Administrator roles are never changed by this sync');
  }
  const permCodes = [...new Set([...Object.values(spec.grant), ...Object.values(spec.revoke)].flat())];

  const roles: Array<{ id: string; role_code: string }> = await runner.query(
    `SELECT id, role_code FROM public.roles WHERE role_code = ANY($1::text[])`,
    [roleCodes],
  );
  const perms: Array<{ id: string; permission_code: string }> = await runner.query(
    `SELECT id, permission_code FROM public.permissions WHERE permission_code = ANY($1::text[]) AND status = 'ACTIVE'`,
    [permCodes],
  );
  const roleId = new Map(roles.map((r) => [r.role_code, r.id]));
  const permId = new Map(perms.map((p) => [p.permission_code, p.id]));
  const missingRoles = roleCodes.filter((r) => !roleId.has(r));
  const missingPerms = permCodes.filter((p) => !permId.has(p));
  if (missingRoles.length || missingPerms.length) {
    throw new Error(`Unknown roles [${missingRoles.join(', ')}] or permissions [${missingPerms.join(', ')}]`);
  }

  const current = async (rid: string, pid: string): Promise<'ACTIVE' | 'INACTIVE' | 'NONE'> => {
    const rows = await runner.query(
      `SELECT status FROM public.role_permissions WHERE role_id = $1 AND permission_id = $2 ORDER BY (status = 'ACTIVE') DESC LIMIT 1`,
      [rid, pid],
    );
    if (!rows.length) return 'NONE';
    return rows[0].status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE';
  };

  const out: RolePermissionChange[] = [];
  for (const [role, codes] of Object.entries(spec.grant)) {
    for (const code of codes) {
      const rid = roleId.get(role)!;
      const pid = permId.get(code)!;
      const before = await current(rid, pid);
      if (before === 'NONE') {
        await runner.query(
          `INSERT INTO public.role_permissions (role_id, permission_id, status, is_active, created_by, updated_by)
           VALUES ($1, $2, 'ACTIVE', true, $3, $3)`,
          [rid, pid, actorId],
        );
      } else if (before === 'INACTIVE') {
        await runner.query(
          `UPDATE public.role_permissions SET status = 'ACTIVE', is_active = true, updated_by = $3, updated_at = now()
            WHERE role_id = $1 AND permission_id = $2`,
          [rid, pid, actorId],
        );
      }
      out.push({
        role,
        permission: code,
        change: before === 'NONE' ? 'ADDED' : before === 'INACTIVE' ? 'REACTIVATED' : 'UNCHANGED',
        before,
        after: 'ACTIVE',
      });
    }
  }
  for (const [role, codes] of Object.entries(spec.revoke)) {
    for (const code of codes) {
      const rid = roleId.get(role)!;
      const pid = permId.get(code)!;
      const before = await current(rid, pid);
      if (before === 'ACTIVE') {
        await runner.query(
          `UPDATE public.role_permissions SET status = 'INACTIVE', updated_by = $3, updated_at = now()
            WHERE role_id = $1 AND permission_id = $2 AND status = 'ACTIVE'`,
          [rid, pid, actorId],
        );
      }
      out.push({
        role,
        permission: code,
        change: before === 'ACTIVE' ? 'REMOVED' : 'UNCHANGED',
        before,
        after: before === 'NONE' ? 'NONE' : 'INACTIVE',
      });
    }
  }
  return out;
}
