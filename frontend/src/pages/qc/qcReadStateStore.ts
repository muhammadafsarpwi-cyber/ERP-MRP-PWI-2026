import { useNavBadgeStore } from '../../components/layout/navBadgeStore';
import { QmsInProcessInspection } from './types';
import { loadInProcessInspections } from './qcSpecsStore';

const READ_STATE_PREFIX = 'pwi_qc_read_ids_v1';
export const QC_READ_STATE_EVENT = 'pwi:qc-read-state-changed';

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
