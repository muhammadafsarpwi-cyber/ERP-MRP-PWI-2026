import React, { useMemo, useState } from 'react';
import { Button, Card, Select, Table, theme, Typography } from 'antd';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { divisions, fmt, pct, ratio, type Line, type Summary } from './model';

export function OutputChart({ lines, summary }: { lines: Line[]; summary: Summary }) {
  const { token: t } = theme.useToken();
  const [unitKey, setUnit] = useState(summary.units[0].key);
  const [compare, setCompare] = useState(false);
  const unit = summary.units.find(b => b.key === unitKey) ?? summary.units[0];
  const series = useMemo(() => {
    const dates = new Map<string, { date: string; actual: number; target: number; day: number; night: number }>();
    for (const l of lines) {
      if (l.unit !== unit.unit || l.division !== unit.division) continue;
      const d = dates.get(l.date) ?? { date: l.date, actual: 0, target: 0, day: 0, night: 0 };
      d.actual += l.actual;
      d.target += l.target;
      if (l.shift === 'Day') d.day += l.actual;
      if (l.shift === 'Night') d.night += l.actual;
      dates.set(l.date, d);
    }
    return Array.from(dates.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [lines, unit]);
  const labels = compare ? ['Day', 'Night'] : ['Actual', 'Target'];
  const colors = [t.colorPrimary, t.colorPrimaryBorderHover];
  return (
    <Card className="pd-surface">
      <div className="pd-between">
        <h2>Production Overview</h2>
        <Select aria-label="Chart division and unit" value={unit.key} onChange={setUnit}
          style={{ width: 216, maxWidth: '100%' }} options={summary.units.map(b => ({
            label: divisions[b.division] + ' · ' + b.unit, value: b.key,
          }))} />
      </div>
      <div className="pd-between" style={{ marginBlock: t.margin }}>
        <div className="pd-switch">
          {['Actual vs. Target', 'Day vs. Night'].map((label, i) => (
            <button key={label} aria-pressed={compare === Boolean(i)} onClick={() => setCompare(Boolean(i))}>{label}</button>
          ))}
        </div>
        <div>{labels.map((label, i) => (
          <span key={label} style={{ marginInlineEnd: t.marginSM, fontSize: t.fontSizeSM }}>
            <span style={{ color: colors[i] }}>●</span> {label}
          </span>
        ))}</div>
      </div>
      <ResponsiveContainer width="100%" height={290}>
        <BarChart data={series} barGap={2} margin={{ top: 8, right: 10, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke={t.colorBorderSecondary} />
          <XAxis dataKey="date" tickFormatter={v => String(v).slice(5)} minTickGap={20}
            tickLine={false} axisLine={false} tick={{ fill: t.colorTextSecondary, fontSize: t.fontSizeSM }} />
          <YAxis width={76} tickFormatter={fmt} tickLine={false} axisLine={false}
            tick={{ fill: t.colorTextSecondary, fontSize: t.fontSizeSM }} />
          <Tooltip cursor={{ fill: t.colorFillAlter }} formatter={v => fmt(Number(v)) + ' ' + unit.unit}
            contentStyle={{ background: t.colorBgElevated, borderColor: t.colorBorder, borderRadius: t.borderRadiusLG }}
            itemStyle={{ color: t.colorText }} />
          {labels.map((label, i) => <Bar key={label} dataKey={label.toLowerCase()} name={label}
            maxBarSize={38} fill={colors[i]} radius={[4, 4, 0, 0]} isAnimationActive={false} />)}
        </BarChart>
      </ResponsiveContainer>
      <small>Production dates with entries · {unit.unit}{!compare && !unit.target ? ' · No recorded targets' : ''}</small>
    </Card>
  );
}

export function Register({ lines, expand }: { lines: Line[]; expand?: () => void }) {
  const { token: t } = theme.useToken();
  return (
    <Card className="pd-surface">
      <div className="pd-between" style={{ marginBottom: t.margin }}>
        <h2>Machine Output &amp; Recent Production Entries</h2>
        {expand && <Button type="link" onClick={expand}>View all ({fmt(lines.length)})</Button>}
      </div>
      <Table<Line> rowKey="key" size="small" dataSource={expand ? lines.slice(0, 6) : lines}
        scroll={{ x: 'max-content' }} pagination={expand ? false : { pageSize: 15, showSizeChanger: false, showTotal: n => fmt(n) + ' entries' }}
        columns={[
          { title: 'Machine Code', dataIndex: 'machine', render: value => <strong>{value}</strong> },
          { title: 'Stage / Dept', dataIndex: 'stage', render: (v, r) => <div>{v}<br /><small>{divisions[r.division]}</small></div> },
          { title: 'Item', dataIndex: 'item', render: value => <Typography.Text style={{ width: 205 }} ellipsis={{ tooltip: value }}>{value}</Typography.Text> },
          { title: 'Shift', dataIndex: 'shift' },
          { title: 'Actual Qty', align: 'right', render: (_, r) => <strong>{fmt(r.actual)} {r.unit}</strong> },
          { title: 'Target Qty', align: 'right', render: (_, r) => r.target ? fmt(r.target) + ' ' + r.unit : '—' },
          { title: 'Achievement %', align: 'right', render: (_, r) => <strong style={{ color: t.colorPrimaryText }}>{pct(ratio(r.actual, r.target))}</strong> },
          { title: 'Operator', dataIndex: 'operator' },
          { title: 'Timestamp PKT', dataIndex: 'timestamp' },
        ]} />
    </Card>
  );
}
