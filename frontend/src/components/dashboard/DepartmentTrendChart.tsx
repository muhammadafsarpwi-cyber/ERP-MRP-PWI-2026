import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import type { ProductionTrendDay, DashboardFilters } from '../../services/dashboardService';
import dashboardService from '../../services/dashboardService';
import { stageRank } from '../dashboard2027/dashboard2027Data';
import { EmptyState, SectionCard, SkeletonChart } from './dashboardShared';
import { fmtInt, fmtPct, PillTrack, ReportActions, toneClass, type ReportScope } from './dashboardHomeUi';
import { isStoreDepartment, percentOf, type ProductionUnit } from './productionUnits';
import TargetActualChart, { TrendLegend, trendPoints, trendUnits } from './TargetActualChart';

interface DepartmentTrendChartProps {
  trend: ProductionTrendDay[];
  departments?: Array<{ id?: string; name?: string; departmentName?: string; fullName?: string; departmentId?: string }>;
  loading?: boolean;
  selectedDate?: string | null;
  onSelectDate?: (date: string) => void;
  filters?: DashboardFilters;
  reportScope: ReportScope;
}

export const DepartmentTrendChart: React.FC<DepartmentTrendChartProps> = ({
  trend = [],
  departments = [],
  loading = false,
  selectedDate,
  onSelectDate,
  filters,
  reportScope,
}) => {
  // Selected department ID ('ALL' or department UUID)
  const [selectedDeptId, setSelectedDeptId] = useState<string>('ALL');
  const [pickedUnit, setPickedUnit] = useState<ProductionUnit>();

  // Local cache of department trends: { [deptId]: ProductionTrendDay[] }
  const [deptTrendCache, setDeptTrendCache] = useState<Record<string, ProductionTrendDay[]>>({});
  const [deptLoading, setDeptLoading] = useState(false);

  // Canonical floor departments sorted in shop-floor sequence
  const floorDeptList = useMemo(() => {
    const list = new Map<string, string>();
    for (const d of departments) {
      const id = d.id || d.departmentId || '';
      const name = d.name || d.departmentName || d.fullName || '';
      if (id && name && !isStoreDepartment(name)) list.set(id, name);
    }
    return Array.from(list, ([id, name]) => ({ id, name }))
      .sort((a, b) => stageRank(a.name) - stageRank(b.name) || a.name.localeCompare(b.name));
  }, [departments]);

  const currentDept = useMemo(() => {
    if (selectedDeptId === 'ALL') return null;
    return floorDeptList.find((d) => d.id === selectedDeptId) || null;
  }, [selectedDeptId, floorDeptList]);

  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  /** Bumped when filters change, so a late answer for the old filters is dropped. */
  const cacheVersionRef = useRef(0);

  const fetchDeptTrend = useCallback(async (deptId: string) => {
    if (deptId === 'ALL') return;
    const version = cacheVersionRef.current;
    setDeptLoading(true);
    try {
      const activeFilters = filtersRef.current;
      const res = await dashboardService.getProductionTrend(31, {
        ...activeFilters,
        departmentId: deptId,
      });
      if (version === cacheVersionRef.current && res.success && res.data) {
        setDeptTrendCache((prev) => ({ ...prev, [deptId]: res.data }));
      }
    } catch (err) {
      console.error('Failed to fetch department trend:', err);
    } finally {
      if (version === cacheVersionRef.current) setDeptLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedDeptId !== 'ALL' && !deptTrendCache[selectedDeptId]) {
      void fetchDeptTrend(selectedDeptId);
    }
  }, [selectedDeptId, deptTrendCache, fetchDeptTrend]);

  useEffect(() => {
    cacheVersionRef.current += 1;
    setDeptLoading(false);
    setDeptTrendCache({});
  }, [filters?.divisionId, filters?.dateFrom, filters?.dateTo, filters?.sectionId, filters?.shiftId, filters?.machineId]);

  // The chosen department can disappear when the division changes.
  useEffect(() => {
    if (selectedDeptId !== 'ALL' && floorDeptList.length > 0 && !currentDept) setSelectedDeptId('ALL');
  }, [selectedDeptId, floorDeptList, currentDept]);

  const activeTrendData: ProductionTrendDay[] = useMemo(() => {
    if (selectedDeptId === 'ALL') return trend;
    return deptTrendCache[selectedDeptId] || [];
  }, [selectedDeptId, trend, deptTrendCache]);

  const units = useMemo(() => trendUnits(activeTrendData), [activeTrendData]);
  const unit = pickedUnit && units.includes(pickedUnit) ? pickedUnit : units[0];
  const points = useMemo(() => trendPoints(activeTrendData, unit), [activeTrendData, unit]);
  const actual = points.reduce((sum, p) => sum + p.actual, 0);
  const target = points.reduce((sum, p) => sum + p.target, 0);
  const pct = percentOf(actual, target);
  const scopeName = currentDept?.name ?? 'All Departments';

  const buildReport = () => ({
    tabTitle: 'Production Trend',
    summary: [`Department: ${scopeName}`],
    sections: units.map((u) => ({
      title: `Daily output in ${u}`,
      columns: [
        { title: 'Date' },
        { title: `Target (${u})`, format: 'qty' as const, total: 'sum' as const },
        { title: `Actual (${u})`, format: 'qty' as const, total: 'sum' as const },
        { title: 'Achievement', format: 'pct' as const },
      ],
      rows: trendPoints(activeTrendData, u).map((p) => [
        p.date, p.target, p.actual, p.target > 0 ? percentOf(p.actual, p.target) : '',
      ]),
    })),
  });

  return (
    <SectionCard
      className="dh-moment"
      title="Target vs Actual Production"
      subtitle={scopeName}
      extra={<ReportActions build={buildReport} scope={reportScope} disabled={units.length === 0} />}
    >
      <div className="dh-toolbar">
        <PillTrack
          label="Department"
          value={currentDept ? selectedDeptId : 'ALL'}
          onChange={setSelectedDeptId}
          options={[{ value: 'ALL', label: 'All Departments' }, ...floorDeptList.map((d) => ({ value: d.id, label: d.name }))]}
        />
        {units.length > 1 && unit && (
          <PillTrack label="Unit" value={unit} onChange={setPickedUnit} options={units.map((u) => ({ value: u, label: u }))} />
        )}
      </div>

      {(loading && trend.length === 0) || deptLoading ? (
        <SkeletonChart height={376} />
      ) : !unit ? (
        <EmptyState title="No output recorded in this period" desc="Choose another department or a wider date range" />
      ) : (
        <>
          <div className="dh-moment__head">
            <span className="dh-figure dh-figure--hero">{fmtInt(actual)} <small>{unit}</small></span>
            <span className="dh-muted">
              {target > 0 && <><strong className={toneClass(pct)}>{fmtPct(pct)}</strong> of {fmtInt(target)} {unit} target</>}
            </span>
            <TrendLegend />
          </div>
          <TargetActualChart
            points={points}
            unit={unit}
            height={320}
            label={`Production Trend in ${unit}, target against actual, ${scopeName}`}
            selectedDate={selectedDate}
            onSelectDate={onSelectDate}
          />
        </>
      )}
    </SectionCard>
  );
};

export default DepartmentTrendChart;
