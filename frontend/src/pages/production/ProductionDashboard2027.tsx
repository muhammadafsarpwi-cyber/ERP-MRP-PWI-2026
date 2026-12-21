import React, { useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Card, DatePicker, Empty, Select, Space, theme } from 'antd';
import { DashboardOutlined, FileExcelOutlined, FilePdfOutlined, FilterOutlined, PrinterOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import PageHeader from '../../components/shared/PageHeader';
import { LoadingState } from '../../components/shared/LoadingState';
import { datePKT, divisions, loadProduction, summarize, views, type Division, type Filters, type Snapshot, type View } from '../../components/productionDashboard/model';
import { usePermission } from '../../hooks/usePermission';
import dashboardService, { type FilterOption } from '../../services/dashboardService';
import { TargetRings } from '../../components/productionDashboard/Spotlight';
import { DowntimeAnalysis } from '../../components/productionDashboard/DowntimeAnalysis';
import { useDowntime, type LogFilters } from '../../components/productionDashboard/downtime';
import { MachineOutput } from '../../components/productionDashboard/MachineOutput';
import { departmentKey } from '../../components/productionDashboard/machineData';
import { ProductionOverview } from '../../components/productionDashboard/Output';
import { exportReport, type Mode } from '../../components/productionDashboard/report';

function thisMonth(division: Division): Filters {
  const today = dayjs(datePKT());
  return { from: today.startOf('month').format('YYYY-MM-DD'), to: today.endOf('month').format('YYYY-MM-DD'),
    division, shift: 'All' };
}

export default function ProductionDashboard2027() {
  const access = usePermission();
  const { user, allowedDivisions, divisionsUnrestricted, permissionDivisionScopes, isAdmin } = access;
  const [catalog, setCatalog] = useState<FilterOption[]>();
  const needsCatalog = divisionsUnrestricted && !allowedDivisions.length;
  useEffect(() => {
    if (!needsCatalog || !access.isLoaded) return;
    let current = true;
    dashboardService.getFilterDivisions()
      .then(result => { if (current) setCatalog(result.data ?? []); })
      .catch(() => { if (current) setCatalog([]); });
    return () => { current = false; };
  }, [needsCatalog, access.isLoaded]);

  if (access.isError && !access.isLoaded) return <Alert type="error" message="Unable to verify division access." />;
  if (!access.isLoaded || (needsCatalog && !catalog)) {
    return <LoadingState size="large" title="Loading Production" subtitle="Checking division access…" />;
  }
  const roleIds = permissionDivisionScopes['manufacturing.dashboard.view'];
  const assigned = user?.divisionId ?? user?.division_id;
  const legacy = user?.allowedDivisions ?? user?.allowedDivisionIds ?? (assigned ? [assigned] : null);
  const scope = new Map<Division, string>();
  for (const row of needsCatalog ? catalog ?? [] : allowedDivisions) {
    const code = row.divisionCode || Object.entries(divisions).find(([, name]) => name === row.name)?.[0];
    if (code !== 'DIV-001-SPI' && code !== 'DIV-002-CCD') continue;
    if (roleIds && !roleIds.includes(row.id)) continue;
    if (divisionsUnrestricted && !isAdmin && legacy != null &&
      (!Array.isArray(legacy) || !legacy.some(ref => [row.id, code].includes(ref?.id ?? ref?.divisionId ?? ref)))) continue;
    scope.set(code, row.id);
  }
  if (!scope.size) return <Alert type="warning" message="No authorized production division is available." />;
  return <Dashboard key={JSON.stringify([user?.id, ...scope])} scope={scope} />;
}

function Dashboard({ scope }: { scope: Map<Division, string> }) {
  const { token: t } = theme.useToken();
  const { message } = App.useApp();
  const primary = scope.has('DIV-001-SPI') ? 'DIV-001-SPI' : 'DIV-002-CCD';
  const [draft, setDraft] = useState(() => thisMonth(primary));
  const [applied, apply] = useState(draft);
  const divisionId = applied.division === 'All' ? undefined : scope.get(applied.division);
  const [view, setView] = useState<View>('Overview');
  const [department, setDepartment] = useState('');
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [exporting, setExporting] = useState<Mode>();
  const summary = useMemo(() => summarize(snapshot?.lines ?? [], snapshot?.departments), [snapshot]);
  const [logFilters, setLogFilters] = useState<LogFilters>({});
  const analyzing = view === 'Downtime Analysis';
  const downtime = useDowntime(analyzing && !loading && !failed ? snapshot?.times : undefined, logFilters, snapshot?.departments);
  const month = thisMonth(primary);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setDepartment('');
    setLogFilters({});
    setLoading(true);
    setFailed(false);
    // Defer until after Strict Mode's synchronous mount / cleanup cycle.
    const timer = window.setTimeout(() => {
      loadProduction(applied, signal, divisionId)
        .then(data => { if (!signal.aborted) setSnapshot(data); })
        .catch(() => { if (!signal.aborted) setFailed(true); })
        .finally(() => { if (!signal.aborted) setLoading(false); });
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [applied, divisionId]);

  async function download(mode: Mode) {
    if (!snapshot || loading || failed) return;
    setExporting(mode);
    try {
      const filtered = view === 'Machine Output' && department;
      const lines = filtered ? snapshot.lines.filter(line => departmentKey(line) === department) : snapshot.lines;
      await exportReport(mode, { ...snapshot, lines }, filtered ? summarize(lines) : summary, view, downtime);
    }
    catch { message.error('Unable to prepare the production report. Please try again.'); }
    finally { setExporting(undefined); }
  }

  const hasData = analyzing ? !downtime?.pending && downtime?.rows.length : view === 'Department Targets' ? summary.stages.length : snapshot?.lines.length;
  const blocked = loading || failed || !hasData || Boolean(exporting);
  const selection = snapshot?.filters;
  const dirty = Object.keys(draft).some(k => draft[k as keyof Filters] !== applied[k as keyof Filters]);
  return (
    <main className="pd-2027">
      <PageHeader title="Production 2027 Dashboard" subtitle="Production Department" icon={<DashboardOutlined />} />
      <style>{`
        .pd-2027{display:grid;gap:24px;min-width:0;grid-template-columns:minmax(0,1fr);color:${t.colorText};font-variant-numeric:tabular-nums}
        .pd-2027 h2{color:${t.colorText};margin:0;font-size:18px;font-weight:700;letter-spacing:-.02em}
        .pd-2027 small{font-weight:400;color:${t.colorTextSecondary};font-size:${t.fontSizeSM}px}
        .pd-2027 .pd-label{display:block;font-size:${t.fontSizeSM}px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:${t.colorTextSecondary}}
        .pd-2027 .pd-surface{min-width:0;border:1px solid ${t.colorBorderSecondary};background:${t.colorBgContainer};box-shadow:${t.boxShadowSecondary};border-radius:18px}
        .pd-2027 .pd-surface>.ant-card-body{padding:20px}
        .pd-2027 .pd-between{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
        .pd-2027 .pd-filters{display:grid;grid-template-columns:minmax(220px,1.25fr) minmax(135px,.65fr) minmax(275px,1.4fr) auto;align-items:end;gap:20px}
        .pd-2027 .pd-filters label{display:grid;gap:6px;min-width:0}
        .pd-2027 .pd-filters .ant-picker,.pd-2027 .pd-filters .ant-select{width:100%}
        .pd-2027 .pd-switch{display:flex;gap:5px;border:1px solid ${t.colorBorder};border-radius:28px;background:${t.colorFillAlter};padding:4px;max-width:100%;overflow-x:auto}
        .pd-2027 .pd-stages{width:100%;box-sizing:border-box;margin-bottom:${t.marginLG}px;flex-wrap:wrap;border-radius:${t.borderRadiusLG}px}
        .pd-2027 .pd-stages button:active{transform:translateY(1px)}
        .pd-2027 .pd-switch button,.pd-2027 .pd-link{font:inherit;font-size:13px;font-weight:600;white-space:nowrap;border-radius:24px;border:1px solid ${t.colorBorder};background:${t.colorBgContainer};color:${t.colorText};padding:7px 14px;cursor:pointer}
        .pd-2027 .pd-switch.pd-stages button{flex:1 1 88px;min-width:0;text-align:center;white-space:normal;overflow-wrap:anywhere;padding-inline:${t.paddingXS}px}
        .pd-2027 .pd-recent{container-type:inline-size;min-width:0}
        .pd-2027 .pd-recent table{width:100%;table-layout:fixed;border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:${t.fontSizeSM}px}
        .pd-2027 .pd-recent :is(th,td){padding:${t.paddingXS}px ${t.paddingXXS}px;text-align:left;white-space:normal;overflow-wrap:anywhere;border-bottom:1px solid ${t.colorBorderSecondary}}
        .pd-2027 .pd-recent th{background:${t.colorFillAlter};color:${t.colorTextSecondary};text-transform:uppercase;font-weight:600;line-height:1.35}
        .pd-2027 .pd-recent td:is(:nth-child(3),:nth-child(4))>*{font-size:14px;line-height:1.4}
        .pd-2027 .pd-recent tbody tr:hover{background:${t.colorFillAlter}}
        .pd-2027 .pd-recent tbody tr:last-child td{border-bottom:0}
        .pd-2027 .pd-recent .pd-clip{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .pd-2027 .pd-recent .pd-badge{display:inline-block;box-sizing:border-box;max-width:100%;margin-top:3px;padding:1px ${t.paddingXS}px;border-radius:24px;background:${t.colorFillSecondary};color:${t.colorText};font-weight:600}
        @container (max-width: 515px) {
          .pd-2027 .pd-recent :is(table,tbody){display:block}
          .pd-2027 .pd-recent :is(thead,colgroup){display:none}
          .pd-2027 .pd-recent tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:20px;border-bottom:1px solid ${t.colorBorder}}
          .pd-2027 .pd-recent tr td{border:0}
          .pd-2027 .pd-recent td::before{content:attr(data-label);display:block;color:${t.colorTextSecondary};font-weight:600}
          .pd-2027 .pd-recent td:last-child{grid-column:1/-1}
          .pd-2027 .pd-recent td:last-child div{display:inline;margin-inline-end:${t.marginXS}px}
        }
        .pd-2027 .pd-switch button:hover,.pd-2027 .pd-link:hover{background:${t.colorPrimaryBg};border-color:${t.colorPrimaryHover};color:${t.colorPrimaryText}}
        .pd-2027 .pd-switch button[aria-pressed=true]{background:${t.colorPrimary};border-color:${t.colorPrimary};color:${t.colorTextLightSolid};box-shadow:${t.boxShadowSecondary};font-weight:700}
        .pd-2027 .pd-switch button:focus-visible,.pd-2027 .pd-link:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
        .pd-2027 .pd-link{display:inline-flex;align-items:center;gap:6px;color:${t.colorPrimaryText}}
        .pd-2027 .pd-overview,.pd-2027 .pd-analysis,.pd-2027 .pd-metrics,.pd-2027 .pd-rings{display:grid;gap:24px;min-width:0}
        .pd-2027 .pd-overview{grid-template-columns:minmax(0, .85fr) minmax(0, 1.3fr)}
        .pd-2027 .pd-hero{position:relative;overflow:hidden;box-shadow:${t.boxShadowSecondary};border-radius:18px;padding:24px;display:flex;flex-direction:column;justify-content:space-between;gap:24px}
        .pd-2027 .pd-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
        .pd-2027 .pd-targets{container-type:inline-size;min-width:0}
        .pd-2027 .pd-rings{display:flex;flex-wrap:wrap;justify-content:center;--columns:1}
        @container (min-width:540px){.pd-2027 .pd-rings{--columns:2}}
        @container (min-width:840px){.pd-2027 .pd-rings{--columns:3}}
        @container (min-width:1430px){.pd-2027 .pd-rings{--columns:5}}
        .pd-2027 .pd-target{flex:0 0 calc((100% + 24px) / var(--columns) - 24px);box-sizing:border-box;cursor:pointer;position:relative;transition:border-color ${t.motionDurationMid},box-shadow ${t.motionDurationMid}}
        .pd-2027 .pd-target:hover{border-color:${t.colorPrimaryHover}}
        .pd-2027 .pd-target[data-active=true]{border-color:${t.colorPrimary};box-shadow:0 0 0 2px ${t.colorPrimaryBgHover},${t.boxShadowSecondary}}
        .pd-2027 .pd-target button{position:absolute;inset:0;z-index:1;background:none;cursor:pointer;border:0;border-radius:inherit}
        .pd-2027 .pd-target button:focus-visible{outline:3px solid ${t.colorPrimaryHover};outline-offset:4px}
        .pd-2027 .pd-target .pd-between{font-size:${t.fontSizeSM}px;gap:${t.marginXXS}px}
        .pd-2027 .pd-analysis{grid-template-columns:minmax(0, .9fr) minmax(0, 1.1fr)}
        @media(max-width:1250px){.pd-2027 .pd-analysis{grid-template-columns:minmax(0,1fr)}.pd-2027 .pd-filters{grid-template-columns:repeat(2,minmax(0,1fr))}}
        @media(max-width:1000px){.pd-2027 .pd-overview{grid-template-columns:minmax(0,1fr)}}
        @media(max-width:680px){.pd-2027 .pd-metrics,.pd-2027 .pd-filters{grid-template-columns:minmax(0,1fr)}.pd-2027 .pd-surface>.ant-card-body{padding:16px}}
      `}</style>
      <Card className="pd-surface">
        <div className="pd-between" style={{ marginBottom: t.marginLG }}>
          <div className="pd-switch" role="group" aria-label="Dashboard view">
            {views.map(v => <button key={v} aria-pressed={v === view} onClick={() => setView(v)}>{v}</button>)}
          </div>
          <Space wrap>
            <Button icon={<FileExcelOutlined />} disabled={blocked} loading={exporting === 'excel'} onClick={() => download('excel')}>Export Excel</Button>
            <Button icon={<FilePdfOutlined />} disabled={blocked} loading={exporting === 'pdf'} onClick={() => download('pdf')}>Export PDF</Button>
            <Button icon={<PrinterOutlined />} disabled={blocked} loading={exporting === 'print'} onClick={() => download('print')}>Print View</Button>
          </Space>
        </div>
        <div className="pd-filters">
          <label><span className="pd-label">Division</span>
            <Select aria-label="Division" size="large" value={draft.division} disabled={scope.size === 1}
              options={[...(scope.size > 1 ? [{ label: 'All Divisions', value: 'All' }] : []),
                ...Array.from(scope.keys(), value => ({ value, label: value + ' · ' + divisions[value] }))]}
              onChange={(division: Filters['division']) => setDraft({ ...draft, division })} />
          </label>
          <label><span className="pd-label">Shift</span>
            <Select aria-label="Shift" size="large" value={draft.shift}
              options={['All', 'Day', 'Night'].map(value => ({ value, label: value === 'All' ? 'All Shifts' : value }))}
              onChange={(shift: Filters['shift']) => setDraft({ ...draft, shift })} />
          </label>
          <label><span className="pd-label">Date Range{draft.from === month.from && draft.to === month.to && ' · This Month'}</span>
            <DatePicker.RangePicker size="large" allowClear={false} format="DD MMM YYYY"
              presets={[{ label: 'This Month', value: [dayjs(month.from), dayjs(month.to)] }]}
              value={[dayjs(draft.from), dayjs(draft.to)]} onChange={range => {
                if (range?.[0] && range[1]) setDraft({ ...draft, from: range[0].format('YYYY-MM-DD'), to: range[1].format('YYYY-MM-DD') });
              }} />
          </label>
          <Button type="primary" size="large" icon={<FilterOutlined />} loading={loading}
            onClick={() => {
              if (draft.division === 'All' ? scope.size > 1 : scope.has(draft.division)) apply({ ...draft });
            }}>Apply Filters</Button>
        </div>
        {selection && !loading && !failed && (
          <div className="pd-between" style={{ marginTop: t.margin }}>
            <small>{selection.division === 'All' ? 'All Divisions' : divisions[selection.division]} · {selection.shift === 'All' ? 'All Shifts' : selection.shift} · {selection.from} to {selection.to}{dirty && ' · Unapplied changes'}</small>
            <small>Updated {snapshot.loaded}</small>
          </div>
        )}
      </Card>
      {loading ? (
        <div role="status">
          <LoadingState size="large" title={analyzing ? 'Loading Downtime Analysis' : 'Loading Production'}
            subtitle={analyzing ? 'Fetching downtime reasons and shift logs…' : 'Fetching production entries and targets…'} />
        </div>
      ) : failed ? (
        <Alert showIcon type="error" message="Unable to load production entries. Use Apply Filters to retry." />
      ) : snapshot && <>
        {snapshot.warnings && <Alert type="warning" showIcon message={snapshot.warnings} />}
        {downtime ? <DowntimeAnalysis data={downtime} filters={logFilters} change={setLogFilters}
          allDivisions={snapshot.filters.division === 'All'} /> :
          !snapshot.lines.length && !summary.stages.length ? <Card className="pd-surface"><Empty description="No completed entries for these filters." /></Card> :
          view === 'Machine Output' ? <MachineOutput snapshot={snapshot} summary={summary} selected={department} select={setDepartment} /> :
          view === 'Department Targets' || !snapshot.lines.length ? <TargetRings summary={summary} snapshot={snapshot} /> :
          <>
            <ProductionOverview lines={snapshot.lines} summary={summary} expand={() => { setDepartment(''); setView('Machine Output'); }} />
            <TargetRings summary={summary} snapshot={snapshot} />
          </>}
      </>}
    </main>
  );
}
