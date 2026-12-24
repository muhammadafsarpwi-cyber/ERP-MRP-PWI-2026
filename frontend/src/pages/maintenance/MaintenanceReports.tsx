import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, App as AntApp, Button, Card, Col, Dropdown, Input, Row, Select, Space, Switch, Table, Tag, Tooltip, Typography, theme,
} from 'antd';
import {
  BarChartOutlined,
  BuildOutlined,
  ClearOutlined,
  ClockCircleOutlined,
  DollarCircleOutlined,
  DownloadOutlined,
  FilterOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
  RiseOutlined,
  ScanOutlined,
  ScheduleOutlined,
  SearchOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import { useNavigate } from 'react-router-dom';
import { LoadingState } from '../../components/shared';
import { usePermission } from '../../hooks/usePermission';
import { label, OrgOption } from './jobCards.types';
import { formatHoursMinutes } from './machineShiftPlan';
import { formatPkr } from './jobCardCost';
import { exportSheets, type Cell, type Mode, type Sheet } from '../../components/maintenanceDashboard/report';
import { useHeaderActions } from '../../components/layout/headerActionsStore';
import { useMaintenanceHierarchy, divisionLabel, sectionLabel, departmentLabel } from './useMaintenanceHierarchy';
import { panelCard, shadowSm, TYPE_COLORS } from './maintTheme';
import './maintTheme.css';

const { Text } = Typography;

const JOB_CARDS_BASE = '/master-data/maintenance/job-cards';
type Any = Record<string, any>;

const ALL = '__all__';
const ALL_OPTION = { value: ALL, label: 'All' };

const formatDuration = (minutes: number | null | undefined): string => {
  if (minutes === null || minutes === undefined || minutes < 0) return 'Insufficient data';
  return formatHoursMinutes(minutes);
};

const formatPct = (value: number | null | undefined): string => {
  if (value === null || value === undefined || value < 0) return 'Insufficient data';
  return `${Math.round(value)}%`;
};

const formatMoney = (value: number | null | undefined): string => {
  if (value === null || value === undefined || value < 0) return 'Insufficient data';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'PKR', maximumFractionDigits: 0 }).format(value);
};

const metricValue = (minutes: number | null | undefined): string => {
  if (minutes === null || minutes === undefined || minutes < 0) return 'Insufficient data';
  return formatDuration(Math.round(minutes));
};

const kpiNumber = (value: number | null | undefined): string => {
  if (value === null || value === undefined || value < 0) return 'Insufficient data';
  return String(value);
};

const machineOptionLabel = (m: OrgOption): string => {
  const number = m.machineNumber || m.machineCode || m.machineId || '';
  const name = m.name || m.machineName || number;
  return number && name && number !== name ? `${number} — ${name}` : (number || name || 'Unnamed machine');
};

