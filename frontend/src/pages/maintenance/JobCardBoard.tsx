import React from 'react';
import { Button, Empty, Tooltip, theme } from 'antd';
import {
  AppstoreOutlined, AuditOutlined, CheckCircleOutlined, ClockCircleOutlined, EyeOutlined, PlayCircleOutlined,
  ProjectOutlined, TableOutlined, TeamOutlined, ToolOutlined,
} from '@ant-design/icons';
import type { JobCard } from './jobCards.types';
import { label } from './jobCards.types';
import { isExternalTechnicianRow, jobCardTechnicianName } from './jobCardFrame';

export type JobCardViewMode = 'table' | 'cards' | 'board';

/** Board columns, in workflow order. Cancelled job cards are not shown on the board. */
export const BOARD_COLUMNS = [
  { key: 'open', title: 'Reported / Open', hint: 'Newly reported breakdowns waiting to start', statuses: ['OPEN', 'ASSIGNED'], icon: <ClockCircleOutlined /> },
  { key: 'progress', title: 'In Progress', hint: 'Started with technicians or external mechanics on the job', statuses: ['IN_PROGRESS', 'ON_HOLD', 'WAITING_FOR_PARTS', 'REJECTED'], icon: <ToolOutlined /> },
  { key: 'review', title: 'Pending Review', hint: 'Completed repairs awaiting supervisor sign-off', statuses: ['PENDING_VERIFICATION', 'VERIFIED', 'COMPLETED'], icon: <AuditOutlined /> },
  { key: 'done', title: 'Closed / Done', hint: 'Closed and approved job cards', statuses: ['CLOSED', 'APPROVED'], icon: <CheckCircleOutlined /> },
] as const;
export type BoardColumnKey = typeof BOARD_COLUMNS[number]['key'];

export type BoardAction = { label: string; mode: 'start' | 'complete' | 'review' | 'rework' | 'other'; run: () => void };

const ms = (v?: string | null) => { if (!v) return null; const n = new Date(v).getTime(); return Number.isFinite(n) ? n : null; };
const DONE = new Set(['PENDING_VERIFICATION', 'VERIFIED', 'COMPLETED', 'CLOSED', 'APPROVED']);

