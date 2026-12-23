import apiService from '../../services/api';

/* ── Shared ─────────────────────────────────────────────────────────────── */

/** PKR with exactly two decimals, e.g. "PKR 12,500.00". */
export const formatPkr = (value: number | null | undefined): string =>
  value === null || value === undefined || !Number.isFinite(Number(value))
    ? '—'
    : `PKR ${Number(value).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const clean = (params: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));

/* ── Employee advances & loans ──────────────────────────────────────────── */

export const ADVANCE_STATUSES = [
  'PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'DISBURSED', 'PARTIALLY_RECOVERED', 'RECOVERED',
] as const;
export type AdvanceStatus = (typeof ADVANCE_STATUSES)[number];
export type AdvanceType = 'ADVANCE' | 'LOAN';
export type DeductionStatus = 'ACTIVE' | 'PAUSED';

export const ADVANCE_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  DISBURSED: 'Disbursed',
  PARTIALLY_RECOVERED: 'Partially Recovered',
  RECOVERED: 'Recovered',
};

export interface AdvanceRecord {
  id: string;
  refNo: string;
  requestDate: string;
  requestedAmount: number;
  approvedAmount: number | null;
  disbursedAmount: number;
  recoveredAmount: number;
  outstandingAmount: number;
  currency: string;
  advanceType: AdvanceType;
  installmentAmount: number | null;
  deduction: {
    status: DeductionStatus;
    pausedAt: string | null;
    pauseReason: string | null;
    remainingInstallments: number | null;
  };
  reason: string;
  remarks: string | null;
  decisionRemarks: string | null;
  status: AdvanceStatus;
  employee: {
    id: string;
    employeeCode: string | null;
    firstName: string;
    lastName: string;
    jobTitle: string | null;
    department: { id: string; name: string; division: { id: string; name: string } | null } | null;
  };
  audit: {
    createdBy: string | null;
    decidedBy: string | null;
    decidedAt: string | null;
    disbursedBy: string | null;
    disbursedAt: string | null;
    createdAt: string | null;
  };
}

export interface AdvanceHistoryEntry {
  id: string;
  eventType: string | null;
  fromStatus: string | null;
  toStatus: string;
  amount: number | null;
  remarks: string | null;
  createdAt: string | null;
  createdBy: string | null;
}

export interface AdvanceDetail extends AdvanceRecord {
  history: AdvanceHistoryEntry[];
}

export interface AdvanceSummary {
  pending: number;
  approved: number;
  disbursed: number;
  partiallyRecovered: number;
  recovered: number;
  totalOutstanding: number;
  totalDisbursed: number;
  loans: number;
  pausedDeductions: number;
  nextPayrollDeduction: number;
  total: number;
}

export interface AdvancesData {
  summary: AdvanceSummary;
  records: AdvanceRecord[];
  total: number;
  page: number;
  limit: number;
  reason: string | null;
}

export interface AdvanceOptions {
  divisions: Array<{ id: string; name: string }>;
  departments: Array<{ id: string; name: string; divisionId: string | null }>;
  employees: Array<{ id: string; employeeCode: string; firstName: string; lastName: string | null; departmentId: string | null }>;
  self: { employeeId: string | null; employeeCode: string | null; name: string | null };
}

export interface AdvanceFilters {
  status?: string;
  advanceType?: AdvanceType;
  deductionStatus?: DeductionStatus;
  divisionId?: string;
  departmentId?: string;
  employeeId?: string;
  search?: string;
  page?: number;
  limit?: number;
}

export async function fetchAdvances(filters: AdvanceFilters): Promise<AdvancesData> {
  const res = await apiService.get<{ data: AdvancesData }>('/hr/advances', clean({ ...filters }));
  return res.data;
}

export async function fetchAdvanceOptions(): Promise<AdvanceOptions> {
  const res = await apiService.get<{ data: AdvanceOptions }>('/hr/advances/options');
  return res.data;
}

export async function fetchAdvance(id: string): Promise<AdvanceDetail> {
  const res = await apiService.get<{ data: AdvanceDetail }>(`/hr/advances/${id}`);
  return res.data;
}

export interface CreateAdvancePayload {
  employeeId?: string;
  requestDate?: string;
  requestedAmount: number;
  advanceType: AdvanceType;
  installmentAmount?: number;
  reason: string;
  remarks?: string;
}

export const createAdvance = (payload: CreateAdvancePayload) => apiService.post('/hr/advances', clean({ ...payload }));
export const approveAdvance = (id: string, payload: { approvedAmount?: number; installmentAmount?: number; remarks?: string }) =>
  apiService.patch(`/hr/advances/${id}/approve`, clean({ ...payload }));
export const rejectAdvance = (id: string, remarks: string) => apiService.patch(`/hr/advances/${id}/reject`, { remarks });
export const cancelAdvance = (id: string) => apiService.delete(`/hr/advances/${id}`);
export const disburseAdvance = (id: string, remarks?: string) => apiService.post(`/hr/advances/${id}/disburse`, clean({ remarks }));
export const recoverAdvance = (id: string, amount: number, remarks?: string) =>
  apiService.post(`/hr/advances/${id}/recover`, clean({ amount, remarks }));
export const setAdvanceInstallment = (id: string, installmentAmount: number, remarks?: string) =>
  apiService.patch(`/hr/advances/${id}/installment`, clean({ installmentAmount, remarks }));
export const pauseAdvanceDeduction = (id: string, reason: string) =>
  apiService.patch(`/hr/advances/${id}/pause-deduction`, { reason });
export const resumeAdvanceDeduction = (id: string, remarks?: string) =>
  apiService.patch(`/hr/advances/${id}/resume-deduction`, clean({ remarks }));

/* ── Payroll rules ──────────────────────────────────────────────────────── */

export interface PayrollRules {
  lateGraceMinutes: number;
  halfDayMinutes: number;
  absentMinutes: number;
  overtimeMultiplier: number;
  monthlyWorkingDays: number;
  standardDailyHours: number;
  currency: string;
  saved: boolean;
}

export async function fetchPayrollRules(): Promise<PayrollRules> {
  const res = await apiService.get<{ data: PayrollRules }>('/hr/payroll/settings');
  return res.data;
}

export async function savePayrollRules(payload: Partial<PayrollRules>): Promise<PayrollRules> {
  const { saved: _saved, currency: _currency, ...body } = payload;
  const res = await apiService.patch<{ data: PayrollRules }>('/hr/payroll/settings', body);
  return res.data;
}

/* ── Allowance master ───────────────────────────────────────────────────── */

export interface AllowanceType {
  id: string;
  code: string;
  name: string;
  defaultAmount: number;
  isTaxable: boolean;
  status: 'ACTIVE' | 'INACTIVE';
}

export async function fetchAllowanceTypes(): Promise<AllowanceType[]> {
  const res = await apiService.get<{ data: AllowanceType[] }>('/hr/payroll/allowance-types');
  return Array.isArray(res.data) ? res.data : [];
}

export const createAllowanceType = (payload: { code: string; name: string; defaultAmount?: number; isTaxable?: boolean }) =>
  apiService.post('/hr/payroll/allowance-types', payload);
export const updateAllowanceType = (id: string, payload: Partial<Omit<AllowanceType, 'id' | 'code'>>) =>
  apiService.patch(`/hr/payroll/allowance-types/${id}`, payload);

/* ── Employee compensation ──────────────────────────────────────────────── */

export type PayType = 'MONTHLY' | 'DAILY' | 'PIECE_RATE';
export const PAY_TYPE_LABELS: Record<PayType, string> = {
  MONTHLY: 'Monthly Salary',
  DAILY: 'Daily Wage',
  PIECE_RATE: 'Piece Rate',
};

export interface EmployeeCompensation {
  employeeId: string;
  employeeCode: string;
  name: string;
  payType: PayType;
  baseRate: number | null;
  currency: string;
  bankName: string | null;
  bankAccountNo: string | null;
  eobiEnabled: boolean;
  eobiNo: string | null;
  sessiEnabled: boolean;
  sessiNo: string | null;
  hourlyRate: number | null;
  overtimeMultiplier: number;
  allowances: Array<{ id: string; allowanceTypeId: string; code: string | null; name: string | null; amount: number; effectiveFrom: string | null }>;
  totalAllowances: number;
  monthlyGross: number | null;
}

export async function fetchCompensation(employeeId: string): Promise<EmployeeCompensation> {
  const res = await apiService.get<{ data: EmployeeCompensation }>(`/hr/employees/${employeeId}/compensation`);
  return res.data;
}

export async function saveCompensation(employeeId: string, payload: Partial<EmployeeCompensation>): Promise<EmployeeCompensation> {
  const body = {
    payType: payload.payType,
    baseRate: payload.baseRate ?? undefined,
    bankName: payload.bankName ?? '',
    bankAccountNo: payload.bankAccountNo ?? '',
    eobiEnabled: payload.eobiEnabled,
    eobiNo: payload.eobiNo ?? '',
    sessiEnabled: payload.sessiEnabled,
    sessiNo: payload.sessiNo ?? '',
  };
  const res = await apiService.patch<{ data: EmployeeCompensation }>(`/hr/employees/${employeeId}/compensation`, body);
  return res.data;
}

export async function saveEmployeeAllowance(employeeId: string, allowanceTypeId: string, amount: number): Promise<EmployeeCompensation> {
  const res = await apiService.post<{ data: EmployeeCompensation }>(`/hr/employees/${employeeId}/allowances`, { allowanceTypeId, amount });
  return res.data;
}

export async function removeEmployeeAllowance(employeeId: string, allowanceId: string): Promise<EmployeeCompensation> {
  const res = await apiService.delete<{ data: EmployeeCompensation }>(`/hr/employees/${employeeId}/allowances/${allowanceId}`);
  return res.data;
}

/* ── Payroll runs (Phase 3) ─────────────────────────────────────────────── */

export type PayrollRunStatus = 'DRAFT' | 'APPROVED' | 'POSTED';

export interface PayrollRunTotals {
  basic: number;
  allowances: number;
  overtime: number;
  otherEarnings: number;
  gross: number;
  advanceDeductions: number;
  otherDeductions: number;
  net: number;
}

export interface PayrollRun {
  id: string;
  runNo: string;
  divisionId: string | null;
  divisionName: string;
  year: number;
  month: number;
  period: string;
  periodStart: string;
  periodEnd: string;
  status: PayrollRunStatus;
  currency: string;
  employeeCount: number;
  totals: PayrollRunTotals;
  remarks: string | null;
  journalNumber: string | null;
  audit: {
    createdBy: string | null;
    approvedBy: string | null;
    approvedAt: string | null;
    postedBy: string | null;
    postedAt: string | null;
    calculatedAt: string | null;
  };
}

export interface PayrollLine {
  id: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  departmentName: string | null;
  designationName: string | null;
  payType: PayType;
  baseRate: number;
  workingDays: number;
  paidDays: number;
  units: number;
  basicPay: number;
  allowances: Array<{ allowanceTypeId: string; name: string; amount: number }>;
  allowancesTotal: number;
  overtimeHours: number;
  overtimeAmount: number;
  otherEarnings: number;
  grossPay: number;
  advanceDeductions: number;
  advanceBreakdown: Array<{ advanceId: string; refNo: string; advanceType: string; amount: number }>;
  otherDeductions: number;
  totalDeductions: number;
  netPay: number;
  bankName: string | null;
  bankAccountNo: string | null;
  notes: string[];
  remarks: string | null;
}

export interface PayrollRunDetail extends PayrollRun {
  lines: PayrollLine[];
}

export interface PayrollCostingSummary {
  currency: string;
  basis: string;
  items: Array<{
    period: string;
    divisionId: string | null;
    divisionName: string;
    runNo: string;
    status: PayrollRunStatus;
    employeeCount: number;
    salaries: number;
    overtime: number;
    allowances: number;
    total: number;
  }>;
  totals: { salaries: number; overtime: number; allowances: number; total: number };
}

export async function fetchPayrollRuns(filters: { divisionId?: string; year?: number; status?: string }): Promise<PayrollRun[]> {
  const res = await apiService.get<{ data: PayrollRun[] }>('/hr/payroll/runs', clean({ ...filters }));
  return Array.isArray(res.data) ? res.data : [];
}

export async function fetchPayrollRun(id: string): Promise<PayrollRunDetail> {
  const res = await apiService.get<{ data: PayrollRunDetail }>(`/hr/payroll/runs/${id}`);
  return res.data;
}

export async function fetchPayrollRunExport(id: string): Promise<PayrollRunDetail> {
  const res = await apiService.get<{ data: PayrollRunDetail }>(`/hr/payroll/runs/${id}/export`);
  return res.data;
}

export async function createPayrollRun(payload: { year: number; month: number; divisionId?: string; remarks?: string }): Promise<PayrollRunDetail> {
  const res = await apiService.post<{ data: PayrollRunDetail }>('/hr/payroll/runs', clean({ ...payload }));
  return res.data;
}

type RunAction = 'recalculate' | 'approve' | 'reopen' | 'post';
export async function payrollRunAction(id: string, action: RunAction): Promise<PayrollRunDetail> {
  const url = `/hr/payroll/runs/${id}/${action}`;
  const res = action === 'recalculate' || action === 'post'
    ? await apiService.post<{ data: PayrollRunDetail }>(url)
    : await apiService.patch<{ data: PayrollRunDetail }>(url);
  return res.data;
}

export const deletePayrollRun = (id: string) => apiService.delete(`/hr/payroll/runs/${id}`);

export async function updatePayrollLine(
  runId: string,
  lineId: string,
  payload: { paidDays?: number; units?: number; otherEarnings?: number; otherDeductions?: number; remarks?: string },
): Promise<PayrollRunDetail> {
  const res = await apiService.patch<{ data: PayrollRunDetail }>(`/hr/payroll/runs/${runId}/lines/${lineId}`, clean({ ...payload }));
  return res.data;
}

export async function fetchPayrollCostingSummary(q: { divisionId?: string; from?: string; to?: string; includeApproved?: boolean }): Promise<PayrollCostingSummary> {
  const res = await apiService.get<{ data: PayrollCostingSummary }>('/hr/payroll/costing-summary', clean({ ...q }));
  return res.data;
}

export async function fetchDivisionOptions(): Promise<Array<{ id: string; name: string }>> {
  const res = await apiService.get<{ data: Array<{ id: string; name: string }> }>('/hr/payroll/divisions');
  return Array.isArray(res.data) ? res.data.map((d) => ({ id: d.id, name: d.name })) : [];
}
