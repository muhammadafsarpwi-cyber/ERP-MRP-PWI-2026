/**
 * Store role: goods-receipt rights (idempotent).
 *
 * Store users create, edit (draft), receive, inspect and post goods receipts.
 * Create / edit / receive are gated by `store.receive.create`; posting to stock
 * needs `store.receive.post`.
 *
 * `*.update` and `*.delete` are deliberately NOT granted: those codes also gate
 * cancel / reopen / delete, which stay with Administrators.
 */
export const STORE_RECEIPT_GRANTS = [
  'store.receive.view',
  'store.receive.create',
  'store.receive.post',
] as const;

type QueryRunnerLike = { query: (sql: string, params?: unknown[]) => Promise<any> };

/** Run inside a transaction. Returns the permission codes that were added or reactivated. */
export async function syncStoreReceiptPermissions(
  runner: QueryRunnerLike,
  actorId: string | null = null,
): Promise<string[]> {
  const targets: Array<{ role_id: string; permission_id: string; permission_code: string }> = await runner.query(
    `SELECT r.id AS role_id, p.id AS permission_id, p.permission_code
       FROM public.roles r
       JOIN public.permissions p ON p.permission_code = ANY($1::text[]) AND p.status = 'ACTIVE'
      WHERE r.role_code = 'STORE'`,
    [[...STORE_RECEIPT_GRANTS]],
  );
  if (targets.length !== STORE_RECEIPT_GRANTS.length) {
    throw new Error('STORE role or a store.receive.* permission is missing');
  }

  const changed: string[] = [];
  for (const t of targets) {
    const existing: Array<{ status: string }> = await runner.query(
      `SELECT status FROM public.role_permissions WHERE role_id = $1 AND permission_id = $2`,
      [t.role_id, t.permission_id],
    );
    if (existing.some((row) => row.status === 'ACTIVE')) continue;
    if (existing.length) {
      await runner.query(
        `UPDATE public.role_permissions SET status = 'ACTIVE', is_active = true, updated_by = $3, updated_at = now()
          WHERE role_id = $1 AND permission_id = $2`,
        [t.role_id, t.permission_id, actorId],
      );
    } else {
      await runner.query(
        `INSERT INTO public.role_permissions (role_id, permission_id, status, is_active, created_by, updated_by)
         VALUES ($1, $2, 'ACTIVE', true, $3, $3)`,
        [t.role_id, t.permission_id, actorId],
      );
    }
    changed.push(t.permission_code);
  }
  return changed;
}
