import React, { useMemo, useState } from 'react';
import { Button } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import { EmptyState, SectionCard, SkeletonChart } from './dashboardShared';
import {
  fmtFigure, fmtInt, fmtPct, PillTrack, ReportActions, ThinBar, toneClass, type ReportScope,
} from './dashboardHomeUi';
import { percentOf, productionRows, type ProductionUnit } from './productionUnits';
import TargetActualChart, { TrendLegend, trendUnits, useTrendView } from './TargetActualChart';
import { productionWeeks, weekLabel } from './productionWeeks';
import type { ProductionSummary, ProductionTrendDay } from '../../services/dashboardService';

interface ProductionPerformanceProps {
  data: ProductionSummary | null;
  trend?: ProductionTrendDay[];
  dateFrom?: string;
  dateTo?: string;
  loading: boolean;
  nav: (path: string) => void;
  selectedDate?: string | null;
  reportScope: ReportScope;
  divisionId?: string;
  divisionCode?: string;
}

type View = 'output' | 'scrap' | 'week' | 'trend';

/** Department comparison in floor order. Bars show percent of target, so units are never compared with each other. */
export const ProductionPerformance: React.FC<ProductionPerformanceProps> = ({
  data, trend = [], dateFrom, dateTo, loading, nav, selectedDate, reportScope, divisionId, divisionCode,
}) => {
  const [view, setView] = useState<View>('output');
  const [weekStart, setWeekStart] = useState<string>();
  React.useEffect(() => setWeekStart(undefined), [dateFrom, dateTo, divisionId]);
  const [pickedUnit, setPickedUnit] = useState<ProductionUnit>();
  const rows = useMemo(() => productionRows(data, divisionId, divisionCode), [data, divisionId, divisionCode]);
  // Single-day API responses may include the whole month for the main trend chart.
  const period = useMemo(() => trend.filter(d => (!dateFrom || d.date >= dateFrom)
    && (!dateTo || d.date <= dateTo)), [trend, dateFrom, dateTo]);
  const units = useMemo(() => trendUnits(period), [period]);
  const unit = pickedUnit && units.includes(pickedUnit) ? pickedUnit : units[0];
  const daily = useTrendView(period, unit);
  const weekly = view === 'week';
  const weeks = useMemo(() => weekly ? productionWeeks(daily.points, dateFrom, dateTo) : [],
    [weekly, daily.points, dateFrom, dateTo]);
  const detail = weeks.find(w => w.date === weekStart);
  const overview = weekly && !detail;
  const trendView = { ...daily, points: detail ? detail.days : overview ? weeks : daily.points };
  const maxScrap = Math.max(0, ...rows.map((r) => r.rejectedKg + r.cuttingKg));

  const buildReport = () => ({
    tabTitle: 'Production Performance',
    sections: [{
      columns: [
        { title: 'Department' },
        { title: 'Unit' },
        { title: 'Target', format: 'qty' as const, total: 'unit' as const, unitColumn: 1 },
        { title: 'Actual', format: 'qty' as const, total: 'unit' as const, unitColumn: 1 },
        { title: 'Variance', format: 'qty' as const, total: 'unit' as const, unitColumn: 1 },
        { title: 'Achievement', format: 'pct' as const },
        { title: 'Rejected Qty', format: 'qty' as const, total: 'unit' as const, unitColumn: 1 },
        { title: 'Part Rejection (KG)', format: 'qty' as const, total: 'sum' as const },
        { title: 'Cutting Scrap (KG)', format: 'qty' as const, total: 'sum' as const },
        { title: 'Entries', format: 'int' as const, total: 'sum' as const },
      ],
      rows: rows.map((r) => [
        r.name, r.unit, r.target, r.actual, r.actual - r.target, r.target > 0 ? percentOf(r.actual, r.target) : '',
        r.rejected, r.rejectedKg, r.cuttingKg, r.entries,
      ]),
    }],
  });

  return (
    <SectionCard
      title="Production by Department"
      extra={
        <span className="dh-actions">
          <ReportActions build={buildReport} scope={reportScope} disabled={rows.length === 0} />
          <Button size="small" type="link" className="dh-link" onClick={() => nav('/production')}>View All <RightOutlined /></Button>
        </span>
      }
    >
      <div className="dh-toolbar">
        <PillTrack<View>
          label="Production view"
          value={view}
          onChange={next => { setWeekStart(undefined); setView(next); }}
          options={[
            { value: 'output', label: 'Output vs Target' },
            { value: 'scrap', label: 'Scrap (KG)' },
            { value: 'week', label: 'Weekly' },
            { value: 'trend', label: 'Daily' },
          ]}
        />
        {(weekly || view === 'trend') && units.length > 1 && unit && (
          <PillTrack label="Unit" value={unit} onChange={setPickedUnit} options={units.map((u) => ({ value: u, label: u }))} />
        )}
      </div>

      {loading && !data ? (
        <SkeletonChart height={240} />
      ) : weekly || view === 'trend' ? (
        unit ? (
          <>
            {weekly && <div className="dh-muted">
              {detail ? <>Daily · {weekLabel(detail.date, detail.endDate)} <Button type="link" size="small" onClick={() => setWeekStart(undefined)}>All weeks</Button></>
                : 'Select a week to see daily production.'}
            </div>}
            <TrendLegend view={trendView} grouping={overview ? 'week' : 'day'} />
            {detail && !detail.days.length ? <EmptyState title="No daily records for this week" /> : (
            <TargetActualChart
              key={detail?.date ?? view}
              view={trendView}
              unit={unit}
              height={304}
              label={`${overview ? 'Weekly' : 'Daily'} production in ${unit}, target against actual`}
              onSelectWeek={overview ? setWeekStart : undefined}
              selectedDate={selectedDate}
            />
            )}
          </>
        ) : <EmptyState title="No daily output recorded in this period" />
      ) : rows.length === 0 ? (
        <EmptyState title="No production recorded in this period" desc="Departments appear once entries are recorded" />
      ) : (
        <ul className="dh-depts">
          {rows.map((r) => (
            <li key={r.id} title={`${fmtInt(r.entries)} entries`}>
              <span className="dh-depts__name">{r.name}</span>
              {view === 'output' ? (
                <>
                  <ThinBar pct={r.pct} />
                  <span className="dh-depts__qty">
                    <strong>{fmtInt(r.actual)}</strong> <span className="dh-muted">of {fmtInt(r.target)} {r.unit}</span>
                  </span>
                  <span className={`dh-depts__pct ${toneClass(r.pct, r.target > 0)}`}>{r.target > 0 ? fmtPct(r.pct) : '—'}</span>
                </>
              ) : (
                <>
                  <ThinBar
                    pct={maxScrap > 0 ? (r.rejectedKg / maxScrap) * 100 : 0}
                    second={maxScrap > 0 ? (r.cuttingKg / maxScrap) * 100 : 0}
                  />
                  <span className="dh-depts__qty">
                    <span className="dh-muted">
                      {r.unit === 'KG' ? fmtFigure(r.rejected) : fmtInt(r.rejected)} {r.unit} rejected, {fmtFigure(r.cuttingKg)} KG cutting
                    </span>
                  </span>
                  <span className="dh-depts__pct">{fmtFigure(r.rejectedKg + r.cuttingKg)} KG</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {view === 'scrap' && rows.length > 0 && (
        <span className="dh-legend">
          <span><i className="dh-legend__bar" />Part rejection</span>
          <span><i className="dh-legend__bar dh-legend__bar--second" />Cutting scrap</span>
        </span>
      )}
    </SectionCard>
  );
};

export default ProductionPerformance;
