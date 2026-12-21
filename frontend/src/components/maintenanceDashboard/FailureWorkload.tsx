import React from 'react';
import { Empty, Tag, Tooltip, theme } from 'antd';
import { ChartPanel } from './ChartPanel';
import { fmt, type CategoryRow, type WorkloadRow } from './model';

const TOP = 6;

/** One labelled horizontal bar: name on its own line, bar and figure beneath, so labels never overlap. */
function BarRow({ name, tag, value, note, parts, max, title }: {
  name: string; tag?: React.ReactNode; value: string; note?: string; max: number; title: string;
  parts: { amount: number; color: string }[];
}) {
  const { token: t } = theme.useToken();
  return (
    <li style={{ display: 'grid', gap: 6 }}>
      <div className="md-between" style={{ gap: 8, flexWrap: 'nowrap' }}>
        <span className="md-clip" style={{ fontWeight: 600, minWidth: 0 }} title={name}>{name}{tag}</span>
        <strong style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{value}</strong>
      </div>
      <Tooltip title={title}>
        <div style={{ display: 'flex', height: 10, borderRadius: 999, overflow: 'hidden', background: t.colorFillSecondary }}>
          {parts.map((p, i) => (
            <span key={i} style={{ width: `${max ? (p.amount / max) * 100 : 0}%`, background: p.color, display: 'block' }} />
          ))}
        </div>
      </Tooltip>
      {note && <small>{note}</small>}
    </li>
  );
}

/** Top failure causes (by breakdowns, with downtime) and technician workload (assigned, done, open). */
export function FailureWorkload({ causes, workload }: { causes: CategoryRow[]; workload: WorkloadRow[] }) {
  const { token: t } = theme.useToken();
  const topCauses = causes.slice(0, TOP);
  const maxCause = Math.max(0, ...topCauses.map(c => c.count));
  const topWork = workload.slice(0, TOP);
  const maxWork = Math.max(0, ...topWork.map(w => w.assigned));
  const list: React.CSSProperties = { listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 18 };

  return (
    <ChartPanel title="Top Failure Causes & Technician Workload"
      subtitle="Breakdown causes in the period, and the job cards each technician carried.">
      <div style={{ display: 'grid', gap: 28 }}>
        <section aria-label="Top failure causes" style={{ display: 'grid', gap: 14 }}>
          <span className="md-label">Top Failure Causes</span>
          {!topCauses.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No categorised breakdowns in the period." /> : (
            <ul style={list}>
              {topCauses.map(c => (
                <BarRow key={c.name} name={c.name} max={maxCause}
                  value={`${fmt(c.count, 0)} breakdown${c.count === 1 ? '' : 's'}`}
                  note={`${fmt(c.hours, 1)} h downtime`}
                  title={`${c.name}: ${fmt(c.count, 0)} breakdowns · ${fmt(c.hours, 1)} h downtime`}
                  parts={[{ amount: c.count, color: t.colorError }]} />
              ))}
            </ul>
          )}
        </section>
        <section aria-label="Technician workload" style={{ display: 'grid', gap: 14, paddingTop: 24, borderTop: `1px solid ${t.colorBorderSecondary}` }}>
          <div className="md-between">
            <span className="md-label">Technician Workload</span>
            <small style={{ display: 'inline-flex', gap: 12 }}>
              <span><i style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: t.colorSuccess, marginInlineEnd: 6 }} />Done</span>
              <span><i style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: t.colorPrimary, marginInlineEnd: 6 }} />Open</span>
            </small>
          </div>
          {!topWork.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No technicians assigned in the period." /> : (
            <ul style={list}>
              {topWork.map(w => (
                <BarRow key={w.key} name={w.name} max={maxWork}
                  tag={w.external ? <Tag style={{ marginInlineStart: 8 }}>External</Tag> : undefined}
                  value={`${fmt(w.assigned, 0)} assigned`}
                  note={`${fmt(w.completed, 0)} done · ${fmt(w.open, 0)} open · ${fmt(w.workHours, 1)} h worked`}
                  title={`${w.name}: ${fmt(w.completed, 0)} done, ${fmt(w.open, 0)} open of ${fmt(w.assigned, 0)} assigned`}
                  parts={[{ amount: w.completed, color: t.colorSuccess }, { amount: Math.max(0, w.assigned - w.completed), color: t.colorPrimary }]} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </ChartPanel>
  );
}
