import { amount, combine, dual, rejectedAmount, variance } from './productionUnits';
import React, { useMemo, useState } from 'react';
import { Button, theme } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import { stageRank } from '../dashboard2027/dashboard2027Data';
import { EmptyState, SectionCard, SkeletonChart } from './dashboardShared';
import {
  fmtFigure, fmtInt, fmtPct, PillTrack, ReportActions, type ReportScope,
} from './dashboardHomeUi';
import {
  departmentUnit, isSpokeScope, isStoreDepartment, lossRate, percentOf, productionRows, SPOKE_DIVISION_ID,
  type ProductionRow, type ProductionUnit,
} from './productionUnits';
import TargetActualChart, { TrendLegend, trendUnits, useTrendView } from './TargetActualChart';
import { productionWeekdays } from './productionWeekdays';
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

type View = 'output' | 'scrap' | 'weekday' | 'trend';

// Both scrap segments grow together, preserving their relative share throughout.
const entryMotion = `
  @keyframes productionDepartmentFill { from { width: 0; } }
  @media (prefers-reduced-motion: no-preference) {
    .production-department-rows .dh-bar > span {
      animation: productionDepartmentFill 650ms ease-out backwards;
      transition: width 650ms ease-out;
    }
  }
`;

function scrapWeights(row: ProductionRow, data: ProductionSummary | null, divisionId?: string, divisionCode?: string) {
  if (row.unit === 'KG') return { outputKg: row.actual, rejectedKg: row.rejectedKg };
  // Spoke Packing can combine several departments. Convert each before adding their weights.
  const packing = row.spoke && row.name === 'Spoke Packing';
  const departments = (data?.departments ?? []).filter(d => {
    if (!packing) return d.departmentId === row.id;
    if (divisionId && d.divisionId && d.divisionId !== divisionId) return false;
    const spoke = isSpokeScope(divisionId, divisionCode)
      || (!divisionId && (d.divisionId ? d.divisionId === SPOKE_DIVISION_ID : stageRank(d.departmentName) < 5));
    return spoke && /pack/i.test(d.departmentName)
      && !isStoreDepartment(d.departmentName) && departmentUnit(d) === row.unit;
  });
  let outputKg: number | null = 0;
  let rejectedKg: number | null = row.paired?.rejectionWeightAvailable === false ? null : row.rejectedKg;
  for (const d of departments) {
    const weight = Number(row.unit === 'M' ? d.avgWeightPerMeter : d.avgWeightPerPiece);
    if (!(weight > 0)) {
      if (row.unit === 'M' && rejectedAmount(d, row.unit) > 0) rejectedKg = null;
      if (Number(d.actualQuantity) > 0) outputKg = null;
    } else if (outputKg !== null) {
      outputKg += Number(d.actualQuantity) * weight;
    }
  }
  return { outputKg, rejectedKg };
}

