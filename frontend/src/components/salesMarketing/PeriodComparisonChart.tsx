import React from 'react';
import { theme } from 'antd';
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatPct, formatPkr, type DashboardSummary, type DayPoint } from './salesMarketingData';

const compactAxis = (v: number) => {
  const abs = Math.abs(v);
  if (abs >= 1e7) return `${(v / 1e7).toFixed(1)}Cr`;
  if (abs >= 1e5) return `${(v / 1e5).toFixed(1)}L`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(0)}K`;
  return String(v);
};

const DarkTooltip: React.FC<{ active?: boolean; payload?: any[] }> = ({ active, payload }) => {
  const { token } = theme.useToken();
  if (!active || !payload?.length) return null;
  const point: DayPoint = payload[0].payload;
  return (
    <div
      style={{
        background: token.colorBgSpotlight,
        color: token.colorTextLightSolid,
        borderRadius: token.borderRadius,
        padding: '8px 12px',
        boxShadow: token.boxShadowSecondary,
        fontSize: token.fontSizeSM,
        minWidth: 180,
      }}
    >
      <div style={{ fontWeight: 700, marginBottom: 4 }}>
        Day {point.dayIndex} · {point.label}
        {point.offDay ? ` · ${point.offDay === 'SUN' ? 'SUN' : 'HOLIDAY'}` : ''}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
        <span>Current Period</span>
        <strong>{formatPkr(point.current)}</strong>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, opacity: 0.75 }}>
        <span>Previous Period</span>
        <strong>{formatPkr(point.previous)}</strong>
      </div>
    </div>
  );
};

const DivisionShareBar: React.FC<{ summary: DashboardSummary }> = ({ summary }) => {
  const { token } = theme.useToken();
  const { SPI, CCD, OTHER } = summary.divisionShare;
  const segments = [
    { key: 'SPI', label: 'Spoke', value: SPI, color: token.colorPrimary },
    { key: 'CCD', label: 'Control Cable', value: CCD, color: token.colorInfo === token.colorPrimary ? token.cyan : token.colorInfo },
    { key: 'OTHER', label: 'Other', value: OTHER, color: token.colorTextQuaternary },
  ].filter((s) => s.value > 0.05 || s.key !== 'OTHER');
  const empty = SPI + CCD + OTHER <= 0;
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: token.fontSizeSM, fontWeight: 600, marginBottom: 6 }}>
        <span>Division Share of Order Demand</span>
        <span style={{ color: token.colorTextSecondary }}>
          Spoke {formatPct(SPI)} · Control Cable {formatPct(CCD)}
        </span>
      </div>
      <div style={{ display: 'flex', height: 12, borderRadius: 6, overflow: 'hidden', background: token.colorFillSecondary }}>
        {!empty &&
          segments.map((s) => (
            <div key={s.key} title={`${s.label} ${formatPct(s.value)}`} style={{ width: `${s.value}%`, background: s.color, transition: 'width .4s' }} />
          ))}
      </div>
      <div style={{ display: 'flex', gap: token.margin, marginTop: 6, fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
        {segments.map((s) => (
          <span key={s.key}>
            <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: s.color, marginRight: 6 }} />
            {s.label} {formatPct(s.value)}
          </span>
        ))}
      </div>
    </div>
  );
};

const PeriodComparisonChart: React.FC<{ summary: DashboardSummary }> = ({ summary }) => {
  const { token } = theme.useToken();
  return (
    <div
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        padding: token.paddingMD,
        boxShadow: token.boxShadowTertiary,
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        gap: token.marginSM,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>This Period vs. Previous Period</div>
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
            Daily order demand (PKR) · {summary.period.label}
          </div>
        </div>
        <div style={{ display: 'flex', gap: token.margin, fontSize: token.fontSizeSM, alignItems: 'center' }}>
          <span>
            <span style={{ display: 'inline-block', width: 18, height: 3, background: token.colorPrimary, marginRight: 6, verticalAlign: 'middle' }} />
            Current Period
          </span>
          <span>
            <span
              style={{
                display: 'inline-block',
                width: 18,
                borderTop: `2px dashed ${token.colorTextTertiary}`,
                marginRight: 6,
                verticalAlign: 'middle',
              }}
            />
            Previous Period
          </span>
        </div>
      </div>
      <div style={{ height: 260 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={summary.days} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="smd-current" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={token.colorPrimary} stopOpacity={0.3} />
                <stop offset="100%" stopColor={token.colorPrimary} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={token.colorBorderSecondary} />
            <XAxis
              dataKey="label"
              tick={{ fontSize: 11, fill: token.colorTextTertiary }}
              tickLine={false}
              axisLine={{ stroke: token.colorBorder }}
              minTickGap={16}
            />
            <YAxis
              tickFormatter={compactAxis}
              tick={{ fontSize: 11, fill: token.colorTextTertiary }}
              tickLine={false}
              axisLine={false}
              width={48}
            />
            <Tooltip content={<DarkTooltip />} cursor={{ stroke: token.colorTextQuaternary, strokeDasharray: '3 3' }} />
            <Area
              type="monotone"
              dataKey="current"
              name="Current Period"
              stroke={token.colorPrimary}
              strokeWidth={2.5}
              fill="url(#smd-current)"
              activeDot={{ r: 5 }}
            />
            <Line
              type="monotone"
              dataKey="previous"
              name="Previous Period"
              stroke={token.colorTextTertiary}
              strokeWidth={2}
              strokeDasharray="6 4"
              dot={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <DivisionShareBar summary={summary} />
    </div>
  );
};

export default PeriodComparisonChart;
