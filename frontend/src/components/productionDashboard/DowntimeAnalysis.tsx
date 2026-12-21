import React from 'react';
import { Button, Card, Select, Table, theme } from 'antd';
import { ClockCircleOutlined, SettingOutlined, ToolOutlined } from '@ant-design/icons';
import { divisions, fmt, pct, ratio, type TimeRecord } from './model';
import { DateWiseSummary } from './DateWiseSummary';
import { barColor, DowntimeCard, DowntimeCharts, reasonColor } from './DowntimeCharts';
import { duration, stageKey, type Analysis, type LogFilters } from './downtime';

type Props = { data: Analysis; filters: LogFilters; change: (next: LogFilters) => void; allDivisions: boolean };

export function DowntimeAnalysis({ data, filters, change, allDivisions }: Props) {
  const { token: t } = theme.useToken();
  const { total, scheduled, reasons, worst, rows, machines, filteredHours, events } = data;
  // The highest total can belong to Other even though its bar is always last.
  const top = total ? reasons.reduce((best, r) => r.hours > best.hours ? r : best) : undefined;
  const share = (hours: number) => pct(ratio(hours, total));
  const prefix = (r: Pick<TimeRecord, 'division'>) => allDivisions ? r.division.slice(-3) + ' · ' : '';
  const selectStage = (stage?: string) => change({ stage, events });
  const stages = data.stages.map(r => ({ value: stageKey(r), label: prefix(r) + r.stage, hours: r.hours }));
  const selected = stages.find(s => s.value === filters.stage);
  const breakdownRow = (key: string, label: string, hours: number, percent: number, active: boolean,
    onClick: () => void, color: string, disabled = false) => (
    <button key={key} type="button" className="pd-loss-row" aria-pressed={active} disabled={disabled} onClick={onClick}>
      <b style={{ textAlign: 'left', overflowWrap: 'anywhere' }}>{label}</b>
      <span className="pd-loss-track" aria-hidden="true" style={{ background: t.colorFillSecondary, height: 9, borderRadius: 12 }}>
        <span style={{ display: 'block', height: '100%', borderRadius: 12, background: color,
          width: percent + '%' }} />
      </span>
      <strong>{fmt(hours)} h</strong><b>{pct(percent)}</b>
    </button>
  );
  const cards = [
    { label: 'Total Downtime', icon: <ClockCircleOutlined />, value: fmt(total) + ' h',
      detail: scheduled ? fmt(total * 60) + ' min · ' + pct(ratio(total, scheduled)) + ' of ' + fmt(scheduled) + ' scheduled hours'
        : 'No scheduled hours recorded' },
    { label: 'Top Downtime Reason', icon: <ToolOutlined />, value: top?.name ?? '—',
      detail: top ? fmt(top.hours) + ' h · ' + share(top.hours) + ' of downtime' : 'No recorded downtime' },
    { label: 'Most Affected Machine', icon: <SettingOutlined />, value: worst?.first.machine ?? '—',
      detail: worst ? prefix(worst.first) + worst.first.stage + ' · ' + fmt(worst.hours) + ' h · ' + share(worst.hours)
        : 'No machine downtime recorded' },
  ];
  const field = (label: string, value: string | undefined, options: { value: string; label: string; disabled?: boolean }[],
    onChange: (value?: string) => void) => (
    <label style={{ minWidth: 0 }}>
      <span className="pd-label" style={{ marginBottom: t.marginXXS }}>{label}</span>
      <Select style={{ width: '100%' }} aria-label={label} showSearch optionFilterProp="label" allowClear
        value={value} placeholder="All" options={options} onChange={onChange} />
    </label>
  );
  const pages = { pageSize: 6, simple: true, showSizeChanger: false, hideOnSinglePage: true };
  return <>
    <style>{`
      .pd-2027 .pd-loss-grid{display:grid;gap:24px;grid-template-columns:repeat(auto-fit,minmax(min(245px,100%),1fr))}
      .pd-2027 .pd-loss-split{display:grid;gap:24px;grid-template-columns:repeat(2,minmax(0,1fr))}
      .pd-2027 .pd-loss-split .ant-card-body{container-type:inline-size;display:flex;flex-direction:column;height:100%}
      .pd-2027 .pd-loss-list{display:grid;gap:${t.marginXS}px;flex:1;grid-auto-rows:minmax(46px,auto)}
      .pd-2027 .pd-loss-row{width:100%;display:grid;align-items:center;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr) 9ch 7ch;gap:12px;padding:10px 12px;border-radius:${t.borderRadiusLG}px;border:1px solid ${t.colorBorderSecondary};background:${t.colorBgContainer};color:${t.colorText};cursor:pointer;font:inherit;font-variant-numeric:tabular-nums;text-align:right;transition:background ${t.motionDurationMid},border-color ${t.motionDurationMid}}
      .pd-2027 .pd-loss-row[aria-pressed=true]{box-shadow:inset 3px 0 ${t.colorPrimary};color:${t.colorPrimaryText}}
      .pd-2027 .pd-loss-row:disabled{cursor:default;color:${t.colorTextSecondary}}
      .pd-2027 .pd-loss-row:enabled:hover,.pd-2027 .pd-loss-row[aria-pressed=true]{background:${t.colorPrimaryBg};border-color:${t.colorPrimaryBorderHover}}
      .pd-2027 .pd-loss-row:focus-visible{outline:2px solid ${t.colorPrimary};outline-offset:2px}
      @media(max-width:960px){.pd-2027 .pd-loss-split{grid-template-columns:minmax(0,1fr)}}
      @container(max-width:500px){.pd-2027 .pd-loss-row{grid-template-columns:minmax(0,1fr) auto auto;gap:8px}.pd-2027 .pd-loss-track{grid-column:1/-1;grid-row:2}}
    `}</style>
    <div className="pd-loss-grid">
      {cards.map(({ label, value, detail, icon }) => <Card key={label} className="pd-surface">
        <div className="pd-between"><span className="pd-label">{label}</span>
          <span style={{ color: t.colorPrimary, fontSize: t.fontSizeLG }}>{icon}</span>
        </div>
        <div style={{ marginBlock: t.marginSM, fontSize: t.fontSizeHeading3, fontWeight: 700,
          lineHeight: 1.25, overflowWrap: 'anywhere' }}>{value}</div>
        <small>{detail}</small>
      </Card>)}
    </div>
    <div className="pd-loss-split">
      <DowntimeCard number="01" title="Downtime by Department / Stage"
        subtitle="Share of total downtime · Select a department to explore its reasons">
        <div className="pd-loss-list" role="group" aria-label="Downtime by department">
          {breakdownRow('all', 'All Departments', total, 100, !filters.stage, () => selectStage(), t.colorPrimaryActive)}
          {stages.map((s, index) => breakdownRow(s.value, s.label, s.hours, ratio(s.hours, total) ?? 0,
            s.value === filters.stage, () => selectStage(s.value), barColor(t, index + 1)))}
        </div>
      </DowntimeCard>
      <DowntimeCard number="02" title="Downtime by Reason" subtitle="Select a reason to filter the log"
        context={(selected?.label ?? 'All Departments') + ' · ' + fmt(data.stageHours) + ' h'}>
        <div className="pd-loss-list" role="group" aria-label="Downtime by reason">
          {data.stageReasons.map(r => breakdownRow(r.key, r.name, r.hours, ratio(r.hours, data.stageHours) ?? 0,
            filters.reason === r.key, () => change({ ...filters, reason: filters.reason === r.key ? undefined : r.key }), reasonColor(t, r.name), !r.hours))}
        </div>
      </DowntimeCard>
      <DowntimeCharts data={data} allDivisions={allDivisions} selected={filters.machine}
        select={machine => change({ ...filters, machine })} />
    </div>
    {top && <Card className="pd-surface pd-log">
      <style>{`
        .pd-2027 .pd-log .ant-card-body{display:block}
        .pd-2027 .pd-log .ant-table{font-variant-numeric:tabular-nums}
        .pd-2027 .pd-log .ant-table-cell{overflow-wrap:anywhere;vertical-align:top}
        .pd-2027 .pd-log .ant-table-cell small{display:block;line-height:1.45}
        .pd-2027 .pd-log .pd-log-filters{display:grid;gap:20px;grid-template-columns:1fr .8fr 1.25fr;margin-block:20px}
        .pd-2027 .pd-log-reason{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;line-height:1.4}
        .pd-2027 .pd-log-reason+.pd-log-reason{margin-top:8px}
        .pd-2027 .pd-log-amount{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
        @container(max-width:560px){
          .pd-2027 .pd-log .pd-log-filters{grid-template-columns:1fr 1fr}
          .pd-2027 .pd-log .pd-log-filters label:last-child{grid-column:1/-1}
          .pd-2027 .pd-log .pd-switch{border-radius:16px;flex-wrap:wrap}
          .pd-2027 .pd-log .pd-switch button{flex:1}
        }
        @container(max-width:420px){
          .pd-2027 .pd-log :is(.ant-table-thead,colgroup){display:none}
          .pd-2027 .pd-log .ant-table-row{display:grid;grid-template-columns:1fr auto;border-bottom:1px solid ${t.colorBorderSecondary}}
          .pd-2027 .pd-log .ant-table-row .ant-table-cell{border:0}
          .pd-2027 .pd-log .ant-table-row td:nth-child(2){grid-row:2;grid-column:1/-1}
        }
      `}</style>
      <div className="pd-between">
        <h2>Downtime Log</h2>
        <div className="pd-switch" role="group" aria-label="Downtime log view">
          {['Grouped by Machine', 'Event-by-Event Log'].map((label, i) =>
            <button key={label} aria-pressed={events === !!i} onClick={() => change({ ...filters, events: !!i })}>{label}</button>)}
        </div>
      </div>
      {!!data.fallback && <small>Entry totals used for {fmt(data.fallback)} records without individual downtime lines.</small>}
      {data.maintenance === undefined && <small>Checking job card dates…</small>}
      {data.maintenance === null && <small>Job cards unavailable. Only total logged downtime is shown.</small>}
      {!!data.conflicts && <small>Shift totals used for {fmt(data.conflicts)} entries with conflicting downtime details.</small>}
      <div className="pd-log-filters">
        {field('Department / Stage', filters.stage, stages, selectStage)}
        {field('Machine', filters.machine, data.stations.map(r => ({ value: r.machineKey,
          label: prefix(r) + r.machine + (r.machine === 'Unassigned' ? ' · ' + r.stage : '') })),
          machine => change({ ...filters, machine }))}
        {field('Downtime Reason', filters.reason, data.stageReasons.map(r => ({ value: r.key, label: r.name, disabled: !r.hours })),
          reason => change({ ...filters, reason }))}
      </div>
      <div className="pd-between" style={{ marginBottom: t.marginSM }}>
        <strong aria-live="polite">{fmt(rows.length)} {rows.length === 1 ? 'event' : 'events'} · {duration(filteredHours)}</strong>
        <Button type="link" disabled={!filters.stage && !filters.machine && !filters.reason}
          onClick={() => change({ events })}>Clear Filters</Button>
      </div>
      {events ? <Table rowKey="key" dataSource={rows} pagination={pages} tableLayout="fixed" size="small" columns={[
        { title: 'Shift / Machine', width: '29%', render: (_, r) => <>
          <b>{r.machine}</b><small>{prefix(r)}{r.stage}</small><small>{r.date} · {r.shift}</small>
        </> },
        { title: 'Reason & Remarks', render: (_, r) => <>
          <b>{r.category}</b>{data.maintenance && <small style={{ color: data.maintenance.has(r.id) ? t.colorWarningText : t.colorPrimaryText }}>
            {data.maintenance.has(r.id) ? 'Job Card' : 'Shop-Floor'}
          </small>}{r.note && <small>{r.note}</small>}<small>Operator · {r.operator}</small>
        </> },
        { title: 'Duration', align: 'right', width: '22%', render: (_, r) => <>
          <b>{fmt(r.hours)} h</b><small>{fmt(r.hours * 60)} min</small>
        </> },
      ]} /> : <Table rowKey="key" dataSource={machines} pagination={pages} tableLayout="fixed" size="small" columns={[
        { title: 'Machine', width: '25%', render: (_, r) => <><b>{r.machine}</b>
          <small>{allDivisions && divisions[r.division] + ' · '}{r.stages}</small>
          <small>{fmt(r.count)} {r.count === 1 ? 'event' : 'events'}</small></> },
        { title: 'Downtime by Reason', render: (_, r) => r.breakdown.map(group => {
          const accent = group.job ? t.colorWarning : t.colorPrimary;
          return <div key={group.name} style={{ marginBottom: t.marginXS }}>
            <div className="pd-between" style={{ background: group.job ? t.colorWarningBg : t.colorPrimaryBg,
              color: group.job ? t.colorWarningText : t.colorPrimaryText, borderRadius: t.borderRadiusSM,
              padding: '4px 8px', marginBottom: t.marginXXS, fontWeight: 700 }}>
              <span>{group.name}</span><span style={{ whiteSpace: 'nowrap' }}>{fmt(group.hours)} h</span>
            </div>
            {group.reasons.map(reason => <div key={reason.key} className="pd-log-reason">
              <span>{reason.name}</span>
              <span className="pd-log-amount">
                <span aria-hidden="true" style={{ width: 42, height: 5, borderRadius: 6, background: t.colorFillSecondary }}>
                  <span style={{ display: 'block', width: reason.hours / r.hours * 100 + '%', height: '100%',
                    borderRadius: 6, background: accent }} />
                </span>
                <b>{fmt(reason.hours)} h</b>
              </span>
            </div>)}
          </div>;
        }) },
        { title: 'Total Logged', align: 'right', width: '21%', render: (_, r) => <>
          <b>{fmt(r.hours)} h</b><small>{fmt(r.hours * 60)} min</small>
        </> },
      ]} />}
    </Card>}
    <DateWiseSummary key={filters.stage ?? 'all'} times={data.times} stage={filters.stage} />
  </>;
}
