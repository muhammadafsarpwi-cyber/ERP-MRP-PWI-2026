import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { theme } from 'antd';
import dayjs from 'dayjs';
import type { ProductionTrendDay } from '../../services/dashboardService';
import { stageRank } from '../dashboard2027/dashboard2027Data';
import { fmtInt, fmtPct, toneClass } from './dashboardHomeUi';
import { PRODUCTION_UNITS, percentOf, type ProductionUnit } from './productionUnits';

/** One department's output on one day, in one unit. */
interface DepartmentOutput {
  departmentId: string;
  name: string;
  code?: string | null;
  unit: ProductionUnit;
  target: number;
  actual: number;
  entries: number;
}

type TrendDay = ProductionTrendDay & { byDepartment?: DepartmentOutput[] };

export interface TrendDepartment { id: string; name: string; code?: string | null }
export interface TrendSegment { id: string; name: string; target: number; actual: number }
export interface TrendPoint { date: string; target: number; actual: number; entries: number; segments: TrendSegment[] }

const sameText = (a?: string | null, b?: string | null): boolean =>
  Boolean(a && b) && a!.trim().toUpperCase() === b!.trim().toUpperCase();

/** Matches by id first, then by name or code in any letter case. */
export const isSameDepartment = (a: TrendDepartment, b: TrendDepartment): boolean =>
  a.id === b.id || sameText(a.name, b.name) || sameText(a.code, b.code) || sameText(a.code, b.id) || sameText(a.id, b.code);

const outputs = (day: TrendDay, only?: TrendDepartment | null): DepartmentOutput[] =>
  (day.byDepartment ?? []).filter((d) => !only || isSameDepartment({ id: d.departmentId, name: d.name, code: d.code }, only));

const hasOutput = (v?: { target: number; actual: number }): boolean => (v?.actual ?? 0) > 0 || (v?.target ?? 0) > 0;

/** Units with recorded output, the one used on most days first. */
export const trendUnits = (trend: TrendDay[], only?: TrendDepartment | null): ProductionUnit[] =>
  PRODUCTION_UNITS
    .map((unit) => ({
      unit,
      days: trend.filter((d) => (only
        ? outputs(d, only).some((o) => o.unit === unit && hasOutput(o))
        : hasOutput(d.byUom?.[unit]))).length,
    }))
    .filter((u) => u.days > 0)
    .sort((a, b) => b.days - a.days)
    .map((u) => u.unit);

/** Departments with output in this unit, in floor order. */
export const trendDepartments = (trend: TrendDay[], unit?: ProductionUnit, only?: TrendDepartment | null): TrendDepartment[] => {
  const found = new Map<string, TrendDepartment>();
  trend.forEach((d) => outputs(d, only).forEach((o) => {
    if (o.unit === unit && hasOutput(o)) found.set(o.departmentId, { id: o.departmentId, name: o.name, code: o.code });
  }));
  return Array.from(found.values()).sort((a, b) => stageRank(a.name) - stageRank(b.name) || a.name.localeCompare(b.name));
};

/** One unit's series for the given departments. An older response without a department split shows the day totals. */
export const trendPoints = (trend: TrendDay[], unit?: ProductionUnit, departments?: TrendDepartment[]): TrendPoint[] => {
  if (!unit) return [];
  return trend.map((d) => {
    if (!departments || departments.length === 0) {
      return {
        date: d.date,
        target: Number(d.byUom?.[unit]?.target) || 0,
        actual: Number(d.byUom?.[unit]?.actual) || 0,
        entries: d.entryCount || 0,
        segments: [],
      };
    }
    let entries = 0;
    const segments = departments.map((dept) => {
      const rows = (d.byDepartment ?? []).filter((o) => o.unit === unit && o.departmentId === dept.id);
      entries += rows.reduce((sum, o) => sum + (Number(o.entries) || 0), 0);
      return {
        id: dept.id,
        name: dept.name,
        target: rows.reduce((sum, o) => sum + (Number(o.target) || 0), 0),
        actual: rows.reduce((sum, o) => sum + (Number(o.actual) || 0), 0),
      };
    });
    return {
      date: d.date,
      target: segments.reduce((sum, x) => sum + x.target, 0),
      actual: segments.reduce((sum, x) => sum + x.actual, 0),
      entries,
      segments,
    };
  });
};

