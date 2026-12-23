import type { UserData } from '../../store/userStore';

// Exact matches, the same list as the backend's admin-override.util.ts, so a
// role such as "Admin & Security" is not treated as an Administrator.
const ADMIN_NAMES = new Set([
  'administrator', 'super administrator', 'system administrator', 'super admin', 'superadmin', 'admin',
]);
const ADMIN_CODES = new Set(['ADMIN', 'SUPER_ADMIN', 'SYSTEM_ADMIN', 'ADMINISTRATOR']);

/**
 * True for an Administrator or Super Administrator by role. Unlike
 * `usePermission().isAdmin`, holding an admin permission is not enough.
 */
export function hasAdminRole(user: Pick<UserData, 'userRoles'> | Record<string, any> | null | undefined): boolean {
  const links = user?.userRoles;
  if (!Array.isArray(links)) return false;
  return links.some((link: any) => {
    if (!link?.role || link.isActive === false || (link.status && link.status !== 'ACTIVE')) return false;
    if (link.role.isActive === false || (link.role.status && link.role.status !== 'ACTIVE')) return false;
    return (
      ADMIN_NAMES.has(String(link.role.name ?? '').trim().toLowerCase()) ||
      ADMIN_CODES.has(String(link.role.roleCode ?? '').trim().toUpperCase())
    );
  });
}
