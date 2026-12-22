import React, { useState, useMemo, useEffect } from 'react';
import type { ProductionTrendDay } from '../../services/dashboardService';
import { stageRank } from '../dashboard2027/dashboard2027Data';
import { EmptyState, SectionCard, SkeletonChart } from './dashboardShared';
import { fmtInt, fmtPct, PillTrack, ReportActions, toneClass, type ReportScope } from './dashboardHomeUi';
import { isStoreDepartment, percentOf, type ProductionUnit } from './productionUnits';
import TargetActualChart, {
  averageOutput, TrendLegend, trendDepartments, trendPoints, trendUnits, useTrendView,
} from './TargetActualChart';

interface DepartmentTrendChartProps {
  trend: ProductionTrendDay[];
  departments?: Array<{ id?: string; name?: string; departmentName?: string; fullName?: string; departmentId?: string }>;
  loading?: boolean;
  selectedDate?: string | null;
  onSelectDate?: (date: string) => void;
  reportScope: ReportScope;
}

export const DepartmentTrendChart: React.FC<DepartmentTrendChartProps> = ({
  trend = [],
  departments = [],
  loading = false,
  selectedDate,
  onSelectDate,
  reportScope,
}) => {
  // Selected department ID ('ALL' or department UUID)
  const [selectedDeptId, setSelectedDeptId] = useState<string>('ALL');
  const [pickedUnit, setPickedUnit] = useState<ProductionUnit>();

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

  // The chosen department can disappear when the division changes.
  useEffect(() => {
    if (selectedDeptId !== 'ALL' && floorDeptList.length > 0 && !currentDept) setSelectedDeptId('ALL');
  }, [selectedDeptId, floorDeptList, currentDept]);

  // Every department comes from the same response as the total, so a pill never needs its own request.
  const units = useMemo(() => trendUnits(trend, currentDept), [trend, currentDept]);
  const unit = pickedUnit && units.includes(pickedUnit) ? pickedUnit : units[0];
  const view = useTrendView(trend, unit, currentDept);
  const { points, departments: shownDepartments, visible } = view;
  const actual = points.reduce((sum, p) => sum + p.actual, 0);
  const target = points.reduce((sum, p) => sum + p.target, 0);
  const pct = percentOf(actual, target);
  const average = averageOutput(points);
  const scopeName = currentDept?.name ?? 'All Departments';
  const partly = visible.length < shownDepartments.length;

  const buildReport = () => ({
    tabTitle: 'Production Trend',
    summary: [`Department: ${scopeName}`],
    sections: units.map((u) => {
      const depts = trendDepartments(trend, u, currentDept);
      const split = depts.length > 1 ? depts : [];
      return {
        title: `Daily output in ${u}`,
        columns: [
          { title: 'Date' },
          ...split.map((d) => ({ title: `${d.name} (${u})`, format: 'qty' as const, total: 'sum' as const })),
          { title: `Target (${u})`, format: 'qty' as const, total: 'sum' as const },
          { title: `Actual (${u})`, format: 'qty' as const, total: 'sum' as const },
          { title: 'Achievement', format: 'pct' as const },
        ],
        rows: trendPoints(trend, u, depts).map((p) => [
          p.date, ...split.map((d) => p.segments.find((x) => x.id === d.id)?.actual ?? 0),
          p.target, p.actual, p.target > 0 ? percentOf(p.actual, p.target) : '',
        ]),
      };
    }),
  });

  return (
    <SectionCard
      className="dh-moment"
      title="Target vs Actual Production"
      subtitle={partly ? `${visible.length} of ${shownDepartments.length} departments` : scopeName}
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

      {loading && trend.length === 0 ? (
        <SkeletonChart height={416} />
      ) : !unit ? (
        <EmptyState
          title={currentDept ? `${currentDept.name} has no output in this period` : 'No output recorded in this period'}
          desc="Choose another department or a wider date range"
        />
      ) : (
        <>
          <div className="dh-moment__head">
            <span className="dh-figure dh-figure--hero">{fmtInt(actual)} <small>{unit}</small></span>
            <span className="dh-muted">
              {target > 0 && <><strong className={toneClass(pct)}>{fmtPct(pct)}</strong> of {fmtInt(target)} {unit} target</>}
              {average !== null && <>{target > 0 && ' · '}Average {fmtInt(average)} {unit} a day</>}
            </span>
            <TrendLegend view={view} />
          </div>
          <TargetActualChart
            view={view}
            unit={unit}
            height={360}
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
