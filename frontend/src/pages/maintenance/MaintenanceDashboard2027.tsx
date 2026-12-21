import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Card, DatePicker, Empty, Select, Space, Tooltip, theme } from 'antd';
import {
  FileExcelOutlined, FilePdfOutlined, FilterOutlined, LockOutlined, PrinterOutlined, ToolOutlined, UnorderedListOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import PageHeader from '../../components/shared/PageHeader';
import { LoadingState } from '../../components/shared/LoadingState';
import { usePermission } from '../../hooks/usePermission';
import dashboardService, { type FilterOption } from '../../services/dashboardService';
import {
  datePKT, divisions, loadMaintenance, periodRange, PERIODS, summarize, type Division, type Filters, type Period, type Snapshot,
} from '../../components/maintenanceDashboard/model';
import { StatusStrip } from '../../components/maintenanceDashboard/StatusStrip';
import { KpiStrip } from '../../components/maintenanceDashboard/KpiStrip';
import { CategoryChart, MachineChart, MixChart, WorkloadChart } from '../../components/maintenanceDashboard/Charts';
import { TrendChart } from '../../components/maintenanceDashboard/TrendChart';
import { ReliabilityMatrix } from '../../components/maintenanceDashboard/ReliabilityMatrix';
import { MachineHistoryModal, type MachineRef } from '../../components/maintenanceDashboard/MachineHistoryModal';
import { OpenQueue, PmWatchlist, TopParts } from '../../components/maintenanceDashboard/Queues';
import { exportMaintenance, type Mode } from '../../components/maintenanceDashboard/report';

const PERMISSION = 'maintenance.job_card.view';
const JOB_CARDS = '/maintenance/job-cards';
const DATE_FORMAT = 'DD/MM/YYYY';

function presetFilters(period: Period, division: Filters['division']): Filters {
  return { period, division, ...periodRange(period) };
}

export default function MaintenanceDashboard2027() {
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
    return <LoadingState size="large" title="Loading Maintenance" subtitle="Checking division access…" />;
  }
  // Same authority rules as the Production 2027 Dashboard: role division scope, then the user's assigned divisions.
  const roleIds = permissionDivisionScopes[PERMISSION];
  const assigned = user?.divisionId ?? user?.division_id;
  const legacy = user?.allowedDivisions ?? user?.allowedDivisionIds ?? (assigned ? [assigned] : null);
  const scope = new Map<Division, string>();
  for (const row of needsCatalog ? catalog ?? [] : allowedDivisions) {
    const code = row.divisionCode || Object.entries(divisions).find(([, name]) => name === row.name)?.[0];
    if (code !== 'DIV-001-SPI' && code !== 'DIV-002-CCD') continue;
    if (roleIds && !roleIds.includes(row.id)) continue;
    if (divisionsUnrestricted && !isAdmin && legacy != null &&
      (!Array.isArray(legacy) || !legacy.some((ref: any) => [row.id, code].includes(ref?.id ?? ref?.divisionId ?? ref)))) continue;
    scope.set(code, row.id);
  }
  if (!scope.size) return <Alert type="warning" showIcon message="No authorized maintenance division is available." />;
  return <Dashboard key={JSON.stringify([user?.id, isAdmin, ...scope])} scope={scope} allowAll={Boolean(isAdmin) && scope.size > 1} />;
}

