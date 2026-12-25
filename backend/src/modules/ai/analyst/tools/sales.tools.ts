import type { AnalystColumn, Row, ToolContext } from '../analyst.types';
import { day, daysBetween, divisionName, monthText, num, pct, plural, qty, round2, sideBySide, sumBy, table, unitTotals } from '../analyst-format';
import { likeWords } from '../analyst-sql';
import { emptyResult, periodOf, scopeText, tool } from './tool-kit';

const ORDERS = 'sales.orders.view';
const DELIVERIES = 'sales.deliveries.view';
const INVOICES = 'sales.invoices.view';
const DONE = `('DELIVERED','CLOSED','COMPLETED')`;
const VOID = `('CANCELLED','CANCELED','VOID','REJECTED')`;
const moneyTotal = (rows: any[], key: string) => sideBySide(sumBy(rows, (r) => r.currency ?? 'PKR', (r) => num(r[key])));

interface OrderLine {
  order_number: string; status: string; date: string; due: string | null; division: string | null; currency: string; customer: string;
  item_id: string; item: string; item_code: string; unit: string; ordered: number; shipped: number; pending: number; value: number;
}

/** Order lines of the asked customer, item, SOC and division. Drafts are not orders yet. */
async function orderLines(ctx: ToolContext, only: { open: boolean; from?: string; to?: string }): Promise<OrderLine[]> {
  const { slots } = ctx;
  return ctx.query<OrderLine>(`
    SELECT * FROM (
      SELECT o.order_number, o.status, o.order_date::text AS date, COALESCE(l.delivery_date, o.delivery_date)::text AS due, dv.division_code AS division,
             COALESCE(o.currency, 'PKR') AS currency, TRIM(c.company_name) AS customer, i.id AS item_id, i.name AS item, i.item_code, COALESCE(u.code, '—') AS unit,
             l.quantity::float8 AS ordered, COALESCE(l.shipped_quantity, 0)::float8 AS shipped,
             (CASE WHEN UPPER(o.status) IN ${DONE} OR UPPER(COALESCE(l.status, '')) IN ${DONE} THEN 0
                   ELSE GREATEST(l.quantity - COALESCE(l.shipped_quantity, 0), 0) END)::float8 AS pending, COALESCE(l.line_total, 0)::float8 AS value
        FROM erp_sales.sales_orders o
        JOIN erp_sales.sales_order_items l ON l.sales_order_id = o.id
        JOIN erp_sales.customers c ON c.id = o.customer_id
        JOIN public.items i ON i.id = l.item_id
        LEFT JOIN public.uoms u ON u.id = COALESCE(l.uom_id, i.sales_uom_id, i.base_uom_id)
        LEFT JOIN public.divisions dv ON dv.id = o.division_id
       WHERE o.company_id = $1 AND o.deleted_at IS NULL AND UPPER(o.status) <> 'DRAFT' AND UPPER(o.status) NOT IN ${VOID}
         AND UPPER(COALESCE(l.status, '')) NOT IN ${VOID}
         AND ($2::uuid[] IS NULL OR o.division_id = ANY($2::uuid[]))
         AND ($3::text[] IS NULL OR LOWER(CONCAT_WS(' ', c.customer_code, c.company_name)) LIKE ALL($3::text[]))
         AND ($4::text[] IS NULL OR LOWER(CONCAT_WS(' ', i.item_code, i.name)) LIKE ALL($4::text[]))
         AND ($5::text IS NULL OR o.order_number ILIKE '%' || REPLACE($5, '-', '%') || '%')
         AND ($6::date IS NULL OR o.order_date >= $6::date) AND ($7::date IS NULL OR o.order_date <= $7::date)
    ) x WHERE NOT $8::boolean OR x.pending > 0
    ORDER BY x.due NULLS LAST, x.order_number`,
    [ctx.companyId, await ctx.divisions(ORDERS), likeWords(slots.customer), likeWords(slots.item), slots.document ?? null, only.from ?? null, only.to ?? null, only.open]);
}

