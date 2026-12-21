import React, { useMemo } from 'react';
import { Button, Tooltip, theme } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import { ChartPanel } from './ChartPanel';
import { fmt } from './model';

/** Job card lifecycle stages, in workflow order. Cancelled cards are left out of the dashboard entirely. */
export const LIFECYCLE = [
  { key: 'open', label: 'Open / Not Started', statuses: ['OPEN', 'ASSIGNED'], hint: 'Reported or assigned, awaiting start.' },
  {
    key: 'progress', label: 'In Progress', statuses: ['IN_PROGRESS', 'ON_HOLD', 'WAITING_FOR_PARTS', 'REJECTED'],
    hint: 'Being worked on, on hold, waiting for parts, or returned for rework.',
  },
  { key: 'review', label: 'Pending Review', statuses: ['COMPLETED', 'PENDING_VERIFICATION', 'VERIFIED'], hint: 'Repair finished, awaiting supervisor close.' },
  { key: 'closed', label: 'Closed / Done', statuses: ['CLOSED', 'APPROVED'], hint: 'Completed and closed.' },
] as const;
type StageKey = typeof LIFECYCLE[number]['key'];
const ALL_STATUSES: readonly string[] = LIFECYCLE.flatMap(g => g.statuses);

/**
 * Horizontal lifecycle pipeline: one proportional bar for the period's job cards, split into the four stages,
 * with an exact count and share under each. Every stage opens those job cards.
 */
export function LifecyclePipeline({ cards, openJobCards }: {
  cards: any[];
  openJobCards: (statuses: readonly string[]) => void;
}) {
  const { token: t } = theme.useToken();
  const counts = useMemo(() => {
    const out: Record<StageKey, number> = { open: 0, progress: 0, review: 0, closed: 0 };
    for (const c of cards) {
      const status = String(c?.currentStatus || '').toUpperCase();
      const stage = LIFECYCLE.find(g => (g.statuses as readonly string[]).includes(status));
      if (stage) out[stage.key] += 1;
    }
    return out;
  }, [cards]);
  const total = LIFECYCLE.reduce((n, g) => n + counts[g.key], 0);
  const color: Record<StageKey, string> = { open: t.colorWarning, progress: t.colorInfo, review: t.purple6, closed: t.colorSuccess };
  const pct = (n: number) => (total ? (n / total) * 100 : 0);

  return (
    <ChartPanel title="Job Card Lifecycle"
      subtitle="Where this period's job cards stand today. Select a stage to open those job cards."
      extra={<Button type="link" onClick={() => openJobCards(ALL_STATUSES)} style={{ paddingInline: 0, fontWeight: 600 }}>
        {fmt(total, 0)} job card{total === 1 ? '' : 's'} <RightOutlined style={{ fontSize: 10 }} />
      </Button>}>
      <style>{`
        .md-pipe{display:flex;width:100%;height:16px;border-radius:999px;overflow:hidden;background:${t.colorFillSecondary};gap:2px}
        .md-pipe button{border:0;padding:0;margin:0;cursor:pointer;min-width:6px;transition:filter .18s}
        .md-pipe button:hover{filter:brightness(1.08) saturate(1.1)}
        .md-pipe button:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
        .md-stages{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:${t.marginLG}px;margin-top:${t.marginLG}px}
        .md-stage{display:grid;gap:4px;text-align:left;padding:14px 16px;border-radius:12px;border:1px solid ${t.colorBorderSecondary};
          background:${t.colorBgContainer};color:${t.colorText};font:inherit;cursor:pointer;transition:border-color .18s,background .18s}
        .md-stage:hover{border-color:${t.colorPrimaryHover};background:${t.colorFillAlter}}
        .md-stage:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
        .md-stage .md-stage-name{display:flex;align-items:center;gap:8px}
        .md-stage .md-stage-name i{width:10px;height:10px;border-radius:3px;flex:none}
        .md-stage strong{font-size:26px;font-weight:700;line-height:1.15;font-variant-numeric:tabular-nums}
        @media(max-width:900px){.md-stages{grid-template-columns:repeat(2,minmax(0,1fr))}}
      `}</style>
      <div className="md-pipe" role="list" aria-label="Job card lifecycle">
        {total === 0 ? null : LIFECYCLE.filter(g => counts[g.key] > 0).map(g => (
          <Tooltip key={g.key} title={`${g.label}: ${fmt(counts[g.key], 0)} (${fmt(pct(counts[g.key]), 1)}%)`}>
            <button type="button" role="listitem" aria-label={`${g.label}: ${fmt(counts[g.key], 0)}. Open these job cards.`}
              style={{ flex: `${counts[g.key]} 1 0`, background: color[g.key] }}
              onClick={() => openJobCards(g.statuses)} />
          </Tooltip>
        ))}
      </div>
      <div className="md-stages">
        {LIFECYCLE.map(g => (
          <Tooltip key={g.key} title={g.hint}>
            <button type="button" className="md-stage" onClick={() => openJobCards(g.statuses)}
              aria-label={`${g.label}: ${fmt(counts[g.key], 0)}. Open these job cards.`}>
              <span className="md-stage-name"><i aria-hidden style={{ background: color[g.key] }} /><span className="md-label">{g.label}</span></span>
              <strong>{fmt(counts[g.key], 0)}</strong>
              <small>{total ? `${fmt(pct(counts[g.key]), 1)}% of ${fmt(total, 0)}` : 'No job cards'}</small>
            </button>
          </Tooltip>
        ))}
      </div>
    </ChartPanel>
  );
}