function Dashboard({ scope, allowAll }: { scope: Map<Division, string>; allowAll: boolean }) {
  const { token: t } = theme.useToken();
  const { message } = App.useApp();
  const navigate = useNavigate();
  const primary: Division = scope.has('DIV-001-SPI') ? 'DIV-001-SPI' : 'DIV-002-CCD';
  const locked = scope.size === 1;
  const [draft, setDraft] = useState(() => presetFilters('This Month', primary));
  const [applied, apply] = useState(draft);
  const divisionId = applied.division === 'All' ? undefined : scope.get(applied.division);
  const scopeIds = useMemo(() => Array.from(scope.values()), [scope]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [exporting, setExporting] = useState<Mode>();
  const [inspecting, setInspecting] = useState<MachineRef>();
  const summary = useMemo(() => (snapshot ? summarize(snapshot) : undefined), [snapshot]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setFailed(false);
    // Defer until after Strict Mode's synchronous mount / cleanup cycle.
    const timer = window.setTimeout(() => {
      loadMaintenance(applied, divisionId, scopeIds, signal)
        .then(data => { if (!signal.aborted) setSnapshot(data); })
        .catch(() => { if (!signal.aborted) setFailed(true); })
        .finally(() => { if (!signal.aborted) setLoading(false); });
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [applied, divisionId, scopeIds]);

  const jobCardsFor = useCallback((machineId?: string, statuses?: readonly string[]) => {
    const params = new URLSearchParams();
    if (machineId) params.set('machineId', machineId);
    if (statuses?.length) params.set('statuses', statuses.join(','));
    if (divisionId) params.set('divisionId', divisionId);
    const q = params.toString();
    navigate(q ? `${JOB_CARDS}?${q}` : JOB_CARDS);
  }, [divisionId, navigate]);

  /** Opens the machine history modal, using the machine record already on the page for its title. */
  const inspect = useCallback((machineId?: string) => {
    if (!machineId) return;
    const machine = snapshot?.machines.find(m => m.id === machineId)
      ?? [...(snapshot?.cards ?? []), ...(snapshot?.open ?? [])].find(c => (c.machineId || c.machine?.id) === machineId)?.machine;
    setInspecting({ id: machineId, machine });
  }, [snapshot]);

  async function download(mode: Mode) {
    if (!snapshot || !summary || loading || failed) return;
    setExporting(mode);
    try { await exportMaintenance(mode, snapshot, summary); }
    catch { message.error('Unable to prepare the maintenance report. Please try again.'); }
    finally { setExporting(undefined); }
  }

  const divisionOptions = [
    ...(allowAll ? [{ label: 'All Divisions', value: 'All' }] : []),
    ...Array.from(scope.keys(), value => ({ value, label: value + ' · ' + divisions[value] })),
  ];
  const invalidRange = Boolean(draft.from && draft.to && draft.from > draft.to);
  const dirty = (['period', 'from', 'to', 'division'] as const).some(k => draft[k] !== applied[k]);
  const blocked = loading || failed || !snapshot || Boolean(exporting);
  const showRange = (from: string, to: string) => `${from ? dayjs(from).format(DATE_FORMAT) : 'First record'} – ${dayjs(to).format(DATE_FORMAT)}`;

  return (
    <main className="md-2027">
      <PageHeader title="Maintenance 2027 Dashboard" subtitle="Maintenance Command Center" icon={<ToolOutlined />} />
      <style>{`
        .md-2027{display:grid;gap:24px;min-width:0;grid-template-columns:minmax(0,1fr);color:${t.colorText};font-variant-numeric:tabular-nums}
        .md-2027 h2{color:${t.colorText};margin:0;font-size:18px;font-weight:700;letter-spacing:-.02em}
        .md-2027 small{display:block;font-weight:400;color:${t.colorTextSecondary};font-size:${t.fontSizeSM}px}
        .md-2027 .md-label{display:block;font-size:${t.fontSizeSM}px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:${t.colorTextSecondary}}
        .md-2027 .md-surface{min-width:0;border:1px solid ${t.colorBorderSecondary};background:${t.colorBgContainer};box-shadow:${t.boxShadowSecondary};border-radius:18px}
        .md-2027 .md-surface>.ant-card-body{padding:20px}
        .md-2027 .md-panel{overflow:hidden;border-radius:16px}
        .md-2027 .md-between{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
        .md-2027 .md-filters{position:sticky;top:0;z-index:5;box-shadow:${t.boxShadowTertiary}}
        .md-2027 .md-filters>.ant-card-body{padding:16px 20px}
        .md-2027 .md-filterbar .ant-select,.md-2027 .md-filterbar .ant-picker{width:100%}
        .md-2027 .md-filterbar{display:grid;grid-template-columns:minmax(230px,1.3fr) minmax(170px,.9fr) minmax(150px,.8fr) minmax(150px,.8fr) auto;align-items:end;gap:16px}
        .md-2027 .md-filterbar label{display:grid;gap:6px;min-width:0}
        .md-2027 .md-filterbar .ant-picker,.md-2027 .md-filterbar .ant-select{width:100%}
        .md-2027 .md-kpis{display:grid;gap:20px;grid-template-columns:repeat(6,minmax(0,1fr))}
        .md-2027 .md-kpi{position:relative;overflow:hidden;padding:18px;display:grid;gap:8px;align-content:start;outline:none;
          transition:border-color ${t.motionDurationMid},box-shadow ${t.motionDurationMid},transform ${t.motionDurationMid}}
        .md-2027 .md-kpi::before{content:"";position:absolute;inset:0 0 auto 0;height:3px;background:var(--md-health)}
        .md-2027 .md-kpi:hover,.md-2027 .md-kpi:focus-visible{border-color:${t.colorPrimaryHover};transform:translateY(-1px)}
        .md-2027 .md-kpi:focus-visible{box-shadow:0 0 0 2px ${t.colorPrimaryBgHover}}
        .md-2027 .md-glass{display:inline-grid;place-items:center;flex:none;width:40px;height:40px;border-radius:12px;font-size:18px;color:var(--md-accent);
          background:linear-gradient(145deg,color-mix(in srgb,var(--md-accent) 26%,transparent),color-mix(in srgb,var(--md-accent) 8%,transparent));
          border:1px solid color-mix(in srgb,var(--md-accent) 34%,transparent);
          box-shadow:inset 0 1px 0 color-mix(in srgb,${t.colorBgContainer} 70%,transparent),0 6px 16px color-mix(in srgb,var(--md-accent) 22%,transparent);
          backdrop-filter:blur(8px)}
        .md-2027 .md-health{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border-radius:24px;font-size:${t.fontSizeSM}px;font-weight:600;white-space:nowrap;
          color:var(--md-health);background:color-mix(in srgb,var(--md-health) 12%,transparent);border:1px solid color-mix(in srgb,var(--md-health) 30%,transparent)}
        .md-2027 .md-health i{width:7px;height:7px;border-radius:50%;background:var(--md-health);box-shadow:0 0 0 3px color-mix(in srgb,var(--md-health) 20%,transparent)}
        .md-2027 .md-kpi-value{font-size:30px;line-height:1.1;font-weight:700;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .md-2027 .md-kpi-unit{font-size:16px;font-weight:600;margin-inline-start:4px;color:${t.colorTextSecondary}}
        .md-2027 .md-kpi-icon{display:inline-grid;place-items:center;flex:none;width:32px;height:32px;border-radius:10px;background:${t.colorPrimaryBg};color:${t.colorPrimary};font-size:16px}
        .md-2027 .md-grid{display:grid;gap:24px;grid-template-columns:repeat(2,minmax(0,1fr))}
        .md-2027 .md-queues{display:grid;gap:24px;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr) minmax(0,1fr)}
        .md-2027 .md-queue{padding:20px}
        .md-2027 .md-banner{display:flex;align-items:center;gap:12px;padding:14px 20px;color:${t.colorTextLightSolid};background:linear-gradient(110deg,${t.colorPrimaryActive},${t.colorPrimary})}
        .md-2027 .md-banner h2{color:inherit;line-height:1.3}
        .md-2027 .md-banner-no{border:1px solid currentColor;border-radius:${t.borderRadius}px;font-weight:700;padding:3px 8px;letter-spacing:.05em}
        .md-2027 .md-matrix-tools{display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:12px 20px;background:${t.colorFillAlter};border-bottom:1px solid ${t.colorBorderSecondary}}
        .md-2027 .md-matrix .ant-table-thead>tr>th{text-transform:uppercase;font-size:${t.fontSizeSM}px;font-weight:600;color:${t.colorTextSecondary}}
        .md-2027 .md-matrix .ant-table-tbody>tr:focus-visible>td{outline:2px solid ${t.colorPrimaryHover};outline-offset:-2px}
        .md-2027 .md-total td{font-weight:700;background:${t.colorFillAlter}}
        .md-2027 .md-avail{display:inline-flex;align-items:center;gap:8px;justify-content:flex-end}
        .md-2027 .md-avail-bar{width:54px;height:6px;border-radius:6px;background:${t.colorFillSecondary};overflow:hidden}
        .md-2027 .md-avail-bar i{display:block;height:100%;border-radius:6px}
        .md-2027 .md-months{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(96px,1fr);gap:8px;overflow-x:auto;margin-top:12px;padding-bottom:4px}
        .md-2027 .md-month{display:grid;gap:2px;padding:8px 10px;border-radius:10px;background:${t.colorFillAlter};border:1px solid ${t.colorBorderSecondary}}
        .md-2027 .md-month strong{font-size:16px}
        .md-2027 .md-mix{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px;align-items:center}
        .md-2027 .md-donut-center{position:absolute;inset:0;display:grid;place-content:center;text-align:center;pointer-events:none}
        .md-2027 .md-donut-center strong{font-size:28px;font-weight:700;line-height:1}
        .md-2027 .md-donut-center span{font-size:${t.fontSizeSM}px;color:${t.colorTextSecondary};text-transform:uppercase;letter-spacing:.06em}
        .md-2027 .md-legend,.md-2027 .md-list{list-style:none;margin:0;padding:0;display:grid}
        .md-2027 .md-legend{gap:14px}
        .md-2027 .md-legend li{display:grid;grid-template-columns:auto minmax(0,1fr) auto;column-gap:10px;align-items:center}
        .md-2027 .md-legend li small{grid-column:2/-1}
        .md-2027 .md-legend strong{font-size:18px}
        .md-2027 .md-dot{width:10px;height:10px;border-radius:50%}
        .md-2027 .md-list li{display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid ${t.colorBorderSecondary}}
        .md-2027 .md-list li:last-child{border-bottom:0}
        .md-2027 .md-row-btn{display:flex;align-items:center;gap:12px;width:100%;padding:0 6px;margin:0 -6px;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;border-radius:8px}
        .md-2027 .md-row-btn:hover{background:${t.colorFillAlter}}
        .md-2027 .md-row-btn:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
        .md-2027 .md-row-btn:disabled{cursor:default}
        .md-2027 .md-clip{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .md-2027 .md-table{display:grid;font-size:${t.fontSizeSM}px}
        .md-2027 .md-tr{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1.3fr) 92px minmax(0,1fr) 56px;gap:10px;align-items:center;padding:9px 8px;border:0;border-bottom:1px solid ${t.colorBorderSecondary};background:none;color:${t.colorText};font:inherit;text-align:left;width:100%}
        .md-2027 button.md-tr{cursor:pointer;border-radius:8px}
        .md-2027 button.md-tr:hover{background:${t.colorFillAlter}}
        .md-2027 button.md-tr:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:-2px}
        .md-2027 .md-th{background:${t.colorFillAlter};color:${t.colorTextSecondary};text-transform:uppercase;font-weight:600;border-radius:8px}
        .md-2027 .md-switch{display:inline-flex;gap:4px;border:1px solid ${t.colorBorder};border-radius:28px;background:${t.colorFillAlter};padding:3px}
        .md-2027 .md-switch button{font:inherit;font-size:${t.fontSizeSM}px;font-weight:600;white-space:nowrap;border-radius:24px;border:1px solid ${t.colorBorder};background:${t.colorBgContainer};color:${t.colorText};padding:3px 12px;cursor:pointer}
        .md-2027 .md-switch button:hover{background:${t.colorPrimaryBg};border-color:${t.colorPrimaryHover};color:${t.colorPrimaryText}}
        .md-2027 .md-switch button[aria-pressed=true]{background:${t.colorPrimary};border-color:${t.colorPrimary};color:${t.colorTextLightSolid};box-shadow:${t.boxShadowSecondary};font-weight:700}
        .md-2027 .md-switch button:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
        .md-2027 .recharts-bar-rectangle{cursor:pointer}
        @media(max-width:1500px){.md-2027 .md-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}}
        @media(max-width:1250px){.md-2027 .md-queues{grid-template-columns:repeat(2,minmax(0,1fr))}.md-2027 .md-queues>:first-child{grid-column:1/-1}.md-2027 .md-filterbar{grid-template-columns:repeat(2,minmax(0,1fr))}}
        @media(max-width:1100px){.md-2027 .md-grid{grid-template-columns:minmax(0,1fr)}}
        @media(max-width:680px){.md-2027 .md-kpis,.md-2027 .md-filterbar,.md-2027 .md-queues,.md-2027 .md-mix{grid-template-columns:minmax(0,1fr)}.md-2027 .md-surface>.ant-card-body{padding:16px}.md-2027 .md-tr{grid-template-columns:minmax(0,1fr) minmax(0,1fr) 80px}.md-2027 .md-tr>:nth-child(n+4){display:none}}
      `}</style>

      {/* Filter bar sits right under the title and stays in view while the page scrolls. */}
      <Card className="md-surface md-filters" aria-label="Dashboard filters">
        <div className="md-filterbar">
          <label>
            <span className="md-label">Division{locked && <Tooltip title="Your access is limited to this division."> · <LockOutlined /> Single-Division Lock</Tooltip>}</span>
            <Select aria-label="Division" value={draft.division} disabled={locked} options={divisionOptions}
              onChange={(division: Filters['division']) => setDraft({ ...draft, division })} />
          </label>
          <label>
            <span className="md-label">Date Period</span>
            <Select aria-label="Date Period" value={draft.period}
              options={PERIODS.map(value => ({ value, label: value }))}
              onChange={(period: Period) => setDraft(period === 'Custom'
                ? { ...draft, period, from: draft.from || periodRange('This Month').from }
                : { ...draft, period, ...periodRange(period) })} />
          </label>
          <label>
            <span className="md-label">From</span>
            <DatePicker aria-label="From" format={DATE_FORMAT} allowClear={false} placeholder="First record"
              value={draft.from ? dayjs(draft.from) : null} status={invalidRange ? 'error' : undefined}
              onChange={d => d && setDraft({ ...draft, period: 'Custom', from: d.format('YYYY-MM-DD') })} />
          </label>
          <label>
            <span className="md-label">To</span>
            <DatePicker aria-label="To" format={DATE_FORMAT} allowClear={false} status={invalidRange ? 'error' : undefined}
              value={dayjs(draft.to)} disabledDate={d => Boolean(draft.from && d.format('YYYY-MM-DD') < draft.from)}
              onChange={d => d && setDraft({ ...draft, period: 'Custom', to: d.format('YYYY-MM-DD') })} />
          </label>
          <Button type="primary" icon={<FilterOutlined />} loading={loading} disabled={invalidRange}
            onClick={() => {
              if (invalidRange) return;
              if (draft.division === 'All' ? allowAll : scope.has(draft.division)) apply({ ...draft });
            }}>Apply Filters</Button>
        </div>
        {invalidRange && <small style={{ color: t.colorError, marginTop: t.marginXS }}>From must be on or before To.</small>}
        {snapshot && !loading && !failed && (
          <div className="md-between" style={{ marginTop: t.margin }}>
            <small>
              {snapshot.filters.division === 'All' ? 'All Divisions' : divisions[snapshot.filters.division]} · {snapshot.filters.period} · {showRange(snapshot.from, snapshot.to)}
              {dirty && ' · Unapplied changes'}
            </small>
            <small>Updated {snapshot.loaded}</small>
          </div>
        )}
      </Card>

      {loading ? (
        <div role="status"><LoadingState size="large" title="Loading Maintenance" subtitle="Fetching job cards, PM schedules and machines…" /></div>
      ) : failed || !snapshot || !summary ? (
        <Alert showIcon type="error" message="Unable to load maintenance data. Use Apply Filters to retry." />
      ) : <>
        {snapshot.warnings.map(w => <Alert key={w} type="warning" showIcon message={w} />)}
        <StatusStrip cards={snapshot.cards}
          periodText={`${snapshot.filters.division === 'All' ? 'All Divisions' : divisions[snapshot.filters.division]} · ${snapshot.filters.period} · ${showRange(snapshot.from, snapshot.to)}`}
          openJobCards={statuses => jobCardsFor(undefined, statuses)}
          actions={
            <Space wrap>
              <Button type="primary" icon={<UnorderedListOutlined />} onClick={() => jobCardsFor()}>Maintenance Job Cards</Button>
              <Button icon={<FileExcelOutlined />} disabled={blocked} loading={exporting === 'excel'} onClick={() => download('excel')}>Export Excel</Button>
              <Button icon={<FilePdfOutlined />} disabled={blocked} loading={exporting === 'pdf'} onClick={() => download('pdf')}>Export PDF</Button>
              <Button icon={<PrinterOutlined />} disabled={blocked} loading={exporting === 'print'} onClick={() => download('print')}>Print View</Button>
            </Space>
          } />
        <KpiStrip summary={summary} />
        {!snapshot.cards.length && !snapshot.open.length ? (
          <Card className="md-surface"><Empty description="No job cards for these filters." /></Card>
        ) : (
          <section className="md-grid" aria-label="Maintenance analysis">
            <MixChart summary={summary} />
            <MachineChart summary={summary} inspect={inspect} />
            <CategoryChart summary={summary} />
            <WorkloadChart summary={summary} />
          </section>
        )}
        <TrendChart rows={summary.trend} />
        <ReliabilityMatrix machines={summary.reliability} departments={summary.departments} inspect={inspect} />
        <section className="md-queues" aria-label="Live queues">
          <OpenQueue rows={summary.queue} total={summary.open.total} critical={summary.open.critical}
            openJobCards={() => jobCardsFor()} inspect={row => inspect(row.machineId)} />
          <PmWatchlist rows={summary.watchlist} openPm={() => navigate('/maintenance/pm-schedules')} inspect={inspect} />
          <TopParts rows={summary.parts} />
        </section>
        <MachineHistoryModal target={inspecting} rootNames={snapshot.rootCauseNames} failureNames={snapshot.failureNames}
          onClose={() => setInspecting(undefined)}
          openJobCards={id => { setInspecting(undefined); jobCardsFor(id); }} />
      </>}
    </main>
  );
}
