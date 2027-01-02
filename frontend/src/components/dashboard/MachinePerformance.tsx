import { amount, dual, pairs } from './productionUnits';
import React, { useMemo, useState } from 'react';
import { Button, Segmented, Select, theme } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import { EmptyState, SectionCard, SkeletonRows } from './dashboardShared';
import { fmtFigure, fmtInt, fmtPct, ThinBar, toneClass } from './dashboardHomeUi';
import type { ProductionUnit } from './productionUnits';
import type { MachinePerformanceItem } from '../../services/dashboardService';

interface MachinePerformanceProps {
  items: MachinePerformanceItem[];
  /** Unit each department records its output in. */
  unitByDepartment?: Map<string, ProductionUnit>;
  loading: boolean;
  nav: (path: string) => void;
}

const ALL = 9999;
const TOP_OPTIONS = [...[5, 8, 10, 15, 20].map((n) => ({ value: n, label: `${n} machines` })), { value: ALL, label: 'All' }];

const MachinePerformance: React.FC<MachinePerformanceProps> = ({ items, unitByDepartment, loading, nav }) => {
  const { token } = theme.useToken();
  const [lowest, setLowest] = useState(false);
  const [topCount, setTopCount] = useState<number>(8);
  const ranked = useMemo(
    () => items.filter(m => m.entryCount > 0 && m.targetQuantity > 0 && Number.isFinite(m.avgAchievement))
      .sort((a, b) => (lowest ? 1 : -1) * (a.avgAchievement - b.avgAchievement)
        || a.machineCode.localeCompare(b.machineCode, 'en', { numeric: true }))
      .slice(0, topCount),
    [items, topCount, lowest],
  );

  return (
    <SectionCard
      title="Machine Performance"
      subtitle={items.length > 0 ? `${ranked.length} of ${items.length} by achievement` : undefined}
      extra={
        <span className="dh-actions">
          <Select size="small" aria-label="Machines shown" value={topCount} onChange={setTopCount} options={TOP_OPTIONS} popupMatchSelectWidth={false} />
          <Button size="small" type="link" className="dh-link" onClick={() => nav('/master-data/machines')}>View All <RightOutlined /></Button>
        </span>
      }
    >
      <div style={{ overflowX: 'auto', marginBottom: token.marginSM }}>
        <Segmented size="small" aria-label="Rank machines by achievement" value={lowest ? 'low' : 'high'}
          options={[{ value: 'high', label: 'Top Performers' }, { value: 'low', label: 'Needs Attention (Lowest)' }]}
          onChange={value => setLowest(value === 'low')} />
      </div>
      {loading && items.length === 0 ? (
        <SkeletonRows rows={Math.min(topCount, 8)} />
      ) : ranked.length === 0 ? (
        <EmptyState title="No machines with recorded entries and a target" />
      ) : (
        <ul className={`dh-rows${topCount > 8 ? ' dh-rows--scroll' : ''}`}>
          {ranked.map((m) => {
            const pct = Number.isFinite(m.avgAchievement) ? m.avgAchievement : 0;
            const run = Number(m.runningHours) || 0;
            const down = Number(m.downtimeHours) || 0;
            const q = pairs(m);
            const unit = unitByDepartment?.get(m.departmentName ?? '') ??
                (q?.actual?.meters || q?.target?.meters ? 'M' : q?.actual?.kg || q?.target?.kg ? 'KG' : 'PCS');
            return (
              <li key={m.id}>
                <button type="button" className="dh-row dh-row--machine" title={m.machineName} onClick={() => nav('/production/machines')}>
                  <span className="dh-row__main">
                    <strong>{m.machineCode}</strong>
                    <span className="dh-muted">{m.departmentName ?? m.machineName}</span>
                  </span>
                  <ThinBar pct={pct} />
                  <span className={`dh-depts__pct ${toneClass(pct, m.targetQuantity > 0)}`}>{m.targetQuantity > 0 ? fmtPct(pct) : '—'}</span>
                  <span className="dh-row__side" style={{ whiteSpace: 'normal' }}>
                      <strong>{fmtFigure(run, 2)}h run · <span style={{ color: down ? token.colorWarningText : token.colorTextSecondary }}>{fmtFigure(down, 2)}h down</span></strong>
                      {run + down > 0 && <span aria-hidden style={{ height: 4, background: token.colorWarning, borderRadius: 4, overflow: 'hidden' }}>
                        <span style={{ display: 'block', height: '100%', background: token.colorSuccess, width: 100 * run / (run + down) + '%' }} />
                      </span>}
                      <span>{dual(amount(q?.actual, unit, m.actualQuantity), unit, q?.actual)} of {dual(amount(q?.target, unit, m.targetQuantity), unit, q?.target)}</span>
                      <span className="dh-muted">{dual(amount(q?.rejectedQty, unit, m.scrapQuantity), unit, q?.rejectedQty)} rejected · {fmtFigure(m.processScrapKg ?? 0)} KG process scrap · {fmtInt(m.entryCount)} entries</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
};

export default MachinePerformance;
