import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import ActivityFeed from '../../components/dashboard/ActivityFeed';
import AlertCenter from '../../components/dashboard/AlertCenter';
import DashboardFilters from '../../components/dashboard/DashboardFilters';
import DashboardHeader, { SystemStatus } from '../../components/dashboard/DashboardHeader';
import DepartmentPerformance from '../../components/dashboard/DepartmentPerformance';
import MaintenanceSnapshot from '../../components/dashboard/MaintenanceSnapshot';
import { MainStoreCard, OtherWarehousesCard, useStockHealth } from './InventoryCards';
import ItemOverview from '../../components/dashboard/ItemOverview';
import MachinePerformance from '../../components/dashboard/MachinePerformance';
import PurchaseOrdersCard from './DashboardPurchaseOrders';
import DispatchTrendCard from '../../components/dashboard/DispatchTrendCard';
import SalesOrdersCard from '../../components/dashboard/SalesOrdersCard';
import ProductionPerformance from '../../components/dashboard/ProductionPerformance';
import QuickActions from '../../components/dashboard/QuickActions';
import TopCustomersRow from '../../components/dashboard/TopCustomersRow';
import CustomerShareRingsCard from '../../components/dashboard/CustomerShareRingsCard';
import ItemDetailModal from '../../components/dashboard/ItemDetailModal';
import DepartmentTrendChart from '../../components/dashboard/DepartmentTrendChart';
import TodayScheduleCard from '../../components/dashboard/TodayScheduleCard';
import MiniCalendarWidget from '../../components/dashboard/MiniCalendarWidget';
import NippleAlertCard from '../../components/dashboard/NippleAlertCard';
import ImportAlertCard, { coverText } from '../../components/dashboard/ImportAlertCard';
import { peLinerAlerts, type PeLinerAlert } from '../../components/dashboard/peLinerAlerts';
import type { PeLinerDemandItem } from '../../components/analytics/peLinerDemandRows';
import apiService from '../../services/api';
import { TabKeepAlive } from '../../components/shared';
import { useWorkspaceReady } from '../../components/auth/WorkspaceTransition';
import {
  DATE_RANGE_PRESET_OPTIONS, dateRangePresetToFilters, DateRangePreset, DEFAULT_DATE_RANGE_PRESET,
  EmptyState, SectionCard, SkeletonChart, SkeletonRows,
} from '../../components/dashboard/dashboardShared';
import { fmtFigure, fmtInt, fmtPct, ThinBar, toneClass } from '../../components/dashboard/dashboardHomeUi';
import {
  dual, pairs, rejectedAmount, cuttingScrapKg, departmentUnit, isStoreDepartment, lossRate, productionByUnit, PRODUCTION_UNITS,
} from '../../components/dashboard/productionUnits';
import './dashboard.css';
import './dashboardHome.css';
import { DashboardTheme } from '../../theme/DashboardTheme';
import { dashboardPeriod } from '../../components/dashboard/dashboardHomeUi';
import { AnimatedKpiStrip, DashboardMotion } from './DashboardMotion';
import { filterItemOverview } from './itemSearch';
import dashboardService, {
  ActivityItem, AlertItem, DashboardFilters as DashboardFiltersType, DashboardScheduleItem,
  DashboardSummary, ExecutiveKpis, InventorySummary, ItemOverview as ItemOverviewType, ItemRoute,
  MachinePerformanceItem, ProductionSummary, ProductionTrendDay, PurchaseOrderSummary, SalesOrderSummary,
} from '../../services/dashboardService';
import { tabSessionCache } from '../../services/tabSessionCache';

const MAIN_DASHBOARD_TAB_ID = '/dashboard/v5';

// Evict legacy dashboard tab caches to prevent stale unfiltered or old-preset restores
try {
  sessionStorage.removeItem('erp_tab_session_/dashboard');
  sessionStorage.removeItem('erp_tab_session_/dashboard/v2');
  sessionStorage.removeItem('erp_tab_session_/dashboard/v3');
  sessionStorage.removeItem('erp_tab_session_/dashboard/v4');
} catch {
  // ignore
}

/**
 * Tracks whether this browser page load has already initialized the Dashboard.
 * On fresh app open, login, or browser refresh, this starts `false` so the
 * date range always resets to `DEFAULT_DATE_RANGE_PRESET` ('thisMonth').
 * During the same active SPA session, switching tabs preserves any temporary
 * date-range change until page reload or logout.
 */
let hasBootedDashboard = false;

/**
 * Default active division on load — "DIV-SPD Spoke Division" instead of
 * "All Divisions". Users can still change or clear it from the Division
 * filter dropdown at any time.
 */
const DEFAULT_DIVISION_CODE = 'DIV-SPD';
const DEFAULT_DIVISION_NAME = 'Spoke Division';

const findDefaultDivision = (
  options: Array<{ id: string; name: string; divisionCode?: string }>,
): { id: string; name: string; divisionCode?: string } | undefined =>
  options.find((d) => (d.divisionCode ?? '').trim().toUpperCase() === DEFAULT_DIVISION_CODE)
  ?? options.find((d) => d.name.trim().toLowerCase() === DEFAULT_DIVISION_NAME.toLowerCase());

interface MainDashboardTabCache {
  summary: DashboardSummary | null;
  execKpis?: ExecutiveKpis | null;
  prodSummary: ProductionSummary | null;
  trend: ProductionTrendDay[];
  machinePerf: MachinePerformanceItem[];
  itemOverview: ItemOverviewType[];
  inventory: InventorySummary | null;
  alerts: AlertItem[];
  activity: ActivityItem[];
  poSummary: PurchaseOrderSummary | null;
  soSummary: SalesOrderSummary | null;
  appliedFilters: DashboardFiltersType;
  dateRangePreset: DateRangePreset;
  lastEntryDate?: string | null;
  customRange?: [string, string];
}

const isQuarter = (preset: DateRangePreset) => preset === 'thisQuarter' || preset === 'lastQuarter';

function dispatchExceedsMonthlyBookings(kpis: ExecutiveKpis | null, sales: SalesOrderSummary | null) {
  const booked = sales?.summary;
  if (!kpis || !booked) return false;
  const month = dateRangePresetToFilters('thisMonth');
  if (kpis.dateFrom !== month.dateFrom || kpis.dateTo !== month.dateTo) return false;

  // Compare like units at the sales summary's two-decimal precision.
  const bookings = booked.byUnit?.length ? booked.byUnit : [
    { unit: booked.unit ?? 'GRS', thisMonth: booked.thisMonthGrs },
  ];
  return Object.entries(kpis.dispatch.dispatched).some(([key, quantity]) => {
    const unit = key === 'PCS' ? 'GRS' : key === 'MTR' ? 'M' : key;
    const shipped = key === 'PCS' ? quantity / 144 : quantity;
    const orders = bookings.find(row => row.unit === unit);
    return Math.round(shipped * 100) > Math.round((orders?.thisMonth ?? 0) * 100);
  });
}

