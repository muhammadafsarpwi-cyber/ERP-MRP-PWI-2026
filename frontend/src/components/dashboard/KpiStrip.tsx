import React from 'react';
import { DATE_RANGE_PRESET_OPTIONS, type DateRangePreset } from './dashboardShared';
import { fmtFigure, fmtInt, fmtPct, toneClass } from './dashboardHomeUi';
import { percentOf } from './productionUnits';
import type { DashboardSummary, ExecutiveKpis, ExecutiveUnitTotals } from '../../services/dashboardService';

interface KpiStripProps {
  kpis: ExecutiveKpis | null;
  /** Fallback for Low Stock / Open POs when the executive endpoint is unavailable. */
  summary: DashboardSummary | null;
  loading: boolean;
  dateRangePreset: DateRangePreset;
  divisionLabel?: string;
  nav: (path: string) => void;
}

interface Figure { value: string; unit: string; note?: string }
interface Fact { text: string; tone?: string }

interface KpiCard {
  key: string;
  label: string;
  /** The first figure is the headline; the rest are other units, side by side. */
  figures: Figure[];
  facts: Fact[];
  nav: string;
  navLabel: string;
}

/** API unit keys → the units people read. */
const UNIT_LABEL: Record<string, string> = { MTR: 'M', COIL: 'Coils' };
const PIECES_PER_GRS = 144;

const presentUnits = (kind: ExecutiveKpis['divisionKind'], ...totals: ExecutiveUnitTotals[]): string[] => {
  const keys = ['PCS', 'MTR', 'COIL', ...totals.flatMap((t) => Object.keys(t))];
  const used = Array.from(new Set(keys)).filter((u) => totals.some((t) => (t[u] ?? 0) !== 0));
  return used.length > 0 ? used : [kind === 'CABLE' ? 'MTR' : 'PCS'];
};

/** Pieces are dispatched and stocked in GRS. Every other unit keeps its own name. */
const dispatchFigure = (key: string, value: number, cartons?: number): Figure =>
  key === 'PCS'
    ? { value: fmtInt(value / PIECES_PER_GRS), unit: 'GRS', note: cartons ? `${fmtInt(cartons)} CTN` : undefined }
    : { value: fmtFigure(value, 0), unit: UNIT_LABEL[key] ?? key };

const plural = (n: number, one: string, many = `${one}s`): string => `${fmtInt(n)} ${n === 1 ? one : many}`;

