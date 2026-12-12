import React from 'react';
import { theme } from 'antd';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fmtCompact, fmtQty } from '../dashboard/dashboardShared';
import { BentoCard, DarkTooltip } from './primitives';
import type { ProductionDigest, TargetActualPoint } from './dashboard2027Data';

interface TargetActualCardProps {
  production: ProductionDigest | null;
  periodLabel: string;
  loading: boolean;
}

const TargetActualCard: React.FC<TargetActualCardProps> = ({ production, periodLabel, loading }) => {
  const { token } = theme.useToken();
  const series = [
    { key: 'target', label: 'Target', color: token.colorTextTertiary },
    { key: 'actual', label: 'Actual', color: token.colorPrimary },
  ] as const;
  const tick = { fontSize: token.fontSizeSM, fill: token.colorTextSecondary };
  let empty: string | false = false;
  if (!production) empty = 'Production trend is unavailable';
  else if (!production.series.some((p) => p.target > 0 || p.actual > 0)) empty = 'No production in this period';

  return (
    <BentoCard
      className="d27-wide"
      title="Target vs. Actual"
      subtitle={`Production in ${production?.unit ?? 'units'} · ${periodLabel}`}
      loading={loading}
      empty={empty}
      extra={(
        <div style={{ display: 'flex', gap: 16 }}>
          {series.map((s) => (
            <span key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: token.colorTextSecondary }}>
              <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, background: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      )}
    >
      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={production?.series ?? []} barGap={2} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke={token.colorBorderSecondary} />
          <XAxis dataKey="label" tick={tick} tickLine={false} axisLine={{ stroke: token.colorBorder }} minTickGap={16} />
          <YAxis tick={tick} tickLine={false} axisLine={false} width={52} tickFormatter={(v: number) => fmtCompact(v)} />
          <Tooltip
            cursor={{ fill: token.colorFillTertiary }}
            content={({ active, payload }) => {
              const point = payload?.[0]?.payload as TargetActualPoint | undefined;
              if (!active || !point) return null;
              return (
                <DarkTooltip
                  title={point.label}
                  rows={[
                    ...series.map((s) => ({
                      label: s.label,
                      value: `${fmtQty(Math.round(point[s.key]))} ${production?.unit ?? ''}`,
                      color: s.color,
                    })),
                    ...(point.target > 0
                      ? [{ label: 'Achieved', value: `${((point.actual / point.target) * 100).toFixed(1)}%` }]
                      : []),
                  ]}
                />
              );
            }}
          />
          {series.map((s) => (
            <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} radius={[6, 6, 0, 0]} maxBarSize={24} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </BentoCard>
  );
};

export default TargetActualCard;
