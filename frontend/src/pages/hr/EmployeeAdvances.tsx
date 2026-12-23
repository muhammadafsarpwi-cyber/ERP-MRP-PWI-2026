import { pktTimestamp } from '../../components/hr/hrScope';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, App as AntApp, Button, Card, DatePicker, Descriptions, Drawer, Form, Input, InputNumber,
  Popconfirm, Select, Space, Table, Tag, Timeline, Tooltip, Typography, theme,
} from 'antd';
import {
  BankOutlined, CheckOutlined, CloseOutlined, DeleteOutlined, DollarOutlined, EyeOutlined, FilterOutlined,
  PauseCircleOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined, RollbackOutlined, ScheduleOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import PageHeader from '../../components/shared/PageHeader';
import { KpiCard } from '../../components/dashboard/dashboardShared';
import { EmployeeFields, HrField, HrSheet, HrSheetFrame, PkrTotals, employeeLabel } from '../../components/hr/HrSheet';
import { PillSwitch } from '../../components/finance/FinanceSheet';
import { describeRequestError } from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import {
  ADVANCE_STATUSES, ADVANCE_STATUS_LABELS, approveAdvance, cancelAdvance, createAdvance, disburseAdvance,
  fetchAdvance, fetchAdvanceOptions, fetchAdvances, formatPkr, pauseAdvanceDeduction, recoverAdvance,
  rejectAdvance, resumeAdvanceDeduction, setAdvanceInstallment,
} from './hrPayrollApi';
import type {
  AdvanceDetail, AdvanceFilters, AdvanceOptions, AdvanceRecord, AdvancesData, AdvanceType, DeductionStatus,
} from './hrPayrollApi';
import './hr-dashboard.css';

const { Text } = Typography;

type ActionKind = 'approve' | 'reject' | 'disburse' | 'recover' | 'installment' | 'pause' | 'resume';

const ACTION_TITLES: Record<ActionKind, string> = {
  approve: 'Approve Request',
  reject: 'Reject Request',
  disburse: 'Disburse Cash',
  recover: 'Record Recovery',
  installment: 'Change Monthly Installment',
  pause: 'Pause Payroll Deduction',
  resume: 'Resume Payroll Deduction',
};

const OPEN_BALANCE = new Set(['DISBURSED', 'PARTIALLY_RECOVERED']);

const EmployeeAdvances: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const { can, canAny } = usePermission();

  const canCreate = can('hr.advance.create');
  const canApprove = can('hr.advance.approve');
  const canReject = can('hr.advance.reject');
  const canDisburse = can('hr.advance.disburse');
  const canRecover = can('hr.advance.recover');
  const canCancel = can('hr.advance.delete');
  const canManageDeduction = canAny('hr.advance.approve', 'hr.payroll.update');

  const [options, setOptions] = useState<AdvanceOptions | null>(null);
  const [data, setData] = useState<AdvancesData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [filters, setFilters] = useState<AdvanceFilters>({ page: 1, limit: 20 });
  const [draft, setDraft] = useState<AdvanceFilters>({});

  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [createForm] = Form.useForm();
  const createType = Form.useWatch('advanceType', createForm) as AdvanceType | undefined;
  const createAmount = Form.useWatch('requestedAmount', createForm) as number | null | undefined;
  const createInstallment = Form.useWatch('installmentAmount', createForm) as number | null | undefined;

  const [action, setAction] = useState<{ kind: ActionKind; record: AdvanceRecord } | null>(null);
  const [actionForm] = Form.useForm();

  const [detail, setDetail] = useState<AdvanceDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(async (f: AdvanceFilters) => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchAdvances(f));
    } catch (err) {
      setError(describeRequestError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(filters); }, [filters, load]);
  useEffect(() => {
    fetchAdvanceOptions().then(setOptions).catch(() => setOptions(null));
  }, []);

  const refresh = () => load(filters);

  const openDetail = async (id: string) => {
    setDetailLoading(true);
    try {
      setDetail(await fetchAdvance(id));
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setDetailLoading(false);
    }
  };

  /* ── create ─────────────────────────────────────────────────────────── */

  const openCreate = () => {
    createForm.resetFields();
    createForm.setFieldsValue({ advanceType: 'ADVANCE', requestDate: dayjs(), employeeId: options?.self.employeeId ?? undefined });
    setCreateOpen(true);
  };

  const submitCreate = async () => {
    const v = await createForm.validateFields();
    setSaving(true);
    try {
      await createAdvance({
        // The API reads an omitted employee as the signed-in user.
        employeeId: v.employeeId === options?.self.employeeId ? undefined : v.employeeId,
        requestDate: v.requestDate ? dayjs(v.requestDate).format('YYYY-MM-DD') : undefined,
        requestedAmount: Number(v.requestedAmount),
        advanceType: v.advanceType,
        installmentAmount: v.installmentAmount != null ? Number(v.installmentAmount) : undefined,
        reason: String(v.reason).trim(),
        remarks: v.remarks?.trim() || undefined,
      });
      message.success(v.advanceType === 'LOAN' ? 'Loan request submitted' : 'Advance request submitted');
      setCreateOpen(false);
      void refresh();
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setSaving(false);
    }
  };

  /* ── row actions ────────────────────────────────────────────────────── */

  const openAction = (kind: ActionKind, record: AdvanceRecord) => {
    actionForm.resetFields();
    if (kind === 'approve') {
      actionForm.setFieldsValue({ approvedAmount: record.requestedAmount, installmentAmount: record.installmentAmount ?? undefined });
    } else if (kind === 'recover') {
      actionForm.setFieldsValue({ amount: Math.min(record.installmentAmount ?? record.outstandingAmount, record.outstandingAmount) });
    } else if (kind === 'installment') {
      actionForm.setFieldsValue({ installmentAmount: record.installmentAmount ?? undefined });
    }
    setAction({ kind, record });
  };

  const submitAction = async () => {
    if (!action) return;
    const v = await actionForm.validateFields();
    const { kind, record } = action;
    setSaving(true);
    try {
      if (kind === 'approve') {
        await approveAdvance(record.id, {
          approvedAmount: Number(v.approvedAmount),
          installmentAmount: v.installmentAmount != null ? Number(v.installmentAmount) : undefined,
          remarks: v.remarks?.trim() || undefined,
        });
      } else if (kind === 'reject') {
        await rejectAdvance(record.id, String(v.remarks).trim());
      } else if (kind === 'disburse') {
        await disburseAdvance(record.id, v.remarks?.trim() || undefined);
      } else if (kind === 'recover') {
        await recoverAdvance(record.id, Number(v.amount), v.remarks?.trim() || undefined);
      } else if (kind === 'installment') {
        await setAdvanceInstallment(record.id, Number(v.installmentAmount), v.remarks?.trim() || undefined);
      } else if (kind === 'pause') {
        await pauseAdvanceDeduction(record.id, String(v.reason).trim());
      } else if (kind === 'resume') {
        await resumeAdvanceDeduction(record.id, v.remarks?.trim() || undefined);
      }
      message.success(`${ACTION_TITLES[kind]} completed`);
      setAction(null);
      void refresh();
      if (detail?.id === record.id) void openDetail(record.id);
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setSaving(false);
    }
  };

  const doCancel = async (record: AdvanceRecord) => {
    try {
      await cancelAdvance(record.id);
      message.success(`${record.refNo} cancelled`);
      void refresh();
    } catch (err) {
      message.error(describeRequestError(err));
    }
  };

  /* ── presentation ───────────────────────────────────────────────────── */

  const statusColor = (s: string): string => {
    switch (s) {
      case 'PENDING': return 'gold';
      case 'APPROVED': return 'blue';
      case 'DISBURSED': return 'geekblue';
      case 'PARTIALLY_RECOVERED': return 'cyan';
      case 'RECOVERED': return 'green';
      case 'REJECTED': return 'red';
      default: return 'default';
    }
  };

  const employeeName = (r: AdvanceRecord) => `${r.employee.firstName} ${r.employee.lastName ?? ''}`.trim();

  const columns: ColumnsType<AdvanceRecord> = [
    {
      title: 'Ref No',
      dataIndex: 'refNo',
      width: 120,
      render: (v: string, r) => <Button type="link" size="small" style={{ padding: 0 }} onClick={() => openDetail(r.id)}>{v}</Button>,
    },
    { title: 'Date', dataIndex: 'requestDate', width: 105 },
    {
      title: 'Employee',
      key: 'employee',
      render: (_, r) => (
        <Space direction="vertical" size={0}>
          <Text strong>{employeeName(r)}</Text>
          <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {r.employee.employeeCode}{r.employee.department ? ` · ${r.employee.department.name}` : ''}
          </Text>
        </Space>
      ),
    },
    {
      title: 'Type',
      dataIndex: 'advanceType',
      width: 90,
      render: (v: AdvanceType) => <Tag color={v === 'LOAN' ? 'purple' : 'blue'}>{v === 'LOAN' ? 'Loan' : 'Advance'}</Tag>,
    },
    { title: 'Requested', dataIndex: 'requestedAmount', align: 'right', width: 130, render: (v: number) => formatPkr(v) },
    { title: 'Approved', dataIndex: 'approvedAmount', align: 'right', width: 130, render: (v: number | null) => formatPkr(v) },
    {
      title: 'Outstanding',
      dataIndex: 'outstandingAmount',
      align: 'right',
      width: 130,
      render: (v: number) => <Text strong style={{ color: v > 0 ? token.colorWarningText : token.colorTextSecondary }}>{formatPkr(v)}</Text>,
    },
    {
      title: 'Installment',
      key: 'installment',
      align: 'right',
      width: 150,
      render: (_, r) => (
        <Space direction="vertical" size={0} style={{ alignItems: 'flex-end' }}>
          <span>{formatPkr(r.installmentAmount)}</span>
          {r.deduction.remainingInstallments !== null && OPEN_BALANCE.has(r.status) && (
            <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>{r.deduction.remainingInstallments} left</Text>
          )}
        </Space>
      ),
    },
    {
      title: 'Deduction',
      key: 'deduction',
      width: 100,
      render: (_, r) => (r.status === 'RECOVERED' || r.status === 'REJECTED' || r.status === 'CANCELLED'
        ? <Text type="secondary">—</Text>
        : r.deduction.status === 'PAUSED'
          ? <Tooltip title={r.deduction.pauseReason ?? undefined}><Tag color="orange">Paused</Tag></Tooltip>
          : <Tag color="green">Active</Tag>),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      width: 150,
      render: (v: string) => <Tag color={statusColor(v)}>{ADVANCE_STATUS_LABELS[v] ?? v}</Tag>,
    },
    {
      title: 'Actions',
      key: 'actions',
      fixed: 'right',
      width: 220,
      render: (_, r) => (
        <Space size={4} wrap>
          <Tooltip title="View details"><Button size="small" icon={<EyeOutlined />} onClick={() => openDetail(r.id)} /></Tooltip>
          {r.status === 'PENDING' && canApprove && (
            <Tooltip title="Approve"><Button size="small" type="primary" icon={<CheckOutlined />} onClick={() => openAction('approve', r)} /></Tooltip>
          )}
          {r.status === 'PENDING' && canReject && (
            <Tooltip title="Reject"><Button size="small" danger icon={<CloseOutlined />} onClick={() => openAction('reject', r)} /></Tooltip>
          )}
          {r.status === 'PENDING' && canCancel && (
            <Popconfirm title="Cancel this request?" okText="Cancel Request" cancelText="Keep" onConfirm={() => doCancel(r)}>
              <Tooltip title="Cancel request"><Button size="small" icon={<DeleteOutlined />} /></Tooltip>
            </Popconfirm>
          )}
          {r.status === 'APPROVED' && canDisburse && (
            <Tooltip title="Disburse cash"><Button size="small" type="primary" icon={<BankOutlined />} onClick={() => openAction('disburse', r)} /></Tooltip>
          )}
          {OPEN_BALANCE.has(r.status) && canRecover && (
            <Tooltip title="Record recovery"><Button size="small" icon={<RollbackOutlined />} onClick={() => openAction('recover', r)} /></Tooltip>
          )}
          {['PENDING', 'APPROVED', 'DISBURSED', 'PARTIALLY_RECOVERED'].includes(r.status) && canManageDeduction && (
            <Tooltip title="Change installment"><Button size="small" icon={<ScheduleOutlined />} onClick={() => openAction('installment', r)} /></Tooltip>
          )}
          {['APPROVED', 'DISBURSED', 'PARTIALLY_RECOVERED'].includes(r.status) && canManageDeduction && (
            r.deduction.status === 'PAUSED'
              ? <Tooltip title="Resume payroll deduction"><Button size="small" icon={<PlayCircleOutlined />} onClick={() => openAction('resume', r)} /></Tooltip>
              : <Tooltip title="Pause payroll deduction"><Button size="small" icon={<PauseCircleOutlined />} onClick={() => openAction('pause', r)} /></Tooltip>
          )}
        </Space>
      ),
    },
  ];

  const summary = data?.summary;
  const kpis = useMemo(() => [
    { key: 'pending', icon: <WalletOutlined />, tone: 'warning' as const, label: 'Pending Approval', value: summary?.pending ?? 0 },
    { key: 'open', icon: <BankOutlined />, tone: 'info' as const, label: 'Open Balances', value: (summary?.disbursed ?? 0) + (summary?.partiallyRecovered ?? 0) },
    { key: 'outstanding', icon: <DollarOutlined />, tone: 'danger' as const, label: 'Outstanding', value: formatPkr(summary?.totalOutstanding ?? 0) },
    { key: 'next', icon: <ScheduleOutlined />, tone: 'success' as const, label: 'Next Payroll Deduction', value: formatPkr(summary?.nextPayrollDeduction ?? 0) },
    { key: 'paused', icon: <PauseCircleOutlined />, tone: 'muted' as const, label: 'Paused Deductions', value: summary?.pausedDeductions ?? 0 },
    { key: 'loans', icon: <WalletOutlined />, tone: 'info' as const, label: 'Loans', value: summary?.loans ?? 0 },
  ], [summary]);

  const employeeOptions = (options?.employees ?? []).map((e) => ({
    value: e.id,
    label: employeeLabel(e),
  }));

  const applyFilters = () => setFilters({ ...draft, page: 1, limit: filters.limit ?? 20 });
  const resetFilters = () => { setDraft({}); setFilters({ page: 1, limit: filters.limit ?? 20 }); };

  const actionRecord = action?.record;

  return (
    <div>
      <PageHeader
        icon={<WalletOutlined style={{ color: token.colorPrimary }} />}
        title="Employee Advances & Loans"
        subtitle="Request, approve, disburse and recover advances and loans with monthly payroll installments"
        showBreadcrumbs
      />

      <Card style={{ marginTop: 12 }}>
        {error && <Alert type="error" showIcon closable message={error} style={{ marginBottom: 12 }} />}
        {data?.reason === 'NO_DEFAULT_COMPANY' && (
          <Alert type="warning" showIcon message="Your account has no default company, so no advances can be shown." style={{ marginBottom: 12 }} />
        )}
        <div className="erp-filter-bar">
          <Select popupMatchSelectWidth={false}
            placeholder="Status" allowClear style={{ width: 170 }} value={draft.status}
            onChange={(v) => setDraft((d) => ({ ...d, status: v }))}
            options={ADVANCE_STATUSES.map((s) => ({ value: s, label: ADVANCE_STATUS_LABELS[s] }))}
          />
          <Select popupMatchSelectWidth={false}
            placeholder="Type" allowClear style={{ width: 120 }} value={draft.advanceType}
            onChange={(v) => setDraft((d) => ({ ...d, advanceType: v as AdvanceType | undefined }))}
            options={[{ value: 'ADVANCE', label: 'Advance' }, { value: 'LOAN', label: 'Loan' }]}
          />
          <Select popupMatchSelectWidth={false}
            placeholder="Deduction" allowClear style={{ width: 130 }} value={draft.deductionStatus}
            onChange={(v) => setDraft((d) => ({ ...d, deductionStatus: v as DeductionStatus | undefined }))}
            options={[{ value: 'ACTIVE', label: 'Active' }, { value: 'PAUSED', label: 'Paused' }]}
          />
          <Select popupMatchSelectWidth={false}
            placeholder="Division" allowClear style={{ width: 170 }} value={draft.divisionId}
            onChange={(v) => setDraft((d) => ({ ...d, divisionId: v, departmentId: undefined }))}
            options={(options?.divisions ?? []).map((d) => ({ value: d.id, label: d.name }))}
          />
          <Select popupMatchSelectWidth={false}
            placeholder="Department" allowClear style={{ width: 170 }} value={draft.departmentId}
            onChange={(v) => setDraft((d) => ({ ...d, departmentId: v }))}
            options={(options?.departments ?? [])
              .filter((d) => !draft.divisionId || d.divisionId === draft.divisionId)
              .map((d) => ({ value: d.id, label: d.name }))}
          />
          <Input
            placeholder="Search employee" prefix={<FilterOutlined />} allowClear style={{ width: 180 }}
            value={draft.search} onChange={(e) => setDraft((d) => ({ ...d, search: e.target.value }))}
            onPressEnter={applyFilters}
          />
          <Button type="primary" icon={<ReloadOutlined />} onClick={applyFilters}>Apply</Button>
          <Button onClick={resetFilters}>Reset</Button>
        </div>
      </Card>

      <div className="erp-hr-kpi-grid">
        {kpis.map((k) => <KpiCard key={k.key} kpi={k} />)}
      </div>

      <Card
        className="erp-section-card"
        title="Advances & Loans"
        style={{ marginTop: 12 }}
        extra={canCreate && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>New Request</Button>}
      >
        <Table<AdvanceRecord>
          size="small"
          rowKey="id"
          columns={columns}
          dataSource={data?.records ?? []}
          loading={loading}
          scroll={{ x: 1450 }}
          pagination={{
            current: data?.page ?? 1,
            pageSize: data?.limit ?? 20,
            total: data?.total ?? 0,
            showSizeChanger: true,
            showTotal: (t) => `${t} requests`,
            onChange: (page, pageSize) => setFilters((f) => ({ ...f, page, limit: pageSize })),
          }}
        />
      </Card>

      {/* Create */}
      <HrSheet
        document="Advance / Loan"
        name={createType === 'LOAN' ? 'Loan Request' : 'Advance Request'}
        editing={false}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSave={submitCreate}
        saveText="Submit"
        saving={saving}
        height={800}
      >
        <HrSheetFrame form={createForm}>
          <PillSwitch
            label="Request type"
            value={createType ?? 'ADVANCE'}
            onChange={(type) => {
              createForm.setFieldValue('advanceType', type);
              // Clear a "loan needs an installment" message that no longer applies.
              createForm.setFields([{ name: 'installmentAmount', errors: [] }]);
            }}
            options={[{ key: 'ADVANCE', label: 'Advance' }, { key: 'LOAN', label: 'Loan' }]}
          />
          <Form.Item name="advanceType" hidden><Input /></Form.Item>
          <h3>Request details</h3>
          <div className="sheet-fields">
            <EmployeeFields options={options} />
            <HrField name="requestDate" label="Request Date" rules={[{ required: true, message: 'Select the request date' }]}>
              <DatePicker format="DD/MM/YYYY" placeholder="DD/MM/YYYY" disabledDate={(d) => d.isAfter(dayjs(), 'day')} />
            </HrField>
            <HrField name="requestedAmount" label="Amount (PKR)" rules={[{ required: true, message: 'Enter the amount' }]}>
              <InputNumber min={1} precision={2} placeholder="0.00" />
            </HrField>
            <HrField
              name="installmentAmount"
              label="Monthly Installment (PKR)"
              needed={createType === 'LOAN'}
              extra="Deducted from each payroll until the balance is recovered."
              dependencies={['requestedAmount']}
              rules={[
                { required: createType === 'LOAN', message: 'A loan needs a monthly installment' },
                ({ getFieldValue }) => ({
                  validator: (_, value) => (value == null || Number(value) <= Number(getFieldValue('requestedAmount') || 0)
                    ? Promise.resolve()
                    : Promise.reject(new Error('Installment cannot exceed the amount'))),
                }),
              ]}
            >
              <InputNumber min={1} precision={2} placeholder="0.00" />
            </HrField>
            <HrField name="reason" label="Reason" className="fin-wide" rules={[{ required: true, min: 3, message: 'Enter a reason (at least 3 characters)' }]}>
              <Input maxLength={255} placeholder="Why is this amount needed?" />
            </HrField>
            <Form.Item name="remarks" label="Remarks" className="fin-wide">
              <Input.TextArea rows={2} maxLength={2000} placeholder="Optional" />
            </Form.Item>
          </div>
          <PkrTotals
            items={[
              { label: 'Requested amount', value: formatPkr(createAmount ?? 0) },
              { label: 'Monthly installment', value: createInstallment ? formatPkr(createInstallment) : '—' },
              { label: 'Estimated installments', value: createAmount && createInstallment ? Math.ceil(createAmount / createInstallment) : '—' },
            ]}
          />
        </HrSheetFrame>
      </HrSheet>

      {/* Row actions */}
      <HrSheet
        document={`Advance / Loan · ${actionRecord?.refNo ?? ''}`}
        name={action ? ACTION_TITLES[action.kind] : ''}
        open={Boolean(action)}
        onClose={() => setAction(null)}
        onSave={submitAction}
        saveText="Confirm"
        danger={action?.kind === 'reject'}
        saving={saving}
        width={800}
        height={600}
      >
        {actionRecord && (
          <HrSheetFrame form={actionForm}>
            <h3>{`${employeeLabel(actionRecord.employee)} · ${actionRecord.advanceType === 'LOAN' ? 'Loan' : 'Advance'}`}</h3>
            <PkrTotals
              items={[
                { label: 'Requested', value: formatPkr(actionRecord.requestedAmount) },
                { label: 'Approved', value: formatPkr(actionRecord.approvedAmount) },
                { label: 'Outstanding', value: formatPkr(actionRecord.outstandingAmount) },
              ]}
            />
            {action?.kind === 'disburse' && (
              <Alert
                type="info" showIcon style={{ marginBottom: token.marginLG }}
                message={`${formatPkr(actionRecord.approvedAmount)} will be paid in cash and posted to Employee Advances (1180).`}
              />
            )}
            <div className="sheet-fields">
              {action?.kind === 'approve' && (
                <>
                  <HrField name="approvedAmount" label="Approved Amount (PKR)" rules={[{ required: true, message: 'Enter the approved amount' }]}>
                    <InputNumber min={1} max={actionRecord.requestedAmount} precision={2} placeholder="0.00" />
                  </HrField>
                  <HrField
                    name="installmentAmount"
                    label="Monthly Installment (PKR)"
                    needed={actionRecord.advanceType === 'LOAN'}
                    rules={[{ required: actionRecord.advanceType === 'LOAN', message: 'A loan needs a monthly installment' }]}
                  >
                    <InputNumber min={1} precision={2} placeholder="0.00" />
                  </HrField>
                </>
              )}
              {action?.kind === 'recover' && (
                <HrField name="amount" label="Recovered Amount (PKR)" rules={[{ required: true, message: 'Enter the recovered amount' }]}>
                  <InputNumber min={0.01} max={actionRecord.outstandingAmount} precision={2} placeholder="0.00" />
                </HrField>
              )}
              {action?.kind === 'installment' && (
                <HrField name="installmentAmount" label="Monthly Installment (PKR)" rules={[{ required: true, message: 'Enter the monthly installment' }]}>
                  <InputNumber min={1} precision={2} placeholder="0.00" />
                </HrField>
              )}
              {action?.kind === 'pause' && (
                <HrField name="reason" label="Reason" className="fin-wide" rules={[{ required: true, min: 3, message: 'Enter a reason (at least 3 characters)' }]}>
                  <Input maxLength={255} placeholder="e.g. Hardship, unpaid leave" />
                </HrField>
              )}
              {action?.kind === 'reject' ? (
                <HrField name="remarks" label="Rejection Reason" className="fin-wide" rules={[{ required: true, min: 3, message: 'Enter a reason (at least 3 characters)' }]}>
                  <Input.TextArea rows={2} maxLength={2000} />
                </HrField>
              ) : action?.kind !== 'pause' && (
                <Form.Item name="remarks" label="Remarks" className="fin-wide">
                  <Input.TextArea rows={2} maxLength={action?.kind === 'installment' || action?.kind === 'resume' ? 255 : 2000} placeholder="Optional" />
                </Form.Item>
              )}
            </div>
          </HrSheetFrame>
        )}
      </HrSheet>

      {/* Detail */}
      <Drawer
        title={detail ? `${detail.refNo} — ${employeeName(detail)}` : 'Advance Details'}
        open={Boolean(detail) || detailLoading}
        onClose={() => setDetail(null)}
        width={560}
        loading={detailLoading}
      >
        {detail && (
          <>
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label="Type">{detail.advanceType === 'LOAN' ? 'Loan' : 'Advance'}</Descriptions.Item>
              <Descriptions.Item label="Status"><Tag color={statusColor(detail.status)}>{ADVANCE_STATUS_LABELS[detail.status] ?? detail.status}</Tag></Descriptions.Item>
              <Descriptions.Item label="Requested">{formatPkr(detail.requestedAmount)}</Descriptions.Item>
              <Descriptions.Item label="Approved">{formatPkr(detail.approvedAmount)}</Descriptions.Item>
              <Descriptions.Item label="Disbursed">{formatPkr(detail.disbursedAmount)}</Descriptions.Item>
              <Descriptions.Item label="Recovered">{formatPkr(detail.recoveredAmount)}</Descriptions.Item>
              <Descriptions.Item label="Outstanding">{formatPkr(detail.outstandingAmount)}</Descriptions.Item>
              <Descriptions.Item label="Installment">{formatPkr(detail.installmentAmount)}</Descriptions.Item>
              <Descriptions.Item label="Deduction">
                {detail.deduction.status === 'PAUSED' ? <Tag color="orange">Paused</Tag> : <Tag color="green">Active</Tag>}
              </Descriptions.Item>
              <Descriptions.Item label="Installments Left">{detail.deduction.remainingInstallments ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="Reason" span={2}>{detail.reason}</Descriptions.Item>
              {detail.deduction.pauseReason && (
                <Descriptions.Item label="Pause Reason" span={2}>{detail.deduction.pauseReason}</Descriptions.Item>
              )}
            </Descriptions>
            <Typography.Title level={5} style={{ marginTop: token.marginLG }}>History</Typography.Title>
            <Timeline
              items={detail.history.map((h) => ({
                key: h.id,
                children: (
                  <div>
                    <Text strong>{(h.eventType ?? h.toStatus).replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}</Text>
                    {h.amount !== null && <Text> · {formatPkr(h.amount)}</Text>}
                    <div><Text type="secondary" style={{ fontSize: token.fontSizeSM }}>{pktTimestamp(h.createdAt)}{h.createdBy ? ` · ${h.createdBy}` : ''}</Text></div>
                    {h.remarks && <div><Text style={{ fontSize: token.fontSizeSM }}>{h.remarks}</Text></div>}
                  </div>
                ),
              }))}
            />
          </>
        )}
      </Drawer>
    </div>
  );
};

export default EmployeeAdvances;
