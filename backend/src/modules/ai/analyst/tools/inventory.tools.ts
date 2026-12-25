import type { DataSource } from 'typeorm';
import { ImportDemandService } from '../../../inventory/services/import-demand.service';
import { StoreStockReportService } from '../../../store/services/store-stock-report.service';
import type { AnalystColumn, AnalystTable, Row, Slots, ToolResult } from '../analyst.types';
import { day, divisionName, num, plural, qty, round2, sideBySide, sumBy, table, unitTotals } from '../analyst-format';
import { likeWords } from '../analyst-sql';
import { departmentsOf, emptyResult, periodOf, scopeText, tool } from './tool-kit';

const VIEW = 'inventory.view';
const typeName = (type: unknown) => String(type ?? '').toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** "finished goods" and "raw material" describe a kind of stock, not an item name. */
export function stockKind(slots: Slots): { type: string | null; item?: string } {
  const item = slots.item?.trim();
  const kinds: Array<[RegExp, string]> = [
    [/^(?:finished?[\s_-]*goods?|fg|fgr)$/i, 'FINISHED_GOOD'], [/^(?:raw[\s_-]*materials?|rm)$/i, 'RAW_MATERIAL'],
    [/^(?:wip|work[\s_-]*in[\s_-]*progress|semi[\s_-]*finished)$/i, 'WORK_IN_PROGRESS'], [/^(?:consumables?|spare\s*parts?|spares)$/i, 'CONSUMABLE'],
  ];
  const hit = item ? kinds.find(([re]) => re.test(item)) : undefined;
  return hit ? { type: hit[1] } : { type: null, item };
}

