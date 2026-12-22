import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Typography, theme } from 'antd';
import dayjs from 'dayjs';
import { TabKeepAlive } from '../../components/shared';
import dashboardService from '../../services/dashboardService';
import type { FilterOption } from '../../services/dashboardService';
import { tabSessionCache } from '../../services/tabSessionCache';
import { joinQuantities } from '../../utils/quantityUnits';
import {
  DATE_RANGE_PRESET_OPTIONS, DEFAULT_DATE_RANGE_PRESET, fmtCompact, fmtQty,
} from '../../components/dashboard/dashboardShared';
import { loadDashboard2027, orderLoadUnit, percentChange } from '../../components/dashboard2027/dashboard2027Data';
import type { Dashboard2027Data, Dashboard2027Filters } from '../../components/dashboard2027/dashboard2027Data';
import FilterStrip, { divisionLabel } from '../../components/dashboard2027/FilterStrip';
import TickBarKpiCard from '../../components/dashboard2027/TickBarKpiCard';
import TopCustomersCard from '../../components/dashboard2027/TopCustomersCard';
import BreakdownDonutCard from '../../components/dashboard2027/BreakdownDonutCard';
import TargetActualCard from '../../components/dashboard2027/TargetActualCard';
import SpotlightCard from '../../components/dashboard2027/SpotlightCard';
import SalesSpotlightCard from '../../components/dashboard2027/SalesSpotlightCard';
import { CustomerBreakdownCard, MaintenanceCard, StageOutputCard } from '../../components/dashboard2027/ExecutiveCharts';
import BottomBar from '../../components/dashboard2027/BottomBar';
import CustomerTicker from '../../components/dashboard2027/CustomerTicker';
import OperationsStrip from '../../components/dashboard2027/OperationsStrip';
import QuickJumpDock, { JumpTarget } from '../../components/dashboard2027/QuickJumpDock';
import '../../components/dashboard2027/dashboard2027.css';
import { ExecutiveLoadingState } from '../sales/SalesMarketingDashboard';

const TAB_ID = '/dashboard-2027';
const DEFAULT_DIVISION_CODES = ['DIV-001-SPI', 'DIV-SPD'];

interface AppliedFilters extends Dashboard2027Filters {
  /** Names as they were when applied, so the subtitle never follows the draft. */
  scopeLabel: string;
}

interface Snapshot {
  data: Dashboard2027Data;
  draft: Dashboard2027Filters;
  applied: AppliedFilters;
  divisions: FilterOption[];
  shifts: FilterOption[];
}

// The tab cache outlives a browser reload; a reload must show fresh figures.
let hasBooted = false;
const readSnapshot = (): Snapshot | undefined => {
  if (!hasBooted) {
    hasBooted = true;
    tabSessionCache.remove(TAB_ID);
    return undefined;
  }
  return tabSessionCache.get<Snapshot>(TAB_ID);
};

const findDefaultDivision = (options: FilterOption[]): FilterOption | undefined =>
  options.find((d) => DEFAULT_DIVISION_CODES.includes((d.divisionCode ?? '').trim().toUpperCase()))
  ?? options.find((d) => d.name.trim().toLowerCase() === 'spoke division');

const presetLabel = (preset: Dashboard2027Filters['preset']): string =>
  DATE_RANGE_PRESET_OPTIONS.find((o) => o.value === preset)?.label ?? 'Selected Period';

const describeScope = (
  filters: Dashboard2027Filters, divisions: FilterOption[], sections: FilterOption[], shifts: FilterOption[],
): string => {
  const division = divisions.find((d) => d.id === filters.divisionId);
  return [
    division ? divisionLabel(division) : 'All Divisions',
    sections.find((s) => s.id === filters.sectionId)?.name,
    shifts.find((s) => s.id === filters.shiftId)?.name,
  ].filter(Boolean).join(' · ');
};

/** Meters run into millions, so they keep two decimals: 4.60M. */
const heroQuantity = (value: number, unit: string): string => (unit === 'M' && value >= 1_000_000
  ? `${(value / 1_000_000).toFixed(2)}M`
  : fmtCompact(value));

