import React from 'react';
import { theme } from 'antd';
import { hours, type Calendar } from './shiftCalendar';

export function timeMetrics(c: Calendar, unavailable: boolean) {
  const partial = c.incomplete || c.stats.partial || (c.stats.count > 0 && c.stats.running == null);
  const suffix = partial ? ' (partial)' : '';
  return [
    { label: 'Total Running Time', value: c.stats.count && c.stats.running == null ? 'Not logged' : hours(c.stats.running ?? 0),
      note: 'Scheduled shifts · ' + hours(c.stats.scheduled) },
    { label: 'Logged Downtime', value: hours(c.downtime) + (c.incomplete ? ' (partial)' : ''),
      note: unavailable ? 'Overlap unavailable' : 'Includes ' + hours(c.loggedOnJobs) + ' on job cards' },
    { label: 'Total Job Card Time', value: unavailable ? 'Unavailable' : hours(c.jobHours),
      note: unavailable ? 'Idle time unverified' : hours(c.jobIdle) + ' unlogged' },
    { label: 'Total Downtime + Idle', value: hours(c.total) + (c.incomplete ? ' (partial)' : ''),
      note: 'Total Time · ' + hours(c.totalTime) + suffix },
  ];
}

export function MachineTimeStrip({ calendar, unavailable, compact = false }: {
  calendar: Calendar; unavailable: boolean; compact?: boolean;
}) {
  const { token } = theme.useToken();
  const colors = [token.colorSuccessText, token.colorTextHeading, token.colorWarningText, token.colorPrimaryText];
  return <div style={{ display: 'grid', fontVariantNumeric: 'tabular-nums', gap: 1,
    gridTemplateColumns: compact ? 'minmax(0, 1fr)' : 'repeat(auto-fit, minmax(min(100%, 225px), 1fr))',
    borderRadius: token.borderRadiusLG, overflow: 'hidden', background: token.colorBorderSecondary,
    border: '1px solid ' + token.colorBorderSecondary }}>
    {timeMetrics(calendar, unavailable).map(({ label, value, note }, i) => (
      <div key={label} style={{ padding: compact ? '8px 12px' : 16, background: i === 3 ? token.colorPrimaryBg : token.colorBgContainer,
        display: compact ? 'grid' : 'block', gridTemplateColumns: '1fr auto', columnGap: 10 }}>
        <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontWeight: 600 }}>{label}</div>
        <strong style={{ display: 'block', color: colors[i], marginBlock: 4, gridColumn: 2, gridRow: '1 / 3', alignSelf: 'center',
          fontSize: compact ? token.fontSizeLG : token.fontSizeHeading4 }}>{value}</strong>
        <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontWeight: i === 3 ? 700 : 400 }}>{note}</div>
      </div>
    ))}
  </div>;
}