const stockLevels = tool({
  name: 'stock_levels',
  permissions: [VIEW],
  description: 'Live stock on hand and available, by item and warehouse. item may be an item name/code, or "finished goods", "raw material", "wip", "consumables". '
    + 'Without an item it returns the position of every warehouse.',
  async run(ctx) {
    const { slots } = ctx;
    const divisions = await ctx.divisions(VIEW);
    const kind = stockKind(slots);
    const scope = scopeText(slots);
    const rows = await ctx.query(`
      SELECT i.item_code, i.name AS item, i.item_type, w.name AS warehouse, dv.division_code AS division, u.code AS unit,
             SUM(b.on_hand)::float8 AS on_hand, SUM(COALESCE(b.available, b.on_hand - COALESCE(b.reserved, 0)))::float8 AS available,
             SUM(b.on_hand * COALESCE(NULLIF(b.average_cost, 0), b.unit_cost, 0))::float8 AS value,
             BOOL_OR(b.on_hand > 0 AND COALESCE(NULLIF(b.average_cost, 0), b.unit_cost, 0) = 0) AS unpriced
        FROM public.inventory_balances b
        JOIN public.warehouses w ON w.id = b.warehouse_id
        LEFT JOIN public.divisions dv ON dv.id = w.division_id
        JOIN public.items i ON i.id = b.item_id
        LEFT JOIN public.uoms u ON u.id = COALESCE(b.uom_id, i.base_uom_id)
       WHERE b.company_id = $1 AND b.is_active AND b.status = 'ACTIVE' AND ($2::uuid[] IS NULL OR w.division_id = ANY($2::uuid[]))
         AND ($3::text IS NULL OR i.item_type = $3)
         AND ($4::text[] IS NULL OR LOWER(CONCAT_WS(' ', i.item_code, i.name)) LIKE ALL($4::text[]))
         AND ($5::text[] IS NULL OR LOWER(CONCAT_WS(' ', w.warehouse_code, w.name)) LIKE ALL($5::text[]))
       GROUP BY 1, 2, 3, 4, 5, 6 HAVING SUM(b.on_hand) <> 0 OR SUM(COALESCE(b.available, 0)) <> 0`,
      [ctx.companyId, divisions, kind.type, likeWords(kind.item), likeWords(slots.warehouse)]);
    if (!rows.length) {
      return emptyResult('Stock', scope, 'Now', `No stock is held for **${kind.item || slots.warehouse || typeName(kind.type) || 'this selection'}** in your divisions.`, ['Stock by warehouse', 'Items below reorder level']);
    }
    const low = slots.sort === 'lowest';
    rows.sort((a, b) => (low ? num(a.available) - num(b.available) : num(b.on_hand) - num(a.on_hand)));
    const negative = rows.filter((r) => num(r.on_hand) < 0 || num(r.available) < 0);
    const showValue = ctx.financials && (slots.metric === 'value' || slots.metric === 'cost');
    const onHand = sumBy(rows, (r) => r.unit ?? '—', (r) => num(r.on_hand));
    const overview = !kind.item && !kind.type && !slots.warehouse;
    const items = new Set(rows.map((r) => r.item_code)).size;
    const notes = [
      ...(negative.length ? [`${plural(negative.length, 'balance')} below zero: ${negative.slice(0, 3).map((r) => `${r.item_code} in ${r.warehouse}`).join(', ')}${negative.length > 3 ? ' and more' : ''}. Reserved or issued more than was received.`] : []),
      ...(showValue && rows.some((r) => r.unpriced) ? ['Some balances have no cost, so the value is understated.'] : []),
    ];

    if (overview) {
      const groups = new Map<string, any>();
      for (const r of rows) {
        const key = `${r.warehouse}|${r.unit}`;
        const g = groups.get(key) ?? { warehouse: r.warehouse, division: divisionName(r.division), unit: r.unit, items: new Set<string>(), onHand: 0, available: 0, value: 0 };
        g.items.add(r.item_code);
        g.onHand += num(r.on_hand);
        g.available += num(r.available);
        g.value += num(r.value);
        groups.set(key, g);
      }
      const list = [...groups.values()].sort((a, b) => a.division.localeCompare(b.division) || a.warehouse.localeCompare(b.warehouse));
      return {
        title: 'Stock by warehouse', scope, period: 'Now',
        summary: `**${plural(items, 'item')} in stock** across ${plural(new Set(rows.map((r) => r.warehouse)).size, 'warehouse')}. Name an item or a warehouse for its detail.`,
        kpis: [{ label: 'Items in stock', value: qty(items) }, ...(showValue ? [{ label: 'Stock value', value: qty(rows.reduce((s, r) => s + num(r.value), 0), 'PKR') }] : []),
          { label: 'Balances below zero', value: String(negative.length), tone: negative.length ? 'bad' as const : 'good' as const }],
        tables: [table({
          title: 'Stock by warehouse',
          columns: [{ key: 'warehouse', label: 'Warehouse' }, { key: 'division', label: 'Division' }, { key: 'items', label: 'Items', kind: 'number' },
            { key: 'onHand', label: 'On hand', kind: 'number' }, { key: 'available', label: 'Available', kind: 'number' }, { key: 'unit', label: 'Unit' },
            ...(showValue ? [{ key: 'value', label: 'Value PKR', kind: 'number' } as AnalystColumn] : [])],
          rows: list.map((g) => ({ ...g, items: g.items.size, onHand: round2(g.onHand), available: round2(g.available), value: round2(g.value) })),
        })],
        notes, followUps: ['Finished goods stock', 'Items below reorder level', 'Dead stock over 90 days'],
      };
    }

    const data: Row[] = rows.map((r) => ({
      item: r.item, code: r.item_code, warehouse: r.warehouse, onHand: round2(r.on_hand), available: round2(r.available), unit: r.unit, value: r.unpriced ? null : round2(r.value),
    }));
    const what = items === 1 ? rows[0].item : kind.item ? `“${kind.item}”` : kind.type === 'FINISHED_GOOD' ? 'Finished goods' : kind.type ? typeName(kind.type) : slots.warehouse;
    return {
      title: 'Stock', scope, period: 'Now',
      summary: items === 1
        ? `**${rows[0].item}** (${rows[0].item_code}) has **${sideBySide(onHand)} on hand** and ${sideBySide(sumBy(rows, (r) => r.unit ?? '—', (r) => num(r.available)))} available, in ${plural(new Set(rows.map((r) => r.warehouse)).size, 'warehouse')}.`
        : `**${what}: ${plural(items, 'item')} in stock**, ${sideBySide(onHand)} on hand.`,
      kpis: onHand.slice(0, 3).map((t) => ({ label: 'On hand', value: qty(t.total, t.unit), hint: t.unit === 'PCS' ? qty(t.total / 144, 'GRS') : undefined })),
      tables: [table({
        title: 'Stock by item and warehouse',
        columns: [{ key: 'item', label: 'Item' }, { key: 'code', label: 'Code' }, { key: 'warehouse', label: 'Warehouse' },
          { key: 'onHand', label: 'On hand', kind: 'number' }, { key: 'available', label: 'Available', kind: 'number' }, { key: 'unit', label: 'Unit' },
          ...(showValue ? [{ key: 'value', label: 'Value PKR', kind: 'number' } as AnalystColumn] : [])],
        rows: data, totals: rows.length > 1 ? unitTotals(data, 'item', 'unit', ['onHand', 'available', ...(showValue ? ['value'] : [])]) : undefined,
      }, slots.limit)],
      notes, followUps: [items === 1 ? 'Show its recent movements' : 'Items below reorder level', items === 1 ? 'Which customers have pending orders for it?' : 'Dead stock over 90 days'],
    };
  },
});