const salesOrders = tool({
  name: 'sales_orders',
  permissions: [ORDERS],
  description: 'Sales orders (SOC): open, overdue or all, by customer, item, SOC number or order dates, with ordered, dispatched and pending quantity.',
  async run(ctx) {
    const { slots, today } = ctx;
    const dated = Boolean(slots.from && slots.to);
    const status = slots.status ?? (dated || slots.document ? 'all' : 'open');
    const scope = scopeText(slots);
    const period = dated ? periodOf(ctx).label : 'Now';
    const all = await orderLines(ctx, { open: status === 'open' || status === 'overdue', from: slots.from, to: slots.to });
    const late = (l: OrderLine) => l.pending > 0 && Boolean(l.due) && l.due! < today;
    const lines = status === 'overdue' ? all.filter(late) : status === 'closed' ? all.filter((l) => l.pending === 0) : all;
    const title = status === 'overdue' ? 'Overdue sales orders' : status === 'open' ? 'Open sales orders' : 'Sales orders';
    if (!lines.length) {
      return emptyResult(title, scope, period, `There are no ${status === 'all' ? '' : `${status} `}sales orders for **${scope}**.`, ['Open sales orders', 'Dispatches this month']);
    }
    const orders = new Map<string, any>();
    for (const l of lines) {
      const key = `${l.order_number}|${l.unit}`;
      const g = orders.get(key) ?? { ...l, ordered: 0, shipped: 0, pending: 0, value: 0, due: null };
      g.ordered += l.ordered;
      g.shipped += l.shipped;
      g.pending += l.pending;
      g.value += l.value;
      // The earliest date that still has goods to send is the one that matters.
      if (l.due && (l.pending > 0 || !g.due) && (!g.due || l.due < g.due)) g.due = l.due;
      orders.set(key, g);
    }
    const list = [...orders.values()];
    if (status === 'all' || status === 'closed') list.sort((a, b) => b.date.localeCompare(a.date));
    const count = new Set(list.map((o) => o.order_number)).size;
    const overdue = new Set(lines.filter(late).map((l) => l.order_number)).size;
    const pending = sumBy(lines, (l) => l.unit, (l) => l.pending).filter((t) => t.total > 0);
    const byCustomer = [...new Set(lines.map((l) => l.customer))]
      .map((name) => ({ name, late: new Set(lines.filter((l) => l.customer === name && late(l)).map((l) => l.order_number)).size, count: new Set(lines.filter((l) => l.customer === name).map((l) => l.order_number)).size }))
      .sort((a, b) => b.late - a.late || b.count - a.count);
    const rows: Row[] = list.map((o) => ({
      order: o.order_number, customer: o.customer, date: day(o.date), due: day(o.due), late: o.pending > 0 && o.due && o.due < today ? daysBetween(o.due, today) : null,
      ordered: round2(o.ordered), shipped: round2(o.shipped), pending: round2(o.pending), unit: o.unit, status: o.status,
    }));
    return {
      title, scope, period,
      summary: status === 'overdue'
        ? `**${plural(count, 'order is', 'orders are')} past the delivery date** with ${sideBySide(pending)} still to send. ${byCustomer[0].name} has the most, ${plural(byCustomer[0].late, 'order')}.`
        : status === 'open' ? `**${plural(count, 'order is', 'orders are')} open** with ${sideBySide(pending)} still to send. ${overdue ? `${overdue} ${overdue === 1 ? 'is' : 'are'} past the delivery date.` : 'None is past its delivery date.'}`
          : `**${plural(count, 'order')}** for ${sideBySide(sumBy(lines, (l) => l.unit, (l) => l.ordered))}. ${pending.length ? `${sideBySide(pending)} still to send.` : 'Everything has been sent.'}`,
      kpis: [
        { label: status === 'overdue' ? 'Overdue orders' : 'Orders', value: String(count), tone: status === 'overdue' ? 'bad' as const : undefined },
        ...(status === 'overdue' ? [] : [{ label: 'Overdue', value: String(overdue), tone: overdue ? 'bad' as const : 'good' as const }]),
        ...(pending.length ? [{ label: 'Pending', value: sideBySide(pending.slice(0, 3)) }] : []),
        ...(ctx.financials && slots.metric === 'value' ? [{ label: 'Order value', value: moneyTotal(lines, 'value') }] : []),
      ].slice(0, 4),
      tables: [table({
        title,
        columns: [{ key: 'order', label: 'SOC' }, { key: 'customer', label: 'Customer' }, { key: 'date', label: 'Ordered on', kind: 'date' }, { key: 'due', label: 'Delivery date', kind: 'date' }, { key: 'late', label: 'Days late', kind: 'number' },
          { key: 'ordered', label: 'Ordered', kind: 'number' }, { key: 'shipped', label: 'Dispatched', kind: 'number' }, { key: 'pending', label: 'Pending', kind: 'number' }, { key: 'unit', label: 'Unit' }, { key: 'status', label: 'Status' }],
        rows, totals: rows.length > 1 ? unitTotals(rows, 'order', 'unit', ['ordered', 'shipped', 'pending']) : undefined,
      }, slots.limit)],
      notes: ['Draft and cancelled orders are left out.'],
      followUps: [status === 'overdue' ? 'Which of these can be dispatched now?' : 'Which orders are overdue?', 'Dispatch readiness', 'Top customers this month'],
    };
  },
});

