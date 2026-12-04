import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { Spin, theme } from 'antd';
import { RiseOutlined, TrophyOutlined, ThunderboltOutlined } from '@ant-design/icons';
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  Cell,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
} from 'recharts';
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

  const { totalActual, overallAch, topPoint, maxAchDomain } = useMemo(() => {
    const tActual = chartPoints.reduce((acc, p) => acc + p.actual, 0);
    const tTarget = chartPoints.reduce((acc, p) => acc + p.target, 0);
    const ach = tTarget > 0 ? Number(((tActual / tTarget) * 100).toFixed(1)) : 0;

    let peak: ChartPoint | null = null;
    let maxAch = 100;
    for (const p of chartPoints) {
      if (p.actual > (peak?.actual || 0)) peak = p;
      if (p.ach > maxAch) maxAch = Math.ceil(p.ach / 10) * 10;
    }

    return {
      totalActual: tActual,
      overallAch: ach,
      topPoint: peak && peak.actual > 0 ? peak : null,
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

  const renderCustomTooltip = ({ active, payload }: any) => {
    if (!active || !payload || !payload.length) return null;
    const pt = payload[0]?.payload as ChartPoint | undefined;
    if (!pt) return null;
    const ptAchColor =
      pt.ach >= 80
        ? token.colorSuccess
        : pt.ach >= 65
          ? token.colorWarning
          : token.colorError;

    return (
      <div
        style={{
          background: token.colorBgElevated,
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: 10,
          padding: '10px 12px',
          boxShadow: token.boxShadowSecondary,
          minWidth: 180,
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
          {pt.dayLong}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
            <span style={{ color: token.colorTextSecondary }}>Actual:</span>
            <strong style={{ color: token.colorPrimary, fontVariantNumeric: 'tabular-nums' }}>
              {pt.actual.toLocaleString()}
            </strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
            <span style={{ color: token.colorTextSecondary }}>Target:</span>
            <strong style={{ color: token.colorText, fontVariantNumeric: 'tabular-nums' }}>
              {pt.target.toLocaleString()}
            </strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
            <span style={{ color: token.colorTextSecondary }}>Achievement:</span>
            <strong style={{ color: ptAchColor, fontVariantNumeric: 'tabular-nums' }}>
              {pt.ach}%
            </strong>
          </div>
        </div>
      </div>
    );
  };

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
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 12 }}>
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

      {/* ━━━ DUAL-AXIS EXECUTIVE COMBO CHART BODY ━━━ */}
      {loading || deptLoading ? (
        <div style={{ flex: 1, minHeight: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Spin size="small" />
        </div>
      ) : chartPoints.length === 0 ? (
        <div
          style={{
            flex: 1,
            minHeight: 200,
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
        <div style={{ flex: 1, width: '100%', minHeight: 215 }}>
          <ResponsiveContainer width="100%" height={225}>
            <ComposedChart
              data={chartPoints}
              margin={{ top: 12, right: 8, left: -8, bottom: 2 }}
              onClick={(state: any) => {
                const clickedDate = state?.activePayload?.[0]?.payload?.date;
                if (clickedDate && onSelectDate) onSelectDate(clickedDate);
              }}
            >
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                stroke={token.colorBorderSecondary}
              />
              <XAxis
                dataKey="dateLabel"
                tick={{ fontSize: 10.5, fill: token.colorTextSecondary }}
                axisLine={{ stroke: token.colorBorderSecondary }}
                tickLine={false}
                interval="preserveStartEnd"
                minTickGap={16}
              />
              <YAxis
                yAxisId="left"
                tickFormatter={formatCompactAxis}
                tick={{ fontSize: 10.5, fill: token.colorTextSecondary }}
                axisLine={false}
                tickLine={false}
                width={44}
              />
              <YAxis
                yAxisId="right"
                orientation="right"
                domain={[0, maxAchDomain]}
                tickFormatter={(v) => `${v}%`}
                tick={{ fontSize: 10.5, fill: token.colorWarningText }}
                axisLine={false}
                tickLine={false}
                width={40}
              />
              <RechartsTooltip
                content={renderCustomTooltip}
                cursor={{ fill: token.colorFillAlter, opacity: 0.55 }}
              />
              <Bar
                yAxisId="left"
                dataKey="actual"
                name="Actual Production"
                radius={[6, 6, 0, 0]}
                maxBarSize={28}
                style={{ cursor: onSelectDate ? 'pointer' : 'default' }}
              >
                {chartPoints.map((entry) => (
                  <Cell
                    key={entry.date}
                    fill={entry.isSelected ? token.colorSuccess : token.colorPrimary}
                    fillOpacity={entry.isSelected ? 1 : 0.85}
                  />
                ))}
              </Bar>
              <Line
                yAxisId="left"
                type="monotone"
                dataKey="target"
                name="Target"
                stroke={token.colorTextSecondary}
                strokeWidth={2}
                strokeDasharray="5 4"
                dot={false}
                activeDot={{ r: 4, fill: token.colorTextSecondary, stroke: token.colorBgContainer, strokeWidth: 1.5 }}
              />
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="ach"
                name="Achievement %"
                stroke={token.colorWarning}
                strokeWidth={2.4}
                dot={{
                  r: 3.5,
                  fill: token.colorWarning,
                  stroke: token.colorBgContainer,
                  strokeWidth: 1.5,
                }}
                activeDot={{
                  r: 5.5,
                  fill: token.colorWarning,
                  stroke: token.colorBgContainer,
                  strokeWidth: 2,
                }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
};

export default DepartmentTrendChart;
