import React, { useMemo } from 'react';
import { Tooltip, theme } from 'antd';
import {
  CheckCircleOutlined, ClockCircleOutlined, FileSearchOutlined, PlayCircleOutlined, ProfileOutlined, RightOutlined,
} from '@ant-design/icons';
import { fmt } from './model';

/** Job card lifecycle groups, in workflow order. Cancelled cards are left out of the dashboard entirely. */
export const STATUS_GROUPS = [
  { key: 'open', label: 'Open / Not Started', statuses: ['OPEN', 'ASSIGNED'], hint: 'Reported or assigned, awaiting start.' },
  {
    key: 'started', label: 'Started / In Progress', statuses: ['IN_PROGRESS', 'ON_HOLD', 'WAITING_FOR_PARTS', 'RETURNED', 'REJECTED'],
    hint: 'Being worked on, on hold, waiting for parts, or returned for rework.',
  },
  { key: 'review', label: 'Pending Review', statuses: ['COMPLETED', 'PENDING_VERIFICATION', 'VERIFIED'], hint: 'Repair finished, awaiting supervisor close.' },
  { key: 'closed', label: 'Closed / Done', statuses: ['CLOSED', 'APPROVED'], hint: 'Completed and closed.' },
] as const;
type GroupKey = typeof STATUS_GROUPS[number]['key'];

const ICONS: Record<GroupKey | 'total', React.ReactNode> = {
  total: <ProfileOutlined />, open: <ClockCircleOutlined />, started: <PlayCircleOutlined />,
  review: <FileSearchOutlined />, closed: <CheckCircleOutlined />,
};

/**
 * Five status cards: Total, Open / Not Started, Started / In Progress, Pending Review, Closed / Done.
 * Counts cover job cards reported in the applied period and division; each card opens those job cards.
 */
export function StatusStrip({ cards, periodText, openJobCards, actions }: {
  cards: any[];
  periodText: string;
  /** Opens the job card list, limited to these statuses. */
  openJobCards: (statuses?: readonly string[]) => void;
  actions?: React.ReactNode;
}) {
  const { token: t } = theme.useToken();
  const counts = useMemo(() => {
    const out: Record<GroupKey, number> = { open: 0, started: 0, review: 0, closed: 0 };
    for (const c of cards) {
      const status = String(c?.currentStatus || '').toUpperCase();
      const group = STATUS_GROUPS.find(g => (g.statuses as readonly string[]).includes(status));
      if (group) out[group.key] += 1;
    }
    return out;
  }, [cards]);
  const total = cards.length;
  const accent: Record<GroupKey | 'total', string> = {
    total: t.colorPrimary, open: t.colorWarning, started: t.colorInfo, review: t.purple6, closed: t.colorSuccess,
  };
  const share = (n: number) => (total ? `${fmt((n / total) * 100, 0)}% of total` : 'No job cards');

  const tiles = [
    { key: 'total' as const, label: 'Total Job Cards', value: total, note: periodText, hint: 'Every job card reported in the period, except cancelled ones.', statuses: STATUS_GROUPS.flatMap(g => g.statuses) as readonly string[] },
    ...STATUS_GROUPS.map(g => ({ key: g.key, label: g.label, value: counts[g.key], note: share(counts[g.key]), hint: g.hint, statuses: g.statuses })),
  ];

  return (
    <section aria-label="Job Card Status Breakdown" style={{ display: 'grid', gap: t.margin }}>
      <style>{`
        .md-status{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:${t.marginLG}px}
        .md-status-card{position:relative;overflow:hidden;display:grid;gap:6px;align-content:start;text-align:left;cursor:pointer;
          padding:18px 18px 16px;border-radius:${t.borderRadiusLG}px;border:1px solid ${t.colorBorderSecondary};background:${t.colorBgContainer};
          color:${t.colorText};font:inherit;box-shadow:${t.boxShadowTertiary};transition:border-color .18s,box-shadow .18s,transform .18s}
        .md-status-card::before{content:"";position:absolute;inset:0 0 auto 0;height:3px;background:var(--md-accent)}
        .md-status-card:hover{border-color:${t.colorPrimaryHover};box-shadow:${t.boxShadowSecondary};transform:translateY(-1px)}
        .md-status-card:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
        .md-status-card .md-status-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
        .md-status-card .md-status-icon{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:8px;
          color:var(--md-accent);background:${t.colorFillAlter};font-size:15px}
        .md-status-card strong{font-size:32px;line-height:1.1;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
        .md-status-card small{color:${t.colorTextSecondary};font-size:${t.fontSizeSM}px;font-variant-numeric:tabular-nums}
        .md-status-card .md-status-go{color:${t.colorTextTertiary};font-size:11px}
        .md-status-card:hover .md-status-go{color:${t.colorPrimaryText}}
        .md-status-card[data-total=true]{background:${t.colorPrimaryBg};border-color:${t.colorPrimaryBorder}}
        @media(max-width:1250px){.md-status{grid-template-columns:repeat(3,minmax(0,1fr))}}
        @media(max-width:680px){.md-status{grid-template-columns:repeat(2,minmax(0,1fr))}.md-status>:first-child{grid-column:1/-1}}
      `}</style>
      <div className="md-between">
        <div>
          <span className="md-label">Job Card Status Breakdown</span>
          <small>{periodText} · select a card to open those job cards</small>
        </div>
        {actions}
      </div>
      <div className="md-status">
        {tiles.map(tile => (
          <Tooltip key={tile.key} title={tile.hint}>
            <button type="button" className="md-status-card" data-total={tile.key === 'total'}
              style={{ '--md-accent': accent[tile.key] } as React.CSSProperties}
              aria-label={`${tile.label}: ${fmt(tile.value, 0)}. Open these job cards.`}
              onClick={() => openJobCards(tile.statuses)}>
              <span className="md-status-head">
                <span className="md-label">{tile.label}</span>
                <span className="md-status-icon" aria-hidden>{ICONS[tile.key]}</span>
              </span>
              <strong>{fmt(tile.value, 0)}</strong>
              <small>{tile.note}</small>
              <span className="md-status-go">View job cards <RightOutlined style={{ fontSize: 9 }} /></span>
            </button>
          </Tooltip>
        ))}
      </div>
    </section>
  );
}
