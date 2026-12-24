import React, { useMemo } from 'react';
import { Progress, theme } from 'antd';
import { AppstoreOutlined, CarOutlined, UnorderedListOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { formatDecimal, toNum } from '../../utils/numberFormat';
import type { OrderCommandOrder as Order } from './OrderCommandFulfillment';
import { resolveOrderUomCode } from './orderCommandFilters.util';

const stages = ['Confirmed / Open', 'In Production', 'Packed & Ready', 'Dispatched'] as const;
type Stage = typeof stages[number];
type View = 'List' | 'Board';

export const readyForDispatch = (order: Order) =>
  order.remainingToPackQty <= 0.001 && order.readyPackedQty > 0;

function stageOf(order: Order): Stage | null {
  const status = String(order.status || '').trim().toUpperCase();
  if (order.category === 'CANCELLED' || ['DRAFT', 'CANCELLED', 'CANCELED', 'REJECTED', 'VOID'].includes(status)) return null;
  // A short-closed balance is no longer due, but it was never dispatched.
  if (status === 'CLOSED' && toNum(order.dispatchedQty) < toNum(order.orderedQty) - 0.001) return null;
  if (order.category === 'COMPLETED' || ['SHIPPED', 'DELIVERED'].includes(status)
    || (order.dispatchedQty > 0 && order.pendingQty <= 0.001)) return 'Dispatched';
  if (readyForDispatch(order)) return 'Packed & Ready';
  if (['PROCESSING', 'IN PRODUCTION', 'IN PROGRESS'].includes(status.replace(/_/g, ' '))
    || order.readyPackedQty > 0 || order.dispatchedQty > 0 || toNum(order.pendingNippleQty) > 0) {
    return 'In Production';
  }
  return 'Confirmed / Open';
}

const pktDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
});

function dueDate(raw: string | null) {
  if (!raw) return '';
  const date = raw.slice(0, 10);
  return dayjs(date).format('YYYY-MM-DD') === date ? date : '';
}

function remaining(order: Order) {
  const quantities = new Map<string, number>();
  for (const item of order.items || []) {
    if (item.pending <= 0) continue;
    const unit = resolveOrderUomCode({ ...order, uomCode: item.uomCode });
    quantities.set(unit, (quantities.get(unit) ?? 0) + toNum(item.pending));
  }
  if (!quantities.size) quantities.set(resolveOrderUomCode(order), order.pendingQty);
  return Array.from(quantities, ([unit, qty]) => formatDecimal(qty) + ' ' + unit).join(' · ');
}

// Weight by quantity within each unit. Only dimensionless ratios cross units.
function progress(order: Order, stage: Stage) {
  if (stage === 'Dispatched' || stage === 'Packed & Ready') return 100;
  const totals = new Map<string, { packedOrSent: number; ordered: number }>();
  for (const item of order.items || []) {
    const ordered = toNum(item.ordered);
    if (ordered <= 0) continue;
    const unit = resolveOrderUomCode({ ...order, uomCode: item.uomCode });
    const group = totals.get(unit) ?? { packedOrSent: 0, ordered: 0 };
    group.ordered += ordered;
    group.packedOrSent += Math.min(ordered, toNum(item.dispatched) + toNum(item.readyPacked));
    totals.set(unit, group);
  }
  const ratio = totals.size
    ? Array.from(totals.values()).reduce((sum, group) => sum + group.packedOrSent / group.ordered, 0) / totals.size
    : (toNum(order.dispatchedQty) + toNum(order.readyPackedQty)) / (toNum(order.orderedQty) || 1);
  return Math.max(0, Math.min(99.99, Math.round(ratio * 10000) / 100));
}

export function useSocPipeline(orders: Order[]) {
  const today = pktDay.format(new Date());
  return useMemo(() => {
    const columns = stages.map(stage => ({ stage, orders: [] as Order[] }));
    const upcoming: { order: Order; date: string; ready: boolean }[] = [];
    for (const order of orders) {
      const stage = stageOf(order);
      if (!stage) continue;
      columns[stages.indexOf(stage)].orders.push(order);
      if (stage === 'Dispatched' || order.pendingQty <= 0) continue;
      const date = dueDate(order.deliveryDate);
      if (date && date >= today) upcoming.push({ order, date, ready: stage === 'Packed & Ready' });
    }
    upcoming.sort((a, b) => a.date.localeCompare(b.date) || a.order.orderNumber.localeCompare(b.order.orderNumber));
    return { columns, queue: upcoming.slice(0, 5) };
  }, [orders, today]);
}

type Pipeline = ReturnType<typeof useSocPipeline>;
type Selection = { selected?: string; onSelect: (order: Order) => void };

