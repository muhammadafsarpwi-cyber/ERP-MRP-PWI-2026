import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { Spin, theme } from 'antd';
import { RiseOutlined, TrophyOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { ProductionTrendDay, DashboardFilters } from '../../services/dashboardService';
import dashboardService from '../../services/dashboardService';
import { floorWiseDepartmentRank } from './dashboardShared';

interface DepartmentTrendChartProps {
  trend: ProductionTrendDay[];
  departments?: Array<{ id?: string; name?: string; departmentName?: string; fullName?: string; departmentId?: string }>;
  loading?: boolean;
  selectedDate?: string | null;
  onSelectDate?: (date: string) => void;
  filters?: DashboardFilters;
}

interface ChartPoint {
  date: string;
  dayShort: string;
  dayNum: string;
  dateLabel: string;
  dayLong: string;
  target: number;
  actual: number;
  ach: number;
  entryCount: number;
  isSelected: boolean;
}

const formatCompactAxis = (val: number): string => {
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(val / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}K`;
  return String(Math.round(val));
};

/** Smooth Catmull-Rom-style cubic bezier path through points. */
function buildSmoothPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

/** Rounded-top-only SVG rectangle path. */
function buildTopRoundedBarPath(x: number, y: number, w: number, h: number, r: number): string {
  if (h <= 0 || w <= 0) return '';
  const radius = Math.min(r, w / 2, h);
  const right = x + w;
  const bottom = y + h;
  return [
    `M ${x.toFixed(1)} ${bottom.toFixed(1)}`,
    `L ${x.toFixed(1)} ${(y + radius).toFixed(1)}`,
    `Q ${x.toFixed(1)} ${y.toFixed(1)}, ${(x + radius).toFixed(1)} ${y.toFixed(1)}`,
    `L ${(right - radius).toFixed(1)} ${y.toFixed(1)}`,
    `Q ${right.toFixed(1)} ${y.toFixed(1)}, ${right.toFixed(1)} ${(y + radius).toFixed(1)}`,
    `L ${right.toFixed(1)} ${bottom.toFixed(1)}`,
    'Z',
  ].join(' ');
}

export const DepartmentTrendChart: React.FC<DepartmentTrendChartProps> = ({
  trend = [],
  departments = [],
  loading = false,
  selectedDate,
  onSelectDate,
  filters,
}) => {
  const { token } = theme.useToken();

  // Selected department ID ('ALL' or department UUID)
  const [selectedDeptId, setSelectedDeptId] = useState<string>('ALL');
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  // Local cache of department trends: { [deptId]: ProductionTrendDay[] }
  const [deptTrendCache, setDeptTrendCache] = useState<Record<string, ProductionTrendDay[]>>({});
  const [deptLoading, setDeptLoading] = useState(false);

  // Canonical floor departments sorted in shop-floor sequence
  const floorDeptList = useMemo(() => {
    const list: Array<{ id: string; name: string; rank: number }> = [];
    const seen = new Set<string>();

    for (const d of departments) {
      const id = d.id || d.departmentId || '';
      const name = d.name || d.departmentName || d.fullName || '';
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);

      const rank = floorWiseDepartmentRank(name);
      list.push({ id, name, rank });
    }

    return list.sort((a, b) => {
      const rA = a.rank === -1 ? 999 : a.rank;
      const rB = b.rank === -1 ? 999 : b.rank;
      if (rA !== rB) return rA - rB;
      return a.name.localeCompare(b.name);
    });
  }, [departments]);

  const currentDept = useMemo(() => {
    if (selectedDeptId === 'ALL') return null;
    return floorDeptList.find((d) => d.id === selectedDeptId) || null;
  }, [selectedDeptId, floorDeptList]);

  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  const fetchDeptTrend = useCallback(async (deptId: string) => {
    if (deptId === 'ALL') return;
    setDeptLoading(true);
    try {
      const activeFilters = filtersRef.current;
      const res = await dashboardService.getProductionTrend(31, {
        ...activeFilters,
        departmentId: deptId,
      });
      if (res.success && res.data) {
        setDeptTrendCache((prev) => ({ ...prev, [deptId]: res.data }));
      }
    } catch (err) {
      console.error('Failed to fetch department trend:', err);
    } finally {
      setDeptLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedDeptId !== 'ALL' && !deptTrendCache[selectedDeptId]) {
      void fetchDeptTrend(selectedDeptId);
    }
  }, [selectedDeptId, deptTrendCache, fetchDeptTrend]);

  useEffect(() => {
    setDeptTrendCache({});
  }, [filters?.divisionId, filters?.dateFrom, filters?.dateTo, filters?.sectionId]);

  const activeTrendData: ProductionTrendDay[] = useMemo(() => {
    if (selectedDeptId === 'ALL') return trend;
    return deptTrendCache[selectedDeptId] || [];
  }, [selectedDeptId, trend, deptTrendCache]);

  const chartPoints = useMemo<ChartPoint[]>(() => {
    return activeTrendData.map((t) => {
      const dateObj = new Date(t.date.length === 10 ? `${t.date}T12:00:00` : t.date);
      const valid = !Number.isNaN(dateObj.getTime());
      const dayShort = valid ? dateObj.toLocaleDateString('en-US', { weekday: 'short' }) : '';
      const dayNum = valid ? String(dateObj.getDate()) : t.date.slice(8);
      const dateLabel = valid
        ? dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        : t.date.slice(5);
      const dayLong = valid
        ? dateObj.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
        : t.date;

      const target = Number(t.targetQuantity || 0);
      const actual = Number(t.actualQuantity || 0);
      const ach = target > 0 ? Number(((actual / target) * 100).toFixed(1)) : 0;

      return {
        date: t.date,
        dayShort,
        dayNum,
        dateLabel,
        dayLong,
        target,
        actual,
        ach,
        entryCount: t.entryCount || 0,
        isSelected: t.date === selectedDate,
      };
    });
  }, [activeTrendData, selectedDate]);

  const { totalActual, overallAch, topPoint, maxLeftVal, maxAchDomain } = useMemo(() => {
    const tActual = chartPoints.reduce((acc, p) => acc + p.actual, 0);
    const tTarget = chartPoints.reduce((acc, p) => acc + p.target, 0);
    const ach = tTarget > 0 ? Number(((tActual / tTarget) * 100).toFixed(1)) : 0;

    let peak: ChartPoint | null = null;
    let highest = 0;
    let maxAch = 100;
    for (const p of chartPoints) {
      if (p.actual > (peak?.actual || 0)) peak = p;
      if (p.actual > highest) highest = p.actual;
      if (p.target > highest) highest = p.target;
      if (p.ach > maxAch) maxAch = Math.ceil(p.ach / 10) * 10;
    }

    return {
      totalActual: tActual,
      overallAch: ach,
      topPoint: peak && peak.actual > 0 ? peak : null,
      maxLeftVal: highest > 0 ? highest * 1.12 : 100,
      maxAchDomain: Math.min(200, Math.max(100, maxAch)),
    };
  }, [chartPoints]);

  const achTone = useMemo(() => {
    if (overallAch >= 80) {
      return {
        color: token.colorSuccessText,
        bg: token.colorSuccessBg,
        border: token.colorSuccessBorder,
      };
    }
    if (overallAch >= 65) {
      return {
        color: token.colorWarningText,
        bg: token.colorWarningBg,
        border: token.colorWarningBorder,
      };
    }
    return {
      color: token.colorErrorText,
      bg: token.colorErrorBg,
      border: token.colorErrorBorder,
    };
  }, [overallAch, token]);

  // SVG coordinate system (scales smoothly via viewBox)
  const vbW = 700;
  const vbH = 225;
  const padL = 48;
  const padR = 44;
  const padT = 14;
  const padB = 30;
  const plotW = vbW - padL - padR;
  const plotH = vbH - padT - padB;

  const geometry = useMemo(() => {
    const n = chartPoints.length;
    if (n === 0) return null;
    const step = plotW / n;
    const barW = Math.min(26, Math.max(6, step * 0.54));

    const yLeft = (v: number) => padT + plotH - Math.min(1, Math.max(0, v / maxLeftVal)) * plotH;
    const yRight = (v: number) => padT + plotH - Math.min(1, Math.max(0, v / maxAchDomain)) * plotH;

    const slots = chartPoints.map((pt, idx) => {
      const cx = padL + step * idx + step / 2;
      const barY = yLeft(pt.actual);
      const barH = Math.max(pt.actual > 0 ? 3 : 0, padT + plotH - barY);
      const targetY = yLeft(pt.target);
      const achY = yRight(Math.min(maxAchDomain, pt.ach));
      return { pt, idx, cx, barX: cx - barW / 2, barY, barW, barH, targetY, achY };
    });

    const targetPath = slots
      .map((s, i) => `${i === 0 ? 'M' : 'L'} ${s.cx.toFixed(1)} ${s.targetY.toFixed(1)}`)
      .join(' ');
    const achPath = buildSmoothPath(slots.map((s) => ({ x: s.cx, y: s.achY })));

    const leftTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
      y: padT + plotH * (1 - frac),
      label: formatCompactAxis(maxLeftVal * frac),
    }));
    const rightTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
      y: padT + plotH * (1 - frac),
      label: `${Math.round(maxAchDomain * frac)}%`,
    }));

    const xLabelEvery = n > 18 ? 3 : n > 10 ? 2 : 1;

    return { slots, step, targetPath, achPath, leftTicks, rightTicks, xLabelEvery };
  }, [chartPoints, maxLeftVal, maxAchDomain, plotW, plotH]);

  const hoveredSlot = hoveredIndex !== null && geometry ? geometry.slots[hoveredIndex] : null;

  return (
    <div
      className="erp-dashboard-trend-card"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 14,
        padding: '16px 18px',
        boxShadow: token.boxShadowTertiary,
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 310,
        minWidth: 0,
        width: '100%',
        boxSizing: 'border-box',
      }}
    >
      {/* ━━━ HEADER: Title, Executive Summary Pills & Legend ━━━ */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 10 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 15, fontWeight: 700, color: token.colorText }}>
                Production Trend
              </span>
              <span style={{ fontSize: 11.5, color: token.colorTextTertiary }}>
                · {currentDept ? currentDept.name : 'All Departments'}
              </span>
            </div>

            {/* Compact Header Summary Pills */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  fontWeight: 700,
                  color: achTone.color,
                  background: achTone.bg,
                  border: `1px solid ${achTone.border}`,
                  padding: '2px 8px',
                  borderRadius: 6,
                }}
              >
                <ThunderboltOutlined style={{ fontSize: 10 }} />
                Avg Achievement: {overallAch}%
              </span>

              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  fontWeight: 600,
                  color: token.colorPrimaryText,
                  background: token.colorPrimaryBg,
                  border: `1px solid ${token.colorPrimaryBorder}`,
                  padding: '2px 8px',
                  borderRadius: 6,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                Total Actual: <strong>{totalActual.toLocaleString()}</strong>
              </span>

              {topPoint && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 11,
                    fontWeight: 600,
                    color: token.colorWarningText,
                    background: token.colorWarningBg,
                    border: `1px solid ${token.colorWarningBorder}`,
                    padding: '2px 8px',
                    borderRadius: 6,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <TrophyOutlined style={{ fontSize: 10 }} />
                  Peak: <strong>{topPoint.dateLabel}</strong> ({formatCompactAxis(topPoint.actual)})
                </span>
              )}
            </div>
          </div>

          {/* Inline Series Legend */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
              fontSize: 11,
              color: token.colorTextSecondary,
              padding: '3px 10px',
              borderRadius: 8,
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 3,
                  background: token.colorPrimary,
                  display: 'inline-block',
                }}
              />
              Actual
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 14,
                  height: 0,
                  borderTop: `2px dashed ${token.colorTextSecondary}`,
                  display: 'inline-block',
                }}
              />
              Target
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: token.colorWarning,
                  display: 'inline-block',
                }}
              />
              Achievement %
            </span>
          </div>
        </div>

        {/* ━━━ DEPARTMENT SWITCHER PILLS ━━━ */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            overflowX: 'auto',
            paddingBottom: 2,
            scrollbarWidth: 'none',
          }}
        >
          <button
            type="button"
            onClick={() => setSelectedDeptId('ALL')}
            style={{
              border: `1px solid ${selectedDeptId === 'ALL' ? token.colorPrimary : token.colorBorderSecondary}`,
              background: selectedDeptId === 'ALL' ? token.colorPrimary : token.colorBgContainer,
              color: selectedDeptId === 'ALL' ? token.colorTextLightSolid : token.colorTextSecondary,
              padding: '3px 10px',
              borderRadius: 6,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              transition: 'all 0.15s ease',
            }}
          >
            All Departments
          </button>

          {floorDeptList.map((d) => {
            const isSelected = selectedDeptId === d.id;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => setSelectedDeptId(d.id)}
                style={{
                  border: `1px solid ${isSelected ? token.colorPrimary : token.colorBorderSecondary}`,
                  background: isSelected ? token.colorPrimary : token.colorBgContainer,
                  color: isSelected ? token.colorTextLightSolid : token.colorTextSecondary,
                  padding: '3px 10px',
                  borderRadius: 6,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  transition: 'all 0.15s ease',
                }}
              >
                {d.name}
              </button>
            );
          })}
        </div>
      </div>

      {/* ━━━ DUAL-AXIS EXECUTIVE COMBO CHART BODY (Pure Native SVG) ━━━ */}
      {loading || deptLoading ? (
        <div style={{ flex: 1, minHeight: 205, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Spin size="small" />
        </div>
      ) : !geometry || chartPoints.length === 0 ? (
        <div
          style={{
            flex: 1,
            minHeight: 205,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            color: token.colorTextTertiary,
            fontSize: 12,
            gap: 6,
          }}
        >
          <RiseOutlined style={{ fontSize: 24, opacity: 0.5 }} />
          <span>No production entries found for this department</span>
        </div>
      ) : (
        <div
          style={{ position: 'relative', flex: 1, width: '100%', minHeight: 215 }}
          onMouseLeave={() => setHoveredIndex(null)}
        >
          <svg
            viewBox={`0 0 ${vbW} ${vbH}`}
            preserveAspectRatio="xMidYMid meet"
            style={{ width: '100%', height: 225, display: 'block', overflow: 'visible' }}
            role="img"
            aria-label="Production Trend Dual-Axis Chart"
          >
            {/* Horizontal grid lines + Left & Right Y-Axis ticks */}
            {geometry.leftTicks.map((t, i) => (
              <g key={`grid-${i}`}>
                <line
                  x1={padL}
                  x2={vbW - padR}
                  y1={t.y}
                  y2={t.y}
                  stroke={token.colorBorderSecondary}
                  strokeDasharray={i === 0 ? undefined : '3 3'}
                  strokeWidth={1}
                />
                <text
                  x={padL - 8}
                  y={t.y + 3.5}
                  textAnchor="end"
                  fontSize="10"
                  fill={token.colorTextSecondary}
                >
                  {t.label}
                </text>
              </g>
            ))}

            {geometry.rightTicks.map((t, i) => (
              <text
                key={`rtick-${i}`}
                x={vbW - padR + 8}
                y={t.y + 3.5}
                textAnchor="start"
                fontSize="10"
                fill={token.colorWarningText}
              >
                {t.label}
              </text>
            ))}

            {/* Hover column band */}
            {hoveredSlot && (
              <rect
                x={hoveredSlot.cx - geometry.step / 2}
                y={padT}
                width={geometry.step}
                height={plotH}
                fill={token.colorFillAlter}
                opacity={0.75}
                rx={4}
              />
            )}

            {/* Primary Rounded-Top Bars (Actual Production, Left Y-Axis) */}
            {geometry.slots.map((s) => {
              const isHovered = hoveredIndex === s.idx;
              const barColor = s.pt.isSelected ? token.colorSuccess : token.colorPrimary;
              return (
                <path
                  key={`bar-${s.pt.date}`}
                  d={buildTopRoundedBarPath(s.barX, s.barY, s.barW, s.barH, 5)}
                  fill={barColor}
                  fillOpacity={isHovered || s.pt.isSelected ? 1 : 0.82}
                  style={{ transition: 'fill-opacity 0.12s ease', cursor: onSelectDate ? 'pointer' : 'default' }}
                />
              );
            })}

            {/* Dashed Target Reference Line (Left Y-Axis) */}
            <path
              d={geometry.targetPath}
              fill="none"
              stroke={token.colorTextSecondary}
              strokeWidth={1.8}
              strokeDasharray="5 4"
              pointerEvents="none"
            />

            {/* Smooth Achievement % Line (Right Y-Axis) */}
            <path
              d={geometry.achPath}
              fill="none"
              stroke={token.colorWarning}
              strokeWidth={2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
              pointerEvents="none"
            />

            {/* Circular Data Point Markers on Achievement % Line */}
            {geometry.slots.map((s) => {
              const isHovered = hoveredIndex === s.idx;
              return (
                <circle
                  key={`dot-${s.pt.date}`}
                  cx={s.cx}
                  cy={s.achY}
                  r={isHovered ? 5.2 : 3.4}
                  fill={token.colorWarning}
                  stroke={token.colorBgContainer}
                  strokeWidth={isHovered ? 2 : 1.5}
                  pointerEvents="none"
                />
              );
            })}

            {/* X-Axis Labels */}
            {geometry.slots.map((s) => {
              const showLabel =
                s.idx % geometry.xLabelEvery === 0 || s.idx === geometry.slots.length - 1;
              if (!showLabel) return null;
              return (
                <text
                  key={`xlbl-${s.pt.date}`}
                  x={s.cx}
                  y={vbH - 8}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight={s.pt.isSelected ? 700 : 500}
                  fill={s.pt.isSelected ? token.colorPrimary : token.colorTextSecondary}
                >
                  {s.pt.dateLabel}
                </text>
              );
            })}

            {/* Full-height invisible hit targets for smooth hover & click */}
            {geometry.slots.map((s) => (
              <rect
                key={`hit-${s.pt.date}`}
                x={s.cx - geometry.step / 2}
                y={padT}
                width={geometry.step}
                height={plotH}
                fill="transparent"
                style={{ cursor: onSelectDate ? 'pointer' : 'default' }}
                onMouseEnter={() => setHoveredIndex(s.idx)}
                onClick={() => onSelectDate?.(s.pt.date)}
              />
            ))}
          </svg>

          {/* Rich Themed Hover Tooltip */}
          {hoveredSlot && (
            <div
              style={{
                position: 'absolute',
                top: 6,
                left:
                  hoveredSlot.cx / vbW > 0.65
                    ? `calc(${((hoveredSlot.cx / vbW) * 100).toFixed(1)}% - 196px)`
                    : `calc(${((hoveredSlot.cx / vbW) * 100).toFixed(1)}% + 12px)`,
                pointerEvents: 'none',
                zIndex: 10,
                background: token.colorBgElevated,
                border: `1px solid ${token.colorBorderSecondary}`,
                borderRadius: 10,
                padding: '9px 12px',
                boxShadow: token.boxShadowSecondary,
                minWidth: 178,
                color: token.colorText,
                fontSize: 12,
              }}
            >
              <div
                style={{
                  fontWeight: 700,
                  fontSize: 12.5,
                  color: token.colorText,
                  marginBottom: 6,
                  paddingBottom: 5,
                  borderBottom: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                {hoveredSlot.pt.dayLong}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
                  <span style={{ color: token.colorTextSecondary }}>Actual:</span>
                  <strong style={{ color: token.colorPrimary, fontVariantNumeric: 'tabular-nums' }}>
                    {hoveredSlot.pt.actual.toLocaleString()}
                  </strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
                  <span style={{ color: token.colorTextSecondary }}>Target:</span>
                  <strong style={{ color: token.colorText, fontVariantNumeric: 'tabular-nums' }}>
                    {hoveredSlot.pt.target.toLocaleString()}
                  </strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
                  <span style={{ color: token.colorTextSecondary }}>Achievement:</span>
                  <strong
                    style={{
                      color:
                        hoveredSlot.pt.ach >= 80
                          ? token.colorSuccess
                          : hoveredSlot.pt.ach >= 65
                            ? token.colorWarning
                            : token.colorError,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {hoveredSlot.pt.ach}%
                  </strong>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default DepartmentTrendChart;
