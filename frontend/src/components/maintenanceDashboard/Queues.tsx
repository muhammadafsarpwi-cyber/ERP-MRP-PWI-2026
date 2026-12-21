import React from 'react';
import { Button, Empty, Tag, theme } from 'antd';
import { ArrowRightOutlined, CalendarOutlined, InboxOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { label } from '../../pages/maintenance/jobCards.types';
import { fmt, pkr, type PartRow, type PmRow, type QueueRow } from './model';

const STATUS_TEXT: Record<string, string> = {
  OPEN: 'Reported', ASSIGNED: 'Reported', IN_PROGRESS: 'Started', ON_HOLD: 'On Hold',
  WAITING_FOR_PARTS: 'Waiting for Parts', REJECTED: 'Returned for Rework', PENDING_VERIFICATION: 'Pending Review',
};
const age = (h: number) => (h < 1 ? '< 1 h' : h < 48 ? fmt(h, 0) + ' h' : fmt(h / 24, 0) + ' d');

function Block({ icon, title, subtitle, action, children }: React.PropsWithChildren<{
  icon: React.ReactNode; title: string; subtitle: string; action?: React.ReactNode;
}>) {
  const { token: t } = theme.useToken();
  return (
    <section className="md-surface md-queue">
      <header className="md-between" style={{ marginBottom: t.marginSM }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: t.marginSM, minWidth: 0 }}>
          <span className="md-kpi-icon" aria-hidden>{icon}</span>
          <div style={{ minWidth: 0 }}>
            <h2>{title}</h2>
            <small>{subtitle}</small>
          </div>
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

export function OpenQueue({ rows, total, critical, openJobCards, inspect }: {
  rows: QueueRow[]; total: number; critical: number; openJobCards: () => void; inspect: (row: QueueRow) => void;
}) {
  const { token: t } = theme.useToken();
  const priorityColor: Record<string, string> = { CRITICAL: 'red', HIGH: 'volcano', MEDIUM: 'blue', LOW: 'default' };
  return (
    <Block icon={<ThunderboltOutlined />} title="Live Open / Critical Job Cards"
      subtitle={`${fmt(total, 0)} open · ${fmt(critical, 0)} critical or high priority · oldest first within priority`}
      action={<Button className="md-link" type="link" onClick={openJobCards}>All Job Cards <ArrowRightOutlined /></Button>}>
      {!rows.length ? <Empty description="No open job cards." /> : (
        <div className="md-table" role="table" aria-label="Open job cards">
          <div className="md-tr md-th" role="row">
            <span role="columnheader">Job Card</span><span role="columnheader">Machine</span>
            <span role="columnheader">Priority</span><span role="columnheader">Status</span><span role="columnheader">Age</span>
          </div>
          {rows.slice(0, 8).map(r => (
            <button key={r.id} type="button" className="md-tr" role="row" onClick={() => inspect(r)}
              title={`Open maintenance history for ${r.machine}`}>
              <span role="cell"><strong>{r.jobCardNo}</strong><small className="md-clip">{r.type}</small></span>
              <span role="cell" className="md-clip">{r.machine}</span>
              <span role="cell"><Tag color={priorityColor[r.priority] ?? 'default'} style={{ margin: 0 }}>{label(r.priority)}</Tag></span>
              <span role="cell" className="md-clip">{STATUS_TEXT[r.status] ?? label(r.status)}</span>
              <span role="cell" style={{ color: r.ageHours > 48 ? t.colorError : t.colorText }}>{age(r.ageHours)}</span>
            </button>
          ))}
        </div>
      )}
    </Block>
  );
}

export function PmWatchlist({ rows, openPm, inspect }: { rows: PmRow[]; openPm: () => void; inspect: (machineId: string) => void }) {
  const { token: t } = theme.useToken();
  const color = { Overdue: t.colorError, 'Due Today': t.colorWarning, Upcoming: t.colorTextSecondary };
  return (
    <Block icon={<CalendarOutlined />} title="PM Schedule Watchlist"
      subtitle="Overdue and due in the next 14 days"
      action={<Button className="md-link" type="link" onClick={openPm}>PM Schedules <ArrowRightOutlined /></Button>}>
      {!rows.length ? <Empty description="No overdue or upcoming PM schedules." /> : (
        <ul className="md-list">
          {rows.slice(0, 8).map(r => (
            <li key={r.id}>
              <button type="button" className="md-row-btn" disabled={!r.machineId}
                onClick={() => r.machineId && inspect(r.machineId)} title={`Open maintenance history for ${r.machine}`}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <strong className="md-clip">{r.machine}</strong>
                <small className="md-clip">{r.plan} · {r.date.split('-').reverse().join('/')}</small>
              </div>
              <span style={{ color: color[r.status], fontWeight: 600, whiteSpace: 'nowrap' }}>
                {r.status === 'Overdue' ? `${fmt(-r.days, 0)} d overdue` : r.status === 'Due Today' ? 'Due today' : `In ${fmt(r.days, 0)} d`}
              </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}

export function TopParts({ rows }: { rows: PartRow[] }) {
  return (
    <Block icon={<InboxOutlined />} title="Top Spare Parts Consumed" subtitle="Job card parts in the period, by cost">
      {!rows.length ? <Empty description="No spare parts recorded in this period." /> : (
        <ul className="md-list">
          {rows.slice(0, 8).map(r => (
            <li key={r.key}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <strong className="md-clip">{r.name}</strong>
                <small className="md-clip">{r.code ? r.code + ' · ' : ''}{fmt(r.cards, 0)} job card{r.cards === 1 ? '' : 's'}</small>
              </div>
              <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                <strong>{fmt(r.quantity)} {r.unit}</strong>
                <small>{pkr(r.cost)}</small>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}