/**
 * Average output of the days that have output, so days off do not pull it down.
 * Null when there is nothing to average.
 */
export const averageOutput = (points: TrendPoint[]): number | null => {
  const worked = points.filter((p) => p.actual > 0);
  return worked.length > 0 ? worked.reduce((sum, p) => sum + p.actual, 0) / worked.length : null;
};

/** What the chart and its legend share: departments, the hidden ones and the highlighted one. */
export const useTrendView = (trend: ProductionTrendDay[], unit?: ProductionUnit, only?: TrendDepartment | null) => {
  const [hidden, setHidden] = useState<string[]>([]);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const departments = useMemo(() => trendDepartments(trend, unit, only), [trend, unit, only]);
  const visible = useMemo(() => {
    const shown = departments.filter((d) => !hidden.includes(d.id));
    // Hiding the last one, or picking a hidden department's own pill, shows everything again.
    return shown.length > 0 ? shown : departments;
  }, [departments, hidden]);
  const points = useMemo(() => trendPoints(trend, unit, visible), [trend, unit, visible]);
  const toggle = useCallback((id: string) => {
    setHidden((prev) => {
      const next = prev.includes(id) ? prev.filter((h) => h !== id) : [...prev, id];
      return departments.every((d) => next.includes(d.id)) ? [] : next;
    });
  }, [departments]);
  // A legend button can disappear while focused, so a highlight counts only while its department is shown.
  const active = visible.some((d) => d.id === highlighted) ? highlighted : null;
  return { departments, visible, points, toggle, highlighted: active, setHighlighted };
};
export type TrendView = ReturnType<typeof useTrendView>;

/**
 * Each stage keeps one colour everywhere, in floor order. Neighbours in the
 * stack stay distinct for colour-blind readers in light and dark. The two lines
 * share the five colours: they use different units, so never share a chart.
 */
const useDepartmentColor = (): ((name: string) => string) => {
  const { token } = theme.useToken();
  return useCallback((name: string) => {
    const colors = [token['blue-6'], token['magenta-6'], token['orange-6'], token['cyan-6'], token['green-5']];
    const rank = stageRank(name);
    return rank < colors.length * 2 ? colors[rank % colors.length] : token.colorTextTertiary;
  }, [token]);
};

/** Round axis maximum, so the grid lines land on readable numbers. */
const niceMax = (value: number): number => {
  if (value <= 0) return 4;
  const step = 10 ** Math.floor(Math.log10(value / 4));
  const unit = [1, 1.5, 2, 2.5, 3, 4, 5, 10].map((m) => m * step).find((s) => s * 4 >= value) ?? 10 * step;
  return unit * 4;
};

/** Thousands as K. No "M" for millions: next to metres it would be ambiguous. */
const axisLabel = (v: number, digits = 1): string =>
  v >= 1000
    ? `${(v / 1000).toLocaleString('en-US', { maximumFractionDigits: digits })}K`
    : v.toLocaleString('en-US', { maximumFractionDigits: digits });

const roundedTop = (x: number, y: number, w: number, bottom: number): string => {
  const r = Math.max(0, Math.min(4, w / 2, bottom - y));
  return `M${x} ${bottom}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${bottom}Z`;
};

const PAD = { left: 56, right: 80, bottom: 32 };
/** Space between a bar and its label, between quantity and share, and above the label. */
const LABEL_GAP = { bar: 8, share: 5, edge: 6 };
/** Two flat lines of 11px text. */
const FLAT_LABEL_HEIGHT = 26;
/** Widest likely size of a bold 11px label, so space is reserved before it is drawn. */
const labelWidth = (text: string): number =>
  Array.from(text).reduce((sum, ch) => sum + (/[.,]/.test(ch) ? 4 : /[%K]/.test(ch) ? 10 : 7.5), 0);
/** Narrowest day column that keeps upright labels apart. Longer periods scroll. */
const MIN_STEP = 14;

