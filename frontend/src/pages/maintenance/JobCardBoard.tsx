import React from 'react';
import { Button, Empty, Tooltip, theme } from 'antd';
import {
  AppstoreOutlined, AuditOutlined, CheckCircleOutlined, ClockCircleOutlined, EyeOutlined, PlayCircleOutlined,
  ProjectOutlined, TableOutlined, TeamOutlined, ToolOutlined,
} from '@ant-design/icons';
import type { JobCard } from './jobCards.types';
import { label } from './jobCards.types';
import { isExternalTechnicianRow, jobCardTechnicianName } from './jobCardFrame';
import { formatHoursMinutes, ShiftPlanHint } from './machineShiftPlan';
import { downtimeEndMs } from './jobCardDowntime';
import { formatPkr, partsCostOf } from './jobCardCost';
import { AwaitedPartsBadge } from './awaitedParts';

export type JobCardViewMode = 'table' | 'cards' | 'board';

/** Board columns, in workflow order. Cancelled job cards are not shown on the board. */
export const BOARD_COLUMNS = [
  { key: 'open', title: 'Open / Reported', hint: 'Newly reported breakdowns waiting to start', statuses: ['OPEN', 'ASSIGNED'], icon: <ClockCircleOutlined /> },
  { key: 'waiting', title: 'Waiting for Parts', hint: 'Repairs paused for spare parts', statuses: ['WAITING_FOR_PARTS'], icon: <ClockCircleOutlined /> },
  { key: 'progress', title: 'In Repair', hint: 'Active, paused and returned repairs', statuses: ['IN_PROGRESS', 'ON_HOLD', 'REJECTED'], icon: <ToolOutlined /> },
  { key: 'done', title: 'Completed', hint: 'Finished repairs, including those awaiting review', statuses: ['PENDING_VERIFICATION', 'VERIFIED', 'COMPLETED', 'CLOSED', 'APPROVED'], icon: <CheckCircleOutlined /> },
] as const;
export type BoardColumnKey = typeof BOARD_COLUMNS[number]['key'];

export type BoardAction = { label: string; mode: 'start' | 'complete' | 'review' | 'rework' | 'other'; run: () => void };

const ms = (v?: string | null) => { if (!v) return null; const n = new Date(v).getTime(); return Number.isFinite(n) ? n : null; };
const boardDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric',
});

const duration = (minutes: number) => (minutes < 0.5 ? '< 1m' : formatHoursMinutes(minutes));

