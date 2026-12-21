import React, { useMemo } from 'react';
import { Card, Empty, Tooltip, theme } from 'antd';
import dayjs from 'dayjs';
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import { datePKT, divisions, fmt } from './model';
import { duration, type Analysis } from './downtime';

type Tokens = ReturnType<typeof theme.useToken>['token'];

export function barColor(t: Tokens, index: number) {
  const palette = [t.colorPrimary, t.cyan6, t.colorWarning, t.purple6, t.colorSuccess, t.colorError, t.colorInfo, t.magenta6];
  return palette[index % palette.length];
}

export function reasonColor(t: Tokens, name: string) {
  const colors: Record<string, string> = {
    'Material Shortage': t.colorWarning,
    'Bobbin Not Available': t.magenta6,
    'Setup / Die & Machine Setting': t.cyan6,
    'Manpower / Operator Shortage': t.purple6,
    'No Order / Waiting': t.colorSuccess,
    'Power Outage / Load Shedding': t.orange6,
    'Electrical Maintenance': t.colorInfo,
    'Mechanical Maintenance': t.colorError,
    Other: t.colorTextSecondary,
  };
  return colors[name] ?? t.colorPrimary;
}

export function DowntimeCard({ number, title, subtitle, context, children }: React.PropsWithChildren<{
  number: string; title: string; subtitle: string; context?: string;
}>) {
  const { token: t } = theme.useToken();
  return <Card className="pd-surface" styles={{ body: { padding: 0 } }}
    style={{ overflow: 'hidden', borderRadius: 16, fontVariantNumeric: 'tabular-nums' }}>
    <header style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 20px',
      background: 'linear-gradient(110deg, ' + t.colorPrimaryActive + ', ' + t.colorPrimary + ')',
      color: t.colorTextLightSolid }}>
      <span style={{ border: '1px solid currentColor', borderRadius: t.borderRadius, fontWeight: 700,
        padding: '3px 8px', letterSpacing: '0.05em' }}>{number}</span>
      <h2 style={{ color: 'inherit', lineHeight: 1.3 }}>{title}</h2>
    </header>
    <div className="pd-between" style={{ padding: '10px 20px', background: t.colorFillAlter,
      borderBottom: '1px solid ' + t.colorBorderSecondary, gap: '4px 12px', fontSize: t.fontSizeSM }}>
      <span style={{ color: t.colorTextSecondary }}>{subtitle}</span>
      {context && <strong aria-live="polite" style={{ color: t.colorPrimaryText }}>{context}</strong>}
    </div>
    <div style={{ padding: 20, display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>{children}</div>
  </Card>;
}

type Props = {
  data: Analysis;
  selected?: string;
  select: (machine?: string) => void;
  allDivisions: boolean;
};

function dailyTrend({ rows, filteredReasons }: Analysis) {
  const categories = [...filteredReasons].sort((a, b) => b.hours - a.hours).slice(0, 3);
  const days = new Map<string, { date: string; total: number; faults: number[] }>();
  for (const row of rows) {
    const point = days.get(row.date) ?? { date: row.date, total: 0, faults: categories.map(() => 0) };
    point.total += row.hours;
    const index = categories.findIndex(c => c.key === row.category.toLowerCase());
    if (index >= 0) point.faults[index] += row.hours;
    days.set(row.date, point);
  }
  const range = rows[0]?.range;
  const points = [];
  if (range) {
    const today = datePKT();
    const end = dayjs(range.to);
    for (let day = dayjs(range.from); !day.isAfter(end, 'day'); day = day.add(1, 'day')) {
      const date = day.format('YYYY-MM-DD');
      // Keep future dates on the axis without implying zero downtime for a future shift.
      points.push(days.get(date) ?? (date > today ? { date, total: null, faults: [] }
        : { date, total: 0, faults: categories.map(() => 0) }));
    }
  }
  return { categories, points };
}

export function DowntimeCharts({ data, selected, select, allDivisions }: Props) {
  const { token: t } = theme.useToken();
  const { comparison } = data;
  const { categories, points } = useMemo(() => dailyTrend(data), [data]);
  const colors = categories.map(category => reasonColor(t, category.name));
  const peak = comparison.reduce((max, machine) => Math.max(max, machine.hours), 0) || 1;
  const active = comparison.find(m => m.key === selected);
  const empty = <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No downtime matches these filters." />;
  return <>
    <DowntimeCard number="03" title="Machine Downtime Comparison"
      subtitle="Select a bar to filter the log and daily trend"
      context={active ? 'Select ' + active.machine + ' again to clear' : undefined}>
      <style>{`
        .pd-2027 .pd-machine-bar{flex:1 0 78px;display:grid;grid-template-rows:auto 1fr;gap:8px;padding:4px;border:0;background:transparent;cursor:pointer;color:${t.colorText};font:inherit;font-size:${t.fontSizeSM}px;font-variant-numeric:tabular-nums;border-radius:${t.borderRadius}px}
        .pd-2027 .pd-machine-bar:is(:hover,[aria-pressed=true]){background:${t.colorPrimaryBg};color:${t.colorPrimaryText}}
        .pd-2027 .pd-machine-bar[aria-pressed=true]{box-shadow:inset 0 0 0 2px ${t.colorPrimaryBorderHover}}
        .pd-2027 .pd-machine-bar:focus-visible{outline:2px solid ${t.colorPrimary};outline-offset:-2px}
      `}</style>
      {!comparison.length ? empty : <div role="group" aria-label="Filter by machine" style={{ display: 'flex',
        overflowX: 'auto', flex: 1, minHeight: 270, paddingBottom: t.paddingXS, gap: t.marginXXS }}>
        {comparison.map((m, index) => {
          const pressed = selected === m.key;
          const name = m.machine === 'Unassigned' ? m.stage + ' · Unassigned' : m.machine;
          return <Tooltip key={m.key} title={<>{divisions[m.division]} · {m.stage}<br />{m.machine} · {duration(m.hours)}</>}>
            <button type="button" className="pd-machine-bar" aria-pressed={pressed}
              onClick={() => select(pressed ? undefined : m.key)}>
              <span style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'center', height: 205,
                borderBottom: '1px solid ' + t.colorBorder, paddingTop: 24, boxSizing: 'content-box' }}>
                <span style={{ position: 'relative', width: '65%', maxWidth: 48, minHeight: 2,
                  height: m.hours / peak * 100 + '%', borderRadius: '7px 7px 0 0',
                  background: barColor(t, index) }}>
                  <b style={{ position: 'absolute', bottom: '100%', left: '50%', transform: 'translateX(-50%)',
                    whiteSpace: 'nowrap', paddingBottom: 4 }}>{fmt(m.hours)} h</b>
                </span>
              </span>
              <b style={{ overflowWrap: 'anywhere' }}>{allDivisions && m.division.slice(-3) + ' · '}{name}</b>
            </button>
          </Tooltip>;
        })}
      </div>}
    </DowntimeCard>
    <DowntimeCard number="04" title="Daily Downtime Trend"
      subtitle="Daily logged hours across selected period"
      context={(active?.machine ?? 'All Machines') + ' · ' + fmt(data.filteredHours) + ' h'}>
      {!points.length ? empty : <>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px', marginBottom: 20 }}>
          {['Total downtime', ...categories.map(c => c.name)].map((label, i) =>
            <small key={label}><span style={{ color: i ? colors[i - 1] : t.colorPrimary }}>●</span> {label}</small>)}
        </div>
        <ResponsiveContainer width="100%" height={230}>
          <ComposedChart data={points} margin={{ top: 10, right: 18, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={t.colorBorderSecondary} />
            <XAxis dataKey="date" tickFormatter={value => dayjs(value).format('DD MMM')} minTickGap={24}
              tick={{ fill: t.colorTextSecondary, fontSize: t.fontSizeSM }} axisLine={false} tickLine={false} />
            <YAxis width={58} tickFormatter={value => fmt(value) + ' h'} tick={{ fill: t.colorTextSecondary,
              fontSize: t.fontSizeSM }} axisLine={false} tickLine={false} />
            <ChartTooltip labelFormatter={date => dayjs(String(date)).format('DD MMM YYYY')}
              formatter={value => duration(Number(value))} cursor={{ stroke: t.colorBorder }}
              contentStyle={{ background: t.colorBgElevated, borderColor: t.colorBorderSecondary,
                borderRadius: t.borderRadiusLG, boxShadow: t.boxShadowSecondary }}
              itemStyle={{ color: t.colorText }} />
            <Area type="monotone" name="Total downtime" dataKey="total" fill={t.colorPrimary} fillOpacity={0.09}
              stroke={t.colorPrimary} strokeWidth={3} dot={points.length === 1} isAnimationActive={false} />
            {categories.map((category, i) => <Line key={category.key} type="monotone" name={category.name}
              dataKey={'faults[' + i + ']'} stroke={colors[i]} strokeWidth={2} dot={points.length === 1}
              strokeDasharray={categories.length === 1 ? '5 5' : undefined} isAnimationActive={false} />)}
          </ComposedChart>
        </ResponsiveContainer>
      </>}
    </DowntimeCard>
  </>;
}
