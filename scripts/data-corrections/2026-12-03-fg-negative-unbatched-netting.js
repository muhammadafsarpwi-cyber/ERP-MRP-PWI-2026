/**
 * Data correction 2026-12-03: net negative unbatched finished-goods balances (audit C5).
 *
 * Older OUT postings without a batch drove an unbatched inventory_balances row
 * negative while the batched rows of the same item + warehouse stayed positive,
 * so the item/warehouse TOTAL is correct but individual rows show negatives.
 *
 * For each FINISHED_GOOD item + warehouse (+ company) whose total on_hand is
 * >= 0 and that has a negative ACTIVE row, this script:
 *   - sets each negative row to 0, and
 *   - takes the same quantity off the positive rows, oldest first (FIFO),
 * so the item/warehouse total is UNCHANGED and the stock ledger is not touched.
 * `available` is recomputed as on_hand - reserved; a group is skipped if any
 * row would end with on_hand < reserved.
 *
 * Out of scope (listed only): non-FG items (WIP / semi-finished) and any group
 * whose total is negative (a real shortage, not a row split).
 *
 * Dry run (default) prints the plan. --apply runs ONE transaction: updates the
 * rows, writes one DATA_CORRECTION row per item/warehouse to activity_logs,
 * re-reads and verifies totals and no negatives, otherwise rolls back.
 *
 * Usage (from backend/):
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-03-fg-negative-unbatched-netting.js           # dry run
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-03-fg-negative-unbatched-netting.js --apply   # commit
 */
require('dotenv').config({ path: require('path').join(process.cwd(), '.env') });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const EPS = 0.0001;
const r4 = (n) => Math.round(Number(n) * 10000) / 10000;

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
  console.log(`Mode: ${APPLY ? 'APPLY' : 'DRY RUN'}   Scope: FINISHED_GOOD rows only`);

  await c.query('BEGIN');
  try {
    const groups = await q(
      `SELECT ib.company_id, ib.item_id, ib.warehouse_id, i.item_code, i.item_type, w.name AS warehouse,
              SUM(ib.on_hand)::float AS total
         FROM inventory_balances ib
         JOIN items i ON i.id = ib.item_id
         LEFT JOIN warehouses w ON w.id = ib.warehouse_id
        WHERE ib.status = 'ACTIVE'
        GROUP BY 1, 2, 3, 4, 5, 6
       HAVING COUNT(*) FILTER (WHERE ib.on_hand < 0) > 0
        ORDER BY i.item_code`,
    );

    const plans = [];
    const skipped = [];
    for (const g of groups) {
      if (String(g.item_type).toUpperCase() !== 'FINISHED_GOOD') {
        skipped.push({ item: g.item_code, warehouse: g.warehouse, total: g.total, reason: `not finished goods (${g.item_type})` });
        continue;
      }
      if (g.total < -EPS) {
        skipped.push({ item: g.item_code, warehouse: g.warehouse, total: g.total, reason: 'total is negative (real shortage)' });
        continue;
      }
      const rows = await q(
        `SELECT id, batch_id, location_id, on_hand::float AS on_hand, COALESCE(reserved, 0)::float AS reserved, created_at
           FROM inventory_balances
          WHERE company_id = $1 AND item_id = $2 AND warehouse_id IS NOT DISTINCT FROM $3 AND status = 'ACTIVE'
          ORDER BY created_at, id
          FOR UPDATE`,
        [g.company_id, g.item_id, g.warehouse_id],
      );
      let deficit = rows.filter((r) => r.on_hand < 0).reduce((s, r) => s - r.on_hand, 0);
      const changes = [];
      for (const r of rows) {
        if (r.on_hand < 0) changes.push({ ...r, newOnHand: 0 });
      }
      for (const r of rows) {
        if (deficit <= EPS) break;
        if (r.on_hand <= 0) continue;
        const take = Math.min(r.on_hand, deficit);
        deficit -= take;
        changes.push({ ...r, newOnHand: r4(r.on_hand - take) });
      }
      if (deficit > EPS) {
        skipped.push({ item: g.item_code, warehouse: g.warehouse, total: g.total, reason: 'positive rows do not cover the deficit' });
        continue;
      }
      const reservedClash = changes.find((ch) => ch.newOnHand + EPS < ch.reserved);
      if (reservedClash) {
        skipped.push({ item: g.item_code, warehouse: g.warehouse, total: g.total, reason: `row ${reservedClash.id} would fall below its reserved quantity` });
        continue;
      }
      plans.push({ ...g, changes });
    }

    console.log('\nPlanned changes (item/warehouse totals stay the same):');
    console.table(
      plans.flatMap((p) =>
        p.changes.map((ch) => ({
          item: p.item_code,
          warehouse: p.warehouse,
          batch: ch.batch_id ? String(ch.batch_id).slice(0, 8) : '(none)',
          on_hand_now: ch.on_hand,
          on_hand_new: ch.newOnHand,
          reserved: ch.reserved,
          group_total: p.total,
        })),
      ),
    );
    if (skipped.length) {
      console.log('\nNot changed by this script:');
      console.table(skipped);
    }
    console.log(`\nItem/warehouse groups to net: ${plans.length}   Rows to update: ${plans.reduce((s, p) => s + p.changes.length, 0)}`);

    if (!APPLY || plans.length === 0) {
      await c.query('ROLLBACK');
      console.log(APPLY ? 'Nothing to change.' : '\nDry run only. Re-run with --apply to commit.');
      return;
    }

    for (const p of plans) {
      for (const ch of p.changes) {
        await c.query(
          `UPDATE inventory_balances SET on_hand = $2, available = $2 - COALESCE(reserved, 0), updated_at = NOW() WHERE id = $1`,
          [ch.id, ch.newOnHand],
        );
      }
      await c.query(
        `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details)
         VALUES (NULL, 'system@data-correction', 'DATA_CORRECTION', 'INVENTORY_BALANCE', $1, $2, $3)`,
        [
          p.item_id,
          `${p.item_code} @ ${p.warehouse || p.warehouse_id}`,
          `Netted negative unbatched finished-goods balance against batched rows (audit C5). Total on hand unchanged at ${p.total}. ` +
            p.changes.map((ch) => `${ch.batch_id ? String(ch.batch_id).slice(0, 8) : 'unbatched'} ${ch.on_hand} -> ${ch.newOnHand}`).join('; '),
        ],
      );
      const [v] = await q(
        `SELECT SUM(on_hand)::float AS total, COUNT(*) FILTER (WHERE on_hand < 0) AS neg
           FROM inventory_balances
          WHERE company_id = $1 AND item_id = $2 AND warehouse_id IS NOT DISTINCT FROM $3 AND status = 'ACTIVE'`,
        [p.company_id, p.item_id, p.warehouse_id],
      );
      if (Math.abs(v.total - p.total) > EPS || Number(v.neg) > 0) {
        throw new Error(`Verification failed for ${p.item_code}: total ${v.total} (expected ${p.total}), negative rows ${v.neg}`);
      }
    }
    await c.query('COMMIT');
    console.log(`\nCommitted: ${plans.length} item/warehouse group(s) netted.`);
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
