import React, { useMemo, useState } from 'react';
import { Segmented, Tooltip as AntTooltip, theme } from 'antd';
import { Area, Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatInt, formatPct, formatPkr, unitOfDivision, type DashboardSummary } from './salesMarketingData';

type ViewMode = 'compare' | 'orderDispatch';
type UnitMode = 'pkr' | 'qty';
type ChartType = 'area' | 'bar';

interface SeriesDef {
  key: string;
  label: string;
  color: string;
  dashed?: boolean;
  filled?: boolean;
}

const compactAxis = (v: number) => {
  const abs = Math.abs(v);
  if (abs >= 1e7) return `${(v / 1e7).toFixed(1)}Cr`;
  if (abs >= 1e5) return `${(v / 1e5).toFixed(1)}L`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(0)}K`;
  return String(Math.round(v));
};

const DarkTooltip: React.FC<{ active?: boolean; payload?: any[]; series: SeriesDef[]; format: (n: number) => string }> = ({
  active,
  payload,
  series,
  format,
}) => {
  const { token } = theme.useToken();
  if (!active || !payload?.length) return null;
  const point = payload[0].payload;
  return (
    <div
      style={{
        background: token.colorBgSpotlight,
        color: token.colorTextLightSolid,
        borderRadius: token.borderRadius,
        padding: '8px 12px',
        boxShadow: token.boxShadowSecondary,
        fontSize: token.fontSizeSM,
        minWidth: 200,
      }}
    >
      <div style={{ fontWeight: 700, marginBottom: 4 }}>
        Day {point.dayIndex} · {point.label}
        {point.offDay ? ` · ${point.offDay === 'SUN' ? 'SUN' : 'HOLIDAY'}` : ''}
      </div>
      {series.map((s) => (
        <div key={s.key} style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
          <span>
            <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: s.color, marginRight: 6 }} />
            {s.label}
          </span>
          <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{format(Number(point[s.key]) || 0)}</strong>
        </div>
      ))}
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
    </div>
  );
};

const PeriodComparisonChart: React.FC<{ summary: DashboardSummary }> = ({ summary }) => {
  const { token } = theme.useToken();
  const [view, setView] = useState<ViewMode>('compare');
  const [unitPref, setUnitPref] = useState<UnitMode>('pkr');
  const [chartType, setChartType] = useState<ChartType>('area');

  const qtyDivision = summary.quantityDivision;
  const unitMode: UnitMode = unitPref === 'qty' && qtyDivision ? 'qty' : 'pkr';
  const unitLabel = unitMode === 'qty' && qtyDivision ? unitOfDivision(qtyDivision) : 'PKR';
  const format = (n: number) => (unitMode === 'qty' ? `${formatInt(n)} ${unitLabel}` : formatPkr(n));

  const { data, series } = useMemo((): { data: Array<Record<string, any>>; series: SeriesDef[] } => {
    const pick = (pkr: number, qty: { SPI: number; CCD: number }) => (unitMode === 'qty' && qtyDivision ? qty[qtyDivision] : pkr);
    if (view === 'compare') {
      const rows = summary.days.map((d) => ({
        ...d,
        sCurrent: pick(d.current, d.currentQty),
        sPrevious: pick(d.previous, d.previousQty),
      }));
      const defs: SeriesDef[] = [
        { key: 'sCurrent', label: 'Current Period', color: token.colorPrimary, filled: true },
        { key: 'sPrevious', label: 'Previous Period', color: token.colorTextTertiary, dashed: true },
      ];
      return { data: rows, series: defs };
    }
    let ordered = 0;
    let dispatched = 0;
    const rows = summary.days.map((d) => {
      ordered += pick(d.current, d.currentQty);
      dispatched += pick(d.dispatched, d.dispatchedQty);
      return { ...d, sOrdered: ordered, sDispatched: dispatched, sBalance: Math.max(0, ordered - dispatched) };
    });
    const defs: SeriesDef[] = [
      { key: 'sOrdered', label: 'Total Ordered', color: token.colorPrimary, filled: true },
      { key: 'sDispatched', label: 'Verified Dispatched', color: token.green6 },
      { key: 'sBalance', label: 'Remaining Balance', color: token.gold6, dashed: true },
    ];
    return { data: rows, series: defs };
  }, [summary.days, view, unitMode, qtyDivision, token]);

  const caption =
    view === 'compare'
      ? `Daily order demand (${unitLabel}) · ${summary.period.label}`
      : `Running totals (${unitLabel}) · ${summary.period.label}`;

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
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, alignItems: 'flex-start' }}>
        <div>
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>
            {view === 'compare' ? 'This Period vs. Previous Period' : 'Order vs. Dispatched'}
          </div>
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{caption}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <Segmented
            size="small"
            value={view}
            onChange={(v) => setView(v as ViewMode)}
            options={[
              { label: 'This vs. Previous', value: 'compare' },
              { label: 'Order vs. Dispatched', value: 'orderDispatch' },
            ]}
          />
          <AntTooltip title={qtyDivision ? undefined : 'Quantity needs a single division: Spoke counts in GRS and Control Cable in M.'}>
            <span>
              <Segmented
                size="small"
                value={unitMode}
                onChange={(v) => setUnitPref(v as UnitMode)}
                options={[
                  { label: 'PKR', value: 'pkr' },
                  { label: qtyDivision ? `Quantity (${unitOfDivision(qtyDivision)})` : 'Quantity', value: 'qty', disabled: !qtyDivision },
                ]}
              />
            </span>
          </AntTooltip>
          <Segmented
            size="small"
            value={chartType}
            onChange={(v) => setChartType(v as ChartType)}
            options={[
              { label: 'Area / Line', value: 'area' },
              { label: 'Bar', value: 'bar' },
            ]}
          />
        </div>
      </div>
      <div style={{ display: 'flex', gap: token.margin, fontSize: token.fontSizeSM, flexWrap: 'wrap' }}>
        {series.map((s) => (
          <span key={s.key}>
            <span
              style={{
                display: 'inline-block',
                width: 18,
                marginRight: 6,
                verticalAlign: 'middle',
                borderTop: `${s.dashed && chartType === 'area' ? '2px dashed' : '3px solid'} ${s.color}`,
              }}
            />
            {s.label}
          </span>
        ))}
      </div>
      <div style={{ height: 260 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2}>
            <defs>
              <linearGradient id="smd-series-fill" x1="0" y1="0" x2="0" y2="1">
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
            <YAxis tickFormatter={compactAxis} tick={{ fontSize: 11, fill: token.colorTextTertiary }} tickLine={false} axisLine={false} width={52} />
            <Tooltip
              content={<DarkTooltip series={series} format={format} />}
              cursor={chartType === 'bar' ? { fill: token.colorFillTertiary } : { stroke: token.colorTextQuaternary, strokeDasharray: '3 3' }}
            />
            {series.map((s) =>
              chartType === 'bar' ? (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  fill={s.color}
                  fillOpacity={s.dashed ? 0.55 : 0.9}
                  radius={[4, 4, 0, 0]}
                  maxBarSize={18}
                  isAnimationActive={false}
                />
              ) : s.filled ? (
                <Area
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={s.color}
                  strokeWidth={2.5}
                  fill="url(#smd-series-fill)"
                  activeDot={{ r: 5 }}
                />
              ) : (
                <Line
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={s.color}
                  strokeWidth={2}
                  strokeDasharray={s.dashed ? '6 4' : undefined}
                  dot={false}
                  activeDot={{ r: 4 }}
                />
              ),
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <DivisionShareBar summary={summary} />
    </div>
  );
};

export default PeriodComparisonChart;