async function deliveryLines(ctx: ToolContext, from: string, to: string) {
  const { slots } = ctx;
  return ctx.query(`
    SELECT s.delivery_number, s.gate_pass_number, s.delivery_date::text AS date, s.status, o.order_number, TRIM(c.company_name) AS customer, i.name AS item, i.item_code,
           COALESCE(u.code, '—') AS unit, COALESCE(o.currency, 'PKR') AS currency, l.quantity::float8 AS quantity, COALESCE(l.line_total, 0)::float8 AS value, dv.division_code AS division
      FROM erp_sales.sales_deliveries s
      JOIN erp_sales.sales_delivery_lines l ON l.delivery_id = s.id
      LEFT JOIN erp_sales.sales_orders o ON o.id = s.sales_order_id
      LEFT JOIN public.warehouses w ON w.id = COALESCE(l.warehouse_id, s.warehouse_id)
      LEFT JOIN public.divisions dv ON dv.id = COALESCE(o.division_id, w.division_id)
      JOIN erp_sales.customers c ON c.id = s.customer_id
      JOIN public.items i ON i.id = l.item_id
      LEFT JOIN public.uoms u ON u.id = COALESCE(l.uom_id, i.sales_uom_id, i.base_uom_id)
     WHERE s.company_id = $1 AND s.deleted_at IS NULL AND s.delivery_date BETWEEN $2::date AND $3::date
       AND UPPER(COALESCE(s.status, '')) <> 'DRAFT' AND UPPER(COALESCE(s.status, '')) NOT IN ${VOID}
       AND ($4::uuid[] IS NULL OR COALESCE(o.division_id, w.division_id) = ANY($4::uuid[]))
       AND ($5::text[] IS NULL OR LOWER(CONCAT_WS(' ', c.customer_code, c.company_name)) LIKE ALL($5::text[]))
       AND ($6::text[] IS NULL OR LOWER(CONCAT_WS(' ', i.item_code, i.name)) LIKE ALL($6::text[]))
       AND ($7::text IS NULL OR CONCAT_WS(' ', s.delivery_number, s.gate_pass_number, o.order_number) ILIKE '%' || REPLACE($7, '-', '%') || '%')
     ORDER BY s.delivery_date DESC, s.delivery_number DESC, l.line_number`,
    [ctx.companyId, from, to, await ctx.divisions(DELIVERIES), likeWords(slots.customer), likeWords(slots.item), slots.document ?? null]);
}

