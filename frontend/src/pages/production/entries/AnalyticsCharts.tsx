import React, { memo, useId, useMemo, useState } from 'react';
import { Col, Empty, Row, theme, Tooltip as Hint, type GlobalToken } from 'antd';
import {
  Area, Bar, CartesianGrid, Cell, ComposedChart, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip,
  usePlotArea, XAxis, YAxis,
} from 'recharts';
import dayjs from 'dayjs';
import { accentInk, hexToHsl } from '../../../theme/colorUtils';
import { formatNumber } from '../../../utils/numberFormat';
import { dateLabel, display, point, sum, type Point, type Report } from './analyticsReport';

const MAX_COLUMN_DAYS = 92;
const MAX_NODE_DAYS = 45;
const fade = (color: string, percent: number) => 'color-mix(in srgb, ' + color + ' ' + percent + '%, transparent)';

/**
 * The four chart accents. Many palettes have a primary close to the success, warning or error color,
 * so the theme's blue replaces whichever accent would look the same as another.
 */
export function chartAccents(t: GlobalToken) {
  const { h, s } = hexToHsl(t.colorPrimary);
  const warm = s >= 15 && (h < 65 || h > 325);
  const green = s >= 10 && h >= 65 && h < 185;
  return {
    main: warm ? t['blue-6'] : t.colorPrimary,
    peak: t.colorWarning,
    calm: green ? t['blue-6'] : t.colorSuccess,
    alert: t.colorError,
  };
}

const Nothing = () => <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No recorded values" />;

const Legend = ({ items }: { items: { name: string; color: string; line?: boolean }[] }) => (
  <div className="ea-legend">
    {items.map(({ name, color, line }) => (
      <span key={name}><i className={line ? 'ea-dash' : ''} style={line ? { borderColor: color } : { background: color }} />{name}</span>
    ))}
  </div>
);

function tooltipStyle(t: GlobalToken): React.CSSProperties {
  return {
    background: t.colorBgElevated, border: '1px solid ' + t.colorBorder, borderRadius: t.borderRadiusLG,
    color: t.colorText, boxShadow: t.boxShadowSecondary, fontVariantNumeric: 'tabular-nums',
  };
}

/** The floating value badge. It slides sideways to stay inside the plot on the first and last day. */
function PeakPill({ x, y, text, fill, size }: { x: number; y: number; text: string; fill: string; size: number }) {
  const plot = usePlotArea();
  const width = text.length * size * 0.62 + 24;
  const left = plot ? Math.max(plot.x, Math.min(x - width / 2, plot.x + plot.width - width)) : x - width / 2;
  return (
    <g>
      <path d={'M' + (x - 5) + ' ' + (y - 17) + 'h10l-5 6z'} fill={fill} />
      <rect x={left} y={y - 40} width={width} height={24} rx={12} fill={fill} />
      <text x={left + width / 2} y={y - 28} textAnchor="middle" dominantBaseline="central" fill={accentInk(fill)}
        fontSize={size} fontWeight={700} style={{ fontVariantNumeric: 'tabular-nums' }}>{text}</text>
    </g>
  );
}