export function PipelineHeader({ view, onChange }: { view: View; onChange: (view: View) => void }) {
  const { token: t } = theme.useToken();
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: t.marginLG, marginBottom: t.marginLG }}>
      <style>{`
        .soc-view, .soc-entry { cursor:pointer; font:inherit; color:${t.colorText}; background:${t.colorBgContainer};
          border:1px solid ${t.colorBorder}; border-radius:${t.borderRadiusLG}px; }
        .soc-view { padding:6px 16px; font-weight:600; border-radius:999px; }
        .soc-view[aria-pressed=true] { background:${t.colorPrimary}; color:${t.colorTextLightSolid}; border-color:${t.colorPrimary};
          box-shadow:${t.boxShadowSecondary}; font-weight:700; }
        .soc-entry { display:grid; gap:8px; width:100%; min-width:0; text-align:left; padding:14px;
          overflow-wrap:anywhere; font-variant-numeric:tabular-nums; border-color:${t.colorBorderSecondary}; }
        .soc-view[aria-pressed=false]:hover, .soc-entry:hover, .soc-entry[aria-current=true] {
          background:${t.colorPrimaryBg}; color:${t.colorPrimaryText}; border-color:${t.colorPrimaryHover}; }
        .soc-view:focus-visible, .soc-entry:focus-visible { outline:2px solid ${t.colorPrimary}; outline-offset:2px; }
        .soc-line { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:4px 8px;
          font-size:${t.fontSizeSM}px; color:${t.colorTextSecondary}; }
      `}</style>
      <strong style={{ fontSize: t.fontSizeLG, color: t.colorText }}>SOC Order Pipeline</strong>
      <div role="group" aria-label="Order view" style={{ display: 'flex', gap: 4, padding: 4, borderRadius: 999,
        background: t.colorFillAlter, border: '1px solid ' + t.colorBorder }}>
        {(['List', 'Board'] as const).map(mode => (
          <button key={mode} type="button" className="soc-view" aria-pressed={view === mode} onClick={() => onChange(mode)}>
            {mode === 'List' ? <UnorderedListOutlined /> : <AppstoreOutlined />} {mode}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SocBoard({ columns, selected, onSelect }: Pick<Pipeline, 'columns'> & Selection) {
  const { token: t } = theme.useToken();
  return (
    <section aria-label="SOC order stages" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(218px, 1fr))',
      gap: t.marginLG, overflowX: 'auto', minWidth: 0, paddingBottom: 4, fontVariantNumeric: 'tabular-nums' }}>
      {columns.map(({ stage, orders }) => (
        <section key={stage} aria-label={stage} style={{ background: t.colorFillAlter, borderRadius: t.borderRadiusLG,
          border: '1px solid ' + t.colorBorderSecondary, minWidth: 0 }}>
          <div className="soc-line" style={{ padding: t.padding, fontWeight: 600, textTransform: 'uppercase' }}>
            {stage}<strong style={{ color: t.colorText, fontSize: t.fontSizeLG }}>{orders.length}</strong>
          </div>
          <div style={{ display: 'grid', gap: t.marginSM, padding: t.paddingSM, paddingTop: 4, maxHeight: '62vh', overflowY: 'auto' }}>
            {!orders.length && <span style={{ color: t.colorTextSecondary }}>No orders</span>}
            {orders.map(order => {
              const percent = progress(order, stage);
              const date = dueDate(order.deliveryDate);
              const first = order.items?.[0];
              return (
                <button type="button" className="soc-entry" key={order.id} aria-current={selected === order.id} onClick={() => onSelect(order)}>
                  <span style={{ color: t.colorPrimaryText, fontWeight: 600 }}>{order.orderNumber}</span>
                  <strong>{order.customerName}</strong>
                  <span style={{ fontSize: t.fontSizeSM, color: t.colorTextSecondary }}>
                    {first?.itemName?.replace(/__/g, ' / ') || first?.itemCode || 'No item details'}
                    {order.items?.length > 1 && ' + ' + (order.items.length - 1) + ' more'}
                  </span>
                  <span className="soc-line">Packed or sent <strong>{percent}%</strong></span>
                  <Progress percent={percent} showInfo={false} size="small" strokeColor={t.colorPrimary} />
                  <span className="soc-line">Delivery <strong>{date ? dayjs(date).format('DD/MM/YYYY') : 'Unscheduled'}</strong></span>
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </section>
  );
}

export function DispatchQueue({ queue, selected, onSelect }: Pick<Pipeline, 'queue'> & Selection) {
  const { token: t } = theme.useToken();
  return (
    <aside aria-label="Next-Up Dispatch Queue" style={{ minWidth: 0, padding: t.padding, background: t.colorBgContainer,
      border: '1px solid ' + t.colorBorderSecondary, borderRadius: t.borderRadiusLG }}>
      <strong style={{ fontSize: t.fontSizeLG }}><CarOutlined style={{ color: t.colorPrimary }} /> Next-Up Dispatch Queue</strong>
      <div style={{ display: 'grid', gap: t.marginSM, marginTop: t.marginSM, padding: 4, overflowY: 'auto', maxHeight: 360 }}>
        {!queue.length && <span style={{ color: t.colorTextSecondary }}>No upcoming deliveries for these filters.</span>}
        {queue.map(({ order, date, ready }) => (
          <button key={order.id} type="button" className="soc-entry" aria-current={selected === order.id} onClick={() => onSelect(order)}>
            <span className="soc-line"><strong style={{ color: t.colorText }}>{dayjs(date).format('DD/MM/YYYY')}</strong>{order.orderNumber}</span>
            <strong>{order.customerName}</strong>
            <span className="soc-line">
              <span style={{ padding: '3px 8px', borderRadius: 999, fontWeight: 600, background: ready ? t.colorPrimaryBg : t.colorFillSecondary,
                color: ready ? t.colorPrimaryText : t.colorTextSecondary }}>{ready ? 'Ready to Dispatch' : 'In Progress'}</span>
              <strong style={{ color: t.colorText }}>{remaining(order)} remaining</strong>
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
}
