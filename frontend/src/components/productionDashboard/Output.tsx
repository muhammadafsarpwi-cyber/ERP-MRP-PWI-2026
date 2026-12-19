import React, { useMemo, useState } from 'react';
import { Button, Card, Empty, Select, Table, theme, Typography } from 'antd';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Spotlight } from './Spotlight';
import { chartUnits, dailyOutput } from './dailyOutput';
import { divisions, fmt, pct, ratio, type Line, type Summary } from './model';

export function ProductionOverview({ lines, summary, expand }: {
  lines: Line[]; summary: Summary; expand: () => void;
}) {
  const { token: t } = theme.useToken();
  const options = useMemo(() => Array.from(new Set(summary.units.map(b => b.division))).flatMap(division => {
    const stages = Array.from(new Set(summary.stages.filter(b => b.division === division).map(b => b.stage)));
    return chartUnits(division).map(unit => ({
      value: division + '/' + unit, division, unit, stages,
      label: divisions[division] + ' · ' + (unit === 'M' ? 'Meters (M)' : unit),
    }));
  }), [summary]);
  const [choice, setChoice] = useState(options[0].value);
  const [stage, setStage] = useState('');
  const [compare, setCompare] = useState(false);
  const preferred = options.find(o => o.value === choice) ?? options[0];
  const { division, stages } = preferred;
  // A KG-only stage temporarily overrides the display without losing the preferred unit.
  const kgOnly = useMemo(() => {
    if (division === 'DIV-002-CCD' && /flatten/i.test(stage)) return true;
    const rows = lines.filter(l => l.division === division && (!stage || l.stage === stage));
    return rows.length > 0 && rows.every(l => l.unit === 'KG');
  }, [lines, division, stage]);
  const unit = kgOnly ? 'KG' : preferred.unit;
  function chooseUnit(value: string) {
    const next = options.find(o => o.value === value);
    if (!next) return;
    if (next.division !== division) setStage('');
    setChoice(value);
  }
  const { series, average, partial, estimated, missingTarget, selected } = useMemo(
    () => dailyOutput(summary.slots, division, stage, unit), [summary.slots, division, stage, unit]);
  const scope = [division.slice(-3), stage || 'All Stages', partial ? 'Partial weight' : ''].filter(Boolean).join(' · ');
  const labels = compare ? ['Day', 'Night'] : ['Actual', 'Target'];
  const colors = [t.colorPrimary, compare ? t.colorPrimaryBorderHover : t.colorPrimaryBorder];
  return (
    <>
      <Spotlight summary={summary} average={average} unit={unit} scope={scope} />
      <div className="pd-analysis">
        <Card className="pd-surface">
          <div className="pd-between">
            <h2>Production Overview</h2>
            <Select aria-label="Chart division and unit" value={division + '/' + unit} onChange={chooseUnit}
              style={{ width: 258, maxWidth: '100%' }} options={options.map(o => ({
                label: o.label, value: o.value, disabled: kgOnly && o.division === division && o.unit !== 'KG',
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
          <div className="pd-switch pd-stages" role="group" aria-label="Production stage">
            {['', ...stages].map(name => (
              <button key={name} type="button" aria-pressed={stage === name} onClick={() => setStage(name)}>
                {name || 'All Stages'}
              </button>
            ))}
          </div>
          {series.length === 0 ? (
            <Empty style={{ paddingBlock: t.paddingXL }} description={!selected ? 'No entries for this stage.'
              : partial ? 'Item weights are unavailable.' : 'No output in this unit. Try another unit.'} />
          ) : <div style={{ overflowX: 'auto' }}>
            <div style={{ minWidth: Math.min(10000, 90 + series.length * 32) }}>
              <ResponsiveContainer width="100%" height={290}>
                <BarChart data={series} barCategoryGap="6%" barGap={2} margin={{ top: 8, right: 10, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} stroke={t.colorBorderSecondary} />
                  <XAxis dataKey="date" tickFormatter={v => String(v).slice(5)} minTickGap={20}
                    tickLine={false} axisLine={false} tick={{ fill: t.colorTextSecondary, fontSize: t.fontSizeSM }} />
                  <YAxis width={76} tickFormatter={fmt} tickLine={false} axisLine={false}
                    tick={{ fill: t.colorTextSecondary, fontSize: t.fontSizeSM }} />
                  <Tooltip cursor={{ fill: t.colorFillAlter }} formatter={v => fmt(Number(v)) + ' ' + unit}
                    contentStyle={{ background: t.colorBgElevated, borderColor: t.colorBorder, borderRadius: t.borderRadiusLG }}
                    itemStyle={{ color: t.colorText }} />
                  {labels.map((label, i) => <Bar key={label} dataKey={label.toLowerCase()} name={label}
                    maxBarSize={56} fill={colors[i]} radius={[6, 6, 0, 0]} isAnimationActive={false} />)}
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>}
          <div aria-live="polite" className="pd-between" style={{ marginTop: t.margin }}>
            <strong>Daily average · {average == null ? '—' : fmt(average) + ' ' + unit}</strong>
            <small>{series.length} production {series.length === 1 ? 'day' : 'days'}</small>
          </div>
          <small>{[
            partial && 'Some item weights are missing.',
            !compare && estimated && 'Multi-item target weights use the recorded output mix.',
            !compare && missingTarget && 'Some target weights are unavailable.',
            !compare && series.length > 0 && !series.some(d => d.target) && 'No recorded targets in this unit.',
          ].filter(Boolean).join(' ')}</small>
        </Card>
        <Register lines={lines} expand={expand} />
      </div>
    </>
  );
}

const recentHeaders = ['Machine / Stage', 'Item & Shift', 'Target / Actual', 'Operator / Achievement', 'Timestamp (PKT)'];

function RecentEntries({ lines }: { lines: Line[] }) {
  const { token: t } = theme.useToken();
  return (
    <div className="pd-recent">
      <table aria-label="Recent production entries">
        <colgroup>
          {['17%', '20%', '23%', '23%', '17%'].map((width, i) => (
            <col key={recentHeaders[i]} style={{ width }} />
          ))}
        </colgroup>
        <thead>
          <tr>{recentHeaders.map(label => <th key={label} scope="col">{label}</th>)}</tr>
        </thead>
        <tbody>
          {lines.slice(0, 6).map(row => {
            const achievement = pct(ratio(row.actual, row.target));
            const [date, time] = row.timestamp.split(/,?\s+(?=\d{2}:\d{2} PKT$)/);
            return (
              <tr key={row.key}>
                <td data-label={recentHeaders[0]}>
                  <strong className="pd-clip" title={row.machine}>{row.machine}</strong>
                  <small title={divisions[row.division]}>{row.stage}</small>
                </td>
                <td data-label={recentHeaders[1]}>
                  <span className="pd-clip" title={row.item}>{row.item}</span>
                  <span className="pd-badge">{row.shift}</span>
                </td>
                <td data-label={recentHeaders[2]}>
                  <div style={{ color: t.colorErrorText, fontWeight: 600 }} title="Target quantity">
                    {row.target ? fmt(row.target) + ' ' + row.unit : '—'}
                  </div>
                  <strong style={{ color: t.colorSuccessText, fontWeight: 700 }} title="Actual quantity">
                    {fmt(row.actual)} {row.unit}
                  </strong>
                </td>
                <td data-label={recentHeaders[3]}>
                  <span className="pd-clip" style={{ color: t.colorText, fontWeight: 600 }} title={row.operator}>{row.operator}</span>
                  <span className="pd-badge" style={{ background: t.colorPrimaryBg, color: t.colorPrimaryText, fontWeight: 700 }}>
                    {achievement}
                  </span>
                </td>
                <td data-label={recentHeaders[4]}>
                  <div>{date}</div>
                  <small>{time}</small>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Register({ lines, expand }: { lines: Line[]; expand?: () => void }) {
  const { token: t } = theme.useToken();
  return (
    <Card className="pd-surface">
      <div className="pd-between" style={{ marginBottom: t.margin }}>
        <h2>{expand ? 'Machine Output & Recent Entries' : 'Machine Output & Recent Production Entries'}</h2>
        {expand && <Button type="link" onClick={expand}>View all ({fmt(lines.length)})</Button>}
      </div>
      {expand ? <RecentEntries lines={lines} /> : <Table<Line> rowKey="key" size="small" dataSource={lines}
        scroll={{ x: 'max-content' }} pagination={{ pageSize: 15, showSizeChanger: false, showTotal: n => fmt(n) + ' entries' }}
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
        ]} />}
    </Card>
  );
}
