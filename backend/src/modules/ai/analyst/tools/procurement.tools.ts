import type { AnalystColumn, Row } from '../analyst.types';
import { day, daysBetween, divisionName, num, plural, qty, round2, sideBySide, sumBy, table, unitTotals } from '../analyst-format';
import { likeWords } from '../analyst-sql';
import { emptyResult, periodOf, scopeText, tool } from './tool-kit';

const ORDER = 'procurement.order.view';
const REQUISITION = 'procurement.requisition.view';
const RFQ = 'procurement.rfq.view';
const SUPPLIER = 'procurement.supplier.view';
/** The same list the dashboard uses: these orders are finished, never open and never overdue. */
const CLOSED = ['FULLY_RECEIVED', 'CLOSED', 'CANCELLED', 'FULLY_INVOICED', 'REJECTED', 'COMPLETED'];
const words = (value: unknown) => String(value ?? '').toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

const purchaseOrders = tool({
  name: 'purchase_orders',
  permissions: [ORDER],
  description: 'Purchase orders: open, overdue (past the expected date) or all, by supplier, item, PO number or order dates, with pending quantity and expected date.',
  async run(ctx) {
    const { slots, today } = ctx;
    const dated = Boolean(slots.from && slots.to);
    const status = slots.status ?? (dated || slots.document ? 'all' : 'open');
    const scope = scopeText(slots);
    const period = dated ? periodOf(ctx).label : 'Now';
    const rows = await ctx.query(`
      SELECT po.po_code, po.status, po.order_date::text AS date, COALESCE(po.eta_date, po.expected_delivery_date)::text AS due, po.expected_delivery_date::text AS expected, po.purchase_origin AS origin,
             TRIM(s.name) AS supplier, dv.division_code AS division, COALESCE(po.currency_code, 'PKR') AS currency, po.total_amount::float8 AS value, u.code AS unit,
             SUM(l.quantity)::float8 AS ordered, SUM(COALESCE(l.received_quantity, 0))::float8 AS received, SUM(GREATEST(l.quantity - COALESCE(l.received_quantity, 0), 0))::float8 AS pending,
             STRING_AGG(DISTINCT i.name, ', ') AS items
        FROM public.purchase_orders po
        LEFT JOIN public.purchase_order_lines l ON l.po_id = po.id AND l.is_active
        LEFT JOIN public.items i ON i.id = l.item_id LEFT JOIN public.uoms u ON u.id = l.uom_id
        LEFT JOIN public.suppliers s ON s.id = po.supplier_id LEFT JOIN public.divisions dv ON dv.id = po.division_id
       WHERE po.company_id = $1 AND po.is_active
         AND ($2::uuid[] IS NULL OR po.division_id = ANY($2::uuid[]))
         AND ($3::text[] IS NULL OR LOWER(CONCAT_WS(' ', s.supplier_code, s.name)) LIKE ALL($3::text[]))
         AND ($4::text[] IS NULL OR LOWER(CONCAT_WS(' ', i.item_code, i.name)) LIKE ALL($4::text[]))
         AND ($5::text IS NULL OR po.po_code ILIKE '%' || REPLACE($5, '-', '%') || '%')
         AND ($6::date IS NULL OR po.order_date BETWEEN $6::date AND $7::date)
       GROUP BY po.id, s.name, dv.division_code, u.code ORDER BY COALESCE(po.eta_date, po.expected_delivery_date) NULLS LAST, po.po_code`,
      [ctx.companyId, await ctx.divisions(ORDER), likeWords(slots.supplier), likeWords(slots.item), slots.document ?? null, dated ? slots.from : null, dated ? slots.to : null]);
    const isOpen = (r: any) => !CLOSED.includes(String(r.status).toUpperCase());
    const late = (r: any) => isOpen(r) && r.expected && r.expected < today;
    const list = rows.filter((r) => (status === 'open' ? isOpen(r) : status === 'overdue' ? late(r) : status === 'closed' ? !isOpen(r) : true));
    const title = status === 'overdue' ? 'Overdue purchase orders' : status === 'open' ? 'Open purchase orders' : 'Purchase orders';
    if (!list.length) return emptyResult(title, scope, period, `There are no ${status === 'all' ? '' : `${status} `}purchase orders for **${scope}**.`, ['Open purchase orders', 'Pending purchase requisitions']);
    const orders = [...new Map(list.map((r) => [r.po_code, r])).values()];
    const overdue = orders.filter(late);
    const pending = sumBy(list.filter(isOpen), (r) => r.unit ?? '—', (r) => num(r.pending)).filter((t) => t.total > 0);
    const data: Row[] = list.map((r) => ({
      po: r.po_code, supplier: r.supplier, items: String(r.items ?? '').length > 70 ? `${String(r.items).slice(0, 67)}…` : r.items, date: day(r.date), due: day(r.expected), late: late(r) ? daysBetween(r.expected, today) : null,
      ordered: round2(r.ordered), received: round2(r.received), pending: isOpen(r) ? round2(r.pending) : 0, unit: r.unit, status: words(r.status), value: round2(r.value), currency: r.currency,
    }));
    const oldest = overdue.sort((a, b) => a.expected.localeCompare(b.expected))[0];
    return {
      title, scope, period,
      summary: status === 'overdue' || (status === 'open' && overdue.length)
        ? `**${plural(overdue.length, 'purchase order is', 'purchase orders are')} overdue**${status === 'open' ? ` out of ${orders.length} open` : ''}. The oldest is **${oldest.po_code}** from ${oldest.supplier}, ${plural(daysBetween(oldest.expected, today), 'day')} late.`
        : `**${plural(orders.length, 'purchase order')}** ${status === 'open' ? 'open and none overdue' : 'found'}.${pending.length ? ` ${sideBySide(pending)} still to receive.` : ''}`,
      kpis: [{ label: status === 'overdue' ? 'Overdue orders' : 'Orders', value: String(orders.length), tone: status === 'overdue' ? 'bad' as const : undefined },
        ...(status === 'overdue' ? [] : [{ label: 'Overdue', value: String(overdue.length), tone: overdue.length ? 'bad' as const : 'good' as const }]),
        ...(pending.length ? [{ label: 'Still to receive', value: sideBySide(pending.slice(0, 3)) }] : []),
        ...(ctx.financials ? [{ label: 'Order value', value: sideBySide(sumBy(orders, (r) => r.currency, (r) => num(r.value))) }] : [])].slice(0, 4),
      tables: [table({
        title,
        columns: [{ key: 'po', label: 'PO' }, { key: 'supplier', label: 'Supplier' }, { key: 'items', label: 'Items' }, { key: 'date', label: 'Ordered on', kind: 'date' }, { key: 'due', label: 'Expected', kind: 'date' }, { key: 'late', label: 'Days late', kind: 'number' },
          { key: 'ordered', label: 'Ordered', kind: 'number' }, { key: 'received', label: 'Received', kind: 'number' }, { key: 'pending', label: 'Pending', kind: 'number' }, { key: 'unit', label: 'Unit' }, { key: 'status', label: 'Status' },
          ...(ctx.financials ? [{ key: 'value', label: 'Value', kind: 'number' }, { key: 'currency', label: 'Currency' }] as AnalystColumn[] : [])],
        rows: data, totals: data.length > 1 ? unitTotals(data, 'po', 'unit', ['ordered', 'received', 'pending']) : undefined,
      }, slots.limit)],
      notes: [], followUps: [status === 'overdue' ? 'All open purchase orders' : 'Overdue purchase orders', 'Pending purchase requisitions', 'PE Liner reorder status'],
    };
  },
});

