/* ─────────────────────────────────────────────────────────────────────────────
 * Monthly Dispatch & Delivery Schedule Calendar.
 * Past dates: posted Delivery Notes per day. Open dates: open sales orders by
 * their expected delivery date. Sundays and factory holidays carry a gold mark.
 * Reads only GET /sales/deliveries and GET /sales/orders.
 * ──────────────────────────────────────────────────────────────────────────── */

import React, { useEffect, useMemo, useState } from 'react';
import { Button, DatePicker, Empty, Modal, Spin, Table, Tag, theme } from 'antd';
import { CalendarOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import {
  addQty,
  divisionCodeOf,
  emptyQty,
  formatInt,
  formatPkr,
  formatTickerQty,
  lineQty,
  normaliseDeliveries,
  offDayOf,
  type DashboardFilters,
  type DeliveryRec,
  type HolidayLike,
  type QtyByDivision,
} from './salesMarketingData';
import { fetchPaged } from './useSalesMarketingData';

/** Order statuses still waiting to be (fully) dispatched. */
const OPEN_ORDER_STATUSES = 'Draft,Pending,New,Confirmed,Approved,Processing,In Production,Partially Shipped';

interface ScheduledOrder {
  id: string;
  number: string;
  customerName: string;
  status: string;
  date: string;
  openQty: QtyByDivision;
  value: number;
}

interface DayCell {
  date: string;
  inMonth: boolean;
  deliveries: DeliveryRec[];
  scheduled: ScheduledOrder[];
  dispatchedQty: QtyByDivision;
  scheduledQty: QtyByDivision;
  off: { kind: 'SUN' | 'HOLIDAY' | null; name?: string };
}

const toScheduled = (r: any): ScheduledOrder | null => {
  const items: any[] = Array.isArray(r?.items) ? r.items : [];
  const division = divisionCodeOf(r?.division);
  const itemDates = items.map((it) => String(it?.deliveryDate || '').slice(0, 10)).filter(Boolean).sort();
  const date = String(r?.deliveryDate || r?.expectedDeliveryDate || itemDates[0] || '').slice(0, 10);
  if (!date) return null;
  const openQty = emptyQty();
  items.forEach((it) => {
    const open = Math.max(0, (Number(it?.quantity) || 0) - (Number(it?.shippedQuantity) || 0));
    addQty(openQty, division, lineQty({ ...it, quantity: open }, division));
  });
  return {
    id: String(r.id),
    number: String(r.orderNumber || ''),
    customerName: String(r?.customer?.companyName || r?.customer?.name || r?.customerName || 'Unknown Customer'),
    status: String(r.status || ''),
    date,
    openQty,
    value: Number(r.totalAmount) || 0,
  };
};

interface Props {
  filters: DashboardFilters;
  initialMonth: string;
  holidays: HolidayLike[];
  scopeFor: (filters: DashboardFilters) => Promise<Record<string, string>>;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const DispatchScheduleCalendar: React.FC<Props> = ({ filters, initialMonth, holidays, scopeFor }) => {
  const { token } = theme.useToken();
  const [month, setMonth] = useState<Dayjs>(dayjs(initialMonth).startOf('month'));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<DeliveryRec[]>([]);
  const [scheduled, setScheduled] = useState<ScheduledOrder[]>([]);
  const [openDay, setOpenDay] = useState<DayCell | null>(null);
  const today = dayjs().format('YYYY-MM-DD');

  useEffect(() => {
    setMonth(dayjs(initialMonth).startOf('month'));
  }, [initialMonth]);

  useEffect(() => {
    let cancelled = false;
    const start = month.startOf('month').format('YYYY-MM-DD');
    const end = month.endOf('month').format('YYYY-MM-DD');
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const scope = await scopeFor(filters);
        const [dRows, oRows] = await Promise.all([
          fetchPaged('/sales/deliveries', { ...scope, sortField: 'deliveryDate', sortOrder: 'DESC' }, 300, 'deliveryDate', start),
          fetchPaged('/sales/orders', { ...scope, status: OPEN_ORDER_STATUSES }, 500, '', start),
        ]);
        if (cancelled) return;
        setDeliveries(normaliseDeliveries(dRows).filter((d) => d.date >= start && d.date <= end));
        setScheduled(
          oRows
            .map(toScheduled)
            .filter((o): o is ScheduledOrder => Boolean(o) && o!.date >= start && o!.date <= end),
        );
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'Could not load the schedule.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [month, filters, scopeFor]);

  const cells = useMemo<DayCell[]>(() => {
    const first = month.startOf('month');
    const lead = (first.day() + 6) % 7; // Monday-first grid
    const gridStart = first.subtract(lead, 'day');
    const weeks = Math.ceil((lead + first.daysInMonth()) / 7);
    return Array.from({ length: weeks * 7 }, (_, i) => {
      const d = gridStart.add(i, 'day');
      const date = d.format('YYYY-MM-DD');
      const dayDeliveries = deliveries.filter((x) => x.date === date);
      const dayScheduled = scheduled.filter((x) => x.date === date);
      const dispatchedQty = emptyQty();
      dayDeliveries.forEach((x) => addQty(dispatchedQty, x.division, x.qty));
      const scheduledQty = emptyQty();
      dayScheduled.forEach((x) => {
        scheduledQty.SPI += x.openQty.SPI;
        scheduledQty.CCD += x.openQty.CCD;
      });
      return {
        date,
        inMonth: d.month() === month.month(),
        deliveries: dayDeliveries,
        scheduled: dayScheduled,
        dispatchedQty,
        scheduledQty,
        off: offDayOf(date, holidays),
      };
    });
  }, [month, deliveries, scheduled, holidays]);

  const monthTotals = useMemo(() => {
    const q = emptyQty();
    deliveries.forEach((d) => addQty(q, d.division, d.qty));
    return { count: deliveries.length, qty: q, scheduled: scheduled.length };
  }, [deliveries, scheduled]);

  const division = filters.division;

  return (
    <div
      className="smd-calendar"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        padding: token.paddingMD,
        boxShadow: token.boxShadowTertiary,
      }}
    >
      <style>{`@media print { .smd-calendar { box-shadow: none !important; } .smd-calendar .smd-cal-cell { break-inside: avoid; } .smd-calendar .smd-cal-nav { display: none !important; } }`}</style>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: token.marginSM }}>
        <div>
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>
            <CalendarOutlined style={{ color: token.colorPrimary, marginRight: 8 }} />
            Dispatch & Delivery Schedule
          </div>
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
            {month.format('MMMM YYYY')} · {formatInt(monthTotals.count)} delivery notes · {formatTickerQty(monthTotals.qty, division)} dispatched ·{' '}
            {formatInt(monthTotals.scheduled)} orders scheduled
          </div>
        </div>
        <div className="smd-cal-nav" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <Button size="small" icon={<LeftOutlined />} aria-label="Previous month" onClick={() => setMonth((m) => m.subtract(1, 'month'))} />
          <DatePicker
            size="small"
            picker="month"
            allowClear={false}
            format="MMM YYYY"
            value={month}
            onChange={(v) => v && setMonth(v.startOf('month'))}
            style={{ width: 120 }}
          />
          <Button size="small" icon={<RightOutlined />} aria-label="Next month" onClick={() => setMonth((m) => m.add(1, 'month'))} />
          <Button size="small" onClick={() => setMonth(dayjs().startOf('month'))}>
            This Month
          </Button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: token.margin, fontSize: 11, color: token.colorTextSecondary, marginBottom: 8, flexWrap: 'wrap' }}>
        <span>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: token.green6, marginRight: 4 }} />
          Dispatched (posted DNs)
        </span>
        <span>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: token.colorPrimary, marginRight: 4 }} />
          Scheduled delivery
        </span>
        <span>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: token.colorError, marginRight: 4 }} />
          Overdue schedule
        </span>
        <span>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: token.gold6, marginRight: 4 }} />
          Sunday / Holiday
        </span>
      </div>

      {error ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={error} />
      ) : (
        <Spin spinning={loading}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 6 }}>
            {WEEKDAYS.map((w) => (
              <div
                key={w}
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: 0.5,
                  color: w === 'Sun' ? token.gold7 : token.colorTextTertiary,
                  padding: '0 6px',
                }}
              >
                {w}
              </div>
            ))}
            {cells.map((c) => {
              const hasData = c.deliveries.length > 0 || c.scheduled.length > 0;
              const isToday = c.date === today;
              const overdue = c.date < today;
              return (
                <div
                  key={c.date}
                  className="smd-cal-cell"
                  role={hasData ? 'button' : undefined}
                  tabIndex={hasData ? 0 : undefined}
                  onClick={() => hasData && setOpenDay(c)}
                  onKeyDown={(e) => hasData && (e.key === 'Enter' || e.key === ' ') && setOpenDay(c)}
                  style={{
                    minHeight: 92,
                    padding: 6,
                    borderRadius: token.borderRadius,
                    border: `1px solid ${isToday ? token.colorPrimary : token.colorBorderSecondary}`,
                    background: c.off.kind ? token.gold1 : c.inMonth ? token.colorBgContainer : token.colorFillQuaternary,
                    opacity: c.inMonth ? 1 : 0.5,
                    cursor: hasData ? 'pointer' : 'default',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    position: 'relative',
                    overflow: 'hidden',
                  }}
                >
                  {c.off.kind && (
                    <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background: token.gold6 }} />
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontWeight: isToday ? 800 : 600, color: isToday ? token.colorPrimary : token.colorText, fontVariantNumeric: 'tabular-nums' }}>
                      {dayjs(c.date).date()}
                    </span>
                    {c.off.kind && (
                      <span title={c.off.name} style={{ fontSize: 9, fontWeight: 700, color: token.gold7, letterSpacing: 0.4 }}>
                        {c.off.kind === 'SUN' ? 'SUN' : 'HOLIDAY'}
                      </span>
                    )}
                  </div>
                  {c.deliveries.length > 0 && (
                    <div
                      style={{
                        fontSize: 11,
                        lineHeight: 1.35,
                        color: token.colorSuccessText,
                        background: token.colorSuccessBg,
                        borderRadius: token.borderRadiusSM,
                        padding: '2px 5px',
                      }}
                    >
                      <strong>{c.deliveries.length} {c.deliveries.length === 1 ? 'DN' : 'DNs'}</strong> · {formatTickerQty(c.dispatchedQty, division)}
                    </div>
                  )}
                  {c.scheduled.length > 0 && (
                    <div
                      style={{
                        fontSize: 11,
                        lineHeight: 1.35,
                        color: overdue ? token.colorErrorText : token.colorPrimaryText,
                        background: overdue ? token.colorErrorBg : token.colorPrimaryBg,
                        border: `1px dashed ${overdue ? token.colorErrorBorder : token.colorPrimaryBorder}`,
                        borderRadius: token.borderRadiusSM,
                        padding: '2px 5px',
                      }}
                    >
                      <strong>
                        {overdue ? 'Overdue' : 'Scheduled'}: {c.scheduled.length}
                      </strong>{' '}
                      · {formatTickerQty(c.scheduledQty, division)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Spin>
      )}

      <Modal
        open={Boolean(openDay)}
        onCancel={() => setOpenDay(null)}
        footer={null}
        width={760}
        title={openDay ? `${dayjs(openDay.date).format('dddd, DD MMM YYYY')}${openDay.off.kind ? ` · ${openDay.off.name}` : ''}` : ''}
      >
        {openDay && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: token.margin }}>
            {openDay.deliveries.length > 0 && (
              <div>
                <div style={{ fontWeight: 700, marginBottom: 6 }}>
                  Delivery Notes ({openDay.deliveries.length}) · {formatTickerQty(openDay.dispatchedQty, division)}
                </div>
                <Table
                  size="small"
                  rowKey="id"
                  pagination={false}
                  dataSource={openDay.deliveries}
                  columns={[
                    { title: 'Delivery Note', dataIndex: 'number' },
                    { title: 'Customer', dataIndex: 'customerName' },
                    {
                      title: 'Quantity',
                      align: 'right',
                      render: (_: unknown, r: DeliveryRec) => {
                        const q = emptyQty();
                        addQty(q, r.division, r.qty);
                        return formatTickerQty(q, r.division === 'OTHER' ? division : r.division);
                      },
                    },
                    { title: 'Value', align: 'right', render: (_: unknown, r: DeliveryRec) => formatPkr(r.value) },
                  ]}
                />
              </div>
            )}
            {openDay.scheduled.length > 0 && (
              <div>
                <div style={{ fontWeight: 700, marginBottom: 6 }}>
                  {openDay.date < today ? 'Overdue Scheduled Orders' : 'Scheduled Orders'} ({openDay.scheduled.length}) ·{' '}
                  {formatTickerQty(openDay.scheduledQty, division)} open
                </div>
                <Table
                  size="small"
                  rowKey="id"
                  pagination={false}
                  dataSource={openDay.scheduled}
                  columns={[
                    { title: 'Sales Order', dataIndex: 'number' },
                    { title: 'Customer', dataIndex: 'customerName' },
                    { title: 'Status', dataIndex: 'status', render: (s: string) => <Tag>{s}</Tag> },
                    {
                      title: 'Open Quantity',
                      align: 'right',
                      render: (_: unknown, r: ScheduledOrder) => formatTickerQty(r.openQty, division),
                    },
                    { title: 'Order Value', align: 'right', render: (_: unknown, r: ScheduledOrder) => formatPkr(r.value) },
                  ]}
                />
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};

export default DispatchScheduleCalendar;
