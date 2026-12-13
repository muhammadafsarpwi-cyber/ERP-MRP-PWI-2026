import React, { useId, useState } from 'react';
import { Segmented, theme } from 'antd';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fmtCompact, fmtQty } from '../dashboard/dashboardShared';
import { OFF_DAY_MARGIN, offDayBands } from './offDayBands';
import { BentoCard, DarkTooltip, useChartTones } from './primitives';
import type { DispatchDigest, DispatchPoint, ProductionDigest, TargetActualPoint } from './dashboard2027Data';

type Source = 'Production' | 'Dispatches';
type Shape = 'Area Curve' | 'Bar';
type Grouping = 'By Date' | 'By Customer';

const NAME_LENGTH = 14;
const shorten = (name: string): string =>
  (name.length > NAME_LENGTH ? `${name.slice(0, NAME_LENGTH - 1).trimEnd()}…` : name);

interface TargetActualCardProps {
  production: ProductionDigest | null;
  dispatch: DispatchDigest | null;
  periodLabel: string;
  /** Identifies the applied filters, so the chart never carries over a hover from earlier data. */
  scopeKey: string;
  loading: boolean;
}

/** Wide area or column chart: production target vs. actual, or dispatched quantities. */
const TargetActualCard: React.FC<TargetActualCardProps> = ({ production, dispatch, periodLabel, scopeKey, loading }) => {
  const { token } = theme.useToken();
  const [actualTone, targetTone] = useChartTones();
  const gradientId = useId().replace(/:/g, '');
  const [shape, setShape] = useState<Shape>('Area Curve');
  const [source, setSource] = useState<Source>('Production');
  const [grouping, setGrouping] = useState<Grouping>('By Date');
  const isProduction = source === 'Production';
  const byCustomer = !isProduction && grouping === 'By Customer';

  const targetActual = [
    { key: 'target', label: 'Target', color: targetTone },
    { key: 'actual', label: 'Actual', color: actualTone },
  ] as const;
  const plotted = isProduction ? targetActual : [{ key: 'value', label: 'Dispatched', color: actualTone }];
  // Customers are separate categories, so a curve between them would mean nothing.
  const asArea = shape === 'Area Curve' && !byCustomer;
  const tick = { fontSize: token.fontSizeSM, fill: token.colorTextSecondary };

  const dispatchPoints = (byCustomer ? dispatch?.byCustomer : dispatch?.series) ?? [];
  const points: Array<TargetActualPoint | DispatchPoint> = isProduction ? production?.series ?? [] : dispatchPoints;

  let empty: string | false = false;
  if (isProduction) {
    if (!production) empty = 'Production trend is unavailable';
    else if (!production.series.some((p) => p.target > 0 || p.actual > 0)) empty = 'No production in this period';
  } else if (!dispatch) {
    empty = 'Delivery notes are unavailable';
  } else if (!dispatchPoints.some((p) => p.value > 0)) {
    empty = 'No goods dispatched in this period';
  }

  const offDayRow = (point: { offDay?: string }) => (point.offDay ? [{ label: 'Off day', value: point.offDay }] : []);
  const tooltipRows = (point: TargetActualPoint | DispatchPoint) => {
    if ('text' in point) {
      return [
        { label: 'Dispatched', value: point.text, color: actualTone },
        { label: 'Deliveries', value: fmtQty(point.deliveries) },
        ...offDayRow(point),
      ];
    }
    return [
      ...targetActual.map((s) => ({
        label: s.label,
        value: `${fmtQty(Math.round(point[s.key]))} ${production?.unit ?? ''}`,
        color: s.color,
      })),
      ...(point.target > 0
        ? [{ label: 'Achieved', value: `${((point.actual / point.target) * 100).toFixed(1)}%` }]
        : []),
      ...offDayRow(point),
    ];
  };

  const hasOffDays = points.some((p) => p.offDay);
  const margin = { top: hasOffDays ? OFF_DAY_MARGIN : 8, right: 4, bottom: 0, left: 0 };
  const frame = (
    <>
      <CartesianGrid vertical={false} stroke={token.colorBorderSecondary} />
      <XAxis
        dataKey="label"
        // Gives every day its own column, which the off-day bands fill on both chart types.
        scale={hasOffDays ? 'band' : 'auto'}
        tick={tick}
        tickLine={false}
        axisLine={{ stroke: token.colorBorder }}
        minTickGap={byCustomer ? 4 : 16}
        tickFormatter={byCustomer ? shorten : undefined}
      />
      <YAxis tick={tick} tickLine={false} axisLine={false} width={52} tickFormatter={(v: number) => fmtCompact(v)} />
      {offDayBands(points, { ink: token.colorText })}
      <Tooltip
        cursor={asArea ? { stroke: token.colorTextTertiary } : { fill: token.colorFillTertiary }}
        content={({ active, payload }) => {
          const point = payload?.[0]?.payload as TargetActualPoint | DispatchPoint | undefined;
          if (!active || !point) return null;
          return <DarkTooltip title={point.label} rows={tooltipRows(point)} />;
        }}
      />
    </>
  );

  return (
    <BentoCard
      title={isProduction ? 'Target vs. Actual' : 'Total Dispatched'}
      subtitle={isProduction
        ? `Production in ${production?.unit ?? 'units'} · ${periodLabel}`
        : `${dispatch ? `${dispatch.total} · ` : ''}${periodLabel}${byCustomer ? ' · Top 10 customers' : ''}`}
      loading={loading}
      empty={empty}
      extra={(
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
          {isProduction && targetActual.map((s) => (
            <span key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: token.colorTextSecondary }}>
              <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, background: s.color }} />
              {s.label}
            </span>
          ))}
          {!isProduction && (
            <Segmented<Grouping>
              size="small"
              aria-label="Group dispatches"
              options={['By Date', 'By Customer']}
              value={grouping}
              onChange={setGrouping}
            />
          )}
          {!byCustomer && (
            <Segmented<Shape>
              size="small"
              aria-label="Chart type"
              options={['Area Curve', 'Bar']}
              value={shape}
              onChange={setShape}
            />
          )}
          <Segmented<Source>
            size="small"
            aria-label="Chart data"
            options={['Production', 'Dispatches']}
            value={source}
            onChange={setSource}
          />
        </div>
      )}
    >
      <ResponsiveContainer key={`${scopeKey}|${source}|${grouping}|${asArea}`} width="100%" height={280}>
        {asArea ? (
          <AreaChart data={points} margin={margin}>
            <defs>
              {plotted.map((s) => (
                <linearGradient key={s.key} id={`${gradientId}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={s.color} stopOpacity={s.key === 'target' ? 0.28 : 0.5} />
                  <stop offset="100%" stopColor={s.color} stopOpacity={0.03} />
                </linearGradient>
              ))}
            </defs>
            {frame}
            {plotted.map((s) => (
              <Area
                key={s.key}
                type="monotone"
                dataKey={s.key}
                name={s.label}
                stroke={s.color}
                strokeWidth={2}
                fill={`url(#${gradientId}-${s.key})`}
                dot={points.length === 1 ? { r: 4, fill: s.color } : false}
                activeDot={{ r: 5, fill: s.color, stroke: token.colorBgContainer, strokeWidth: 2 }}
                animationDuration={400}
              />
            ))}
          </AreaChart>
        ) : (
          <BarChart data={points} barGap={2} margin={margin}>
            {frame}
            {plotted.map((s) => (
              <Bar
                key={s.key} dataKey={s.key} name={s.label} fill={s.color} radius={[6, 6, 0, 0]} maxBarSize={24} animationDuration={400}
              />
            ))}
          </BarChart>
        )}
      </ResponsiveContainer>
    </BentoCard>
  );
};

export default TargetActualCard;
