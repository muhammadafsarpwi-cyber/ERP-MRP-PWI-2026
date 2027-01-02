import React from 'react';
import { Select } from 'antd';
import { CalendarOutlined, ClockCircleOutlined, BarChartOutlined, InboxOutlined, ShoppingCartOutlined, ToolOutlined, TruckOutlined } from '@ant-design/icons';
import { ScopeBadge, DATE_RANGE_PRESET_OPTIONS, type DateRangePreset } from './dashboardShared';
import { fmtInt, fmtPct, toneClass } from './dashboardHomeUi';
import { CompletionRing, Sparkline, SplitBar, type MarkTone } from './kpiVisuals';
import { dual, pairs, quantityParts, type Paired, percentOf, type ProductionUnit } from './productionUnits';
import { PriorityTierBadge, PRIORITY_TIER_OPTIONS, type PriorityTier } from '../shared/PriorityTier';
import type { DashboardSummary, ExecutiveKpis, ExecutiveUnitTotals, ProductionTrendDay } from '../../services/dashboardService';

interface KpiStripProps {
  kpis: ExecutiveKpis | null;
  showDispatchBacklog?: boolean;
  /** Fallback for Low Stock / Open POs when the executive endpoint is unavailable. */
  summary: DashboardSummary | null;
  /** Daily output already loaded for the charts. */
  trend?: ProductionTrendDay[];
  loading: boolean;
  dateRangePreset: DateRangePreset;
  divisionLabel?: string;
  nav: (path: string) => void;
}

interface Figure {
  value: string;
  unit: string;
  note?: string;
  /** Drawn under this figure, in the same unit. */
  spark?: React.ReactNode;
  bar?: React.ReactNode;
  fact?: Fact;
}
interface Fact { text: string; tone?: string; mark?: MarkTone }
interface StatusPill { text: string; tone: 'success' | 'warning' | 'error' }

interface KpiCard {
  key: string;
  label: string;
  icon: React.ReactNode;
  accent: 'primary' | 'success' | 'warning' | 'error';
  /** The first figure is the headline; the rest are other units, side by side. */
  figures: Figure[];
  /** Beside the headline. */
  aside?: React.ReactNode;
  visual?: React.ReactNode;
  pills?: StatusPill[];
  facts: Fact[];
  nav: string;
  navLabel: string;
}

/** API unit keys → the units people read. */
const UNIT_LABEL: Record<string, string> = { MTR: 'M', COIL: 'Coils' };

const presentUnits = (kind: ExecutiveKpis['divisionKind'], ...totals: ExecutiveUnitTotals[]): string[] => {
  const keys = ['PCS', 'MTR', 'COIL', ...totals.flatMap((t) => Object.keys(t))];
  const used = Array.from(new Set(keys)).filter((u) => totals.some((t) => (t[u] ?? 0) !== 0));
  return used.length > 0 ? used : [kind === 'CABLE' ? 'MTR' : 'PCS'];
};

const dispatchFigure = (key: string, value: number, q?: Paired) =>
  key === 'PCS' ? quantityParts(value / 144, 'GRS', q) : quantityParts(value, UNIT_LABEL[key] ?? key, q);

const plural = (n: number, one: string, many = `${one}s`): string => `${fmtInt(n)} ${n === 1 ? one : many}`;

/** The KPI figures say MTR where the daily series says M. Coils have no daily series. */
const TREND_UNIT: Record<string, ProductionUnit> = { PCS: 'PCS', MTR: 'M', M: 'M', KG: 'KG' };