// Schedule amounts are supplied only as "order number · 1,234.56 PKR".
// Sum the displayed minor units by currency, never a partial or mixed total.
const dispatchValue = (orders: DashboardScheduleItem[]): string => {
  const totals = new Map<string, number>();
  for (const order of orders) {
    const amount = /·\s*(-?\d+(?:,\d{3})*(?:\.\d{1,2})?)\s+([A-Z]{3})\s*$/i.exec(order.subtitle);
    if (!amount) return 'Unavailable';
    const currency = amount[2].toUpperCase();
    const minorUnits = Math.round(Number(amount[1].replace(/,/g, '')) * 100);
    totals.set(currency, (totals.get(currency) ?? 0) + minorUnits);
  }
  return Array.from(totals, ([currency, total]) =>
    `${currency} ${(total / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`,
  ).join(' · ');
};

const PE_LINER_TITLE = 'Imported PE Liner Lead-Time Alert';
const peLinerDetail = (a: PeLinerAlert): string =>
  `${a.itemCode} · ${fmtInt(a.stock)} M in stock${a.incoming > 0 ? ` · ${fmtInt(a.incoming)} M arriving` : ''}`;
/** Open orders can exceed stock and shipments, which leaves nothing rather than less than nothing. */
const peLinerCover = (a: PeLinerAlert): string => coverText(Math.max(0, a.coverageMonths), a.projectedStockoutDate);