const KpiCard: React.FC<{ label: string; value: React.ReactNode; icon: React.ReactNode; color: string; hint?: string }> = ({ label: kpiLabel, value, icon, color, hint }) => (
  <div style={{
    display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px',
    border: `1px solid var(--theme-border)`, borderLeft: `3px solid ${color}`,
    background: 'var(--theme-surface)', borderRadius: 4, height: '100%',
  }}>
    <div style={{ width: 34, height: 34, borderRadius: 4, background: 'color-mix(in srgb, ' + color + ' 12%, transparent)', color, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontSize: 16 }}>{icon}</div>
    <div style={{ lineHeight: 1.15, minWidth: 0 }}>
      <div style={{ fontSize: 20, fontVariantNumeric: 'tabular-nums', fontWeight: 700, color: 'var(--theme-text)', whiteSpace: 'nowrap' }}>{value}</div>
      <div style={{ fontSize: 11, color: 'var(--theme-text-muted)', textTransform: 'uppercase', letterSpacing: '.03em', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
        {kpiLabel}
        {hint ? <Tooltip title={hint}><InfoCircleOutlined style={{ fontSize: 11, cursor: 'help' }} /></Tooltip> : null}
      </div>
    </div>
  </div>
);

const PanelSection: React.FC<{ title: string; extra?: React.ReactNode; children: React.ReactNode }> = ({ title, extra, children }) => (
  <Card
    size="small"
    title={<span style={{ fontSize: 13, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.02em', color: 'var(--theme-text)' }}>{title}</span>}
    extra={extra}
    style={{ ...panelCard, marginBottom: 0, boxShadow: shadowSm }}
    styles={{ body: { paddingTop: 12 } }}
  >
    {children}
  </Card>
);

type MonthlyRecord = {
  month: string;
  opened: number;
  closed: number;
  plannedDowntimeMinutes: number;
  unplannedDowntimeMinutes: number;
  cost: number | null;
};

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type Metric = 'downtime' | 'cost';

function MonthlyPerformance({ records, compare, setCompare, metric, setMetric }: {
  records: MonthlyRecord[];
  compare: boolean;
  setCompare: (value: boolean) => void;
  metric: Metric;
  setMetric: (value: Metric) => void;
}) {
  const { token } = theme.useToken();
  const year = Number(new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone: 'Asia/Karachi' }).format(new Date()));
  const byMonth = new Map(records.map(record => [record.month, record]));
  const value = (key: string) => {
    const record = byMonth.get(key);
    if (!record) return null;
    if (metric === 'cost') return record.cost;
    const minutes = record.plannedDowntimeMinutes + record.unplannedDowntimeMinutes;
    // Empty buckets are zero-filled by the trends service.
    return record.opened || record.closed || minutes ? minutes : null;
  };
  const data = months.map((month, i) => {
    const suffix = '-' + String(i + 1).padStart(2, '0');
    return { month, current: value(year + suffix), previous: value((year - 1) + suffix) };
  });
  const best = data.filter(row => row.current != null).sort((a, b) => a.current! - b.current!)[0];
  const format = (v: number) => metric === 'cost' ? formatPkr(v) : formatHoursMinutes(v);
  const hasPrevious = data.some(row => row.previous != null);
  const series = [{ key: 'current', label: 'This Year · ' + year, color: token.colorPrimary },
    ...(compare ? [{ key: 'previous', label: 'Last Year · ' + (year - 1), color: token.colorTextTertiary }] : [])];
  return (
    <Card style={{ ...panelCard, marginBottom: token.marginLG, fontVariantNumeric: 'tabular-nums' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: token.marginLG }}>
        <strong style={{ fontSize: token.fontSizeLG, marginInlineEnd: 'auto' }}>Monthly Maintenance</strong>
        {best && <span role="status" style={{ background: token.colorPrimaryBg, color: token.colorPrimaryText,
          border: '1px solid ' + token.colorPrimaryBorder, padding: '6px 12px', borderRadius: token.borderRadiusLG }}>
          Best Month · <strong>{best.month} {year} · {format(best.current!)}</strong>
          {metric === 'downtime' ? ' downtime' : ' in parts'}
        </span>}
        <Select aria-label="Monthly metric" value={metric} onChange={setMetric} style={{ width: 168 }}
          options={[{ value: 'downtime', label: 'Downtime (min)' }, { value: 'cost', label: 'Parts Cost (PKR)' }]} />
        <Space><Switch id="maintenance-compare-year" aria-label="Compare Last Year" checked={compare} onChange={setCompare} />
          <label htmlFor="maintenance-compare-year" style={{ cursor: 'pointer', fontWeight: 600 }}>Compare Last Year</label>
        </Space>
      </div>
      <Space wrap size={token.marginLG} style={{ marginBlock: token.marginMD, color: token.colorTextSecondary }}>
        {series.map(item => <span key={item.key}><span aria-hidden style={{ display: 'inline-block',
          background: item.color, width: 10, height: 10, borderRadius: 3, marginInlineEnd: 6 }} />{item.label}</span>)}
        {compare && !hasPrevious && <span>No records for last year</span>}
        {!best && hasPrevious && compare && <span>No records for this year</span>}
      </Space>
      {best || (compare && hasPrevious) ? (
        <ResponsiveContainer width="100%" height={232}>
          <BarChart data={data} barGap={3} margin={{ top: 24, right: 8 }}>
            <CartesianGrid vertical={false} stroke={token.colorBorderSecondary} />
            {best && <ReferenceLine x={best.month} stroke={token.colorPrimaryBorderHover} strokeDasharray="4 4"
              label={{ value: 'Best', position: 'top', fill: token.colorPrimaryText, fontSize: token.fontSizeSM, fontWeight: 600 }} />}
            <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fill: token.colorTextSecondary, fontSize: token.fontSizeSM }} />
            <YAxis tickLine={false} axisLine={false} allowDecimals={false} tick={{ fill: token.colorTextSecondary, fontSize: token.fontSizeSM }}
              tickFormatter={n => Number(n).toLocaleString('en-US', { notation: 'compact' })} />
            <ChartTooltip cursor={{ fill: token.colorFillAlter }} formatter={v => format(Number(v))}
              contentStyle={{ background: token.colorBgElevated, borderColor: token.colorBorderSecondary, borderRadius: token.borderRadiusLG }}
              itemStyle={{ color: token.colorText }} />
            {series.map(item => <Bar key={item.key} dataKey={item.key} name={item.label} fill={item.color}
              radius={[4, 4, 0, 0]} maxBarSize={40} isAnimationActive={false} />)}
          </BarChart>
        </ResponsiveContainer>
      ) : <div>No monthly records for this year.</div>}
    </Card>
  );
}

export const MaintenanceReports: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const { user, can } = usePermission();
  const navigate = useNavigate();
  const defaultCompanyId = user?.defaultCompanyId as string | undefined;

  const [machines, setMachines] = useState<OrgOption[]>([]);
  const [divisionId, setDivisionId] = useState<string | undefined>(undefined);
  const [sectionId, setSectionId] = useState<string | undefined>(undefined);
  const [departmentId, setDepartmentId] = useState<string | undefined>(undefined);
  const [machineId, setMachineId] = useState<string | undefined>(undefined);
  const [searchInput, setSearchInput] = useState('');
  const [applied, setApplied] = useState<Record<string, string | undefined>>({});
  const [scope, setScope] = useState('All Machines');
  const [records, setRecords] = useState<MonthlyRecord[] | null>(null);
  const [compare, setCompare] = useState(false);
  const [metric, setMetric] = useState<Metric>('downtime');
  const [kpiLoading, setKpiLoading] = useState(false);
  const [showFilters, setShowFilters] = useState(false);

  const [reports, setReports] = useState<Any | null>(null);
  const [kpi, setKpi] = useState<Any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const canReports = can('maintenance.reports.view');
  const canView = can('maintenance.job_card.view');

  const { divisions, sections, departments } = useMaintenanceHierarchy(defaultCompanyId, divisionId, sectionId);

  const machinesReq = useRef(0);
  useEffect(() => {
    if (!defaultCompanyId) { setMachines([]); return; }
    const reqId = ++machinesReq.current;
    setMachines([]);
    const params: Record<string, string | number> = { limit: 1000, sortBy: 'machineCode', sortDir: 'ASC' };
    if (divisionId) params.divisionId = divisionId;
    if (sectionId) params.sectionId = sectionId;
    if (departmentId) params.departmentId = departmentId;
    apiService.get<any>('/machines', params)
      .then(r => { if (machinesReq.current !== reqId) return; setMachines((r?.data || r || []).filter((m: any) => m && m.id)); })
      .catch(() => { if (machinesReq.current === reqId) setMachines([]); });
  }, [defaultCompanyId, divisionId, sectionId, departmentId]);

  const onDivisionChange = (value?: string) => { setDivisionId(value || undefined); setSectionId(undefined); setDepartmentId(undefined); setMachineId(undefined); };
  const onSectionChange = (value?: string) => { setSectionId(value || undefined); setDepartmentId(undefined); setMachineId(undefined); };
  const onDepartmentChange = (value?: string) => { setDepartmentId(value || undefined); setMachineId(undefined); };
  const onMachineChange = (value?: string) => { setMachineId(value || undefined); };
  const clearAllFilters = () => { setDivisionId(undefined); setSectionId(undefined); setDepartmentId(undefined); setMachineId(undefined); };

  const loadReq = useRef(0);
  const load = useCallback(async () => {
    if (!defaultCompanyId) { setError('No default company is assigned to your account. Contact your administrator to set a default company.'); setLoading(false); return; }
    const reqId = ++loadReq.current;
    setLoading(true); setError('');
    const query = { companyId: defaultCompanyId, ...applied };
    setKpi(null);
    setKpiLoading(false);
    try {
      const [reportsRes, trends] = await Promise.all([
        canReports ? apiService.get<Any>(JOB_CARDS_BASE + '/reports', query) : null,
        canView ? apiService.get<{ months: MonthlyRecord[] }>(JOB_CARDS_BASE + '/kpi-trends', { ...query, months: 24 })
          .catch(() => null) : null,
      ]);
      if (loadReq.current !== reqId) return;
      setReports(reportsRes);
      setRecords(trends?.months ?? null);
    } catch (e) {
      if (loadReq.current !== reqId) return;
      const response = (e as { response?: { data?: { message?: string | string[] } } })?.response;
      const msg = response?.data?.message;
      setError(Array.isArray(msg) ? msg[0] || 'Unable to load reports.' : msg || 'Unable to load reports.');
    } finally {
      if (loadReq.current === reqId) setLoading(false);
    }
  }, [defaultCompanyId, applied, canView, canReports]);

  useEffect(() => { void load(); }, [load]);

  const loadKpis = async () => {
    const request = loadReq.current;
    setKpiLoading(true);
    try {
      const result = await apiService.get<Any>(JOB_CARDS_BASE + '/chart-data', { companyId: defaultCompanyId, ...applied });
      if (request === loadReq.current) setKpi(result);
    } catch {
      if (request === loadReq.current) message.error('Unable to load maintenance KPIs.');
    } finally {
      if (request === loadReq.current) setKpiLoading(false);
    }
  };

  const hasActiveFilters = !!(divisionId || sectionId || departmentId || machineId || searchInput);

  const topProblemColumns: ColumnsType<Any> = [
    { title: 'Machine', key: 'machine', render: (_: any, r: Any) => <Space size={4}><Typography.Text strong>{r.machineCode || '—'}</Typography.Text><Text type="secondary">{r.machineName || ''}</Text></Space> },
    { title: 'Total Jobs', dataIndex: 'jobCount', sorter: (a: Any, b: Any) => Number(a.jobCount) - Number(b.jobCount), defaultSortOrder: 'descend' as const, render: (v: string) => Number(v) || 0 },
    { title: 'Approved', dataIndex: 'approvedCount', render: (v: string) => Number(v) || 0 },
    { title: 'Total Downtime', dataIndex: 'totalDowntime', render: (v: string) => (Number(v) ? formatDuration(Number(v)) : '—') },
  ];

  const downtimeByTypeColumns: ColumnsType<Any> = [
    { title: 'Maintenance Type', dataIndex: 'type', render: (v: string) => <Tag color={TYPE_COLORS[v] || 'default'}>{label(v)}</Tag> },
    { title: 'Count', dataIndex: 'count', render: (v: string) => Number(v) || 0 },
    { title: 'Avg Duration', dataIndex: 'avgDowntime', render: (v: string) => (Number(v) ? formatDuration(Number(v)) : '—') },
    { title: 'Total Downtime', dataIndex: 'totalDowntime', render: (v: string) => (Number(v) ? formatDuration(Number(v)) : '—') },
  ];

  const mtbfColumns: ColumnsType<Any> = [
    { title: 'Machine', key: 'machine', render: (_: any, r: Any) => <Typography.Text strong>{r.machineName || r.machineId || '—'}</Typography.Text> },
    { title: 'Approved Jobs', dataIndex: 'totalJobs', render: (v: string) => Number(v) || 0 },
  ];

  const costColumns: ColumnsType<Any> = [
    { title: 'Machine', key: 'machine', render: (_: any, r: Any) => <Space size={4}><Typography.Text strong>{r.machineCode || '—'}</Typography.Text><Text type="secondary">{r.machineName || ''}</Text></Space> },
    { title: 'Job Cards with Parts', dataIndex: 'jobCount', align: 'right', render: (v: string) => Number(v) || 0 },
    { title: 'Total Parts Cost', dataIndex: 'partsCost', align: 'right', sorter: (a: Any, b: Any) => Number(a.partsCost) - Number(b.partsCost), render: (v: number) => <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{formatPkr(v)}</strong> },
  ];
  const costTotal = (reports?.costByMachine || []).reduce((sum: number, r: Any) => sum + Number(r.partsCost || 0), 0);

  const applyFilters = () => {
    const search = searchInput.trim() || undefined;
    const picked = (list: OrgOption[], id: string | undefined, text: (o: OrgOption) => string) => {
      const option = list.find(x => x.id === id);
      return option ? text(option) : '';
    };
    setScope([picked(divisions, divisionId, divisionLabel), picked(sections, sectionId, sectionLabel),
      picked(departments, departmentId, departmentLabel), picked(machines, machineId, machineOptionLabel),
      search && 'Search: ' + search].filter(Boolean).join(' · ') || 'All Machines');
    setApplied({ divisionId, sectionId, departmentId, machineId, search });
  };

  const exportReport = async (mode: Mode) => {
    const total = (rows: Cell[][], i: number) => rows.reduce((sum, r) => sum + Number(r[i] || 0), 0);
    const n = (v: unknown) => Number(Number(v || 0).toFixed(2));
    const hours = (minutes: unknown) => n(Number(minutes || 0) / 60);
    const cost: Cell[][] = (reports?.costByMachine || []).map((r: Any) => [r.machineCode || '—', r.machineName || '', n(r.jobCount), n(r.partsCost)]);
    const problem: Cell[][] = (reports?.topProblemMachines || []).map((r: Any) => [r.machineCode || '—', r.machineName || '', n(r.jobCount), n(r.approvedCount), hours(r.totalDowntime)]);
    const types: Cell[][] = (reports?.downtimeByType || []).map((r: Any) => [label(r.type), n(r.count), hours(r.avgDowntime), hours(r.totalDowntime)]);
    const sheets: Sheet[] = [
      { name: 'Maintenance Cost', columns: ['Machine Code', 'Machine', 'Job Cards with Parts', 'Total Parts Cost (PKR)'], rows: cost, totals: [['Total', '', total(cost, 2), n(total(cost, 3))]] },
      { name: 'Top Problem Machines', columns: ['Machine Code', 'Machine', 'Total Jobs', 'Approved', 'Total Downtime (h)'], rows: problem, totals: [['Total', '', total(problem, 2), total(problem, 3), n(total(problem, 4))]] },
      { name: 'Downtime by Type', columns: ['Maintenance Type', 'Count', 'Avg Duration (h)', 'Total Downtime (h)'], rows: types, totals: [['Total', total(types, 1), '', n(total(types, 3))]] },
    ];
    if (records?.length) {
      const monthly: Cell[][] = records.filter(r => r.opened || r.closed || r.plannedDowntimeMinutes || r.unplannedDowntimeMinutes || r.cost != null)
        .map(r => [r.month, r.plannedDowntimeMinutes + r.unplannedDowntimeMinutes, r.cost ?? '']);
      sheets.push({ name: 'Monthly Maintenance', columns: ['Month', 'Downtime (min)', 'Parts Cost (PKR)'],
        rows: monthly, totals: [['Total', total(monthly, 1), n(total(monthly, 2))]] });
    }
    const generated = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()).replace(',', '');
    try {
      await exportSheets(mode, sheets, `${scope} · Generated ${generated} PKT`, 'Maintenance Reports', 'maintenance-reports');
    } catch {
      message.error('The report could not be exported. Try again.');
    }
  };

  const kpiCards = useMemo(() => kpi ? [
    <KpiCard key="mttr" label="MTTR" value={metricValue(kpi.mttrMinutes)} icon={<ToolOutlined />} color={token.colorPrimary} hint="Mean Time To Repair — average active repair duration for completed repair jobs." />,
    <KpiCard key="mtbf" label="MTBF" value={metricValue(kpi.mtbfMinutes)} icon={<ClockCircleOutlined />} color={token.colorPrimary} hint="Mean Time Between Failures — average interval between consecutive breakdown occurrences per machine." />,
    <KpiCard key="mpbf" label="MPBF" value={metricValue(kpi.mpbfMinutes)} icon={<ThunderboltOutlined />} color={token.colorPrimary} hint="Mean Period Between Failures — average interval between consecutive breakdown completions per machine." />,
    <KpiCard key="avail" label="Availability %" value={formatPct(kpi.availabilityPercent)} icon={<RiseOutlined />} color={token.colorPrimary} hint="Availability = (observed window − unplanned downtime) ÷ observed window × 100." />,
    <KpiCard key="downtime" label="Total Downtime" value={metricValue(kpi.totalDowntimeMinutes)} icon={<WarningOutlined />} color={token.colorPrimary} hint={`Planned: ${metricValue(kpi.plannedDowntimeMinutes)} | Unplanned: ${metricValue(kpi.unplannedDowntimeMinutes)}`} />,
    <KpiCard key="breakdown" label="Breakdown Count" value={kpiNumber(kpi.breakdownJobs)} icon={<BuildOutlined />} color={token.colorPrimary} hint="Breakdown / emergency / corrective events in scope." />,
    <KpiCard key="pm" label="PM Compliance %" value={formatPct(kpi.pmCompliancePercent)} icon={<ScheduleOutlined />} color={token.colorPrimary} hint="Completed on-time PMs ÷ total scheduled PMs × 100." />,
    <KpiCard key="cost" label="Maintenance Cost" value={formatMoney(kpi.maintenanceCost)} icon={<DollarCircleOutlined />} color={token.colorPrimary} hint="Total cost of the parts recorded on job cards (PKR). Labour is not costed." />,
  ] : null, [kpi, token.colorPrimary]);

  const { setHeaderActions, clearHeaderActions } = useHeaderActions.getState();
  useEffect(() => {
    setHeaderActions([
      { key: 'refresh', node: (<Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>Refresh</Button>) },
      ...(canReports && reports
        ? [{
            key: 'export',
            node: (
              <Dropdown
                trigger={['click']}
                disabled={loading || !!error}
                menu={{
                  items: [
                    { key: 'excel', label: 'Export Excel' },
                    { key: 'pdf', label: 'Export PDF' },
                    { key: 'print', label: 'Print View' },
                  ],
                  onClick: ({ key }) => void exportReport(key as Mode),
                }}
              >
                <Button icon={<DownloadOutlined />} disabled={loading || !!error}>Export</Button>
              </Dropdown>
            ),
          }]
        : []),
      ...(canReports
        ? [{
            key: 'open-job-cards',
            node: (
              <Button type="primary" icon={<BarChartOutlined />} onClick={() => navigate('/maintenance/job-cards')}>
                View Job Cards
              </Button>
            ),
          }]
        : []),
    ]);
    return () => clearHeaderActions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setHeaderActions, clearHeaderActions, load, loading, error, navigate, canReports, reports, scope, records]);

  const hasReportData = !!(reports?.topProblemMachines?.length || reports?.downtimeByType?.length || reports?.mtbfByMachine?.length || reports?.costByMachine?.length);

  return (
    <div>
      <Card styles={{ body: { padding: '16px 24px' } }} style={{ ...panelCard, marginBottom: 12 }}>
        <Row gutter={[8, 12]} align="middle">
          <Col>
            <Button icon={<FilterOutlined />} onClick={() => setShowFilters(v => !v)} type={showFilters ? 'primary' : 'default'}>
              <Text style={{ color: showFilters ? 'var(--theme-on-accent)' : undefined }}>Filters</Text>
            </Button>
          </Col>
          <Col flex="auto" />
          <Col style={{ minWidth: 220, flex: '1 1 260px' }}>
            <Input
              allowClear
              prefix={<SearchOutlined style={{ color: 'var(--theme-text-muted)' }} />}
              placeholder="Search machines, codes, complaints..."
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              style={{ width: '100%' }}
            />
          </Col>
          {hasActiveFilters && <Col><Button type="text" icon={<ClearOutlined />} onClick={() => { clearAllFilters(); setSearchInput(''); }}>Clear</Button></Col>}
          <Col><Button type="primary" onClick={applyFilters} loading={loading}>Apply Filters</Button></Col>
        </Row>
        {showFilters && (
          <div style={{ marginTop: 12, borderTop: '1px solid var(--theme-border)', paddingTop: 16 }}>
            <Row gutter={[12, 12]}>
              <Col xs={24} sm={12} md={8} lg={6}>
                <Select showSearch aria-label="Reports Filter Division" placeholder="All Divisions ▼" value={divisionId || ALL}
                  onChange={(v) => onDivisionChange(v === ALL ? undefined : v)} optionFilterProp="label"
                  filterOption={(input, option) => ((option?.label as string) || '').toLowerCase().includes(input.toLowerCase())}
                  options={[ALL_OPTION, ...divisions.map(d => ({ value: d.id, label: divisionLabel(d) }))]} style={{ width: '100%', minWidth: 140 }} />
              </Col>
              <Col xs={24} sm={12} md={8} lg={6}>
                <Select showSearch aria-label="Reports Filter Section" placeholder="All Sections ▼" value={sectionId || ALL}
                  onChange={(v) => onSectionChange(v === ALL ? undefined : v)} disabled={!divisionId} optionFilterProp="label"
                  filterOption={(input, option) => ((option?.label as string) || '').toLowerCase().includes(input.toLowerCase())}
                  options={[ALL_OPTION, ...sections.map(s => ({ value: s.id, label: sectionLabel(s) }))]} style={{ width: '100%', minWidth: 140 }} />
              </Col>
              <Col xs={24} sm={12} md={8} lg={6}>
                <Select showSearch aria-label="Reports Filter Department" placeholder="All Departments ▼" value={departmentId || ALL}
                  onChange={(v) => onDepartmentChange(v === ALL ? undefined : v)} disabled={!sectionId} optionFilterProp="label"
                  filterOption={(input, option) => ((option?.label as string) || '').toLowerCase().includes(input.toLowerCase())}
                  options={[ALL_OPTION, ...departments.map(d => ({ value: d.id, label: departmentLabel(d) }))]} style={{ width: '100%', minWidth: 140 }} />
              </Col>
              <Col xs={24} sm={12} md={8} lg={6}>
                <Select showSearch aria-label="Reports Filter Machine Number" placeholder="All Machine Numbers ▼" value={machineId || ALL}
                  onChange={(v) => onMachineChange(v === ALL ? undefined : v)} optionFilterProp="label"
                  filterOption={(input, option) => ((option?.label as string) || '').toLowerCase().includes(input.toLowerCase())}
                  options={[ALL_OPTION, ...machines.map(m => ({ value: m.id, label: machineOptionLabel(m), title: machineOptionLabel(m) }))]} style={{ width: '100%', minWidth: 140 }}
                  suffixIcon={<ScanOutlined style={{ color: 'var(--theme-text-muted)' }} />} />
              </Col>
            </Row>
          </div>
        )}
      </Card>

      {!defaultCompanyId && !loading && (
        <Alert type="warning" showIcon message="No default company" description="No default company is assigned to your account. Reports cannot be loaded." style={{ marginBottom: 16 }} />
      )}

      {loading && <LoadingState tip="Loading maintenance reports…" />}

      {!loading && error && (
        <Alert type="error" showIcon message="Unable to load reports" description={error} action={<Button size="small" onClick={() => void load()}>Retry</Button>} style={{ borderRadius: 6 }} />
      )}

      {!loading && !error && !canReports && !canView && (
        <Alert type="warning" showIcon message="Insufficient permission" description="You need maintenance reports or job card view permission to view maintenance reports." style={{ borderRadius: 6 }} />
      )}

{!error && (
        <>
          {!loading && canView && (
            <>
              {records ? <MonthlyPerformance records={records} compare={compare} setCompare={setCompare} metric={metric} setMetric={setMetric} /> :
                <Alert type="warning" message="Monthly maintenance trends are unavailable." style={{ marginBottom: token.marginLG }} />}
              {!kpiCards && <Button onClick={loadKpis} loading={kpiLoading} style={{ marginBottom: token.marginLG }}>Show All-Time KPIs</Button>}
            </>
          )}
          {!loading && kpiCards && (
            <div className="maint-kpi-grid" style={{ marginBottom: 12 }}>
              {kpiCards}
            </div>
          )}

          <Row gutter={[24, 24]}>
            <Col xs={24} lg={12}>
              <PanelSection title="Top Problem Machines">
                {loading ? <Text type="secondary">Loading…</Text> : (reports?.topProblemMachines?.length ? (
                  <Table rowKey="machineId" columns={topProblemColumns} dataSource={reports.topProblemMachines} pagination={false} size="small" scroll={{ x: 560 }} />
                ) : <Text type="secondary">No machine-reported downtime data in scope.</Text>)}
              </PanelSection>
            </Col>
            <Col xs={24} lg={12}>
              <PanelSection title="Downtime by Maintenance Type">
                {loading ? <Text type="secondary">Loading…</Text> : (reports?.downtimeByType?.length ? (
                  <Table rowKey="type" columns={downtimeByTypeColumns} dataSource={reports.downtimeByType} pagination={false} size="small" scroll={{ x: 480 }} />
                ) : <Text type="secondary">No downtime-by-type data in scope.</Text>)}
              </PanelSection>
            </Col>
          </Row>

          <div style={{ marginTop: 12 }}>
            <PanelSection title="Maintenance Cost by Machine">
              {loading ? <Text type="secondary">Loading…</Text> : reports?.costByMachine?.length ? (
                <Table
                  rowKey="machineId"
                  columns={costColumns}
                  dataSource={reports.costByMachine}
                  pagination={false}
                  size="small"
                  scroll={{ x: 480 }}
                  summary={() => (
                    <Table.Summary.Row>
                      <Table.Summary.Cell index={0} colSpan={2}><strong>Total</strong></Table.Summary.Cell>
                      <Table.Summary.Cell index={2} align="right"><strong style={{ fontVariantNumeric: 'tabular-nums' }}>{formatPkr(costTotal)}</strong></Table.Summary.Cell>
                    </Table.Summary.Row>
                  )}
                />
              ) : <Text type="secondary">No parts cost is recorded on job cards in this selection.</Text>}
            </PanelSection>
          </div>

          <div style={{ marginTop: 12 }}>
            <PanelSection title="MTBF by Machine (Approved)">
              {reports?.mtbfByMachine?.length ? (
                <Table rowKey="machineId" columns={mtbfColumns} dataSource={reports.mtbfByMachine} pagination={false} size="small" scroll={{ x: 380 }} />
              ) : <Text type="secondary">Not enough approved job data to compute MTBF.</Text>}
            </PanelSection>
          </div>

          {!loading && !hasReportData && !kpi && !records?.length && (
            <Card style={{ ...panelCard, marginTop: 12 }}>
              <Text type="secondary">Create and complete job cards to generate maintenance reports.</Text>
            </Card>
          )}
        </>
      )}
    </div>
  );
};

export default MaintenanceReports;
