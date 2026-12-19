import React, { useEffect, useMemo, useState } from 'react';
import { Drawer, Empty, theme } from 'antd';
import { ArrowRightOutlined } from '@ant-design/icons';
import { divisions, fmt, pct, ratio, type Snapshot, type Summary } from './model';
import { issueCounts, jobCounts, machineGroups, shiftStats, type Counts, type MachineCardData } from './machineData';
import { Register } from './Output';

function countLabel(counts: Counts | null | undefined, keys: string[]) {
  if (counts === undefined) return 'Loading…';
  if (!counts) return 'Unavailable';
  const value = keys.reduce((sum, key) => sum + (counts.get(key) ?? 0), 0);
  return Number.isFinite(value) ? fmt(value) : 'Unavailable';
}

function ProductionBar({ output }: { output: MachineCardData['outputs'][number] }) {
  const { token: t } = theme.useToken();
  const { target, actual, shared, unit } = output;
  const plan = shared ? null : target;
  const gap = plan == null ? null : plan - actual;
  const percent = ratio(actual, plan ?? 0);
  const { runningFraction, downtimePercent, downtime } = useMemo(() => shiftStats(output.logs), [output.logs]);
  const efficiency = plan && runningFraction ? ratio(actual, plan * runningFraction) : null;
  // Achieved output takes precedence when production has recovered some or all downtime loss.
  const achieved = Math.max(0, Math.min(100, percent ?? 0));
  const loss = Math.min(100 - achieved, downtimePercent ?? 0);
  const remaining = 100 - achieved - loss;
  const lostTime = downtimePercent == null || downtime == null ? '—' : fmt(downtime) + ' h · ' + pct(downtimePercent);
  const segments = [
    { color: t.colorSuccess, width: achieved, label: 'Achieved', value: pct(percent) },
    { color: t.colorWarning, width: loss, label: 'Downtime', value: lostTime },
    { color: t.colorError, width: remaining, label: 'Gap', value: pct(remaining) },
  ];
  return <div>
    <div className="pd-quantities">
      <div><span className="pd-label">Target Qty</span>{shared ? 'Shared' : plan ? fmt(plan) : '—'}</div>
      <div><span className="pd-label">Actual Produced Qty</span><strong style={{ color: t.colorPrimaryText }}>{fmt(actual)}</strong></div>
      <div><span className="pd-label">{gap != null && gap < 0 ? 'Surplus' : 'Remaining'}</span>{gap == null ? '—' : fmt(Math.abs(gap))}</div>
    </div>
    <div style={{ display: 'flex', alignItems: 'center', gap: t.marginSM, marginTop: t.marginXS }}>
      <small style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>{unit}</small>
      <div aria-hidden="true" style={{ display: 'flex', flex: 1, height: 14, borderRadius: 14,
        overflow: 'hidden', background: t.colorFillSecondary }}>
        {plan && segments.map(s => <span key={s.label} style={{ width: s.width + '%', background: s.color }} />)}
      </div>
      <strong style={{ whiteSpace: 'nowrap', fontSize: t.fontSizeLG }}>{plan ? pct(percent) : shared ? 'Shared plan' : 'No target'}</strong>
    </div>
    {plan && <div className="pd-between" style={{ marginTop: t.marginXS }}>
      {segments.map(s => (
        <small key={s.label}>
          <span style={{ display: 'flex', alignItems: 'center', gap: t.marginXXS }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: s.color }} />
            {s.label}
          </span>
          <b style={{ color: t.colorText, whiteSpace: 'nowrap' }}>{s.value}</b>
        </small>
      ))}
    </div>}
    <div className="pd-between" style={{ marginTop: t.marginXS }}>
      <small>Running Efficiency</small><strong>{pct(efficiency)}</strong>
    </div>
    {plan && downtimePercent != null && downtimePercent > loss &&
      <small>Downtime accounts for {pct(loss)} of the target after recovery.</small>}
  </div>;
}

function MachineCard({ machine, stage, jobs, issues, open }: {
  machine: MachineCardData; stage: string; jobs: string; issues: string; open: () => void;
}) {
  const { token: t } = theme.useToken();
  const { code, name, logs, outputs } = machine;
  const stats = useMemo(() => shiftStats(logs), [logs]);
  const time = (n: number | null, unit: string) => n == null ? 'Not logged' : fmt(n) + ' ' + unit;
  return <article className="pd-surface pd-machine">
    <div className="pd-between">
      <h3 style={{ margin: 0, fontSize: t.fontSizeHeading4 }}>{code}</h3>
      <span style={{ background: t.colorPrimaryBg, color: t.colorPrimaryText, borderRadius: 24,
        padding: '4px 12px', fontSize: t.fontSizeSM, fontWeight: 600 }}>{stage}</span>
    </div>
    {name && name !== code && <small>{name}</small>}
    <div style={{ display: 'grid', gap: 20, marginBlock: 20 }}>
      {outputs.length ? outputs.map(output => <ProductionBar key={output.unit} output={output} />)
        : <small>No completed entries for these filters.</small>}
    </div>
    <div className="pd-machine-details">
      <div><span className="pd-label">Scheduled</span>
        <b>{stats.count ? fmt(stats.scheduled) + ' h' : '—'}</b>
        <small>Running · {time(stats.running, 'h')}</small>
        <small>Downtime · {time(stats.downtime, 'h')}
          {stats.downtimePercent != null && ' (' + pct(stats.downtimePercent) + ')'}
        </small>
        {(stats.running ?? 0) + (stats.downtime ?? 0) > stats.scheduled + 0.01 &&
          <small style={{ color: t.colorWarningText }}>Logged time exceeds scheduled hours</small>}
        {stats.partial && <small>Partial time logs</small>}
      </div>
      <div><span className="pd-label">Job Cards</span><b>{jobs}</b><small>Maintenance requests</small></div>
      <div><span className="pd-label">Store Issues (SIN)</span><b>{issues}</b><small>Tooling and spares</small></div>
      <div><span className="pd-label">Reject Rate</span>
        <b>{outputs.length ? outputs.map((o, i) => <React.Fragment key={o.unit}>
          {i > 0 && ' · '}{pct(ratio(o.scrap, o.actual + o.scrap))}
          {outputs.length > 1 && <span style={{ whiteSpace: 'nowrap' }}> {o.unit}</span>}
        </React.Fragment>) : '—'}</b>
        <small>Operators · {stats.operators.join(', ') || '—'}</small>
      </div>
    </div>
    <div className="pd-between" style={{ marginTop: 20 }}>
      <small>{fmt(stats.count)} {stats.count === 1 ? 'entry' : 'entries'}</small>
      <button className="pd-link" onClick={open} aria-label={'View shift logs for ' + code}>View Shift Logs <ArrowRightOutlined /></button>
    </div>
  </article>;
}