/** Department comparison in floor order. Bars show percent of target, so units are never compared with each other. */
export const ProductionPerformance: React.FC<ProductionPerformanceProps> = ({
  data, trend = [], dateFrom, dateTo, loading, nav, selectedDate, reportScope, divisionId, divisionCode,
}) => {
  const [view, setView] = useState<View>('output');
  const { token } = theme.useToken();
  const [selectedWeekday, setSelectedWeekday] = useState<string>();
  React.useEffect(() => setSelectedWeekday(undefined), [dateFrom, dateTo, divisionId]);
  const [pickedUnit, setPickedUnit] = useState<ProductionUnit>();
  const rows = useMemo(() => productionRows(data, divisionId, divisionCode), [data, divisionId, divisionCode]);
  // Single-day API responses may include the whole month for the main trend chart.
  const period = useMemo(() => trend.filter(d => (!dateFrom || d.date >= dateFrom)
    && (!dateTo || d.date <= dateTo)), [trend, dateFrom, dateTo]);
  const units = useMemo(() => trendUnits(period), [period]);
  const unit = pickedUnit && units.includes(pickedUnit) ? pickedUnit : units[0];
  const daily = useTrendView(period, unit);
  const weekday = view === 'weekday';
  const weekdays = useMemo(() => weekday ? productionWeekdays(daily.points) : [], [weekday, daily.points]);
  const detail = weekdays.find(w => w.date === selectedWeekday);
  const overview = weekday && !detail;
  const trendView = { ...daily, points: detail ? detail.days : overview ? weekdays : daily.points };
  const maxScrap = Math.max(0, ...rows.map((r) => r.rejectedKg + r.cuttingKg));
  const scrapWidth = (kg: number) => maxScrap > 0 ? 100 * kg / maxScrap : 0;
  const gradient = (from: string, to: string) =>
    `linear-gradient(90deg, color-mix(in srgb, ${from} 85%, ${to}), color-mix(in srgb, ${to} 85%, ${from}))`;
  const fills = [
    gradient(token.geekblue6, token.blue6),
    gradient(token.green6, token.cyan6),
    gradient(token.purple6, token.magenta5),
    gradient(token.cyan5, token.blue5),
    gradient(token.gold5, token.orange6),
  ];
  const heading: React.CSSProperties = {
    color: token.colorText, fontSize: 14, fontWeight: 600, lineHeight: token.lineHeight,
    fontVariantNumeric: 'tabular-nums',
  };

  const buildReport = () => (weekday || view === 'trend') && unit ? {
    tabTitle: overview ? 'Weekday Production' : 'Daily Production',
    sections: [{
      columns: [{ title: overview ? 'Weekday' : 'Date' }, { title: 'Actual' }, { title: 'Target' },
        { title: 'Variance' }, { title: 'Average per recorded day' }, { title: 'Rejected' }],
      rows: trendView.points.map(p => [
        p.date, dual(p.actual, unit, p.paired?.actual), dual(p.target, unit, p.paired?.target),
        variance(p.actual, p.target, unit, p.paired),
        p.dailyAverage == null ? '' : dual(p.dailyAverage, unit, combine([p.paired?.actual], p.dateCount)),
        p.paired?.rejectedQty ? dual(amount(p.paired.rejectedQty, unit), unit, p.paired.rejectedQty) : '',
      ]),
    }],
  } : ({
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
        { title: 'Target with equivalents' }, { title: 'Output with equivalents' },
        { title: 'Variance with equivalents' }, { title: 'Rejected with equivalents' },
      ],
      rows: rows.map((r) => [
        r.name, r.unit, r.target, r.actual, r.actual - r.target, r.target > 0 ? percentOf(r.actual, r.target) : '',
        r.rejected, r.paired?.rejectionWeightAvailable === false ? '' : r.rejectedKg, r.cuttingKg, r.entries,
        dual(r.target, r.unit, r.paired?.target), dual(r.actual, r.unit, r.paired?.actual),
        variance(r.actual, r.target, r.unit, r.paired), dual(r.rejected, r.unit, r.paired?.rejectedQty),
      ]),
    }],
  });

  return (
    <SectionCard
      title="Production by Department"
      extra={
        <span className="dh-actions">
          <ReportActions build={buildReport} scope={reportScope} disabled={weekday || view === 'trend' ? !trendView.points.length : !rows.length} />
          <Button size="small" type="link" className="dh-link" onClick={() => nav('/production')}>View All <RightOutlined /></Button>
        </span>
      }
    >
      {token.motion && <style>{entryMotion}</style>}
      <div className="dh-toolbar">
        <PillTrack<View>
          label="Production view"
          value={view}
          onChange={next => { setSelectedWeekday(undefined); setView(next); }}
          options={[
            { value: 'output', label: 'Output vs Target' },
            { value: 'scrap', label: 'Scrap (KG)' },
            { value: 'weekday', label: 'Weekday' },
            { value: 'trend', label: 'Daily' },
          ]}
        />
        {(weekday || view === 'trend') && units.length > 1 && unit && (
          <PillTrack label="Unit" value={unit} onChange={setPickedUnit} options={units.map((u) => ({ value: u, label: u }))} />
        )}
      </div>

      {loading && !data ? (
        <SkeletonChart height={240} />
      ) : weekday || view === 'trend' ? (
        unit ? (
          <>
            {weekday && <div className="dh-muted">
              {detail ? <>Daily · {detail.date} <Button type="link" size="small" onClick={() => setSelectedWeekday(undefined)}>All weekdays</Button></>
                : <>{unit} totals · Recorded dates · Select a weekday for details</>}
            </div>}
            <TrendLegend view={trendView} grouping={overview ? 'weekday' : 'day'} />
            {detail && !detail.days.length ? <EmptyState title="No records for this weekday" /> : (
              <TargetActualChart
                departmentColumns
                view={trendView}
                unit={unit}
                height={304}
                label={`${overview ? 'Weekday' : 'Daily'} production in ${unit}, target against actual`}
                onSelectWeekday={overview ? setSelectedWeekday : undefined}
                selectedDate={selectedDate}
              />
            )}
          </>
        ) : <EmptyState title="No daily output recorded in this period" />
      ) : rows.length === 0 ? (
        <EmptyState title="No production recorded in this period" desc="Departments appear once entries are recorded" />
      ) : (
        <ul className="dh-depts production-department-rows" style={{
          display: 'flex', flexDirection: 'column', justifyContent: 'flex-start',
          gap: 14, paddingBlock: token.paddingXS,
        }}>
          {rows.map((r, index) => {
            const scrap = view === 'scrap' ? scrapWeights(r, data, divisionId, divisionCode) : null;
            const primary = scrap ? scrapWidth(scrap.rejectedKg ?? 0) : Math.max(0, Math.min(100, r.pct));
            return (
              <li key={r.id} title={`${fmtInt(r.entries)} entries`} style={{ padding: 0, rowGap: token.marginXS }}>
                <span className="dh-depts__name" style={{ ...heading, overflowWrap: 'anywhere' }}>{r.name}</span>
                <DepartmentTrack>
                  <span style={{ width: `${primary}%`, background: scrap ? token.colorPrimary : fills[index % fills.length] }} />
                  <span style={{ width: `${scrap ? scrapWidth(r.cuttingKg) : 0}%`, background: token.colorWarning }} />
                </DepartmentTrack>
                {!scrap ? (
                  <>
                    <span className="dh-depts__pct" style={heading}>{r.target > 0 ? fmtPct(r.pct) : '—'}</span>
                    <span className="dh-depts__qty" style={{
                      color: token.colorTextSecondary, fontSize: token.fontSizeSM,
                      lineHeight: token.lineHeightSM, fontVariantNumeric: 'tabular-nums',
                    }}>
                      {dual(r.actual, r.unit, r.paired?.actual)} of {dual(r.target, r.unit, r.paired?.target)}
                    </span>
                  </>
                ) : <ScrapMetrics row={r} {...scrap} />}
              </li>
            );
          })}
        </ul>
      )}
      {view === 'scrap' && rows.length > 0 && (
        <span className="dh-legend">
          <span><i className="dh-legend__bar" style={{ background: token.colorPrimary }} />Part Rejection</span>
          <span><i className="dh-legend__bar" style={{ background: token.colorWarning }} />Cutting Scrap</span>
        </span>
      )}
    </SectionCard>
  );
};