const requisitions = tool({
  name: 'requisitions_rfqs',
  permissions: [REQUISITION, RFQ],
  description: 'Purchase requisitions (PR) waiting for approval or without a PO, and requests for quotation (RFQ) still open.',
  async run(ctx) {
    const { slots, today } = ctx;
    const [canPr, canRfq] = [await ctx.can(REQUISITION), await ctx.can(RFQ)];
    const scope = scopeText(slots);
    // A requisition has no division of its own; its lines name the warehouse and item it is for.
    const prs = canPr ? await ctx.query(`
      SELECT r.requisition_code AS code, TRIM(r.title) AS title, UPPER(r.status) AS status, r.department, r.requested_delivery_date::text AS due, (r.created_at AT TIME ZONE 'Asia/Karachi')::date::text AS date,
             EXISTS (SELECT 1 FROM public.purchase_orders po WHERE po.requisition_id = r.id AND po.status <> 'CANCELLED') AS ordered,
             (SELECT COUNT(*) FROM public.purchase_requisition_lines l WHERE l.requisition_id = r.id AND l.is_active)::int AS lines
        FROM public.purchase_requisitions r
       WHERE r.company_id = $1 AND r.is_active AND ($3::text IS NULL OR r.requisition_code ILIKE '%' || REPLACE($3, '-', '%') || '%')
         AND ($2::uuid[] IS NULL OR EXISTS (SELECT 1 FROM public.purchase_requisition_lines l LEFT JOIN public.warehouses w ON w.id = l.warehouse_id LEFT JOIN public.items i ON i.id = l.item_id
                                             WHERE l.requisition_id = r.id AND COALESCE(w.division_id, i.division_id) = ANY($2::uuid[])))
       ORDER BY r.created_at DESC`, [ctx.companyId, await ctx.divisions(REQUISITION), slots.document ?? null]) : [];
    const rfqs = canRfq ? await ctx.query(`
      SELECT r.rfq_code AS code, TRIM(r.title) AS title, UPPER(r.status) AS status, TRIM(s.name) AS supplier, r.due_date::text AS due, dv.division_code AS division
        FROM public.request_for_quotations r LEFT JOIN public.suppliers s ON s.id = r.supplier_id LEFT JOIN public.divisions dv ON dv.id = r.division_id
       WHERE r.company_id = $1 AND r.is_active AND ($2::uuid[] IS NULL OR r.division_id = ANY($2::uuid[])) AND ($3::text IS NULL OR r.rfq_code ILIKE '%' || REPLACE($3, '-', '%') || '%')
       ORDER BY r.due_date DESC NULLS LAST`, [ctx.companyId, await ctx.divisions(RFQ), slots.document ?? null]) : [];
    const every = slots.status === 'all' || Boolean(slots.document);
    const waiting = prs.filter((r) => ['DRAFT', 'SUBMITTED', 'PENDING', 'PENDING_APPROVAL'].includes(r.status));
    const unordered = prs.filter((r) => r.status === 'APPROVED' && !r.ordered);
    const listPr = every ? prs : [...waiting, ...unordered];
    const openRfq = rfqs.filter((r) => ['DRAFT', 'SENT', 'QUOTED', 'RECEIVED'].includes(r.status));
    const listRfq = every ? rfqs : openRfq;
    if (!listPr.length && !listRfq.length) return emptyResult('Requisitions and RFQs', scope, 'Now', 'No requisition is waiting and no RFQ is open.', ['Open purchase orders']);
    const lines = [
      canPr && `**${plural(waiting.length, 'requisition is', 'requisitions are')} waiting for approval** and ${unordered.length} approved ${unordered.length === 1 ? 'one has' : 'ones have'} no purchase order yet.`,
      canRfq && `**${plural(openRfq.length, 'RFQ is', 'RFQs are')} open**, ${openRfq.filter((r) => r.due && r.due < today).length} past the reply date.`,
    ].filter(Boolean) as string[];
    return {
      title: 'Requisitions and RFQs', scope, period: 'Now', summary: lines.join('\n'),
      kpis: [...(canPr ? [{ label: 'PRs to approve', value: String(waiting.length), tone: waiting.length ? 'warn' as const : 'good' as const }, { label: 'Approved, no PO', value: String(unordered.length) }] : []), ...(canRfq ? [{ label: 'Open RFQs', value: String(openRfq.length) }] : [])],
      tables: [
        ...(listPr.length ? [table({
          title: every ? 'Purchase requisitions' : 'Requisitions to act on',
          columns: [{ key: 'code', label: 'PR' }, { key: 'title', label: 'Title' }, { key: 'department', label: 'Department' }, { key: 'date', label: 'Raised on', kind: 'date' }, { key: 'due', label: 'Needed by', kind: 'date' }, { key: 'lines', label: 'Lines', kind: 'number' }, { key: 'status', label: 'Status' }],
          rows: listPr.map((r) => ({ code: r.code, title: r.title, department: r.department, date: day(r.date), due: day(r.due), lines: r.lines, status: r.status === 'APPROVED' ? (r.ordered ? 'Approved, ordered' : 'Approved, no PO') : words(r.status) })),
        }, slots.limit)] : []),
        ...(listRfq.length ? [table({
          title: 'Requests for quotation',
          columns: [{ key: 'code', label: 'RFQ' }, { key: 'title', label: 'Title' }, { key: 'supplier', label: 'Supplier' }, { key: 'due', label: 'Reply by', kind: 'date' }, { key: 'status', label: 'Status' }],
          rows: listRfq.map((r) => ({ code: r.code, title: r.title, supplier: r.supplier, due: day(r.due), status: words(r.status) })),
        }, slots.limit)] : []),
      ],
      notes: [], followUps: ['Overdue purchase orders', 'Supplier status', 'Items below reorder level'],
    };
  },
});

