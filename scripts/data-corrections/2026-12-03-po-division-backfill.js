/**
 * Data correction 2026-12-03: backfill purchase_orders.division_id.
 *
 * Legacy purchase orders were saved without a division. Division is now
 * mandatory, so each blank PO takes the division of its target warehouse
 * (purchase requisitions carry no division column, so the warehouse is the
 * only authoritative source).
 *
 * Dry run (default) lists every PO that would change.
 * --apply runs ONE transaction:
 *   1. updates only POs whose division_id IS NULL and whose warehouse has a division
 *   2. writes a DATA_CORRECTION row in activity_logs per PO
 *   3. verifies no updated PO is still blank; rolls back otherwise
 *
 * Usage (from backend/):
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-03-po-division-backfill.js           # dry run
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-03-po-division-backfill.js --apply   # commit
 */
require('dotenv').config({ path: require('path').join(process.cwd(), '.env') });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');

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
  console.log(`Mode: ${APPLY ? 'APPLY' : 'DRY RUN'}`);

  const candidates = await q(`
    SELECT po.id, po.po_code, po.status, w.name AS warehouse, w.division_id, d.name AS division
      FROM purchase_orders po
      JOIN warehouses w ON w.id = po.warehouse_id
      LEFT JOIN divisions d ON d.id = w.division_id
     WHERE po.division_id IS NULL AND w.division_id IS NOT NULL
     ORDER BY po.po_code`);
  console.table(candidates.map(({ id, ...r }) => r));
  const unresolved = await q(`
    SELECT po.po_code FROM purchase_orders po
      LEFT JOIN warehouses w ON w.id = po.warehouse_id
     WHERE po.division_id IS NULL AND w.division_id IS NULL`);
  if (unresolved.length) console.log('No warehouse division (left blank, needs manual review):', unresolved.map((r) => r.po_code).join(', '));

  if (!APPLY) {
    await c.end();
    console.log('\nDry run only. Re-run with --apply to commit.');
    return;
  }

  await c.query('BEGIN');
  try {
    for (const r of candidates) {
      const upd = await c.query(
        `UPDATE purchase_orders SET division_id = $2, updated_at = NOW() WHERE id = $1 AND division_id IS NULL`,
        [r.id, r.division_id],
      );
      if (upd.rowCount !== 1) throw new Error(`PO ${r.po_code} changed concurrently; aborting.`);
      await c.query(
        `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details)
         VALUES (NULL, 'system@data-correction', 'DATA_CORRECTION', 'PURCHASE_ORDER', $1, $2, $3)`,
        [
          r.id,
          r.po_code,
          `[Status: ${r.status}] Backfilled blank division to "${r.division || r.division_id}" from target warehouse "${r.warehouse}" (data correction 2026-12-03).`,
        ],
      );
    }
    const [{ n }] = await q(
      `SELECT COUNT(*)::int AS n FROM purchase_orders WHERE id = ANY($1::uuid[]) AND division_id IS NULL`,
      [candidates.map((r) => r.id)],
    );
    if (n !== 0) throw new Error(`Verification failed: ${n} PO(s) still blank.`);
    await c.query('COMMIT');
    console.log(`\nCommitted: ${candidates.length} purchase order(s) backfilled.`);
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
