import { combine, dual, type Paired } from './productionUnits';
import React, { useEffect, useMemo, useState } from 'react';
import { Button, ConfigProvider, Segmented, theme } from 'antd';
import dayjs from 'dayjs';
import { BlockColumn, blockMotion } from './TargetActualChart';
import { type BarShapeProps, Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import apiService from '../../services/api';
import { EmptyState, fmtCompact, SectionCard, SkeletonChart } from './dashboardShared';

type Period = 'Daily' | 'Monthly' | 'Quarterly';
type Trend = { asOf: string; days: { day: string; paired?: Paired; units: Record<string, number> }[] };
const plotHeight = 195;

function buildSeries(data: Trend, period: Period) {
  const today = dayjs(data.asOf);
  const daily = period === 'Daily';
  const quarterly = period === 'Quarterly';
  const count = daily ? today.date() : quarterly ? 8 : 12;
  const start = today.startOf('month').subtract(daily ? 0 : quarterly ? today.month() % 3 + 21 : 11, 'month');
  const buckets = Array.from({ length: count }, (_, index) => {
    const date = start.add(index * (quarterly ? 3 : 1), daily ? 'day' : 'month');
    const label = quarterly ? `Q${Math.floor(date.month() / 3) + 1} ${date.year()}` :
      date.locale('en').format(daily ? 'DD MMM' : 'MMM YYYY');
    return { label, pairs: [] as (Paired | undefined)[], values: new Map<string, number>() };
  });
  const units = new Set<string>();
  for (const { day, paired, units: quantities } of data.days) {
    if (day > data.asOf) continue;
    const date = dayjs(day);
    const index = daily ? date.diff(start, 'day') : Math.floor(date.startOf('month').diff(start, 'month') / (quarterly ? 3 : 1));
    const bucket = buckets[index];
    if (!bucket) continue;
    bucket.pairs.push(paired);
    for (const [code, amount] of Object.entries(quantities)) {
      const unit = code === 'PCS' ? 'GRS' : code === 'MTR' ? 'M' : code;
      const value = code === 'PCS' ? amount / 144 : amount;
      units.add(unit);
      bucket.values.set(unit, (bucket.values.get(unit) ?? 0) + value);
    }
  }
  return Array.from(units).sort().flatMap(unit => {
    const first = daily ? 0 : buckets.findIndex(bucket => (bucket.values.get(unit) ?? 0) !== 0);
    if (first < 0) return [];
    const points = buckets.slice(first)
      .map(({ label, values, pairs }) => {
        const value = values.get(unit) ?? 0;
        const paired = combine(pairs);
        return { label, value, paired, caption: dual(value, unit, paired) };
      })
      .filter(({ value }) => !daily || value > 0);
    return points.length ? [{ unit, points }] : [];
  });
}

export default function DispatchTrendCard({ divisionId, loading }: { divisionId?: string; loading: boolean }) {
  const { token } = theme.useToken();
  const [period, setPeriod] = useState<Period>('Daily');
  const [chartWidth, setChartWidth] = useState(0);
  const [data, setData] = useState<Trend>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (loading) return;
    let current = true;
    setData(undefined);
    setFailed(false);
    apiService.get<{ success: boolean; data: Trend }>('/dashboard/dispatch-trend',
      divisionId ? { divisionId } : {}, { silent: true })
      .then(response => {
        if (!current) return;
        if (response.success && response.data) setData(response.data);
        else setFailed(true);
      })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [divisionId, loading, retry]);

  const series = useMemo(() => data ? buildSeries(data, period) : [], [data, period]);
  const tick = { fill: token.colorTextSecondary, fontSize: token.fontSizeSM };
  const axisWidth = 54;
  const rightMargin = 8;
  const minSlot = token.fontSizeSM + 5;
  return (
    <ConfigProvider card={{ styles: {
      header: { flexWrap: 'wrap', height: 'auto' },
      body: { display: 'flex', flexDirection: 'column', gap: token.marginXS },
    } }}>
      {token.motion && <style>{blockMotion}</style>}
      <SectionCard scope={period === 'Daily' ? 'This Month' : period === 'Monthly' ? 'Last 12 Months' : 'Last 8 Quarters'} title="Dispatch Trend"
        style={{ flex: '0 0 auto', minWidth: 0, fontVariantNumeric: 'tabular-nums' }}
        extra={<Segmented<Period> size="small" aria-label="Dispatch interval" value={period}
          options={['Daily', 'Monthly', 'Quarterly']} onChange={setPeriod} />}>
        {loading || (!data && !failed) ? <SkeletonChart height={plotHeight} /> : failed ? (
          <Button type="link" onClick={() => setRetry(n => n + 1)}>Retry loading dispatches</Button>
        ) : (
          <>
            <span className="dh-muted">
              {period === 'Daily' ? 'Month to date' : period === 'Monthly' ? 'Monthly dispatches' : 'Quarterly dispatches'}
              {' · Through '}{dayjs(data?.asOf).locale('en').format('DD MMM YYYY')}
            </span>
            {!series.length && <EmptyState title="No dispatches in this period" />}
            {series.map(({ unit, points }, i) => {
              // Reserve room for the longest formatted value, including separators and decimals.
              const characters = Math.max(...points.map(p => p.caption.length));
              const labelWidth = Math.ceil(characters * token.fontSizeSM * 0.7) + 8;
              const vertical = (chartWidth - axisWidth - rightMargin) / points.length < labelWidth;
              const top = vertical ? labelWidth : token.fontSizeSM + 10;
              return (
                <div key={unit} style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: token.fontSizeSM }}>
              {dual(points.reduce((sum, p) => sum + p.value, 0), unit, combine(points.map(p => p.paired)))}
                  </strong>
                  <div style={{ overflowX: 'auto' }}>
                    <div style={{ minWidth: axisWidth + rightMargin + points.length * minSlot }}>
                      <ResponsiveContainer width="100%" height={plotHeight + top} onResize={width => setChartWidth(width)}>
                        <BarChart data={points} margin={{ top, right: rightMargin, bottom: 0, left: 0 }}>
                          <CartesianGrid vertical={false} stroke={token.colorSplit} strokeDasharray="3 3" />
                          <XAxis dataKey="label" interval="preserveStartEnd" minTickGap={12} tick={tick}
                            tickLine={false} axisLine={false} />
                          <YAxis tick={tick} tickFormatter={fmtCompact} width={axisWidth} tickCount={4} tickLine={false} axisLine={false} />
                          <Tooltip cursor={{ fill: token.colorFillAlter }} formatter={(value, _name, entry) => [entry.payload?.caption ?? dual(Number(value), unit), 'Dispatched']}
                            contentStyle={{ background: token.colorBgElevated, color: token.colorText,
                              borderColor: token.colorBorderSecondary, borderRadius: token.borderRadius, boxShadow: token.boxShadowSecondary }} />
                          <Bar key={period} dataKey="value" fill={i % 2 ? token.colorSuccess : token.colorPrimary}
                            maxBarSize={40} isAnimationActive={false}
                            shape={({ x, y, width, height, index }: BarShapeProps) => (
                              <BlockColumn x={x} bottom={y + height} width={width} actual={height}
                                color={i % 2 ? token.colorSuccess : token.colorPrimary} index={index} />
                            )}>
                            <LabelList dataKey="value" content={({ value, viewBox, index }) => {
                              if (!Number(value) || !viewBox || !('x' in viewBox)) return null;
                              const x = Number(viewBox.x) + Number(viewBox.width) / 2;
                              const y = Number(viewBox.y) - 5;
                              return (
                                <text transform={`translate(${x},${y}) rotate(${vertical ? -90 : 0})`}
                                  textAnchor={vertical ? 'start' : 'middle'} dominantBaseline={vertical ? 'central' : 'auto'}
                                  fill={token.colorText} fontSize={token.fontSizeSM} fontWeight={token.fontWeightStrong}
                                  style={{ fontVariantNumeric: 'tabular-nums', pointerEvents: 'none' }}>
                                  {points[Number(index)]?.caption ?? dual(Number(value), unit)}
                                </text>
                              );
                            }} />
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </SectionCard>
    </ConfigProvider>
  );
}
