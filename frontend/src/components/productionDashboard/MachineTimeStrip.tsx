import React from 'react';
import { theme } from 'antd';
import { hours, type Calendar } from './shiftCalendar';

export function timeMetrics(c: Calendar, unavailable: boolean) {
  const share = (value: number) => c.available > 0
    ? (value * 100 / c.available).toLocaleString('en-US', { maximumFractionDigits: 1 }) + '%' : '—';
  const running = c.stats.running ?? 0;
  const mismatch = Math.abs(c.difference) >= 0.005
    ? ' · ' + hours(Math.abs(c.difference)) + (c.difference > 0 ? ' unaccounted' : ' over plan') : '';
  return [
    { label: 'Total Planned + OT', value: hours(c.available), percent: share(c.available),
      note: 'Planned ' + hours(c.plannedTime) + ' + Overtime ' + hours(c.stats.overtime) },
    { label: 'Actual Running Time', value: c.stats.count && c.stats.running == null ? 'Not logged' : hours(running),
      percent: c.stats.count && c.stats.running == null ? '—' : share(running),
      note: (c.stats.partial ? 'Partial logs' : 'Recorded runtime') + mismatch },
    { label: 'Job Card Maintenance', value: unavailable ? 'Unavailable' : hours(c.loggedOnJobs),
      percent: unavailable ? '—' : share(c.loggedOnJobs),
      note: unavailable ? 'Maintenance split unavailable' : 'Logged on job card dates' },
    { label: unavailable ? 'Unclassified Downtime' : 'Shop-Floor Downtime', value: hours(c.floorHours), percent: share(c.floorHours),
      note: hours(c.floorLogged) + ' logged + ' + hours(c.idleHours) + ' unlogged' +
        (c.jobIdle ? ' (' + hours(c.jobIdle) + ' on job cards)' : '') + (c.incomplete ? ' (partial)' : '') },
  ];
}

export function MachineTimeStrip({ calendar, unavailable, compact = false }: {
  calendar: Calendar; unavailable: boolean; compact?: boolean;
}) {
  const { token } = theme.useToken();
  const colors = [token.colorPrimaryText, token.colorSuccessText, token.colorWarningText, token.colorTextHeading];
  return <div style={{ display: 'grid', fontVariantNumeric: 'tabular-nums', gap: 1,
    gridTemplateColumns: compact ? 'minmax(0, 1fr)' : 'repeat(auto-fit, minmax(min(100%, 225px), 1fr))',
    borderRadius: token.borderRadiusLG, overflow: 'hidden', background: token.colorBorderSecondary,
    border: '1px solid ' + token.colorBorderSecondary }}>
    {timeMetrics(calendar, unavailable).map(({ label, value, note, percent }, i) => (
      <div key={label} style={{ padding: compact ? '8px 12px' : 16, background: i === 0 ? token.colorPrimaryBg : token.colorBgContainer,
        display: compact ? 'grid' : 'block', gridTemplateColumns: '1fr auto', columnGap: 10 }}>
        <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontWeight: 600 }}>{label}</div>
        <strong style={{ display: 'block', color: colors[i], marginBlock: 4, gridColumn: 2, gridRow: '1 / 3', alignSelf: 'center',
          fontSize: compact ? token.fontSizeLG : token.fontSizeHeading4 }}>
          {value}
          <span style={{ display: compact ? 'block' : 'inline-block', marginInlineStart: 8, textAlign: 'right',
            fontSize: token.fontSize, fontWeight: 700 }}>{percent}</span>
        </strong>
        <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontWeight: i === 0 ? 700 : 400 }}>{note}</div>
      </div>
    ))}
  </div>;
}
