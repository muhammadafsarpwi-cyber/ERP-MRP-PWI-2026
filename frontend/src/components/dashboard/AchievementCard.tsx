import React from 'react';
import { EmptyState, SectionCard, SkeletonChart } from './dashboardShared';
import { fmtFigure, fmtInt, fmtPct, ThinBar, toneClass } from './dashboardHomeUi';
import { productionByUnit, productionRows, sumKg } from './productionUnits';
import type { ProductionSummary } from '../../services/dashboardService';

interface AchievementCardProps {
  data: ProductionSummary | null;
  loading: boolean;
}

/** Actual against target for the period, one row per unit, plus scrap and running time. */
const AchievementCard: React.FC<AchievementCardProps> = ({ data, loading }) => {
  const units = productionByUnit(data);

  if (!data || units.length === 0) {
    return (
      <SectionCard title="Achievement">
        {loading ? <SkeletonChart height={240} /> : <EmptyState title="No output or target recorded in this period" />}
      </SectionCard>
    );
  }

  const rejectionKg = sumKg(productionRows(data).map(row => row.rejectedKg));
  const running = Number(data.summary.totalRunningHours) || 0;
  const downtime = Number(data.summary.totalDowntimeHours) || 0;

  return (
    <SectionCard title="Achievement">
      <div className="dh-achievement">
        {units.map((u) => (
          <div key={u.unit} className="dh-achievement__unit">
            <span className={`dh-figure ${toneClass(u.pct, u.target > 0)}`}>
              {u.target > 0 ? fmtPct(u.pct) : '—'} <small>of {u.unit} target</small>
            </span>
            <ThinBar pct={u.pct} />
            <span className="dh-muted">{fmtInt(u.actual)} of {fmtInt(u.target)} {u.unit}</span>
          </div>
        ))}
        <dl className="dh-list">
          <div><dt>Part Rejection</dt><dd>{rejectionKg == null ? 'Unavailable' : `${fmtFigure(rejectionKg)} KG`}</dd></div>
          <div><dt>Cutting Scrap</dt><dd>{fmtFigure(data.summary.processCuttingScrap ?? 0)} KG</dd></div>
          <div title={`${fmtFigure(running)} h running, ${fmtFigure(downtime)} h down`}>
            <dt>Running Time</dt>
            <dd>{running + downtime > 0 ? fmtPct((running / (running + downtime)) * 100) : '—'}</dd>
          </div>
        </dl>
      </div>
    </SectionCard>
  );
};

export default AchievementCard;
