import React from 'react';
import { Button, Card, Empty, Select, Spin, Table, theme } from 'antd';
import { ClockCircleOutlined, SettingOutlined, ToolOutlined } from '@ant-design/icons';
import { divisions, fmt, pct, ratio, type TimeRecord } from './model';
import { duration, stageKey, type Analysis, type LogFilters } from './downtime';

type Props = { data: Analysis; filters: LogFilters; change: (next: LogFilters) => void; allDivisions: boolean };

export function DowntimeAnalysis({ data, filters, change, allDivisions }: Props) {
  const { token: t } = theme.useToken();
  const { total, scheduled, reasons, worst, rows, machines, filteredHours, events, pending } = data;
  // The highest total can belong to Other even though its bar is always last.
  const top = total ? reasons.reduce((best, r) => r.hours > best.hours ? r : best) : undefined;
  const share = (hours: number) => pct(ratio(hours, total));
  const prefix = (r: TimeRecord) => allDivisions ? r.division.slice(-3) + ' · ' : '';
  const cards = [
    { label: 'Total Downtime', icon: <ClockCircleOutlined />, value: fmt(total) + ' h',
      detail: scheduled ? fmt(total * 60) + ' min · ' + pct(ratio(total, scheduled)) + ' of ' + fmt(scheduled) + ' scheduled hours'
        : 'No scheduled hours recorded' },
    { label: 'Top Downtime Reason', icon: <ToolOutlined />, value: pending ? 'Loading…' : top?.name ?? '—',
      detail: pending ? 'Checking incident details' : top ? fmt(top.hours) + ' h · ' + share(top.hours) + ' of downtime' : 'No recorded downtime' },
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
  const pages = { pageSize: 12, showSizeChanger: false, hideOnSinglePage: true };
  return <>
    <style>{`
      .pd-2027 .pd-loss-grid{display:grid;gap:24px;grid-template-columns:repeat(auto-fit,minmax(min(245px,100%),1fr))}
      .pd-2027 .pd-loss-row{width:100%;display:grid;align-items:center;grid-template-columns:minmax(0,1fr) minmax(0,2fr) 90px 70px;gap:20px;padding:12px 16px;border-radius:${t.borderRadiusLG}px;border:1px solid ${t.colorBorderSecondary};background:${t.colorBgContainer};color:${t.colorText};cursor:pointer;font:inherit;font-variant-numeric:tabular-nums;text-align:right}
      .pd-2027 .pd-loss-row:disabled{cursor:default;color:${t.colorTextSecondary}}
      .pd-2027 .pd-loss-row:enabled:hover,.pd-2027 .pd-loss-row[aria-pressed=true]{background:${t.colorPrimaryBg};border-color:${t.colorPrimaryBorderHover}}
      .pd-2027 .pd-loss-row:focus-visible{outline:2px solid ${t.colorPrimary};outline-offset:2px}
      @media(max-width:720px){.pd-2027 .pd-loss-row{grid-template-columns:1fr auto auto;gap:8px}.pd-2027 .pd-loss-track{grid-column:1/-1;grid-row:2}}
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
    {pending ? <Card className="pd-surface">
      <div role="status" style={{ display: 'flex', alignItems: 'center', gap: t.margin }}>
        <Spin size="small" /> Loading downtime reasons and shift logs…
      </div>
    </Card> : <>
    <Card className="pd-surface">
      <div className="pd-between">
        <h2>Downtime by Reason</h2>
        <small>{fmt(total)} h · Select a reason to filter the log</small>
      </div>
      {!!data.fallback && <small>Entry totals used for {fmt(data.fallback)} records with unavailable or inconsistent incident details.</small>}
      {!top ? <Empty description="No downtime recorded for these filters." /> :
        <div style={{ display: 'grid', gap: t.marginXS, marginTop: 20 }}>
          {reasons.map(r => <button key={r.key} className="pd-loss-row" disabled={!r.hours} aria-pressed={filters.reason === r.key}
            onClick={() => change({ ...filters, reason: filters.reason === r.key ? undefined : r.key })}>
            <b style={{ textAlign: 'left', overflowWrap: 'anywhere' }}>{r.name}</b>
            <span className="pd-loss-track" style={{ background: t.colorFillSecondary, height: 10, borderRadius: 12 }}>
              <span style={{ display: 'block', height: '100%', borderRadius: 12, background: t.colorPrimary,
                width: r.hours / total * 100 + '%' }} />
            </span>
            <strong>{fmt(r.hours)} h</strong><span>{share(r.hours)}</span>
          </button>)}
        </div>}
    </Card>
    {top && <Card className="pd-surface">
      <div className="pd-between">
        <h2>Downtime Log</h2>
        <div className="pd-switch" role="group" aria-label="Downtime log view">
          {['Grouped by Machine', 'Event-by-Event Log'].map((label, i) =>
            <button key={label} aria-pressed={events === !!i} onClick={() => change({ ...filters, events: !!i })}>{label}</button>)}
        </div>
      </div>
      <div className="pd-loss-grid" style={{ marginBlock: 20 }}>
        {field('Department / Stage', filters.stage, data.stages.map(r => ({ value: stageKey(r), label: prefix(r) + r.stage })),
          stage => change({ ...filters, stage, machine: undefined }))}
        {field('Machine', filters.machine, data.stations.map(r => ({ value: r.machineKey,
          label: prefix(r) + r.machine + (r.machine === 'Unassigned' ? ' · ' + r.stage : '') })),
          machine => change({ ...filters, machine }))}
        {field('Downtime Reason', filters.reason, reasons.map(r => ({ value: r.key, label: r.name, disabled: !r.hours })),
          reason => change({ ...filters, reason }))}
      </div>
      <div className="pd-between" style={{ marginBottom: t.marginSM }}>
        <strong aria-live="polite">{fmt(rows.length)} {rows.length === 1 ? 'event' : 'events'} · {duration(filteredHours)}</strong>
        <Button type="link" disabled={!filters.stage && !filters.machine && !filters.reason}
          onClick={() => change({ events })}>Clear Filters</Button>
      </div>
      {events ? <Table rowKey="key" dataSource={rows} pagination={pages} scroll={{ x: 850 }} size="middle" columns={[
        { title: 'Date & Shift', width: 140, render: (_, r) => <><b>{r.date}</b><br /><small>{r.shift}</small></> },
        { title: 'Machine & Stage', width: 170, render: (_, r) => <><b>{r.machine}</b><br /><small>{prefix(r)}{r.stage}</small></> },
        { title: 'Reason & Remarks', render: (_, r) => <div style={{ overflowWrap: 'anywhere' }}><b>{r.category}</b>
          {r.note && <><br /><small>{r.note}</small></>}</div> },
        { title: 'Duration', width: 170, render: (_, r) => <b>{duration(r.hours)}</b> },
        { title: 'Operator', width: 160, dataIndex: 'operator' },
      ]} /> : <Table rowKey="key" dataSource={machines} pagination={pages} scroll={{ x: 680 }} size="middle" columns={[
        { title: 'Machine & Stage', width: 200, render: (_, r) => <><b>{r.machine}</b><br />
          <small>{allDivisions && divisions[r.division] + ' · '}{r.stages}</small></> },
        { title: 'Downtime by Reason', render: (_, r) => r.reasons.map(reason =>
          <div key={reason.key} className="pd-between"><span>{reason.name}</span><b>{fmt(reason.hours)} h</b></div>) },
        { title: 'Events', align: 'right', width: 90, dataIndex: 'count' },
        { title: 'Total Downtime', align: 'right', width: 180, render: (_, r) => <b>{duration(r.hours)}</b> },
      ]} />}
    </Card>}
    </>}
  </>;
}
