import React, { useMemo, useState } from 'react';
import { Segmented, theme } from 'antd';
import { Area, Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  emptyQty,
  formatDivisionQty,
  mergeQty,
  formatPct,
  formatPkr,
  unitOfDivision,
  type DashboardSummary,
  type DayPoint,
  type QtyByDivision,
} from './salesMarketingData';

type ViewMode = 'orderDispatch' | 'daily' | 'compare';
type UnitMode = 'qty' | 'pkr';
type ChartType = 'area' | 'bar';
type AxisSide = 'left' | 'right';

interface SeriesDef {
  key: string;
  label: string;
  color: string;
  unit: string;
  axis: AxisSide;
  quantity: 'currentQty' | 'previousQty' | 'dispatchedQty' | 'runningOrders' | 'runningDispatches';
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


const DIVISION_NAME = { SPI: 'Spoke', CCD: 'Control Cable' } as const;

const DarkTooltip: React.FC<{ active?: boolean; payload?: any[]; series: SeriesDef[] }> = ({ active, payload, series }) => {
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
        minWidth: 220,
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
          <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{s.unit === 'PKR' ? formatPkr(point[s.key]) : formatDivisionQty(point[s.quantity], s.unit === 'M' ? 'CCD' : 'SPI')}</strong>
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
        <span>Division Share of Order Demand (PKR)</span>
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

const VIEW_TITLES: Record<ViewMode, string> = {
  orderDispatch: 'Order vs. Dispatched',
  daily: 'Daily Dispatched',
  compare: 'This Period vs. Previous Period',
};

const PeriodComparisonChart: React.FC<{ summary: DashboardSummary }> = ({ summary }) => {
  const { token } = theme.useToken();
  const [view, setView] = useState<ViewMode>('orderDispatch');
  const [unitMode, setUnitMode] = useState<UnitMode>('qty');
  const [chartType, setChartType] = useState<ChartType>('area');

  // Quantity always works: one division plots its own unit; All Divisions plots
  // Spoke GRS on the left axis and Control Cable M on the right axis.
  const qtyCodes: ('SPI' | 'CCD')[] = summary.quantityDivision ? [summary.quantityDivision] : ['SPI', 'CCD'];
  const dual = unitMode === 'qty' && qtyCodes.length > 1;

  const { data, series } = useMemo((): { data: Array<Record<string, any>>; series: SeriesDef[] } => {
    // One "track" per unit: PKR, or each division's quantity.
    type Track = { id: string; unit: string; axis: AxisSide; name: string; get: (pkr: number, qty: QtyByDivision) => number };
    const tracks: Track[] =
      unitMode === 'pkr'
        ? [{ id: 'PKR', unit: 'PKR', axis: 'left', name: '', get: (pkr) => pkr }]
        : qtyCodes.map((code, i) => ({
            id: code,
            unit: unitOfDivision(code),
            axis: i === 0 ? 'left' : 'right',
            name: qtyCodes.length > 1 ? `${DIVISION_NAME[code]} ` : '',
            get: (_pkr: number, qty: QtyByDivision) => qty[code],
          }));
    const palette = [
      { main: token.colorPrimary, second: token.green6, faint: token.colorTextTertiary },
      { main: token.purple6, second: token.cyan6, faint: token.purple3 },
    ];
    const defs: SeriesDef[] = [];
    const rows: Array<Record<string, any>> = summary.days.map((d: DayPoint) => ({ ...d }));

    if (view === 'orderDispatch') {
      const orders = emptyQty();
      const dispatches = emptyQty();
      rows.forEach(row => {
        mergeQty(orders, row.currentQty);
        mergeQty(dispatches, row.dispatchedQty);
        row.runningOrders = { ...orders, packs: { ...orders.packs } };
        row.runningDispatches = { ...dispatches, packs: { ...dispatches.packs } };
      });
    }

    tracks.forEach((t, ti) => {
      const c = palette[ti];
      const tag = `${t.name}(${t.unit})`;
      if (view === 'compare') {
        rows.forEach((r, i) => {
          const d = summary.days[i];
          r[`cur_${t.id}`] = t.get(d.current, d.currentQty);
          r[`prev_${t.id}`] = t.get(d.previous, d.previousQty);
        });
        defs.push(
          { quantity: 'currentQty', key: `cur_${t.id}`, label: `Current Period ${tag}`, color: c.main, unit: t.unit, axis: t.axis, filled: true },
          { quantity: 'previousQty', key: `prev_${t.id}`, label: `Previous Period ${tag}`, color: c.faint, unit: t.unit, axis: t.axis, dashed: true },
        );
      } else if (view === 'daily') {
        rows.forEach((r, i) => {
          const d = summary.days[i];
          r[`day_${t.id}`] = t.get(d.dispatched, d.dispatchedQty);
        });
        defs.push({ quantity: 'dispatchedQty', key: `day_${t.id}`, label: `Dispatched ${tag}`, color: c.second, unit: t.unit, axis: t.axis, filled: true });
      } else {
        let ordered = 0;
        let dispatched = 0;
        rows.forEach((r, i) => {
          const d = summary.days[i];
          ordered += t.get(d.current, d.currentQty);
          dispatched += t.get(d.dispatched, d.dispatchedQty);
          r[`ord_${t.id}`] = ordered;
          r[`dis_${t.id}`] = dispatched;
        });
        defs.push(
          { quantity: 'runningOrders', key: `ord_${t.id}`, label: `Total Ordered ${tag}`, color: c.main, unit: t.unit, axis: t.axis, filled: ti === 0 },
          { quantity: 'runningDispatches', key: `dis_${t.id}`, label: `Verified Dispatched ${tag}`, color: c.second, unit: t.unit, axis: t.axis },
        );
      }
    });
    return { data: rows, series: defs };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary.days, view, unitMode, qtyCodes.join(','), token]);

  const unitsLabel = unitMode === 'pkr' ? 'PKR' : qtyCodes.map((c) => unitOfDivision(c)).join(' · ');
  const caption =
    view === 'compare'
      ? `Daily order demand (${unitsLabel}) · ${summary.period.label}`
      : view === 'daily'
      ? `Verified dispatched per day (${unitsLabel}) · ${summary.period.label}`
      : `Running totals (${unitsLabel}) · ${summary.period.label}`;

  const balanceText =
    unitMode === 'qty'
      ? qtyCodes.map(c => formatDivisionQty(summary.balanceQty, c)).join(' · ')
      : null;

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
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>{VIEW_TITLES[view]}</div>
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{caption}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <Segmented
            size="small"
            value={view}
            onChange={(v) => {
              setView(v as ViewMode);
              if (v === 'daily') setChartType('bar');
            }}
            options={[
              { label: 'Order vs. Dispatched', value: 'orderDispatch' },
              { label: 'Daily Dispatched', value: 'daily' },
              { label: 'This vs. Previous', value: 'compare' },
            ]}
          />
          <Segmented
            size="small"
            value={unitMode}
            onChange={(v) => setUnitMode(v as UnitMode)}
            options={[
              { label: `Quantity (${qtyCodes.map((c) => unitOfDivision(c)).join(' · ')})`, value: 'qty' },
              { label: 'PKR', value: 'pkr' },
            ]}
          />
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
      <div style={{ display: 'flex', gap: token.margin, fontSize: token.fontSizeSM, flexWrap: 'wrap', alignItems: 'center' }}>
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
        {dual && (
          <span style={{ color: token.colorTextTertiary }}>Left axis: GRS · Right axis: M</span>
        )}
        {view === 'orderDispatch' && balanceText && (
          <span
            style={{
              marginLeft: 'auto',
              padding: '1px 8px',
              borderRadius: 10,
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
              color: token.colorWarningText,
              background: token.colorWarningBg,
            }}
          >
            Remaining balance: {balanceText}
          </span>
        )}
      </div>
      <div style={{ height: 260 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2}>
            <defs>
              {series
                .filter((s) => s.filled)
                .map((s) => (
                  <linearGradient key={s.key} id={`smd-fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity={0.3} />
                    <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                  </linearGradient>
                ))}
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
              yAxisId="left"
              tickFormatter={compactAxis}
              tick={{ fontSize: 11, fill: dual ? token.colorPrimary : token.colorTextTertiary }}
              tickLine={false}
              axisLine={false}
              width={52}
            />
            {dual && (
              <YAxis
                yAxisId="right"
                orientation="right"
                tickFormatter={compactAxis}
                tick={{ fontSize: 11, fill: token.purple6 }}
                tickLine={false}
                axisLine={false}
                width={52}
              />
            )}
            <Tooltip
              content={<DarkTooltip series={series} />}
              cursor={chartType === 'bar' ? { fill: token.colorFillTertiary } : { stroke: token.colorTextQuaternary, strokeDasharray: '3 3' }}
            />
            {series.map((s) =>
              chartType === 'bar' ? (
                <Bar
                  key={s.key}
                  yAxisId={s.axis}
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
                  yAxisId={s.axis}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={s.color}
                  strokeWidth={2.5}
                  fill={`url(#smd-fill-${s.key})`}
                  activeDot={{ r: 5 }}
                />
              ) : (
                <Line
                  key={s.key}
                  yAxisId={s.axis}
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