const buildCards = (k: ExecutiveKpis | null, summary: DashboardSummary | null, trend: ProductionTrendDay[], tier?: PriorityTier): KpiCard[] => {
  const kind = k?.divisionKind ?? 'ALL';

  const production = k?.production;
  const output = pairs(production);
  const sales = pairs<{ dispatched: Paired; readyStock: Paired }>(k?.dispatch);
  const produced = production?.units ?? {};
  const producedUnits = presentUnits(
    kind,
    Object.fromEntries(Object.entries(produced).map(([u, v]) => [u, v.actual])),
    Object.fromEntries(Object.entries(produced).map(([u, v]) => [u, v.target])),
  );

  const trendUnit = TREND_UNIT[producedUnits[0]];
  const daily = trendUnit ? trend.map((d) => Number(d.byUom?.[trendUnit]?.actual) || 0) : [];

  const dispatched = k?.dispatch.dispatched ?? {};
  const ready = k?.dispatch.readyStock ?? {};
  const dispatchUnits = presentUnits(kind, dispatched, ready);

  const created = k?.maintenance.created ?? 0;
  const closed = k?.maintenance.closed ?? 0;
  const openCards = k?.maintenance.open ?? 0;

  const lowStock = (tier && k?.lowStock.byTier?.[tier]) || k?.lowStock;
  const lowItems = lowStock?.items ?? summary?.inventory.lowStockItems ?? 0;
  const outOfStock = lowStock?.outOfStock ?? 0;
  const criticalShown = !tier || tier === 'HIGH_CRITICAL' ? k?.lowStock.byTier?.HIGH_CRITICAL.items ?? 0 : 0;

  const openPos = k?.purchaseOrders.open ?? summary?.purchaseOrders.active ?? 0;
  const overduePos = k?.purchaseOrders.overdue ?? 0;

  return [
    {
      key: 'production',
      label: 'Production Output',
      icon: <BarChartOutlined />,
      accent: 'primary',
      figures: producedUnits.map((u, i) => {
        const actual = produced[u]?.actual ?? 0;
        const target = produced[u]?.target ?? 0;
        const pct = percentOf(actual, target);
        const unit = UNIT_LABEL[u] ?? u;
        return {
          ...quantityParts(actual, unit, output?.actual),
          spark: i === 0 && <Sparkline values={daily} label={`Daily output in ${trendUnit}`} />,
          bar: target > 0 && <SplitBar parts={[{ value: Math.min(actual, target), tone: 'accent' }]} total={target} />,
          fact: target > 0
            ? { text: `${fmtPct(pct)} of ${dual(target, unit, output?.target)} target`, tone: toneClass(pct) }
            : { text: `No ${unit} target set` },
        };
      }),
      facts: [
        { text: `${plural(production?.itemsProduced ?? 0, 'item')} · ${plural(production?.entries ?? 0, 'entry', 'entries')}` },
      ],
      nav: '/production/dashboard',
      navLabel: 'Production Dashboard',
    },
    {
      key: 'dispatch',
      label: 'Dispatched',
      icon: <TruckOutlined />,
      accent: 'success',
      figures: dispatchUnits.map((u) => {
        const inStock = dispatchFigure(u, ready[u] ?? 0, sales?.readyStock);
        return {
          ...dispatchFigure(u, dispatched[u] ?? 0, sales?.dispatched),
          bar: <SplitBar parts={[{ value: dispatched[u] ?? 0, tone: 'accent' }, { value: ready[u] ?? 0, tone: 'soft' }]} />,
          fact: { text: `Ready stock now · ${[inStock.value + ' ' + inStock.unit, inStock.note].filter(Boolean).join(' · ')}`, mark: 'soft' as const },
        };
      }),
      facts: [
        { text: `${plural(k?.dispatch.customers ?? 0, 'customer')} · ${plural(k?.dispatch.shipments ?? 0, 'shipment')}` },
      ],
      nav: '/sales/dashboard',
      navLabel: 'Sales and Dispatch Dashboard',
    },
    {
      key: 'maintenance',
      label: 'Maintenance Jobs',
      icon: <ToolOutlined />,
      accent: 'warning',
      figures: [{ value: fmtInt(created), unit: 'created' }],
      visual: created > 0 && <SplitBar parts={[{ value: Math.min(100, k?.maintenance.completionPct ?? 0), tone: 'accent' }]} total={100} />,
      aside: created > 0 && <CompletionRing pct={k?.maintenance.completionPct ?? 0} text={fmtPct(k?.maintenance.completionPct ?? 0)} />,
      facts: [
        { text: `${fmtInt(closed)} closed`, mark: 'accent' },
        { text: `${fmtInt(openCards)} open across all dates` },
      ],
      nav: '/maintenance',
      navLabel: 'Maintenance Dashboard',
    },
    {
      key: 'lowstock',
      label: 'Low Stock',
      icon: <InboxOutlined />,
      accent: outOfStock > 0 || criticalShown > 0 ? 'error' : lowItems > 0 ? 'warning' : 'success',
      figures: [{ value: fmtInt(lowItems), unit: lowItems === 1 ? 'item' : 'items' }],
      visual: lowItems > 0 && (
        <SplitBar parts={[{ value: outOfStock, tone: 'error' }, { value: Math.max(0, lowItems - outOfStock), tone: 'warning' }]} />
      ),
      pills: lowItems === 0
        ? [{ text: 'All Above Minimum', tone: 'success' }]
        : [
          // Without the executive figures the out-of-stock count is unknown, not zero.
          ...(outOfStock > 0 ? [{ text: `${fmtInt(outOfStock)} Out of Stock`, tone: 'error' as const }] : []),
          ...(k && lowItems > outOfStock ? [{ text: `${fmtInt(lowItems - outOfStock)} Running Low`, tone: 'warning' as const }] : []),
        ],
      facts: [
        ...(k && k.lowStock.bufferPercent > 0 ? [{ text: `${fmtPct(k.lowStock.bufferPercent)} buffer over minimum` }] : []),
      ],
      nav: '/inventory',
      navLabel: 'Store and Inventory',
    },
    {
      key: 'po',
      label: 'Open Purchase Orders',
      icon: <ShoppingCartOutlined />,
      accent: 'primary',
      figures: [{ value: fmtInt(openPos), unit: openPos === 1 ? 'order' : 'orders' }],
      visual: k && openPos > 0 && (
        <SplitBar parts={[{ value: overduePos, tone: 'error' }, { value: Math.max(0, openPos - overduePos), tone: 'success' }]} />
      ),
      pills: k ? [
        ...(overduePos > 0 ? [{ text: `${fmtInt(overduePos)} Past Expected`, tone: 'error' as const }] : []),
        ...(openPos > overduePos ? [{ text: `${fmtInt(openPos - overduePos)} On Time`, tone: 'success' as const }] : []),
      ] : [],
      facts: openPos === 0 ? [{ text: 'No orders waiting for delivery' }] : [],
      nav: '/procurement/orders',
      navLabel: 'Purchase Orders',
    },
  ];
};

