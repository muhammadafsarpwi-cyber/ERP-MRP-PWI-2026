import { amount, pairs, quantityParts, type Paired } from './productionUnits';
import React, { useMemo, useState } from 'react';
import { RightOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Pagination, theme } from 'antd';
import { FastColor } from '@ant-design/fast-color';
import { contrastRatio, ensureMinContrast } from '../../theme/colorUtils';
import { diagonalExpandIcon } from '../../pages/sales/salesAnalyticsUi';
import type { ExecutiveKpis, SalesOrderSummary, SalesOrderSummaryOrder } from '../../services/dashboardService';
import { fmtInt, PillTrack, titleCase } from './dashboardHomeUi';
import {
  EmptyState,
  SectionCard,
  SkeletonRows,
} from './dashboardShared';

export interface SalesOrdersCardProps {
  data: SalesOrderSummary | null;
  quarter?: { label: string; dates: string; dispatch?: ExecutiveKpis['dispatch'] };
  pageSize?: number;
  loading: boolean;
  onViewAll: () => void;
}

const orderDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});

function formatOrderDate(iso: string | null) {
  const date = Date.parse(iso?.slice(0, 10) ?? '');
  return Number.isFinite(date) ? orderDate.format(date) : 'Date unavailable';
}

const statusLabels = {
  PROCESSING: 'Processing',
  CONFIRMED: 'Confirmed',
  ALL: 'All',
  COMPLETED: 'Fully Dispatched',
  DELIVERED: 'Delivered',
} as const;
type StatusFilter = keyof typeof statusLabels;
const statuses = Object.keys(statusLabels) as StatusFilter[];

function matchesStatus(order: SalesOrderSummaryOrder, filter: StatusFilter) {
  if (filter === 'ALL') return true;
  const status = order.status.trim().toUpperCase();
  if (status === 'DELIVERED') return filter === 'DELIVERED';
  if (order.isCompleted) return filter === 'COMPLETED';
  return status === filter;
}

function sumOrders(orders: SalesOrderSummaryOrder[], fallbackUnit: string) {
  const totals = new Map<string, { unit: string; ordered: number; dispatched: number; balance: number }>();
  const add = (unit: string, row: DispatchRow) => {
    const total = totals.get(unit) ?? { unit, ordered: 0, dispatched: 0, balance: 0 };
    total.ordered += Number(row.orderedGrs ?? 0);
    total.dispatched += Number(row.dispatchedGrs ?? 0);
    total.balance += Number(row.balanceGrs ?? 0);
    totals.set(unit, total);
  };
  for (const order of orders) {
    const unit = order.unit ?? fallbackUnit;
    add(unit, order);
    // The order total already includes every line in its primary unit.
    if (order.hasOtherUnits) {
      for (const item of order.items) {
        if (item.unit && item.unit !== unit) add(item.unit, item);
      }
    }
  }
  return Array.from(totals.values());
}

/** Shared by the sales and inventory rows so both follow the active dashboard theme. */
export function useDashboardRowStyles() {
  const { token } = theme.useToken();
  return useMemo(() => {
    const surface = new FastColor(token.colorBgContainer).onBackground(token.colorBgLayout);
    const detail = new FastColor(token.colorFillAlter).onBackground(surface);
    const rowSurfaces = [surface, detail].flatMap(bg => [bg, bg.mix(token.colorPrimary, 5)]);
    const readable = (first: string, percent = 100, second = token.colorText, pill = false) => {
      const mix = new FastColor(first).mix(second, 100 - percent).onBackground(surface);
      const backgrounds = rowSurfaces.map(bg => (pill ? bg.mix(token.colorPrimary, 9) : bg).toHexString());
      const base = mix.toHexString();
      const adjusted = backgrounds.reduce((color, bg) => ensureMinContrast(color, bg), base);
      if (backgrounds.some(bg => contrastRatio(adjusted, bg) < 4.5)) return token.colorText;
      if (adjusted !== base) return adjusted;
      return percent === 100 ? first : `color-mix(in srgb, ${first} ${percent}%, ${second})`;
    };
    const code = { color: readable(token.colorInfo, 85, token.colorPrimary), fontWeight: token.fontWeightStrong,
      fontVariantNumeric: 'tabular-nums' } as const;
    const name = { color: readable(token.colorWarning, 58), fontWeight: token.fontWeightStrong };
    const pill = {
      display: 'inline-block', color: readable(token.colorPrimary, 72, token.colorText, true),
      background: `color-mix(in srgb, ${token.colorPrimary} 9%, transparent)`,
      border: `1px solid color-mix(in srgb, ${token.colorPrimary} 32%, transparent)`,
      borderRadius: token.borderRadiusLG, paddingInline: token.paddingXXS, fontSize: token.fontSizeSM,
      fontVariantNumeric: 'tabular-nums', lineHeight: token.lineHeightSM,
    } as const;
    return { code, name, pill, hover: `color-mix(in srgb, ${token.colorPrimary} 5%, transparent)` };
  }, [token]);
}