// Cache only aggregate counts for the current applied snapshot, never the underlying documents.
const jobCache = new WeakMap<Snapshot, Counts | null>();
const issueCache = new WeakMap<Snapshot, Counts | null>();

function useCounts(snapshot: Snapshot, cache: typeof jobCache, load: typeof jobCounts) {
  const [counts, setCounts] = useState(() => cache.get(snapshot));
  useEffect(() => {
    if (cache.has(snapshot)) {
      setCounts(cache.get(snapshot));
      return;
    }
    setCounts(undefined);
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      load(snapshot, signal).catch(() => null).then(data => {
        if (signal.aborted) return;
        cache.set(snapshot, data);
        setCounts(data);
      });
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [snapshot, cache, load]);
  return counts;
}

export function MachineOutput({ snapshot, summary, selected, select }: {
  snapshot: Snapshot; summary: Summary; selected: string; select: (key: string) => void;
}) {
  const { token: t } = theme.useToken();
  const groups = useMemo(() => machineGroups(snapshot, summary), [snapshot, summary]);
  const [detail, setDetail] = useState<MachineCardData>();
  const jobs = useCounts(snapshot, jobCache, jobCounts);
  const issues = useCounts(snapshot, issueCache, issueCounts);

  return <div>
    <style>{`
      .pd-2027 .pd-machine-grid{display:grid;gap:24px;grid-template-columns:repeat(auto-fill,minmax(min(100%,370px),1fr))}
      .pd-2027 .pd-machine{position:relative;padding:20px;display:flex;flex-direction:column;overflow-wrap:anywhere;transition:border-color ${t.motionDurationMid}}
      .pd-2027 .pd-machine:is(:hover,:focus-within){border-color:${t.colorPrimaryHover}}
      .pd-2027 .pd-machine button::after{content:'';position:absolute;inset:0;border-radius:18px}
      .pd-2027 .pd-machine-details{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px;padding:16px;background:${t.colorFillAlter};border-radius:${t.borderRadiusLG}px;margin-top:auto}
      .pd-2027 .pd-machine-details small{display:block}
      .pd-2027 .pd-machine-details b{font-size:${t.fontSizeLG}px}
      .pd-2027 .pd-quantities{display:grid;gap:8px;grid-template-columns:1fr 1.3fr 1fr;font-size:${t.fontSizeLG}px;font-weight:700}
      .pd-2027 .pd-quantities>div{display:flex;flex-direction:column;justify-content:space-between}
      .pd-2027 .pd-quantities>div:last-child{text-align:right}
      .pd-2027 .pd-quantities>div:nth-child(2){text-align:center}
    `}</style>
    <div className="pd-switch pd-stages" role="group" aria-label="Machine department">
      <button aria-pressed={!selected} onClick={() => select('')}>All Machines</button>
      {groups.map(({ key, stage }) => <button key={key} aria-pressed={selected === key} onClick={() => select(key)}>
        {snapshot.filters.division === 'All' && stage.division.slice(-3) + ' · '}{stage.stage}
      </button>)}
    </div>
    <small>Scheduled hours include eight hours per recorded shift plus overtime. Job cards and posted store issues cover the full date range across shifts.</small>
    {groups.filter(g => !selected || selected === g.key).map(({ key, stage, machines }) =>
      <section key={key} style={{ marginTop: 24 }}>
        <div className="pd-between" style={{ marginBottom: t.margin }}>
          <h2>{stage.stage}</h2><small>{divisions[stage.division]} · {machines.length} {machines.length === 1 ? 'station' : 'stations'}</small>
        </div>
        <div className="pd-machine-grid">
          {machines.map(machine => {
            const code = '|' + machine.code.trim().toUpperCase();
            const department = machine.id === 'department';
            return <MachineCard key={machine.id} machine={machine} stage={stage.stage}
              jobs={department ? '—' : countLabel(jobs, [machine.id])}
              issues={department ? '—' : countLabel(issues, [machine.id, stage.division + code, code])}
              open={() => setDetail(machine)} />;
          })}
        </div>
      </section>)}
    <Drawer title={detail ? detail.code + ' · Shift Logs' : 'Shift Logs'} width="min(1100px, 96vw)" open={!!detail} onClose={() => setDetail(undefined)}>
      {detail?.logs.length ? <div style={{ fontVariantNumeric: 'tabular-nums' }}><Register lines={detail.logs} /></div>
        : <Empty description="No completed entries for these filters." />}
    </Drawer>
  </div>;
}
