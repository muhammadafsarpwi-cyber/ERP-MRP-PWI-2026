import React, { useMemo, useState } from 'react';
import { RightOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Pagination, theme } from 'antd';
import { diagonalExpandIcon } from '../../pages/sales/salesAnalyticsUi';
import type { SalesOrderSummary, SalesOrderSummaryOrder } from '../../services/dashboardService';
import { fmtFigure, fmtInt, PillTrack, ThinBar, titleCase } from './dashboardHomeUi';
import {
  EmptyState,
  SectionCard,
  SkeletonRows,
  toShortDate,
} from './dashboardShared';

export interface SalesOrdersCardProps {
  data: SalesOrderSummary | null;
  pageSize: number;
  loading: boolean;
  onViewAll: () => void;
}

type StatusFilter = 'ALL' | 'COMPLETED' | string;

/** At most two decimals; `unit` is the order's or item's own unit. */
const qty = (value: number, unit?: string) => <>{fmtFigure(value, 2)} <small>{unit ?? 'GRS'}</small></>;

const SalesOrdersCard: React.FC<SalesOrdersCardProps> = ({ data, pageSize, loading, onViewAll }) => {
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
          completionPct: Number(o.completionPct ?? 0),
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
    { label: 'This Month', key: 'thisMonth' as const, count: summary?.thisMonthCount ?? 0 },
    { label: 'Last Month', key: 'lastMonth' as const, count: summary?.lastMonthCount ?? 0 },
  ];

  return (
    <SectionCard
      title="Sales Orders"
      style={{ height: '100%', minWidth: 0 }}
      subtitle={orders.length < totalOrdersCount
        ? `Latest ${fmtInt(orders.length)} of ${fmtInt(totalOrdersCount)} orders`
        : `${fmtInt(totalOrdersCount)} orders`}
      extra={<Button type="link" size="small" className="dh-link" onClick={onViewAll}>View All <RightOutlined /></Button>}
    >
      {loading && orders.length === 0 ? (
        <SkeletonRows rows={5} />
      ) : orders.length === 0 ? (
        <EmptyState title="No sales orders for this selection" />
      ) : (
        <>
          <dl className="dh-figures">
            {figures.map((f) => (
              <div key={f.key}>
                <dt className="dh-label">{f.label}</dt>
                {units.map((u) => <dd key={u.unit}>{fmtInt(u[f.key])} <small>{u.unit}</small></dd>)}
                {f.count !== undefined && <dd className="dh-muted">{fmtInt(f.count)} orders</dd>}
              </div>
            ))}
          </dl>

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
                          <td className="dh-expand">
                            {diagonalExpandIcon({ expanded: isOpen, expandable: true, record: order, onExpand: toggleExpand })}
                          </td>
                          <td>
                            <span className="dh-strong">{order.orderNumber}</span>
                            <small className="dh-sub dh-clip" title={order.customerName || undefined}>
                              {order.customerName || 'Customer not set'} · {toShortDate(order.orderDate)}
                            </small>
                          </td>
                          <td className="is-num">{order.partsCount}</td>
                          <td className="is-num">
                            {qty(order.orderedGrs, order.unit)}
                            {order.hasOtherUnits && <small className="dh-sub">+ other units</small>}
                          </td>
                          <td className="is-num">{qty(order.dispatchedGrs, order.unit)}</td>
                          <td className="is-num dh-strong">{qty(order.balanceGrs, order.unit)}</td>
                          <td>
                            {order.isCompleted ? 'Completed' : titleCase(order.status)}
                            <ThinBar pct={order.completionPct} />
                          </td>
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
                                          <span className="dh-strong">{item.itemCode}</span>
                                          <small className="dh-sub">{item.itemName}</small>
                                        </td>
                                        <td className="is-num">{qty(item.orderedGrs, item.unit)}</td>
                                        <td className="is-num">{qty(item.dispatchedGrs, item.unit)}</td>
                                        <td className="is-num dh-strong">{qty(item.balanceGrs, item.unit)}</td>
                                        <td>
                                          {item.balanceGrs <= 0.01 && item.orderedGrs > 0
                                            ? 'Completed'
                                            : item.dispatchedGrs > 0
                                              ? `Partial, ${fmtFigure(item.completionPct)}%`
                                              : titleCase(item.status)}
                                        </td>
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
