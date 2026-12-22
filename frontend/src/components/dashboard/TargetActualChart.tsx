import React, { useLayoutEffect, useRef, useState } from 'react';
import { theme } from 'antd';
import dayjs from 'dayjs';
import type { ProductionTrendDay } from '../../services/dashboardService';
import { fmtInt, fmtPct, toneClass } from './dashboardHomeUi';
import { PRODUCTION_UNITS, percentOf, type ProductionUnit } from './productionUnits';

export interface TrendPoint { date: string; target: number; actual: number; entries: number }

/** Units with recorded output, the one used on most days first. */
export const trendUnits = (trend: ProductionTrendDay[]): ProductionUnit[] =>
  PRODUCTION_UNITS
    .map((unit) => ({
      unit,
      days: trend.filter((d) => (d.byUom?.[unit]?.actual ?? 0) > 0 || (d.byUom?.[unit]?.target ?? 0) > 0).length,
    }))
    .filter((u) => u.days > 0)
    .sort((a, b) => b.days - a.days)
    .map((u) => u.unit);

/** One unit's series. Without a unit split there is nothing safe to plot. */
export const trendPoints = (trend: ProductionTrendDay[], unit?: ProductionUnit): TrendPoint[] =>
  unit
    ? trend.map((d) => ({
        date: d.date,
        target: Number(d.byUom?.[unit]?.target) || 0,
        actual: Number(d.byUom?.[unit]?.actual) || 0,
        entries: d.entryCount || 0,
      }))
    : [];

/** Round axis maximum, so the grid lines land on readable numbers. */
const niceMax = (value: number): number => {
  if (value <= 0) return 4;
  const step = 10 ** Math.floor(Math.log10(value / 4));
  const unit = [1, 2, 2.5, 5, 10].map((m) => m * step).find((s) => s * 4 >= value) ?? 10 * step;
  return unit * 4;
};

/** Thousands as K. No "M" for millions: next to metres it would be ambiguous. */
const axisLabel = (v: number): string =>
  v >= 1000 ? `${(v / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}K` : v.toLocaleString('en-US', { maximumFractionDigits: 1 });

const roundedTop = (x: number, y: number, w: number, bottom: number): string => {
  const r = Math.min(4, w / 2, bottom - y);
  return `M${x} ${bottom}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${bottom}Z`;
};

const PAD = { left: 56, right: 8, top: 12, bottom: 32 };

/** Daily target against actual: actual as accent bars, target as a neutral line. */
const TargetActualChart: React.FC<{
  points: TrendPoint[];
  unit: ProductionUnit;
  height: number;
  label: string;
  selectedDate?: string | null;
  onSelectDate?: (date: string) => void;
}> = ({ points, unit, height, label, selectedDate, onSelectDate }) => {
  const { token } = theme.useToken();
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hovered, setHovered] = useState<number | null>(null);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return undefined;
    const measure = () => { if (box.clientWidth > 0) setWidth(box.clientWidth); };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const max = niceMax(Math.max(0, ...points.map((p) => Math.max(p.target, p.actual))));
  const bottom = height - PAD.bottom;
  const plotH = bottom - PAD.top;
  const step = Math.max(1, (width - PAD.left - PAD.right) / Math.max(1, points.length));
  const barW = Math.min(28, Math.max(3, step * 0.6));
  const y = (v: number) => bottom - (Math.max(0, v) / max) * plotH;
  const cx = (i: number) => PAD.left + step * i + step / 2;
  // A date label needs about 56px.
  const labelEvery = Math.max(1, Math.ceil(56 / step));
  const active = hovered !== null ? points[hovered] : undefined;

  return (
    <div ref={boxRef} className="dh-chart" onMouseLeave={() => setHovered(null)}>
      <svg width={width} height={height} role="img" aria-label={label}>
        {[0, 1, 2, 3, 4].map((i) => {
          const value = (max / 4) * i;
          return (
            <g key={i}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(value)} y2={y(value)} stroke={token.colorBorderSecondary} />
              <text x={PAD.left - 12} y={y(value) + 4} textAnchor="end" className="dh-chart__tick">{axisLabel(value)}</text>
            </g>
          );
        })}
        {hovered !== null && (
          <rect x={cx(hovered) - step / 2} y={PAD.top} width={step} height={plotH} fill={token.colorFillSecondary} />
        )}
        {points.map((p, i) => p.actual > 0 && (
          <path key={p.date} d={roundedTop(cx(i) - barW / 2, Math.min(y(p.actual), bottom - 2), barW, bottom)} fill={token.colorPrimary} fillOpacity={1} />
        ))}
        <path
          d={points.map((p, i) => `${i ? 'L' : 'M'}${cx(i)} ${y(p.target)}`).join('')}
          fill="none"
          stroke={token.colorTextSecondary}
          strokeWidth={1.5}
          strokeLinejoin="round"
          pointerEvents="none"
        />
        {points.map((p, i) => {
          const selected = p.date === selectedDate;
          if (!selected && i % labelEvery !== 0) return null;
          // Leave room around the selected day's label.
          const chosen = points.findIndex((o) => o.date === selectedDate);
          if (!selected && chosen !== -1 && Math.abs(chosen - i) < labelEvery) return null;
          return (
            <text
              key={p.date}
              x={cx(i)}
              y={height - 8}
              textAnchor={i === points.length - 1 && points.length > 1 ? 'end' : 'middle'}
              dx={i === points.length - 1 && points.length > 1 ? step / 2 : 0}
              className={`dh-chart__tick${selected ? ' dh-chart__tick--selected' : ''}`}
            >
              {dayjs(p.date).format('D MMM')}
            </text>
          );
        })}
        {points.map((p, i) => (
          <rect
            key={p.date}
            x={cx(i) - step / 2}
            y={PAD.top}
            width={step}
            height={height - PAD.top}
            fill="transparent"
            style={{ cursor: onSelectDate ? 'pointer' : 'default' }}
            onMouseEnter={() => setHovered(i)}
            onClick={() => onSelectDate?.(p.date)}
          />
        ))}
      </svg>
      {active && hovered !== null && (
        <div
          className="dh-chart__tip"
          style={cx(hovered) > width / 2 ? { right: width - cx(hovered) + step / 2 + 8 } : { left: cx(hovered) + step / 2 + 8 }}
        >
          <b>{dayjs(active.date).format('ddd, D MMM YYYY')}</b>
          <span>Actual <strong>{fmtInt(active.actual)} {unit}</strong></span>
          <span>Target <strong>{fmtInt(active.target)} {unit}</strong></span>
          <span>
            Achievement
            <strong className={toneClass(percentOf(active.actual, active.target), active.target > 0)}>
              {active.target > 0 ? fmtPct(percentOf(active.actual, active.target)) : '—'}
            </strong>
          </span>
          <span>Entries <strong>{fmtInt(active.entries)}</strong></span>
        </div>
      )}
    </div>
  );
};

export const TrendLegend: React.FC = () => (
  <span className="dh-legend">
    <span><i className="dh-legend__bar" />Actual</span>
    <span><i className="dh-legend__line" />Target</span>
  </span>
);

export default TargetActualChart;