const lowStock = tool({
  name: 'low_stock',
  permissions: [VIEW],
  description: 'Items at or below their reorder or minimum level, and items with stock below zero.',
  async run(ctx) {
    const divisions = await ctx.divisions(VIEW);
    const scope = scopeText(ctx.slots);
    const rows = await ctx.query(`
      WITH levels AS (
        SELECT i.id, i.item_code, i.name, i.base_uom_id, i.division_id,
               GREATEST(COALESCE(i.reorder_level, 0), COALESCE(i.minimum_stock_level, 0),
                 COALESCE((SELECT SUM(GREATEST(COALESCE(p.reorder_level, 0), COALESCE(p.minimum_stock, 0)))
                             FROM public.inventory_policies p WHERE p.item_id = i.id AND p.company_id = $1 AND p.is_active AND p.status = 'ACTIVE'), 0)) AS level
          FROM public.items i WHERE i.company_id = $1 AND i.is_active AND i.status = 'ACTIVE'
      ), stock AS (
        SELECT b.item_id, b.uom_id, SUM(COALESCE(b.available, b.on_hand - COALESCE(b.reserved, 0))) AS available
          FROM public.inventory_balances b JOIN public.warehouses w ON w.id = b.warehouse_id
         WHERE b.company_id = $1 AND b.is_active AND b.status = 'ACTIVE' AND ($2::uuid[] IS NULL OR w.division_id = ANY($2::uuid[]))
         GROUP BY 1, 2
      )
      SELECT l.item_code, l.name AS item, u.code AS unit, COALESCE(s.available, 0)::float8 AS available, l.level::float8 AS level, dv.division_code AS division
        FROM levels l
        LEFT JOIN stock s ON s.item_id = l.id AND s.uom_id = l.base_uom_id
        LEFT JOIN public.uoms u ON u.id = l.base_uom_id LEFT JOIN public.divisions dv ON dv.id = l.division_id
       WHERE ((l.level > 0 AND COALESCE(s.available, 0) <= l.level) OR COALESCE(s.available, 0) < 0)
         AND ($2::uuid[] IS NULL OR l.division_id = ANY($2::uuid[]) OR s.item_id IS NOT NULL)
         AND ($3::text[] IS NULL OR LOWER(CONCAT_WS(' ', l.item_code, l.name)) LIKE ALL($3::text[]))
       ORDER BY COALESCE(s.available, 0) / NULLIF(l.level, 0) NULLS FIRST, l.item_code`,
      [ctx.companyId, divisions, likeWords(ctx.slots.item)]);
    if (!rows.length) return emptyResult('Low stock', scope, 'Now', 'No item is at or below its reorder level.', ['PE Liner reorder status', 'Stock by warehouse']);
    const out = rows.filter((r) => num(r.available) <= 0).length;
    return {
      title: 'Low stock', scope, period: 'Now',
      summary: `**${plural(rows.length, 'item needs', 'items need')} attention**: ${out} with nothing available and ${rows.length - out} at or below the reorder level.`,
      kpis: [{ label: 'Below reorder level', value: String(rows.length), tone: 'warn' }, { label: 'Nothing available', value: String(out), tone: out ? 'bad' : 'good' }],
      tables: [table({
        title: 'Items to reorder',
        columns: [{ key: 'item', label: 'Item' }, { key: 'code', label: 'Code' }, { key: 'division', label: 'Division' }, { key: 'available', label: 'Available', kind: 'number' },
          { key: 'level', label: 'Reorder level', kind: 'number' }, { key: 'short', label: 'Short by', kind: 'number' }, { key: 'unit', label: 'Unit' }],
        rows: rows.map((r) => ({ item: r.item, code: r.item_code, division: divisionName(r.division), available: round2(r.available), level: num(r.level) > 0 ? round2(r.level) : null, short: round2(Math.max(0, num(r.level) - num(r.available))), unit: r.unit })),
      }, ctx.slots.limit)],
      notes: ['Only items with a reorder or minimum level set in the ERP are checked, plus any item below zero.'],
      followUps: ['PE Liner reorder status', 'Open purchase orders', 'Pending purchase requisitions'],
    };
  },
});

