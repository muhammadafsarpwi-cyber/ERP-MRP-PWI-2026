import { MASKED_PAY, payrollAccess, pktTimestamp, preferredDivision, useDivisionFilter } from '../../components/hr/hrScope';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, App as AntApp, Button, Card, DatePicker, Descriptions, Drawer, Form, Input, InputNumber, Popconfirm,
  Select, Space, Switch, Table, Tabs, Tag, Tooltip, Typography, theme,
} from 'antd';
import {
  CalculatorOutlined, CheckOutlined, DeleteOutlined, EditOutlined, EyeOutlined, FileExcelOutlined, PlusOutlined,
  PrinterOutlined, ReloadOutlined, RollbackOutlined, SendOutlined, WarningOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import PageHeader from '../../components/shared/PageHeader';
import { KpiCard } from '../../components/dashboard/dashboardShared';
import { DivisionField, HrField, HrFilterControls, HrSheet, HrSheetFrame, PkrTotals } from '../../components/hr/HrSheet';
import { describeRequestError } from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import {
  PAY_TYPE_LABELS, createPayrollRun, deletePayrollRun, fetchDivisionOptions, fetchPayrollCostingSummary,
  fetchPayrollRun, fetchPayrollRunExport, fetchPayrollRuns, formatPkr, payrollRunAction, updatePayrollLine,
} from './hrPayrollApi';
import type { PayrollCostingSummary, PayrollLine, PayrollRun, PayrollRunDetail, PayrollRunStatus } from './hrPayrollApi';
import { exportPayrollToExcel, periodLabel, printPayslips } from './payrollExport';
import './hr-dashboard.css';

const { Text } = Typography;
const UNASSIGNED = '__unassigned__';

const STATUS_LABEL: Record<PayrollRunStatus, string> = { DRAFT: 'Draft', APPROVED: 'Approved', POSTED: 'Posted' };

const Payroll: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const access = usePermission();
  const { can, isLoaded, allowedDivisions } = access;
  const canView = isLoaded && !access.isError && !!access.user?.divisions && can('hr.payroll.view');
  const mayView = (id: string | null) => payrollAccess(access, 'view', id);
  const canCreateUnassigned = mayView(null) && payrollAccess(access, 'create', null);
  const statusStyles: Record<PayrollRunStatus, React.CSSProperties> = {
    DRAFT: { color: token.colorWarningText, background: token.colorWarningBg, borderColor: token.colorWarningBorder },
    APPROVED: { color: token.colorInfoText, background: token.colorInfoBg, borderColor: token.colorInfoBorder },
    POSTED: { color: token.colorSuccessText, background: token.colorSuccessBg, borderColor: token.colorSuccessBorder },
  };

  const [year, setYear] = useState<number>(dayjs().year());
  const [status, setStatus] = useState<PayrollRunStatus | undefined>();
  const [draftYear, setDraftYear] = useState(year);
  const [draftStatus, setDraftStatus] = useState<PayrollRunStatus>();
  const [loadedRuns, setRuns] = useState<PayrollRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lookups, setDivisions] = useState<Array<{ id: string; name: string }>>();
  const needsLookup = !allowedDivisions.length && can('hr.payroll.create');

  const divisions = allowedDivisions.length ? allowedDivisions : lookups ?? [];
  const runDivisions = divisions.filter(d => mayView(d.id) && payrollAccess(access, 'create', d.id));

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm] = Form.useForm();
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [loadedDetail, setDetail] = useState<PayrollRunDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const detail = loadedDetail && mayView(loadedDetail.divisionId) ? loadedDetail : null;
  const [editing, setEditLine] = useState<PayrollLine | null>(null);
  const editLine = detail && payrollAccess(access, 'update', detail.divisionId)
    ? detail.lines.find(line => line.id === editing?.id) : undefined;
  const [lineForm] = Form.useForm();
  const [lineSearch, setLineSearch] = useState('');

  const [costRange, setCostRange] = useState<[dayjs.Dayjs, dayjs.Dayjs]>([dayjs().startOf('year'), dayjs()]);
  const [includeApproved, setIncludeApproved] = useState(false);
  const [loadedCosting, setCosting] = useState<PayrollCostingSummary | null>(null);
  const [costLoading, setCostLoading] = useState(false);

  // A viewer without master data can still narrow the already loaded rows.
  // Never re-fetch just because those rows supplied the options.
  const knownDivisions = new Map(divisions.map(d => [d.id, d]));
  for (const row of [...loadedRuns, ...(loadedCosting?.items ?? [])]) {
    if (row.divisionId && !knownDivisions.has(row.divisionId)) {
      knownDivisions.set(row.divisionId, { id: row.divisionId, name: row.divisionName });
    }
  }
  const options = Array.from(knownDivisions.values());
  const scope = useDivisionFilter(access, 'hr.payroll.view', options);
  const costs = useDivisionFilter(access, 'hr.payroll.view', options);
  const runsDivision = divisions.length ? scope.applied : undefined;
  const runsReady = scope.ready && (!needsLookup || lookups !== undefined);
  const runs = loadedRuns.filter(r => !scope.applied || r.divisionId === scope.applied);
  const costRows = (loadedCosting?.items ?? []).filter(r => !costs.applied || r.divisionId === costs.applied);
  const canSeeCosts = costRows.every(row => mayView(row.divisionId));
  const costTotals = costRows.reduce((sum, row) => ({
    salaries: sum.salaries + row.salaries, overtime: sum.overtime + row.overtime,
    allowances: sum.allowances + row.allowances, total: sum.total + row.total,
  }), { salaries: 0, overtime: 0, allowances: 0, total: 0 });
  const divisionFilter = (filter: typeof scope) => (
    <Select aria-label="Division" placeholder="All Divisions" style={{ minWidth: 180 }}
      popupMatchSelectWidth={false} disabled={filter.locked || !runsReady} allowClear={filter.allowClear}
      value={filter.value} onChange={filter.change}
      options={filter.divisions.map(d => ({ value: d.id, label: d.name }))} />
  );
  const palette = {
    colorText: token.colorText,
    colorBgContainer: token.colorBgContainer,
    colorTextSecondary: token.colorTextSecondary,
    colorBorder: token.colorBorder,
    colorFillAlter: token.colorFillAlter,
    colorPrimary: token.colorPrimary,
    fontFamily: token.fontFamily,
  };

  const latestRuns = React.useRef(0);
  const loadRuns = useCallback(async () => {
    if (!runsReady || !canView) return;
    const request = ++latestRuns.current;
    setLoading(true);
    setError(null);
    try {
      const result = await fetchPayrollRuns({ year, status, divisionId: runsDivision });
      if (request === latestRuns.current) setRuns(result);
    } catch (err) {
      if (request === latestRuns.current) {
        setRuns([]);
        setError(describeRequestError(err));
      }
    } finally {
      if (request === latestRuns.current) setLoading(false);
    }
  }, [year, status, runsDivision, runsReady, canView]);

  useEffect(() => { if (canView) void loadRuns(); }, [canView, loadRuns]);
  useEffect(() => {
    if (canView && needsLookup) void fetchDivisionOptions().then(setDivisions).catch(() => setDivisions([]));
  }, [canView, needsLookup]);


  const [costQuery, setCostQuery] = useState<{ from: string; to: string; includeApproved: boolean }>();
  const costDivision = divisions.length ? costs.applied : undefined;
  const draftCostQuery = {
    from: costRange[0].format('YYYY-MM'), to: costRange[1].format('YYYY-MM'), includeApproved,
  };
  useEffect(() => {
    if (!costQuery || !runsReady || !canView) return;
    let active = true;
    setCostLoading(true);
    fetchPayrollCostingSummary({ ...costQuery, divisionId: costDivision })
      .then(result => { if (active) setCosting(result); })
      .catch(err => {
        if (active) {
          setCosting(null);
          message.error(describeRequestError(err));
        }
      })
      .finally(() => { if (active) setCostLoading(false); });
    return () => { active = false; };
  }, [costQuery, costDivision, runsReady, canView, message]);

  const openRun = async (run: PayrollRun) => {
    if (!mayView(run.divisionId)) return;
    setEditLine(null);
    setDetailLoading(true);
    setLineSearch('');
    try {
      setDetail(await fetchPayrollRun(run.id));
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setDetailLoading(false);
    }
  };

  const submitCreate = async () => {
    const v = await createForm.validateFields();
    if (v.divisionId === UNASSIGNED ? !canCreateUnassigned : !runDivisions.some(d => d.id === v.divisionId)) {
      message.error('Select an authorized payroll division.');
      return;
    }
    setBusy(true);
    try {
      const period = dayjs(v.period);
      const run = await createPayrollRun({
        year: period.year(),
        month: period.month() + 1,
        divisionId: v.divisionId === UNASSIGNED ? undefined : v.divisionId,
        remarks: v.remarks?.trim() || undefined,
      });
      message.success(`Payroll ${run.runNo} calculated for ${run.employeeCount} employees`);
      setCreateOpen(false);
      setDetail(run);
      void loadRuns();
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (action: 'recalculate' | 'approve' | 'reopen' | 'post') => {
    if (!detail) return;
    setBusy(true);
    try {
      const next = await payrollRunAction(detail.id, action);
      setDetail(next);
      const done: Record<typeof action, string> = {
        recalculate: 'Payroll recalculated',
        approve: 'Payroll approved',
        reopen: 'Payroll returned to draft',
        post: `Payroll posted${next.journalNumber ? ` (journal ${next.journalNumber})` : ''}`,
      };
      message.success(done[action]);
      void loadRuns();
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setBusy(false);
    }
  };

  const removeRun = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      await deletePayrollRun(detail.id);
      message.success('Draft payroll deleted');
      setDetail(null);
      void loadRuns();
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setBusy(false);
    }
  };

  const openLineEdit = (line: PayrollLine) => {
    lineForm.setFieldsValue({
      paidDays: line.paidDays,
      units: line.units,
      otherEarnings: line.otherEarnings,
      otherDeductions: line.otherDeductions,
      remarks: line.remarks ?? '',
    });
    setEditLine(line);
  };

  const saveLine = async () => {
    if (!detail || !editLine) return;
    const v = await lineForm.validateFields();
    setBusy(true);
    try {
      setDetail(await updatePayrollLine(detail.id, editLine.id, {
        paidDays: editLine.payType === 'PIECE_RATE' ? undefined : Number(v.paidDays),
        units: editLine.payType === 'PIECE_RATE' ? Number(v.units) : undefined,
        otherEarnings: Number(v.otherEarnings ?? 0),
        otherDeductions: Number(v.otherDeductions ?? 0),
        remarks: v.remarks?.trim() ?? '',
      }));
      setEditLine(null);
      message.success('Line updated');
      void loadRuns();
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setBusy(false);
    }
  };

  const canExport = detail && payrollAccess(access, 'export', detail.divisionId);
  const exportAccess = React.useRef(access);
  exportAccess.current = access;
  const doPrint = (lines: PayrollLine[]) => {
    if (!detail || !canExport) return;
    if (!printPayslips(detail, lines, palette)) message.warning('Allow pop-ups to print payslips');
  };

  const exportRun = async (runId: string) => {
    if (!canExport || detail?.id !== runId) return;
    setExporting(true);
    try {
      const register = await fetchPayrollRunExport(runId);
      if (register.id !== runId || register.divisionId !== detail.divisionId
        || !payrollAccess(exportAccess.current, 'view', register.divisionId)
        || !payrollAccess(exportAccess.current, 'export', register.divisionId)) return;
      exportPayrollToExcel(register, register.lines);
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setExporting(false);
    }
  };

  /* ── tables ─────────────────────────────────────────────────────────── */

  const runColumns: ColumnsType<PayrollRun> = [
    {
      title: 'Run No',
      dataIndex: 'runNo',
      width: 160,
      render: (v: string, r) => <Button type="link" size="small" style={{ padding: 0 }} disabled={!mayView(r.divisionId)} onClick={() => openRun(r)}>{v}</Button>,
    },
    { title: 'Period', key: 'period', width: 140, render: (_, r) => periodLabel(r) },
    { title: 'Division', dataIndex: 'divisionName' },
    { title: 'Employees', dataIndex: 'employeeCount', align: 'right', width: 100 },
    { title: 'Gross Pay', key: 'gross', align: 'right', width: 150, render: (_, r) => mayView(r.divisionId) ? formatPkr(r.totals.gross) : MASKED_PAY },
    {
      title: 'Deductions', key: 'ded', align: 'right', width: 150,
      render: (_, r) => mayView(r.divisionId) ? formatPkr(r.totals.advanceDeductions + r.totals.otherDeductions) : MASKED_PAY,
    },
    { title: 'Net Pay', key: 'net', align: 'right', width: 150, render: (_, r) => <Text strong>{mayView(r.divisionId) ? formatPkr(r.totals.net) : MASKED_PAY}</Text> },
    { title: 'Status', dataIndex: 'status', width: 110, render: (v: PayrollRunStatus) => <Tag style={statusStyles[v]}>{STATUS_LABEL[v]}</Tag> },
    { title: 'Journal', dataIndex: 'journalNumber', width: 130, render: (v: string | null) => v ?? '—' },
    {
      title: '', key: 'open', width: 56, fixed: 'right',
      render: (_, r) => <Tooltip title="Open payroll"><Button size="small" icon={<EyeOutlined />} disabled={!mayView(r.divisionId)} onClick={() => openRun(r)} /></Tooltip>,
    },
  ];

  const isDraft = detail?.status === 'DRAFT';
  const canCreate = runsReady && (canCreateUnassigned || runDivisions.length > 0);
  const canManageDraft = detail && payrollAccess(access, 'create', detail.divisionId);
  const canEdit = detail && payrollAccess(access, 'update', detail.divisionId);
  const canApprove = detail && payrollAccess(access, 'approve', detail.divisionId);


  const lineColumns: ColumnsType<PayrollLine> = [
    {
      title: 'Employee',
      key: 'emp',
      fixed: 'left',
      width: 210,
      render: (_, l) => (
        <Space direction="vertical" size={0}>
          <Text strong>{l.employeeName}</Text>
          <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>{l.employeeCode}{l.departmentName ? ` · ${l.departmentName}` : ''}</Text>
        </Space>
      ),
    },
    { title: 'Pay Type', dataIndex: 'payType', width: 120, render: (v: keyof typeof PAY_TYPE_LABELS) => PAY_TYPE_LABELS[v] ?? v },
    {
      title: 'Days / Units', key: 'days', align: 'right', width: 110,
      render: (_, l) => (l.payType === 'PIECE_RATE' ? `${l.units.toFixed(2)} u` : `${l.paidDays.toFixed(2)} / ${l.workingDays.toFixed(2)}`),
    },
    { title: 'Basic', dataIndex: 'basicPay', align: 'right', width: 130, render: (v: number) => formatPkr(v) },
    { title: 'Allowances', dataIndex: 'allowancesTotal', align: 'right', width: 130, render: (v: number) => formatPkr(v) },
    { title: 'Overtime', dataIndex: 'overtimeAmount', align: 'right', width: 130, render: (v: number) => formatPkr(v) },
    { title: 'Other Earnings', dataIndex: 'otherEarnings', align: 'right', width: 130, render: (v: number) => formatPkr(v) },
    { title: 'Gross', dataIndex: 'grossPay', align: 'right', width: 140, render: (v: number) => <Text strong>{formatPkr(v)}</Text> },
    { title: 'Advances / Loans', dataIndex: 'advanceDeductions', align: 'right', width: 140, render: (v: number) => formatPkr(v) },
    { title: 'Other Deductions', dataIndex: 'otherDeductions', align: 'right', width: 140, render: (v: number) => formatPkr(v) },
    {
      title: 'Net Pay', dataIndex: 'netPay', align: 'right', width: 140,
      render: (v: number) => <Text strong style={{ color: token.colorSuccessText }}>{formatPkr(v)}</Text>,
    },
    {
      title: 'Notes', key: 'notes', width: 70, align: 'center',
      render: (_, l) => (l.notes.length ? (
        <Tooltip title={<div>{l.notes.map((n) => <div key={n}>{n}</div>)}</div>}>
          <WarningOutlined style={{ color: token.colorWarning }} />
        </Tooltip>
      ) : null),
    },
    {
      title: '', key: 'act', width: 90, fixed: 'right',
      render: (_, l) => (
        <Space size={4}>
          {isDraft && canEdit && (
            <Tooltip title="Edit line"><Button size="small" icon={<EditOutlined />} onClick={() => openLineEdit(l)} /></Tooltip>
          )}
          {canExport && <Tooltip title="Print payslip"><Button size="small" icon={<PrinterOutlined />} onClick={() => doPrint([l])} /></Tooltip>}
        </Space>
      ),
    },
  ];

  const visibleLines = useMemo(() => {
    const q = lineSearch.trim().toLowerCase();
    const lines = detail?.lines ?? [];
    return q ? lines.filter((l) => `${l.employeeCode} ${l.employeeName} ${l.departmentName ?? ''}`.toLowerCase().includes(q)) : lines;
  }, [detail, lineSearch]);

  const canSeeTotals = runs.every(r => mayView(r.divisionId));
  const yearTotals = runs.reduce((acc, r) => ({
    gross: acc.gross + r.totals.gross,
    net: acc.net + r.totals.net,
    drafts: acc.drafts + (r.status === 'DRAFT' ? 1 : 0),
    approved: acc.approved + (r.status === 'APPROVED' ? 1 : 0),
  }), { gross: 0, net: 0, drafts: 0, approved: 0 });

  const linesWithNotes = (detail?.lines ?? []).filter((l) => l.notes.length).length;
  const yearOptions = Array.from({ length: 6 }, (_, i) => dayjs().year() - i).map((y) => ({ value: y, label: String(y) }));

  if (!isLoaded) return <Card loading />;
  if (!canView || scope.denied) return <Alert type="warning" showIcon message="You do not have permission to view payroll." description={MASKED_PAY} />;

  return (
    <div className="hr-records" style={{ fontVariantNumeric: 'tabular-nums' }}>
      <PageHeader
        icon={<CalculatorOutlined style={{ color: token.colorPrimary }} />}
        title="HR Payroll"
        subtitle="Monthly payroll by division: calculate, review, approve, post to the ledger and print payslips"
        showBreadcrumbs
      />

      <Tabs
        style={{ marginTop: token.marginSM }}
        onChange={(k) => { if (k === 'costing' && !costQuery) setCostQuery(draftCostQuery); }}
        items={[
          {
            key: 'runs',
            label: 'Payroll Runs',
            children: (
              <>
                <div className="erp-hr-kpi-grid" style={{ marginTop: 0 }}>
                  <KpiCard kpi={{ key: 'runs', icon: <CalculatorOutlined />, tone: 'info', label: `Runs in ${year}`, value: runs.length }} />
                  <KpiCard kpi={{ key: 'gross', icon: <CalculatorOutlined />, tone: 'muted', label: 'Gross Pay', value: canSeeTotals ? formatPkr(yearTotals.gross) : MASKED_PAY }} />
                  <KpiCard kpi={{ key: 'net', icon: <CalculatorOutlined />, tone: 'success', label: 'Net Pay', value: canSeeTotals ? formatPkr(yearTotals.net) : MASKED_PAY }} />
                  <KpiCard kpi={{ key: 'pending', icon: <WarningOutlined />, tone: 'warning', label: 'Awaiting Approval / Posting', value: `${yearTotals.drafts} / ${yearTotals.approved}` }} />
                </div>
                <Card
                  className="erp-section-card"
                  style={{ marginTop: token.marginSM }}
                  title="Payroll Runs"
                  extra={canCreate && (
                    <Button
                      type="primary" icon={<PlusOutlined />}
                      onClick={() => {
                        createForm.resetFields();
                        createForm.setFieldsValue({
                          period: dayjs().subtract(1, 'month'),
                          divisionId: runDivisions.find(d => d.id === scope.applied)?.id || preferredDivision(runDivisions),
                        });
                        setCreateOpen(true);
                      }}
                    >
                      New Payroll Run
                    </Button>
                  )}
                >
                  <HrFilterControls>
                    <Space wrap style={{ marginBottom: token.marginLG }}>
                      {divisionFilter(scope)}
                      <Select aria-label="Year" style={{ width: 110 }} value={draftYear} onChange={setDraftYear} options={yearOptions} />
                      <Select aria-label="Status" style={{ width: 150 }} allowClear placeholder="Status" value={draftStatus}
                        onChange={setDraftStatus}
                        options={(Object.keys(STATUS_LABEL) as PayrollRunStatus[]).map(s => ({ value: s, label: STATUS_LABEL[s] }))} />
                      <Button type="primary" disabled={!runsReady} onClick={() => {
                        scope.apply();
                        setYear(draftYear);
                        setStatus(draftStatus);
                      }}>Apply Filters</Button>
                      <Button aria-label="Refresh payroll runs" icon={<ReloadOutlined />} onClick={() => void loadRuns()} />
                    </Space>
                  </HrFilterControls>
                  {error && <Alert type="error" showIcon message={error} style={{ marginBottom: token.marginSM }} />}
                  <Table<PayrollRun> size="small" rowKey="id" columns={runColumns} dataSource={runs} loading={loading} scroll={{ x: 1300 }} pagination={{ pageSize: 24 }} />
                </Card>
              </>
            ),
          },
          {
            key: 'costing',
            label: 'Payroll Totals',
            children: (
              <Card
                className="erp-section-card"
                title="Payroll Cost by Period and Division"
              >
                <HrFilterControls>
                  <Space wrap style={{ marginBottom: token.marginLG }}>
                    {divisionFilter(costs)}
                    <DatePicker.RangePicker
                      picker="month"
                      value={costRange}
                      allowClear={false}
                      onChange={(v) => { if (v?.[0] && v?.[1]) setCostRange([v[0], v[1]]); }}
                    />
                    <Space size={4}><Switch size="small" checked={includeApproved} onChange={setIncludeApproved} /><Text>Include approved</Text></Space>
                    <Button type="primary" disabled={!runsReady} loading={costLoading} icon={<ReloadOutlined />} onClick={() => { costs.apply(); setCostQuery(draftCostQuery); }}>Apply Filters</Button>
                  </Space>
                </HrFilterControls>
                <Alert
                  type="info" showIcon style={{ marginBottom: token.marginSM }}
                  message="Period totals for salaries, overtime, and allowances in PKR."
                />
                <Table
                  size="small"
                  rowKey={(r) => r.runNo}
                  loading={costLoading}
                  dataSource={costRows}
                  pagination={false}
                  columns={[
                    { title: 'Period', dataIndex: 'period', width: 100 },
                    { title: 'Division', dataIndex: 'divisionName' },
                    { title: 'Run', dataIndex: 'runNo', width: 160 },
                    { title: 'Status', dataIndex: 'status', width: 100, render: (v: PayrollRunStatus) => <Tag style={statusStyles[v]}>{STATUS_LABEL[v]}</Tag> },
                    { title: 'Employees', dataIndex: 'employeeCount', align: 'right', width: 100 },
                    { title: 'Salaries', dataIndex: 'salaries', align: 'right', render: (v: number, row) => mayView(row.divisionId) ? formatPkr(v) : MASKED_PAY },
                    { title: 'Overtime', dataIndex: 'overtime', align: 'right', render: (v: number, row) => mayView(row.divisionId) ? formatPkr(v) : MASKED_PAY },
                    { title: 'Allowances & Benefits', dataIndex: 'allowances', align: 'right', render: (v: number, row) => mayView(row.divisionId) ? formatPkr(v) : MASKED_PAY },
                    { title: 'Total', dataIndex: 'total', align: 'right', render: (v: number, row) => <Text strong>{mayView(row.divisionId) ? formatPkr(v) : MASKED_PAY}</Text> },
                  ]}
                  summary={() => costRows.length > 0 && (
                    <Table.Summary.Row>
                      <Table.Summary.Cell index={0} colSpan={5}><Text strong>Total</Text></Table.Summary.Cell>
                      <Table.Summary.Cell index={5} align="right"><Text strong>{canSeeCosts ? formatPkr(costTotals.salaries) : MASKED_PAY}</Text></Table.Summary.Cell>
                      <Table.Summary.Cell index={6} align="right"><Text strong>{canSeeCosts ? formatPkr(costTotals.overtime) : MASKED_PAY}</Text></Table.Summary.Cell>
                      <Table.Summary.Cell index={7} align="right"><Text strong>{canSeeCosts ? formatPkr(costTotals.allowances) : MASKED_PAY}</Text></Table.Summary.Cell>
                      <Table.Summary.Cell index={8} align="right"><Text strong>{canSeeCosts ? formatPkr(costTotals.total) : MASKED_PAY}</Text></Table.Summary.Cell>
                    </Table.Summary.Row>
                  )}
                />
              </Card>
            ),
          },
        ]}
      />

      {/* New run */}
      <HrSheet
        document="Payroll Run"
        name="New Payroll Run"
        editing={false}
        open={createOpen && canCreate}
        onClose={() => setCreateOpen(false)}
        onSave={submitCreate}
        saveText="Calculate Payroll"
        saving={busy}
        width={800}
        height={520}
      >
        <HrSheetFrame form={createForm}>
          <h3>Payroll period</h3>
          <div className="sheet-fields">
            <DivisionField
              divisions={runDivisions}
              only={!canCreateUnassigned && runDivisions.length === 1 ? runDivisions[0].id : undefined}
              extra={canCreateUnassigned ? [{ value: UNASSIGNED, label: 'Employees without a division' }] : []}
            />
            <HrField name="period" label="Payroll Month" rules={[{ required: true, message: 'Select the payroll month' }]}>
              <DatePicker picker="month" format="MM/YYYY" placeholder="MM/YYYY" disabledDate={(d) => d.isAfter(dayjs(), 'month')} />
            </HrField>
            <Form.Item name="remarks" label="Remarks" className="fin-wide">
              <Input.TextArea rows={2} maxLength={2000} placeholder="Optional" />
            </Form.Item>
          </div>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
            Pulls base pay, allowances, approved overtime and active advance / loan installments. A month can be run only once per division.
          </Typography.Paragraph>
        </HrSheetFrame>
      </HrSheet>

      {/* Run detail */}
      <Drawer
        title={detail ? `${detail.runNo} — ${periodLabel(detail)} — ${detail.divisionName}` : 'Payroll'}
        open={Boolean(detail) || detailLoading}
        loading={detailLoading}
        onClose={() => setDetail(null)}
        width="92%"
        extra={detail && (
          <Space wrap>
            <Tag style={statusStyles[detail.status]}>{STATUS_LABEL[detail.status]}</Tag>
            {isDraft && canManageDraft && (
              <Button icon={<ReloadOutlined />} loading={busy} onClick={() => runAction('recalculate')}>Recalculate</Button>
            )}
            {isDraft && canManageDraft && (
              <Popconfirm title="Delete this draft payroll?" okText="Delete" okButtonProps={{ danger: true }} onConfirm={removeRun}>
                <Button danger icon={<DeleteOutlined />} loading={busy}>Delete</Button>
              </Popconfirm>
            )}
            {isDraft && canApprove && (
              <Popconfirm title="Approve this payroll? Lines will be locked." okText="Approve" onConfirm={() => runAction('approve')}>
                <Button type="primary" icon={<CheckOutlined />} loading={busy}>Approve</Button>
              </Popconfirm>
            )}
            {detail.status === 'APPROVED' && canApprove && (
              <Popconfirm title="Remove approval and return this payroll to draft?" okText="Return to Draft" onConfirm={() => runAction('reopen')}>
                <Button icon={<RollbackOutlined />} loading={busy}>Return to Draft</Button>
              </Popconfirm>
            )}
            {detail.status === 'APPROVED' && canApprove && (
              <Popconfirm
                title="Post this payroll to the general ledger?"
                description="Advance installments are recovered and a journal is created. This cannot be undone."
                okText="Post" onConfirm={() => runAction('post')}
              >
                <Button type="primary" icon={<SendOutlined />} loading={busy}>Post to Ledger</Button>
              </Popconfirm>
            )}
            {canExport && (
              <Button icon={<FileExcelOutlined />} loading={exporting} onClick={() => void exportRun(detail.id)}>Export Excel</Button>
            )}
            {canExport && <Button icon={<PrinterOutlined />} onClick={() => doPrint(detail.lines)} disabled={!detail.lines.length}>Print Payslips</Button>}
          </Space>
        )}
      >
        {detail && (
          <>
            <Descriptions size="small" bordered column={{ xs: 1, sm: 2, lg: 4 }}>
              <Descriptions.Item label="Employees">{detail.employeeCount}</Descriptions.Item>
              <Descriptions.Item label="Basic">{formatPkr(detail.totals.basic)}</Descriptions.Item>
              <Descriptions.Item label="Allowances">{formatPkr(detail.totals.allowances)}</Descriptions.Item>
              <Descriptions.Item label="Overtime">{formatPkr(detail.totals.overtime)}</Descriptions.Item>
              <Descriptions.Item label="Other Earnings">{formatPkr(detail.totals.otherEarnings)}</Descriptions.Item>
              <Descriptions.Item label="Gross Pay">{formatPkr(detail.totals.gross)}</Descriptions.Item>
              <Descriptions.Item label="Advance / Loan Recovery">{formatPkr(detail.totals.advanceDeductions)}</Descriptions.Item>
              <Descriptions.Item label="Other Deductions">{formatPkr(detail.totals.otherDeductions)}</Descriptions.Item>
              <Descriptions.Item label="Net Pay"><Text strong>{formatPkr(detail.totals.net)}</Text></Descriptions.Item>
              <Descriptions.Item label="Calculated At">{pktTimestamp(detail.audit.calculatedAt)}</Descriptions.Item>
              <Descriptions.Item label="Approved At">{pktTimestamp(detail.audit.approvedAt)}</Descriptions.Item>
              <Descriptions.Item label="Posted At">{pktTimestamp(detail.audit.postedAt)}</Descriptions.Item>
              <Descriptions.Item label="Prepared By">{detail.audit.createdBy ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="Approved By">{detail.audit.approvedBy ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="Journal">{detail.journalNumber ?? '—'}</Descriptions.Item>
            </Descriptions>
            {detail.status !== 'DRAFT' && (
              <Alert
                type={detail.status === 'POSTED' ? 'success' : 'info'} showIcon style={{ marginTop: token.marginSM }}
                message={detail.status === 'POSTED'
                  ? `Posted to the ledger${detail.journalNumber ? ` as ${detail.journalNumber}` : ''}. This payroll is final.`
                  : 'Approved: lines are locked. Return to draft to make changes, or post to the ledger.'}
              />
            )}
            {isDraft && linesWithNotes > 0 && (
              <Alert
                type="warning" showIcon style={{ marginTop: token.marginSM }}
                message={`${linesWithNotes} employee line(s) need review — hover the warning icon for details.`}
              />
            )}
            <Space style={{ margin: `${token.marginSM}px 0` }}>
              <Input.Search placeholder="Search employee" allowClear value={lineSearch} onChange={(e) => setLineSearch(e.target.value)} style={{ width: 240 }} />
            </Space>
            <Table<PayrollLine>
              size="small"
              rowKey="id"
              columns={lineColumns}
              dataSource={visibleLines}
              scroll={{ x: 1800 }}
              pagination={{ pageSize: 50, showSizeChanger: true }}
            />
          </>
        )}
      </Drawer>

      {/* Line edit */}
      <HrSheet
        document="Payroll Line"
        name={editLine ? `${editLine.employeeName} · [${editLine.employeeCode}]` : ''}
        editing
        open={Boolean(editLine)}
        onClose={() => setEditLine(null)}
        onSave={saveLine}
        saveText="Save"
        saving={busy}
        height={640}
      >
        {editLine && (
          <HrSheetFrame form={lineForm}>
            <h3>Saved pay · {PAY_TYPE_LABELS[editLine.payType]}</h3>
            <PkrTotals
              items={[
                { label: 'Base rate', value: formatPkr(editLine.baseRate) },
                { label: 'Gross pay', value: formatPkr(editLine.grossPay) },
                { label: 'Deductions', value: formatPkr(editLine.totalDeductions) },
                { label: 'Net pay', value: formatPkr(editLine.netPay) },
              ]}
            />
            <div className="sheet-note">These figures are recalculated when you save.</div>
            <h3>Adjustments</h3>
            <div className="sheet-fields">
              {editLine.payType === 'PIECE_RATE' ? (
                <HrField name="units" label="Units Produced" className="fin-wide" rules={[{ required: true, message: 'Enter the units produced' }]}>
                  <InputNumber min={0} precision={2} />
                </HrField>
              ) : (
                <HrField
                  name="paidDays"
                  className="fin-wide"
                  label={`Paid Days (of ${editLine.workingDays.toFixed(2)})`}
                  rules={[{ required: true, message: 'Enter the paid days' }]}
                >
                  <InputNumber min={0} max={editLine.payType === 'MONTHLY' ? editLine.workingDays : 31} precision={2} step={0.5} />
                </HrField>
              )}
              <Form.Item name="otherEarnings" label="Other Earnings (PKR)">
                <InputNumber min={0} precision={2} />
              </Form.Item>
              <Form.Item name="otherDeductions" label="Other Deductions (PKR)">
                <InputNumber min={0} precision={2} />
              </Form.Item>
              <Form.Item name="remarks" label="Remarks" className="fin-wide">
                <Input maxLength={255} placeholder="Optional" />
              </Form.Item>
            </div>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
              Advance and loan installments are reduced automatically if needed so net pay never goes below zero.
            </Typography.Paragraph>
          </HrSheetFrame>
        )}
      </HrSheet>
    </div>
  );
};

export default Payroll;
