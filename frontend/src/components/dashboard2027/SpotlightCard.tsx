import React from 'react';
import { Skeleton, theme } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined } from '@ant-design/icons';
import { Bar, BarChart, Cell, Line, LineChart, ResponsiveContainer, Tooltip, YAxis } from 'recharts';
import { DarkTooltip, useHeroTone } from './primitives';
import type { SeriesPoint } from './dashboard2027Data';

interface SpotlightCardProps {
  tone: 'theme' | 'charcoal';
  chart: 'bars' | 'line';
  title: string;
  /** Control beside the title, e.g. a view switch. */
  extra?: React.ReactNode;
  /** null when the source could not be loaded. */
  headline: string | null;
  /** Full-precision figure shown on hover. */
  exact?: string;
  caption: string;
  change: number | null;
  /** Line under the caption. */
  detail: string;
  series: SeriesPoint[];
  /** Identifies the plotted data, so no hover is carried over from earlier figures. */
  chartKey: string;
  formatValue: (value: number) => string;
  loading: boolean;
}

/** Hero card in the theme accent or its contrast colour. Text always has strong contrast. */
const SpotlightCard: React.FC<SpotlightCardProps> = ({
  tone, chart, title, extra, headline, exact, caption, change, detail, series, chartKey, formatValue, loading,
}) => {
  const { token } = theme.useToken();
  const hero = useHeroTone(tone);
  const hasOffDays = series.some((p) => p.offDay);
  const tooltip = (
    <Tooltip
      cursor={chart === 'bars' ? { fill: hero.badge } : { stroke: hero.inkSoft }}
      content={({ active, payload }) => {
        const point = payload?.[0]?.payload as SeriesPoint | undefined;
        if (!active || !point) return null;
        return (
          <DarkTooltip
            title={point.label}
            rows={[
              { label: title, value: formatValue(point.value) },
              ...(point.offDay ? [{ label: 'Off day', value: point.offDay, color: hero.offDay }] : []),
            ]}
          />
        );
      }}
    />
  );

  return (
    <section
      className="d27-hero"
      aria-label={title}
      style={{
        background: hero.background,
        color: hero.ink,
        border: `1px solid ${hero.edge}`,
        borderRadius: token.borderRadiusLG * 2,
        padding: 20,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        minHeight: 260,
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <span style={{ fontSize: token.fontSizeLG, fontWeight: 600 }}>{title}</span>
        {!loading && change !== null && (
          <span
            title={detail}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 10px', borderRadius: 999,
              background: hero.badge, fontSize: token.fontSizeSM, fontWeight: 600, whiteSpace: 'nowrap',
            }}
          >
            {change >= 0 ? <ArrowUpOutlined /> : <ArrowDownOutlined />}
            {Math.abs(change).toFixed(1)}%
          </span>
        )}
        {extra}
      </div>

      {loading ? (
        <Skeleton active title={false} paragraph={{ rows: 4 }} />
      ) : (
        <>
          <div>
            <div title={exact} style={{ fontSize: 36, fontWeight: 700, lineHeight: 1.15 }}>{headline ?? 'Unavailable'}</div>
            <div style={{ color: hero.inkSoft, fontSize: token.fontSizeSM }}>{caption}</div>
            <div style={{ color: hero.inkSoft, fontSize: token.fontSizeSM }}>
              {detail}
            </div>
          </div>
          {hasOffDays && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: hero.inkSoft, fontSize: token.fontSizeSM }}>
              <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, background: hero.offDay }} />
              Sunday or holiday
            </div>
          )}
          <div style={{ flex: 1, minHeight: 96, position: 'relative' }}>
            {headline !== null && series.length > 0 && (
              <div style={{ position: 'absolute', inset: 0 }}>
              <ResponsiveContainer key={chartKey} width="100%" height="100%">
                {chart === 'bars' ? (
                  <BarChart data={series} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
                    {tooltip}
                    {/* An off-day with no output still shows a small marker. */}
                    <Bar
                      dataKey="value"
                      fill={hero.line}
                      radius={[4, 4, 0, 0]}
                      maxBarSize={14}
                      minPointSize={(_, index) => (series[index]?.offDay ? 4 : 0)}
                    >
                      {series.map((p) => <Cell key={p.label} fill={p.offDay ? hero.offDay : hero.line} />)}
                    </Bar>
                  </BarChart>
                ) : (
                  <LineChart data={series} margin={{ top: 6, right: 6, bottom: 6, left: 6 }}>
                    <YAxis hide domain={[0, 'dataMax']} />
                    {tooltip}
                    <Line
                      type="monotone"
                      dataKey="value"
                      stroke={hero.line}
                      strokeWidth={2}
                      strokeLinecap="round"
                      dot={series.length === 1}
                      activeDot={{ r: 4, fill: hero.line, stroke: hero.background, strokeWidth: 2 }}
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