const FactLine: React.FC<{ fact: Fact }> = ({ fact }) => (
  <span className={`dh-fact${fact.tone ? ` ${fact.tone}` : ''}`}>
    {fact.mark && <i className={`dh-dot dh-mark--${fact.mark}`} />}{fact.text}
  </span>
);

const lowCountOf = (k: ExecutiveKpis | null, tier: PriorityTier): number => k?.lowStock.byTier?.[tier].items ?? 0;

/**
 * The whole card opens its screen. Low Stock holds a filter, which cannot sit inside
 * a button, so that card is a plain box with a button stretched behind the filter.
 */
const KpiShell: React.FC<{ card: KpiCard; nav: (path: string) => void; children: React.ReactNode }> = ({ card, nav, children }) => {
  const className = `dh-kpi dh-accent--${card.accent}`;
  const open = () => nav(card.nav);
  if (card.key !== 'lowstock') {
    return <button type="button" className={className} title={`Open ${card.navLabel}`} onClick={open}>{children}</button>;
  }
  return (
    <div className={className}>
      <button type="button" className="dh-kpi__open" title={`Open ${card.navLabel}`} aria-label={`${card.label}. Open ${card.navLabel}`} onClick={open} />
      {children}
    </div>
  );
};

const KpiStrip: React.FC<KpiStripProps> = ({ kpis, showDispatchBacklog, summary, trend = [], loading, dateRangePreset, divisionLabel, nav }) => {
  const [lowStockTier, setLowStockTier] = React.useState<PriorityTier | undefined>();
  if (loading && !kpis) {
    return (
      <div className="dh-kpis" aria-hidden="true">
        {Array.from({ length: 5 }, (_, i) => <div key={i} className="erp-sk dh-kpi-skeleton" />)}
      </div>
    );
  }

  const criticalLow = kpis?.lowStock.byTier?.HIGH_CRITICAL.items ?? 0;
  const period = DATE_RANGE_PRESET_OPTIONS.find((o) => o.value === dateRangePreset)?.label ?? 'Selected Period';

  return (
    <div className="dh-kpis" style={{ fontVariantNumeric: 'tabular-nums' }} role="list" aria-label={`Key figures, ${divisionLabel ?? 'All Divisions'}, ${period}`}>
      {buildCards(kpis, summary, trend, lowStockTier).map((card) => (
        <div key={card.key} role="listitem">
          <KpiShell card={card} nav={nav}>
            <span className="dh-kpi__head" style={{ flexWrap: 'wrap' }}>
              <span className="dh-capsule">{card.icon}</span>
              <span className="dh-label">{card.label}</span>
              {card.key === 'lowstock' && <ScopeBadge>Current Stock</ScopeBadge>}
            </span>
            {card.key === 'lowstock' && kpis?.lowStock.byTier && (
              <span className="dh-kpi__tier">
                <Select<PriorityTier | 'ALL'>
                  size="small"
                  aria-label="Priority Tier"
                  value={lowStockTier ?? 'ALL'}
                  options={[{ value: 'ALL', label: 'All Tiers' }, ...PRIORITY_TIER_OPTIONS]}
                  onChange={(value) => setLowStockTier(value === 'ALL' ? undefined : value)}
                  popupMatchSelectWidth={false}
                />
              </span>
            )}
            {card.figures.map((f, i) => (
              <React.Fragment key={f.unit}>
                <span className="dh-kpi__value">
                  <span className={i === 0 ? 'dh-figure' : 'dh-figure dh-figure--next'}>{f.value} <small>{f.unit}</small></span>
                  {f.spark}
                  {i === 0 && card.aside}
                </span>
                {(f.note || f.fact) && (
                  <span className="dh-kpi__detail">
                    {f.note && <span>{f.note}</span>}
                    {f.fact && <FactLine fact={f.fact} />}
                  </span>
                )}
                {card.figures.length > 1 && f.bar}
              </React.Fragment>
            ))}
            {card.pills && card.pills.length > 0 && (
              <span className="dh-kpi__detail">
                {card.pills.map((p) => <span key={p.text}>{p.text}</span>)}
              </span>
            )}
            {card.key === 'lowstock' && !lowStockTier && criticalLow > 0 && (
              <span className="dh-kpi__critical">
                <strong>{fmtInt(criticalLow)}</strong> <PriorityTierBadge tier="HIGH_CRITICAL" />
              </span>
            )}
            {card.key === 'lowstock' && lowStockTier && lowCountOf(kpis, lowStockTier) > 0 && (
              <span className="dh-kpi__critical"><PriorityTierBadge tier={lowStockTier} /></span>
            )}
            {card.key === 'maintenance' && (
              <span className="dh-kpi__detail">{card.facts.map((fact) => <FactLine key={fact.text} fact={fact} />)}</span>
            )}
            {card.figures.length === 1 && card.figures[0].bar}
            {card.visual}
            <span className="dh-kpi__footer">
              {card.key !== 'maintenance' && card.facts.map((fact) => <FactLine key={fact.text} fact={fact} />)}
              {card.key === 'dispatch' && showDispatchBacklog && (
                <span className="dh-muted" style={{ width: '100%', whiteSpace: 'normal' }}>
                  Actual shipments dispatched · includes prior-month order backlog
                </span>
              )}
              <span className="dh-muted dh-kpi__scope">
                {card.key === 'lowstock' || card.key === 'po'
                  ? <><ClockCircleOutlined /> Current</>
                  : <><CalendarOutlined /> Period</>} · Division
              </span>
            </span>
          </KpiShell>
        </div>
      ))}
    </div>
  );
};

export default KpiStrip;
