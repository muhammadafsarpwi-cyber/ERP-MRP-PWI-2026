import React, { useMemo } from 'react';
import { Button, Dropdown } from 'antd';
import { MoreOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { SectionCard, SkeletonRows, EmptyState } from './dashboardShared';
import { fmtFigure, fmtInt, fmtPct, ReportActions, ThinBar, toneClass, type ReportScope } from './dashboardHomeUi';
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
function toUnitFigure(qty: number, d: ScorecardDeptRow): UnitFigure {
  const reporting = (d.reportingUom || 'PCS').toUpperCase();
  const secondary = (d.secondaryUom || 'NONE').toUpperCase();
  if (reporting === 'GRS') return { value: qty / 144, unit: 'GRS', also: `${fmtInt(qty)} PCS` };
  if (isKilograms(reporting)) {
    return { value: qty, unit: 'KG', also: isMetres(secondary) ? `${fmtInt(qty / d.avgWeightPerMeter)} M` : undefined };
  }
  if (isMetres(reporting)) {
    return { value: qty, unit: 'M', also: isKilograms(secondary) ? `${fmtFigure(qty * d.avgWeightPerMeter)} KG` : undefined };
  }
  return { value: qty, unit: reporting };
}

/** Production line a row belongs to, or null when it is not a stage on a line. */
const lineOf = (d: ScorecardDeptRow): 'spoke' | 'cable' | null => {
  if (isStoreDepartment(d.name) || /nipple/i.test(d.name)) return null;
  const rank = stageRank(d.name);
  if (rank >= 10) return null;
  if (d.divisionId === SPOKE_DIVISION_ID) return 'spoke';
  return d.divisionId || rank >= 5 ? 'cable' : 'spoke';
};

/** Position on the wire: it runs from the first stage of a line to its last. */
const wireOf = (rows: ScorecardDeptRow[], i: number): string => {
  const line = lineOf(rows[i]);
  if (!line) return '';
  const before = i > 0 && lineOf(rows[i - 1]) === line;
  const after = i < rows.length - 1 && lineOf(rows[i + 1]) === line;
  return ` dh-wire${before ? ' dh-wire--in' : ''}${after ? ' dh-wire--out' : ''}`;
};

const DepartmentPerformance: React.FC<DepartmentPerformanceProps> = ({
  data,
  loading,
  nav,
  reportScope,
  divisionId,
  divisionCode,
}) => {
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

      const target = Number(d.targetQuantity || 0);
      const actual = Number(d.actualQuantity || 0);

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
        : Math.round(Number(d.productRejectionPieces ?? d.productRejection ?? d.scrapQuantity ?? 0));
      // Rejection % strictly calculated against production PCS
      const scrapPcsPct = actualPcs > 0 ? Math.round((scrapPcs / actualPcs) * 10000) / 100 : 0.0;

      // ── Scrap / Rejection in KG ──
      let scrapKg = 0;
      if (isWeightBased) {
        scrapKg = Math.round(Number(d.scrapQuantity || 0) * 10) / 10;
      } else {
        const procCuttingScrap = Number(d.processCuttingScrap ?? d.processScrapKg ?? 0);
        const partRejKg = isMetres(reportingUom)
          ? scrapPcs * unitWeight
          : Number(d.productRejectionKg ?? (scrapPcs * unitWeight));
        scrapKg = Math.round((procCuttingScrap + partRejKg) * 10) / 10;
      }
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
      // STRICT ALLOCATION: Render ONLY the canonical Spoke Division stages in strict manufacturing order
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

      // Hide all unmapped department rows instantly!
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
      ],
      rows: rows.map((d) => {
        const target = toUnitFigure(d.target, d);
        const weighed = isKilograms(d.reportingUom);
        return [
          d.name, target.unit, target.value, toUnitFigure(d.actual, d).value, d.target > 0 ? d.eff : '',
          weighed ? '' : d.scrapPcs, weighed ? '' : isMetres(d.reportingUom) ? 'M' : 'PCS',
          d.scrapKg, d.runningHours, d.downHours, d.otHours,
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

  const quantity = (f: UnitFigure, strong: boolean) => (
    <td className="is-num">
      <span className={strong ? 'dh-strong' : undefined}>{fmtFigure(f.value, f.unit === 'KG' ? 1 : 0)} <small>{f.unit}</small></span>
      {f.also && <small className="dh-sub">{f.also}</small>}
    </td>
  );

  return (
    <SectionCard
      className="dh-flush"
      title="Department Performance"
      subtitle="In floor order"
      extra={<ReportActions build={buildReport} scope={reportScope} disabled={deptMatrix.length === 0} />}
    >
      {loading && !data ? (
        <SkeletonRows rows={6} />
      ) : deptMatrix.length === 0 ? (
        <EmptyState title="No departments for this selection" />
      ) : (
        <div className="dh-table-wrap">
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
              {deptMatrix.map((d, i) => {
                const weighed = isKilograms(d.reportingUom);
                const actions = shortcuts(d);
                return (
                  <tr key={d.id}>
                    <td className={`dh-stage${wireOf(deptMatrix, i)}`}>
                      <span className="dh-strong">{d.name}</span>
                      {d.poCode && <small className="dh-sub">PO {d.poCode}</small>}
                    </td>
                    {quantity(toUnitFigure(d.target, d), false)}
                    {quantity(
                      {
                        ...toUnitFigure(d.actual, d),
                        ...(d.netQuantity && d.netQuantity !== d.actual ? { also: `Net ${fmtFigure(d.netQuantity)} KG` } : {}),
                      },
                      true,
                    )}
                    <td className="is-num">
                      <span className={toneClass(d.eff, d.target > 0)}>{d.target > 0 ? fmtPct(d.eff) : '—'}</span>
                      <ThinBar pct={d.eff} />
                    </td>
                    <td className="is-num">
                      {weighed ? '—' : (
                        <>
                          {fmtInt(d.scrapPcs)} <small>{isMetres(d.reportingUom) ? 'M' : 'PCS'}</small>
                          <small className="dh-sub">{fmtFigure(d.scrapPcsPct, 2)}%</small>
                        </>
                      )}
                    </td>
                    <td className="is-num" title={isStoreDepartment(d.name) ? 'Returned to supplier' : undefined}>
                      {fmtFigure(d.scrapKg)} <small>KG</small>
                      <small className="dh-sub">{fmtFigure(d.scrapKgPct, 2)}%{isStoreDepartment(d.name) ? ' returned' : ''}</small>
                    </td>
                    <td className="is-num">
                      {fmtFigure(d.runningHours)} / {fmtFigure(d.downHours)} <small>h</small>
                      <small className="dh-sub">{d.totalHours > 0 ? `${fmtPct(d.runningPct)} running` : 'No hours recorded'}</small>
                    </td>
                    <td className="is-num">{fmtFigure(d.otHours)} <small>h</small></td>
                    <td>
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
        </div>
      )}
    </SectionCard>
  );
};

export default DepartmentPerformance;