const topCustomers = tool({
  name: 'top_customers',
  permissions: [DELIVERIES],
  description: 'Customers ranked by dispatched quantity (and dispatched value when the user may see it) for any dates.',
  async run(ctx) {
    const period = periodOf(ctx);
    const scope = scopeText(ctx.slots);
    const lines = await deliveryLines(ctx, period.from, period.to);
    if (!lines.length) return emptyResult('Top customers', scope, period.label, `Nothing was dispatched for **${scope}** (${period.label}).`, ['Top customers last month', 'Open sales orders']);
    const groups = new Map<string, any>();
    for (const l of lines) {
      const key = `${l.customer}|${l.unit}|${l.currency}`;
      const g = groups.get(key) ?? { customer: l.customer, division: divisionName(l.division), unit: l.unit, currency: l.currency, quantity: 0, value: 0, trips: new Set<string>() };
      g.quantity += num(l.quantity);
      g.value += num(l.value);
      g.trips.add(l.delivery_number);
      groups.set(key, g);
    }
    const money = ctx.financials;
    const low = ctx.slots.sort === 'lowest' ? -1 : 1;
    // Different units or currencies cannot be ranked against each other, so each keeps its own ranking.
    const bucket = (g: any) => (money ? g.currency : g.unit);
    const size = new Map(sumBy([...groups.values()], bucket, () => 1).map((t) => [t.unit, t.total]));
    const list = [...groups.values()].sort((a, b) => num(size.get(bucket(b))) - num(size.get(bucket(a))) || bucket(a).localeCompare(bucket(b))
      || low * (money ? b.value - a.value : b.quantity - a.quantity));
    const leaders = [...new Set(list.map(bucket))].slice(0, 3).map((b) => list.find((g) => bucket(g) === b));
    const values = sumBy(lines, (l) => l.currency, (l) => num(l.value));
    const totals = sumBy(lines, (l) => l.unit, (l) => num(l.quantity));
    const rows: Row[] = list.map((g, i) => ({ rank: i + 1, customer: g.customer, division: g.division, quantity: round2(g.quantity), unit: g.unit, trips: g.trips.size, value: round2(g.value), currency: g.currency }));
    return {
      title: 'Top customers', scope, period: period.label,
      summary: leaders.map((g) => `**${g.customer}** ${low < 0 ? 'is lowest' : 'leads'} with ${money ? `${qty(g.value, g.currency)}, ` : ''}${qty(g.quantity, g.unit)}${money ? ` (${pct(g.value, values.find((v) => v.unit === g.currency)!.total)}% of dispatched value)` : ''}.`).join('\n'),
      kpis: [
        ...(money ? values.slice(0, 2).map((v) => ({ label: 'Dispatched value', value: qty(v.total, v.unit) })) : []),
        ...(totals.length ? [{ label: 'Dispatched', value: sideBySide(totals.slice(0, 3)) }] : []),
      ].slice(0, 4),
      tables: [table({
        title: `Customers by dispatched ${money ? 'value' : 'quantity'}`,
        columns: [{ key: 'rank', label: 'No.', kind: 'number' }, { key: 'customer', label: 'Customer' }, { key: 'division', label: 'Division' }, { key: 'quantity', label: 'Dispatched', kind: 'number' }, { key: 'unit', label: 'Unit' }, { key: 'trips', label: 'Deliveries', kind: 'number' },
          ...(money ? [{ key: 'value', label: 'Value', kind: 'number' }, { key: 'currency', label: 'Currency' }] as AnalystColumn[] : [])],
        rows,
      }, ctx.slots.limit)],
      notes: [...(money ? ['Value is the dispatched quantity at the delivery price, before invoices, returns and receipts.'] : []), ...(period.explicit ? [] : ['No dates were given, so this covers the current month to date.'])],
      followUps: ['Top customers last month', 'Overdue sales orders', 'Outstanding customer balances'],
    };
  },
});