function DepartmentTrack({ children }: React.PropsWithChildren) {
  const { token } = theme.useToken();
  return (
    <span className="dh-bar" aria-hidden="true" style={{
      height: 10, borderRadius: 999,
      background: `color-mix(in srgb, ${token.colorText} 7%, transparent)`,
    }}>
      {children}
    </span>
  );
}

function ScrapMetrics({ row, outputKg, rejectedKg }: {
  row: ProductionRow; outputKg: number | null; rejectedKg: number | null;
}) {
  const { token } = theme.useToken();
  return (
    <>
      <span className="dh-depts__qty" style={{
        display: 'flex', flexWrap: 'wrap', gap: `${token.marginXXS}px ${token.marginLG}px`,
        fontVariantNumeric: 'tabular-nums', fontWeight: 600,
      }}>
        <span style={{ color: token.colorPrimary }}>
        Part Rejection: {row.unit !== 'KG' && dual(row.rejected, row.unit, row.paired?.rejectedQty) + ' · '}
          {rejectedKg == null ? '—' : fmtFigure(rejectedKg, 2)} KG ({lossRate(row.rejected, row.actual)})
        </span>
        <span style={{ color: token.colorWarning }}>
          Cutting Scrap: {fmtFigure(row.cuttingKg, 2)} KG ({lossRate(row.cuttingKg, outputKg)})
        </span>
      </span>
      <span className="dh-depts__pct" style={{ fontVariantNumeric: 'tabular-nums' }}>
        {rejectedKg == null ? '—' : fmtFigure(rejectedKg + row.cuttingKg, 2)} KG
      </span>
    </>
  );
}

export default ProductionPerformance;