const buildCards = (k: ExecutiveKpis | null, summary: DashboardSummary | null): KpiCard[] => {
  const kind = k?.divisionKind ?? 'ALL';

  const production = k?.production;
  const produced = production?.units ?? {};
  const producedUnits = presentUnits(
    kind,
    Object.fromEntries(Object.entries(produced).map(([u, v]) => [u, v.actual])),
    Object.fromEntries(Object.entries(produced).map(([u, v]) => [u, v.target])),
  );

  const dispatched = k?.dispatch.dispatched ?? {};
  const ready = k?.dispatch.readyStock ?? {};
  const dispatchUnits = presentUnits(kind, dispatched, ready);

  const created = k?.maintenance.created ?? 0;
  const closed = k?.maintenance.closed ?? 0;
  const openCards = k?.maintenance.open ?? 0;

  const lowItems = k?.lowStock.items ?? summary?.inventory.lowStockItems ?? 0;
  const outOfStock = k?.lowStock.outOfStock ?? 0;

  const openPos = k?.purchaseOrders.open ?? summary?.purchaseOrders.active ?? 0;
  const overduePos = k?.purchaseOrders.overdue ?? 0;

  return [
    {
      key: 'production',
      label: 'Production Output',
      figures: producedUnits.map((u) => ({
        value: fmtInt(produced[u]?.actual ?? 0),
        unit: UNIT_LABEL[u] ?? u,
        note: u === 'PCS' ? `${fmtInt((produced[u]?.actual ?? 0) / PIECES_PER_GRS)} GRS` : undefined,
      })),
      facts: [
        ...producedUnits.map((u) => {
          const target = produced[u]?.target ?? 0;
          const pct = percentOf(produced[u]?.actual ?? 0, target);
          const unit = UNIT_LABEL[u] ?? u;
          return target > 0
            ? { text: `${fmtPct(pct)} of ${fmtInt(target)} ${unit} target`, tone: toneClass(pct) }
            : { text: `No ${unit} target set` };
        }),
        { text: `${plural(production?.itemsProduced ?? 0, 'item')} · ${plural(production?.entries ?? 0, 'entry', 'entries')}` },
      ],
      nav: '/production/dashboard',
      navLabel: 'Production Dashboard',
    },
    {
      key: 'dispatch',
      label: 'Dispatched',
      figures: dispatchUnits.map((u) => dispatchFigure(u, dispatched[u] ?? 0, k?.dispatch.cartons)),
      facts: [
        {
          text: `Ready stock ${dispatchUnits.map((u) => {
            const f = dispatchFigure(u, ready[u] ?? 0);
            return `${f.value}\u00a0${f.unit}`;
          }).join(' · ')}`,
        },
        { text: `${plural(k?.dispatch.customers ?? 0, 'customer')} · ${plural(k?.dispatch.shipments ?? 0, 'shipment')}` },
      ],
      nav: '/sales/dashboard',
      navLabel: 'Sales and Dispatch Dashboard',
    },
    {
      key: 'maintenance',
      label: 'Maintenance Jobs',
      figures: [{ value: fmtInt(created), unit: 'created' }],
      facts: [
        { text: created > 0 ? `${fmtInt(closed)} closed (${fmtPct(k?.maintenance.completionPct ?? 0)})` : `${fmtInt(closed)} closed` },
        { text: `${fmtInt(openCards)} open across all dates` },
      ],
      nav: '/maintenance',
      navLabel: 'Maintenance Dashboard',
    },
    {
      key: 'lowstock',
      label: 'Low Stock',
      figures: [{ value: fmtInt(lowItems), unit: lowItems === 1 ? 'item' : 'items' }],
      facts: [
        outOfStock > 0
          ? { text: `${fmtInt(outOfStock)} out of stock`, tone: 'dh-error' }
          : { text: lowItems > 0 ? 'None out of stock' : 'All items above minimum' },
        ...(k && k.lowStock.bufferPercent > 0 ? [{ text: `Includes ${fmtPct(k.lowStock.bufferPercent)} buffer above minimum` }] : []),
      ],
      nav: '/inventory',
      navLabel: 'Store and Inventory',
    },
    {
      key: 'po',
      label: 'Open Purchase Orders',
      figures: [{ value: fmtInt(openPos), unit: openPos === 1 ? 'order' : 'orders' }],
      facts: [
        overduePos > 0
          ? { text: `${fmtInt(overduePos)} past expected delivery`, tone: 'dh-error' }
          : { text: 'None past expected delivery' },
        { text: `${fmtInt(Math.max(0, openPos - overduePos))} on time` },
      ],
      nav: '/procurement/orders',
      navLabel: 'Purchase Orders',
    },
  ];
};

const KpiStrip: React.FC<KpiStripProps> = ({ kpis, summary, loading, dateRangePreset, divisionLabel, nav }) => {
  if (loading && !kpis) {
    return (
      <div className="dh-kpis" aria-hidden="true">
        {Array.from({ length: 5 }, (_, i) => <div key={i} className="erp-sk dh-kpi-skeleton" />)}
      </div>
    );
  }

  const period = DATE_RANGE_PRESET_OPTIONS.find((o) => o.value === dateRangePreset)?.label ?? 'Selected Period';

  return (
    <div className="dh-kpis" role="list" aria-label={`Key figures, ${divisionLabel ?? 'All Divisions'}, ${period}`}>
      {buildCards(kpis, summary).map((card) => (
        <div key={card.key} role="listitem">
          <button type="button" className="dh-kpi" title={`Open ${card.navLabel}`} onClick={() => nav(card.nav)}>
            <span className="dh-label">{card.label}</span>
            {card.figures.map((f, i) => (
              <span key={f.unit} className={i === 0 ? 'dh-figure' : 'dh-figure dh-figure--next'}>
                {f.value} <small>{f.unit}</small>
                {f.note && <small className="dh-sub">{f.note}</small>}
              </span>
            ))}
            <span className="dh-facts">
              {card.facts.map((fact) => <span key={fact.text} className={fact.tone}>{fact.text}</span>)}
            </span>
          </button>
        </div>
      ))}
    </div>
  );
};

export default KpiStrip;