function Trend({ report, prior, dates, days }: Props) {
  const { token: t } = theme.useToken();
  const id = useId().replace(/:/g, '');
  const accents = chartAccents(t);
  const format = (value: number) => display(value) + ' ' + report.unit;
  const series = useMemo(() => dates.map(date => {
    const earlier = dayjs(date).subtract(days, 'day').format('YYYY-MM-DD');
    return { date, earlier, current: report.daily.get(date) ?? 0, previous: prior?.daily.get(earlier) ?? 0 };
  }), [dates, days, report, prior]);
  const average = sum(series, p => p.current) / (series.length || 1);
  const top = series.reduce((max, p) => Math.max(max, p.current), 0);
  const peakIndex = series.findIndex(p => top > 0 && p.current === top);
  const recorded = top > 0 || series.some(p => p.previous > 0);
  const node = ({ cx, cy, index }: { cx?: number | string; cy?: number | string; index: number }) => {
    const x = Number(cx), y = Number(cy);
    const peak = index === peakIndex;
    if (!Number.isFinite(x) || !Number.isFinite(y) || (!peak && series.length > MAX_NODE_DAYS)) return <g key={index} />;
    const color = peak ? accents.peak : accents.main;
    return (
      <g key={index}>
        <circle cx={x} cy={y} r={peak ? 11 : 7} style={{ fill: fade(color, 28) }} />
        <circle cx={x} cy={y} r={peak ? 5.5 : 4} fill={peak ? color : t.colorBgContainer}
          stroke={peak ? t.colorBgContainer : color} strokeWidth={2} />
        {peak && <PeakPill x={x} y={y} text={format(top)} fill={color} size={t.fontSizeSM} />}
      </g>
    );
  };
  const axis = { axisLine: false, tickLine: false, tick: { fill: t.colorTextSecondary, fontSize: t.fontSizeSM } };
  return (
    <section className="ea-panel ea-chart">
      <div className="ea-row"><strong>{report.trendTitle}</strong><span>Average {format(average)}</span></div>
      {!recorded ? <Nothing /> : <>
        <Legend items={[
          { name: 'Current period', color: accents.main },
          ...(top ? [{ name: 'Peak ' + dayjs(series[peakIndex].date).format('DD MMM'), color: accents.peak }] : []),
          ...(prior ? [{ name: 'Previous period', color: t.colorTextSecondary, line: true }] : []),
          { name: 'Average', color: t.colorTextTertiary, line: true },
        ]} />
        <ResponsiveContainer width="100%" height={272}>
          <ComposedChart data={series} margin={{ top: 46, right: 16, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id={id + 'area'} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={accents.main} stopOpacity={0.5} />
                <stop offset="55%" stopColor={accents.main} stopOpacity={0.2} />
                <stop offset="100%" stopColor={accents.calm} stopOpacity={0.05} />
              </linearGradient>
              <linearGradient id={id + 'day'} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={accents.main} stopOpacity={0.42} />
                <stop offset="100%" stopColor={accents.main} stopOpacity={0.12} />
              </linearGradient>
              <linearGradient id={id + 'peak'} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={accents.peak} />
                <stop offset="100%" stopColor={accents.alert} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={t.colorBorderSecondary} />
            <XAxis dataKey="date" tickFormatter={v => dayjs(v).format('DD MMM')} minTickGap={24} tickMargin={8} {...axis} />
            <YAxis width={54} tickFormatter={v => Number(v).toLocaleString('en-US', { notation: 'compact' })} {...axis} />
            <Tooltip contentStyle={tooltipStyle(t)} cursor={{ fill: t.colorFillTertiary, stroke: 'none' }}
              formatter={v => format(Number(v))}
              labelFormatter={(_, payload) => {
                const p = payload?.[0]?.payload;
                return p ? dateLabel(p.date) + (prior ? ' vs ' + dateLabel(p.earlier) : '') : '';
              }} />
            {/* Columns sit under the curve (areas use layer 100). The area carries the tooltip, so they stay silent. */}
            {series.length <= MAX_COLUMN_DAYS && <Bar dataKey="current" zIndex={50} tooltipType="none" maxBarSize={30}
              radius={[8, 8, 0, 0]}>
              {series.map(p => <Cell key={p.date} fill={'url(#' + id + (top && p.current === top ? 'peak' : 'day') + ')'} />)}
            </Bar>}
            <Area type="monotone" dataKey="current" name="Current period" stroke={accents.main} strokeWidth={3}
              strokeLinecap="round" fill={'url(#' + id + 'area)'} fillOpacity={1} dot={node}
              activeDot={{ r: 6, fill: accents.main, stroke: t.colorBgContainer, strokeWidth: 2 }} />
            {prior && <Area type="monotone" dataKey="previous" name="Previous period" stroke={t.colorTextSecondary}
              strokeDasharray="6 4" strokeWidth={2} dot={series.length === 1} fill="none" />}
            <ReferenceLine y={average} stroke={t.colorTextTertiary} strokeWidth={1.5} strokeDasharray="6 4" />
          </ComposedChart>
        </ResponsiveContainer>
      </>}
    </section>
  );
}

function Capsules({ report }: { report: Report }) {
  const { token: t } = theme.useToken();
  const accents = chartAccents(t);
  const { bars, unit } = report;
  const top = bars.reduce((max, p) => Math.max(max, p.value), 0);
  const average = sum(bars, p => p.value) / (bars.length || 1);
  const tone = (value: number) => value === top ? accents.peak : value >= average ? accents.main : accents.calm;
  const shown = new Set(bars.map(p => tone(p.value)));
  return (
    <section className="ea-panel ea-chart">
      <div className="ea-row"><strong>{report.barsTitle}</strong><span>{unit}</span></div>
      {!top ? <Nothing /> : <>
        <Legend items={[
          { name: 'Highest', color: accents.peak }, { name: 'Above average', color: accents.main },
          { name: 'Below average', color: accents.calm },
        ].filter(item => shown.has(item.color))} />
        <div className="ea-capsules" role="list" tabIndex={0} aria-label={report.barsTitle + ', ' + unit}>
          {bars.map(p => (
            <Hint key={p.name} title={p.name + ': ' + display(p.value) + ' ' + unit}>
              <div className="ea-capsule" role="listitem">
                <b>{display(p.value)}</b>
                <div className="ea-track">
                  <div style={{ height: p.value / top * 100 + '%',
                    background: 'linear-gradient(180deg, ' + tone(p.value) + ', ' + fade(tone(p.value), 68) + ')' }} />
                </div>
                <span>{p.name}</span>
              </div>
            </Hint>
          ))}
        </div>
      </>}
    </section>
  );
}

const shareViews = ['Donut', 'Bar'] as const;

function Shares({ report }: { report: Report }) {
  const { token: t } = theme.useToken();
  const [view, setView] = useState<(typeof shareViews)[number]>('Donut');
  const accents = chartAccents(t);
  const colors = [accents.main, accents.peak, accents.calm, accents.alert];
  const grouped: Point[] = report.donut.length <= 4 ? report.donut
    : [...report.donut.slice(0, 3), point('Other departments', sum(report.donut.slice(3), p => p.value))];
  const total = sum(grouped, p => p.value);
  // Colors are set before empty parts are dropped, so a category keeps its color between filters.
  const slices = grouped.map((p, i) => ({ ...p, color: colors[i], percent: total ? p.value / total * 100 : 0 }))
    .filter(p => p.value > 0);
  const format = (value: number) => display(value) + ' ' + report.unit;
  const share = (percent: number) => formatNumber(percent, 1) + '%';
  const largest = slices.reduce<(typeof slices)[number] | undefined>((max, p) => !max || p.value > max.value ? p : max, undefined);
  return (
    <section className="ea-panel ea-chart">
      <div className="ea-row">
        <strong>{report.donutTitle}</strong>
        <div className="ea-modes" role="group" aria-label={report.donutTitle + ' chart type'}>
          {shareViews.map(option => <button key={option} type="button" aria-pressed={view === option}
            onClick={() => setView(option)}>{option}</button>)}
        </div>
      </div>
      {!largest ? <Nothing /> : view === 'Donut' ? <>
        <div className="ea-donut">
          <div className="ea-center"><b>{share(largest.percent)}</b><span title={largest.name}>{largest.name}</span></div>
          <ResponsiveContainer width="100%" height={204}>
            <PieChart>
              <Pie data={slices} dataKey="value" nameKey="name" innerRadius={66} outerRadius={98} startAngle={90} endAngle={-270}
                paddingAngle={slices.length > 1 ? 2 : 0} cornerRadius={slices.length > 1 ? 6 : 0} stroke="none">
                {slices.map(p => <Cell key={p.name} fill={p.color} />)}
              </Pie>
              <Tooltip contentStyle={tooltipStyle(t)} itemStyle={{ color: t.colorText }} formatter={v => format(Number(v))} />
            </PieChart>
          </ResponsiveContainer>
        </div>
        <div>
          {slices.map(p => <div className="ea-row" key={p.name}>
            <span><i style={{ background: p.color }} />{p.name}</span><b>{share(p.percent)}</b>
          </div>)}
        </div>
      </> : <>
        <div className="ea-segments">
          {slices.map(p => (
            <Hint key={p.name} title={p.name + ': ' + format(p.value) + ' (' + share(p.percent) + ')'}>
              <div style={{ flexGrow: p.percent, background: p.color, color: accentInk(p.color) }}>
                {p.percent >= 20 && share(p.percent)}
              </div>
            </Hint>
          ))}
        </div>
        <div className="ea-tiles">
          {slices.map(p => <div key={p.name}>
            <span><i style={{ background: p.color }} />{p.name}</span>
            <b>{share(p.percent)}</b>
            <span>{format(p.value)}</span>
          </div>)}
        </div>
      </>}
    </section>
  );
}

export const chartStyles = (t: GlobalToken) => `
  .ea-sheet .ea-chart {display:flex;flex-direction:column;gap:${t.marginSM}px}
  .ea-sheet .ea-chart>.ant-empty {margin:auto}
  .ea-sheet .ea-legend {display:flex;flex-wrap:wrap;gap:4px 16px;color:${t.colorTextSecondary};font-size:${t.fontSizeSM}px}
  .ea-sheet :is(.ea-legend,.ea-tiles) i {display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:8px}
  .ea-sheet .ea-legend i.ea-dash {width:16px;height:0;border-radius:0;border-top:2px dashed;vertical-align:middle}
  .ea-sheet .ea-capsules {display:flex;flex:1;gap:${t.marginXS}px;overflow-x:auto;padding-bottom:${t.paddingXS}px}
  .ea-sheet .ea-capsules:focus-visible {outline:2px solid ${t.colorPrimary};outline-offset:4px;border-radius:${t.borderRadius}px}
  .ea-sheet .ea-capsule {flex:1 0 72px;min-width:min-content;display:flex;flex-direction:column;align-items:center;gap:${t.marginXS}px;text-align:center}
  .ea-sheet .ea-capsule b {font-size:${t.fontSize}px;font-weight:700;white-space:nowrap}
  .ea-sheet .ea-capsule>span {display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;min-height:${t.fontSizeSM * 2.6}px;
    line-height:1.3;overflow-wrap:anywhere;color:${t.colorTextSecondary};font-size:${t.fontSizeSM}px}
  .ea-sheet .ea-track {position:relative;flex:1;width:32px;min-height:176px;border-radius:16px;overflow:hidden;background:${t.colorFillTertiary}}
  .ea-sheet .ea-capsule:hover .ea-track {background:${t.colorFill}}
  .ea-sheet .ea-track>div {position:absolute;inset:auto 0 0;min-height:4px;border-radius:16px}
  .ea-sheet .ea-modes {display:inline-flex;gap:4px;padding:4px;border-radius:24px;background:${t.colorFillAlter};border:1px solid ${t.colorBorder}}
  .ea-sheet .ea-modes button {min-height:30px;padding:4px 12px;border:1px solid ${t.colorBorder};border-radius:24px;background:${t.colorBgContainer};
    color:${t.colorText};font:inherit;font-size:${t.fontSizeSM}px;font-weight:600;cursor:pointer}
  .ea-sheet .ea-modes button[aria-pressed=true] {background:${t.colorPrimary};border-color:${t.colorPrimary};color:${t.colorTextLightSolid};
    font-weight:700;box-shadow:${t.boxShadowSecondary}}
  .ea-sheet .ea-modes button[aria-pressed=false]:hover {background:${t.colorPrimaryBg};border-color:${t.colorPrimaryHover};color:${t.colorPrimaryText}}
  .ea-sheet .ea-modes button:focus-visible {outline:2px solid ${t.colorPrimary};outline-offset:2px}
  .ea-sheet .ea-donut {position:relative}
  .ea-sheet .ea-center {position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
  .ea-sheet .ea-center b {font-size:${t.fontSizeHeading3}px;line-height:1.2;font-weight:700}
  .ea-sheet .ea-center span {max-width:104px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;
    line-height:1.3;color:${t.colorTextSecondary};font-size:${t.fontSizeSM}px}
  .ea-sheet .ea-segments {display:flex;gap:3px;height:36px}
  .ea-sheet .ea-segments>div {flex:1 1 0;min-width:4px;display:flex;align-items:center;justify-content:center;border-radius:4px;
    font-size:${t.fontSizeSM}px;font-weight:700}
  .ea-sheet .ea-segments>div:first-child {border-start-start-radius:18px;border-end-start-radius:18px}
  .ea-sheet .ea-segments>div:last-child {border-start-end-radius:18px;border-end-end-radius:18px}
  .ea-sheet .ea-tiles {display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:${t.marginSM}px}
  .ea-sheet .ea-tiles>div {padding:${t.paddingSM}px;border-radius:${t.borderRadiusLG}px;background:${t.colorFillAlter};overflow-wrap:anywhere}
  .ea-sheet .ea-tiles b {display:block;font-size:${t.fontSizeHeading4}px;font-weight:700}
  .ea-sheet .ea-tiles span {color:${t.colorTextSecondary};font-size:${t.fontSizeSM}px}
  @media (prefers-reduced-motion:no-preference) {
    .ea-sheet .ea-segments {animation:ea-unroll .45s ease-out}
    .ea-sheet .ea-track>div {transition:height .45s ease-out}
  }
  @keyframes ea-unroll {from {clip-path:inset(0 100% 0 0)} to {clip-path:inset(0)}}
`;

interface Props { report: Report; prior?: Report; dates: string[]; days: number }

/** Memoized so typing in the filter bar neither redraws the charts nor replays their entrance. */
export default memo(function AnalyticsCharts(props: Props) {
  return (
    <Row gutter={[24, 24]}>
      <Col xs={24} xl={10}><Trend {...props} /></Col>
      <Col xs={24} md={12} xl={7}><Capsules report={props.report} /></Col>
      <Col xs={24} md={12} xl={7}><Shares report={props.report} /></Col>
    </Row>
  );
});
