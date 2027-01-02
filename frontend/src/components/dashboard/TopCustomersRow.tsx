import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Button, Spin } from 'antd';
import { RightOutlined, TrophyOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { matchesTabRefresh, TAB_REFRESH_EVENT } from '../../services/tabSessionCache';
import { DateRangePreset, dateRangePresetToFilters } from './dashboardShared';
import { getFiscalYearFromIso } from '../../utils/fiscalYear';
import { fmtFigure } from './dashboardHomeUi';
import { SplitBar } from './kpiVisuals';
import { dual, pairs, type Paired } from './productionUnits';
import dashboardService, {
  DashboardFilters,
  DashboardOrderLoadByUnit,
  DashboardTopCustomersResponse,
} from '../../services/dashboardService';

export interface CustomerSalesItem {
  paired?: Paired;
  id: string;
  name: string;
  code: string;
  salesGross: number;
  cartons: number;
  sharePct: number;
  rank: number;
  /** Unit of `salesGross`: GRS, M or KG. */
  unit: string;
  otherUnits: Array<{ unit: string; quantity: number }>;
}

/** Order load per unit, main unit first. Units are never added together. */
export interface PeriodSummaryData {
  paired?: Partial<Record<Exclude<keyof DashboardOrderLoadByUnit, 'unit'>, Paired>>;
  priorOpenOrdersCount: number;
  periodNewOrdersCount: number;
  units: DashboardOrderLoadByUnit[];
}

interface TopCustomersRowProps {
  customers?: CustomerSalesItem[];
  loading?: boolean;
  dateRangePreset?: DateRangePreset;
  appliedFilters?: DashboardFilters;
  lastEntryDate?: string | null;
  customRange?: [string, string];
  divisionLabel?: string;
  divisionReady?: boolean;
  onViewAll?: () => void;
  onOpenCustomer?: (customer: CustomerSalesItem) => void;
  onQuickAction?: () => void;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const EMPTY_PERIOD_SUMMARY: PeriodSummaryData = {
  priorOpenOrdersCount: 0,
  periodNewOrdersCount: 0,
  units: [],
};

function parseIsoParts(iso?: string | null): { year: number; month: number; day: number } | null {
  if (!iso) return null;
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return {
    year: parseInt(m[1], 10),
    month: parseInt(m[2], 10),
    day: parseInt(m[3], 10),
  };
}

function formatMonthYear(iso?: string | null, short = false): string {
  const parts = parseIsoParts(iso);
  if (!parts) return '';
  const list = short ? SHORT_MONTHS : MONTH_NAMES;
  const monthLabel = list[parts.month - 1] || '';
  return monthLabel ? `${monthLabel} ${parts.year}` : String(parts.year);
}

function formatFiscalYearRangeLabel(iso?: string | null): string {
  const fy = getFiscalYearFromIso(iso);
  return fy ? fy.fullLabel : '';
}

function formatCustomRange(dateFrom?: string, dateTo?: string): string {
  const f = parseIsoParts(dateFrom);
  const t = parseIsoParts(dateTo);
  if (f && t) {
    if (dateFrom === dateTo) {
      return `${SHORT_MONTHS[f.month - 1]} ${f.day}, ${f.year}`;
    }
    if (f.year === t.year) {
      return `${SHORT_MONTHS[f.month - 1]} ${f.day} - ${SHORT_MONTHS[t.month - 1]} ${t.day}, ${t.year}`;
    }
    return `${dateFrom} to ${dateTo}`;
  }
  if (dateFrom) return `From ${dateFrom}`;
  if (dateTo) return `Up to ${dateTo}`;
  return 'Selected Period';
}

export function getTopCustomersPresetTitle(preset?: DateRangePreset): string {
  switch (preset) {
    case 'lastMonth':
      return 'Top Customers Last Month';
    case 'thisMonth':
      return 'Top Customers This Month';
    case 'thisQuarter':
      return 'Top Customers This Quarter';
    case 'lastQuarter':
      return 'Top Customers Last Quarter';
    case 'thisYear':
      return 'Top Customers This Year';
    case 'lastYear':
      return 'Top Customers Last Year';
    case 'today':
      return 'Top Customers Today';
    case 'yesterday':
      return 'Top Customers Yesterday';
    case 'custom':
      return 'Top Customers Selected Period';
    default:
      return 'Top Customers This Month';
  }
}

export function getTopCustomersPresetBadge(
  preset: DateRangePreset | undefined,
  dateFrom?: string,
  dateTo?: string,
): string {
  switch (preset) {
    case 'thisMonth': {
      const label = formatMonthYear(dateFrom || dateTo, false);
      return label ? `${label} Sales & Orders` : 'This Month Sales & Orders';
    }
    case 'lastMonth': {
      const label = formatMonthYear(dateFrom || dateTo, true);
      return label ? `Last Month Sales & Orders (${label})` : 'Last Month Sales & Orders';
    }
    case 'thisQuarter': {
      const q = formatCustomRange(dateFrom, dateTo);
      return q ? `This Quarter Sales & Orders (${q})` : 'This Quarter Sales & Orders';
    }
    case 'lastQuarter': {
      const q = formatCustomRange(dateFrom, dateTo);
      return q ? `Last Quarter Sales & Orders (${q})` : 'Last Quarter Sales & Orders';
    }
    case 'thisYear': {
      const fy = formatFiscalYearRangeLabel(dateFrom || dateTo);
      return fy ? `This Year Sales & Orders (${fy})` : 'This Year Sales & Orders';
    }
    case 'lastYear': {
      const fy = formatFiscalYearRangeLabel(dateFrom || dateTo);
      return fy ? `Last Year Sales & Orders (${fy})` : 'Last Year Sales & Orders';
    }
    case 'today':
      return dateFrom ? `Today Sales & Orders (${dateFrom})` : "Today's Sales & Orders";
    case 'yesterday':
      return dateFrom ? `Yesterday Sales & Orders (${dateFrom})` : "Yesterday's Sales & Orders";
    case 'custom':
      return `${formatCustomRange(dateFrom, dateTo)} Sales & Orders`;
    default:
      return 'Sales & Orders Summary';
  }
}

const TOP_CUSTOMERS_CACHE_TTL_MS = 30_000;
const responseCache = new Map<string, { payload: DashboardTopCustomersResponse; fetchedAt: number }>();

export function clearTopCustomersCache(): void {
  responseCache.clear();
}

export const TopCustomersRow: React.FC<TopCustomersRowProps> = ({
  customers,
  loading: externalLoading,
  dateRangePreset = 'thisMonth',
  appliedFilters,
  lastEntryDate,
  customRange,
  divisionLabel,
  divisionReady = true,
  onViewAll,
  onOpenCustomer,
}) => {
  const navigate = useNavigate();

  const [liveCustomers, setLiveCustomers] = useState<CustomerSalesItem[]>([]);
  const [periodSummary, setPeriodSummary] = useState<PeriodSummaryData>(EMPTY_PERIOD_SUMMARY);
  const [internalLoading, setInternalLoading] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const fetchSeqRef = useRef(0);

  useEffect(() => {
    const onRefresh = (evt: Event) => {
      if (matchesTabRefresh(evt, '/dashboard')) {
        clearTopCustomersCache();
        setRefreshNonce((n) => n + 1);
      }
    };
    window.addEventListener(TAB_REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, onRefresh);
  }, []);

  const effectiveDateRange = useMemo(() => {
    if (appliedFilters?.dateFrom || appliedFilters?.dateTo) {
      return { dateFrom: appliedFilters.dateFrom, dateTo: appliedFilters.dateTo };
    }
    return dateRangePresetToFilters(dateRangePreset, lastEntryDate, customRange);
  }, [appliedFilters?.dateFrom, appliedFilters?.dateTo, dateRangePreset, lastEntryDate, customRange]);

  useEffect(() => {
    if (!divisionReady) return;

    const seq = ++fetchSeqRef.current;
    const divisionId = appliedFilters?.divisionId || undefined;
    const cacheKey = `${effectiveDateRange.dateFrom || ''}|${effectiveDateRange.dateTo || ''}|${divisionId || 'ALL'}`;
    const cached = refreshNonce === 0 ? responseCache.get(cacheKey) : undefined;

    const applyPayload = (data: DashboardTopCustomersResponse) => {
      const s = data.summary;
      const mainUnit = s?.unit || 'GRS';
      setPeriodSummary({
        paired: pairs<PeriodSummaryData['paired']>(s),
        priorOpenOrdersCount: Number(s?.priorOpenOrdersCount || 0),
        periodNewOrdersCount: Number(s?.periodNewOrdersCount || 0),
        units: s?.byUnit?.length ? s.byUnit : [{
          unit: mainUnit,
          priorOpenPending: Number(s?.priorOpenPendingGross || 0),
          periodNewOrders: Number(s?.periodNewOrdersGross || 0),
          totalOrderLoad: Number(s?.totalOrderLoadGross || 0),
          totalSold: Number(s?.totalSoldGross || 0),
          remainingBalance: Number(s?.remainingBalanceGross || 0),
        }],
      });

      const formatted: CustomerSalesItem[] = (data.topCustomers || []).slice(0, 3).map((c, idx) => ({
        paired: pairs<Paired>(c),
        id: c.id,
        name: c.name,
        code: c.code || '',
        salesGross: Number(c.salesGross || 0),
        cartons: Number(c.cartons || 0),
        sharePct: Number(c.sharePct || 0),
        rank: Number(c.rank || idx + 1),
        unit: c.unit ?? mainUnit,
        otherUnits: c.otherUnits ?? [],
      }));
      setLiveCustomers(formatted);
    };

    if (cached && Date.now() - cached.fetchedAt < TOP_CUSTOMERS_CACHE_TTL_MS) {
      applyPayload(cached.payload);
      return;
    }

    let isMounted = true;
    const loadTopCustomers = async () => {
      try {
        setInternalLoading(true);
        const res = await dashboardService.getSalesTopCustomers({
          dateFrom: effectiveDateRange.dateFrom,
          dateTo: effectiveDateRange.dateTo,
          divisionId,
        });
        if (!isMounted || seq !== fetchSeqRef.current) return;
        if (res?.success && res.data) {
          responseCache.set(cacheKey, { payload: res.data, fetchedAt: Date.now() });
          applyPayload(res.data);
        }
      } catch (err) {
        if (!isMounted || seq !== fetchSeqRef.current) return;
        console.warn('Top customers fetch error:', err);
        setLiveCustomers([]);
        setPeriodSummary(EMPTY_PERIOD_SUMMARY);
      } finally {
        if (isMounted && seq === fetchSeqRef.current) {
          setInternalLoading(false);
        }
      }
    };

    void loadTopCustomers();
    return () => {
      isMounted = false;
    };
  }, [
    divisionReady,
    effectiveDateRange.dateFrom,
    effectiveDateRange.dateTo,
    appliedFilters?.divisionId,
    refreshNonce,
  ]);

  const displayList = customers !== undefined ? customers : liveCustomers;
  const isLoading = Boolean(externalLoading || internalLoading || !divisionReady);
  const rowTitle = getTopCustomersPresetTitle(dateRangePreset);
  const rowSubLabel = getTopCustomersPresetBadge(
    dateRangePreset,
    effectiveDateRange.dateFrom,
    effectiveDateRange.dateTo,
  );

  const handleCardClick = (c: CustomerSalesItem) => {
    if (onOpenCustomer) {
      onOpenCustomer(c);
    } else {
      navigate('/customers/analytics');
    }
  };

  const handleViewAll = () => {
    if (onViewAll) {
      onViewAll();
    } else {
      navigate('/customers/analytics');
    }
  };

  const loads = periodSummary.units;
  /** Share of everything sold in the customer's unit, not only of the top three. */
  const shareOf = (c: CustomerSalesItem): number => {
    const sold = loads.find((u) => u.unit === c.unit)?.totalSold ?? 0;
    return sold > 0 ? Math.min(100, (c.salesGross / sold) * 100) : 0;
  };

  /** Whole percentages that always add up to 100. Null when there is no load to split. */
  const splitOf = (u: DashboardOrderLoadByUnit): { sold: number; remaining: number } | null => {
    if (u.totalOrderLoad <= 0) return null;
    const remaining = Math.max(0, Math.min(100, Math.round((u.remainingBalance / u.totalOrderLoad) * 100)));
    return { sold: 100 - remaining, remaining };
  };

  return (
    <section className="dh-customers">
      <div className="dh-customers__head">
        <h2>{rowTitle}</h2>
        <span data-testid="top-customers-period-badge">{rowSubLabel}</span>
        <span data-testid="top-customers-division-badge">{divisionLabel || 'All Divisions'}</span>
        {isLoading && <Spin size="small" />}
        <Button type="link" size="small" className="dh-link" onClick={handleViewAll}>
          View All <RightOutlined />
        </Button>
      </div>

      <div style={{ fontVariantNumeric: 'tabular-nums' }} className="dh-customers__grid">
        <button type="button" data-testid="total-order-load-card" className="dh-tile dh-tile--wide dh-accent--primary" onClick={handleViewAll}>
          <span className="dh-label">Total Order Load</span>
          {loads.map((u) => {
            const split = splitOf(u);
            return (
              <span
                key={u.unit}
                className="dh-load"
                title={`${periodSummary.priorOpenOrdersCount} orders open before this period and ${periodSummary.periodNewOrdersCount} new orders`}
              >
                <strong className="dh-load__total">{dual(u.totalOrderLoad, u.unit, periodSummary.paired?.totalOrderLoad)}</strong>
                <SplitBar parts={split ? [{ value: split.sold, tone: 'accent' }, { value: split.remaining, tone: 'soft' }] : []} />
                <span className="dh-load__legend">
                  <span>
                    <i className="dh-dot dh-mark--accent" />
                    {split && <strong>{split.sold}%</strong>}
                    <span>Sold {dual(u.totalSold, u.unit, periodSummary.paired?.totalSold)}</span>
                  </span>
                  <span>
                    <i className="dh-dot dh-mark--soft" />
                    {split && <><strong>{split.remaining}%</strong> <span>Remaining</span></>}
                    <span>Balance {dual(u.remainingBalance, u.unit, periodSummary.paired?.remainingBalance)}</span>
                  </span>
                </span>
                <span className="dh-pills">
                  <span className="dh-pill" style={{ whiteSpace: 'normal' }}>Prior {dual(u.priorOpenPending, u.unit, periodSummary.paired?.priorOpenPending)}</span>
                  <span className="dh-pill dh-pill--accent" style={{ whiteSpace: 'normal' }}>New {dual(u.periodNewOrders, u.unit, periodSummary.paired?.periodNewOrders)}</span>
                </span>
              </span>
            );
          })}
        </button>

        {displayList.length === 0 ? (
          <div data-testid="top-customers-empty-card" className="dh-tile dh-tile--empty">
            <strong>{isLoading ? 'Loading dispatches' : 'No customer dispatches in this selection'}</strong>
            {!isLoading && (
              <span className="dh-muted">No confirmed shipments for {divisionLabel || 'All Divisions'} in this period</span>
            )}
          </div>
        ) : (
          displayList.slice(0, 3).map((item, idx) => (
            <button
              key={item.id || idx}
              type="button"
              data-testid={`top-customer-card-${idx + 1}`}
              className={`dh-tile ${item.rank === 1 ? 'dh-tile--first dh-accent--warning' : 'dh-accent--primary'}`}
              onClick={() => handleCardClick(item)}
            >
              <span className="dh-tile__top">
                <span className="dh-pill dh-pill--accent">{item.rank === 1 && <TrophyOutlined />}No. {item.rank}</span>
                {item.code && <span className="dh-muted">{item.code}</span>}
              </span>
              <span className="dh-tile__name" title={item.name}>{item.name}</span>
                <span className="dh-figure dh-figure--next" style={{ whiteSpace: 'normal' }}>{dual(item.salesGross, item.unit, item.paired)} <small>sold</small></span>
              {shareOf(item) > 0 && (
                <span className="dh-tile__share">
                  <SplitBar parts={[{ value: shareOf(item), tone: 'accent' }]} total={100} />
                  <span><strong>{fmtFigure(shareOf(item))}%</strong> of sold</span>
                </span>
              )}
              <span className="dh-muted">
                  {item.otherUnits.map(u => dual(u.quantity, u.unit, item.paired)).join(' · ')}
              </span>
            </button>
          ))
        )}
      </div>
    </section>
  );
};

export default TopCustomersRow;