type OrderPairs = Record<'ordered' | 'dispatched' | 'pendingBalance', Paired>;
type StatusTotals = Partial<Record<Exclude<StatusFilter, 'COMPLETED'> | 'FULLY_DISPATCHED', OrderPairs & { count: number }>>;
const statusKey = (tab: StatusFilter) => tab === 'COMPLETED' ? 'FULLY_DISPATCHED' : tab;

function qty(value: number, unit = 'GRS', paired?: Paired) {
  const parts = quantityParts(amount(paired, unit, value), unit, paired);
  return <>{parts.value} <small>{parts.unit}</small>
    {parts.note && <small className="dh-sub" style={{ display: 'block', whiteSpace: 'normal', color: 'inherit' }}>{parts.note}</small>}
  </>;
}

type DispatchRow = Pick<SalesOrderSummaryOrder, 'orderedGrs' | 'dispatchedGrs' | 'balanceGrs' | 'status'>;

function DispatchProgress({ row }: { row: DispatchRow }) {
  const { token } = theme.useToken();
  const ordered = Number(row.orderedGrs);
  const dispatched = Number(row.dispatchedGrs);
  const balance = Number(row.balanceGrs);
  const percent = ordered > 0 ? Math.min(100, Math.round((dispatched / ordered) * 100)) : 0;
  const status = row.status?.trim().toUpperCase();
  const draft = status === 'DRAFT';
  const complete = ordered > 0 && balance === 0;
  const processing = dispatched > 0 && balance > 0;
  const label = draft ? 'Draft' : complete ? (status === 'DELIVERED' ? 'Delivered' : 'Completed')
    : processing ? 'Processing' : titleCase(row.status);
  const color = draft ? token.colorWarning : complete ? token.colorSuccess : token.colorPrimary;
  const background = draft ? token.colorWarningBg : complete ? token.colorSuccessBg : token.colorPrimaryBg;
  const text = draft ? token.colorWarningText : complete ? token.colorSuccessText : token.colorPrimaryText;

  return (
    <div style={{ minWidth: 96, fontVariantNumeric: 'tabular-nums' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.marginXS }}>
        <span style={{ color: text, background, border: `1px solid ${color}`, borderRadius: token.borderRadiusLG,
          paddingInline: token.paddingXS, fontSize: token.fontSizeSM, fontWeight: token.fontWeightStrong }}>
          {label}
        </span>
        <span style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{percent}%</span>
      </div>
      <div role="progressbar" aria-label="Dispatched" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
        style={{ height: 6, marginTop: token.marginXS, background: token.colorFillSecondary,
          borderRadius: token.borderRadiusSM, overflow: 'hidden' }}>
        <div style={{ width: `${percent}%`, height: '100%', background: color }} />
      </div>
    </div>
  );
}