const dispatches = tool({
  name: 'dispatches',
  permissions: [DELIVERIES],
  description: 'Goods dispatched (deliveries, gate passes) by customer, item, date or month for any dates.',
  async run(ctx) {
    const { slots } = ctx;
    const period = slots.document && !slots.from ? periodOf(ctx, 'all') : periodOf(ctx);
    const scope = scopeText(slots);
    const lines = await deliveryLines(ctx, period.from, period.to);
    if (!lines.length) return emptyResult('Dispatches', scope, period.label, `Nothing was dispatched for **${scope}** (${period.label}).`, ['Dispatches this month', 'Dispatch readiness']);
    const groupBy = slots.groupBy === 'item' || slots.groupBy === 'date' || slots.groupBy === 'month' ? slots.groupBy : 'customer';
    const keyOf = (l: any): string => (groupBy === 'item' ? l.item : groupBy === 'date' ? l.date : groupBy === 'month' ? l.date.slice(0, 7) : l.customer);
    const groups = new Map<string, any>();
    for (const l of lines) {
      const key = `${keyOf(l)}|${l.unit}`;
      const g = groups.get(key) ?? { key: keyOf(l), unit: l.unit, quantity: 0, trips: new Set<string>() };
      g.quantity += num(l.quantity);
      g.trips.add(l.delivery_number);
      groups.set(key, g);
    }
    const list = [...groups.values()].sort((a, b) => (groupBy === 'date' || groupBy === 'month' ? b.key.localeCompare(a.key) : a.unit.localeCompare(b.unit) || b.quantity - a.quantity));
    const totals = sumBy(lines, (l) => l.unit, (l) => num(l.quantity));
    const trips = new Set(lines.map((l) => l.delivery_number)).size;
    const label = groupBy[0].toUpperCase() + groupBy.slice(1);
    const rows: Row[] = list.map((g) => ({ key: groupBy === 'date' ? day(g.key) : groupBy === 'month' ? monthText(g.key) : g.key, quantity: round2(g.quantity), unit: g.unit, trips: g.trips.size }));
    return {
      title: `Dispatches by ${groupBy}`, scope, period: period.label,
      summary: `**${sideBySide(totals)} dispatched** in ${plural(trips, 'delivery', 'deliveries')} to ${plural(new Set(lines.map((l) => l.customer)).size, 'customer')}.`,
      kpis: [...(totals.length ? [{ label: 'Dispatched', value: sideBySide(totals.slice(0, 3)) }] : []), { label: 'Deliveries', value: String(trips) },
        ...(ctx.financials && slots.metric === 'value' ? [{ label: 'Value', value: moneyTotal(lines, 'value') }] : [])].slice(0, 4),
      tables: [
        table({
          title: `By ${groupBy}`,
          columns: [{ key: 'key', label, kind: groupBy === 'date' ? 'date' : 'text' }, { key: 'quantity', label: 'Dispatched', kind: 'number' }, { key: 'unit', label: 'Unit' }, { key: 'trips', label: 'Deliveries', kind: 'number' }],
          rows, totals: unitTotals(rows, 'key', 'unit', ['quantity']),
        }, slots.limit),
        table({
          title: 'Latest deliveries',
          columns: [{ key: 'date', label: 'Date', kind: 'date' }, { key: 'delivery', label: 'Delivery' }, { key: 'pass', label: 'Gate pass' }, { key: 'order', label: 'SOC' }, { key: 'customer', label: 'Customer' }, { key: 'item', label: 'Item' }, { key: 'quantity', label: 'Quantity', kind: 'number' }, { key: 'unit', label: 'Unit' }],
          rows: lines.map((l) => ({ date: day(l.date), delivery: l.delivery_number, pass: l.gate_pass_number, order: l.order_number, customer: l.customer, item: l.item, quantity: round2(l.quantity), unit: l.unit })),
        }),
      ],
      notes: period.explicit || slots.document ? [] : ['No dates were given, so this covers the current month to date.'],
      followUps: ['Top customers this month', 'Dispatch readiness', 'Overdue sales orders'],
    };
  },
});

