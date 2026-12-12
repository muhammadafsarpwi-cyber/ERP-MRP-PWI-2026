import React, { useState } from 'react';
import { Segmented, theme } from 'antd';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fmtCompact, fmtQty } from '../dashboard/dashboardShared';
import { BentoCard, DarkTooltip } from './primitives';
import type { DispatchDigest, DispatchPoint, ProductionDigest, TargetActualPoint } from './dashboard2027Data';

type Source = 'Production' | 'Dispatches';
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

/** Wide column chart: production target vs. actual, or dispatched quantities. */
const TargetActualCard: React.FC<TargetActualCardProps> = ({ production, dispatch, periodLabel, scopeKey, loading }) => {
  const { token } = theme.useToken();
  const [source, setSource] = useState<Source>('Production');
  const [grouping, setGrouping] = useState<Grouping>('By Date');
  const isProduction = source === 'Production';
  const byCustomer = !isProduction && grouping === 'By Customer';

  const targetActual = [
    { key: 'target', label: 'Target', color: token.colorTextTertiary },
    { key: 'actual', label: 'Actual', color: token.colorPrimary },
  ] as const;
  const bars = isProduction ? targetActual : [{ key: 'value', label: 'Dispatched', color: token.colorPrimary }];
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

  const tooltipRows = (point: TargetActualPoint | DispatchPoint) => {
    if ('text' in point) {
      return [
        { label: 'Dispatched', value: point.text, color: token.colorPrimary },
        { label: 'Deliveries', value: fmtQty(point.deliveries) },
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
    ];
  };

  return (
    <BentoCard
      className="d27-wide"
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
      <ResponsiveContainer key={`${scopeKey}|${source}|${grouping}`} width="100%" height={280}>
        <BarChart data={points} barGap={2} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke={token.colorBorderSecondary} />
          <XAxis
            dataKey="label"
            tick={tick}
            tickLine={false}
            axisLine={{ stroke: token.colorBorder }}
            minTickGap={byCustomer ? 4 : 16}
            tickFormatter={byCustomer ? shorten : undefined}
          />
          <YAxis tick={tick} tickLine={false} axisLine={false} width={52} tickFormatter={(v: number) => fmtCompact(v)} />
          <Tooltip
            cursor={{ fill: token.colorFillTertiary }}
            content={({ active, payload }) => {
              const point = payload?.[0]?.payload as TargetActualPoint | DispatchPoint | undefined;
              if (!active || !point) return null;
              return <DarkTooltip title={point.label} rows={tooltipRows(point)} />;
            }}
          />
          {bars.map((s) => (
            <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} radius={[6, 6, 0, 0]} maxBarSize={24} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </BentoCard>
  );
};

export default TargetActualCard;
