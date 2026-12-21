import React, { useState } from 'react';
import { Empty, Tag, theme } from 'antd';
import {
  Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis,
} from 'recharts';
import { ChartPanel, usePalette } from './ChartPanel';
import { fmt, type CategoryRow, type Summary } from './model';

const short = (s: string, n = 22) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function useChartStyle() {
  const { token: t } = theme.useToken();
  return {
    t,
    axis: { fontSize: t.fontSizeSM, fill: t.colorTextSecondary },
    tooltip: {
      contentStyle: { background: t.colorBgElevated, border: `1px solid ${t.colorBorderSecondary}`, borderRadius: t.borderRadius,
        boxShadow: t.boxShadowSecondary, color: t.colorText, fontVariantNumeric: 'tabular-nums' as const },
      labelStyle: { color: t.colorText, fontWeight: 600 },
      itemStyle: { color: t.colorText },
      cursor: { fill: t.colorFillAlter },
    },
  };
}

/** 01 — Unplanned breakdowns against scheduled preventive work. */
export function MixChart({ summary: s }: { summary: Summary }) {
  const { t, tooltip } = useChartStyle();
  const data = [
    { name: 'Breakdown / Corrective (CM)', value: s.mix.cm, hours: s.mix.cmHours, color: t.colorError },
    { name: 'Preventive / Inspection (PM)', value: s.mix.pm, hours: s.mix.pmHours, color: t.colorSuccess },
    ...(s.mix.other ? [{ name: 'Other', value: s.mix.other, hours: 0, color: t.colorTextQuaternary }] : []),
  ];
  const total = s.mix.cm + s.mix.pm + s.mix.other;
  const pmShare = total ? s.mix.pm / total * 100 : 0;
  return (
    <ChartPanel number="01" title="Breakdown vs. Preventive Maintenance (CM vs. PM)"
      subtitle="Job cards reported in the period, by maintenance type" context={total ? `${fmt(pmShare, 1)}% planned` : undefined}>
      {!total ? <Empty description="No job cards in this period." /> : (
        <div className="md-mix">
          <div style={{ position: 'relative', minHeight: 240 }}>
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie data={data} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="92%" paddingAngle={2} stroke={t.colorBgContainer}>
                  {data.map(d => <Cell key={d.name} fill={d.color} />)}
                </Pie>
                <ChartTooltip {...tooltip} formatter={(v: any) => [fmt(Number(v), 0) + ' job cards', '']} />
              </PieChart>
            </ResponsiveContainer>
            <div className="md-donut-center" aria-hidden>
              <strong>{fmt(total, 0)}</strong>
              <span>Job Cards</span>
            </div>
          </div>
          <ul className="md-legend">
            {data.map(d => (
              <li key={d.name}>
                <span className="md-dot" style={{ background: d.color }} />
                <span style={{ flex: 1, minWidth: 0 }}>{d.name}</span>
                <strong>{fmt(d.value, 0)}</strong>
                <small>{total ? fmt(d.value / total * 100, 1) : 0}% · {fmt(d.hours, 1)} h work</small>
              </li>
            ))}
          </ul>
        </div>
      )}
    </ChartPanel>
  );
}

