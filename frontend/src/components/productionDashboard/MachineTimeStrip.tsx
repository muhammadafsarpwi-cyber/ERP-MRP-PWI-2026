import React from 'react';
import { theme } from 'antd';
import { hours, type Calendar } from './shiftCalendar';

// Allocate rounding tenths by largest remainder only when the recorded hours balance.
function utilizationShares(c: Calendar) {
  const values = [c.stats.running ?? 0, c.loggedOnJobs, c.floorHours];
  if (!c.available) return values.map(() => 0);
  const exact = values.map(value => value * 1000 / c.available);
  if (Math.abs(c.difference) > 1e-7) return exact.map(value => Math.round(value) / 10);
  const tenths = exact.map(Math.floor);
  const remaining = 1000 - tenths.reduce((sum, value) => sum + value, 0);
  const order = exact.map((value, index) => ({ index, fraction: value - tenths[index] }))
    .sort((a, b) => b.fraction - a.fraction);
  for (const { index } of order.slice(0, remaining)) tenths[index]++;
  return tenths.map(value => value / 10);
}

export function timeMetrics(c: Calendar, unavailable: boolean) {
  const [work, maintenance, floor] = utilizationShares(c);
  const share = (percent: number) => c.available ? percent + '%' : '—';
  const running = c.stats.running ?? 0;
  const mismatch = Math.abs(c.difference) >= 0.005
    ? ' · ' + hours(Math.abs(c.difference)) + (c.difference > 0 ? ' unaccounted' : ' over plan') : '';
  return [
    { label: 'Total Planned + OT', value: hours(c.available), percent: share(100), width: 100,
      note: 'Planned ' + hours(c.plannedTime) + ' + Overtime ' + hours(c.stats.overtime) },
    { label: 'Actual Running Time', value: c.stats.count && c.stats.running == null ? 'Not logged' : hours(running),
      width: work, percent: c.stats.count && c.stats.running == null ? '—' : share(work),
      note: (c.stats.partial ? 'Partial logs' : 'Recorded runtime') + mismatch },
    { label: 'Job Card Maintenance', value: unavailable ? 'Unavailable' : hours(c.loggedOnJobs),
      width: maintenance, percent: unavailable ? '—' : share(maintenance),
      note: unavailable ? 'Maintenance split unavailable' : 'Logged on job card dates' },
    { label: unavailable ? 'Unclassified Downtime' : 'Shop-Floor Downtime', value: hours(c.floorHours), width: floor, percent: share(floor),
      note: hours(c.floorLogged) + ' logged + ' + hours(c.idleHours) + ' unlogged' +
        (c.jobIdle ? ' (' + hours(c.jobIdle) + ' on job cards)' : '') + (c.incomplete ? ' (partial)' : '') },
  ];
}

export function MachineTimeStrip({ calendar, unavailable, compact = false }: {
  calendar: Calendar; unavailable: boolean; compact?: boolean;
}) {
  const { token } = theme.useToken();
  const metrics = timeMetrics(calendar, unavailable);
  const parts = metrics.slice(1);
  const colors = [token.colorSuccess, token.colorWarning, unavailable ? token.colorTextTertiary : token.colorError];
  const textColors = [token.colorPrimaryText, token.colorSuccessText, token.colorWarningText,
    unavailable ? token.colorTextSecondary : token.colorErrorText];
  const summary = parts.map(m => m.label + ' ' + m.value + ' (' + m.percent + ')').join(', ');
  const overPlan = calendar.difference < -0.005;
  return <div style={{ display: 'grid', fontVariantNumeric: 'tabular-nums', gap: 1,
    gridTemplateColumns: compact ? 'minmax(0, 1fr)' : 'repeat(auto-fit, minmax(min(100%, 225px), 1fr))',
    borderRadius: token.borderRadiusLG, overflow: 'hidden', background: token.colorBorderSecondary,
    border: '1px solid ' + token.colorBorderSecondary }}>
    <div style={{ gridColumn: '1 / -1', background: token.colorBgContainer, padding: compact ? 12 : 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: token.marginXS,
        color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontWeight: 600 }}>
        <span>Machine Time Utilization</span>
        <span>{overPlan ? 'Hours exceed plan' : calendar.available ? '100% of planned time + OT' : 'No available hours'}</span>
      </div>
      <div role="img" aria-label={summary} title={summary} style={{ display: 'flex', height: 14,
        overflow: 'hidden', borderRadius: token.borderRadiusLG, background: token.colorFillSecondary }}>
        {!overPlan && parts.map((part, i) => (
          <span key={part.label} style={{ width: part.width + '%', background: colors[i] }} />
        ))}
      </div>
    </div>
    {metrics.map(({ label, value, note, percent }, i) => (
      <div key={label} style={{ padding: compact ? '8px 12px' : 16, background: i === 0 ? token.colorPrimaryBg : token.colorBgContainer,
        display: compact ? 'grid' : 'block', gridTemplateColumns: '1fr auto', columnGap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: token.marginXS, color: token.colorTextSecondary,
          fontSize: token.fontSizeSM, fontWeight: 600 }}>
          {i > 0 && <span aria-hidden style={{ flex: '0 0 9px', height: 9, borderRadius: '50%', background: colors[i - 1] }} />}
          {label}
        </div>
        <strong style={{ display: 'block', color: textColors[i], marginBlock: 4, gridColumn: 2, gridRow: '1 / 3', alignSelf: 'center',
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