/** Daily target against actual: actual as bars stacked by department, target as a line, average as a dashed line. */
const TargetActualChart: React.FC<{
  view: TrendView;
  unit: ProductionUnit;
  height: number;
  label: string;
  selectedDate?: string | null;
  onSelectDate?: (date: string) => void;
}> = ({ view, unit, height, label, selectedDate, onSelectDate }) => {
  const { token } = theme.useToken();
  const colorOf = useDepartmentColor();
  const { points, highlighted } = view;
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxWidth, setBoxWidth] = useState(720);
  const [hovered, setHovered] = useState<number | null>(null);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return undefined;
    const measure = () => { if (box.clientWidth > 0) setBoxWidth(box.clientWidth); };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const width = Math.max(boxWidth, PAD.left + PAD.right + points.length * MIN_STEP);
  const step = Math.max(1, (width - PAD.left - PAD.right) / Math.max(1, points.length));
  const shareOf = (p: TrendPoint) => (p.target > 0 ? `${Math.round(percentOf(p.actual, p.target))}%` : '');
  const labelled = points.filter((p) => p.actual > 0);
  const widest = (texts: string[]) => Math.max(0, ...texts.map(labelWidth));
  const shareWidth = widest(labelled.map(shareOf));
  // The fullest figure that fits its day column lies flat. When none fits, the full one stands upright.
  const formats = [fmtInt, (v: number) => axisLabel(v), (v: number) => axisLabel(v, v < 100000 ? 1 : 0)];
  const fitting = formats.find((f) => Math.max(shareWidth, widest(labelled.map((p) => f(p.actual)))) + 4 <= step);
  const flat = fitting !== undefined;
  const quantity = fitting ?? fmtInt;
  const labelHeight = flat ? FLAT_LABEL_HEIGHT : widest(labelled.map((p) => quantity(p.actual))) + LABEL_GAP.share + shareWidth;
  // Headroom comes from the longest label, so even a bar at the axis maximum keeps its label inside the chart.
  const top = Math.ceil(LABEL_GAP.bar + labelHeight + LABEL_GAP.edge);

  const max = niceMax(Math.max(0, ...points.map((p) => Math.max(p.target, p.actual))));
  const bottom = height - PAD.bottom;
  const plotH = bottom - top;
  const plotRight = width - PAD.right;
  const barW = Math.min(36, Math.max(3, step * 0.6));
  const y = (v: number) => bottom - (Math.max(0, v) / max) * plotH;
  const cx = (i: number) => PAD.left + step * i + step / 2;
  // A date label needs about 56px.
  const labelEvery = Math.max(1, Math.ceil(56 / step));
  const chosen = points.findIndex((p) => p.date === selectedDate);
  const active = hovered !== null ? points[hovered] : undefined;
  const average = averageOutput(points);

  const bar = (p: TrendPoint, i: number) => {
    const x = cx(i) - barW / 2;
    if (p.segments.length === 0) {
      return <path key={p.date} d={roundedTop(x, Math.min(y(p.actual), bottom - 2), barW, bottom)} fill={token.colorPrimary} />;
    }
    const filled = p.segments.filter((s) => s.actual > 0);
    let base = 0;
    return (
      <g key={p.date}>
        {filled.map((s, n) => {
          const from = y(base);
          base += s.actual;
          const to = y(base);
          // A 1px gap above and below keeps touching segments apart.
          const start = n > 0 && from - to > 3 ? from - 1 : from;
          const last = n === filled.length - 1;
          const end = !last && from - to > 3 ? to + 1 : to;
          const paint = { fill: colorOf(s.name), opacity: highlighted && highlighted !== s.id ? 0.25 : 1 };
          return last
            ? <path key={s.id} d={roundedTop(x, Math.min(end, start - 1), barW, start)} {...paint} />
            : <rect key={s.id} x={x} y={end} width={barW} height={Math.max(1, start - end)} {...paint} />;
        })}
      </g>
    );
  };

  return (
    <div className="dh-chart" onMouseLeave={() => setHovered(null)}>
      <div ref={boxRef} className="dh-chart__scroll">
        <div className="dh-chart__plot" style={{ width }}>
          <svg width={width} height={height} role="img" aria-label={label}>
            {[0, 1, 2, 3, 4].map((i) => {
              const value = (max / 4) * i;
              return (
                <g key={i}>
                  <line x1={PAD.left} x2={plotRight} y1={y(value)} y2={y(value)} stroke={token.colorBorderSecondary} />
                  <text x={PAD.left - 12} y={y(value) + 4} textAnchor="end" className="dh-chart__tick">{axisLabel(value)}</text>
                </g>
              );
            })}
            {hovered !== null && (
              <rect x={cx(hovered) - step / 2} y={top} width={step} height={plotH} fill={token.colorFillSecondary} />
            )}
            {points.map((p, i) => p.actual > 0 && bar(p, i))}
            <path
              d={points.map((p, i) => `${i ? 'L' : 'M'}${cx(i)} ${y(p.target)}`).join('')}
              fill="none"
              stroke={token.colorTextSecondary}
              strokeWidth={1.5}
              strokeLinejoin="round"
            />
            {average !== null && (
              <>
                <line x1={PAD.left} x2={plotRight} y1={y(average)} y2={y(average)} stroke={token.colorText} strokeWidth={1.5} strokeDasharray="6 4" />
                <text x={plotRight + 8} y={y(average) + 4} className="dh-chart__average">Avg: {axisLabel(average, average < 100000 ? 1 : 0)}</text>
              </>
            )}
            {points.map((p, i) => {
              if (p.actual <= 0) return null;
              const share = shareOf(p);
              const labelY = y(p.actual) - LABEL_GAP.bar;
              return flat ? (
                <text key={p.date} x={cx(i)} y={labelY} textAnchor="middle" className="dh-chart__value">
                  {share && <tspan x={cx(i)} className="dh-chart__share">{share}</tspan>}
                  <tspan x={cx(i)} dy={share ? -13 : 0}>{quantity(p.actual)}</tspan>
                </text>
              ) : (
                <text key={p.date} transform={`translate(${cx(i) + 4} ${labelY}) rotate(-90)`} className="dh-chart__value">
                  {quantity(p.actual)}
                  {share && <tspan dx={LABEL_GAP.share} className="dh-chart__share">{share}</tspan>}
                </text>
              );
            })}
            {points.map((p, i) => {
              const selected = i === chosen;
              if (!selected && i % labelEvery !== 0) return null;
              // Leave room around the selected day's label.
              if (!selected && chosen !== -1 && Math.abs(chosen - i) < labelEvery) return null;
              return (
                <text
                  key={p.date}
                  x={cx(i)}
                  y={height - 8}
                  textAnchor="middle"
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
                y={0}
                width={step}
                height={height}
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
              {active.segments.length > 1 && active.segments.map((s) => (
                <span key={s.id}>
                  <span className="dh-chart__dept"><i className="dh-legend__bar" style={{ background: colorOf(s.name) }} />{s.name}</span>
                  <strong>{fmtInt(s.actual)}{s.target > 0 && ` (${fmtPct(percentOf(s.actual, s.target))})`}</strong>
                </span>
              ))}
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
      </div>
    </div>
  );
};

/** Departments as show and hide buttons, then the two lines. Pointing at a department highlights it. */
export const TrendLegend: React.FC<{ view: TrendView }> = ({ view }) => {
  const colorOf = useDepartmentColor();
  const { departments, visible, toggle, setHighlighted } = view;
  return (
    <span className="dh-legend">
      {departments.length === 0 && <span><i className="dh-legend__bar" />Actual</span>}
      {departments.length === 1 && (
        <span><i className="dh-legend__bar" style={{ background: colorOf(departments[0].name) }} />{departments[0].name}</span>
      )}
      {departments.length > 1 && departments.map((d) => {
        const shown = visible.some((v) => v.id === d.id);
        return (
          <button
            key={d.id}
            type="button"
            className="dh-legend__toggle"
            aria-pressed={shown}
            title={shown ? `Hide ${d.name}` : `Show ${d.name}`}
            onClick={() => { setHighlighted(null); toggle(d.id); }}
            onMouseEnter={() => setHighlighted(shown ? d.id : null)}
            onMouseLeave={() => setHighlighted(null)}
            onFocus={() => setHighlighted(shown ? d.id : null)}
            onBlur={() => setHighlighted(null)}
          >
            <i className="dh-legend__bar" style={{ background: colorOf(d.name) }} />{d.name}
          </button>
        );
      })}
      <span><i className="dh-legend__line" />Target</span>
      <span title="Average of the days with output"><i className="dh-legend__line dh-legend__line--dashed" />Average</span>
    </span>
  );
};

export default TargetActualChart;
