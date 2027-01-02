/* ─────────────────────────────────────────────────────────────────────────────
 * Monthly Dispatch & Delivery Schedule Calendar.
 * - Posted Delivery Notes per day (emerald)
 * - Open sales orders on their expected delivery date (indigo, crimson when overdue)
 * - Saved customer delivery plan drops (indigo, solid)
 * - Sundays and factory holidays (gold)
 * Reads GET /sales/deliveries, GET /sales/orders and /sales/delivery-plans.
 * ──────────────────────────────────────────────────────────────────────────── */

import { packCount, sellingPackSize } from './salesPackaging';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { App as AntApp, Button, DatePicker, Empty, Modal, Popconfirm, Space, Spin, Table, Tag, Tooltip, theme } from 'antd';
import type { GlobalToken } from 'antd';
import {
  CalendarOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  LeftOutlined,
  PlusOutlined,
  RightOutlined,
  WhatsAppOutlined,
} from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import {
  addQty,
  mergeQty,
  recordPacks,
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
import { fetchPaged, type CustomerOption } from './useSalesMarketingData';
import DeliveryPlanModal from './DeliveryPlanModal';
import {
  buildDeliveryPlanWhatsApp,
  copyText,
  deliveryPlanApi,
  dropTotals,
  plannedPacks,
  ordinal,
  packWordOf,
  whatsAppUrl,
  type DeliveryPlan,
  type PlanDivision,
  type PlanDrop,
} from './deliveryPlans';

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

interface PlannedDrop {
  plan: DeliveryPlan;
  drop: PlanDrop;
  index: number;
}

interface DayCell {
  date: string;
  inMonth: boolean;
  deliveries: DeliveryRec[];
  scheduled: ScheduledOrder[];
  planned: PlannedDrop[];
  dispatchedQty: QtyByDivision;
  scheduledQty: QtyByDivision;
  plannedQty: QtyByDivision;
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
    const qty = lineQty({ ...it, quantity: open }, division);
    addQty(openQty, division, qty, packCount(qty, sellingPackSize(division, it.item)));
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

// ===================== HIGH-CONTRAST BADGES =====================

type Tone = 'dispatched' | 'scheduled' | 'planned' | 'overdue' | 'off';

/**
 * Tinted badge with deep ink from the same hue. Ant Design regenerates these
 * palettes for dark themes (1 = surface tint, 9 = ink), so the pair keeps
 * strong contrast in light, dark and custom palettes alike.
 */
const toneColors = (token: GlobalToken, tone: Tone) => {
  switch (tone) {
    case 'dispatched':
      return { bg: token.green1, ink: token.green9, edge: token.green7 };
    case 'overdue':
      return { bg: token.red1, ink: token.red9, edge: token.red7 };
    case 'off':
      return { bg: token.gold2, ink: token.gold9, edge: token.gold7 };
    case 'planned':
      return { bg: token.geekblue2, ink: token.geekblue9, edge: token.geekblue7 };
    case 'scheduled':
    default:
      return { bg: token.geekblue1, ink: token.geekblue9, edge: token.geekblue6 };
  }
};

const CalBadge: React.FC<{ tone: Tone; dashed?: boolean; title?: string; children: React.ReactNode }> = ({ tone, dashed, title, children }) => {
  const { token } = theme.useToken();
  const c = toneColors(token, tone);
  return (
    <div
      title={title}
      style={{
        fontSize: 11,
        lineHeight: 1.35,
        fontWeight: 600,
        color: c.ink,
        background: c.bg,
        border: `1px ${dashed ? 'dashed' : 'solid'} ${c.edge}`,
        borderLeft: `3px solid ${c.edge}`,
        borderRadius: token.borderRadiusSM,
        padding: '2px 5px',
        fontVariantNumeric: 'tabular-nums',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}
    >
      {children}
    </div>
  );
};

const LegendSwatch: React.FC<{ tone: Tone; label: string }> = ({ tone, label }) => {
  const { token } = theme.useToken();
  const c = toneColors(token, tone);
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span style={{ width: 12, height: 12, borderRadius: 3, background: c.bg, border: `1px solid ${c.edge}`, borderLeft: `3px solid ${c.edge}` }} />
      {label}
    </span>
  );
};

// ===================== COMPONENT =====================

interface Props {
  filters: DashboardFilters;
  initialMonth: string;
  holidays: HolidayLike[];
  customers: CustomerOption[];
  scopeFor: (filters: DashboardFilters) => Promise<Record<string, string>>;
  divisionIdFor: (code: PlanDivision) => string | undefined;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const DispatchScheduleCalendar: React.FC<Props> = ({ filters, initialMonth, holidays, customers, scopeFor, divisionIdFor }) => {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const [month, setMonth] = useState<Dayjs>(dayjs(initialMonth).startOf('month'));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<DeliveryRec[]>([]);
  const [scheduled, setScheduled] = useState<ScheduledOrder[]>([]);
  const [plans, setPlans] = useState<DeliveryPlan[]>([]);
  const [openDate, setOpenDate] = useState<string | null>(null);
  const [planner, setPlanner] = useState<{ open: boolean; plan: DeliveryPlan | null; date: string }>({ open: false, plan: null, date: '' });
  const [reloadKey, setReloadKey] = useState(0);
  const today = dayjs().format('YYYY-MM-DD');
  const division = filters.division;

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
        const [dRows, oRows, planRows] = await Promise.all([
          fetchPaged('/sales/deliveries', { ...scope, sortField: 'deliveryDate', sortOrder: 'DESC' }, 300, 'deliveryDate', start),
          fetchPaged('/sales/orders', { ...scope, status: OPEN_ORDER_STATUSES }, 500, '', start),
          // Plans are optional: an older server without the endpoint just shows none.
          deliveryPlanApi.list({ from: start, to: end, ...scope }).catch(() => [] as DeliveryPlan[]),
        ]);
        if (cancelled) return;
        setDeliveries(normaliseDeliveries(dRows).filter((d) => d.date >= start && d.date <= end));
        setScheduled(oRows.map(toScheduled).filter((o): o is ScheduledOrder => Boolean(o) && o!.date >= start && o!.date <= end));
        setPlans(planRows);
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'Could not load the schedule.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [month, filters, scopeFor, reloadKey]);

  const plannedDrops = useMemo<PlannedDrop[]>(
    () =>
      plans.flatMap((plan) =>
        [...plan.drops]
          .sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate))
          .map((drop, index) => ({ plan, drop, index })),
      ),
    [plans],
  );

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
      const dayPlanned = plannedDrops.filter((x) => x.drop.deliveryDate === date);
      const dispatchedQty = emptyQty();
      dayDeliveries.forEach((x) => addQty(dispatchedQty, x.division, x.qty, recordPacks(x)));
      const scheduledQty = emptyQty();
      dayScheduled.forEach((x) => {
        mergeQty(scheduledQty, x.openQty);
      });
      const plannedQty = emptyQty();
      dayPlanned.forEach(({ plan, drop }) => {
        const totals = dropTotals(drop);
        addQty(plannedQty, plan.divisionCode, totals.qty, totals.packs);
      });
      return {
        date,
        inMonth: d.month() === month.month(),
        deliveries: dayDeliveries,
        scheduled: dayScheduled,
        planned: dayPlanned,
        dispatchedQty,
        scheduledQty,
        plannedQty,
        off: offDayOf(date, holidays),
      };
    });
  }, [month, deliveries, scheduled, plannedDrops, holidays]);

  const openDay = useMemo(() => cells.find((c) => c.date === openDate) || null, [cells, openDate]);

  const monthTotals = useMemo(() => {
    const q = emptyQty();
    deliveries.forEach((d) => addQty(q, d.division, d.qty, recordPacks(d)));
    return { count: deliveries.length, qty: q, scheduled: scheduled.length, planned: plannedDrops.length };
  }, [deliveries, scheduled, plannedDrops]);

  const defaultPlanDivision: PlanDivision = division === 'CCD' ? 'CCD' : 'SPI';
  const openPlanner = useCallback((date: string, plan: DeliveryPlan | null = null) => setPlanner({ open: true, plan, date }), []);

  const shareText = async (plan: DeliveryPlan, mode: 'copy' | 'whatsapp') => {
    const text = buildDeliveryPlanWhatsApp(plan);
    if (mode === 'whatsapp') {
      window.open(whatsAppUrl(text), '_blank', 'noopener');
      return;
    }
    if (await copyText(text)) message.success('Schedule copied');
    else message.error('Could not copy the schedule');
  };

  const deletePlan = async (plan: DeliveryPlan) => {
    try {
      await deliveryPlanApi.remove(plan.id);
      message.success('Delivery plan deleted');
      setReloadKey((k) => k + 1);
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Could not delete the delivery plan.');
    }
  };

  const planActions = (plan: DeliveryPlan) => (
    <Space size={4} wrap>
      <Tooltip title="Send the schedule on WhatsApp">
        <Button size="small" icon={<WhatsAppOutlined />} onClick={() => shareText(plan, 'whatsapp')}>
          WhatsApp
        </Button>
      </Tooltip>
      <Button size="small" icon={<CopyOutlined />} onClick={() => shareText(plan, 'copy')}>
        Copy Schedule
      </Button>
      <Button size="small" icon={<EditOutlined />} onClick={() => openPlanner(plan.drops[0]?.deliveryDate || plan.planMonth, plan)}>
        Edit
      </Button>
      <Popconfirm title="Delete this delivery plan?" okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => deletePlan(plan)}>
        <Button size="small" danger icon={<DeleteOutlined />} />
      </Popconfirm>
    </Space>
  );

  const offTone = toneColors(token, 'off');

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
            {formatInt(monthTotals.scheduled)} orders scheduled · {formatInt(monthTotals.planned)} planned drops
          </div>
        </div>
        <div className="smd-cal-nav" style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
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
          <Button
            size="small"
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => openPlanner(month.isSame(dayjs(), 'month') ? today : month.format('YYYY-MM-DD'))}
          >
            Add Delivery Plan
          </Button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: token.margin, fontSize: 11, color: token.colorTextSecondary, marginBottom: 8, flexWrap: 'wrap' }}>
        <LegendSwatch tone="dispatched" label="Dispatched (posted DNs)" />
        <LegendSwatch tone="planned" label="Planned delivery drop" />
        <LegendSwatch tone="scheduled" label="Scheduled sales order" />
        <LegendSwatch tone="overdue" label="Overdue schedule" />
        <LegendSwatch tone="off" label="Sunday / Holiday" />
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
                  padding: '3px 6px',
                  borderRadius: token.borderRadiusSM,
                  color: w === 'Sun' ? offTone.ink : token.colorTextTertiary,
                  background: w === 'Sun' ? offTone.bg : 'transparent',
                  border: w === 'Sun' ? `1px solid ${offTone.edge}` : '1px solid transparent',
                }}
              >
                {w}
              </div>
            ))}
            {cells.map((c, idx) => {
              const hasData = c.deliveries.length > 0 || c.scheduled.length > 0 || c.planned.length > 0;
              const isToday = c.date === today;
              const overdue = c.date < today;
              const sundayColumn = idx % 7 === 6;
              const clickable = c.inMonth || hasData;
              return (
                <div
                  key={c.date}
                  className="smd-cal-cell"
                  role={clickable ? 'button' : undefined}
                  tabIndex={clickable ? 0 : undefined}
                  aria-label={`${dayjs(c.date).format('DD MMM YYYY')}${hasData ? ', has schedule' : ''}`}
                  onClick={() => clickable && (hasData ? setOpenDate(c.date) : openPlanner(c.date))}
                  onKeyDown={(e) => clickable && (e.key === 'Enter' || e.key === ' ') && (hasData ? setOpenDate(c.date) : openPlanner(c.date))}
                  style={{
                    minHeight: 100,
                    padding: 6,
                    borderRadius: token.borderRadius,
                    border: `${isToday ? 2 : 1}px solid ${isToday ? token.colorPrimary : c.off.kind ? offTone.edge : token.colorBorderSecondary}`,
                    background: c.off.kind || sundayColumn ? offTone.bg : c.inMonth ? token.colorBgContainer : token.colorFillQuaternary,
                    opacity: c.inMonth ? 1 : 0.55,
                    cursor: clickable ? 'pointer' : 'default',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                    <span style={{ fontWeight: isToday ? 800 : 700, color: isToday ? token.colorPrimary : token.colorText, fontVariantNumeric: 'tabular-nums' }}>
                      {dayjs(c.date).date()}
                    </span>
                    {c.off.kind && (
                      <span
                        title={c.off.name}
                        style={{
                          fontSize: 9,
                          fontWeight: 800,
                          letterSpacing: 0.4,
                          color: offTone.ink,
                          border: `1px solid ${offTone.edge}`,
                          borderRadius: 8,
                          padding: '0 5px',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {c.off.kind === 'SUN' ? 'SUN' : 'HOLIDAY'}
                      </span>
                    )}
                  </div>
                  {c.deliveries.length > 0 && (
                    <CalBadge tone="dispatched">
                      {c.deliveries.length} {c.deliveries.length === 1 ? 'DN' : 'DNs'} · {formatTickerQty(c.dispatchedQty, division)}
                    </CalBadge>
                  )}
                  {c.planned.length > 0 && (
                    <CalBadge tone="planned" title={c.planned.map((p) => p.plan.customerName).join(', ')}>
                      Plan: {c.planned.length} · {formatTickerQty(c.plannedQty, division)}
                    </CalBadge>
                  )}
                  {c.scheduled.length > 0 && (
                    <CalBadge tone={overdue ? 'overdue' : 'scheduled'} dashed={!overdue}>
                      {overdue ? 'Overdue' : 'Scheduled'}: {c.scheduled.length} · {formatTickerQty(c.scheduledQty, division)}
                    </CalBadge>
                  )}
                </div>
              );
            })}
          </div>
        </Spin>
      )}

      <Modal
        open={Boolean(openDay)}
        onCancel={() => setOpenDate(null)}
        footer={
          openDay ? (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                const date = openDay.date;
                setOpenDate(null);
                openPlanner(date);
              }}
            >
              Add Delivery Plan for this Date
            </Button>
          ) : null
        }
        width={820}
        title={openDay ? `${dayjs(openDay.date).format('dddd, DD MMM YYYY')}${openDay.off.kind ? ` · ${openDay.off.name}` : ''}` : ''}
      >
        {openDay && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: token.margin }}>
            {openDay.planned.length > 0 && (
              <div>
                <div style={{ fontWeight: 700, marginBottom: 6 }}>Planned Deliveries ({openDay.planned.length})</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {openDay.planned.map(({ plan, drop, index }) => {
                    const t = dropTotals(drop);
                    const unit = plan.divisionCode === 'CCD' ? 'M' : 'GRS';
                    const packWord = packWordOf(plan.divisionCode);
                    const tone = toneColors(token, 'planned');
                    return (
                      <div
                        key={`${plan.id}-${drop.deliveryDate}-${index}`}
                        style={{
                          border: `1px solid ${token.colorBorderSecondary}`,
                          borderLeft: `4px solid ${tone.edge}`,
                          borderRadius: token.borderRadius,
                          padding: token.paddingSM,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <div>
                            <div style={{ fontWeight: 700 }}>{plan.customerName}</div>
                            <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
                              {ordinal(index + 1)} Delivery of {plan.drops.length} · {plan.title}
                              {plan.salesOrderNumber ? ` · ${plan.salesOrderNumber}` : ''}
                            </div>
                          </div>
                          {planActions(plan)}
                        </div>
                        <Table
                          style={{ marginTop: 8 }}
                          size="small"
                          rowKey={(r) => `${r.lineNo ?? ''}-${r.itemName}`}
                          pagination={false}
                          dataSource={drop.items as any[]}
                          columns={[
                            { title: 'Item', dataIndex: 'itemName' },
                            { title: `Quantity (${unit})`, align: 'right', render: (_: unknown, r: any) => formatInt(r.quantity) },
                            { title: packWord, align: 'right', render: (_: unknown, r: any) => (plannedPacks(r)?.toLocaleString('en-US', { maximumFractionDigits: 4 }) ?? '—') },
                            {
                              title: 'Weight (KG)',
                              align: 'right',
                              render: (_: unknown, r: any) => (r.weightKg !== null && r.weightKg !== undefined ? formatInt(r.weightKg) : '—'),
                            },
                          ]}
                          summary={() => (
                            <Table.Summary.Row>
                              <Table.Summary.Cell index={0}>
                                <strong>Total</strong>
                              </Table.Summary.Cell>
                              <Table.Summary.Cell index={1} align="right">
                                <strong>{formatInt(t.qty)}</strong>
                              </Table.Summary.Cell>
                              <Table.Summary.Cell index={2} align="right">
                                <strong>{t.packs?.toLocaleString('en-US', { maximumFractionDigits: 4 }) ?? '—'}</strong>
                              </Table.Summary.Cell>
                              <Table.Summary.Cell index={3} align="right">
                                <strong>{t.weight.toLocaleString('en-US', { maximumFractionDigits: 2 })}</strong>
                              </Table.Summary.Cell>
                            </Table.Summary.Row>
                          )}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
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
                        addQty(q, r.division, r.qty, recordPacks(r));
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
                    { title: 'Open Quantity', align: 'right', render: (_: unknown, r: ScheduledOrder) => formatTickerQty(r.openQty, division) },
                    { title: 'Order Value', align: 'right', render: (_: unknown, r: ScheduledOrder) => formatPkr(r.value) },
                  ]}
                />
              </div>
            )}
          </div>
        )}
      </Modal>

      <DeliveryPlanModal
        open={planner.open}
        plan={planner.plan}
        defaultDate={planner.date || today}
        defaultDivision={defaultPlanDivision}
        customers={customers}
        divisionIdFor={divisionIdFor}
        onClose={() => setPlanner((p) => ({ ...p, open: false }))}
        onSaved={() => {
          setPlanner((p) => ({ ...p, open: false }));
          setReloadKey((k) => k + 1);
        }}
      />
    </div>
  );
};

export default DispatchScheduleCalendar;