const dispatchReadiness = tool({
  name: 'dispatch_readiness',
  permissions: [ORDERS],
  description: 'Which open sales orders can be dispatched now: pending quantity against finished goods in stock, earliest delivery date served first.',
  async run(ctx) {
    const { today, slots } = ctx;
    const scope = scopeText(slots);
    if (!(await ctx.can('inventory.view'))) return emptyResult('Dispatch readiness', scope, 'Now', 'Dispatch readiness compares orders with stock, and your account cannot view stock.', ['Open sales orders']);
    // Stock is shared by every order for an item, so it is given out over all open orders before the question's filters apply.
    const all = await orderLines({ ...ctx, slots: { division: slots.division } }, { open: true });
    const wanted = new Set((slots.customer || slots.item || slots.document ? await orderLines(ctx, { open: true }) : all).map((l) => `${l.order_number}|${l.item_id}`));
    if (!wanted.size) return emptyResult('Dispatch readiness', scope, 'Now', `There are no open orders for **${scope}**.`, ['Open sales orders']);
    const stock = await ctx.query<{ item_id: string; unit: string; on_hand: number }>(`
      SELECT b.item_id, UPPER(u.code) AS unit, SUM(b.on_hand)::float8 AS on_hand
        FROM public.inventory_balances b JOIN public.warehouses w ON w.id = b.warehouse_id JOIN public.uoms u ON u.id = b.uom_id
       WHERE b.company_id = $1 AND b.is_active AND b.status = 'ACTIVE' AND w.warehouse_type = 'FINISHED_GOODS' AND b.item_id = ANY($2::uuid[])
         AND ($3::uuid[] IS NULL OR w.division_id = ANY($3::uuid[]))
       GROUP BY 1, 2`, [ctx.companyId, [...new Set(all.map((l) => l.item_id))], await ctx.divisions('inventory.view')]);
    const left = new Map<string, number>();
    const pool = (l: OrderLine): string => {
      const key = `${l.item_id}|${l.unit}`;
      if (!left.has(key)) {
        const same = stock.filter((s) => s.item_id === l.item_id);
        const unit = (l.unit ?? '').toUpperCase();
        left.set(key, Math.max(0, same.reduce((sum, s) => sum + (s.unit === unit ? s.on_hand : s.unit === 'PCS' && unit === 'GRS' ? s.on_hand / 144 : s.unit === 'GRS' && unit === 'PCS' ? s.on_hand * 144 : 0), 0)));
      }
      return key;
    };
    const lines = all.map((l) => {
      const key = pool(l);
      const ready = Math.min(l.pending, left.get(key)!);
      left.set(key, left.get(key)! - ready);
      return { ...l, ready: round2(ready) };
    }).filter((l) => wanted.has(`${l.order_number}|${l.item_id}`) && (slots.status !== 'overdue' || (l.due && l.due < today)));
    if (!lines.length) return emptyResult('Dispatch readiness', scope, 'Now', `There are no overdue open orders for **${scope}**.`, ['Dispatch readiness']);
    const full = lines.filter((l) => l.ready >= l.pending - 0.01);
    const part = lines.filter((l) => l.ready > 0 && l.ready < l.pending - 0.01);
    lines.sort((a, b) => Number(b.ready > 0) - Number(a.ready > 0) || String(a.due).localeCompare(String(b.due)));
    const rows: Row[] = lines.map((l) => ({
      order: l.order_number, customer: l.customer, item: l.item, due: day(l.due), pending: round2(l.pending), ready: l.ready, short: round2(l.pending - l.ready), unit: l.unit,
      status: l.ready >= l.pending - 0.01 ? 'Ready' : l.ready > 0 ? 'Part ready' : 'Not ready',
    }));
    const ready = sumBy(lines, (l) => l.unit, (l) => l.ready).filter((t) => t.total > 0);
    return {
      title: 'Dispatch readiness', scope, period: 'Now',
      summary: `**${plural(full.length, 'order line')} can go out in full** and ${part.length} in part, ${sideBySide(ready)} in total. ${plural(lines.length - full.length - part.length, 'line has', 'lines have')} no finished stock.`,
      kpis: [{ label: 'Ready in full', value: String(full.length), hint: `of ${plural(lines.length, 'open line')}`, tone: full.length ? 'good' : 'warn' }, { label: 'Part ready', value: String(part.length) },
        ...(ready.length ? [{ label: 'Can be sent now', value: sideBySide(ready.slice(0, 3)) }] : [])],
      tables: [table({
        title: 'Open orders against finished stock',
        columns: [{ key: 'order', label: 'SOC' }, { key: 'customer', label: 'Customer' }, { key: 'item', label: 'Item' }, { key: 'due', label: 'Delivery date', kind: 'date' }, { key: 'pending', label: 'Pending', kind: 'number' }, { key: 'ready', label: 'In stock', kind: 'number' }, { key: 'short', label: 'Short', kind: 'number' }, { key: 'unit', label: 'Unit' }, { key: 'status', label: 'Status' }],
        rows, totals: rows.length > 1 ? unitTotals(rows, 'order', 'unit', ['pending', 'ready', 'short']) : undefined,
      }, slots.limit)],
      notes: ['Finished stock is given to the earliest delivery date first. Packing marked for one customer is not checked here.'],
      followUps: ['Overdue sales orders', 'Finished goods stock', 'Dispatches this month'],
    };
  },
});

