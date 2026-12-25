import React, { useState } from 'react';
import { Button, Modal } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { EmptyState, SectionCard, SkeletonRows, toShortDate } from '../../components/dashboard/dashboardShared';
import { fmtFigure, ThinBar, useDashboardVars } from '../../components/dashboard/dashboardHomeUi';
import type { PurchaseOrderSummary } from '../../services/dashboardService';

interface OrderLine {
  id: string;
  itemCode?: string;
  itemName?: string;
  unit?: string;
  ordered: number;
  received: number;
  rate: number;
  amount: number | null;
}

// Restored dashboard tabs can still contain the previous header-only summary.
type Order = PurchaseOrderSummary['recentOrders'][number] & {
  divisionId?: string | null;
  items?: OrderLine[];
};

interface Props {
  data: PurchaseOrderSummary | null;
  divisions: { id: string; name: string }[];
  loading: boolean;
  onViewAll: () => void;
}

const figure = (value: number) => fmtFigure(value, 2);
const status = (order: Order) => order.status.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
const itemLabel = (line: OrderLine) => line.itemName || line.itemCode || 'Unnamed item';

function Receipts({ items }: { items: OrderLine[] }) {
  const totals = new Map<string, { unit: string; ordered: number; received: number }>();
  for (const line of items) {
    const unit = line.unit?.trim().toUpperCase();
    // Without a unit we cannot safely combine even two lines from the same PO.
    const key = unit || line.id;
    const total = totals.get(key) ?? { unit: unit || '', ordered: 0, received: 0 };
    total.ordered += line.ordered;
    total.received += line.received;
    totals.set(key, total);
  }
  return <>{Array.from(totals, ([key, { unit, ordered, received }]) => {
    const pct = ordered > 0 ? received / ordered * 100 : 0;
    const percentLabel = pct > 99 && pct < 100 ? '<100%' : pct > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`;
    return (
      <div className="dh-po-progress" key={key} title={`Balance: ${figure(Math.max(0, ordered - received))} ${unit}`}>
        <div>
          <span><strong>{figure(received)}</strong> / {figure(ordered)} {unit}</span>
          <strong>{ordered > 0 ? percentLabel : '—'}</strong>
        </div>
        <ThinBar pct={pct} />
      </div>
    );
  })}</>;
}

function OrderDetails({ order, division, close }: { order: Order; division?: string; close: () => void }) {
  const vars = useDashboardVars();
  const navigate = useNavigate();
  const currency = order.currencyCode ? ` (${order.currencyCode})` : '';
  const fields = [
    ['PO #', order.poCode], ['Supplier', order.supplierName], ['Division', division],
    ['Order Date', order.orderDate], ['Expected Delivery', order.expectedDeliveryDate], ['Status', status(order)],
  ];
  return (
    <Modal open centered title="PO Items Quick View" width={980} onCancel={close}
      styles={{ body: { maxHeight: '70vh', overflowY: 'auto' } }}
      footer={<Button type="primary" onClick={() => {
        close();
        navigate('/procurement/orders?poId=' + encodeURIComponent(order.id));
      }}>Open in Purchase Orders →</Button>}
    >
      <div className="dh-po-detail" style={vars}>
        <dl>
          {fields.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>{value || '—'}</dd></div>
          ))}
        </dl>
        {order.items?.length ? (
          <div className="dh-table-wrap dh-table-wrap--scroll">
            <table className="dh-table" aria-label="Purchase order items">
              <thead><tr>
                <th>Item Name · Code</th>
                {['Ordered', 'Received', 'Balance', 'Rate' + currency, 'Amount' + currency].map(label =>
                  <th key={label} className="is-num">{label}</th>)}
              </tr></thead>
              <tbody>
                {order.items.map(line => (
                  <tr key={line.id}>
                    <td><strong>{itemLabel(line)}</strong>
                      {line.itemCode && line.itemName && <small> · [{line.itemCode}]</small>}
                    </td>
                    <td className="is-num">{figure(line.ordered)} {line.unit}</td>
                    <td className="is-num">{figure(line.received)} {line.unit}</td>
                    <td className="is-num"><strong>{figure(Math.max(0, line.ordered - line.received))} {line.unit}</strong></td>
                    <td className="is-num">{figure(line.rate)}</td>
                    <td className="is-num">{line.amount == null ? '—' : figure(line.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <EmptyState title={order.items ? 'No items recorded' : 'Item details unavailable'} />}
      </div>
    </Modal>
  );
}

export default function DashboardPurchaseOrders({ data, divisions, loading, onViewAll }: Props) {
  const [selectedId, select] = useState<string>();
  const rows: Order[] = data?.recentOrders ?? [];
  const selected = rows.find(row => row.id === selectedId);
  const overdue = rows.filter(row => row.isOverdue).length;
  if (loading && !rows.length) return <SectionCard title="Purchase Orders"><SkeletonRows rows={5} /></SectionCard>;

  return (
    <SectionCard className="dh-flush" title="Purchase Orders"
      subtitle={`${rows.length} open${overdue ? ` · ${overdue} overdue` : ''}`}
      extra={<Button size="small" type="link" className="dh-link" onClick={onViewAll}>View All <RightOutlined /></Button>}
    >
      {rows.length ? (
        <div className="dh-table-wrap dh-table-wrap--scroll dh-po-list">
          <table className="dh-table" aria-label="Open purchase orders">
            <thead><tr>
              <th>PO #</th><th>Supplier Name</th><th>Items</th><th>Received / Balance</th>
              <th>PO Date</th><th>Expected Delivery</th>
            </tr></thead>
            <tbody>
              {rows.map(order => {
                const items = order.items ?? [];
                const first = items[0];
                return (
                  <tr key={order.id} className="is-clickable" onClick={() => select(order.id)}>
                    <td>
                      <button type="button" aria-haspopup="dialog" aria-label={`View items for ${order.poCode}`}>
                        {order.poCode}
                      </button>
                      <span className="dh-muted dh-sub">{status(order)}</span>
                    </td>
                    <td><span className="dh-po-name" title={order.supplierName}>{order.supplierName || '—'}</span></td>
                    <td>{first ? <>
                      <span className="dh-po-name" title={itemLabel(first)}>{itemLabel(first)}</span>
                      <span className="dh-muted dh-sub">{items.length} {items.length === 1 ? 'item' : 'items'}</span>
                    </> : '—'}</td>
                    <td>{first ? <Receipts items={items} /> : '—'}</td>
                    <td>{toShortDate(order.orderDate)}</td>
                    <td>{order.expectedDeliveryDate ? toShortDate(order.expectedDeliveryDate) : 'Not set'}
                      {order.isOverdue && <span className="dh-error dh-sub">Overdue</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <EmptyState title="No open purchase orders" desc="Open purchase orders for the selected division will appear here" />}
      {selected && <OrderDetails order={selected} division={divisions.find(d => d.id === selected.divisionId)?.name}
        close={() => select(undefined)} />}
    </SectionCard>
  );
}