const suppliers = tool({
  name: 'suppliers',
  permissions: [SUPPLIER],
  description: 'Supplier status: open and overdue purchase orders and the last goods receipt, by supplier.',
  async run(ctx) {
    const scope = scopeText(ctx.slots);
    const orders = await ctx.can(ORDER);
    const orderDivisions = orders ? await ctx.divisions(ORDER) : [];
    const rows = await ctx.query(`
      SELECT s.supplier_code, s.name, s.status, s.country, s.lead_time_days,
             COUNT(po.id) FILTER (WHERE NOT po.status = ANY($3::text[]))::int AS open,
             COUNT(po.id) FILTER (WHERE NOT po.status = ANY($3::text[]) AND po.expected_delivery_date < $4::date)::int AS overdue, COUNT(po.id)::int AS orders,
             (SELECT MAX(g.receipt_date)::date::text FROM public.goods_receipts g WHERE g.supplier_id = s.id AND g.company_id = $1 AND g.status = 'POSTED'
                AND ($2::uuid[] IS NULL OR g.division_id = ANY($2::uuid[]))) AS received
        FROM public.suppliers s
        LEFT JOIN public.purchase_orders po ON po.supplier_id = s.id AND po.is_active AND ($2::uuid[] IS NULL OR po.division_id = ANY($2::uuid[]))
       WHERE s.company_id = $1 AND s.is_active AND ($5::text[] IS NULL OR LOWER(CONCAT_WS(' ', s.supplier_code, s.name)) LIKE ALL($5::text[]))
       GROUP BY s.id ORDER BY 7 DESC, 6 DESC, 8 DESC, s.name`,
      [ctx.companyId, orderDivisions, CLOSED, ctx.today, likeWords(ctx.slots.supplier)]);
    if (!rows.length) return emptyResult('Suppliers', scope, 'Now', `No active supplier matches **${scope}**.`, ['Open purchase orders']);
    if (!orders) {
      return {
        title: 'Supplier status', scope, period: 'Now', summary: rows.length === 1 ? `**${rows[0].name}** is an active supplier.` : `**${plural(rows.length, 'active supplier')}**.`,
        kpis: [{ label: 'Active suppliers', value: String(rows.length) }],
        tables: [table({ title: 'Suppliers', columns: [{ key: 'name', label: 'Supplier' }, { key: 'code', label: 'Code' }, { key: 'country', label: 'Country' }], rows: rows.map((r) => ({ name: r.name, code: r.supplier_code, country: r.country })) }, ctx.slots.limit)],
        notes: ['Orders and receipts are not shown, because your account cannot view purchase orders.'], followUps: [],
      };
    }
    const open = rows.filter((r) => r.open > 0);
    const late = rows.filter((r) => r.overdue > 0);
    return {
      title: 'Supplier status', scope, period: 'Now',
      summary: rows.length === 1
        ? `**${rows[0].name}** has ${plural(rows[0].open, 'open order')}, ${rows[0].overdue} overdue.${rows[0].received ? ` Goods last came in on ${day(rows[0].received)}.` : ''}`
        : `**${plural(rows.length, 'active supplier')}**, ${open.length} with open orders and ${late.length} running late.${late[0] ? ` ${late[0].name} has the most overdue, ${late[0].overdue}.` : ''}`,
      kpis: [{ label: 'Active suppliers', value: String(rows.length) }, { label: 'With open orders', value: String(open.length) }, { label: 'Running late', value: String(late.length), tone: late.length ? 'bad' : 'good' }],
      tables: [table({
        title: 'Suppliers',
        columns: [{ key: 'name', label: 'Supplier' }, { key: 'code', label: 'Code' }, { key: 'open', label: 'Open POs', kind: 'number' }, { key: 'overdue', label: 'Overdue', kind: 'number' }, { key: 'orders', label: 'All POs', kind: 'number' }, { key: 'received', label: 'Last receipt', kind: 'date' }],
        rows: rows.map((r) => ({ name: r.name, code: r.supplier_code, open: r.open, overdue: r.overdue, orders: r.orders, received: day(r.received) })),
      }, ctx.slots.limit)],
      notes: [], followUps: ['Overdue purchase orders', 'What do we owe suppliers?', 'Pending purchase requisitions'],
    };
  },
});