/** 02 — Machines ranked by breakdown hours; a bar opens that machine's job cards. */
export function MachineChart({ summary: s, inspect }: { summary: Summary; inspect: (machineId: string) => void }) {
  const { t, axis, tooltip } = useChartStyle();
  const palette = usePalette();
  const data = s.machines.map(m => ({ ...m, label: short(m.code ? `${m.code} · ${m.name}` : m.name, 26) }));
  return (
    <ChartPanel number="02" title="Top Problematic Machines (Downtime & Breakdown Count)"
      subtitle="Breakdown hours per machine · select a bar to open its maintenance history"
      context={data[0] ? `Worst: ${short(data[0].name, 18)}` : undefined}>
      {!data.length ? <Empty description="No breakdowns in this period." /> : (
        <ResponsiveContainer width="100%" height={Math.max(240, data.length * 38)}>
          <BarChart data={data} layout="vertical" margin={{ left: 8, right: 56 }}>
            <CartesianGrid horizontal={false} stroke={t.colorBorderSecondary} />
            <XAxis type="number" tick={axis} unit=" h" />
            <YAxis type="category" dataKey="label" width={170} tick={axis} />
            <ChartTooltip {...tooltip} formatter={(v: any, _n: any, item: any) =>
              [`${fmt(Number(v), 1)} h · ${fmt(item?.payload?.count ?? 0, 0)} breakdown(s)`, 'Downtime']} />
            <Bar dataKey="hours" radius={[0, 6, 6, 0]} cursor="pointer"
              label={{ position: 'right', fill: t.colorTextSecondary, fontSize: t.fontSizeSM,
                formatter: (v: any) => fmt(Number(v), 1) + ' h' }}>
              {data.map((m, i) => (
                <Cell key={m.id} fill={palette[i % palette.length]}
                  onClick={() => m.id !== 'unknown' && inspect(m.id)} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      )}
    </ChartPanel>
  );
}

/** 03 — Failure categories or root causes of breakdowns. */
export function CategoryChart({ summary: s }: { summary: Summary }) {
  const { t, axis, tooltip } = useChartStyle();
  const palette = usePalette();
  const [mode, setMode] = useState<'Failure Category' | 'Root Cause'>('Failure Category');
  const rows: CategoryRow[] = (mode === 'Failure Category' ? s.failures : s.rootCauses).slice(0, 8);
  const total = rows.reduce((a, r) => a + r.count, 0);
  const data = rows.map(r => ({ ...r, label: short(r.name, 24) }));
  return (
    <ChartPanel number="03" title="Failure Category & Root-Cause Breakdown"
      subtitle="Breakdown job cards by the category recorded at close"
      context={
        <span className="md-switch md-switch--sm" role="group" aria-label="Category view">
          {(['Failure Category', 'Root Cause'] as const).map(v => (
            <button key={v} type="button" aria-pressed={mode === v} onClick={() => setMode(v)}>{v}</button>
          ))}
        </span>
      }>
      {!data.length ? <Empty description="No breakdowns in this period." /> : (
        <ResponsiveContainer width="100%" height={Math.max(240, data.length * 38)}>
          <BarChart data={data} layout="vertical" margin={{ left: 8, right: 56 }}>
            <CartesianGrid horizontal={false} stroke={t.colorBorderSecondary} />
            <XAxis type="number" tick={axis} allowDecimals={false} />
            <YAxis type="category" dataKey="label" width={170} tick={axis} />
            <ChartTooltip {...tooltip} formatter={(v: any, _n: any, item: any) =>
              [`${fmt(Number(v), 0)} job card(s) · ${fmt(item?.payload?.hours ?? 0, 1)} h downtime`, mode]} />
            <Bar dataKey="count" radius={[0, 6, 6, 0]}
              label={{ position: 'right', fill: t.colorTextSecondary, fontSize: t.fontSizeSM,
                formatter: (v: any) => (total ? fmt(Number(v) / total * 100, 0) + '%' : '') }}>
              {data.map((r, i) => <Cell key={r.name} fill={r.name === 'Not Categorised' ? t.colorTextQuaternary : palette[i % palette.length]} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      )}
    </ChartPanel>
  );
}

/** 04 — Job cards per registered technician and external mechanic. */
export function WorkloadChart({ summary: s }: { summary: Summary }) {
  const { t, axis, tooltip } = useChartStyle();
  const data = s.workload.map(w => ({ ...w, label: short(w.external ? `${w.name} (External)` : w.name, 26) }));
  const external = s.workload.filter(w => w.external).length;
  return (
    <ChartPanel number="04" title="Technician & External Mechanic Workload"
      subtitle="Job cards assigned in the period · completed and still open"
      context={data.length ? `${fmt(data.length - external, 0)} technicians · ${fmt(external, 0)} external` : undefined}>
      {!data.length ? <Empty description="No technicians assigned in this period." /> : (
        <>
          <ResponsiveContainer width="100%" height={Math.max(240, data.length * 34)}>
            <BarChart data={data} layout="vertical" margin={{ left: 8, right: 24 }}>
              <CartesianGrid horizontal={false} stroke={t.colorBorderSecondary} />
              <XAxis type="number" tick={axis} allowDecimals={false} />
              <YAxis type="category" dataKey="label" width={170} tick={axis} />
              <ChartTooltip {...tooltip} formatter={(v: any, name: any) => [fmt(Number(v), 0) + ' job card(s)', name]} />
              <Legend wrapperStyle={{ fontSize: t.fontSizeSM, color: t.colorTextSecondary }} />
              <Bar dataKey="completed" name="Completed" stackId="w" fill={t.colorSuccess} />
              <Bar dataKey="open" name="Open" stackId="w" fill={t.colorWarning} radius={[0, 6, 6, 0]} />
            </BarChart>
          </ResponsiveContainer>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: t.marginXS, marginTop: t.marginSM }}>
            {s.workload.slice(0, 6).map(w => (
              <Tag key={w.key} color={w.external ? 'gold' : 'blue'} style={{ margin: 0 }}>
                {w.name}: {fmt(w.workHours, 1)} h work
              </Tag>
            ))}
          </div>
        </>
      )}
    </ChartPanel>
  );
}
