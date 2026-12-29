import React, { useMemo, useState } from 'react';
import { RightOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Pagination, theme } from 'antd';
import { FastColor } from '@ant-design/fast-color';
import { contrastRatio, ensureMinContrast } from '../../theme/colorUtils';
import { diagonalExpandIcon } from '../../pages/sales/salesAnalyticsUi';
import type { ExecutiveKpis, SalesOrderSummary, SalesOrderSummaryOrder } from '../../services/dashboardService';
import { fmtFigure, fmtInt, PillTrack, titleCase } from './dashboardHomeUi';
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

type StatusFilter = 'ALL' | 'COMPLETED' | string;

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

/** At most two decimals; `unit` is the order's or item's own unit. */
const qty = (value: number, unit?: string) => <>{fmtFigure(value, 2)} <small>{unit ?? 'GRS'}</small></>;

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
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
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

  const totalOrdersCount = useMemo(
    () => breakdown.reduce((acc, b) => acc + b.count, 0) || orders.length,
    [breakdown, orders.length],
  );

  const completedCount = useMemo(
    () => orders.filter(o => o.isCompleted).length,
    [orders],
  );

  /** Counted from the listed orders, so every pill matches the rows it shows. */
  const statusCounts = useMemo(() => {
    const counts = new Map<string, number>();
    orders.forEach((o) => {
      const status = (o.status || '').toUpperCase();
      if (status && status !== 'COMPLETED') counts.set(status, (counts.get(status) ?? 0) + 1);
    });
    return Array.from(counts);
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter(o => {
      if (statusFilter === 'COMPLETED') {
        if (!o.isCompleted) return false;
      } else if (statusFilter !== 'ALL') {
        if ((o.status || '').toUpperCase() !== statusFilter.toUpperCase()) return false;
      }
      if (!q) return true;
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
  }, [orders, statusFilter, search]);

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
  const figures = [
    { label: 'Ordered', key: 'ordered' as const },
    { label: 'Dispatched', key: 'dispatched' as const },
    { label: 'Balance', key: 'balance' as const },
    { label: 'Booked This Month', key: 'thisMonth' as const, count: summary?.thisMonthCount ?? 0 },
    { label: 'Last Month', key: 'lastMonth' as const, count: summary?.lastMonthCount ?? 0 },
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
      {quarter && (
        <dl className="dh-figures">
          <div>
            <dt className="dh-label">Booked {quarter.label}</dt>
            {summary && totalOrdersCount > 0 && units.map(u => <dd key={u.unit}>{qty(u.ordered, u.unit)}</dd>)}
            <dd className="dh-muted">{summary
              ? `${fmtInt(totalOrdersCount)} new ${totalOrdersCount === 1 ? 'order' : 'orders'}`
              : loading ? 'Loading bookings' : 'Bookings unavailable'}</dd>
          </div>
          <div>
            <dt className="dh-label">Dispatched {quarter.label}</dt>
            {dispatch && Object.entries(dispatch.dispatched).map(([unit, amount]) => (
              <dd key={unit} style={{ color: token.colorSuccess }}>{unit === 'PCS' ? qty(amount / 144, 'GRS') : qty(amount, unit === 'MTR' ? 'M' : unit)}</dd>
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
          {!quarter && <dl className="dh-figures">
            {figures.map((f) => (
              <div key={f.key}>
                <dt className="dh-label">{f.label}</dt>
                {units.map((u) => <dd key={u.unit} style={{ color: quantityColor(f.key, u[f.key]) }}>{fmtInt(u[f.key])} <small>{u.unit}</small></dd>)}
                {f.count !== undefined && (
                  <dd className="dh-muted">{fmtInt(f.count)} {f.key === 'thisMonth' ? 'new ' : ''}{f.count === 1 ? 'order' : 'orders'}</dd>
                )}
              </div>
            ))}
          </dl>}

          <div className="dh-toolbar">
            <PillTrack<StatusFilter>
              label="Order status"
              value={statusFilter}
              onChange={status => { setStatusFilter(status); setPage(1); }}
              options={[
                { value: 'ALL', label: 'All', count: orders.length },
                { value: 'COMPLETED', label: 'Fully Dispatched', count: completedCount },
                ...statusCounts.map(([status, count]) => ({ value: status, label: titleCase(status), count })),
              ]}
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
                            {qty(order.orderedGrs, order.unit)}
                            {order.hasOtherUnits && <small className="dh-sub">+ other units</small>}
                          </td>
                          <td style={{ ...cell, color: token.colorSuccess }} className="is-num">{qty(order.dispatchedGrs, order.unit)}</td>
                          <td style={{ ...cell, color: quantityColor('balance', order.balanceGrs) }} className="is-num dh-strong">{qty(order.balanceGrs, order.unit)}</td>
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
                                        <td className="is-num">{qty(item.orderedGrs, item.unit)}</td>
                                        <td className="is-num" style={{ color: token.colorSuccess }}>{qty(item.dispatchedGrs, item.unit)}</td>
                                        <td className="is-num dh-strong" style={{ color: quantityColor('balance', item.balanceGrs) }}>{qty(item.balanceGrs, item.unit)}</td>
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
