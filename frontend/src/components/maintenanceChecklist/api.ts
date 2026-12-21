import dayjs from 'dayjs';
import apiService from '../../services/api';

export const CHECKLIST_BASE = '/master-data/maintenance/checklists';
export const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type Frequency = typeof FREQUENCIES[number];
export type ItemStatus = 'OK' | 'ATTENTION' | 'FAIL';
export type OverallStatus = 'PASS' | 'ATTENTION' | 'FAIL';
export const FREQUENCY_LABEL: Record<Frequency, string> = { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly' };
export const OVERALL_LABEL: Record<OverallStatus, string> = { PASS: 'Pass', ATTENTION: 'Attention', FAIL: 'Fail' };
export const ITEM_LABEL: Record<ItemStatus, string> = { OK: 'OK', ATTENTION: 'Attention', FAIL: 'Fail' };
export const SHIFTS = [
  { value: 'GENERAL', label: 'General' }, { value: 'A', label: 'Shift A' }, { value: 'B', label: 'Shift B' }, { value: 'C', label: 'Shift C' },
];
export const shiftLabel = (s?: string | null) => SHIFTS.find(x => x.value === s)?.label ?? (s || 'General');

/** Permissions, matching the checklist endpoints. */
export const CHECKLIST_PERMISSIONS = {
  view: 'maintenance.pm.view',
  manage: 'maintenance.pm.manage',
  record: ['maintenance.pm.manage', 'maintenance.job_card.start', 'maintenance.job_card.complete'],
};

export type ChecklistMachine = {
  id: string; machineCode: string; name: string; companyId: string;
  divisionId: string | null; divisionName: string | null; divisionCode: string | null;
  sectionId: string | null; departmentId: string | null;
  checkpoints: { daily: number; weekly: number; monthly: number; total: number };
};
export type ChecklistItem = {
  id: string; machineId: string; sequenceNo: number; checkPointTitle: string; inspectionMethodOrStandard: string | null;
  frequency: Frequency; isCritical: boolean; isActive: boolean;
};
export type ChecklistLogItem = {
  id: string; itemId: string | null; sequenceNo: number; checkPointTitle: string; inspectionMethodOrStandard: string | null;
  isCritical: boolean; status: ItemStatus; readingOrNote: string | null;
};
export type ChecklistLog = {
  id: string; machineId: string; divisionId: string | null; inspectionDate: string; frequency: Frequency; shift: string;
  inspectedByName: string; overallStatus: OverallStatus; remarks: string | null;
  okCount: number; attentionCount: number; failCount: number; jobCardId: string | null; createdAt: string; updatedAt: string;
  machine?: { id: string; machineCode: string; name: string; division?: { name: string } | null } | null;
  items?: ChecklistLogItem[];
};
export type ChecklistSummary = {
  today: string; dateFrom: string; dateTo: string; machines: number; machinesWithDailyChecklist: number; machinesCheckedToday: number;
  dailyExpected: number; dailyDone: number; compliance: number | null; runs: number; passRuns: number; attentionRuns: number;
  failRuns: number; attentionPoints: number; failedPoints: number;
};
export type LogFilters = {
  divisionId?: string; machineId?: string; dateFrom?: string; dateTo?: string; frequency?: Frequency; overallStatus?: OverallStatus;
};

export const todayPKT = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' });
export const showDate = (iso?: string | null) => (iso ? dayjs(iso).format('DD/MM/YYYY') : '—');
export const stampPKT = (date = new Date()) => date.toLocaleString('en-GB', {
  timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}) + ' PKT';
export const naturalCompare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
export const machineLabel = (m?: { machineCode?: string | null; name?: string | null } | null) =>
  !m ? 'Unknown machine' : m.machineCode && m.name && m.machineCode !== m.name ? `${m.machineCode} · ${m.name}` : (m.machineCode || m.name || 'Unknown machine');
export const errorMessage = (e: any, fallback: string) => {
  const msg = e?.response?.data?.message ?? e?.message;
  return Array.isArray(msg) ? msg.join(' ') : typeof msg === 'string' && msg ? msg : fallback;
};
const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ''));

export const checklistApi = {
  machines: (divisionId?: string) => apiService.get<ChecklistMachine[]>(`${CHECKLIST_BASE}/machines`, clean({ divisionId })),
  checklist: (machineId: string) => apiService.get<{ items: ChecklistItem[] }>(`${CHECKLIST_BASE}/machines/${machineId}`),
  createItem: (machineId: string, body: Partial<ChecklistItem>) => apiService.post<ChecklistItem>(`${CHECKLIST_BASE}/machines/${machineId}/items`, body),
  updateItem: (machineId: string, itemId: string, body: Partial<ChecklistItem>) =>
    apiService.put<ChecklistItem>(`${CHECKLIST_BASE}/machines/${machineId}/items/${itemId}`, body),
  removeItem: (machineId: string, itemId: string) => apiService.delete(`${CHECKLIST_BASE}/machines/${machineId}/items/${itemId}`),
  reorder: (machineId: string, itemIds: string[]) => apiService.put<ChecklistItem[]>(`${CHECKLIST_BASE}/machines/${machineId}/order`, { itemIds }),
  copyFrom: (machineId: string, sourceId: string, body: { replace: boolean; frequencies: Frequency[] }) =>
    apiService.post<{ copied: number }>(`${CHECKLIST_BASE}/machines/${machineId}/copy-from/${sourceId}`, body),
  lookup: (machineId: string, inspectionDate: string, frequency: Frequency, shift: string) =>
    apiService.get<ChecklistLog | null>(`${CHECKLIST_BASE}/machines/${machineId}/logs/lookup`, { inspectionDate, frequency, shift }),
  log: (machineId: string, logId: string) => apiService.get<ChecklistLog>(`${CHECKLIST_BASE}/machines/${machineId}/logs/${logId}`),
  submit: (machineId: string, body: any, logId?: string) => logId
    ? apiService.put<ChecklistLog>(`${CHECKLIST_BASE}/machines/${machineId}/logs/${logId}`, body)
    : apiService.post<ChecklistLog>(`${CHECKLIST_BASE}/machines/${machineId}/logs`, body),
  linkJobCard: (machineId: string, logId: string, jobCardId: string) =>
    apiService.patch(`${CHECKLIST_BASE}/machines/${machineId}/logs/${logId}/job-card`, { jobCardId }),
  logs: (f: LogFilters, page: number, limit: number) =>
    apiService.get<{ data: ChecklistLog[]; total: number }>(`${CHECKLIST_BASE}/logs`, clean({ ...f, page, limit })),
  summary: (f: LogFilters) => apiService.get<ChecklistSummary>(`${CHECKLIST_BASE}/summary`, clean(f)),
};
