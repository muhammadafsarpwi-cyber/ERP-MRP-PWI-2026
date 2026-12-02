import React from 'react';
import { Tooltip } from 'antd';
import dayjs from 'dayjs';
import { formatMinutes } from './jobCardCost';

/** Time breakdown returned by the API on each job card (`timeMetrics`). */
export interface JobCardTimeMetrics {
  reportedAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  ongoing: boolean;
  waitingMinutes: number;
  partsHoldMinutes: number;
  onHoldMinutes: number;
  activeWorkMinutes: number;
  totalClosureMinutes: number;
}

const fmtDate = (v: string | null | undefined) => (v ? dayjs(v).format('DD MMM YYYY, hh:mm A') : '—');

/** Compact one-cell summary for list rows. */
export const TimeMetricsInline: React.FC<{ metrics?: JobCardTimeMetrics | null }> = ({ metrics }) => {
  if (!metrics) return <span style={{ color: 'var(--theme-text-muted)' }}>—</span>;
  const line = (labelText: string, minutes: number, color?: string) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11.5, lineHeight: '17px' }}>
      <span style={{ color: 'var(--theme-text-muted)' }}>{labelText}</span>
      <span style={{ fontWeight: 600, color: color || 'var(--theme-text)', fontVariantNumeric: 'tabular-nums' }}>{formatMinutes(minutes)}</span>
    </div>
  );
  return (
    <Tooltip
      title={`Reported ${fmtDate(metrics.reportedAt)}${metrics.ongoing ? ' • still open, times run until now' : ''}`}
      placement="top"
    >
      <div style={{ minWidth: 150 }}>
        {line('Waiting', metrics.waitingMinutes)}
        {metrics.partsHoldMinutes > 0 && line('Parts hold', metrics.partsHoldMinutes, 'var(--maint-warning-fg, #d97706)')}
        {metrics.onHoldMinutes > 0 && line('On hold', metrics.onHoldMinutes, 'var(--maint-warning-fg, #d97706)')}
        {line('Working', metrics.activeWorkMinutes, 'var(--maint-info-fg, #0284c7)')}
        {line(metrics.ongoing ? 'Open for' : 'Total', metrics.totalClosureMinutes, metrics.ongoing ? 'var(--maint-danger-fg, #dc2626)' : 'var(--maint-success-fg, #059669)')}
      </div>
    </Tooltip>
  );
};

/** Responsive tile grid for the detail pop-up. */
export const TimeMetricsPanel: React.FC<{ metrics?: JobCardTimeMetrics | null }> = ({ metrics }) => {
  if (!metrics) return null;
  const tiles: Array<{ label: string; value: string; hint: string; color?: string }> = [
    { label: 'Created / Reported', value: fmtDate(metrics.reportedAt), hint: 'When the fault was reported' },
    { label: 'Waiting / Response', value: formatMinutes(metrics.waitingMinutes), hint: 'Reported until work first started' },
    {
      label: 'Waiting for Parts',
      value: formatMinutes(metrics.partsHoldMinutes),
      hint: metrics.onHoldMinutes > 0 ? `Plus ${formatMinutes(metrics.onHoldMinutes)} on hold` : 'Time on parts hold',
      color: metrics.partsHoldMinutes > 0 ? 'var(--maint-warning-fg, #d97706)' : undefined,
    },
    { label: 'Active Working', value: formatMinutes(metrics.activeWorkMinutes), hint: 'Time in progress', color: 'var(--maint-info-fg, #0284c7)' },
    {
      label: metrics.ongoing ? 'Open For' : 'Total Closure',
      value: formatMinutes(metrics.totalClosureMinutes),
      hint: metrics.ongoing ? 'Still open - runs until now' : `Closed ${fmtDate(metrics.endedAt)}`,
      color: metrics.ongoing ? 'var(--maint-danger-fg, #dc2626)' : 'var(--maint-success-fg, #059669)',
    },
  ];
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
      {tiles.map((t) => (
          <div
            key={t.label}
            style={{
              background: 'var(--theme-surface-alt)',
              border: '1px solid var(--theme-border)',
              borderRadius: 8,
              padding: '8px 10px',
              height: '100%',
            }}
          >
            <div style={{ fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', color: 'var(--theme-text-muted)' }}>{t.label}</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: t.color || 'var(--theme-text)', marginTop: 2 }}>{t.value}</div>
            <div style={{ fontSize: 11, color: 'var(--theme-text-muted)', marginTop: 2 }}>{t.hint}</div>
          </div>
      ))}
    </div>
  );
};