const payables = tool({
  name: 'payables',
  permissions: ['finance.report.ap'],
  financialOnly: true,
  description: 'Money owed to suppliers: unpaid supplier bills, and goods received that have not been billed yet.',
  async run(ctx) {
    const divisions = await ctx.divisions('finance.report.ap');
    const scope = scopeText(ctx.slots);
    const params = [ctx.companyId, divisions, likeWords(ctx.slots.supplier)];
    // Supplier bills carry no division, so a caller limited to some divisions sees only what was received there.
    const bills = divisions ? [] : await ctx.query(`
      SELECT TRIM(s.name) AS supplier, COALESCE(NULLIF(to_jsonb(b)->>'currency_code', ''), 'PKR') AS currency, SUM(b.total_amount - COALESCE(b.paid_amount, 0))::float8 AS due,
             COALESCE(SUM(b.total_amount - COALESCE(b.paid_amount, 0)) FILTER (WHERE b.due_date < $3::date), 0)::float8 AS overdue
        FROM public.purchase_invoices b LEFT JOIN public.suppliers s ON s.id = b.supplier_id
       WHERE b.company_id = $1 AND b.status = 'POSTED' AND b.total_amount - COALESCE(b.paid_amount, 0) > 0.01
         AND ($2::text[] IS NULL OR LOWER(CONCAT_WS(' ', s.supplier_code, s.name)) LIKE ALL($2::text[])) GROUP BY 1, 2`, [ctx.companyId, params[2], ctx.today]);
    const received = await ctx.query(`
      SELECT TRIM(s.name) AS supplier, COALESCE(g.currency_code, 'PKR') AS currency, COUNT(DISTINCT g.id)::int AS receipts, MIN(g.receipt_date)::date::text AS oldest,
             SUM(COALESCE(l.quantity_accepted, 0) * COALESCE(l.unit_price, 0))::float8 AS value
        FROM public.goods_receipts g JOIN public.goods_receipt_lines l ON l.receipt_id = g.id LEFT JOIN public.suppliers s ON s.id = g.supplier_id
       WHERE g.company_id = $1 AND g.status = 'POSTED' AND ($2::uuid[] IS NULL OR g.division_id = ANY($2::uuid[]))
         AND ($3::text[] IS NULL OR LOWER(CONCAT_WS(' ', s.supplier_code, s.name)) LIKE ALL($3::text[]))
         AND NOT EXISTS (SELECT 1 FROM public.purchase_invoices b WHERE b.company_id = $1 AND b.status = 'POSTED' AND to_jsonb(b)->>'po_id' = g.po_id::text)
       GROUP BY 1, 2 HAVING SUM(COALESCE(l.quantity_accepted, 0) * COALESCE(l.unit_price, 0)) > 0.01 ORDER BY 5 DESC`, params);
    if (!bills.length && !received.length) return emptyResult('Supplier payables', scope, 'Now', `Nothing is owed to suppliers for **${scope}**.`, ['Open purchase orders']);
    const totals = (rows: any[], key: string) => (rows.length ? sideBySide(sumBy(rows, (r) => r.currency, (r) => num(r[key]))) : '0');
    const data: Row[] = received.map((r) => ({ supplier: r.supplier, receipts: r.receipts, oldest: day(r.oldest), value: round2(r.value), currency: r.currency }));
    const billRows: Row[] = bills.map((b) => ({ supplier: b.supplier, due: round2(b.due), overdue: round2(b.overdue), currency: b.currency }));
    return {
      title: 'Supplier payables', scope, period: 'Now',
      summary: `${bills.length ? `**${totals(bills, 'due')} is unpaid on supplier bills.**` : '**No posted supplier bill is unpaid.**'}${received.length ? ` Goods worth ${totals(received, 'value')} have been received without a bill, most of it from ${received[0].supplier}.` : ''}`,
      kpis: [{ label: 'Unpaid bills', value: totals(bills, 'due') }, { label: 'Received, not billed', value: totals(received, 'value') }],
      tables: [
        ...(billRows.length ? [table({ title: 'Unpaid supplier bills', columns: [{ key: 'supplier', label: 'Supplier' }, { key: 'due', label: 'Unpaid', kind: 'number' }, { key: 'overdue', label: 'Overdue', kind: 'number' }, { key: 'currency', label: 'Currency' }], rows: billRows, totals: unitTotals(billRows, 'supplier', 'currency', ['due', 'overdue']) })] : []),
        ...(data.length ? [table({ title: 'Received, not billed', columns: [{ key: 'supplier', label: 'Supplier' }, { key: 'receipts', label: 'Receipts', kind: 'number' }, { key: 'oldest', label: 'Oldest receipt', kind: 'date' }, { key: 'value', label: 'Value', kind: 'number' }, { key: 'currency', label: 'Currency' }], rows: data, totals: unitTotals(data, 'supplier', 'currency', ['value']) })] : []),
      ],
      notes: [...(received.some((r) => /pakistan wire industries/i.test(r.supplier ?? '')) ? ['Receipts from Pakistan Wire Industries itself are transfers between divisions, not money owed outside the company.'] : []), ...(divisions ? ['Supplier bills are not kept by division, so only goods received in your divisions are shown.'] : [])],
      followUps: ['Overdue purchase orders', 'Finance summary this month', 'Supplier status'],
    };
  },
});

export const procurementTools = [purchaseOrders, requisitions, suppliers, payables];
