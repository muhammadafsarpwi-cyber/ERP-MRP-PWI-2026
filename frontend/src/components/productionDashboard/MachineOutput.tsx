import React, { useEffect, useMemo, useState } from 'react';
import { theme } from 'antd';
import { ArrowRightOutlined } from '@ant-design/icons';
import { datePKT, divisions, fmt, pct, ratio, summarize, type Snapshot, type Summary } from './model';
import { issueCounts, jobWindows, machineGroups, shiftStats, type Counts, type JobIndex, type MachineCardData } from './machineData';
import { calendarRange, hours, shiftCalendar, type Calendar } from './shiftCalendar';
import { MachineTimeStrip } from './MachineTimeStrip';
import { MachineShiftLogs } from './MachineShiftLogs';

function countLabel(counts: Counts | null | undefined, keys: string[]) {
  if (counts === undefined) return 'Loading…';
  if (!counts) return 'Unavailable';
  const value = keys.reduce((sum, key) => sum + (counts.get(key) ?? 0), 0);
  return Number.isFinite(value) ? fmt(value) : 'Unavailable';
}

function ProductionBar({ output, planned }: { output: MachineCardData['outputs'][number]; planned: Calendar['planned'] }) {
  const { token: t } = theme.useToken();
  const { target, actual, shared, unit } = output;
  const plan = shared ? null : target;
  const gap = plan == null ? null : plan - actual;
  const percent = ratio(actual, plan ?? 0);
  const { runningFraction, downtimePercent, downtime } = useMemo(() => shiftStats(output.logs, planned), [output.logs, planned]);
  const efficiency = plan && runningFraction ? ratio(actual, plan * runningFraction) : null;
  // Achieved output takes precedence when production has recovered some or all downtime loss.
  const achieved = Math.max(0, Math.min(100, percent ?? 0));
  const loss = Math.min(100 - achieved, downtimePercent ?? 0);
  const remaining = 100 - achieved - loss;
  const lostTime = downtimePercent == null || downtime == null ? '—' : fmt(downtime) + ' h · ' + pct(downtimePercent);
  const segments = [
    { color: t.colorSuccess, width: achieved, label: 'Achieved', value: pct(percent) },
    { color: t.colorWarning, width: loss, label: 'Shift downtime', value: lostTime },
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

function MachineCard({ machine, stage, jobs, issues, open, calendar }: {
  machine: MachineCardData; stage: string; jobs: 'loading' | 'unavailable' | 'ready'; issues: string; open: () => void; calendar: Calendar;
}) {
  const { token: t } = theme.useToken();
  const { code, name, outputs } = machine;
  const { stats } = calendar;
  return <article className="pd-surface pd-machine">
    <div className="pd-between">
      <h3 style={{ margin: 0, fontSize: t.fontSizeHeading4 }}>{code}</h3>
      <span style={{ background: t.colorPrimaryBg, color: t.colorPrimaryText, borderRadius: 24,
        padding: '4px 12px', fontSize: t.fontSizeSM, fontWeight: 600 }}>{stage}</span>
    </div>
    {name && name !== code && <small>{name}</small>}
    <div style={{ display: 'grid', gap: 20, marginBlock: 20 }}>
      {jobs === 'loading' ? <small>Loading maintenance hours…</small> :
        <MachineTimeStrip compact calendar={calendar} unavailable={jobs === 'unavailable'} />}
      {outputs.length ? outputs.map(output => <ProductionBar key={output.unit} output={output} planned={calendar.planned} />)
        : calendar.logged ? <strong>Entered · 0 {calendar.unit}</strong>
          : <small>No entries for these filters.</small>}
    </div>
    <div className="pd-machine-details">
      <div><span className="pd-label">Downtime + Idle</span>
        <b>{jobs === 'loading' ? '—' : hours(calendar.total) + ' · ' + pct(ratio(calendar.total, calendar.available))}</b>
        {calendar.days.some(day => day.pending) && <small style={{ color: t.colorPrimaryText }}>TODAY · PENDING ENTRY</small>}
        <small>{jobs === 'ready' ? 'Missing entry time' : 'Unverified idle'} · {jobs === 'loading' ? '—' : hours(calendar.missingHours)}</small>
        {(stats.running ?? 0) + (stats.downtime ?? 0) > stats.scheduled + 0.01 &&
          <small style={{ color: t.colorWarningText }}>Logged time exceeds scheduled hours</small>}
        {stats.partial && <small>Partial time logs</small>}
      </div>
      <div><span className="pd-label">Job Card Coverage</span>
        <b>{jobs === 'loading' ? 'Loading…' : jobs === 'unavailable' ? 'Unavailable' : hours(calendar.jobHours)}</b>
        {jobs === 'ready' && <small>{fmt(calendar.jobCount)} {calendar.jobCount === 1 ? 'card' : 'cards'} · {hours(calendar.loggedOnJobs)} logged + {hours(calendar.jobIdle)} idle</small>}
      </div>
      <div><span className="pd-label">Store Issues (SIN)</span><b>{issues}</b><small>Tooling and spares</small></div>
      <div><span className="pd-label">Reject Rate</span>
        <b>{outputs.length ? outputs.map((o, i) => <React.Fragment key={o.unit}>
          {i > 0 && ' · '}{pct(ratio(o.scrap, o.actual + o.scrap))}
          {outputs.length > 1 && <span style={{ whiteSpace: 'nowrap' }}> {o.unit}</span>}
        </React.Fragment>) : '—'}</b>
        <small>Operators · {stats.operators.join(', ') || '—'}</small>
      </div>
    </div>
    <div className="pd-between" style={{ marginTop: 8 }}>
      <small>{fmt(stats.count)} {stats.count === 1 ? 'entry' : 'entries'}</small>
      <button className="pd-link" onClick={open} aria-label={'View shift logs for ' + code}>View Shift Logs <ArrowRightOutlined /></button>
    </div>
  </article>;
}

// Retain only the scoped maintenance windows and issue counts for this snapshot.
const jobCache = new WeakMap<Snapshot, JobIndex | null>();
const issueCache = new WeakMap<Snapshot, Counts | null>();

function useSnapshotLookup<T>(snapshot: Snapshot, cache: WeakMap<Snapshot, T | null>,
  load: (snapshot: Snapshot, signal: AbortSignal) => Promise<T>) {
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
  const [today, setToday] = useState(() => datePKT());
  useEffect(() => {
    // Refresh the calendar at the PKT day boundary without polling the API.
    const midnight = Date.parse(today + 'T00:00:00+05:00') + 86_400_000;
    const timer = window.setTimeout(() => setToday(datePKT()), Math.max(0, midnight - Date.now() + 100));
    return () => window.clearTimeout(timer);
  }, [today]);
  const range = useMemo(() => calendarRange(snapshot, today), [snapshot, today]);
  const groups = useMemo(() => {
    if (!range.excluded.size) return machineGroups(snapshot, summary);
    const lines = snapshot.lines.filter(line => !range.excluded.has(line.entryId));
    const machineTimes = snapshot.machineTimes.filter(time => !range.excluded.has(time.id));
    return machineGroups({ ...snapshot, lines, machineTimes }, summarize(lines, snapshot.departments));
  }, [snapshot, summary, range]);
  const [selection, setDetail] = useState<{ key: string; id: string }>();
  const detail = selection && groups.find(group => group.key === selection.key)?.machines.find(m => m.id === selection.id);
  const jobs = useSnapshotLookup(snapshot, jobCache, jobWindows);
  const issues = useSnapshotLookup(snapshot, issueCache, issueCounts);
  const calendars = useMemo(() => {
    const result = new Map<MachineCardData, Calendar>();
    for (const { stage, machines } of groups) {
      for (const machine of machines) {
        result.set(machine, shiftCalendar(range, stage, machine, jobs?.get(machine.id) ?? []));
      }
    }
    return result;
  }, [groups, range, jobs]);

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
    <small>Scheduled hours include overtime. Missing entries count only after midnight PKT. Sundays count only when the machine produces output.</small>
    {groups.filter(g => !selected || selected === g.key).map(({ key, stage, machines }) =>
      <section key={key} style={{ marginTop: 24 }}>
        <div className="pd-between" style={{ marginBottom: t.margin }}>
          <h2>{stage.stage}</h2><small>{divisions[stage.division]} · {machines.length} {machines.length === 1 ? 'station' : 'stations'}</small>
        </div>
        <div className="pd-machine-grid">
          {machines.map(machine => {
            const code = '|' + machine.code.trim().toUpperCase();
            const department = machine.id === 'department';
            const calendar = calendars.get(machine)!;
            return <MachineCard key={machine.id} machine={machine} stage={stage.stage} calendar={calendar}
              jobs={department || jobs === null ? 'unavailable' : jobs === undefined ? 'loading' : 'ready'}
              issues={department ? '—' : countLabel(issues, [machine.id, stage.division + code, code])}
              open={() => setDetail({ key, id: machine.id })} />;
          })}
        </div>
      </section>)}
    {detail && calendars.has(detail) && <MachineShiftLogs machine={detail} calendar={calendars.get(detail)!}
      shift={snapshot.filters.shift} loading={jobs === undefined} unavailable={jobs === null || detail.id === 'department'}
      close={() => setDetail(undefined)} />}
  </div>;
}
