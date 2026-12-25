import React, { useState, useMemo, useEffect } from 'react';
import { Select, theme } from 'antd';
import dayjs from 'dayjs';
import type { ProductionTrendDay } from '../../services/dashboardService';
import { stageRank } from '../dashboard2027/dashboard2027Data';
import { type DateRangePreset, EmptyState, SectionCard, SkeletonChart } from './dashboardShared';
import { fmtInt, fmtPct, PillTrack, ReportActions, toneClass, type ReportScope } from './dashboardHomeUi';
import { isStoreDepartment, percentOf, type ProductionUnit } from './productionUnits';
import TargetActualChart, {
  averageOutput, bucketName, groupTrend, TrendLegend, trendDepartments, trendPoints, trendUnits, useTrendView,
  type TrendGrouping, type TrendMode,
} from './TargetActualChart';

const GROUPINGS: Array<{ value: TrendGrouping; label: string }> = [
  { value: 'day', label: 'Day' },
  { value: 'month', label: 'Month' },
  { value: 'quarter', label: 'Quarter' },
];
const MODES: Array<{ value: TrendMode; label: string }> = [
  { value: 'bar', label: 'Bar' },
  { value: 'trend', label: 'Trend' },
];
const REPORT_TITLE: Record<TrendGrouping, string> = { day: 'Daily', month: 'Monthly', quarter: 'Quarterly' };

interface DepartmentTrendChartProps {
  trend: ProductionTrendDay[];
  departments?: Array<{ id?: string; name?: string; departmentName?: string; fullName?: string; departmentId?: string }>;
  loading?: boolean;
  selectedDate?: string | null;
  onSelectDate?: (date: string) => void;
  /** Applied filters only. Draft dates must not change the plotted periods. */
  dateRangePreset?: DateRangePreset;
  dateFrom?: string;
  dateTo?: string;
  reportScope: ReportScope;
}

export const DepartmentTrendChart: React.FC<DepartmentTrendChartProps> = ({
  trend = [],
  departments = [],
  loading = false,
  selectedDate,
  onSelectDate,
  dateRangePreset,
  dateFrom,
  dateTo,
  reportScope,
}) => {
  const { token } = theme.useToken();
  // Selected department ID ('ALL' or department UUID)
  const [selectedDeptId, setSelectedDeptId] = useState<string>('ALL');
  const [pickedUnit, setPickedUnit] = useState<ProductionUnit>();
  const [pickedGrouping, setPickedGrouping] = useState<TrendGrouping>('month');
  const [mode, setMode] = useState<TrendMode>('bar');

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
  const longRange = dateRangePreset === 'thisQuarter' || dateRangePreset === 'lastQuarter'
    || dateRangePreset === 'thisYear' || dateRangePreset === 'lastYear'
    || Boolean(dateFrom && dateTo && dayjs(dateTo).diff(dayjs(dateFrom), 'day') + 1 > 31);
  const grouping: TrendGrouping = longRange ? pickedGrouping : 'day';
  const series = useMemo(() => groupTrend(trend, grouping), [trend, grouping]);
  const view = useTrendView(series, unit, currentDept, mode);
  const { points, departments: shownDepartments, visible } = view;
  const actual = points.reduce((sum, p) => sum + p.actual, 0);
  const target = points.reduce((sum, p) => sum + p.target, 0);
  const pct = percentOf(actual, target);
  const average = averageOutput(points);
  const scopeName = currentDept?.name ?? 'All Departments';
  const partly = visible.length < shownDepartments.length;

  const control = (label: string, pills: React.ReactNode) => (
    <div style={{ minWidth: 0, maxWidth: '100%' }}>
      <div style={{
        marginBottom: token.marginXXS, fontSize: 11, fontWeight: 600, letterSpacing: '.08em',
        textTransform: 'uppercase', color: token.colorTextSecondary,
      }}>{label}</div>
      {pills}
    </div>
  );

  const buildReport = () => ({
    tabTitle: 'Production Trend',
    summary: [`Department: ${scopeName}`],
    sections: units.map((u) => {
      const depts = trendDepartments(series, u, currentDept);
      const split = depts.length > 1 ? depts : [];
      return {
        title: `${REPORT_TITLE[grouping]} output in ${u}`,
        columns: [
          { title: grouping === 'day' ? 'Date' : grouping === 'month' ? 'Month' : 'Quarter' },
          ...split.map((d) => ({ title: `${d.name} (${u})`, format: 'qty' as const, total: 'sum' as const })),
          { title: `Target (${u})`, format: 'qty' as const, total: 'sum' as const },
          { title: `Actual (${u})`, format: 'qty' as const, total: 'sum' as const },
          { title: 'Achievement', format: 'pct' as const },
        ],
        rows: trendPoints(series, u, depts).map((p) => [
          grouping === 'day' ? p.date : bucketName(p.date, grouping), ...split.map((d) => p.segments.find((x) => x.id === d.id)?.actual ?? 0),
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
      <div className="dh-toolbar" style={{ alignItems: 'flex-start', gap: token.marginLG }}>
        {control('Department',
          <Select
            aria-label="Department"
            style={{ width: 180 }}
            value={currentDept ? selectedDeptId : 'ALL'}
            onChange={setSelectedDeptId}
            options={[{ value: 'ALL', label: 'All Departments' }, ...floorDeptList.map((d) => ({ value: d.id, label: d.name }))]}
          />
        )}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginLG, maxWidth: '100%' }}>
          {longRange && control('Group by',
            <PillTrack label="Group by" value={grouping} onChange={setPickedGrouping} options={GROUPINGS} />
          )}
          {units.length > 1 && unit && control('Unit',
            <PillTrack label="Unit" value={unit} onChange={setPickedUnit} options={units.map((u) => ({ value: u, label: u }))} />
          )}
          {control('Chart mode',
            <PillTrack label="Chart mode" value={mode} onChange={setMode} options={MODES} />
          )}
        </div>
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
              {average !== null && <>{target > 0 && ' · '}{REPORT_TITLE[grouping]} average {fmtInt(average)} {unit}</>}
            </span>
            <TrendLegend view={view} grouping={grouping} />
          </div>
          <TargetActualChart
            view={view}
            unit={unit}
            grouping={grouping}
            height={275}
            label={`${REPORT_TITLE[grouping]} production ${mode} chart in ${unit}, target against actual, ${scopeName}`}
            selectedDate={selectedDate}
            onSelectDate={onSelectDate}
          />
        </>
      )}
    </SectionCard>
  );
};

export default DepartmentTrendChart;
