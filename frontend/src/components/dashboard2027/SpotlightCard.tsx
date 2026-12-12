import React from 'react';
import { Skeleton, theme } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined } from '@ant-design/icons';
import { Bar, BarChart, Line, LineChart, ResponsiveContainer, Tooltip, YAxis } from 'recharts';
import { DarkTooltip, SIGNATURE } from './primitives';
import type { SeriesPoint } from './dashboard2027Data';

interface SpotlightCardProps {
  tone: 'blue' | 'charcoal';
  chart: 'bars' | 'line';
  title: string;
  /** null when the source could not be loaded. */
  headline: string | null;
  /** Full-precision figure shown on hover. */
  exact?: string;
  caption: string;
  change: number | null;
  changeLabel: string;
  series: SeriesPoint[];
  formatValue: (value: number) => string;
  loading: boolean;
}

/** Signature hero card. Its colours are fixed, so it reads the same in every theme. */
const SpotlightCard: React.FC<SpotlightCardProps> = ({
  tone, chart, title, headline, exact, caption, change, changeLabel, series, formatValue, loading,
}) => {
  const { token } = theme.useToken();
  const tooltip = (
    <Tooltip
      cursor={chart === 'bars' ? { fill: SIGNATURE.badge } : { stroke: SIGNATURE.inkSoft }}
      content={({ active, payload }) => {
        const point = payload?.[0]?.payload as SeriesPoint | undefined;
        if (!active || !point) return null;
        return <DarkTooltip title={point.label} rows={[{ label: title, value: formatValue(point.value) }]} />;
      }}
    />
  );

  return (
    <section
      aria-label={title}
      style={{
        background: SIGNATURE[tone],
        color: SIGNATURE.ink,
        border: `1px solid ${SIGNATURE.edge}`,
        borderRadius: token.borderRadiusLG * 2,
        padding: 20,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        minHeight: 260,
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: token.fontSizeLG, fontWeight: 600 }}>{title}</span>
        {!loading && change !== null && (
          <span
            title={changeLabel}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 10px', borderRadius: 999,
              background: SIGNATURE.badge, fontSize: token.fontSizeSM, fontWeight: 600, whiteSpace: 'nowrap',
            }}
          >
            {change >= 0 ? <ArrowUpOutlined /> : <ArrowDownOutlined />}
            {Math.abs(change).toFixed(1)}%
          </span>
        )}
      </div>

      {loading ? (
        <Skeleton active title={false} paragraph={{ rows: 4 }} />
      ) : (
        <>
          <div>
            <div title={exact} style={{ fontSize: 36, fontWeight: 700, lineHeight: 1.15 }}>{headline ?? 'Unavailable'}</div>
            <div style={{ color: SIGNATURE.inkSoft, fontSize: token.fontSizeSM }}>{caption}</div>
            <div style={{ color: SIGNATURE.inkSoft, fontSize: token.fontSizeSM }}>
              {change === null ? 'No earlier period to compare' : changeLabel}
            </div>
          </div>
          <div style={{ flex: 1, minHeight: 96, position: 'relative' }}>
            {headline !== null && series.length > 0 && (
              <div style={{ position: 'absolute', inset: 0 }}>
              <ResponsiveContainer width="100%" height="100%">
                {chart === 'bars' ? (
                  <BarChart data={series} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
                    {tooltip}
                    <Bar dataKey="value" fill={SIGNATURE.ink} radius={[4, 4, 0, 0]} maxBarSize={14} />
                  </BarChart>
                ) : (
                  <LineChart data={series} margin={{ top: 6, right: 6, bottom: 6, left: 6 }}>
                    <YAxis hide domain={[0, 'dataMax']} />
                    {tooltip}
                    <Line
                      type="monotone"
                      dataKey="value"
                      stroke={SIGNATURE.ink}
                      strokeWidth={2}
                      strokeLinecap="round"
                      dot={series.length === 1}
                      activeDot={{ r: 4, fill: SIGNATURE.ink, stroke: SIGNATURE[tone], strokeWidth: 2 }}
                    />
                  </LineChart>
                )}
              </ResponsiveContainer>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
};

export default SpotlightCard;