const SalesOrdersCard: React.FC<SalesOrdersCardProps> = ({ data, quarter, pageSize: requestedPageSize, loading, onViewAll }) => {
  const pageSize = Math.max(15, requestedPageSize ?? 15);
  const { token } = theme.useToken();
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('PROCESSING');
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const orders = useMemo(
    () =>
      (Array.isArray(data?.recentOrders) ? data.recentOrders : []).map(o => {
        const items = Array.isArray(o.items) ? o.items : [];
        return {
          ...o,
          orderNumber: o.orderNumber ?? '',
          customerName: o.customerName ?? '',
          status: o.status ?? 'Draft',
          items,
          partsCount: typeof o.partsCount === 'number' ? o.partsCount : items.length,
          orderedGrs: Number(o.orderedGrs ?? 0),
          dispatchedGrs: Number(o.dispatchedGrs ?? 0),
          balanceGrs: Number(o.balanceGrs ?? 0),
          isCompleted: Boolean(o.isCompleted),
        };
      }),
    [data],
  );
  const breakdown = useMemo(
    () => (Array.isArray(data?.statusBreakdown) ? data.statusBreakdown : []),
    [data],
  );
  const summary = data?.summary;
  const totals = (summary as { statusTotals?: StatusTotals } | undefined)?.statusTotals;
  const active = totals?.[statusKey(statusFilter)];
  const booked = pairs<OrderPairs & { thisMonth: Paired; lastMonth: Paired }>(summary);

  const totalOrdersCount = useMemo(
    () => totals?.ALL?.count ?? (breakdown.reduce((acc, b) => acc + b.count, 0) || orders.length),
    [totals, breakdown, orders.length],
  );

  const tabs = useMemo(() => statuses.map(value => ({
    value, label: statusLabels[value],
    count: totals?.[statusKey(value)]?.count ?? orders.filter(order => matchesStatus(order, value)).length,
  })), [orders, totals]);

  const tabOrders = useMemo(
    () => orders.filter(order => matchesStatus(order, statusFilter)),
    [orders, statusFilter],
  );
  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tabOrders;
    return tabOrders.filter(o => {
      return (
        o.orderNumber.toLowerCase().includes(q) ||
        (o.customerName || '').toLowerCase().includes(q) ||
        o.items.some(
          it =>
            it.itemCode.toLowerCase().includes(q) ||
            it.itemName.toLowerCase().includes(q),
        )
      );
    });
  }, [tabOrders, search]);

  const current = Math.min(page, Math.max(1, Math.ceil(filteredOrders.length / pageSize)));
  const visibleOrders = filteredOrders.slice((current - 1) * pageSize, current * pageSize);

  const toggleExpand = (order: SalesOrderSummaryOrder) => {
    setExpandedId(prev => (prev === order.id ? null : order.id));
  };

  const units = summary?.byUnit?.length ? summary.byUnit : [{
    unit: summary?.unit ?? 'GRS',
    ordered: summary?.totalOrderedGrs ?? 0,
    dispatched: summary?.totalDispatchedGrs ?? 0,
    balance: summary?.totalBalanceGrs ?? 0,
    thisMonth: summary?.thisMonthGrs ?? 0,
    lastMonth: summary?.lastMonthGrs ?? 0,
  }];
  const tabTotals = useMemo(
    () => active ? [] : sumOrders(tabOrders, summary?.unit ?? 'GRS'),
    [active, tabOrders, summary?.unit],
  );
  const all = statusFilter === 'ALL';
  const activeUnits = active ? units.filter(({ unit }) =>
    units.length === 1 || [active.ordered, active.dispatched, active.pendingBalance].some(q => amount(q, unit) !== 0)
  ) : all && summary ? units : tabTotals;
  const displayed = activeUnits.length ? activeUnits : units.map(({ unit }) => ({ unit, ordered: 0, dispatched: 0, balance: 0 }));
  const figures = [
    { label: `${all ? 'TOTAL' : statusLabels[statusFilter].toUpperCase()} ORDERED`, accent: token.colorPrimary,
      values: displayed.map(u => [u.unit, u.ordered, active?.ordered] as const), count: active?.count ?? (all ? totalOrdersCount : tabOrders.length) },
    { label: 'DISPATCHED', accent: token.colorSuccess,
      values: displayed.map(u => [u.unit, u.dispatched, active?.dispatched] as const) },
    { label: 'PENDING BALANCE', accent: token.colorWarning,
      values: displayed.map(u => [u.unit, u.balance, active?.pendingBalance] as const) },
    { label: 'BOOKED THIS MONTH', accent: token.colorInfo,
      values: units.map(u => [u.unit, u.thisMonth, booked?.thisMonth] as const), count: summary?.thisMonthCount ?? 0 },
    { label: 'BOOKED LAST MONTH', accent: token.purple6,
      values: units.map(u => [u.unit, u.lastMonth, booked?.lastMonth] as const), count: summary?.lastMonthCount ?? 0 },
  ];

  const orderCount = orders.length < totalOrdersCount
    ? `Latest ${fmtInt(orders.length)} of ${fmtInt(totalOrdersCount)} orders`
    : `${fmtInt(totalOrdersCount)} orders`;
  const dispatch = quarter?.dispatch;
  const cell = { paddingBlock: token.paddingXS, verticalAlign: 'middle' } as const;
  const rowStyles = useDashboardRowStyles();
  const quantityColor = (key: string, value: number) => key === 'dispatched' ? token.colorSuccess
    : key === 'balance' ? (value > 0 ? token.colorWarning : token.colorTextSecondary) : token.colorText;
  return (
    <SectionCard
      title="Sales Orders"
      scope={quarter ? 'Selected Period' : 'All Order Dates'}
      className="dh-sales-orders"
      style={{ minWidth: 0, fontVariantNumeric: 'tabular-nums' }}
      subtitle={quarter ? `${quarter.dates} · ${orderCount}` : orderCount}
      extra={<Button type="link" size="small" className="dh-link" onClick={onViewAll}>View All <RightOutlined /></Button>}
    >
      <style>{`
        .dh-sales-orders .dh-table tbody > tr:not(.dh-table__detail):hover > td {
          background: ${rowStyles.hover};
        }
        .dh-sales-orders .is-num > small:not(.dh-sub), .dh-sales-orders .dh-figures dd > small { color: inherit; }
      `}</style>
      {orders.length > 0 && (
        <dl aria-label="Sales order totals" aria-live="polite" style={{
          display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 148px), 1fr))',
          gap: token.marginXS, margin: 0, marginBottom: token.marginMD, fontVariantNumeric: 'tabular-nums',
        }}>
          {figures.map(({ label, accent, values, count }) => (
            <div key={label} style={{
              display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: token.marginXXS,
              padding: token.paddingSM, borderRadius: token.borderRadiusLG, minWidth: 0,
              border: `1px solid color-mix(in srgb, ${accent} 20%, ${token.colorBorderSecondary})`,
              background: `linear-gradient(135deg, color-mix(in srgb, ${accent} 7%, ${token.colorBgContainer}), ${token.colorBgContainer})`,
              boxShadow: `inset 0 2px 0 color-mix(in srgb, ${accent} 52%, transparent)`,
            }}>
              <dt style={{
                fontSize: token.fontSizeSM, fontWeight: token.fontWeightStrong, lineHeight: token.lineHeightSM,
                color: token.colorTextSecondary, textWrap: 'balance', minHeight: '2.8em',
              }}>{label}</dt>
              {values.map(([unit, value, paired]) => (
                <dd key={unit} style={{
                  margin: 0, fontSize: token.fontSizeHeading4, lineHeight: token.lineHeightSM,
                  fontWeight: 700, color: token.colorText, maxWidth: '100%', overflowWrap: 'anywhere',
                  }}>{qty(value, unit, paired)}</dd>
              ))}
              {count !== undefined && (
                <dd style={{
                  margin: 0, marginTop: 'auto', paddingInline: token.paddingXS, borderRadius: 999,
                  fontSize: token.fontSizeSM, fontWeight: token.fontWeightStrong,
                  color: `color-mix(in srgb, ${accent} 26%, ${token.colorText})`,
                  background: `color-mix(in srgb, ${accent} 11%, transparent)`,
                }}>{fmtInt(count)} {count === 1 ? 'order' : 'orders'}</dd>
              )}
            </div>
          ))}
        </dl>
      )}
      {quarter && (
        <dl className="dh-figures">
          <div>
            <dt className="dh-label">Booked {quarter.label}</dt>
            {summary && totalOrdersCount > 0 && units.map(u => <dd key={u.unit}>{qty(u.ordered, u.unit, booked?.ordered)}</dd>)}
            <dd className="dh-muted">{summary
              ? `${fmtInt(totalOrdersCount)} new ${totalOrdersCount === 1 ? 'order' : 'orders'}`
              : loading ? 'Loading bookings' : 'Bookings unavailable'}</dd>
          </div>
          <div>
            <dt className="dh-label">Dispatched {quarter.label}</dt>
            {dispatch && Object.entries(dispatch.dispatched).map(([unit, amount]) => (
              <dd key={unit} style={{ color: token.colorSuccess }}>{qty(unit === 'PCS' ? amount / 144 : amount,
                unit === 'PCS' ? 'GRS' : unit === 'MTR' ? 'M' : unit, pairs<{ dispatched: Paired }>(dispatch)?.dispatched)}</dd>
            ))}
            <dd className="dh-muted">{dispatch
              ? `${fmtInt(dispatch.shipments)} ${dispatch.shipments === 1 ? 'shipment' : 'shipments'} across all order dates`
              : loading ? 'Loading shipments' : 'Shipments unavailable'}</dd>
          </div>
        </dl>
      )}
      {loading && orders.length === 0 ? (
        <SkeletonRows rows={5} />
      ) : orders.length === 0 ? (
        <EmptyState title="No sales orders for this selection" />
      ) : (
        <>
          <div className="dh-toolbar">
            <PillTrack<StatusFilter>
              label="Order status"
              value={statusFilter}
              onChange={status => { setStatusFilter(status); setPage(1); }}
              options={tabs}
            />
            <Input
              size="small"
              allowClear
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              prefix={<SearchOutlined aria-hidden="true" />}
              placeholder="Order, customer or item"
              aria-label="Search sales orders"
              className="dh-search"
            />
          </div>

          {filteredOrders.length === 0 ? (
            <div className="dh-none">
              <span>No recent orders match</span>
              <button type="button" className="dh-text-btn" onClick={() => { setStatusFilter('ALL'); setSearch(''); }}>Clear filter</button>
            </div>
          ) : (
            <div className="dh-table-wrap">
              <table className="dh-table">
                <thead>
                  <tr>
                    <th aria-label="Expand" />
                    <th>Order / Customer</th>
                    <th className="is-num">Items</th>
                    <th className="is-num">Ordered</th>
                    <th className="is-num">Dispatched</th>
                    <th className="is-num">Balance</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleOrders.map((order) => {
                    const isOpen = expandedId === order.id;
                    return (
                      <React.Fragment key={order.id}>
                        <tr className="is-clickable" onClick={() => toggleExpand(order)}>
                          <td style={cell} className="dh-expand">
                            {diagonalExpandIcon({ expanded: isOpen, expandable: true, record: order, onExpand: toggleExpand })}
                          </td>
                          <td style={{ ...cell, minWidth: 176 }}>
                            <span className="dh-strong" style={rowStyles.code}>{order.orderNumber}</span>
                            <small className="dh-sub" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: token.marginXXS }}>
                              <span style={{ ...rowStyles.name, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{order.customerName || 'Customer not set'}</span>
                              <span style={{ ...rowStyles.pill, whiteSpace: 'nowrap' }}>{formatOrderDate(order.orderDate)}</span>
                            </small>
                          </td>
                          <td style={cell} className="is-num">{order.partsCount}</td>
                          <td style={cell} className="is-num">
                            {qty(order.orderedGrs, order.unit, pairs<OrderPairs>(order)?.ordered)}
                            {order.hasOtherUnits && <small className="dh-sub">+ other units</small>}
                          </td>
                          <td style={{ ...cell, color: token.colorSuccess }} className="is-num">{qty(order.dispatchedGrs, order.unit, pairs<OrderPairs>(order)?.dispatched)}</td>
                          <td style={{ ...cell, color: quantityColor('balance', order.balanceGrs) }} className="is-num dh-strong">{qty(order.balanceGrs, order.unit, pairs<OrderPairs>(order)?.pendingBalance)}</td>
                          <td style={cell}><DispatchProgress row={order} /></td>
                        </tr>
                        {isOpen && (
                          <tr className="dh-table__detail">
                            <td colSpan={7}>
                              {order.items.length === 0 ? (
                                <span className="dh-muted">No items recorded on this order</span>
                              ) : (
                                <table className="dh-table">
                                  <thead>
                                    <tr>
                                      <th>#</th>
                                      <th>Item</th>
                                      <th className="is-num">Ordered</th>
                                      <th className="is-num">Dispatched</th>
                                      <th className="is-num">Balance</th>
                                      <th>Status</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {order.items.map((item, idx) => (
                                      <tr key={item.id}>
                                        <td>{item.lineNumber || idx + 1}</td>
                                        <td>
                                          <span className="dh-strong" style={rowStyles.code}>{item.itemCode}</span>
                                          <small className="dh-sub" style={rowStyles.name}>{item.itemName}</small>
                                        </td>
                                        <td className="is-num">{qty(item.orderedGrs, item.unit, pairs<OrderPairs>(item)?.ordered)}</td>
                                        <td className="is-num" style={{ color: token.colorSuccess }}>{qty(item.dispatchedGrs, item.unit, pairs<OrderPairs>(item)?.dispatched)}</td>
                                        <td className="is-num dh-strong" style={{ color: quantityColor('balance', item.balanceGrs) }}>{qty(item.balanceGrs, item.unit, pairs<OrderPairs>(item)?.pendingBalance)}</td>
                                        <td><DispatchProgress row={item} /></td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <Pagination
            size="small"
            current={current}
            pageSize={pageSize}
            total={filteredOrders.length}
            onChange={setPage}
            showSizeChanger={false}
            hideOnSinglePage
            showLessItems
            style={{ marginTop: token.marginSM }}
          />
        </>
      )}
    </SectionCard>
  );

};

export default SalesOrdersCard;