const customerBalances = tool({
  name: 'customer_balances',
  permissions: [INVOICES, 'finance.report.ar'],
  financialOnly: true,
  description: 'Money customers owe: unpaid invoices, overdue invoices with aging, and unallocated advances, by customer.',
  async run(ctx) {
    const { slots, today } = ctx;
    const permission = (await ctx.can(INVOICES)) ? INVOICES : 'finance.report.ar';
    const divisions = await ctx.divisions(permission);
    const scope = scopeText(slots);
    const params = [ctx.companyId, divisions, likeWords(slots.customer)];
    const invoices = await ctx.query(`
      SELECT a.invoice_no, a.invoice_date::text AS date, a.due_date::text AS due, a.balance::float8 AS balance, a.total_amount::float8 AS total,
             TRIM(c.company_name) AS customer, COALESCE(o.currency, c.currency, 'PKR') AS currency
        FROM erp_sales.sales_invoices a JOIN erp_sales.customers c ON c.id = a.customer_id LEFT JOIN erp_sales.sales_orders o ON o.id = a.sales_order_id
       WHERE a.company_id = $1 AND a.deleted_at IS NULL AND a.balance > 0.01 AND UPPER(COALESCE(a.status, '')) <> 'DRAFT' AND UPPER(COALESCE(a.status, '')) NOT IN ${VOID}
         AND ($2::uuid[] IS NULL OR COALESCE(a.division_id, o.division_id) = ANY($2::uuid[]))
         AND ($3::text[] IS NULL OR LOWER(CONCAT_WS(' ', c.customer_code, c.company_name)) LIKE ALL($3::text[]))
       ORDER BY a.due_date NULLS LAST`, params);
    const advances = await ctx.query(`
      SELECT TRIM(c.company_name) AS customer, COALESCE(r.currency, 'PKR') AS currency, SUM(r.unallocated_advance_amount)::float8 AS advance
        FROM erp_sales.customer_receipts r JOIN erp_sales.customers c ON c.id = r.customer_id
       WHERE r.company_id = $1 AND r.deleted_at IS NULL AND r.status = 'POSTED' AND COALESCE(r.clearance_status, 'CLEARED') <> 'BOUNCED'
         AND ($2::uuid[] IS NULL OR r.division_id = ANY($2::uuid[]))
         AND ($3::text[] IS NULL OR LOWER(CONCAT_WS(' ', c.customer_code, c.company_name)) LIKE ALL($3::text[]))
       GROUP BY 1, 2 HAVING SUM(r.unallocated_advance_amount) > 0.01 ORDER BY 3 DESC`, params);
    const late = invoices.filter((i) => i.due && i.due < today);
    const list = slots.status === 'overdue' ? late : invoices;
    const advanceText = advances.length ? ` Customers also hold ${moneyTotal(advances, 'advance')} in advances not yet matched to an invoice.` : '';
    if (!list.length) {
      return {
        ...emptyResult(slots.status === 'overdue' ? 'Overdue invoices' : 'Customer balances', scope, 'Now',
          `**${slots.status === 'overdue' ? 'No invoice is overdue' : 'No invoice is unpaid'}** for ${scope}.${slots.status === 'overdue' && invoices.length ? ` ${moneyTotal(invoices, 'balance')} is unpaid but not yet due.` : ''}${advanceText}`, ['Outstanding customer balances', 'Top customers this month']),
        tables: advances.length ? [advanceTable(advances)] : [],
      };
    }
    const rows: Row[] = list.map((i) => ({ invoice: i.invoice_no, customer: i.customer, date: day(i.date), due: day(i.due), late: i.due && i.due < today ? daysBetween(i.due, today) : null, total: round2(i.total), balance: round2(i.balance), currency: i.currency }));
    return {
      title: slots.status === 'overdue' ? 'Overdue invoices' : 'Customer balances', scope, period: 'Now',
      summary: `**${moneyTotal(list, 'balance')} is ${slots.status === 'overdue' ? 'overdue' : 'outstanding'}** on ${plural(list.length, 'invoice')}.${slots.status === 'overdue' ? '' : late.length ? ` ${moneyTotal(late, 'balance')} of it is overdue.` : ' None of it is overdue.'}${advanceText}`,
      kpis: [{ label: 'Outstanding', value: moneyTotal(invoices, 'balance') }, { label: 'Overdue', value: late.length ? moneyTotal(late, 'balance') : '0', tone: late.length ? 'bad' : 'good' },
        ...(advances.length ? [{ label: 'Unmatched advances', value: moneyTotal(advances, 'advance') }] : [])],
      tables: [table({
        title: slots.status === 'overdue' ? 'Overdue invoices' : 'Unpaid invoices',
        columns: [{ key: 'invoice', label: 'Invoice' }, { key: 'customer', label: 'Customer' }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'due', label: 'Due', kind: 'date' }, { key: 'late', label: 'Days late', kind: 'number' }, { key: 'total', label: 'Total', kind: 'number' }, { key: 'balance', label: 'Balance', kind: 'number' }, { key: 'currency', label: 'Currency' }],
        rows, totals: rows.length > 1 ? unitTotals(rows, 'invoice', 'currency', ['total', 'balance']) : undefined,
      }, slots.limit), ...(advances.length ? [advanceTable(advances)] : [])],
      notes: [], followUps: ['Overdue invoices', 'Top customers this month', 'Finance summary this month'],
    };
  },
});
const advanceTable = (advances: any[]) => table({
  title: 'Advances not yet matched',
  columns: [{ key: 'customer', label: 'Customer' }, { key: 'advance', label: 'Advance', kind: 'number' }, { key: 'currency', label: 'Currency' }],
  rows: advances.map((a) => ({ customer: a.customer, advance: round2(a.advance), currency: a.currency })),
});

export const salesTools = [salesOrders, topCustomers, dispatches, dispatchReadiness, customerBalances];
