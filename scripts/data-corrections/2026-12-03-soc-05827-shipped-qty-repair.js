/**
 * Data correction 2026-12-03: SOC-2026-05827 shipped quantities (audit C2).
 *
 * The old Delivery Note confirm incremented sales_order_items.shipped_quantity
 * outside its transaction, and SOC-2026-05827 ended up with every line at 2x
 * its true dispatched quantity. This script re-derives each line from the
 * dispatched delivery note lines (CONFIRMED / DELIVERED / SHIPPED / DISPATCHED),
 * using the same rules as soc-fulfilment.util.ts (SOC numbers normalised,
 * untagged lines belong to the header SOC, line-order allocation).
 *
 * Scope is ONLY SOC-2026-05827. SOC-2026-05831 is deliberately left untouched.
 *
 * Dry run (default) prints current vs derived values.
 * --apply runs ONE transaction: updates the lines, writes a DATA_CORRECTION
 * row to activity_logs, re-reads and verifies, otherwise rolls back.
 *
 * Usage (from backend/):
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-03-soc-05827-shipped-qty-repair.js           # dry run
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-03-soc-05827-shipped-qty-repair.js --apply   # commit
 */
require('dotenv').config({ path: require('path').join(process.cwd(), '.env') });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const SOC = 'SOC-2026-05827';
const DISPATCHED = ['CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED'];

const normalizeSoc = (s) => String(s ?? '').toUpperCase().replace(/\s+/g, '').replace(/-0+(\d)/g, '-$1');
const lineTag = (d) => {
  const m = String(d ?? '').match(/\[SOC:\s*([^\]]+)\]/i) || String(d ?? '').match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+)/i);
  return m ? m[1].trim() : '';
};

async function main() {
  const c = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
    ssl: { rejectUnauthorized: false, servername: process.env.DB_SSL_SERVERNAME },
  });
  await c.connect();
  const q = async (sql, params = []) => (await c.query(sql, params)).rows;
  console.log(`Mode: ${APPLY ? 'APPLY' : 'DRY RUN'}   Scope: ${SOC} only`);

  await c.query('BEGIN');
  try {
    const [order] = await q(
      `SELECT id, company_id, order_number, status FROM erp_sales.sales_orders
        WHERE order_number = $1 AND deleted_at IS NULL FOR UPDATE`,
      [SOC],
    );
    if (!order) throw new Error(`${SOC} not found`);
    const key = normalizeSoc(order.order_number);
    const suffix = (order.order_number.match(/0*(\d+)$/) || [])[1];

    const dnLines = await q(
      `SELECT l.item_id, l.quantity::float AS qty, l.description, d.sales_order_id, d.delivery_number, d.status
         FROM erp_sales.sales_delivery_lines l
         JOIN erp_sales.sales_deliveries d ON d.id = l.delivery_id
        WHERE d.company_id = $1 AND d.deleted_at IS NULL
          AND UPPER(COALESCE(d.status, '')) = ANY($2::text[])
          AND (d.sales_order_id = $3 OR l.description ILIKE '%' || $4 || '%')`,
      [order.company_id, DISPATCHED, order.id, suffix],
    );
    const dispatched = new Map();
    for (const l of dnLines) {
      const tag = lineTag(l.description);
      const belongs = tag ? normalizeSoc(tag) === key : l.sales_order_id === order.id;
      if (!belongs || !l.item_id) continue;
      dispatched.set(l.item_id, (dispatched.get(l.item_id) || 0) + Number(l.qty));
    }

    const lines = await q(
      `SELECT soi.id, soi.item_id, soi.quantity::float AS quantity, soi.shipped_quantity::float AS shipped, soi.status, soi.line_number, i.item_code
         FROM erp_sales.sales_order_items soi LEFT JOIN items i ON i.id = soi.item_id
        WHERE soi.sales_order_id = $1 ORDER BY soi.line_number`,
      [order.id],
    );
    const remaining = new Map(dispatched);
    const last = new Map();
    lines.forEach((l) => last.set(l.item_id, l.id));
    const plan = lines.map((l) => {
      const avail = remaining.get(l.item_id) || 0;
      const take = last.get(l.item_id) === l.id ? avail : Math.min(avail, l.quantity);
      remaining.set(l.item_id, Math.max(0, avail - take));
      const shipped = Math.round(take * 10000) / 10000;
      const status = shipped <= 0.001 ? 'Pending' : shipped >= l.quantity - 0.001 ? 'Delivered' : 'Partial';
      return { ...l, newShipped: shipped, newStatus: status };
    });
    console.table(plan.map((p) => ({
      item: p.item_code, ordered: p.quantity, shipped_now: p.shipped, shipped_derived: p.newShipped, status_now: p.status, status_derived: p.newStatus,
    })));
    const changes = plan.filter((p) => Math.abs(p.shipped - p.newShipped) > 0.0001 || p.status !== p.newStatus);
    console.log(`Lines to change: ${changes.length}   Order status: ${order.status}`);

    if (!APPLY || changes.length === 0) {
      await c.query('ROLLBACK');
      console.log(APPLY ? 'Nothing to change.' : '\nDry run only. Re-run with --apply to commit.');
      return;
    }

    for (const p of changes) {
      await c.query(`UPDATE erp_sales.sales_order_items SET shipped_quantity = $2, status = $3 WHERE id = $1`, [p.id, p.newShipped, p.newStatus]);
    }
    await c.query(
      `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details)
       VALUES (NULL, 'system@data-correction', 'DATA_CORRECTION', 'SALES_ORDER', $1, $2, $3)`,
      [
        order.id,
        order.order_number,
        `[Status: ${order.status}] Re-derived shipped quantities from dispatched delivery notes (audit C2, 2x double count): ` +
          changes.map((p) => `${p.item_code} ${p.shipped} -> ${p.newShipped}`).join('; '),
      ],
    );
    const verify = await q(`SELECT id, shipped_quantity::float AS s FROM erp_sales.sales_order_items WHERE sales_order_id = $1`, [order.id]);
    for (const p of plan) {
      const v = verify.find((r) => r.id === p.id);
      if (!v || Math.abs(v.s - p.newShipped) > 0.0001) throw new Error(`Verification failed for ${p.item_code}`);
    }
    await c.query('COMMIT');
    console.log(`\nCommitted: ${changes.length} line(s) corrected on ${SOC}.`);
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
