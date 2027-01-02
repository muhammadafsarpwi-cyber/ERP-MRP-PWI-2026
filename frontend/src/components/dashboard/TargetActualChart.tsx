import { industrial, industrialSeries } from '../../theme/DashboardTheme';
import React, { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { theme } from 'antd';
import dayjs from 'dayjs';
import { getFiscalQuarterInfoFromParts } from '../../utils/fiscalYear';
import { accentInk } from '../../theme/colorUtils';
import type { ProductionTrendDay } from '../../services/dashboardService';
import { stageRank } from '../dashboard2027/dashboard2027Data';
import { fmtInt, fmtPct, toneClass } from './dashboardHomeUi';
import { combine, combineProduction, dual, variance, type ProductionPairs, PRODUCTION_UNITS, percentOf, type ProductionUnit } from './productionUnits';

/** One department's output on one day, in one unit. */
interface DepartmentOutput {
  paired?: ProductionPairs;
  departmentId: string;
  name: string;
  code?: string | null;
  unit: ProductionUnit;
  target: number;
  actual: number;
  entries: number;
}

type TrendDay = Pick<ProductionTrendDay, 'date' | 'entryCount' | 'byUom'> & { paired?: ProductionPairs; byDepartment?: DepartmentOutput[] };

export interface TrendDepartment { id: string; name: string; code?: string | null }
export interface TrendSegment { paired?: ProductionPairs; id: string; name: string; target: number; actual: number }
export interface TrendPoint { paired?: ProductionPairs; date: string; dateCount?: number; dailyAverage?: number | null; target: number; actual: number; entries: number; segments: TrendSegment[] }

export type TrendGrouping = 'day' | 'month' | 'quarter';
export type TrendMode = 'blocks' | 'bar' | 'trend';

export const blockMotion = `
  @media (prefers-reduced-motion: no-preference) {
    @keyframes dashboard-block-rise {
      from { opacity: 0; transform: translateY(3px) scaleY(0.4); }
      to { opacity: 1; transform: none; }
    }
    .dashboard-block {
      transform-box: fill-box;
      transform-origin: center bottom;
      animation: dashboard-block-rise 300ms cubic-bezier(0.16, 1, 0.3, 1) backwards;
    }
  }
`;

/** Keep the top edge exact and split the boundary block at the actual value. */
export function BlockColumn({ x, bottom, width, actual, target = 0, color, index }: {
  x: number; bottom: number; width: number; actual: number; target?: number; color: string; index: number;
}) {
  const id = useId().replace(/:/g, '');
  const height = Math.max(actual, target);
  if (!(height > 0 && width > 0)) return null;
  const gap = 2;
  const count = Math.max(1, Math.round((height + gap) / 10));
  const size = (height + gap) / count - gap;
  const muted = `color-mix(in srgb, ${color} 19%, transparent)`;
  const split = actual > 0 && actual < height;
  const fill = split ? `url(#${id})` : actual > 0 ? color : muted;
  return (
    <g fill={fill}>
      {split && <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={x} x2={x} y1={bottom} y2={bottom - height}>
          <stop offset={actual / height} stopColor={color} />
          <stop offset={actual / height} stopColor={muted} />
        </linearGradient>
      </defs>}
      {Array.from({ length: count }, (_, row) => (
        <rect key={row} className="dashboard-block" rx={2} x={x} width={width}
          y={bottom - size - row * (size + gap)} height={size}
          style={{ animationDelay: Math.min(index * 22, 220) + row * 32 + 'ms' }} />
      ))}
    </g>
  );
}

const fiscalQuarter = (date: string) => {
  const [year, month] = date.split('-');
  return getFiscalQuarterInfoFromParts(Number(year), Number(month));
};

const bucketTick = (start: string, grouping: TrendGrouping): string =>
  grouping === 'quarter' ? fiscalQuarter(start).quarterLabel : dayjs(start).format(grouping === 'month' ? 'MMM YYYY' : 'D MMM');

export const bucketName = (start: string, grouping: TrendGrouping): string =>
  grouping === 'quarter' ? fiscalQuarter(start).fullLabel : dayjs(start).format(grouping === 'month' ? 'MMM YYYY' : 'ddd, D MMM YYYY');

/** Only aggregate unit-specific quantities. The legacy top-level totals can mix units. */
export const groupTrend = (trend: TrendDay[], grouping: TrendGrouping): TrendDay[] => {
  if (grouping === 'day') return trend;
  const buckets = new Map<string, {
    paired?: ProductionPairs;
    entryCount: number;
    byUom: NonNullable<TrendDay['byUom']>;
    departments: Map<string, DepartmentOutput>;
  }>();
  for (const day of trend) {
    const start = grouping === 'month' ? day.date.slice(0, 7) + '-01' : fiscalQuarter(day.date).startDate;
    let bucket = buckets.get(start);
    if (!bucket) {
      bucket = { entryCount: 0, byUom: {}, departments: new Map() };
      buckets.set(start, bucket);
    }
    bucket.entryCount += Number(day.entryCount) || 0;
    bucket.paired = combineProduction([bucket.paired, day.paired]);
    for (const unit of PRODUCTION_UNITS) {
      const output = day.byUom?.[unit];
      if (!output) continue;
      const total = bucket.byUom[unit] ?? { target: 0, actual: 0 };
      total.target += Number(output.target) || 0;
      total.actual += Number(output.actual) || 0;
      bucket.byUom[unit] = total;
    }
    for (const output of day.byDepartment ?? []) {
      const key = output.departmentId + '|' + output.unit;
      const row = bucket.departments.get(key) ?? { ...output, paired: undefined, target: 0, actual: 0, entries: 0 };
      row.paired = combineProduction([row.paired, output.paired]);
      row.target += Number(output.target) || 0;
      row.actual += Number(output.actual) || 0;
      row.entries += Number(output.entries) || 0;
      bucket.departments.set(key, row);
    }
  }
  return Array.from(buckets, ([date, { paired, entryCount, byUom, departments }]) => ({
    date, paired, entryCount, byUom, byDepartment: Array.from(departments.values()),
  })).sort((a, b) => a.date.localeCompare(b.date));
};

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
        paired: d.paired,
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
        paired: combineProduction(rows.map(o => o.paired)),
        id: dept.id,
        name: dept.name,
        target: rows.reduce((sum, o) => sum + (Number(o.target) || 0), 0),
        actual: rows.reduce((sum, o) => sum + (Number(o.actual) || 0), 0),
      };
    });
    return {
      paired: combineProduction(segments.map(s => s.paired)),
      date: d.date,
      target: segments.reduce((sum, x) => sum + x.target, 0),
      actual: segments.reduce((sum, x) => sum + x.actual, 0),
      entries,
      segments,
    };
  });
};