/** PE Liners to order today or, when none is due, the ones with the least stock. Always shown. */
const PeLinerStockCard: React.FC<{ nav: (path: string) => void }> = ({ nav }) => {
  const [demand, setDemand] = useState<PeLinerDemandItem[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    apiService
      .get<{ data: PeLinerDemandItem[] }>('/inventory/import-demand/pe-liner', undefined, { silent: true })
      .then((res) => { if (active) setDemand(Array.isArray(res?.data) ? res.data : []); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);

  const { items, alerts, needsReview } = useMemo(() => peLinerAlerts(demand ?? []), [demand]);
  const open = () => nav('/inventory/pe-liner-demand');
  const reviewNote = needsReview > 0
    ? `${needsReview} ${needsReview === 1 ? 'item needs' : 'items need'} a unit review`
    : undefined;

  if (alerts.length > 0) {
    const kg = alerts.reduce((sum, a) => sum + (a.orderTodayKg ?? 0), 0);
    return (
      <ImportAlertCard
        title={PE_LINER_TITLE}
        subtitle={`${alerts.length} PE Liner ${alerts.length === 1 ? 'item' : 'items'}`}
        total={(
          <>
            {fmtInt(alerts.reduce((sum, a) => sum + a.orderTodayQty, 0))} <small>M</small>
            {kg > 0 && <small className="dh-sub">{fmtInt(kg)} KG</small>}
          </>
        )}
        note={reviewNote}
        rows={alerts.map((a) => ({
          key: a.itemId,
          name: a.itemName,
          detail: peLinerDetail(a),
          quantity: `${fmtInt(a.orderTodayQty)} M${a.orderTodayKg ? ` · ${fmtInt(a.orderTodayKg)} KG` : ''}`,
          cover: peLinerCover(a),
          late: a.coverageMonths < a.importLeadTimeMonths,
        }))}
        onOpen={open}
      />
    );
  }

  return (
    <SectionCard
      title={PE_LINER_TITLE}
      subtitle={items.length > 0 ? `${items.length} PE Liner ${items.length === 1 ? 'item' : 'items'}` : undefined}
      extra={<Button size="small" type="primary" onClick={open}>Review &amp; Place PO <RightOutlined /></Button>}
    >
      {failed ? (
        <EmptyState title="PE Liner stock could not be loaded" desc="Open the planner or reload the page to try again" />
      ) : !demand ? (
        <SkeletonRows rows={5} />
      ) : demand.length === 0 ? (
        <EmptyState title="No active PE Liner items" />
      ) : (
        <>
          <div className="dh-moment__head">
            {items.length > 0 && (
              <span className="dh-figure">0 <small>M{needsReview === 0 && ' · All PE Liners Stocked'}</small></span>
            )}
            {reviewNote && <span className="dh-warning">{reviewNote}</span>}
          </div>
          <ul className="dh-rows dh-rows--scroll">
            {items.map((a) => (
              <li key={a.itemId}>
                <button type="button" className="dh-row" onClick={open}>
                  <span className="dh-row__main">
                    <strong title={a.itemName}>{a.itemName}</strong>
                    <span className="dh-muted">{peLinerDetail(a)}</span>
                  </span>
                  <span className="dh-row__side">
                    <strong>0 M to order</strong>
                    <span className="dh-muted">{peLinerCover(a)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </SectionCard>
  );
};

const AchievementCard: React.FC<{ data: ProductionSummary | null; loading: boolean }> = ({ data, loading }) => {
  const units = productionByUnit(data);
  if (!data || !units.length) {
    return (
      <SectionCard title="Achievement">
        {loading ? <SkeletonChart height={240} /> : <EmptyState title="No output or target recorded in this period" />}
      </SectionCard>
    );
  }

  const { summary } = data;
  const paired = pairs(summary);
  const departments = data.departments.filter(d => !isStoreDepartment(d.departmentName));
  // Cutting scrap is rated against the output of the departments that recorded it, as in
  // Production by Department. Other stages would only dilute the rate.
  const cutting = departments.filter(d => cuttingScrapKg(d) > 0);
  const cuttingKg = departments.length
    ? cutting.reduce((sum, d) => sum + cuttingScrapKg(d), 0)
    : Number(summary.processCuttingScrap ?? 0);
  // A missing conversion gives NaN, which shows no rate instead of a wrong one.
  const cuttingOutputKg = cutting.reduce((sum, d) => {
    const unit = departmentUnit(d);
    const output = Number(d.actualQuantity) || 0;
    const weight = unit === 'KG' ? 1 : Number(unit === 'M' ? d.avgWeightPerMeter : d.avgWeightPerPiece);
    return sum + (output ? output * (weight > 0 ? weight : NaN) : 0);
  }, 0);
  const cuttingRate = cuttingKg > 0 ? lossRate(cuttingKg, cuttingOutputKg) : lossRate(0, 1);

  const losses = PRODUCTION_UNITS.map(unit => {
    const rows = departments.filter(d => departmentUnit(d) === unit);
    const actual = units.find(u => u.unit === unit)?.actual ?? 0;
    let rejected = 0;
    let rejectedKg = 0;
    for (const d of rows) {
      const quantity = rejectedAmount(d, unit);
      const weight = unit === 'KG' ? 1
        : Number(unit === 'M' ? d.rejectedWeightPerMeter || d.avgWeightPerMeter : d.avgWeightPerPiece);
      rejected += quantity;
      if (quantity) {
        const metrics = pairs(d);
        rejectedKg += metrics?.rejectionWeightAvailable === false ? NaN : metrics?.productRejectionKg ??
          (unit === 'PCS' && d.productRejectionKg != null ? Number(d.productRejectionKg) : weight > 0 ? quantity * weight : NaN);
      }
    }
    // Summary quantities are only meaningful in a single unit.
    if (!rows.length && units.length === 1 && units[0].unit === unit) {
      rejectedKg = Number(summary.productRejectionKg ?? 0);
      rejected = unit === 'KG' ? rejectedKg : Number(summary.productRejectionPieces ?? summary.productRejection ?? 0);
    }
    return { unit, actual, rejected, rejectedKg };
  }).filter(row => row.rejected > 0 || units.some(u => u.unit === row.unit));

  const running = Number(summary.totalRunningHours) || 0;
  const downtime = Number(summary.totalDowntimeHours) || 0;
  const kg = (value: number) => Number.isFinite(value) ? `${fmtFigure(value, 2)} KG` : '— KG';

  return (
    <SectionCard title="Achievement">
      <div className="dh-achievement">
        {units.map(u => (
          <div key={u.unit} className="dh-achievement__unit">
            <span className={`dh-figure ${toneClass(u.pct, u.target > 0)}`}>
              {u.target > 0 ? fmtPct(u.pct) : '—'} <small>of {u.unit} target</small>
            </span>
            <ThinBar pct={u.pct} />
            <span className="dh-muted">{dual(u.actual, u.unit, paired?.actual)} of {dual(u.target, u.unit, paired?.target)}</span>
          </div>
        ))}
        <dl className="dh-list" style={{ fontVariantNumeric: 'tabular-nums' }}>
          <div title="Rejected quantity as a share of the output of all departments, per unit">
            <dt>Part Rejection</dt>
            <dd style={{ textAlign: 'right', fontWeight: 700 }}>
              {losses.map(row => (
                <div key={row.unit}>
                {row.unit !== 'KG' && <span>{dual(row.rejected, row.unit, paired?.rejectedQty)} · </span>}
                  <span style={{ whiteSpace: 'nowrap' }}>{kg(row.rejectedKg)} ({lossRate(row.rejected, row.actual)})</span>
                </div>
              ))}
            </dd>
          </div>
          <div title={cutting.length ? `Share of output weight in ${cutting.map(d => d.departmentName).join(', ')}` : undefined}>
            <dt>Cutting Scrap</dt>
            <dd style={{ fontWeight: 700 }}>{kg(cuttingKg)} ({cuttingRate})</dd>
          </div>
          <div title={`${fmtFigure(running)} h running, ${fmtFigure(downtime)} h down`}>
            <dt>Running Time</dt>
            <dd>{running + downtime > 0 ? fmtPct((running / (running + downtime)) * 100) : '—'}</dd>
          </div>
        </dl>
      </div>
    </SectionCard>
  );
};

/** Measure the stationary wrapper so the button's tilt cannot shift its own centre. */
function KpiHover({ children }: React.PropsWithChildren) {
  const frame = useRef(0);
  const motion = useMemo(() => window.matchMedia?.('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)'), []);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const track = (event: React.PointerEvent<HTMLDivElement>) => {
    const { target, pointerType, clientX, clientY } = event;
    if (!motion?.matches || pointerType === 'touch' || !(target instanceof Element)) return;
    const item = target.closest<HTMLElement>('.dh-kpis > [role="listitem"]');
    cancelAnimationFrame(frame.current);
    if (!item) return;
    frame.current = requestAnimationFrame(() => {
      const rect = item.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const y = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
      item.style.setProperty('--kpi-x', `${x * 100}%`);
      item.style.setProperty('--kpi-y', `${y * 100}%`);
      item.style.setProperty('--kpi-pitch', `${(0.5 - y) * 9}deg`);
      item.style.setProperty('--kpi-yaw', `${(x - 0.5) * 11}deg`);
    });
  };
  return <div className="dh-kpi-hover" onPointerMove={track}>{children}</div>;
}

const DashboardContent: React.FC = () => {
  const navigate = useNavigate();
  const { message } = App.useApp();
  const cachedTab = useMemo(() => {
    if (!hasBootedDashboard) {
      hasBootedDashboard = true;
      tabSessionCache.remove(MAIN_DASHBOARD_TAB_ID);
      return undefined;
    }
    return tabSessionCache.get<MainDashboardTabCache>(MAIN_DASHBOARD_TAB_ID);
  }, []);

  // ── Global Filters ──
  // `appliedFilters` + `dateRangePreset` + `customRange` drive every query, card
  // and pill. The `draft*` twins hold the filter bar's unsaved selections and
  // stay pending when a quarter shortcut applies just the period.
  // Requirement 4 — the dashboard always opens on "This Month" by default
  // on login/refresh/open, and Requirement 1 — the DIV-SPD Spoke Division
  // is the default active division instead of "All Divisions".
  const [dateRangePreset, setDateRangePreset] = useState<DateRangePreset>(
    () => (cachedTab?.dateRangePreset && cachedTab.dateRangePreset !== 'lastEntry'
      ? cachedTab.dateRangePreset
      : DEFAULT_DATE_RANGE_PRESET),
  );
  const [lastEntryDate, setLastEntryDate] = useState<string | null>(
    () => cachedTab?.lastEntryDate ?? cachedTab?.summary?.productionEntries?.lastEntryDate ?? null,
  );
  const [customRange, setCustomRange] = useState<[string, string] | undefined>(
    () => cachedTab?.customRange,
  );
  const [appliedFilters, setAppliedFilters] = useState<DashboardFiltersType>(
    () => cachedTab?.appliedFilters
      ?? { ...dateRangePresetToFilters(cachedTab?.dateRangePreset ?? DEFAULT_DATE_RANGE_PRESET, cachedTab?.lastEntryDate, cachedTab?.customRange) },
  );
  const [draftFilters, setDraftFilters] = useState<DashboardFiltersType>(
    () => cachedTab?.appliedFilters
      ?? { ...dateRangePresetToFilters(cachedTab?.dateRangePreset ?? DEFAULT_DATE_RANGE_PRESET, cachedTab?.lastEntryDate, cachedTab?.customRange) },
  );

  const [draftPreset, setDraftPreset] = useState<DateRangePreset>(dateRangePreset);
  const [draftCustomRange, setDraftCustomRange] = useState<[string, string] | undefined>(customRange);

  // Mirrors of the applied state for use inside async loaders/callbacks.
  const appliedFiltersRef = useRef(appliedFilters);
  appliedFiltersRef.current = appliedFilters;
  const appliedRangeRef = useRef({ dateRangePreset, customRange });
  appliedRangeRef.current = { dateRangePreset, customRange };

  /**
   * The very first fetch must wait until the division options have resolved,
   * otherwise the default DIV-SPD division would arrive too late to filter it.
   * Resolved by the filter-options effect below (always — even on fetch error).
   */
  const resolveDivisionsRef = useRef<(() => void) | null>(null);
  const divisionsLoadedRef = useRef<Promise<void> | null>(null);
  if (!divisionsLoadedRef.current) {
    divisionsLoadedRef.current = new Promise<void>((resolve) => {
      resolveDivisionsRef.current = resolve;
    });
  }
  const defaultDivisionIdRef = useRef<string | undefined>(undefined);
  const [divisionsResolved, setDivisionsResolved] = useState<boolean>(Boolean(cachedTab));

  const [divisions, setDivisions] = useState<Array<{ id: string; name: string; divisionCode?: string }>>([]);
  const [sections, setSections] = useState<Array<{ id: string; name: string }>>([]);
  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([]);
  const [shifts, setShifts] = useState<Array<{ id: string; name: string; startTime?: string; endTime?: string }>>([]);

  // ── Data ──
  const [loading, setLoading] = useState(!cachedTab);
  // Wave-2 (Procurement / Sales / Inventory / Machines / Alerts / Activity /
  // Items) loading — never blocks the critical KPI + top-charts render.
  const [secondaryLoading, setSecondaryLoading] = useState(false);
  useWorkspaceReady(divisionsResolved && !loading && !secondaryLoading);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<DashboardSummary | null>(() => cachedTab?.summary ?? null);
  const [execKpis, setExecKpis] = useState<ExecutiveKpis | null>(() => cachedTab?.execKpis ?? null);
  const [prodSummary, setProdSummary] = useState<ProductionSummary | null>(() => cachedTab?.prodSummary ?? null);
  const [trend, setTrend] = useState<ProductionTrendDay[]>(() => cachedTab?.trend ?? []);
  const [machinePerf, setMachinePerf] = useState<MachinePerformanceItem[]>(() => cachedTab?.machinePerf ?? []);
  const [itemOverview, setItemOverview] = useState<ItemOverviewType[]>(() => cachedTab?.itemOverview ?? []);
  const [inventory, setInventory] = useState<InventorySummary | null>(() => cachedTab?.inventory ?? null);
  const [alerts, setAlerts] = useState<AlertItem[]>(() => cachedTab?.alerts ?? []);
  const [activity, setActivity] = useState<ActivityItem[]>(() => cachedTab?.activity ?? []);
  const [poSummary, setPoSummary] = useState<PurchaseOrderSummary | null>(() => cachedTab?.poSummary ?? null);
  const [soSummary, setSoSummary] = useState<SalesOrderSummary | null>(() => cachedTab?.soSummary ?? null);
  const [scheduleItems, setScheduleItems] = useState<DashboardScheduleItem[]>([]);
  const dispatchOrders = scheduleItems.slice(0, 10);
  const [calendarActivityDates, setCalendarActivityDates] = useState<string[]>([]);

  // ── Item Detail Modal ──
  const [itemDetailVisible, setItemDetailVisible] = useState(false);
  const [itemDetailLoading, setItemDetailLoading] = useState(false);
  const [itemDetail, setItemDetail] = useState<ItemOverviewType | null>(null);
  const [itemRoute, setItemRoute] = useState<ItemRoute | null>(null);
  const [itemSearch, setItemSearch] = useState('');
  const [itemTypeFilter, setItemTypeFilter] = useState('ALL');

  // ── Filter Options Loading ──
  useEffect(() => {
    Promise.allSettled([
      dashboardService.getFilterDivisions(),
      dashboardService.getFilterShifts(),
    ]).then(([divRes, shiftRes]) => {
      if (divRes.status === 'fulfilled' && divRes.value.success) {
        setDivisions(divRes.value.data);
        // Requirement 1 — resolve the default division (DIV-SPD Spoke
        // Division) for the initial fetch. A restored tab keeps whatever the
        // user had applied before switching away.
        defaultDivisionIdRef.current = cachedTab
          ? cachedTab.appliedFilters?.divisionId
          : findDefaultDivision(divRes.value.data)?.id;
      }
      if (shiftRes.status === 'fulfilled' && shiftRes.value.success) setShifts(shiftRes.value.data);
    }).finally(() => {
      // Release the initial loader even when the options request fails.
      setDivisionsResolved(true);
      resolveDivisionsRef.current?.();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Cascading filter options: Division → Sections → Departments ──
  // Options only. Dependent selections are cleared by the change handlers.
  useEffect(() => {
    let stale = false;
    setSections([]);
    if (draftFilters.divisionId) {
      dashboardService.getFilterSections(draftFilters.divisionId).then(res => {
        if (!stale && res.success) setSections(res.data);
      });
    }
    return () => { stale = true; };
  }, [draftFilters.divisionId]);

  useEffect(() => {
    let stale = false;
    setDepartments([]);
    if (draftFilters.divisionId || draftFilters.sectionId) {
      dashboardService.getFilterDepartments(draftFilters.divisionId, draftFilters.sectionId).then(res => {
        if (!stale && res.success) setDepartments(res.data);
      });
    }
    return () => { stale = true; };
  }, [draftFilters.divisionId, draftFilters.sectionId]);

  // ── Data Loading ──
  /**
   * Monotonic request token. Every `loadAll` invocation claims the next
   * sequence number; a response whose sequence is no longer current is
   * discarded, so a slow, stale (e.g. unfiltered) response can never
   * overwrite the result of a newer filtered request — no racing fetches.
   */
  const fetchSeqRef = useRef(0);

  const loadAll = useCallback(async (f?: DashboardFiltersType) => {
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setSecondaryLoading(true);
    setError(null);
    const effectiveFilters = f ?? appliedFilters;
    const divisionChanged = effectiveFilters.divisionId !== appliedFiltersRef.current.divisionId;
    const quarterly = isQuarter(appliedRangeRef.current.dateRangePreset);
    const salesChanged = divisionChanged || quarterly !== isQuarter(dateRangePreset) ||
      (quarterly && effectiveFilters.dateFrom !== appliedFiltersRef.current.dateFrom);
    const cachedSales = salesChanged ? null : soSummary;
    if (salesChanged) setSoSummary(null);
    if (divisionChanged) {
      setItemOverview([]);
      setInventory(null);
    }

    // Session cache writer — always persists the freshest slice we have.
    const persistCache = (slice: Partial<MainDashboardTabCache>) => {
      tabSessionCache.set<MainDashboardTabCache>(MAIN_DASHBOARD_TAB_ID, {
        summary, execKpis, prodSummary, trend, machinePerf, itemOverview, inventory,
        alerts, activity, poSummary, soSummary: cachedSales,
        appliedFilters: effectiveFilters,
        ...appliedRangeRef.current,
        ...slice,
      });
    };

    try {
      // ── Wave 1 — CRITICAL: KPI summary + top charts only ──
      // These three endpoints hydrate the KPI strip, Production Performance,
      // Achievement Overview, Production Trend and Department Performance.
      // They are released as soon as they land, without waiting for the heavy
      // lower sections below.
      const [sumRes, prodRes, trendRes, execRes] = await Promise.allSettled([
        dashboardService.getSummary(effectiveFilters),
        dashboardService.getProduction(effectiveFilters),
        dashboardService.getProductionTrend(31, effectiveFilters),
        dashboardService.getExecutiveKpis(effectiveFilters),
      ]);
      if (seq !== fetchSeqRef.current) return; // superseded by a newer request

      const criticalFailed = [sumRes, prodRes, trendRes, execRes].some(r => r.status === 'rejected');
      const nextExecKpis = execRes.status === 'fulfilled' && execRes.value.success ? execRes.value.data : null;
      setExecKpis(nextExecKpis);
      if (sumRes.status === 'fulfilled' && sumRes.value.success) {
        setSummary(sumRes.value.data);
        if (sumRes.value.data.productionEntries?.lastEntryDate) {
          setLastEntryDate(sumRes.value.data.productionEntries.lastEntryDate);
        }
      }
      if (prodRes.status === 'fulfilled' && prodRes.value.success) setProdSummary(prodRes.value.data);
      if (trendRes.status === 'fulfilled' && trendRes.value.success) setTrend(trendRes.value.data);

      // Critical render is ready — drop the blocking spinner NOW.
      setLoading(false);
      persistCache({
        summary: sumRes.status === 'fulfilled' && sumRes.value.success ? sumRes.value.data : summary,
        execKpis: nextExecKpis,
        prodSummary: prodRes.status === 'fulfilled' && prodRes.value.success ? prodRes.value.data : prodSummary,
        trend: trendRes.status === 'fulfilled' && trendRes.value.success ? trendRes.value.data : trend,
        lastEntryDate: sumRes.status === 'fulfilled' && sumRes.value.success ? (sumRes.value.data.productionEntries?.lastEntryDate ?? lastEntryDate) : lastEntryDate,
      });

      // ── Wave 2 — SECONDARY: heavy lower sections, non-blocking ──
      // Procurement, Sales and Inventory Overview (plus Machines, Alerts,
      // Activity and Items) stream in right after in parallel and render into
      // their own widgets with skeleton states — they never delay the KPI
      // summary or the top charts above.
      void (async () => {
        const [machineRes, invRes, alertRes, actRes, poRes, soRes, itemRes, schedRes, calRes] = await Promise.allSettled([
          dashboardService.getMachinePerformance(effectiveFilters),
          dashboardService.getInventory(effectiveFilters),
          dashboardService.getAlerts(effectiveFilters),
          dashboardService.getActivity(15),
          dashboardService.getProcurement(effectiveFilters),
          quarterly
            ? apiService.get<{ success: boolean; data: SalesOrderSummary }>('/dashboard/sales/summary', {
                divisionId: effectiveFilters.divisionId,
                dateFrom: effectiveFilters.dateFrom,
                dateTo: effectiveFilters.dateTo,
              }, { useEtag: true })
            : dashboardService.getSales(effectiveFilters),
          dashboardService.getItemOverview(effectiveFilters),
          dashboardService.getSchedule(effectiveFilters.divisionId),
          dashboardService.getCalendarActivity(undefined, undefined, effectiveFilters.divisionId),
        ]);
        if (seq !== fetchSeqRef.current) return; // superseded — discard stale data

        if (machineRes.status === 'fulfilled' && machineRes.value.success) setMachinePerf(machineRes.value.data);
        if (invRes.status === 'fulfilled' && invRes.value.success) setInventory(invRes.value.data);
        if (alertRes.status === 'fulfilled' && alertRes.value.success) setAlerts(alertRes.value.data);
        if (actRes.status === 'fulfilled' && actRes.value.success) setActivity(actRes.value.data);
        if (poRes.status === 'fulfilled' && poRes.value.success) setPoSummary(poRes.value.data);
        if (soRes.status === 'fulfilled' && soRes.value.success) setSoSummary(soRes.value.data);
        if (itemRes.status === 'fulfilled' && itemRes.value.success) setItemOverview(itemRes.value.data);
        if (schedRes.status === 'fulfilled' && schedRes.value.success) setScheduleItems(schedRes.value.data);
        if (calRes.status === 'fulfilled' && calRes.value.success) {
          setCalendarActivityDates(calRes.value.data.map(d => d.date));
        }

        const secondaryFailed = [machineRes, invRes, alertRes, actRes, poRes, soRes, itemRes]
          .some(r => r.status === 'rejected');
        if (criticalFailed || secondaryFailed) {
          setError('Some dashboard sections failed to load. Showing partial results.');
        }

        setSecondaryLoading(false);
        // Persist the full payload so switching back to this tab restores
        // every metric + chart instantly (no re-fetch).
        persistCache({
          machinePerf: machineRes.status === 'fulfilled' && machineRes.value.success ? machineRes.value.data : machinePerf,
          inventory: invRes.status === 'fulfilled' && invRes.value.success ? invRes.value.data : inventory,
          alerts: alertRes.status === 'fulfilled' && alertRes.value.success ? alertRes.value.data : alerts,
          activity: actRes.status === 'fulfilled' && actRes.value.success ? actRes.value.data : activity,
          poSummary: poRes.status === 'fulfilled' && poRes.value.success ? poRes.value.data : poSummary,
          soSummary: soRes.status === 'fulfilled' && soRes.value.success ? soRes.value.data : cachedSales,
          itemOverview: itemRes.status === 'fulfilled' && itemRes.value.success ? itemRes.value.data : itemOverview,
        });
      })();
    } catch (e: unknown) {
      if (seq !== fetchSeqRef.current) return;
      setError(e instanceof Error ? e.message : 'Failed to load dashboard');
      setLoading(false);
      setSecondaryLoading(false);
    }
  }, [appliedFilters, dateRangePreset, lastEntryDate, summary, execKpis, prodSummary, trend, machinePerf, itemOverview, inventory, alerts, activity, poSummary, soSummary]);

  const loadAllRef = useRef(loadAll);
  loadAllRef.current = loadAll;

  /**
   * Initial loader (also used by the global Refresh event and by TabKeepAlive
   * when the tab has no cached payload). It waits for the division options so
   * the default "DIV-SPD Spoke Division" is applied to the very first query.
   * Later refreshes reuse the applied filters as they are, so a cleared
   * division stays cleared and unapplied selections stay pending.
   */
  const defaultsAppliedRef = useRef(Boolean(cachedTab));
  const loadInitial = useCallback(async () => {
    await divisionsLoadedRef.current;
    if (!defaultsAppliedRef.current) {
      defaultsAppliedRef.current = true;
      const divisionId = appliedFiltersRef.current.divisionId ?? defaultDivisionIdRef.current;
      const next: DashboardFiltersType = { ...appliedFiltersRef.current, divisionId };
      appliedFiltersRef.current = next;
      setAppliedFilters(next);
      setDraftFilters(prev => ({ ...prev, divisionId: prev.divisionId ?? divisionId }));
    }
    await Promise.allSettled([
      loadAllRef.current(appliedFiltersRef.current),
    ]);
  }, []);

  /**
   * The ONE manual refresh path. Invoked by the global header "Refresh"
   * button (via the TAB_REFRESH_EVENT that TabKeepAlive handles and forwards
   * to `loadInitial`) and by the dashboard's own header refresh action.
   */
  const handleManualRefresh = useCallback(async () => {
    tabSessionCache.remove(MAIN_DASHBOARD_TAB_ID);
    await Promise.allSettled([
      loadInitial(),
    ]);
  }, [loadInitial]);

  // ── Filter change handler (updates draft selections) ──
  const handleFilterChange = useCallback((key: string, value?: string) => {
    setDraftFilters(prev => {
      const next = { ...prev, [key]: value ?? undefined };
      if (key === 'divisionId') {
        next.sectionId = undefined;
        next.departmentId = undefined;
      } else if (key === 'sectionId') {
        next.departmentId = undefined;
      }
      return next;
    });
  }, []);

  /** The only path from any filter selection to the API: applied state, then load. */
  const commitFilters = useCallback((
    next: DashboardFiltersType,
    range?: { preset: DateRangePreset; customRange?: [string, string] },
  ) => {
    defaultsAppliedRef.current = true; // an explicit choice outranks the default division
    if (range) {
      appliedRangeRef.current = { dateRangePreset: range.preset, customRange: range.customRange };
      setDateRangePreset(range.preset);
      setCustomRange(range.customRange);
    }
    // Start the load before updating the ref: loadAll compares the two divisions
    // to drop the previous division's items and stock straight away.
    void loadAllRef.current(next);
    appliedFiltersRef.current = next;
    setAppliedFilters(next);
  }, []);

  const handleApplyFilters = useCallback(() => {
    const next: DashboardFiltersType = {
      ...draftFilters,
      ...dateRangePresetToFilters(draftPreset, lastEntryDate, draftCustomRange),
    };
    setDraftFilters(next);
    commitFilters(next, { preset: draftPreset, customRange: draftCustomRange });
  }, [draftFilters, draftPreset, draftCustomRange, lastEntryDate, commitFilters]);

  /** Clears every filter, pending or applied, and returns to the default range. */
  const handleResetFilters = useCallback(() => {
    const next: DashboardFiltersType = { ...dateRangePresetToFilters(DEFAULT_DATE_RANGE_PRESET) };
    setDraftFilters(next);
    setDraftPreset(DEFAULT_DATE_RANGE_PRESET);
    setDraftCustomRange(undefined);
    commitFilters(next, { preset: DEFAULT_DATE_RANGE_PRESET });
  }, [commitFilters]);

  // Quarter shortcuts apply immediately without committing pending non-date filters.
  const handleDateRangeChange = useCallback((preset: DateRangePreset, range?: [string, string]) => {
    setDraftPreset(preset);
    if (isQuarter(preset)) {
      const dates = dateRangePresetToFilters(preset);
      setDraftFilters(prev => ({ ...prev, ...dates }));
      commitFilters({ ...appliedFiltersRef.current, ...dates }, { preset });
      return;
    }
    if (range) {
      setDraftCustomRange(range);
    } else if (preset === 'custom') {
      const { dateFrom, dateTo } = appliedFiltersRef.current;
      setDraftCustomRange(prev => prev ?? (dateFrom && dateTo ? [dateFrom, dateTo] : undefined));
    }
  }, [commitFilters]);

  // Closing an active pill removes that applied filter (and what depends on it)
  // without pulling in other selections that are still pending.
  const handleRemoveFilter = useCallback((key: string) => {
    const cleared: Partial<DashboardFiltersType> = { [key]: undefined };
    if (key === 'divisionId') cleared.sectionId = undefined;
    if (key === 'divisionId' || key === 'sectionId') cleared.departmentId = undefined;
    setDraftFilters(prev => ({ ...prev, ...cleared }));
    commitFilters({ ...appliedFiltersRef.current, ...cleared });
  }, [commitFilters]);

  // Calendar / chart day clicks stage a single-day range like any other filter.
  const handleSelectSingleDate = useCallback((dateStr: string) => {
    handleDateRangeChange('custom', [dateStr, dateStr]);
    message.info({ key: 'dashboard-date-draft', content: 'Date selected. Click Apply Filters to update the dashboard.' });
  }, [handleDateRangeChange, message]);

  // ── Item Detail ──
  const openItemDetail = async (item: ItemOverviewType) => {
    setItemDetail(item);
    setItemDetailVisible(true);
    setItemDetailLoading(true);
    setItemRoute(null);
    try {
      const res = await dashboardService.getItemRoute(item.id);
      if (res.success) setItemRoute(res.data);
    } catch {
      setItemRoute(null);
    } finally {
      setItemDetailLoading(false);
    }
  };

  // Null-safe item search (itemCode/name/department may be missing from the API).
  const filteredItems = filterItemOverview(itemOverview, itemSearch, itemTypeFilter);

  // Compact dashboard: keep the Item Overview focused, point "View All" at the
  // real inventory report instead of rendering every master-data item inline.
  const MAX_DASHBOARD_ITEMS = 25;
  const visibleItems = filteredItems.slice(0, MAX_DASHBOARD_ITEMS);

  const effectiveCalendarDate = ((appliedFilters.dateFrom && appliedFilters.dateFrom === appliedFilters.dateTo) ? appliedFilters.dateFrom : null)
    || (trend.length > 0 ? trend[trend.length - 1].date : null)
    || lastEntryDate;
  // The calendar shows the pending pick; the charts keep showing applied data.
  const calendarDate = draftPreset === 'custom' && draftCustomRange && draftCustomRange[0] === draftCustomRange[1]
    ? draftCustomRange[0]
    : effectiveCalendarDate;

  const hasPartialData =
    summary !== null || prodSummary !== null || trend.length > 0 || machinePerf.length > 0
    || inventory !== null || alerts.length > 0 || activity.length > 0 || poSummary !== null
    || soSummary !== null || itemOverview.length > 0;

  const status: SystemStatus = !hasPartialData && loading ? 'loading' : error ? 'degraded' : 'operational';

  const activeDivision = divisions.find((d) => d.id === appliedFilters.divisionId);
  const presetLabel = DATE_RANGE_PRESET_OPTIONS.find((o) => o.value === dateRangePreset)?.label;
  const { dateFrom, dateTo } = appliedFilters;
  const displayPeriod = dashboardPeriod(dateFrom, dateTo);
  const dateSpan = dateFrom && dateTo ? (dateFrom === dateTo ? dateFrom : `${dateFrom} to ${dateTo}`) : '';
  const reportScope = {
    division: activeDivision?.name ?? 'All Divisions',
    period: [dateRangePreset === 'custom' ? '' : presetLabel, dateSpan].filter(Boolean).join(', '),
  };
  const healthData = useStockHealth(inventory, itemOverview, appliedFilters.divisionId);
  const unitByDepartment = new Map((prodSummary?.departments ?? []).map((d) => [d.departmentName, departmentUnit(d)]));

  return (
    <TabKeepAlive
      tabId={MAIN_DASHBOARD_TAB_ID}
      load={loadInitial}
      serialize={() => ({ summary, execKpis, prodSummary, trend, machinePerf, itemOverview, inventory, alerts, activity, poSummary, soSummary, appliedFilters, dateRangePreset, lastEntryDate, customRange })}
    >
      <style>{`
        .erp-dash-home .dh-quick {
          grid-template-columns: minmax(0, 1fr);
          align-items: stretch;
        }
        @media (min-width: 576px) {
          .erp-dash-home .dh-quick { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @media (min-width: 992px) {
          .erp-dash-home .dh-quick { grid-template-columns: repeat(4, minmax(0, 1fr)); }
        }
        .erp-dash-home > :is(.dh-command-row, .erp-row--a, .erp-dashboard-intel-row, .dh-pair) {
          align-items: stretch;
        }
        .erp-dash-home :is(.dh-command-row, .dh-pair, .erp-dashboard-intel-row) > .erp-section-card,
        .erp-dash-home .erp-row--a > .erp-col { height: 100%; }
        .erp-dash-home :is(.erp-col, .dh-production-side) > .erp-section-card { flex-grow: 1; }
        .erp-dash-home .dh-achievement-tiles {
          grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr));
        }
        /* Keep six stages balanced on narrower screens. */
        @container (min-width: 550px) and (max-width: 899px) {
          .dh-achievement-tiles:has(> :nth-child(6):last-child) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
        }
        @container (min-width: 900px) {
          .dh-achievement-tiles:has(> :nth-child(6):last-child) { grid-template-columns: repeat(6, minmax(0, 1fr)); }
        }
      `}</style>
      <DashboardMotion loading={loading}>
        <DashboardHeader
          status={status}
          refreshing={loading || secondaryLoading}
          scopeLabel={[reportScope.division, dateRangePreset !== 'custom' && presetLabel, displayPeriod].filter(Boolean).join('   ·   ')}
          onRefresh={handleManualRefresh}
        />

      {error && <Alert message={error} type="warning" showIcon closable className="erp-alert-bar" onClose={() => setError(null)} />}

      <DashboardFilters
        divisions={divisions}
        sections={sections}
        departments={departments}
        shifts={shifts}
        machines={machinePerf}
        filters={draftFilters}
        appliedFilters={appliedFilters}
        optionsLoading={false}
        loading={loading}
        dateRangePreset={draftPreset}
        lastEntryDate={lastEntryDate}
        customRange={draftCustomRange}
        appliedDateRangePreset={dateRangePreset}
        appliedCustomRange={customRange}
        onChange={handleFilterChange}
        onDateRangeChange={handleDateRangeChange}
        onApply={handleApplyFilters}
        onReset={handleResetFilters}
        onRemove={handleRemoveFilter}
      />

      {/* ━━━ KPI SUMMARY ROW ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */}
      <KpiHover>
        <AnimatedKpiStrip
          kpis={execKpis}
          showDispatchBacklog={!secondaryLoading && !isQuarter(dateRangePreset) && dispatchExceedsMonthlyBookings(execKpis, soSummary)}
          summary={summary}
          trend={trend}
          loading={loading}
          dateRangePreset={dateRangePreset}
          divisionLabel={activeDivision?.name}
          nav={navigate}
        />
      </KpiHover>

      {/* ━━━ TOP CUSTOMERS CARDS (Total Order Load & Top Sales by Volume) ━━━ */}
      <TopCustomersRow
        loading={secondaryLoading}
        dateRangePreset={dateRangePreset}
        appliedFilters={appliedFilters}
        lastEntryDate={lastEntryDate}
        customRange={customRange}
        divisionLabel={activeDivision?.name}
        divisionReady={divisionsResolved}
        onViewAll={() => navigate('/customers/analytics')}
        onQuickAction={() => navigate('/customers/analytics')}
      />

      <div className="dh-command-row" style={{ gridTemplateColumns: 'minmax(0, 1fr)' }}>
        <DepartmentPerformance
          data={prodSummary}
          loading={loading}
          nav={navigate}
          reportScope={reportScope}
          divisionId={appliedFilters.divisionId}
          divisionCode={activeDivision?.divisionCode}
        />
      </div>

      {/* Production trend and customer dispatch shares */}
      <div className="erp-row erp-row--a">
        <div className="erp-col erp-col--wide">
          <DepartmentTrendChart
            dateRangePreset={dateRangePreset}
            trend={trend}
            departments={prodSummary?.departments ?? departments}
            loading={loading}
            selectedDate={effectiveCalendarDate}
            onSelectDate={handleSelectSingleDate}
            dateFrom={appliedFilters.dateFrom}
            dateTo={appliedFilters.dateTo}
            reportScope={reportScope}
          />
        </div>
        <div className="erp-col erp-col--narrow">
          <CustomerShareRingsCard
            filters={appliedFilters}
            period={dateRangePreset === 'custom' ? 'Selected Period' : dateRangePreset === 'lastEntry' ? 'Last Entry' : presetLabel}
            loading={!divisionsResolved || loading}
          />
        </div>
      </div>

      {/* ━━━ INTELLIGENCE ROW (Production Performance + Achievement Overview + Mini Calendar) ━━━ */}
      <div className="erp-dashboard-intel-row">
        <ProductionPerformance
          data={prodSummary}
          trend={trend}
          dateFrom={dateFrom}
          dateTo={dateTo}
          loading={loading}
          nav={navigate}
          selectedDate={effectiveCalendarDate}
          reportScope={reportScope}
          divisionId={appliedFilters.divisionId}
          divisionCode={activeDivision?.divisionCode}
        />
        <div className="dh-production-side">
          <AchievementCard data={prodSummary} loading={loading} />
          <MiniCalendarWidget
            selectedDate={calendarDate}
            activeDates={calendarActivityDates}
            onSelectDate={handleSelectSingleDate}
            loading={secondaryLoading}
          />
        </div>
      </div>

      <div className="dh-command-row">
        <MaintenanceSnapshot divisionId={appliedFilters.divisionId}
          production={prodSummary} maintenance={execKpis?.maintenance} loading={loading || secondaryLoading} />
        <AlertCenter alerts={alerts} loading={secondaryLoading} />
      </div>

      {/* ━━━ IMPORTED NIPPLE + PE LINER LEAD-TIME ALERTS (HALF WIDTH EACH) ━━━ */}
      <div className="dh-pair">
        <NippleAlertCard nav={navigate} />
        <PeLinerStockCard nav={navigate} />
      </div>

      <div className="erp-row erp-row--a">
        <div className="erp-col erp-col--wide">
          <PurchaseOrdersCard
            data={poSummary}
            divisions={divisions}
            loading={secondaryLoading}
            onViewAll={() => navigate('/procurement/orders')}
          />
        </div>
        <div className="erp-col erp-col--narrow">
          <ActivityFeed activity={activity} loading={secondaryLoading} />
        </div>
      </div>

      <div className="erp-row erp-row--a">
        <div className="erp-col erp-col--wide">
          <ItemOverview
            items={visibleItems}
            totalItems={filteredItems.length}
            loading={secondaryLoading}
            search={itemSearch}
            onSearch={setItemSearch}
            typeFilter={itemTypeFilter}
            onTypeFilterChange={setItemTypeFilter}
            allItems={itemOverview}
            onOpen={openItemDetail}
            nav={() => navigate('/production/inventory-report')}
          />
          <SalesOrdersCard
            key={isQuarter(dateRangePreset) ? dateRangePreset : 'standard'}
            data={soSummary}
            quarter={isQuarter(dateRangePreset) ? {
              label: dateRangePreset === 'thisQuarter' ? 'This Quarter' : 'Last Quarter',
              dates: displayPeriod,
              dispatch: !loading && execKpis?.dateFrom === dateFrom && execKpis?.dateTo === dateTo
                ? execKpis?.dispatch : undefined,
            } : undefined}
            pageSize={10}
            loading={secondaryLoading}
            onViewAll={() => navigate('/sales/orders')}
          />
          <DispatchTrendCard divisionId={appliedFilters.divisionId} loading={loading} />
        </div>
        <div className="erp-col erp-col--narrow">
          <section className="dh-dispatch" style={{ height: 'auto' }} aria-label="Dispatch Schedule">
            <TodayScheduleCard
              items={dispatchOrders}
              loading={secondaryLoading}
              onViewAll={() => navigate('/sales/orders')}
              onItemClick={() => navigate('/sales/orders')}
            />
            <footer className="dh-dispatch__footer">
              {dispatchOrders.length > 0 && (
                <>
                  <div>
                    <span className="dh-label">Open orders shown (up to 10)</span>
                    <strong>{dispatchOrders.length}</strong>
                  </div>
                  <div>
                    <span className="dh-label">Value of displayed orders</span>
                    <strong>{dispatchValue(dispatchOrders)}</strong>
                  </div>
                </>
              )}
              <Link to="/sales/orders">View Full Queue <span aria-hidden="true">→</span></Link>
            </footer>
          </section>
          <OtherWarehousesCard healthData={healthData} inventory={inventory} loading={secondaryLoading}
            divisionId={appliedFilters.divisionId} divisionCode={activeDivision?.divisionCode} />
          <MachinePerformance items={machinePerf} unitByDepartment={unitByDepartment} loading={secondaryLoading} nav={navigate} />
        </div>
      </div>

      <MainStoreCard healthData={healthData} inventory={inventory} loading={secondaryLoading} nav={navigate} />
      <div className="dh-pair">
        <QuickActions nav={navigate} />
      </div>

      <ItemDetailModal
        open={itemDetailVisible}
        loading={itemDetailLoading}
        item={itemDetail}
        route={itemRoute}
        onClose={() => setItemDetailVisible(false)}
        onOpenItemMaster={() => { setItemDetailVisible(false); navigate('/master-data/items'); }}
      />
      </DashboardMotion>
    </TabKeepAlive>
  );
};

export default function Dashboard() {
  return (
    <DashboardTheme>
      <DashboardContent />
    </DashboardTheme>
  );
}