const deadStock = tool({
  name: 'dead_stock',
  permissions: [VIEW],
  description: 'Aging of idle stock: slow (31-60 days), stagnant (61-90) and dead (over 90 days without use).',
  async run(ctx) {
    const divisions = await ctx.divisions(VIEW);
    const { slots } = ctx;
    const report = new StoreStockReportService({ query: ctx.query } as unknown as DataSource);
    const { rows: all } = await report.getAging(ctx.companyId, {}, ctx.financials, divisions ?? 'ALL');
    const words = (slots.item ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const place = (slots.warehouse ?? '').toLowerCase();
    const rows = (all as any[]).filter((r) => words.every((w) => `${r.itemCode} ${r.itemName}`.toLowerCase().includes(w)) && String(r.location).toLowerCase().includes(place));
    const count = (bucket: string) => rows.filter((r) => r.bucket === bucket);
    const dead = count('DEAD');
    const listed = dead.length ? dead : rows.filter((r) => r.bucket === 'STAGNANT' || r.bucket === 'SLOW');
    const scope = scopeText(slots);
    if (!listed.length) return emptyResult('Dead stock', scope, 'Now', 'No stock has been idle for more than 30 days.', ['Items below reorder level', 'Stock by warehouse']);
    const value = (list: any[]) => list.reduce((s, r) => s + num(r.value), 0);
    if (ctx.financials) listed.sort((a, b) => num(b.value) - num(a.value));
    return {
      title: dead.length ? 'Dead stock' : 'Slow stock', scope, period: 'Now',
      summary: dead.length
        ? `**${plural(dead.length, 'balance has', 'balances have')} not been used for over 90 days**${ctx.financials ? `, worth ${qty(value(dead), 'PKR')} at recorded cost` : ''}. ${dead[0].itemName} is ${ctx.financials ? 'the most valuable' : 'the longest idle'}, idle for ${plural(num(dead[0].daysIdle), 'day')}.`
        : `**No stock is dead yet.** ${plural(listed.length, 'balance has', 'balances have')} been idle for 31 to 90 days.`,
      kpis: [
        { label: 'Dead, over 90 days', value: String(dead.length), hint: ctx.financials ? qty(value(dead), 'PKR') : undefined, tone: dead.length ? 'bad' : 'good' },
        { label: 'Stagnant, 61 to 90', value: String(count('STAGNANT').length), tone: 'warn' }, { label: 'Slow, 31 to 60', value: String(count('SLOW').length) },
      ],
      tables: [table({
        title: dead.length ? 'Idle for over 90 days' : 'Idle for 31 to 90 days',
        columns: [{ key: 'item', label: 'Item' }, { key: 'code', label: 'Code' }, { key: 'location', label: 'Store' }, { key: 'quantity', label: 'Quantity', kind: 'number' }, { key: 'unit', label: 'Unit' },
          { key: 'days', label: 'Days idle', kind: 'number' }, { key: 'last', label: 'Last used', kind: 'date' }, ...(ctx.financials ? [{ key: 'value', label: 'Value PKR', kind: 'number' } as AnalystColumn] : [])],
        rows: listed.map((r) => ({ item: r.itemName, code: r.itemCode, location: r.location, quantity: round2(r.quantity), unit: r.unit, days: r.daysIdle, last: r.lastIssue ? day(r.lastIssue) : 'Never issued', value: r.value })),
      }, slots.limit)],
      notes: listed.some((r) => r.value == null) && ctx.financials ? ['Items without a recorded cost are listed but not valued.'] : [],
      followUps: ['Items below reorder level', 'Stock by warehouse', 'Recent stock movements'],
    };
  },
});

const importReorder = tool({
  name: 'import_reorder',
  permissions: [VIEW],
  description: 'Imported PE Liner and Nipple planning: stock, monthly use, months of cover, open import orders with ETA, and quantity to order now against lead time. '
    + 'Set item to "PE Liner" or "Nipple" for one of them.',
  async run(ctx) {
    const divisions = await ctx.divisions(VIEW);
    const asked = (ctx.slots.item ?? '').toLowerCase();
    const wantsNipple = /nipple/.test(asked);
    const wantsLiner = /liner/.test(asked);
    const both = !wantsNipple && !wantsLiner;
    const tables: AnalystTable[] = [];
    const lines: string[] = [];
    const notes: string[] = [];
    const kpis: ToolResult['kpis'] = [];
    const ships: Row[] = [];

    if (wantsLiner || both) {
      const liners = await new ImportDemandService({ query: ctx.query } as unknown as DataSource).peLiner(ctx.companyId, divisions ?? undefined);
      if (liners.length) {
        const due = liners.filter((l) => l.alert === 'Order Today');
        const order = due.filter((l) => num(l.reorder) > 0);
        const waiting = due.filter((l) => !(num(l.reorder) > 0));
        lines.push(order.length
          ? `**PE Liner: ${order.length} of ${liners.length} sizes need an order today.** ${order.map((l) => `${size(l.name)} ${qty(l.reorder, l.baseUom)}`).join(', ')}.`
          : `**PE Liner: no new order is needed today.** Stock and open orders cover the ${liners[0].leadMonths}-month lead time.`);
        // Enough is on order, but the stock itself will not last until a new order could arrive.
        if (waiting.length) lines.push(`Follow up the open orders for ${waiting.map((l) => `**${size(l.name)}** (${qty(l.available, l.baseUom)} in stock, ${qty(l.totalIncoming, l.baseUom)} on order)`).join(', ')}.`);
        const review = liners.filter((l) => l.alert !== 'Order Today' && l.alert !== 'Healthy');
        if (review.length) notes.push(`${review.map((l) => size(l.name)).join(', ')}: ${review.map((l) => l.alert).filter((a, i, list) => list.indexOf(a) === i).join(', ').toLowerCase()}.`);
        kpis.push({ label: 'PE Liner to order', value: order.length ? sideBySide(sumBy(order, (l) => l.baseUom, (l) => num(l.reorder))) : 'None', hint: waiting.length ? `${plural(waiting.length, 'size')} short until an order arrives` : `${order.length} of ${liners.length} sizes`, tone: order.length ? 'bad' : waiting.length ? 'warn' : 'good' });
        tables.push(table({
          title: 'PE Liner position',
          columns: [{ key: 'item', label: 'Liner' }, { key: 'available', label: 'Available', kind: 'number' }, { key: 'monthly', label: 'Monthly use', kind: 'number' }, { key: 'cover', label: 'Months cover', kind: 'number' },
            { key: 'incoming', label: 'On order', kind: 'number' }, { key: 'reorder', label: 'Order now', kind: 'number' }, { key: 'unit', label: 'Unit' }, { key: 'alert', label: 'Status' }],
          rows: liners.map((l) => ({ item: l.name, available: round2(l.available), monthly: l.monthly == null ? null : round2(l.monthly), cover: l.monthsCover == null ? null : round2(l.monthsCover), incoming: round2(l.totalIncoming), reorder: l.reorder == null ? null : round2(l.reorder), unit: l.baseUom, alert: l.alert === 'Order Today' && !(num(l.reorder) > 0) ? 'Follow up order' : l.alert })),
        }));
        for (const l of liners) for (const p of l.incoming) ships.push(shipRow(l.name, p.poCode, p.supplierName, p.pendingOrdered, p.orderedUnit, p.eta, p.stage, ctx.today));
      }
    }

    if (wantsNipple || both) {
      const nipples = await ctx.query(`
        SELECT i.id, i.item_code, i.name, i.manual_monthly_usage_grs::float8 AS monthly, COALESCE(NULLIF(i.import_lead_time_months, 0), 4)::float8 AS lead,
               COALESCE(i.safety_buffer_months, 1)::float8 AS buffer,
               COALESCE((SELECT SUM(COALESCE(b.available, b.on_hand - COALESCE(b.reserved, 0)) / CASE WHEN UPPER(u.code) = 'PCS' THEN 144 ELSE 1 END)
                           FROM public.inventory_balances b JOIN public.uoms u ON u.id = b.uom_id JOIN public.warehouses w ON w.id = b.warehouse_id
                          WHERE b.item_id = i.id AND b.company_id = $1 AND b.is_active AND b.status = 'ACTIVE' AND UPPER(u.code) IN ('PCS', 'GRS')
                            AND ($2::uuid[] IS NULL OR w.division_id = ANY($2::uuid[]))), 0)::float8 AS available
          FROM public.items i
         WHERE i.company_id = $1 AND i.is_active AND i.item_code LIKE 'FG-NP-%' AND ($2::uuid[] IS NULL OR i.division_id = ANY($2::uuid[])) ORDER BY i.item_code`,
        [ctx.companyId, divisions]);
      const orders = nipples.length ? await ctx.query(`
        SELECT l.item_id, po.po_code, s.name AS supplier, COALESCE(po.eta_date, po.expected_delivery_date)::text AS eta, po.import_stage AS stage,
               SUM((l.quantity - COALESCE(l.received_quantity, 0)) / CASE WHEN UPPER(u.code) = 'PCS' THEN 144 ELSE 1 END)::float8 AS pending
          FROM public.purchase_order_lines l JOIN public.purchase_orders po ON po.id = l.po_id JOIN public.uoms u ON u.id = l.uom_id
          LEFT JOIN public.suppliers s ON s.id = po.supplier_id
         WHERE po.company_id = $1 AND l.item_id = ANY($2::uuid[]) AND po.is_active AND l.is_active AND po.status IN ('APPROVED', 'PARTIALLY_RECEIVED')
           AND l.quantity > COALESCE(l.received_quantity, 0) AND UPPER(u.code) IN ('PCS', 'GRS')
         GROUP BY 1, 2, 3, 4, 5 ORDER BY 4`, [ctx.companyId, nipples.map((n) => n.id)]) : [];
      if (nipples.length) {
        const plan = nipples.map((n) => {
          const incoming = orders.filter((o) => o.item_id === n.id).reduce((s, o) => s + num(o.pending), 0);
          const supply = num(n.available) + incoming;
          const need = num(n.monthly) * (num(n.lead) + num(n.buffer));
          return { ...n, incoming, supply, cover: n.monthly > 0 ? supply / n.monthly : null, reorder: n.monthly > 0 ? Math.max(0, need - supply) : null };
        });
        const due = plan.filter((p) => num(p.reorder) > 0);
        lines.push(due.length
          ? `**Nipple: ${due.length} of ${plan.length} types are short** of lead time plus safety stock. ${due.map((p) => `${p.name} ${qty(p.reorder, 'GRS')}`).join(', ')}.`
          : `**Nipple: all ${plan.length} types are covered** for lead time plus safety stock.`);
        kpis.push({ label: 'Nipple to order', value: qty(due.reduce((s, p) => s + num(p.reorder), 0), 'GRS'), hint: `${due.length} of ${plan.length} types`, tone: due.length ? 'bad' : 'good' });
        tables.push(table({
          title: 'Nipple position',
          columns: [{ key: 'item', label: 'Nipple' }, { key: 'available', label: 'Available', kind: 'number' }, { key: 'monthly', label: 'Monthly use', kind: 'number' }, { key: 'incoming', label: 'On order', kind: 'number' },
            { key: 'cover', label: 'Months cover', kind: 'number' }, { key: 'reorder', label: 'Order now', kind: 'number' }, { key: 'unit', label: 'Unit' }],
          rows: plan.map((p) => ({ item: p.name, available: round2(p.available), monthly: p.monthly == null ? null : round2(p.monthly), incoming: round2(p.incoming), cover: p.cover == null ? null : round2(p.cover), reorder: p.reorder == null ? null : Math.round(p.reorder), unit: 'GRS' })),
        }));
        for (const o of orders) ships.push(shipRow(nipples.find((n) => n.id === o.item_id)!.name, o.po_code, o.supplier, o.pending, 'GRS', o.eta, o.stage, ctx.today));
        notes.push('Nipple cover compares stock and open orders with the planned monthly use. Nipples still needed to pack open SOCs are not taken off.');
      }
    }
    const scope = wantsLiner ? 'PE Liner' : wantsNipple ? 'Nipple' : 'PE Liner and Nipple';
    if (!tables.length) return emptyResult('Import planning', scope, 'Now', `No ${scope} items are set up in your divisions.`);
    if (ships.length) {
      const late = ships.filter((s) => String(s.status).startsWith('Late')).length;
      kpis.push({ label: 'Import orders open', value: String(new Set(ships.map((s) => s.po)).size), hint: late ? `${plural(late, 'line')} past ETA` : 'None past ETA', tone: late ? 'warn' : undefined });
      ships.sort((a, b) => String(a.sort).localeCompare(String(b.sort)));
      tables.push(table({
        title: 'Open import orders',
        columns: [{ key: 'po', label: 'PO' }, { key: 'item', label: 'Item' }, { key: 'supplier', label: 'Supplier' }, { key: 'pending', label: 'Pending', kind: 'number' }, { key: 'unit', label: 'Unit' }, { key: 'eta', label: 'ETA', kind: 'date' }, { key: 'status', label: 'Status' }],
        rows: ships.map(({ sort: _sort, ...row }) => row),
      }));
    } else lines.push('There are no open import orders for these items.');
    return { title: 'Import reorder planning', scope, period: 'Now', summary: lines.join('\n'), kpis, tables, notes, followUps: ['Overdue purchase orders', wantsLiner ? 'Nipple reorder status' : 'PE Liner reorder status', 'Items below reorder level'] };
  },
});

const size = (name: string): string => name.match(/\d+(?:\.\d+)?\s*mm/i)?.[0] ?? name;
function shipRow(item: string, po: string, supplier: string | null, pending: unknown, unit: string, eta: string | null, stage: string | null, today: string): Row {
  const status = !eta ? 'No ETA' : eta < today ? 'Late' : 'On the way';
  return { sort: eta ?? '9999', po, item, supplier, pending: round2(pending), unit, eta: day(eta), status: stage ? `${status}, ${stage.toLowerCase().replace(/_/g, ' ')}` : status };
}

const MOVEMENTS: Record<string, string> = {
  PRODUCTION_CONSUMPTION: 'Used in production', PRODUCTION_RECEIPT: 'Produced', PRODUCTION_REVERSAL: 'Production corrected', PRODUCTION_SCRAP: 'Production scrap',
  SALES_DELIVERY: 'Dispatched', RECEIPT: 'Received', GOODS_RECEIPT: 'Received', MATERIAL_ISSUE: 'Store issue', ADJUSTMENT_IN: 'Adjusted up', ADJUSTMENT_OUT: 'Adjusted down', OPENING: 'Opening stock',
  TRANSFER_IN: 'Transferred in', TRANSFER_OUT: 'Transferred out', SALES_RETURN: 'Sales return', RETURN_OUT: 'Returned out', RETURN_IN: 'Returned in', HOLDING_RETURN: 'Returned from holding',
};

const stockMovements = tool({
  name: 'stock_movements',
  permissions: [VIEW],
  description: 'Recent stock ledger movements (received, produced, used, issued, dispatched, adjusted) for an item, warehouse or dates.',
  async run(ctx) {
    const divisions = await ctx.divisions(VIEW);
    const period = periodOf(ctx, ctx.slots.item ? 'all' : 'month');
    const scope = scopeText(ctx.slots);
    const params = [ctx.companyId, period.from, period.to, divisions, likeWords(ctx.slots.item), likeWords(ctx.slots.warehouse)];
    const from = `
      FROM public.stock_ledger sl
      JOIN public.items i ON i.id = sl.item_id JOIN public.warehouses w ON w.id = sl.warehouse_id LEFT JOIN public.uoms u ON u.id = sl.uom_id
     WHERE sl.company_id = $1 AND (sl.transaction_date AT TIME ZONE 'Asia/Karachi')::date BETWEEN $2::date AND $3::date
       AND ($4::uuid[] IS NULL OR COALESCE(w.division_id, sl.division_id) = ANY($4::uuid[]))
       AND ($5::text[] IS NULL OR LOWER(CONCAT_WS(' ', i.item_code, i.name)) LIKE ALL($5::text[]))
       AND ($6::text[] IS NULL OR LOWER(CONCAT_WS(' ', w.warehouse_code, w.name)) LIKE ALL($6::text[]))`;
    const totals = await ctx.query(`SELECT sl.transaction_type AS type, sl.direction, u.code AS unit, COUNT(*)::int AS count, SUM(sl.quantity)::float8 AS quantity ${from} GROUP BY 1, 2, 3 ORDER BY 4 DESC`, params);
    if (!totals.length) return emptyResult('Stock movements', scope, period.label, `No stock moved for **${scope}** in this period.`, ['Stock by warehouse']);
    const recent = await ctx.query(`
      SELECT (sl.transaction_date AT TIME ZONE 'Asia/Karachi')::date::text AS date, i.name AS item, i.item_code, w.name AS warehouse,
             sl.transaction_type AS type, sl.direction, sl.quantity::float8 AS quantity, u.code AS unit, sl.reference_number AS reference
      ${from} ORDER BY sl.transaction_date DESC, sl.created_at DESC LIMIT 500`, params);
    const name = (type: string) => MOVEMENTS[type] ?? typeName(type);
    const side = (direction: string) => sideBySide(sumBy(totals.filter((t) => t.direction === direction && t.type !== 'PRODUCTION_SCRAP'), (t) => t.unit ?? '—', (t) => num(t.quantity)));
    return {
      title: 'Stock movements', scope, period: period.label,
      summary: ctx.slots.item
        ? `**In: ${side('IN')}. Out: ${side('OUT')}.** The last movement was ${name(recent[0].type).toLowerCase()} on ${day(recent[0].date)}.`
        : `**${plural(totals.reduce((s, t) => s + t.count, 0), 'movement')} recorded.** The most common was ${name(totals[0].type).toLowerCase()}.`,
      kpis: [],
      tables: [
        table({
          title: 'Movements by type',
          columns: [{ key: 'type', label: 'Movement' }, { key: 'count', label: 'Entries', kind: 'number' }, { key: 'in', label: 'In', kind: 'number' }, { key: 'out', label: 'Out', kind: 'number' }, { key: 'unit', label: 'Unit' }],
          rows: totals.map((t) => ({ type: name(t.type), count: t.count, in: t.direction === 'IN' ? round2(t.quantity) : null, out: t.direction === 'OUT' ? round2(t.quantity) : null, unit: t.unit })),
        }),
        table({
          title: 'Latest movements',
          columns: [{ key: 'date', label: 'Date', kind: 'date' }, { key: 'item', label: 'Item' }, { key: 'warehouse', label: 'Warehouse' }, { key: 'type', label: 'Movement' }, { key: 'quantity', label: 'Quantity', kind: 'number' }, { key: 'unit', label: 'Unit' }, { key: 'reference', label: 'Reference' }],
          rows: recent.map((r) => ({ date: day(r.date), item: r.item, warehouse: r.warehouse, type: name(r.type), quantity: round2(r.direction === 'OUT' ? -r.quantity : r.quantity), unit: r.unit, reference: r.reference })),
        }, ctx.slots.limit),
      ],
      notes: [], followUps: ['Stock by warehouse', 'Dead stock over 90 days', 'Recent store issues'],
    };
  },
});

const storeIssues = tool({
  name: 'store_issues',
  permissions: ['store.issue.view'],
  description: 'Posted store issues (SIN) and chemical or material usage, by item and receiving department. item may be "chemical".',
  async run(ctx) {
    const divisions = await ctx.divisions('store.issue.view');
    const { slots } = ctx;
    const period = periodOf(ctx);
    const chemical = /^chemicals?$/i.test(slots.item ?? '');
    const departments = await departmentsOf(ctx);
    const scope = scopeText(slots, departments);
    const rows = await ctx.query(`
      SELECT m.issue_date::text AS date, m.issue_number, dep.name AS department, st.store_name AS store, i.name AS item, i.item_code, u.code AS unit, l.quantity::float8 AS quantity
        FROM public.material_issues m
        JOIN public.material_issue_lines l ON l.issue_id = m.id
        JOIN public.items i ON i.id = l.item_id
        LEFT JOIN public.uoms u ON u.id = COALESCE(l.uom_id, i.base_uom_id)
        LEFT JOIN public.stores st ON st.id = m.store_id
        LEFT JOIN public.departments dep ON dep.id = COALESCE(m.issued_to_department_id, m.department_id)
        LEFT JOIN public.item_categories cat ON cat.id = i.category_id
       WHERE m.company_id = $1 AND m.deleted_at IS NULL AND UPPER(m.status) = 'POSTED' AND m.issue_date BETWEEN $2::date AND $3::date
         AND ($4::uuid[] IS NULL OR m.division_id = ANY($4::uuid[]))
         AND ($5::text[] IS NULL OR LOWER(CONCAT_WS(' ', i.item_code, i.name)) LIKE ALL($5::text[]))
         AND (NOT $6::boolean OR CONCAT_WS(' ', cat.name, cat.category_code, i.name, i.item_type) ILIKE '%chem%')
         AND ($7::uuid[] IS NULL OR dep.id = ANY($7::uuid[]))
       ORDER BY m.issue_date DESC, m.issue_number DESC, l.line_number`,
      [ctx.companyId, period.from, period.to, divisions, chemical ? null : likeWords(slots.item), chemical, departments?.map((d) => d.id) ?? null]);
    if (!rows.length) return emptyResult('Store issues', scope, period.label, `No posted store issue matches **${scope}** (${period.label}).`, ['Store issues last month', 'Stock by warehouse']);
    const items = new Map<string, any>();
    for (const r of rows) {
      const key = `${r.item_code}|${r.unit}`;
      const g = items.get(key) ?? { item: r.item, code: r.item_code, unit: r.unit, quantity: 0, slips: new Set<string>(), departments: new Set<string>() };
      g.quantity += num(r.quantity);
      g.slips.add(r.issue_number);
      if (r.department) g.departments.add(r.department);
      items.set(key, g);
    }
    const list = [...items.values()].sort((a, b) => b.slips.size - a.slips.size || b.quantity - a.quantity);
    const slips = new Set(rows.map((r) => r.issue_number)).size;
    return {
      title: chemical ? 'Chemical issues' : 'Store issues', scope, period: period.label,
      summary: `**${plural(slips, 'store issue')}** covered ${plural(list.length, 'item')}. The latest is ${rows[0].issue_number} on ${day(rows[0].date)}${rows[0].department ? ` to ${rows[0].department}` : ''}.`,
      kpis: [{ label: 'Issue slips', value: String(slips) }, { label: 'Items issued', value: String(list.length) }],
      tables: [
        table({
          title: 'Issued by item',
          columns: [{ key: 'item', label: 'Item' }, { key: 'code', label: 'Code' }, { key: 'quantity', label: 'Issued', kind: 'number' }, { key: 'unit', label: 'Unit' }, { key: 'slips', label: 'Slips', kind: 'number' }, { key: 'to', label: 'Issued to' }],
          rows: list.map((g) => ({ item: g.item, code: g.code, quantity: round2(g.quantity), unit: g.unit, slips: g.slips.size, to: [...g.departments].join(', ') || null })),
        }, slots.limit),
        table({
          title: 'Latest issues',
          columns: [{ key: 'date', label: 'Date', kind: 'date' }, { key: 'slip', label: 'SIN' }, { key: 'to', label: 'Issued to' }, { key: 'item', label: 'Item' }, { key: 'quantity', label: 'Quantity', kind: 'number' }, { key: 'unit', label: 'Unit' }],
          rows: rows.map((r) => ({ date: day(r.date), slip: r.issue_number, to: r.department, item: r.item, quantity: round2(r.quantity), unit: r.unit })),
        }),
      ],
      notes: period.explicit ? [] : ['No dates were given, so this covers the current month to date.'],
      followUps: ['Chemical usage this month', 'Items below reorder level', 'Recent stock movements'],
    };
  },
});

export const inventoryTools = [stockLevels, lowStock, deadStock, importReorder, stockMovements, storeIssues];
