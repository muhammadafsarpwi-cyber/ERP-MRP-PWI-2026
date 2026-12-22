/** Visual parts of the Sales Order Confirmation (SOC) register and its detail view. */
import React, { useMemo } from 'react';
import { Button, Skeleton, Table, Tag, theme } from 'antd';
import { EyeInvisibleOutlined, EyeOutlined, LockOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { formatNumber } from '../../utils/numberFormat';
import {
  DivisionOption, MonthActivity, RegisterOrder, SalesOrderKpiSummary, STATUS_VIEWS, StatusView, UomKpiBucket,
  dispatchedPercent, lineFulfilment, monthActivityRows, orderQuantities,
} from './salesOrderRegister.util';
import './SalesOrderRegister.css';

/** Theme tokens as CSS variables. Modals render outside the page, so they set them again. */
export const useSocVars = (): React.CSSProperties => {
  const { token } = theme.useToken();
  return useMemo(() => ({
    '--soc-text': token.colorText,
    '--soc-muted': token.colorTextSecondary,
    '--soc-surface': token.colorBgContainer,
    '--soc-fill': token.colorFillAlter,
    '--soc-track': token.colorFillSecondary,
    '--soc-border': token.colorBorder,
    '--soc-hairline': token.colorBorderSecondary,
    '--soc-accent': token.colorPrimary,
    '--soc-accent-bg': token.colorPrimaryBg,
    '--soc-accent-hover': token.colorPrimaryHover,
    '--soc-accent-text': token.colorPrimaryText,
    '--soc-on-accent': token.colorTextLightSolid,
    '--soc-warning': token.colorWarning,
    '--soc-shadow': token.boxShadowSecondary,
    '--soc-fs-sm': `${token.fontSizeSM}px`,
  } as React.CSSProperties), [token]);
};

export const formatOrderDate = (value?: string | null): string =>
  value ? dayjs(value).format('DD-MMM-YYYY') : '-';

const Track: React.FC<{ part: UomKpiBucket }> = ({ part }) => {
  const percent = dispatchedPercent(part);
  return (
    <div className="soc-track" role="img" aria-label={`${percent}% of ${part.uom} dispatched`}>
      <span style={{ width: `${percent}%` }} />
    </div>
  );
};

// ===================== AMOUNTS =====================

export interface AmountAccess {
  /** The user may reveal amounts. */
  allowed: boolean;
  /** Amounts are on screen right now. Never true unless `allowed`. */
  visible: boolean;
  onToggle: () => void;
}

export const Amount: React.FC<{ currency: string; value: unknown; visible: boolean; decimals?: number }> = ({ currency, value, visible, decimals }) =>
  visible
    ? <>{currency} {formatNumber(Number(value || 0), decimals)}</>
    : <span className="soc-masked"><span aria-hidden="true">{currency} ••••••••</span><span className="soc-sr">{currency} amount hidden</span></span>;

/** Show / hide control for permitted roles; everyone else sees that amounts are restricted. */
export const AmountToggle: React.FC<{ access: AmountAccess }> = ({ access }) => {
  if (!access.allowed) return <span className="soc-restricted"><LockOutlined /> Restricted</span>;
  const label = access.visible ? 'Hide amounts' : 'Show amounts';
  return (
    <Button
      type="text"
      size="small"
      icon={access.visible ? <EyeInvisibleOutlined /> : <EyeOutlined />}
      onClick={access.onToggle}
    >
      {label}
    </Button>
  );
};

// ===================== OVERVIEW =====================

export const SalesOrderOverview: React.FC<{
  summary: SalesOrderKpiSummary;
  loading: boolean;
  failed: boolean;
  /** Cancelled orders left out of the quantities and values. */
  cancelledLeftOut: number;
  amounts: AmountAccess;
}> = ({ summary, loading, failed, cancelledLeftOut, amounts }) => {
  const orders = (n: number) => `${formatNumber(n, 0)} ${n === 1 ? 'order' : 'orders'}`;
  const waiting = loading && summary.totalOrdersCount === 0;
  return (
    <div className="soc-overview">
      <section className="soc-card soc-panel" aria-label="Fulfilment">
        <div className="soc-label">Ordered and dispatched, by unit</div>
        {waiting ? <Skeleton active title={false} style={{ marginTop: 16 }} />
          : failed ? <div className="soc-note">Totals could not be loaded. Use Refresh to try again.</div>
            : summary.uomBuckets.length === 0 ? <div className="soc-note">No quantities for these orders</div>
              : (
                <div className="soc-units">
                  {summary.uomBuckets.map((b) => (
                    <div key={b.uom}>
                      <div className="soc-unit-head">
                        <strong>{formatNumber(b.demand)}<small>{b.uom} ordered</small></strong>
                        <span className="soc-unit-share">{dispatchedPercent(b)}% dispatched</span>
                      </div>
                      <Track part={b} />
                      <div className="soc-figures">
                        <span className="is-dispatched">Dispatched <b>{formatNumber(b.delivered)} {b.uom}</b></span>
                        <span>Balance <b>{formatNumber(b.remaining)} {b.uom}</b></span>
                        {b.shortClosed ? <span className="is-short">Closed early <b>{formatNumber(b.shortClosed)} {b.uom}</b></span> : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
      </section>
      <section className="soc-card soc-panel" aria-label="Orders and value">
        {waiting ? <Skeleton active title={false} /> : (
          <>
            <div className="soc-stat">
              <div className="soc-label">Sales Order Confirmations (SOC)</div>
              <div className="soc-stat-value">{failed ? '—' : formatNumber(summary.totalOrdersCount, 0)}</div>
              {cancelledLeftOut > 0 && <div className="soc-note">Plus {orders(cancelledLeftOut)} cancelled, not counted here</div>}
            </div>
            <div className="soc-stat">
              <div className="soc-label-row"><div className="soc-label">Order value</div><AmountToggle access={amounts} /></div>
              {failed || summary.amounts.length === 0 ? <div className="soc-stat-value">—</div>
                : summary.amounts.map((a) => (
                  <div key={a.currency} className="soc-stat-value"><Amount currency={a.currency} value={a.amount} visible={amounts.visible} decimals={0} /></div>
                ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
};

// ===================== THIS MONTH =====================

/** Opening pending + ordered = total load, and how much of that load has left. One line per unit. */
export const MonthActivityStrip: React.FC<{
  activity: MonthActivity | null;
  loading: boolean;
  failed: boolean;
  /** Units of the orders on the register, so each one keeps its row even at zero. */
  registerUnits: string[];
}> = ({ activity, loading, failed, registerUnits }) => {
  const units = monthActivityRows(activity, registerUnits);
  return (
    <section className="soc-card soc-panel soc-month" aria-label="This month activity" aria-busy={loading}>
      <div className="soc-label-row">
        <div className="soc-label">This month activity</div>
        {activity && <span className="soc-note">{dayjs(activity.monthStart).format('MMMM YYYY')}, drafts included, cancelled orders excluded</span>}
      </div>
      {failed ? <div className="soc-note">This month&apos;s activity could not be loaded. Use Refresh to try again.</div>
        : !activity ? <Skeleton active title={false} paragraph={{ rows: 2 }} />
          : units.length === 0 ? <div className="soc-note">Nothing pending, ordered or dispatched this month</div>
            : units.map((u) => {
              const { uom } = u;
              const figure = (label: string, value: number, className?: string) => (
                <div className={className}>
                  <dt>{label}</dt>
                  <dd>{formatNumber(value)} <small>{uom}</small></dd>
                </div>
              );
              return (
                <dl key={uom} className="soc-flow">
                  {figure('Opening Pending', u.openingPending)}
                  {figure('Ordered This Month', u.orderedThisMonth, 'is-plus')}
                  {figure('Total Load', u.totalLoad, 'is-equals')}
                  <div className="is-dispatched">
                    <dt>Dispatched This Month</dt>
                    <dd>{formatNumber(u.dispatchedThisMonth)} <small>{uom}</small></dd>
                    <dd className="soc-flow-share">
                      {u.totalLoad > 0 ? `${dispatchedPercent({ demand: u.totalLoad, delivered: Math.max(0, u.dispatchedThisMonth) })}% of total load` : 'No load this month'}
                    </dd>
                  </div>
                </dl>
              );
            })}
    </section>
  );
};

// ===================== STATUS PILLS =====================

export const StatusPills: React.FC<{
  value: StatusView;
  counts: Record<StatusView, number> | null;
  onChange: (view: StatusView) => void;
}> = ({ value, counts, onChange }) => (
  <div role="group" aria-label="Order status" className="soc-pill-track">
    {STATUS_VIEWS.map(({ key, label }) => (
      <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}>
        {label}{counts ? ` · ${formatNumber(counts[key], 0)}` : ''}
      </button>
    ))}
  </div>
);

// ===================== TABLE CELLS =====================

export const OrderStatusTag: React.FC<{ status?: string }> = ({ status }) => {
  const s = String(status || '').toLowerCase();
  const color = s === 'delivered' ? 'success'
    : s === 'cancelled' ? 'error'
      : ['confirmed', 'processing', 'shipped'].includes(s) ? 'processing' : 'default';
  return <Tag color={color} style={{ margin: 0, fontWeight: 600 }}>{status || '-'}</Tag>;
};

export const SocNumberCell: React.FC<{ order: RegisterOrder; divisions: DivisionOption[] }> = ({ order, divisions }) => {
  const parts = orderQuantities(order, divisions);
  // One line can only describe one unit.
  const tracked = parts.length === 1 && !['draft', 'cancelled'].includes(String(order.status || '').toLowerCase());
  return (
    <div className="soc-cell soc-number">
      <strong>{order.orderNumber}</strong>
      {tracked && <Track part={parts[0]} />}
    </div>
  );
};

export const QuantityCell: React.FC<{ order: RegisterOrder; divisions: DivisionOption[] }> = ({ order, divisions }) => {
  const parts = orderQuantities(order, divisions);
  const items = (order.items || []).length;
  return (
    <div className="soc-cell">
      <strong>{parts.map((b) => `${formatNumber(b.demand)} ${b.uom}`).join(' · ') || '-'}</strong>
      {parts.filter((b) => b.remaining > 0 && b.delivered > 0).map((b) => (
        <small key={b.uom}>{formatNumber(b.remaining)} {b.uom} balance</small>
      ))}
      {parts.filter((b) => b.shortClosed).map((b) => (
        <small key={`short-${b.uom}`}>{formatNumber(b.shortClosed)} {b.uom} closed early</small>
      ))}
      <small>{items} {items === 1 ? 'item' : 'items'}</small>
    </div>
  );
};

// ===================== ITEM BREAKDOWN =====================

/** Item lines with ordered, dispatched and balance. `detailed` adds production, stock and price. */
export const OrderItemsTable: React.FC<{
  order: any;
  divisions: DivisionOption[];
  detailed?: boolean;
  amountsVisible?: boolean;
}> = ({ order, divisions, detailed, amountsVisible = false }) => {
  const { token } = theme.useToken();
  const currency = order.currency || 'PKR';
  const rows = (order.items || []).map((it: any, index: number) => {
    const ful = (order.itemFulfillment || []).find((f: any) => f.orderItemId === it.id);
    return {
      key: it.id || index,
      name: it.description || it.item?.name || `Item ${index + 1}`,
      code: it.item?.itemCode || it.itemCode || ful?.itemCode,
      produced: Number(it.producedQuantity ?? ful?.producedQuantity ?? 0),
      available: Number(it.availableStock ?? ful?.availableStock ?? 0),
      unitPrice: it.unitPrice,
      lineTotal: it.lineTotal,
      ...lineFulfilment(it, order, divisions),
    };
  });
  const hasShortClosed = rows.some((r: any) => r.shortClosed > 0);
  const quantity = (title: string, key: string, strong = false) => ({
    title, dataIndex: key, key, align: 'right' as const,
    render: (v: number, r: any) => (
      <span style={{ whiteSpace: 'nowrap', fontWeight: strong ? 700 : 400, color: v ? token.colorText : token.colorTextSecondary }}>
        {formatNumber(v)} {r.uom}
      </span>
    ),
  });
  const money = (title: string, key: string) => ({
    title: `${title} (${currency})`, dataIndex: key, key, align: 'right' as const,
    render: (v: number) => (
      <span style={{ whiteSpace: 'nowrap' }}>
        {amountsVisible ? formatNumber(v || 0) : <Amount currency="" value={v} visible={false} />}
      </span>
    ),
  });
  return (
    <Table
      size="small"
      pagination={false}
      dataSource={rows}
      scroll={{ x: 'max-content' }}
      columns={[
        {
          title: 'Item',
          key: 'item',
          render: (_: unknown, r: any) => (
            <div>
              <div style={{ fontWeight: 600 }}>{r.name}</div>
              {r.code && <div className="soc-sub">{r.code}</div>}
            </div>
          ),
        },
        quantity('Ordered', 'ordered', true),
        ...(detailed ? [quantity('Produced', 'produced'), quantity('FG available', 'available')] : []),
        quantity('Dispatched', 'delivered'),
        quantity('Balance', 'remaining', true),
        ...(hasShortClosed ? [quantity('Closed early', 'shortClosed')] : []),
        ...(detailed ? [money('Unit price', 'unitPrice'), money('Line total', 'lineTotal')] : []),
      ]}
    />
  );
};

// ===================== DETAIL =====================

export const SalesOrderDetail: React.FC<{
  order: any;
  customer: string;
  divisions: DivisionOption[];
  amounts: AmountAccess;
}> = ({ order, customer, divisions, amounts }) => {
  const vars = useSocVars();
  const currency = order.currency || 'PKR';
  const money = (v: unknown) => <Amount currency={currency} value={v} visible={amounts.visible} />;
  const parts = orderQuantities(order, divisions);
  const quantities = (key: 'demand' | 'delivered' | 'remaining') =>
    parts.map((b) => `${formatNumber(b[key])} ${b.uom}`).join(' · ') || '-';
  const shortClosed = parts.filter((b) => b.shortClosed).map((b) => `${formatNumber(b.shortClosed)} ${b.uom}`).join(' · ');
  const division = order.division || divisions.find((d) => d.id === order.divisionId);
  const production = order.linkedProductionOrders || [];
  const deliveries = order.linkedDeliveries || [];
  const invoices = order.linkedInvoices || [];
  return (
    <div className="soc" style={vars}>
      <div className="soc-chain">
        <div>
          <div className="soc-label">Quotation</div>
          <div className="soc-chain-value">{order.relatedQuotation?.quotationNumber || 'Direct order'}</div>
        </div>
        <div className="is-current">
          <div className="soc-label">Sales Order Confirmation (SOC)</div>
          <div className="soc-chain-value">{order.orderNumber}</div>
        </div>
        <div>
          <div className="soc-label">Production orders</div>
          {production.length === 0 && <div className="soc-note">Not planned yet</div>}
          {production.map((po: any) => (
            <div key={po.id} className="soc-chain-value">
              {po.orderNumber} <span className="soc-sub">{formatNumber(po.completedQuantity)} of {formatNumber(po.plannedQuantity)}</span>
            </div>
          ))}
        </div>
        <div>
          <div className="soc-label">Deliveries and invoices</div>
          {deliveries.length + invoices.length === 0 && <div className="soc-note">None yet</div>}
          {[...deliveries, ...invoices].map((doc: any) => (
            <div key={doc.id} className="soc-chain-value">
              {doc.deliveryNumber || doc.invoiceNumber} <span className="soc-sub">{doc.status}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="soc-facts">
        <div>
          <div className="soc-label">Order</div>
          <dl>
            <dt>Customer</dt><dd>{customer}</dd>
            <dt>Division</dt><dd>{division?.name || '-'}</dd>
            <dt>Order date</dt><dd>{formatOrderDate(order.orderDate)}</dd>
            <dt>Delivery date</dt><dd>{formatOrderDate(order.deliveryDate)}</dd>
            <dt>Customer PO</dt>
            <dd>{order.customerPo || '-'}{order.customerPoDate ? ` (${formatOrderDate(order.customerPoDate)})` : ''}</dd>
          </dl>
        </div>
        <div>
          <div className="soc-label">Fulfilment</div>
          <dl>
            <dt>Status</dt><dd><OrderStatusTag status={order.status} /></dd>
            <dt>Ordered</dt><dd>{quantities('demand')}</dd>
            <dt>Dispatched</dt><dd>{quantities('delivered')}</dd>
            <dt>Balance</dt><dd>{quantities('remaining')}</dd>
            {shortClosed && <><dt>Closed early</dt><dd>{shortClosed}</dd></>}
          </dl>
        </div>
        <div>
          <div className="soc-label-row"><div className="soc-label">Value</div><AmountToggle access={amounts} /></div>
          <dl>
            <dt>Subtotal</dt><dd>{money(order.subtotal)}</dd>
            <dt>Discount</dt><dd>{money(order.discountAmount)}</dd>
            <dt>Tax</dt><dd>{money(order.taxAmount)}</dd>
            <dt>Freight</dt><dd>{money(order.freightAmount)}</dd>
            <dt className="is-total">Total</dt><dd className="is-total">{money(order.totalAmount)}</dd>
          </dl>
        </div>
      </div>

      {(order.notes || order.shipToAddress) && (
        <div className="soc-strip">
          {order.notes && <div><span>Notes </span>{order.notes}</div>}
          {order.shipToAddress && <div><span>Ship to </span>{order.shipToAddress}</div>}
        </div>
      )}
      <OrderItemsTable order={order} divisions={divisions} detailed amountsVisible={amounts.visible} />
    </div>
  );
};
