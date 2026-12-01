import { useNavBadgeStore } from '../../components/layout/navBadgeStore';
import { QmsInProcessInspection } from './types';
import { loadInProcessInspections } from './qcSpecsStore';

const READ_STATE_PREFIX = 'pwi_qc_read_ids_v1';
const INBOX_ROLE_GRANTS_KEY = 'pwi_qc_inbox_role_grants_v1';
export const QC_READ_STATE_EVENT = 'pwi:qc-read-state-changed';
export const QC_INBOX_PERMISSION_KEY = 'qc.inspection_inbox';
export const QC_INBOX_SYNTHETIC_PERM_ID = 'fe-perm-qc-inspection-inbox';

/** Enabled by default ONLY for Super Admin / Admin / QC Manager roles (hidden for regular operators/users). */
export function isDefaultQcInboxRole(roleNameOrCode?: string | null): boolean {
  const s = String(roleNameOrCode || '').trim().toLowerCase();
  if (!s) return false;
  return (
    s === 'administrator' ||
    s === 'admin' ||
    s === 'super admin' ||
    s === 'superadmin' ||
    s === 'super_admin' ||
    s.includes('qc manager') ||
    s.includes('qc_manager') ||
    s.includes('quality manager') ||
    s.includes('quality_manager') ||
    s.includes('quality control manager')
  );
}

export function loadQcInboxRoleOverrides(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(INBOX_ROLE_GRANTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveQcInboxRoleOverrides(overrides: Record<string, boolean>): void {
  try {
    localStorage.setItem(INBOX_ROLE_GRANTS_KEY, JSON.stringify(overrides));
  } catch {
    // ignore storage quota errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(QC_READ_STATE_EVENT));
  }
}

/**
 * Checks whether the current user is allowed to view the QC Inspection Review Inbox
 * tab and the Quality Control sidebar unread counter badge.
 */
export function canAccessQcInspectionInbox(
  user: any,
  permissions: string[],
  isAdmin: boolean,
): boolean {
  if (Array.isArray(permissions) && permissions.includes(QC_INBOX_PERMISSION_KEY)) {
    return true;
  }

  const overrides = loadQcInboxRoleOverrides();
  const roleKeys: string[] = [];
  const collectRoleKeys = (r: any) => {
    if (!r) return;
    if (typeof r === 'string') {
      roleKeys.push(r);
    } else if (Array.isArray(r)) {
      r.forEach(collectRoleKeys);
    } else if (typeof r === 'object') {
      if (r.id) roleKeys.push(String(r.id));
      if (r.roleId) roleKeys.push(String(r.roleId));
      if (r.code) roleKeys.push(String(r.code));
      if (r.roleCode) roleKeys.push(String(r.roleCode));
      if (r.name) roleKeys.push(String(r.name));
      if (r.role) collectRoleKeys(r.role);
    }
  };
  collectRoleKeys(user?.role);
  collectRoleKeys(user?.roles);
  collectRoleKeys(user?.userRoles);

  // If Roles & Permissions matrix has explicit overrides for any of the user's roles, honor them
  let matchedExplicit = false;
  for (const rk of roleKeys) {
    if (rk in overrides) {
      matchedExplicit = true;
      if (overrides[rk] === true) return true;
    }
    const upper = rk.toUpperCase();
    if (upper in overrides) {
      matchedExplicit = true;
      if (overrides[upper] === true) return true;
    }
  }
  if (matchedExplicit) {
    return false;
  }

  // Default: allowed ONLY for Super Admin / Admin / QC Manager
  if (isAdmin) return true;
  return roleKeys.some((rk) => isDefaultQcInboxRole(rk));
}

function getCurrentUserKey(): string {
  try {
    const raw = localStorage.getItem('erp_user');
    if (raw) {
      const parsed = JSON.parse(raw);
      const uid = parsed?.id || parsed?.email;
      if (uid) return String(uid).trim().toLowerCase();
    }
  } catch {
    // ignore
  }
  return 'default';
}

function getStorageKey(userKey?: string): string {
  return `${READ_STATE_PREFIX}:${userKey || getCurrentUserKey()}`;
}

export function loadQcReadIds(userKey?: string): Set<string> {
  try {
    const raw = localStorage.getItem(getStorageKey(userKey));
    if (!raw) return new Set<string>();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0));
    }
  } catch {
    // ignore
  }
  return new Set<string>();
}

function persistQcReadIds(ids: Set<string>, userKey?: string): void {
  try {
    localStorage.setItem(getStorageKey(userKey), JSON.stringify(Array.from(ids)));
  } catch {
    // ignore quota errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(QC_READ_STATE_EVENT));
  }
}

export function isInspectionRead(id: string, readSet?: Set<string>): boolean {
  const set = readSet ?? loadQcReadIds();
  return set.has(id);
}

export function computeQcUnreadCount(inspections: QmsInProcessInspection[], readSet?: Set<string>): number {
  const set = readSet ?? loadQcReadIds();
  let unread = 0;
  for (const insp of inspections) {
    if (insp?.id && !set.has(insp.id)) {
      unread += 1;
    }
  }
  return unread;
}

export function syncQcSidebarBadge(
  inspections?: QmsInProcessInspection[],
  readSet?: Set<string>,
): number {
  const list = inspections ?? loadInProcessInspections();
  const unread = computeQcUnreadCount(list, readSet);
  const store = useNavBadgeStore.getState();
  store.setNavBadge('qc', unread);
  store.setNavBadge('/qc/inspections', unread);
  return unread;
}

export function markInspectionRead(
  id: string,
  inspections?: QmsInProcessInspection[],
): Set<string> {
  const set = loadQcReadIds();
  if (!set.has(id)) {
    set.add(id);
    persistQcReadIds(set);
  }
  syncQcSidebarBadge(inspections, set);
  return set;
}

export function markInspectionUnread(
  id: string,
  inspections?: QmsInProcessInspection[],
): Set<string> {
  const set = loadQcReadIds();
  if (set.has(id)) {
    set.delete(id);
    persistQcReadIds(set);
  }
  syncQcSidebarBadge(inspections, set);
  return set;
}

export function markInspectionsReadBulk(
  ids: string[],
  inspections?: QmsInProcessInspection[],
): Set<string> {
  const set = loadQcReadIds();
  let changed = false;
  for (const id of ids) {
    if (id && !set.has(id)) {
      set.add(id);
      changed = true;
    }
  }
  if (changed) {
    persistQcReadIds(set);
  }
  syncQcSidebarBadge(inspections, set);
  return set;
}