/** Elapsed: reported to finished (or now). Working: logged active work, else started to finished (or now). */
function cardTimes(c: JobCard, now: number) {
  const end = downtimeEndMs(c) ?? now;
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
      .jcb-col{display:flex;flex-direction:column;min-width:0;border-radius:16px;background:${t.colorFillAlter};border:1px solid color-mix(in srgb,var(--jcb-accent) 40%,${t.colorBorderSecondary})}
      .jcb-col-head{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:12px 8px;padding:16px;border-bottom:1px solid ${t.colorBorderSecondary};position:relative;font-variant-numeric:tabular-nums}
      .jcb-col-head::before{content:"";position:absolute;inset:0 0 auto 0;height:3px;border-radius:16px 16px 0 0;background:var(--jcb-accent)}
      .jcb-col-icon{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:10px;color:var(--jcb-accent);
        background:color-mix(in srgb,var(--jcb-accent) 14%,transparent);border:1px solid color-mix(in srgb,var(--jcb-accent) 30%,transparent)}
      .jcb-col-title{font-weight:700;color:${t.colorText};line-height:1.2}
      .jcb-cost{grid-column:1/-1;display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px}
      .jcb-cost span{font-size:${t.fontSizeSM}px;color:${t.colorTextSecondary};font-weight:600;text-transform:uppercase;letter-spacing:.04em}
      .jcb-cost strong{margin-inline-start:auto;font-size:${t.fontSizeLG}px;font-weight:700;color:${t.colorText};overflow-wrap:anywhere}
      .jcb-count,.jcb-pill{background:color-mix(in srgb,var(--jcb-accent) 12%,${t.colorBgContainer});border:1px solid var(--jcb-accent);
        color:${t.colorText};border-radius:20px;font-size:${t.fontSizeSM}px;font-weight:700}
      .jcb-count{margin-inline-start:auto;min-width:30px;text-align:center;padding:2px 8px;flex-shrink:0}
      .jcb-list{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;padding:10px;align-content:start;max-height:calc(100vh - 300px);min-height:160px;overflow-y:auto}
      .jcb-tile{display:grid;grid-template-columns:minmax(0,1fr);gap:7px;padding:9px 10px;border-radius:12px;background:${t.colorBgContainer};
        border:1px solid ${t.colorBorderSecondary};border-inline-start:4px solid var(--jcb-accent);box-shadow:${t.boxShadowTertiary};cursor:pointer;line-height:1.35;
        transition:border-color ${t.motionDurationMid},box-shadow ${t.motionDurationMid},transform ${t.motionDurationMid}}
      .jcb-tile:hover,.jcb-tile:focus-visible{border-color:var(--jcb-accent);box-shadow:${t.boxShadowSecondary};transform:translateY(-1px)}
      .jcb-tile:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
      .jcb-row{display:flex;align-items:center;justify-content:space-between;gap:4px 6px;flex-wrap:wrap}
      .jcb-reference{display:inline-flex;align-items:baseline;flex-wrap:wrap;gap:2px 8px}
      .jcb-reference time{font-size:${t.fontSizeSM}px;color:${t.colorTextSecondary};white-space:nowrap}
      .jcb-no{font-weight:700;color:${t.colorText};font-size:${t.fontSizeSM}px}
      .jcb-pill{display:inline-flex;align-items:center;gap:5px;padding:1px 7px}
      .jcb-pill i{width:6px;height:6px;border-radius:50%;background:var(--jcb-accent)}
      .jcb-machine strong{display:block;color:${t.colorPrimary};font-weight:700;font-size:${t.fontSize}px;overflow-wrap:anywhere}
      .jcb-muted{font-size:${t.fontSizeSM}px;color:${t.colorTextSecondary}}
      .jcb-machine .jcb-muted{display:flex;align-items:baseline;justify-content:space-between;gap:6px;margin-top:2px}
      .jcb-label{font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:${t.colorTextSecondary}}
      .jcb-techs{display:flex;align-items:center;gap:6px;color:${t.colorTextSecondary}}
      .jcb-names{display:flex;flex-wrap:wrap;gap:4px;min-width:0}
      .jcb-tech{padding:1px 6px;border-radius:6px;font-size:${t.fontSizeSM}px;font-weight:700;background:${t.colorFillTertiary};color:${t.colorTextHeading};overflow-wrap:anywhere}
      .jcb-tech.is-external{background:${t.colorPrimaryBg};color:${t.colorPrimaryText}}
      .jcb-times{display:grid;grid-template-columns:minmax(min-content,1fr) minmax(min-content,1fr) minmax(0,1.4fr);align-items:center;gap:6px;padding:5px 6px;border-radius:8px;background:${t.colorFillAlter}}
      .jcb-times>span{grid-column:3;text-align:end}
      .jcb-times>span>.anticon{display:none}
      .jcb-times strong{display:block;font-variant-numeric:tabular-nums;font-size:${t.fontSizeSM}px;font-weight:700;color:${t.colorText}}
      .jcb-times>div+div{border-inline-start:1px solid ${t.colorBorder};padding-inline-start:6px}
      .jcb-actions{display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap}
      @media(max-width:1300px){.jcb-board{grid-template-columns:repeat(4,minmax(260px,1fr))}}
      @media(max-width:640px){.jcb-board{grid-template-columns:repeat(4,minmax(85vw,1fr));scroll-snap-type:x mandatory}.jcb-col{scroll-snap-align:start}.jcb-list{max-height:none}}
    `}</style>
  );
}

/** Four-column job card board. Counts are the live queue totals; tiles are the job cards on the current page. */
export function JobCardBoard({ rows, summaryRows, actionFor, onView, machineOf }: {
  rows: JobCard[];
  summaryRows: JobCard[] | null | undefined;
  actionFor: (card: JobCard) => BoardAction | null;
  onView: (card: JobCard) => void;
  machineOf: (card: JobCard) => { name: string; code: string };
}) {
  const { token: t } = theme.useToken();
  const accent: Record<BoardColumnKey, string> = {
    open: t.colorTextSecondary, waiting: t.colorTextSecondary, progress: t.colorPrimary, done: t.colorTextSecondary,
  };
  const actionColor: Record<BoardAction['mode'], string> = {
    start: t.colorPrimary, complete: t.colorSuccess, review: t.colorWarning, rework: t.colorError, other: t.colorPrimary,
  };
  const actionIcon = { start: <PlayCircleOutlined />, complete: <CheckCircleOutlined />, review: <AuditOutlined />, rework: <ToolOutlined />, other: undefined };
  const now = Date.now();
  const departments = new Map<string, { id: string; name: string; count: number }>();
  const columns = BOARD_COLUMNS.map(col => {
    const matches = (card: JobCard) => (col.statuses as readonly string[]).includes(card.currentStatus);
    const stage = (summaryRows ?? rows).filter(matches);
    if (col.key !== 'done') {
      for (const card of stage) {
        if (card.maintenanceType !== 'BREAKDOWN') continue;
        const department = card.assignedDepartment ?? card.machine?.department;
        const name = [department?.name, department?.departmentCode].filter(Boolean).join(' · ') || 'Unassigned';
        const id = department?.id ?? card.assignedDepartmentId ?? name;
        departments.set(id, { id, name, count: (departments.get(id)?.count ?? 0) + 1 });
      }
    }
    return { col, cards: rows.filter(matches), total: stage.length,
      cost: stage.reduce((sum, card) => sum + partsCostOf(card.parts), 0) };
  });
  const load = [...departments.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const active = load.reduce((sum, { count }) => sum + count, 0);

  return (
    <>
    <section aria-label="Department Maintenance Load" style={{ marginBottom: t.marginLG, padding: t.paddingLG,
      border: '1px solid ' + t.colorBorderSecondary, borderRadius: t.borderRadiusLG, background: t.colorBgContainer,
      fontVariantNumeric: 'tabular-nums' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: t.marginSM }}>
        <strong>Department Maintenance Load</strong>
        <span style={{ color: t.colorTextSecondary }}>
          {active} active {active === 1 ? 'breakdown' : 'breakdowns'}
          {!summaryRows && (summaryRows === null ? ' · Page totals only. Full totals unavailable.' : ' · Page totals while loading')}
        </span>
      </div>
      {active > 0 && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))',
        gap: t.marginLG, marginTop: t.marginMD }}>
        {load.map(({ id, name, count }) => (
          <div key={id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: t.marginXS, marginBottom: t.marginXS }}>
              <span style={{ color: t.colorTextSecondary, fontSize: t.fontSizeSM, fontWeight: 600, textTransform: 'uppercase', overflowWrap: 'anywhere' }}>{name}</span>
              <strong>{count}</strong>
            </div>
            <div style={{ height: 6, background: t.colorFillSecondary, borderRadius: t.borderRadiusSM }}>
              <div style={{ height: '100%', width: (100 * count / active) + '%', background: t.colorPrimary, borderRadius: 'inherit' }} />
            </div>
          </div>
        ))}
      </div>}
    </section>
    <section className="jcb-board" aria-label="Job card board">
      {columns.map(({ col, cards, total, cost }) => {
        return (
          <div key={col.key} className="jcb-col" style={{ '--jcb-accent': accent[col.key] } as React.CSSProperties} aria-label={col.title}>
            <header className="jcb-col-head">
              <span className="jcb-col-icon" aria-hidden>{col.icon}</span>
              <Tooltip title={col.hint}><div className="jcb-col-title">{col.title}</div></Tooltip>
              <Tooltip title={total > cards.length ? `${total.toLocaleString('en-US')} in total · ${cards.length} on this page` : `${total.toLocaleString('en-US')} job cards`}>
                <span className="jcb-count">{total.toLocaleString('en-US')} {total === 1 ? 'card' : 'cards'}</span>
              </Tooltip>
              <div className="jcb-cost">
                <span>{summaryRows ? 'Parts Cost' : 'Page Parts Cost'}</span>
                <strong>{formatPkr(cost)}</strong>
              </div>
            </header>
            <div className="jcb-list">
              {!cards.length ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={total ? 'None on this page' : 'No job cards'} style={{ margin: '24px 0' }} />
              ) : cards.map(card => {
                const m = machineOf(card);
                const machine = [m.code, m.name].filter((part, index, parts) =>
                  part && part !== '—' && parts.indexOf(part) === index).join(' · ') || '—';
                const techs = technicianList(card);
                const times = cardTimes(card, now);
                const reported = ms(card.requestedAt);
                const date = reported ?? ms(card.createdAt);
                const action = actionFor(card);
                return (
                  <article key={card.id} className="jcb-tile" tabIndex={0}
                    aria-label={`Job card ${card.jobCardNo || ''}, ${machine}`}
                    onClick={e => { if (!(e.target as HTMLElement).closest('button')) onView(card); }}
                    onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) onView(card); }}>
                    <div className="jcb-row">
                      <span className="jcb-reference">
                        <span className="jcb-no">{card.jobCardNo || '—'}</span>
                        {date != null ? (
                          <time dateTime={new Date(date).toISOString()} title={reported != null ? 'Reported date (PKT)' : 'Created date (PKT)'}>
                            {boardDate.format(date)}
                          </time>
                        ) : <span className="jcb-muted">Date unavailable</span>}
                      </span>
                      <span className="jcb-pill"><i aria-hidden />{label(card.currentStatus)}</span>
                      <AwaitedPartsBadge parts={card.parts} status={card.currentStatus} />
                    </div>
                    <div className="jcb-machine">
                      <strong>{machine}</strong>
                      <div className="jcb-muted">
                        <span>{label(card.maintenanceType || 'BREAKDOWN')}</span>
                        <b>{priorityOf(card.priority)} priority</b>
                      </div>
                    </div>
                    <div className="jcb-techs" role="group" aria-label="Technicians">
                      <TeamOutlined aria-hidden />
                      {techs.length ? (
                        <div className="jcb-names">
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
                      <ShiftPlanHint machineId={card.machineId} style={{ minWidth: 0, overflowWrap: 'anywhere', justifyContent: 'flex-end' }} />
                    </div>
                    <div className="jcb-actions">
                      <Button size="small" icon={<EyeOutlined />} onClick={() => onView(card)}>View</Button>
                      {action && (
                        <Button size="small" type="primary" icon={actionIcon[action.mode]} onClick={action.run}
                          style={{ backgroundColor: actionColor[action.mode], borderColor: actionColor[action.mode],
                            color: action.mode === 'review' ? t.colorTextBase : t.colorTextLightSolid, fontWeight: 600 }}>
                          {action.label}
                        </Button>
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
    </>
  );
}