/**
 * Average output of the days (or months, quarters) that have output, so days off do not pull it down.
 * Null when there is nothing to average.
 */
export const averageOutput = (points: TrendPoint[]): number | null => {
  const worked = points.filter((p) => p.actual > 0);
  return worked.length > 0 ? worked.reduce((sum, p) => sum + p.actual, 0) / worked.length : null;
};

/** What the chart and its legend share: departments, the hidden ones and the highlighted one. */
export const useTrendView = (
  trend: TrendDay[], unit?: ProductionUnit, only?: TrendDepartment | null, mode: TrendMode = 'bar',
) => {
  const [hidden, setHidden] = useState<string[]>([]);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const departments = useMemo(() => trendDepartments(trend, unit, only), [trend, unit, only]);
  const visible = useMemo(() => {
    // All chart modes compare the same visible departments.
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
  const active = mode === 'bar' && visible.some((d) => d.id === highlighted) ? highlighted : null;
  return { mode, departments, visible, points, toggle, highlighted: active, setHighlighted };
};
export type TrendView = ReturnType<typeof useTrendView>;

/** Both production lines use the same five stages of the ramp, even when filtered. */
const useDepartmentColor = (): ((name: string) => string) => {
  const { token } = theme.useToken();
  return useMemo(() => {
    const colors = token.colorPrimary.toLowerCase() === industrial.colorPrimary ? industrialSeries : [
      `color-mix(in srgb, ${token.colorPrimary} 65%, ${token.colorText})`,
      token.colorPrimary,
      ...[80, 60, 40].map(weight =>
        `color-mix(in srgb, ${token.colorPrimary} ${weight}%, ${token.colorBgContainer})`),
    ];
    return (name: string) => {
      const rank = stageRank(name);
      return rank < colors.length * 2 ? colors[rank % colors.length] : token.colorTextTertiary;
    };
  }, [token]);
};

const useTrendColors = () => {
  const { token } = theme.useToken();
  return {
    target: `color-mix(in srgb, ${token.geekblue6} 70%, ${token.blue6})`,
    actual: `color-mix(in srgb, ${token.green6} 60%, ${token.cyan6})`,
  };
};

/** Slopes of a smooth curve through evenly spaced points that never rises or dips beyond the values it joins. */
const curveTangents = (h: number, ys: number[]): number[] => {
  const slopes = ys.slice(1).map((v, i) => (v - ys[i]) / h);
  return ys.map((_, i) => {
    if (i === 0) return slopes[0] ?? 0;
    if (i === ys.length - 1) return slopes[i - 1];
    const [before, after] = [slopes[i - 1], slopes[i]];
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
};

const smoothPath = (xs: number[], ys: number[]): string => {
  if (xs.length < 2) return '';
  const h = xs[1] - xs[0];
  const tangents = curveTangents(h, ys);
  return xs.slice(1).reduce((path, x, i) => (
    `${path}C${xs[i] + h / 3} ${ys[i] + (tangents[i] * h) / 3} ${x - h / 3} ${ys[i + 1] - (tangents[i + 1] * h) / 3} ${x} ${ys[i + 1]}`
  ), `M${xs[0]} ${ys[0]}`);
};

/** Height of that same curve `offset` pixels to the side of point `i`, up to one step away. */
const curveBeside = (h: number, ys: number[], tangents: number[], i: number, offset: number): number => {
  const from = offset < 0 ? i - 1 : i;
  if (from < 0 || from + 1 >= ys.length) return ys[i];
  const t = offset < 0 ? 1 + offset / h : offset / h;
  const [t2, t3] = [t * t, t * t * t];
  return (2 * t3 - 3 * t2 + 1) * ys[from] + (t3 - 2 * t2 + t) * h * tangents[from]
    + (3 * t2 - 2 * t3) * ys[from + 1] + (t3 - t2) * h * tangents[from + 1];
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

const roundedTop = (x: number, y: number, w: number, bottom: number, radius = 8): string => {
  const r = Math.max(0, Math.min(radius, w / 2, bottom - y));
  return `M${x} ${bottom}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${bottom}Z`;
};

/** Smallest margins. Longer axis and average labels widen the sides. */
const PAD = { left: 56, right: 80, bottom: 32 };
const PILL_HEIGHT = 20;
const PEAK_SPACE = 24;
/** Widest likely size of a bold 11px label, so space is reserved before it is drawn. */
const labelWidth = (text: string): number =>
  Array.from(text).reduce((sum, ch) => sum + (/[., ]/.test(ch) ? 4 : /[%K]/.test(ch) ? 10 : 7.5), 0);
const MIN_STEP: Record<TrendGrouping, number> = { day: 44, month: 68, quarter: 104 };

const quantityFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const compactQuantity = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const weekdayDescription = (p: TrendPoint, unit: ProductionUnit) => !p.dateCount
  ? `${p.date}, no recorded dates`
  : `${p.date}, ${p.dateCount} recorded date${p.dateCount === 1 ? '' : 's'}, actual ${dual(p.actual, unit, p.paired?.actual)}, target ${dual(p.target, unit, p.paired?.target)}, achievement ${p.target > 0 ? fmtPct(percentOf(p.actual, p.target)) : 'unavailable'}`;

const chartMotion = `
  @media (prefers-reduced-motion: no-preference) {
    .dh-chart .production-column {
      transition: transform 650ms cubic-bezier(0.22, 1.16, 0.36, 1), opacity 320ms ease-out;
    }
    .dh-chart .production-wave {
      transition: opacity 420ms ease-out, transform 650ms cubic-bezier(0.22, 1.16, 0.36, 1);
    }
    .dh-chart .production-target { transition: stroke 420ms ease, stroke-width 420ms ease; }
  }
`;

/** Actual output by department or as a trend, with target and average reference lines. */
const TargetActualChart: React.FC<{
  view: TrendView;
  unit: ProductionUnit;
  height: number;
  label: string;
  grouping?: TrendGrouping;
  selectedDate?: string | null;
  onSelectDate?: (date: string) => void;
  onSelectWeekday?: (weekday: string) => void;
  departmentColumns?: boolean;
}> = ({ view, unit, height, label, grouping = 'day', selectedDate, onSelectDate, onSelectWeekday, departmentColumns }) => {
  const { token } = theme.useToken();
  const colorOf = useDepartmentColor();
  const { actual: lineColor, target: targetColor } = useTrendColors();
  const { mode, points, highlighted } = view;
  const blocks = mode === 'blocks';
  const boxRef = useRef<HTMLDivElement>(null);
  const seriesRef = useRef<SVGGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [boxWidth, setBoxWidth] = useState(720);
  const [hovered, setHovered] = useState<number | null>(null);
  const id = useId().replace(/:/g, '');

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

  const max = niceMax(Math.max(0, ...points.map((p) => Math.max(p.target, p.actual))));
  const average = averageOutput(points);
  const averageText = average === null ? '' : `Average ${axisLabel(average, average < 100000 ? 1 : 0)}`;
  const padLeft = Math.max(PAD.left, 16 + labelWidth(axisLabel(max)));
  const padRight = onSelectWeekday ? 6 : Math.max(PAD.right, 12 + labelWidth(averageText));
  const shares = points.map(p => {
    if (p.target > 0 && (p.actual > 0 || onSelectWeekday)) return Math.round(percentOf(p.actual, p.target)) + '%';
    return onSelectWeekday ? '—' : '';
  });
  const pillWidths = shares.map((share) => Math.max(36, Math.ceil(labelWidth(share)) + 10));
  const minStep = Math.max(MIN_STEP[grouping], ...pillWidths.map((w) => w + 6));
  // The weekday chart always has seven equally spaced columns.
  const width = onSelectWeekday ? boxWidth : Math.max(boxWidth, padLeft + padRight + points.length * minStep);
  const step = Math.max(1, width - padLeft - padRight) / Math.max(1, points.length);
  // Keep the same vertical scale in both modes so columns collapse onto their dots.
  const labelGap = departmentColumns ? 6 : 13;
  const highest = Math.max(0, ...points.map((p) => p.actual));
  // One period alone is not a peak.
  const peak = points.filter((p) => p.actual > 0).length > 1 ? points.findIndex((p) => p.actual === highest) : -1;
  const badgeSpace = peak === -1 ? 0 : PEAK_SPACE;
  const top = labelGap + PILL_HEIGHT + 6 + badgeSpace;

  const chartHeight = height + badgeSpace;
  const bottom = chartHeight - PAD.bottom - (onSelectWeekday ? 34 : 0);
  const plotH = bottom - top;
  const previousHeights = useRef<number[]>([]);
  const previousGrouping = useRef(grouping);
  // Only data changes replay entry. Bar and Trend share the same points and baseline.
  useLayoutEffect(() => {
    setHovered(null);
    const series = seriesRef.current;
    if (blocks || !points.length || !token.motion || !series?.animate
      || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    if (departmentColumns) {
      // Match slots by their relative position when switching between seven weekdays and daily dates.
      const before = previousHeights.current;
      const heights = points.map(p => p.actual > 0 ? Math.max(2, plotH * p.actual / max) : 0);
      const animations = Array.from(series.querySelectorAll<SVGGElement>('[data-column]'), column => {
        const i = Number(column.dataset.column);
        const prior = before[Math.floor((i + 0.5) * before.length / heights.length)] ?? 0;
        const animation = column.animate([
          { transform: `scaleY(${prior / heights[i]})` },
          { transform: 'scaleY(1)' },
        ], { duration: 650, easing: 'ease-out' });
        return { animation, prior, i };
      });
      return () => {
        // Preserve the displayed heights if another tab interrupts the easing.
        for (const { animation, prior, i } of animations) {
          const progress = animation.effect?.getComputedTiming().progress ?? 1;
          heights[i] = prior + (heights[i] - prior) * progress;
          animation.cancel();
        }
        previousHeights.current = heights;
      };
    }
    const regrouping = previousGrouping.current !== grouping;
    previousGrouping.current = grouping;
    const entry = series.animate([
      { transform: 'scaleY(0)', clipPath: 'inset(0 100% 0 0)' },
      { transform: 'scaleY(1)', clipPath: 'inset(0 0% 0 0)' },
    ], regrouping
      ? { duration: 650, easing: 'ease-out' }
      : { duration: 1800, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    return () => entry.cancel();
  }, [points, unit, grouping, departmentColumns, token.motion, plotH, max, blocks]);
  const plotRight = width - padRight;
  const barW = departmentColumns ? Math.min(72, step * 0.76) : Math.min(grouping === 'day' ? 42 : 72, step * 0.68);
  const y = (v: number) => bottom - (Math.max(0, v) / max) * plotH;
  const cx = (i: number) => padLeft + step * i + step / 2;
  // Month and fiscal quarter columns already reserve space for their full labels.
  const labelEvery = onSelectWeekday ? 1 : grouping === 'day' ? Math.max(1, Math.ceil(56 / step)) : 1;
  // Only a day can be picked: a month or quarter is not a date for the filters.
  const pick = onSelectWeekday ?? (grouping === 'day' ? onSelectDate : undefined);
  const chosen = !onSelectWeekday && grouping === 'day' ? points.findIndex((p) => p.date === selectedDate) : -1;
  const active = hovered !== null ? points[hovered] : undefined;
  const trend = mode === 'trend';
  const waveStyle: React.CSSProperties = {
    opacity: trend ? 1 : 0,
    transformOrigin: `0 ${bottom}px`,
    transform: trend ? 'scaleY(1)' : 'scaleY(0.92)',
  };
  const tipAnchor = active && hovered !== null ? cx(hovered) : null;

  // Position against the visible scroll window, including single-period views.
  useLayoutEffect(() => {
    const box = boxRef.current;
    const tip = tipRef.current;
    if (!box || !tip || tipAnchor === null) return;
    const position = () => {
      const left = box.scrollLeft + 4;
      const right = box.scrollLeft + box.clientWidth - tip.offsetWidth - 4;
      const gap = barW / 2 + 8;
      const preferred = tipAnchor + gap <= right ? tipAnchor + gap : tipAnchor - gap - tip.offsetWidth;
      tip.style.left = `${Math.max(left, Math.min(preferred, right))}px`;
    };
    position();
    box.addEventListener('scroll', position);
    return () => box.removeEventListener('scroll', position);
  }, [tipAnchor, barW, boxWidth, active, unit, grouping]);

  const xs = points.map((_, i) => cx(i));
  const actualYs = points.map((p) => y(p.actual));
  const curve = points.length === 1 ? `M${xs[0] - barW} ${actualYs[0]}h${barW * 2}` : smoothPath(xs, actualYs);
  const area = (path: string) => `${path}V${bottom}H${points.length === 1 ? xs[0] - barW : xs[0]}Z`;
  const tangents = curveTangents(step, actualYs);
  const targetYs = points.map((p) => y(p.target));
  const targetTangents = curveTangents(step, targetYs);
  // Break the reference line at missing weekdays instead of plotting fictitious zero targets.
  const targetPath = onSelectWeekday ? points.map((p, i) => {
    if (!p.dateCount) return '';
    const start = points[i - 1]?.dateCount ? 'L' : `M${xs[i] - barW / 2} ${targetYs[i]}L`;
    const end = points[i + 1]?.dateCount ? '' : `H${xs[i] + barW / 2}`;
    return `${start}${xs[i]} ${targetYs[i]}${end}`;
  }).join('') : points.length === 1
    ? `M${cx(0) - barW} ${targetYs[0]}h${barW * 2}`
    : smoothPath(xs, targetYs);

  // Each curve is monotone between samples. Check both edges of the pill and its centre.
  const labelTop = (i: number) => {
    const half = pillWidths[i] / 2 + 2;
    const span = (ys: number[], slopes: number[]) => [
      curveBeside(step, ys, slopes, i, -half), ys[i], curveBeside(step, ys, slopes, i, half),
    ];
    const actualTop = mode === 'trend' ? Math.min(...span(actualYs, tangents)) : Math.min(actualYs[i], bottom - 2);
    let foot = actualTop - labelGap;
    const height = (shares[i] ? PILL_HEIGHT : 0) + (i === peak ? PEAK_SPACE : 0);
    const target = span(targetYs, targetTangents);
    // Clear the lower reference first so moving up cannot introduce another overlap.
    const references = [[Math.min(...target), Math.max(...target)]];
    if (average !== null) references.push([y(average), y(average)]);
    for (const [upper, lower] of references.sort((a, b) => b[0] - a[0])) {
      if (upper < foot + 3 && lower > foot - height - 3) foot = upper - 3;
    }
    return foot - height;
  };

  const bar = (p: TrendPoint, i: number) => {
    const x = cx(i) - barW / 2;
    const shape = roundedTop(x, Math.min(actualYs[i], bottom - 2), barW, bottom, departmentColumns ? 6 : 8);
    const dimmed = hovered !== null && hovered !== i;
    const className = `dh-chart__bar${dimmed ? ' dh-chart__bar--dimmed' : ''}`;
    // Reveal the original department stack on hover or legend focus without remounting the animated column.
    const showTotal = departmentColumns && (!p.segments.length || (hovered !== i && !highlighted));
    if (!departmentColumns && p.segments.length === 0) {
      return <path key={p.date} d={shape} fill={token.colorPrimary} className={className} />;
    }
    const filled = p.segments.filter((s) => s.actual > 0);
    let base = 0;
    // The cap is cut from the whole stack, so it stays round however thin the top department is.
    return (
      <g key={p.date} className={className} clipPath={`url(#${id}cap${i})`}>
        <clipPath id={`${id}cap${i}`}><path d={shape} /></clipPath>
        {showTotal ? <path d={shape} fill={`url(#${id}column)`} /> : filled.map((s, n) => {
          const from = y(base);
          base += s.actual;
          const to = n === filled.length - 1 ? Math.min(y(base), bottom - 2) : y(base);
          // Take a single pixel from the upper segment only, preserving thin slices.
          const gap = n > 0 && from - to >= 2 ? 1 : 0;
          return (
            <rect
              key={s.id}
              x={x}
              y={to}
              width={barW}
              height={Math.max(0, from - to - gap)}
              fill={colorOf(s.name)}
              opacity={highlighted && highlighted !== s.id ? 0.25 : 1}
            />
          );
        })}
      </g>
    );
  };

  const node = (p: TrendPoint, i: number) => {
    const at = { cx: cx(i), cy: actualYs[i] };
    if (i === peak) {
      return (
        <g key={p.date}>
          <circle {...at} r={24} fill={`url(#${id}glow)`} />
          <circle {...at} r={11} fill={token.colorWarning} fillOpacity={0.3} />
          <circle {...at} r={6} fill={token.colorWarning} stroke={token.colorBgContainer} strokeWidth={2} />
        </g>
      );
    }
    const near = i === hovered;
    return (
      <g key={p.date}>
        {(near || step >= 24) && <circle {...at} r={near ? 10 : 7} fill={lineColor} fillOpacity={0.22} />}
        <circle
          {...at}
          r={near ? 5 : step < 24 ? 3 : 4}
          fill={near ? lineColor : token.colorBgContainer}
          stroke={near ? token.colorBgContainer : lineColor}
          strokeWidth={2}
        />
      </g>
    );
  };

  const periodLabel = (p: TrendPoint, i: number) => {
    if (!shares[i] && i !== peak) return null;
    const w = onSelectWeekday ? Math.max(1, Math.min(pillWidths[i], step - 2)) : pillWidths[i];
    const topY = onSelectWeekday ? 4 : labelTop(i);
    const pillY = topY + (i === peak ? PEAK_SPACE : 0);
    return (
      <g key={p.date} textAnchor="middle">
        {i === peak && (
          <text x={xs[i]} y={topY + 15} className="dh-chart__peak" fill={token.colorPrimaryText}>Peak</text>
        )}
        {shares[i] && (
          <>
            <rect x={xs[i] - w / 2} y={pillY} width={w} height={PILL_HEIGHT} rx={PILL_HEIGHT / 2} className="dh-chart__pill" />
            <text x={xs[i]} y={pillY + 14} className="dh-chart__share">{shares[i]}</text>
          </>
        )}
      </g>
    );
  };

  return (
    <div className={departmentColumns ? 'dh-chart production-department-columns' : 'dh-chart'} onMouseLeave={() => setHovered(null)}>
      {token.motion && <style>{chartMotion}{blocks && blockMotion}</style>}
      <div ref={boxRef} className="dh-chart__scroll">
        <div className="dh-chart__plot" style={{ width }}>
          <svg width={width} height={chartHeight} role={onSelectWeekday ? 'group' : 'img'} aria-label={label}>
            <defs>
              {departmentColumns && (
                <linearGradient id={`${id}column`} x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor={`color-mix(in srgb, ${token.purple5} 85%, ${token.geekblue5})`} />
                  <stop offset="100%" stopColor={`color-mix(in srgb, ${token.geekblue6} 75%, ${token.purple6})`} />
                </linearGradient>
              )}
              {!departmentColumns && [targetColor, lineColor].map((color, i) => (
                <linearGradient key={color} id={`${id}area${i}`} x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor={color} stopOpacity={0.28} />
                  <stop offset="60%" stopColor={color} stopOpacity={0.1} />
                  <stop offset="100%" stopColor={color} stopOpacity={0} />
                </linearGradient>
              ))}
              <radialGradient id={`${id}glow`}>
                <stop offset="0%" stopColor={token.colorWarning} stopOpacity={0.7} />
                <stop offset="55%" stopColor={token.colorError} stopOpacity={0.3} />
                <stop offset="100%" stopColor={token.colorError} stopOpacity={0} />
              </radialGradient>
            </defs>
            {[0, 1, 2, 3, 4].map((i) => {
              const value = (max / 4) * i;
              return (
                <g key={i}>
                  <line x1={padLeft} x2={plotRight} y1={y(value)} y2={y(value)} stroke={token.colorBorderSecondary}
                    strokeDasharray={departmentColumns ? '4 5' : undefined} />
                  <text x={padLeft - 12} y={y(value) + 4} textAnchor="end" className="dh-chart__tick">
                    {departmentColumns && max < 10000 ? quantityFormat.format(value) : axisLabel(value)}
                  </text>
                </g>
              );
            })}
            <g ref={seriesRef} style={departmentColumns ? undefined : { transformOrigin: `0 ${bottom}px`, transformBox: 'view-box' }}>
              {!departmentColumns && curve && (
                <g className="production-wave" style={waveStyle} pointerEvents="none">
                  <path d={area(targetPath)} fill={`url(#${id}area0)`} />
                  <path d={area(curve)} fill={`url(#${id}area1)`} />
                </g>
              )}
              {blocks ? points.map((p, i) => (
                <g key={p.date} className={hovered !== null && hovered !== i ? 'dh-chart__bar dh-chart__bar--dimmed' : 'dh-chart__bar'}>
                  <BlockColumn key={p.actual + '/' + p.target} index={i} x={cx(i) - barW / 2}
                    bottom={bottom} width={barW} actual={bottom - actualYs[i]} target={bottom - targetYs[i]}
                    color={token.colorPrimary} />
                </g>
              )) : points.map((p, i) => p.actual > 0 ? (
                <g key={p.date} data-column={i} className={departmentColumns ? undefined : 'production-column'}
                  style={departmentColumns ? { transformOrigin: `0 ${bottom}px` } : {
                    transformOrigin: `${cx(i)}px ${actualYs[i]}px`,
                    transform: trend ? 'scale(0.12, 0.04)' : 'scale(1)',
                    opacity: trend ? 0 : 1,
                  }}>
                  {bar(p, i)}
                </g>
              ) : onSelectWeekday && (
                <line key={p.date} className="dh-chart__bar" x1={cx(i) - barW / 2} x2={cx(i) + barW / 2}
                  y1={bottom} y2={bottom} stroke={token.colorTextTertiary} strokeDasharray={p.dateCount ? undefined : '2 3'} />
              ))}
              {!blocks && <path
                className="production-target"
                d={targetPath}
                fill="none"
                stroke={mode === 'trend' ? targetColor : token.colorTextSecondary}
                strokeOpacity={mode === 'trend' ? 1 : 0.65}
                strokeWidth={mode === 'trend' ? 3 : 1.5}
                strokeLinecap={mode === 'trend' ? 'round' : undefined}
                strokeLinejoin="round"
              />}
              {!departmentColumns && (
                <g className="production-wave" style={waveStyle}>
                  <path
                    d={curve}
                    fill="none"
                    stroke={lineColor}
                    strokeWidth={3.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {points.map(node)}
                </g>
              )}
            </g>
            {average !== null && (
              <>
                <line x1={padLeft} x2={plotRight} y1={y(average)} y2={y(average)} stroke={token.colorTextSecondary} strokeOpacity={0.7} strokeWidth={1.5} strokeDasharray="6 4" />
                <text x={onSelectWeekday ? plotRight : plotRight + 8} textAnchor={onSelectWeekday ? 'end' : 'start'}
                  y={y(average) + 4} className="dh-chart__average">{averageText}</text>
              </>
            )}
            {active && hovered !== null && active.dateCount !== 0 && (
              <g pointerEvents="none" transform={`translate(${cx(hovered)}, 0)`}>
                <line y1={top} y2={bottom} stroke={token.colorPrimary} strokeWidth={1.5}
                  strokeDasharray="4 3" strokeOpacity={0.85} />
                {[targetYs[hovered], actualYs[hovered]].map((cy, i) => {
                  const color = i ? lineColor : targetColor;
                  return (
                    <circle key={i} cy={cy} r={5} fill={color} stroke={token.colorBgContainer} strokeWidth={2}
                      style={{ filter: `drop-shadow(0 0 4px ${color})` }} />
                  );
                })}
              </g>
            )}
            {points.map(periodLabel)}
            {points.map((p, i) => {
              const selected = i === chosen;
              if (!selected && i % labelEvery !== 0) return null;
              // Leave room around the selected day's label.
              if (!selected && chosen !== -1 && Math.abs(chosen - i) < labelEvery) return null;
              return (
                <text
                  key={p.date}
                  x={cx(i)}
                  y={chartHeight - 8}
                  textAnchor="middle"
                  className={`dh-chart__tick${selected ? ' dh-chart__tick--selected' : ''}`}
                >
                  {onSelectWeekday ? (
                    <>
                      <tspan x={cx(i)} dy={-36}>{p.date.slice(0, 3)}</tspan>
                      <tspan x={cx(i)} dy={18} className="dh-chart__share">
                        {!p.dateCount ? '—' : labelWidth(quantityFormat.format(p.actual)) < step - 4
                          ? quantityFormat.format(p.actual) : compactQuantity.format(p.actual)}
                      </tspan>
                      <tspan x={cx(i)} dy={18}>{p.dateCount}{step >= 46 ? (p.dateCount === 1 ? ' date' : ' dates') : ''}</tspan>
                    </>
                  ) : bucketTick(p.date, grouping)}
                </text>
              );
            })}
            {points.map((p, i) => (
              <rect
                key={p.date}
                x={cx(i) - step / 2}
                y={0}
                width={step}
                height={chartHeight}
                fill="transparent"
                style={{ cursor: pick ? 'pointer' : 'default' }}
                {...(onSelectWeekday ? {
                  role: 'button',
                  tabIndex: 0,
                  'aria-label': weekdayDescription(p, unit) + '. Show daily breakdown',
                  onFocus: () => setHovered(i),
                  onBlur: () => setHovered(null),
                  onKeyDown: (event: React.KeyboardEvent<SVGRectElement>) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelectWeekday(p.date);
                    }
                  },
                } : {})}
                onMouseEnter={() => setHovered(i)}
                onClick={() => pick?.(p.date)}
              />
            ))}
          </svg>
          {active && hovered !== null && (
            <div ref={tipRef} className="dh-chart__tip" style={{
              maxWidth: boxWidth - 8, minWidth: Math.min(176, boxWidth - 8), pointerEvents: 'none',
              whiteSpace: 'normal', fontVariantNumeric: 'tabular-nums',
              borderRadius: token.borderRadiusLG, boxShadow: token.boxShadowSecondary,
              borderColor: `color-mix(in srgb, ${token.colorPrimary} 28%, ${token.colorBorderSecondary})`,
            }}>
              <b style={{
                borderRadius: 999, padding: '4px 10px', color: token.colorText,
                background: `color-mix(in srgb, ${token.colorPrimary} 12%, ${token.colorBgElevated})`,
              }}>
                {onSelectWeekday ? active.date : bucketName(active.date, grouping)}
                {hovered === peak && <em style={{ background: token.colorWarning, color: accentInk(token.colorWarning) }}>Peak</em>}
              </b>
              {active.segments.length > 1 && (
                <div className="dh-chart__depts" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                  <span>Department</span><span>Actual</span><span>% of target</span>
                  {active.segments.map((s) => (
                    <React.Fragment key={s.id}>
                      <span className="dh-chart__dept"><i className="dh-legend__bar" style={{ background: colorOf(s.name) }} />{s.name}</span>
                      <strong>{dual(s.actual, unit, s.paired?.actual)}</strong>
                      <strong className={toneClass(percentOf(s.actual, s.target), s.target > 0)}>
                        {s.target > 0 ? fmtPct(percentOf(s.actual, s.target)) : '—'}
                      </strong>
                    </React.Fragment>
                  ))}
                </div>
              )}
              {active.dateCount === 0 ? <span>No recorded dates</span> : <>
                <span>Actual <strong>{dual(active.actual, unit, active.paired?.actual)}</strong></span>
                <span>Target <strong>{dual(active.target, unit, active.paired?.target)}</strong></span>
                <span>Variance <strong>{variance(active.actual, active.target, unit, active.paired)}</strong></span>
                <span>
                  Achievement
                  <strong className={toneClass(percentOf(active.actual, active.target), active.target > 0)}>
                    {active.target > 0 ? fmtPct(percentOf(active.actual, active.target)) : '—'}
                  </strong>
                </span>
                {active.dailyAverage != null && <>
                  <span>Recorded dates <strong>{active.dateCount}</strong></span>
                  <span>Average per recorded day <strong>{dual(active.dailyAverage, unit, combine([active.paired?.actual], active.dateCount))}</strong></span>
                </>}
                <span>Entries <strong>{fmtInt(active.entries)}</strong></span>
              </>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/** Departments as show and hide buttons, then the two lines. Pointing at a department highlights it. */
export const TrendLegend: React.FC<{ view: TrendView; grouping?: TrendGrouping | 'weekday' }> = ({ view, grouping = 'day' }) => {
  const colorOf = useDepartmentColor();
  const { mode, visible, toggle, setHighlighted } = view;
  const { actual: lineColor, target: targetColor } = useTrendColors();
  const { token } = theme.useToken();
  const departments = view.departments;
  return (
    <span className="dh-legend">
      {mode === 'trend' && (
        <span><i className="dh-legend__line dh-legend__line--actual" style={{ borderColor: lineColor }} />Actual Output</span>
      )}
      {mode === 'blocks' && <span><i className="dh-legend__bar" style={{ background: token.colorPrimary }} />Actual</span>}
      {mode === 'bar' && departments.length === 0 && <span><i className="dh-legend__bar" />Actual</span>}
      {mode === 'bar' && departments.length === 1 && (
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
      {mode === 'blocks' ? <span><i className="dh-legend__bar"
        style={{ background: `color-mix(in srgb, ${token.colorPrimary} 19%, transparent)` }} />Target</span> :
      <span><i className="dh-legend__line dh-legend__line--target"
        style={mode === 'trend' ? { borderColor: targetColor, borderTopWidth: 3, opacity: 1 } : undefined} />Target</span>}
      <span title={`Average of the ${grouping}s with output`}><i className="dh-legend__line dh-legend__line--dashed" />Average</span>
    </span>
  );
};

export default TargetActualChart;