const sameFilters = (a: Dashboard2027Filters, b: Dashboard2027Filters): boolean =>
  a.divisionId === b.divisionId && a.sectionId === b.sectionId && a.shiftId === b.shiftId && a.preset === b.preset
  && (a.preset !== 'custom' || a.customRange?.join() === b.customRange?.join());

const Dashboard2027: React.FC = () => {
  const { token } = theme.useToken();
  const [snapshot] = useState(readSnapshot);

  const [divisions, setDivisions] = useState<FilterOption[]>(snapshot?.divisions ?? []);
  const [sections, setSections] = useState<FilterOption[]>([]);
  const [shifts, setShifts] = useState<FilterOption[]>(snapshot?.shifts ?? []);
  const [draft, setDraft] = useState<Dashboard2027Filters>(snapshot?.draft ?? { preset: DEFAULT_DATE_RANGE_PRESET });
  // `applied` drives every query and card; `draft` reaches it only through Apply Filters.
  const [applied, setApplied] = useState<AppliedFilters | null>(snapshot?.applied ?? null);
  const appliedRef = useRef(applied);
  const [data, setData] = useState<Dashboard2027Data | null>(snapshot?.data ?? null);
  const [loading, setLoading] = useState(!snapshot);
  const requestRef = useRef(0);
  // Counts applied filter changes; each one replays the card entrance.
  const [entrance, setEntrance] = useState(0);

  const load = useCallback(async (filters: AppliedFilters, replayEntrance = false) => {
    requestRef.current += 1;
    const request = requestRef.current;
    setLoading(true);
    const next = await loadDashboard2027(filters);
    if (request !== requestRef.current) return;
    // Filters and figures change together, so labels always match the numbers.
    setApplied(filters);
    setData(next);
    setLoading(false);
    if (replayEntrance) setEntrance((n) => n + 1);
  }, []);

  /** First load and header Refresh: reuses the applied filters, never the draft. */
  const loadInitial = useCallback(async () => {
    const [divisionRes, shiftRes] = await Promise.allSettled([
      dashboardService.getFilterDivisions(),
      dashboardService.getFilterShifts(),
    ]);
    const divisionOptions = divisionRes.status === 'fulfilled' && divisionRes.value.success ? divisionRes.value.data : [];
    if (divisionOptions.length) setDivisions(divisionOptions);
    if (shiftRes.status === 'fulfilled' && shiftRes.value.success) setShifts(shiftRes.value.data);

    if (!appliedRef.current) {
      const initial: Dashboard2027Filters = {
        divisionId: findDefaultDivision(divisionOptions)?.id,
        preset: DEFAULT_DATE_RANGE_PRESET,
      };
      appliedRef.current = { ...initial, scopeLabel: describeScope(initial, divisionOptions, [], []) };
      setDraft(initial);
    }
    await load(appliedRef.current);
  }, [load]);

  // Section options follow the draft division. Options only: no dashboard query.
  useEffect(() => {
    let stale = false;
    setSections([]);
    if (draft.divisionId) {
      dashboardService.getFilterSections(draft.divisionId)
        .then((res) => { if (!stale && res.success) setSections(res.data); })
        .catch(() => undefined);
    }
    return () => { stale = true; };
  }, [draft.divisionId]);

  const handleApply = () => {
    const next: AppliedFilters = { ...draft, scopeLabel: describeScope(draft, divisions, sections, shifts) };
    appliedRef.current = next;
    void load(next, true);
  };

  const firstLoad = loading && !data;
  const production = data?.production ?? null;
  const sales = data?.sales ?? null;
  const dispatch = data?.dispatch ?? null;
  const orderLoad = data?.orderLoad ?? null;
  const totals = data?.productionSummary?.summary;
  const unit = orderLoadUnit(data?.kpis ?? null, orderLoad);
  /** Every unit side by side when the scope mixes them; null when there is only one. */
  const orderQuantities = (key: 'totalOrderLoad' | 'remainingBalance'): string | null => {
    const rows = orderLoad?.byUnit ?? [];
    return rows.length > 1 ? joinQuantities(rows.map((r) => ({ unit: r.unit, quantity: r[key] }))) : null;
  };

  const hours = (totals?.totalRunningHours ?? 0) + (totals?.totalDowntimeHours ?? 0);
  const efficiency = totals && hours > 0 ? (totals.totalRunningHours / hours) * 100 : null;
  const achievement = production && production.target > 0 ? (production.actual / production.target) * 100 : null;

  const dates = data
    ? `${dayjs(data.range.from).format('MMM D, YYYY')} – ${dayjs(data.range.to).format('MMM D, YYYY')}`
    : '';
  const changeLabel = data ? `vs. previous ${data.range.days === 1 ? 'day' : `${data.range.days} days`}` : '';
  // Charts remount when the applied filters change, so no hover state survives.
  const scopeKey = [
    applied?.divisionId, applied?.sectionId, applied?.shiftId, data?.range.from, data?.range.to,
  ].join('|');
  const customersTitle = applied && applied.preset !== 'custom'
    ? `Top Customers ${presetLabel(applied.preset)}`
    : 'Top Customers';

  return (
    <TabKeepAlive
      tabId={TAB_ID}
      load={loadInitial}
      serialize={() => (data && applied && !loading ? { data, draft, applied, divisions, shifts } : undefined)}
    >
      <div className={`d27 d27-enter-${entrance % 2 ? 'b' : 'a'}`}>
        <Typography.Text type="secondary">
          {applied && data ? `${applied.scopeLabel} · ${dates}` : 'Loading live figures'}
        </Typography.Text>

        <FilterStrip
          draft={draft}
          divisions={divisions}
          sections={sections}
          shifts={shifts}
          pending={Boolean(applied && !sameFilters(draft, applied))}
          loading={loading}
          onChange={setDraft}
          onApply={handleApply}
        />

        {data && data.failed.length > 0 && (
          <Alert
            type="warning"
            showIcon
            message={`Some figures could not be loaded: ${data.failed.join(', ')}.`}
            description="Your role may not include access to them. Use Refresh to try again."
          />
        )}

        {firstLoad ? (
          <ExecutiveLoadingState
            title="Loading 2027 Dashboard..."
            subtitle="Aggregating production, sales, dispatch, and maintenance figures"
          />
        ) : (
        <>
        <div className={`d27-bento${loading && data ? ' d27-bento--refreshing' : ''}`} aria-busy={loading}>
          <div className="d27-main">
            <JumpTarget id="overview">
              <TickBarKpiCard
                title="Production Efficiency"
                subtitle="Running hours out of total machine hours"
                percent={efficiency}
                emptyText={totals ? 'No machine hours recorded in this period' : 'Production summary is unavailable'}
                loading={firstLoad}
                facts={[
                  { label: 'Running', value: `${fmtQty(totals?.totalRunningHours ?? 0)} h` },
                  { label: 'Downtime', value: `${fmtQty(totals?.totalDowntimeHours ?? 0)} h` },
                  { label: 'Target Achieved', value: achievement === null ? 'No target' : `${achievement.toFixed(1)}%` },
                ]}
              />
            </JumpTarget>
            <TickBarKpiCard
              title="Order Fulfillment"
              subtitle="Dispatched out of open and new orders"
              percent={orderLoad && orderLoad.totalOrderLoadGross > 0 ? orderLoad.fulfillmentPct : null}
              emptyText={orderLoad ? 'No orders in this period' : 'Order figures are unavailable'}
              loading={firstLoad}
              highlight={dispatch ? {
                label: 'Total Dispatched',
                value: dispatch.total,
                detail: `${fmtQty(dispatch.deliveryCount)} posted ${dispatch.deliveryCount === 1 ? 'delivery' : 'deliveries'}${dispatch.unposted ? ` · ${dispatch.unposted.total} awaiting stock posting` : ''}`,
              } : undefined}
              facts={[
                { label: 'Order Load', value: orderQuantities('totalOrderLoad') ?? `${fmtQty(orderLoad?.totalOrderLoadGross ?? 0)} ${unit}` },
                { label: 'Pending', value: orderQuantities('remainingBalance') ?? `${fmtQty(orderLoad?.remainingBalanceGross ?? 0)} ${unit}` },
                { label: 'Orders', value: fmtQty(orderLoad?.committedOrdersCount ?? 0) },
              ]}
            />
            <JumpTarget id="customers">
              <TopCustomersCard
                title={customersTitle}
                dispatched={data?.dispatchedCustomers ?? null}
                invoiced={sales?.customers ?? null}
                dispatchUnit={dispatch?.unit ?? unit}
                unposted={dispatch?.unposted?.total}
                loading={firstLoad}
              />
            </JumpTarget>
            <JumpTarget id="breakdown">
              <BreakdownDonutCard
                summary={data?.productionSummary ?? null}
                orderLoad={orderLoad}
                orderUnit={unit}
                filters={applied}
                range={data?.range ?? null}
                periodLabel={dates}
                scopeKey={scopeKey}
                loading={firstLoad}
              />
            </JumpTarget>
            <JumpTarget id="trends" className="d27-wide">
              <TargetActualCard
                production={production}
                dispatch={dispatch}
                periodLabel={dates}
                scopeKey={scopeKey}
                loading={firstLoad}
              />
            </JumpTarget>
          </div>

          <div className="d27-spotlight">
            <SpotlightCard
              tone="theme"
              chart="bars"
              title="Total Production"
              headline={production && `${heroQuantity(production.actual, production.unit)} ${production.unit}`}
              exact={production ? `${fmtQty(production.actual)} ${production.unit}` : undefined}
              caption={production?.otherUnits.length ? `Plus ${production.otherUnits.map((o) => `${fmtCompact(o.actual)} ${o.unit}${o.stages ? ` (${o.stages})` : ''}`).join(' and ')}` : 'Output across all departments'}
              change={production && percentChange(production.actual, production.previousActual)}
              detail={production?.previousActual ? changeLabel : 'No earlier period to compare'}
              series={(production?.series ?? []).map((p) => ({ label: p.label, value: p.actual, offDay: p.offDay }))}
              chartKey={scopeKey}
              formatValue={(v) => `${fmtQty(Math.round(v))} ${production?.unit ?? ''}`}
              loading={firstLoad}
            />
            <SalesSpotlightCard
              dispatch={dispatch}
              sales={sales}
              changeLabel={changeLabel}
              scopeKey={scopeKey}
              loading={firstLoad}
            />
          </div>
        </div>

        <div className={`d27-exec${loading && data ? ' d27-bento--refreshing' : ''}`}>
          <StageOutputCard
            summary={data?.productionSummary ?? null}
            divisionId={applied?.divisionId}
            kind={data?.kpis?.divisionKind}
            scopeKey={scopeKey}
            loading={firstLoad}
          />
          <CustomerBreakdownCard ranking={data?.ranking ?? null} unit={dispatch?.unit ?? unit} loading={firstLoad} />
          <MaintenanceCard
            jobCards={data?.jobCards ?? null}
            machines={data?.machines ?? null}
            shiftApplied={Boolean(applied?.shiftId)}
            loading={firstLoad}
          />
        </div>
        </>
        )}

        {data?.kpis && <JumpTarget id="operations"><OperationsStrip kpis={data.kpis} /></JumpTarget>}
        <span style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>
          Production totals add the output of every department, so the same material is counted at each stage it passes through.
        </span>
        <BottomBar>
          <QuickJumpDock hidden={data?.kpis ? [] : ['operations']} />
          {data?.ranking && applied && (
            <CustomerTicker ranking={data.ranking} scopeLabel={`${applied.scopeLabel}, ${dates}`} scopeKey={scopeKey} />
          )}
        </BottomBar>
      </div>
    </TabKeepAlive>
  );
};

export default Dashboard2027;