function duration(minutes: number) {
  const m = Math.max(0, Math.round(minutes));
  if (m < 1) return '< 1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

/** Elapsed: reported to finished (or now). Working: logged active work, else started to finished (or now). */
function cardTimes(c: JobCard, now: number) {
  const done = DONE.has(c.currentStatus);
  const end = done ? (ms(c.completedAt) ?? ms(c.closedAt) ?? ms((c as any).approvedAt) ?? now) : now;
  const reported = ms(c.requestedAt);
  const started = ms(c.startedAt);
  const active = Number((c as any).timeMetrics?.activeWorkMinutes);
  return {
    elapsed: reported != null ? (end - reported) / 60000 : null,
    working: Number.isFinite(active) && active > 0 ? active : started != null ? (end - started) / 60000 : null,
  };
}

function priorityOf(p?: string | null) {
  const v = String(p || '').toUpperCase();
  if (v === 'CRITICAL' || v === 'URGENT' || v === 'EMERGENCY') return 'Critical' as const;
  if (v === 'HIGH') return 'High' as const;
  return 'Normal' as const;
}

function technicianList(c: JobCard) {
  const rows = (Array.isArray(c.technicians) ? c.technicians : []).slice()
    .sort((a: any, b: any) => (a.role === 'PRIMARY' ? -1 : 1) - (b.role === 'PRIMARY' ? -1 : 1));
  const seen = new Set<string>();
  return rows.map((t: any) => ({ name: jobCardTechnicianName(t), external: isExternalTechnicianRow(t) }))
    .filter(t => t.name && t.name !== '—' && !seen.has(t.name.toLowerCase()) && (seen.add(t.name.toLowerCase()), true));
}

/** List / board segmented switch in the shared ERP pill style. */
export function JobCardViewSwitch({ value, onChange }: { value: JobCardViewMode; onChange: (mode: JobCardViewMode) => void }) {
  const options: Array<{ value: JobCardViewMode; label: string; icon: React.ReactNode }> = [
    { value: 'table', label: 'List View', icon: <TableOutlined /> },
    { value: 'cards', label: 'Card View', icon: <AppstoreOutlined /> },
    { value: 'board', label: 'Board View', icon: <ProjectOutlined /> },
  ];
  return (
    <div className="jcb-switch" role="group" aria-label="Job card view">
      {options.map(o => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.icon}<span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/** Token-driven styles for the switch and the board. Rendered once by the page. */
export function JobCardBoardStyles() {
  const { token: t } = theme.useToken();
  return (
    <style>{`
      .jcb-switch{display:inline-flex;gap:4px;padding:3px;border-radius:28px;background:${t.colorFillAlter};border:1px solid ${t.colorBorder}}
      .jcb-switch button{display:inline-flex;align-items:center;gap:6px;padding:4px 14px;border-radius:24px;border:1px solid ${t.colorBorder};
        background:${t.colorBgContainer};color:${t.colorText};font:inherit;font-size:${t.fontSizeSM}px;font-weight:600;white-space:nowrap;cursor:pointer;
        transition:background ${t.motionDurationMid},border-color ${t.motionDurationMid},color ${t.motionDurationMid}}
      .jcb-switch button:hover{background:${t.colorPrimaryBg};border-color:${t.colorPrimaryHover};color:${t.colorPrimaryText}}
      .jcb-switch button[aria-pressed=true]{background:${t.colorPrimary};border-color:${t.colorPrimary};color:${t.colorTextLightSolid};font-weight:700;box-shadow:${t.boxShadowSecondary}}
      .jcb-switch button:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
      .jcb-board{display:grid;grid-template-columns:repeat(4,minmax(270px,1fr));gap:20px;overflow-x:auto;padding-bottom:4px;font-variant-numeric:tabular-nums}
      .jcb-col{display:flex;flex-direction:column;min-width:0;border-radius:16px;background:${t.colorFillAlter};border:1px solid ${t.colorBorderSecondary}}
      .jcb-col-head{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid ${t.colorBorderSecondary};position:relative}
      .jcb-col-head::before{content:"";position:absolute;inset:0 0 auto 0;height:3px;border-radius:16px 16px 0 0;background:var(--jcb-accent)}
      .jcb-col-icon{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:10px;color:var(--jcb-accent);
        background:color-mix(in srgb,var(--jcb-accent) 14%,transparent);border:1px solid color-mix(in srgb,var(--jcb-accent) 30%,transparent)}
      .jcb-col-title{font-weight:700;color:${t.colorText};line-height:1.2}
      .jcb-col-hint{display:block;font-size:${t.fontSizeSM}px;color:${t.colorTextSecondary};font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .jcb-count{margin-inline-start:auto;min-width:32px;text-align:center;padding:2px 10px;border-radius:20px;font-weight:700;
        background:${t.colorBgContainer};border:1px solid ${t.colorBorder};color:${t.colorText}}
      .jcb-list{display:grid;gap:12px;padding:12px;align-content:start;max-height:calc(100vh - 300px);min-height:160px;overflow-y:auto}
      .jcb-tile{position:relative;display:grid;gap:10px;padding:14px 14px 12px 16px;border-radius:12px;background:${t.colorBgContainer};
        border:1px solid ${t.colorBorderSecondary};box-shadow:${t.boxShadowTertiary};cursor:pointer;outline:none;
        transition:border-color ${t.motionDurationMid},box-shadow ${t.motionDurationMid},transform ${t.motionDurationMid}}
      .jcb-tile::before{content:"";position:absolute;left:0;top:10px;bottom:10px;width:3px;border-radius:0 3px 3px 0;background:var(--jcb-priority)}
      .jcb-tile:hover,.jcb-tile:focus-visible{border-color:${t.colorPrimaryHover};box-shadow:${t.boxShadowSecondary};transform:translateY(-1px)}
      .jcb-tile:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
      .jcb-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
      .jcb-no{font-weight:700;color:${t.colorText};font-size:${t.fontSize}px}
      .jcb-pill{display:inline-flex;align-items:center;gap:5px;padding:1px 9px;border-radius:20px;font-size:${t.fontSizeSM}px;font-weight:600;white-space:nowrap;
        color:var(--jcb-priority);background:color-mix(in srgb,var(--jcb-priority) 12%,transparent);border:1px solid color-mix(in srgb,var(--jcb-priority) 32%,transparent)}
      .jcb-pill i{width:6px;height:6px;border-radius:50%;background:currentColor}
      .jcb-machine{min-width:0}
      .jcb-machine strong{display:block;color:${t.colorText};font-weight:600}
      .jcb-machine span,.jcb-muted{display:block;font-size:${t.fontSizeSM}px;color:${t.colorTextSecondary};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .jcb-label{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:${t.colorTextTertiary}}
      .jcb-techs{display:flex;flex-wrap:wrap;gap:4px}
      .jcb-tech{padding:1px 8px;border-radius:12px;font-size:${t.fontSizeSM}px;background:${t.colorFillTertiary};color:${t.colorText};white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
      .jcb-tech.is-external{background:${t.colorWarningBg};color:${t.colorWarningText};border:1px solid ${t.colorWarningBorder}}
      .jcb-times{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:8px 10px;border-radius:10px;background:${t.colorFillAlter}}
      .jcb-times strong{display:block;font-size:${t.fontSize}px;font-weight:700;color:${t.colorText}}
      .jcb-actions{display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap;border-top:1px solid ${t.colorBorderSecondary};padding-top:10px}
      @media(max-width:1300px){.jcb-board{grid-template-columns:repeat(4,minmax(260px,1fr))}}
      @media(max-width:640px){.jcb-board{grid-template-columns:repeat(4,minmax(85vw,1fr));scroll-snap-type:x mandatory}.jcb-col{scroll-snap-align:start}.jcb-list{max-height:none}}
    `}</style>
  );
}

/** Four-column job card board. Counts are the live queue totals; tiles are the job cards on the current page. */
export function JobCardBoard({ rows, counts, actionFor, onView, machineOf }: {
  rows: JobCard[];
  counts: Record<BoardColumnKey, number>;
  actionFor: (card: JobCard) => BoardAction | null;
  onView: (card: JobCard) => void;
  machineOf: (card: JobCard) => { name: string; code: string };
}) {
  const { token: t } = theme.useToken();
  const accent: Record<BoardColumnKey, string> = { open: t.colorInfo, progress: t.colorWarning, review: t.purple6, done: t.colorSuccess };
  const priorityColor = { Critical: t.colorError, High: t.colorWarning, Normal: t.colorTextSecondary };
  const actionIcon = { start: <PlayCircleOutlined />, complete: <CheckCircleOutlined />, review: <AuditOutlined />, rework: <ToolOutlined />, other: undefined };
  const now = Date.now();

  return (
    <section className="jcb-board" aria-label="Job card board">
      {BOARD_COLUMNS.map(col => {
        const cards = rows.filter(r => (col.statuses as readonly string[]).includes(r.currentStatus));
        const total = Math.max(counts[col.key] ?? 0, cards.length);
        return (
          <div key={col.key} className="jcb-col" style={{ '--jcb-accent': accent[col.key] } as React.CSSProperties} aria-label={col.title}>
            <header className="jcb-col-head">
              <span className="jcb-col-icon" aria-hidden>{col.icon}</span>
              <div style={{ minWidth: 0 }}>
                <div className="jcb-col-title">{col.title}</div>
                <Tooltip title={col.hint}><span className="jcb-col-hint">{col.hint}</span></Tooltip>
              </div>
              <Tooltip title={total > cards.length ? `${total.toLocaleString('en-US')} in total · ${cards.length} on this page` : `${total.toLocaleString('en-US')} job cards`}>
                <span className="jcb-count">{total.toLocaleString('en-US')}</span>
              </Tooltip>
            </header>
            <div className="jcb-list">
              {!cards.length ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={total ? 'None on this page' : 'No job cards'} style={{ margin: '24px 0' }} />
              ) : cards.map(card => {
                const m = machineOf(card);
                const priority = priorityOf(card.priority);
                const techs = technicianList(card);
                const times = cardTimes(card, now);
                const action = actionFor(card);
                return (
                  <article key={card.id} className="jcb-tile" tabIndex={0}
                    style={{ '--jcb-priority': priorityColor[priority] } as React.CSSProperties}
                    aria-label={`Job card ${card.jobCardNo || ''}, ${m.code} ${m.name}`}
                    onClick={e => { if (!(e.target as HTMLElement).closest('button')) onView(card); }}
                    onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) onView(card); }}>
                    <div className="jcb-row">
                      <span className="jcb-no">{card.jobCardNo || '—'}</span>
                      <span className="jcb-pill"><i aria-hidden />{priority}</span>
                    </div>
                    <div className="jcb-machine">
                      <strong>{m.code}</strong>
                      <span title={m.name}>{m.name}</span>
                      <span>{label(card.maintenanceType || 'BREAKDOWN')} · {label(card.currentStatus)}</span>
                    </div>
                    <div>
                      <div className="jcb-label"><TeamOutlined /> Technicians</div>
                      {techs.length ? (
                        <div className="jcb-techs" style={{ marginTop: 4 }}>
                          {techs.slice(0, 3).map(tc => (
                            <span key={tc.name} className={`jcb-tech${tc.external ? ' is-external' : ''}`} title={tc.external ? `${tc.name} · External Mechanic` : tc.name}>
                              {tc.name}{tc.external && ' · External'}
                            </span>
                          ))}
                          {techs.length > 3 && <span className="jcb-tech">+{techs.length - 3}</span>}
                        </div>
                      ) : <span className="jcb-muted">Unassigned</span>}
                    </div>
                    <div className="jcb-times">
                      <div><span className="jcb-label">Elapsed</span><strong>{times.elapsed == null ? '—' : duration(times.elapsed)}</strong></div>
                      <div><span className="jcb-label">Working</span><strong>{times.working == null ? 'Not started' : duration(times.working)}</strong></div>
                    </div>
                    <div className="jcb-actions">
                      <Button size="small" icon={<EyeOutlined />} onClick={() => onView(card)}>View</Button>
                      {action && (
                        <Button size="small" type="primary" icon={actionIcon[action.mode]} onClick={action.run}>{action.label}</Button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
}
