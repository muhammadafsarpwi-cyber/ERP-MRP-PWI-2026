import React, { useMemo, useState } from 'react';
import { Button } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import { EmptyState, SectionCard, SkeletonChart } from './dashboardShared';
import {
  fmtFigure, fmtInt, fmtPct, PillTrack, ReportActions, ThinBar, toneClass, type ReportScope,
} from './dashboardHomeUi';
import { percentOf, productionRows, type ProductionUnit } from './productionUnits';
import TargetActualChart, { TrendLegend, trendUnits, useTrendView } from './TargetActualChart';
import type { ProductionSummary, ProductionTrendDay } from '../../services/dashboardService';

interface ProductionPerformanceProps {
  data: ProductionSummary | null;
  trend?: ProductionTrendDay[];
  loading: boolean;
  nav: (path: string) => void;
  selectedDate?: string | null;
  reportScope: ReportScope;
  divisionId?: string;
  divisionCode?: string;
}

type View = 'output' | 'scrap' | 'trend';

/** Department comparison in floor order. Bars show percent of target, so units are never compared with each other. */
export const ProductionPerformance: React.FC<ProductionPerformanceProps> = ({
  data, trend = [], loading, nav, selectedDate, reportScope, divisionId, divisionCode,
}) => {
  const [view, setView] = useState<View>('output');
  const [pickedUnit, setPickedUnit] = useState<ProductionUnit>();
  const rows = useMemo(() => productionRows(data, divisionId, divisionCode), [data, divisionId, divisionCode]);
  const units = useMemo(() => trendUnits(trend), [trend]);
  const unit = pickedUnit && units.includes(pickedUnit) ? pickedUnit : units[0];
  const trendView = useTrendView(trend, unit);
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
          onChange={setView}
          options={[
            { value: 'output', label: 'Output vs Target' },
            { value: 'scrap', label: 'Scrap (KG)' },
            { value: 'trend', label: 'Daily' },
          ]}
        />
        {view === 'trend' && units.length > 1 && unit && (
          <PillTrack label="Unit" value={unit} onChange={setPickedUnit} options={units.map((u) => ({ value: u, label: u }))} />
        )}
      </div>

      {loading && !data ? (
        <SkeletonChart height={240} />
      ) : view === 'trend' ? (
        unit ? (
          <>
            <TrendLegend view={trendView} />
            <TargetActualChart
              view={trendView}
              unit={unit}
              height={304}
              label={`Production Trend in ${unit}, target against actual`}
              selectedDate={selectedDate}
            />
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
