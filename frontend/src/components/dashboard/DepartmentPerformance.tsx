import { amount, dual, variance, pairs, quantityParts, rejectedAmount, type ProductionPairs } from './productionUnits';
import React, { useMemo, useState } from 'react';
import { Button, Dropdown, theme } from 'antd';
import { MoreOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { achLevel, SectionCard, SkeletonRows, EmptyState } from './dashboardShared';
import { fmtFigure, fmtPct, ReportActions, ThinBar, toneClass, type ReportScope } from './dashboardHomeUi';
import { departmentUnit, isSpokeScope, isStoreDepartment, SPOKE_DIVISION_ID } from './productionUnits';
import { stageRank } from '../dashboard2027/dashboard2027Data';
import type { ProductionSummary } from '../../services/dashboardService';
import { hasRawWord, isRawMaterialName } from '../../utils/rawMaterialName';

interface DepartmentPerformanceProps {
  data: ProductionSummary | null;
  loading: boolean;
  nav?: (path: string, state?: any) => void;
  reportScope: ReportScope;
  divisionId?: string;
  divisionCode?: string;
}

interface ScorecardDeptRow {
  paired?: ProductionPairs;
  processKg?: number;
  id: string;
  name: string;
  poCode?: string;
  netQuantity?: number;
  divisionId?: string | null;
  reportingUom: string;
  secondaryUom: string;
  enableConversionBridge: boolean;
  avgWeightPerMeter: number;
  avgWeightPerPiece: number;
  target: number;
  actual: number;
  actualPcs: number;
  actualKg: number;
  scrapPcs: number;
  scrapPcsPct: number;
  scrapKg: number;
  scrapKgPct: number;
  scrapPct: number;
  runningHours: number;
  downHours: number;
  totalHours: number;
  runningPct: number;
  downPct: number;
  otHours: number;
  eff: number;
}

const CANONICAL_SPOKE_DEPARTMENTS = [
  { name: 'Raw Material (RM)', id: 'f8312f0c-ba1e-401a-80cd-43d6b5cc8c05' },
  { name: 'Straightener', id: 'd3000000-0000-0000-0000-000000000001' },
  { name: 'Swagging', id: 'd3000000-0000-0000-0000-000000000002' },
  { name: 'Spoke', id: 'd3000000-0000-0000-0000-000000000003' },
  { name: 'Spoke Plating', id: 'd3000000-0000-0000-0000-000000000006' },
  { name: 'Spoke Packing', id: 'd3000000-0000-0000-0000-000000000008' },
  { name: 'Nipple Packing', id: 'fd474329-e796-4343-831b-f95a9add41f0' },
];

interface UnitFigure { value: number; unit: string; also?: string }

const METRE_UOMS = ['M', 'MTR', 'METER', 'METRE'];
const isMetres = (uom: string): boolean => METRE_UOMS.includes((uom || '').toUpperCase());
const isKilograms = (uom: string): boolean => (uom || '').toUpperCase() === 'KG';

/** Quantity in the department's reporting unit, with its second unit when the master defines one. */
function toUnitFigure(qty: number, d: ScorecardDeptRow, field: 'actual' | 'target' = 'actual'): UnitFigure {
  const unit = isMetres(d.reportingUom) ? 'M' : d.reportingUom.toUpperCase();
  const value = unit === 'GRS' ? qty / 144 : qty;
  const also = quantityParts(value, unit, d.paired?.[field]).note;
  if (unit === 'KG' && isMetres(d.secondaryUom) && d.avgWeightPerMeter > 0) {
    return { value, unit, also: dual(qty / d.avgWeightPerMeter, 'M') };
  }
  const weight = unit === 'M' && isKilograms(d.secondaryUom) ? dual(qty * d.avgWeightPerMeter, 'KG') : '';
  return { value, unit, also: [also, weight].filter(Boolean).join(' · ') };
}

const DepartmentPerformance: React.FC<DepartmentPerformanceProps> = ({
  data,
  loading,
  nav,
  reportScope,
  divisionId,
  divisionCode,
}) => {
  const { token } = theme.useToken();
  const [expanded, setExpanded] = useState(false);
  const defaultNavigate = useNavigate();
  const doNavigate = nav ?? defaultNavigate;

  const deptMatrix = useMemo<ScorecardDeptRow[]>(() => {
    const rawDepts = data?.departments ?? [];

    const mapRow = (d: any): ScorecardDeptRow => {
      const name = d.departmentName || d.name || 'Unknown';
      const nameLower = name.toLowerCase();
      let reportingUom = d.reportingUom || 'PCS';
      let secondaryUom = d.secondaryUom || 'NONE';
      if (nameLower.includes('plat') && (nameLower.includes('spoke') || !nameLower.includes('nipple'))) {
        reportingUom = 'GRS';
        secondaryUom = 'PCS';
      } else if (nameLower.includes('raw material') || isRawMaterialName(nameLower) || nameLower.includes('spi stores')) {
        reportingUom = 'KG';
        secondaryUom = 'NONE';
      }
      const enableConversionBridge = Boolean(d.enableConversionBridge);
      const avgWeightPerMeter = Number(d.avgWeightPerMeter) || 0.035;
      const avgWeightPerPiece = Number(d.avgWeightPerPiece) || 0.008;

      const paired = pairs(d);
      const physicalUnit = isKilograms(reportingUom) ? 'KG' : departmentUnit(d);
      const target = amount(paired?.target, physicalUnit, Number(d.targetQuantity || 0));
      const actual = amount(paired?.actual, physicalUnit, Number(d.actualQuantity || 0));

      // Cable Packing is set up in PCS but records metres.
      if (reportingUom.toUpperCase() === 'PCS') reportingUom = departmentUnit(d);
      const isWeightBased = isKilograms(reportingUom);
      const unitWeight = isMetres(reportingUom) ? avgWeightPerMeter : avgWeightPerPiece;

      // ── Good Production in PCS and KG ──
      const actualPcs = isWeightBased ? 0 : actual;
      const actualKg = isWeightBased
        ? actual
        : Math.round(actual * unitWeight * 10) / 10;

      // ── Scrap / Rejection in PCS ──
      const scrapPcs = isWeightBased
        ? 0
        : rejectedAmount(d, physicalUnit);
      // Rejection % strictly calculated against production PCS
      const scrapPcsPct = actualPcs > 0 ? Math.round((scrapPcs / actualPcs) * 10000) / 100 : 0.0;

      // ── Scrap / Rejection in KG ──
      const processKg = Number(d.processScrapKg ?? d.processCuttingScrap ?? 0);
      const rejectionKg = paired?.productRejectionKg ?? (isWeightBased ? Number(d.scrapQuantity || 0)
        : isMetres(reportingUom) ? scrapPcs * (Number(d.rejectedWeightPerMeter) || unitWeight)
        : Number(d.productRejectionKg ?? scrapPcs * unitWeight));
      const scrapKg = processKg + rejectionKg;
      // Scrap % strictly calculated against production KG
      const scrapKgPct = actualKg > 0 ? Math.round((scrapKg / actualKg) * 10000) / 100 : 0.0;

      const runningHours = Math.round(Number(d.runningHours || 0) * 10) / 10;
      const downHours = Math.round(Number(d.downtimeHours || 0) * 10) / 10;
      const totalHours = Math.round((runningHours + downHours) * 10) / 10;
      const runningPct = totalHours > 0 ? Math.round((runningHours / totalHours) * 1000) / 10 : 0.0;
      const downPct = totalHours > 0 ? Math.round((downHours / totalHours) * 1000) / 10 : 0.0;
      const otHours = Math.round(Number(d.overtimeHours || 0) * 10) / 10;
      const eff = target > 0 ? Math.round((actual / target) * 1000) / 10 : 0.0;

      return {
        paired, processKg,
        id: d.departmentId || d.id,
        name,
        divisionId: d.divisionId,
        reportingUom,
        secondaryUom,
        enableConversionBridge,
        avgWeightPerMeter,
        avgWeightPerPiece,
        target,
        actual,
        actualPcs,
        actualKg,
        scrapPcs,
        scrapPcsPct,
        scrapKg,
        scrapKgPct,
        scrapPct: isWeightBased ? scrapKgPct : scrapPcsPct,
        runningHours,
        downHours,
        totalHours,
        runningPct,
        downPct,
        otHours,
        eff,
        poCode: (d as any).poCode,
        netQuantity: Number((d as any).netQuantity || 0),
      };
    };

    const isSpokeDivision = isSpokeScope(divisionId, divisionCode);

    if (isSpokeDivision) {
      // Keep the canonical stages first, then include any additional reported departments.
      const resultRows: ScorecardDeptRow[] = [];

      for (const c of CANONICAL_SPOKE_DEPARTMENTS) {
        const cLower = c.name.toLowerCase();
        const match = rawDepts.find((d) => {
          const dName = (d.departmentName || '').trim().toLowerCase();
          if (d.departmentId === c.id) return true;
          if (dName === cLower) return true;
          if (hasRawWord(cLower) && (isRawMaterialName(dName) || dName.includes('spi stores') || d.departmentId === 'f8312f0c-ba1e-401a-80cd-43d6b5cc8c05')) return true;
          if (cLower === 'swagging' && (dName === 'swaging' || dName.includes('swag'))) return true;
          if (cLower === 'nipple packing' && dName.includes('nipple pack')) return true;
          if (cLower === 'spoke packing' && (dName.includes('spoke pack') || dName === 'packing' || dName === 'hand packing')) return true;
          return false;
        });

        if (match) {
          resultRows.push(mapRow(match));
        } else {
          resultRows.push(
            mapRow({
              departmentId: c.id,
              departmentName: c.name,
              divisionId: SPOKE_DIVISION_ID,
              reportingUom: hasRawWord(c.name) ? 'KG' : 'GRS',
              secondaryUom: hasRawWord(c.name) ? 'NONE' : 'PCS',
              enableConversionBridge: true,
              targetQuantity: 0,
              actualQuantity: 0,
              scrapQuantity: 0,
              runningHours: 0,
              downtimeHours: 0,
              achievementPercentage: 0,
            }),
          );
        }
      }

      for (const d of rawDepts) {
        if ((!d.divisionId || d.divisionId === divisionId) && !resultRows.some(row => row.id === d.departmentId)) {
          resultRows.push(mapRow(d));
        }
      }
      return resultRows;
    }

    if (divisionId) {
      // Specific other division (e.g., CCD): Strictly filter where division_id matches
      const filtered = rawDepts.filter((d) =>
        d.divisionId === divisionId || (!d.divisionId && !isStoreDepartment(d.departmentName)));
      const storesFirst = (d: ScorecardDeptRow) => (isStoreDepartment(d.name) ? -1 : stageRank(d.name));
      return filtered.map(mapRow).sort((x, y) => storesFirst(x) - storesFirst(y));
    }

    // All Divisions: Show canonical Spoke operations first, then append other active divisions
    const resultRows: ScorecardDeptRow[] = [];
    for (const c of CANONICAL_SPOKE_DEPARTMENTS) {
      const cLower = c.name.toLowerCase();
      const match = rawDepts.find((d) => {
        const dName = (d.departmentName || '').trim().toLowerCase();
        return d.departmentId === c.id || dName === cLower || (cLower === 'swagging' && dName.includes('swag'));
      });
      if (match) resultRows.push(mapRow(match));
    }
    const rest = [...rawDepts].sort((x, y) => stageRank(x.departmentName || '') - stageRank(y.departmentName || ''));
    for (const d of rest) {
      const alreadyIn = resultRows.some((r) => r.id === d.departmentId);
      if (!alreadyIn) {
        resultRows.push(mapRow(d));
      }
    }
    return resultRows;
  }, [data, divisionId, divisionCode]);

  const shortcuts = (d: ScorecardDeptRow): Array<{ label: string; go: () => void }> => {
    if (isRawMaterialName(d.name)) {
      return [
        { label: 'Receipts', go: () => doNavigate('/production/receiving') },
        { label: 'Report', go: () => doNavigate('/production/receiving-report') },
        { label: 'Returns', go: () => doNavigate('/production/returns') },
      ];
    }
    const openTab = (activeTab: string) => () => doNavigate('/production/entries', { state: { departmentId: d.id, activeTab } });
    return [
      { label: 'Entries', go: /pack/i.test(d.name) ? () => doNavigate('/production/packing-entries') : openTab('entries') },
      { label: 'Overtime', go: openTab('overtime') },
      { label: 'Rejection', go: openTab('scrap') },
    ];
  };

  const buildReport = () => {
    const section = (title: string, rows: ScorecardDeptRow[]) => ({
      title,
      columns: [
        { title: 'Department' },
        { title: 'Unit' },
        { title: 'Target', format: 'qty' as const, total: 'unit' as const, unitColumn: 1 },
        { title: 'Good Production', format: 'qty' as const, total: 'unit' as const, unitColumn: 1 },
        { title: 'Achievement', format: 'pct' as const },
        { title: 'Rejected Qty', format: 'qty' as const },
        { title: 'Rejected Unit' },
        { title: 'Scrap (KG)', format: 'qty' as const, total: 'sum' as const },
        { title: 'Running (h)', format: 'qty' as const, total: 'sum' as const },
        { title: 'Down (h)', format: 'qty' as const, total: 'sum' as const },
        { title: 'Overtime (h)', format: 'qty' as const, total: 'sum' as const },
        { title: 'Target with equivalents' }, { title: 'Output with equivalents' },
        { title: 'Rejected with equivalents' }, { title: 'Process scrap (KG)', format: 'qty' as const },
      ],
      rows: rows.map((d) => {
        const target = toUnitFigure(d.target, d, 'target');
        const weighed = isKilograms(d.reportingUom);
        return [
          d.name, target.unit, target.value, toUnitFigure(d.actual, d).value, d.target > 0 ? d.eff : '',
          weighed ? '' : d.scrapPcs, weighed ? '' : isMetres(d.reportingUom) ? 'M' : 'PCS',
          d.paired?.rejectionWeightAvailable === false ? '' : d.scrapKg, d.runningHours, d.downHours, d.otHours,
          dual(target.value, target.unit, d.paired?.target),
          dual(toUnitFigure(d.actual, d).value, target.unit, d.paired?.actual),
          weighed ? '' : dual(d.scrapPcs, isMetres(d.reportingUom) ? 'M' : 'PCS', d.paired?.rejectedQty), d.processKg ?? 0,
        ];
      }),
    });
    // Receipts and output are different things, so they never share a total.
    return {
      tabTitle: 'Department Performance',
      sections: [
        section('Production Departments', deptMatrix.filter((d) => !isStoreDepartment(d.name))),
        section('Raw Material Receipts', deptMatrix.filter((d) => isStoreDepartment(d.name))),
      ].filter((x) => x.rows.length > 0),
    };
  };

  const activeTiles = deptMatrix.filter(d => d.target > 0 || d.actual !== 0);

  const quantity = (f: UnitFigure) => (
    <td className="is-num dh-dept-metric">
      {fmtFigure(f.value, 2)} <small>{f.unit}</small>
      {f.also && <small className="dh-sub">{f.also}</small>}
    </td>
  );

  return (
    <SectionCard
      className="dh-flush"
      title="Department Performance"
      scope="Selected Period"
      extra={<ReportActions build={buildReport} scope={reportScope} disabled={deptMatrix.length === 0} />}
    >
      {loading && !data ? (
        <SkeletonRows rows={6} />
      ) : deptMatrix.length === 0 ? (
        <EmptyState title="No departments for this selection" />
      ) : (
        <>
          <div style={{ padding: token.paddingSM, containerType: 'inline-size' }}>
            {activeTiles.length === 0 && <EmptyState title="No targets or production in this period" />}
            <div aria-label="Department achievement and variance" role="list" className="dh-achievement-tiles" style={{
              display: 'grid', gridAutoRows: '1fr', alignItems: 'stretch', gap: token.marginXS,
              fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
            }}>
              {activeTiles.map(d => {
                const level = d.target > 0 ? achLevel(d.eff) : null;
                const color = !level ? token.colorTextSecondary : level === 'low' ? token.colorErrorText
                  : level === 'medium' ? token.colorWarningText : token.colorSuccessText;
                const unit = isMetres(d.reportingUom) ? 'M' : isKilograms(d.reportingUom) ? 'KG' : 'PCS';
                const loss = [
                  d.scrapPcs > 0 && dual(d.scrapPcs, unit, d.paired?.rejectedQty) + ' rejected',
                  unit === 'KG' && d.scrapKg > 0 && dual(d.scrapKg, 'KG') + (isStoreDepartment(d.name) ? ' returned' : ' scrap'),
                  unit !== 'KG' && !!d.processKg && dual(d.processKg, 'KG') + ' process scrap',
                ].filter(Boolean).join(' · ');
                return (
                  <div key={d.id} role="listitem" style={{
                    padding: token.paddingSM, borderRadius: token.borderRadiusLG, minWidth: 0,
                    border: `1px solid color-mix(in srgb, ${color} 22%, ${token.colorBorderSecondary})`,
                    background: `color-mix(in srgb, ${color} ${level === 'low' ? 11 : 5}%, ${token.colorBgContainer})`,
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: token.marginXS }}>
                      <strong style={{ overflowWrap: 'anywhere' }}>{d.name}</strong>
                      <strong style={{ color, fontSize: token.fontSizeLG, whiteSpace: 'nowrap' }}>{level ? fmtPct(d.eff) : '—'}</strong>
                    </div>
                    <div style={{ height: 5, background: token.colorFillSecondary, borderRadius: 5, marginBlock: token.marginXS }}>
                      <div style={{ background: color, height: '100%', width: Math.max(0, Math.min(100, d.eff)) + '%', borderRadius: 5 }} />
                    </div>
                    <div style={{ fontSize: token.fontSizeSM }}>
                      {level ? (d.actual > d.target ? '+' : '') + variance(d.actual, d.target, unit, d.paired) + ' vs target' : 'No target set'}
                    </div>
                    {loss && <span style={{
                      display: 'inline-block', marginTop: token.marginXS, paddingInline: token.paddingXXS,
                      background: token.colorWarningBg, color: token.colorWarningText, fontSize: token.fontSizeSM,
                      borderRadius: token.borderRadiusSM, border: `1px solid ${token.colorWarningBorder}`,
                    }}>{loss}</span>}
                  </div>
                );
              })}
            </div>
            <Button size="small" style={{ marginTop: token.marginSM }} aria-expanded={expanded}
              onClick={() => setExpanded(value => !value)}>{expanded ? 'Hide Table' : 'Show Detailed Table'}</Button>
          </div>
          {expanded && <div className="dh-table-wrap">
          <table className="dh-table">
            <thead>
              <tr>
                <th>Department</th>
                <th className="is-num">Target</th>
                <th className="is-num">Good Production</th>
                <th className="is-num">Achievement</th>
                <th className="is-num">Rejection</th>
                <th className="is-num">Scrap</th>
                <th className="is-num">Running / Down</th>
                <th className="is-num">Overtime</th>
                <th>Open</th>
              </tr>
            </thead>
            <tbody>
              {deptMatrix.map((d) => {
                const weighed = isKilograms(d.reportingUom);
                const actions = shortcuts(d);
                return (
                  <tr key={d.id}>
                    <td className="dh-stage">
                      <span className="dh-strong">{d.name}</span>
                      {d.poCode && <small className="dh-sub">PO {d.poCode}</small>}
                    </td>
                    {quantity(toUnitFigure(d.target, d, 'target'))}
                    {quantity(
                      {
                        ...toUnitFigure(d.actual, d),
                        ...(d.netQuantity && d.netQuantity !== d.actual ? { also: `Net ${fmtFigure(d.netQuantity)} KG` } : {}),
                      },
                    )}
                    <td className="is-num">
                      <span className="dh-score"><ThinBar pct={d.eff} />
                        <span className={toneClass(d.eff, d.target > 0)}>{d.target > 0 ? fmtPct(d.eff) : '—'}</span>
                      </span>
                    </td>
                    <td className="is-num dh-dept-metric">
                      {weighed ? '—' : (
                        <>
                        {dual(d.scrapPcs, isMetres(d.reportingUom) ? 'M' : 'PCS', d.paired?.rejectedQty)}
                          <small className="dh-sub">{fmtFigure(d.scrapPcsPct, 2)}%</small>
                        </>
                      )}
                    </td>
                    <td className="is-num dh-dept-metric" title={isStoreDepartment(d.name) ? 'Returned to supplier' : undefined}>
                      {d.paired?.rejectionWeightAvailable === false ? 'Weight unavailable' : <>{fmtFigure(d.scrapKg, 2)} <small>KG</small></>}
                      {!!d.processKg && <small className="dh-sub">Process scrap {fmtFigure(d.processKg, 2)} KG</small>}
                      {d.paired?.rejectionWeightAvailable !== false && <small className="dh-sub">{fmtFigure(d.scrapKgPct, 2)}%{isStoreDepartment(d.name) ? ' returned' : ''}</small>}
                    </td>
                    <td className="is-num dh-dept-metric">
                      {fmtFigure(d.runningHours)} / {fmtFigure(d.downHours)} <small>h</small>
                      <small className="dh-sub">{d.totalHours > 0 ? `${fmtPct(d.runningPct)} running` : 'No hours recorded'}</small>
                    </td>
                    <td className="is-num">{fmtFigure(d.otHours)} <small>h</small></td>
                    <td>
                      <Button type="link" size="small" onClick={actions[0].go}>{actions[0].label}</Button>
                      <Dropdown
                        trigger={['click']}
                        menu={{ items: actions.map(({ label, go }) => ({ key: label, label, onClick: go })) }}
                      >
                        <Button type="link" size="small" title="Open department actions" aria-label={`Open ${d.name} actions`}>
                          <MoreOutlined />
                        </Button>
                      </Dropdown>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>}
        </>
      )}
    </SectionCard>
  );
};

export default DepartmentPerformance;
