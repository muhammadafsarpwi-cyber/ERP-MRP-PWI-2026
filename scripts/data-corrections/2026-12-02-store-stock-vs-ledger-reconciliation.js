/**
 * Data correction: Store Stock Balance vs Store Item Ledger reconciliation (2 Dec 2026).
 *
 * The Store audit found 18 item / warehouse pairs in Store warehouses (all in
 * Main Warehouse) where the net of stock_ledger did not equal
 * inventory_balances.on_hand:
 *   - 8 spare / consumable items (SP-17xxxx, CCD-174005, E51-123032) carry a
 *     balance of 75 each that was inserted directly on 10 Nov with no ledger row;
 *   - 10 items (RM-WIRE-001..004, SLD-0001..0003, CONS-001, FLAT-STRIP-001) have
 *     ledger history (OPENING, TRANSFER_OUT, SALES_RETURN) but their balance rows
 *     no longer exist (on hand 0).
 *
 * Decision: the current stock balance is kept as the truth (it is what users see
 * and what Store Issue Notes are validated against). For each pair this script
 * posts ONE quantity-only stock_ledger row (ADJUSTMENT_IN / ADJUSTMENT_OUT,
 * reference_type DATA_CORRECTION, no cost, so no GL impact) that brings the
 * ledger net to the balance. Available stock does not change and no balance
 * becomes negative. It also writes one DATA_CORRECTION row per pair to
 * activity_logs with the before values.
 *
 * Guards (all in one transaction; any failure rolls everything back):
 *   - the drifted set must be exactly the 18 expected pairs with the expected
 *     ledger / on-hand values (re-running after --apply finds 0 and stops);
 *   - balance rows of every pair are locked FOR UPDATE;
 *   - after the inserts, the drift in Store warehouses must be 0, else ROLLBACK.
 *
 * Usage (from backend/; NODE_PATH lets the script use the backend's pg and dotenv):
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-02-store-stock-vs-ledger-reconciliation.js           # dry run
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-02-store-stock-vs-ledger-reconciliation.js --apply   # commit
 */
require('dotenv').config({ path: require('path').join(process.cwd(), '.env') });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const REFERENCE = 'DC-20261202-STORE-RECON';
const REASON = 'Store audit 2 Dec 2026: Store Item Ledger aligned to Store Stock Balance (balance kept as the truth).';

// item_code -> expected { ledger, onHand } before the correction (Main Warehouse).
const EXPECTED = {
  'CCD-174005': { ledger: 0, onHand: 75 },
  'E51-123032': { ledger: 0, onHand: 75 },
  'SP-1716019': { ledger: 0, onHand: 75 },
  'SP-173006': { ledger: 0, onHand: 75 },
  'SP-174136': { ledger: 0, onHand: 75 },
  'SP-174137': { ledger: 0, onHand: 75 },
  'SP-174144': { ledger: 0, onHand: 75 },
  'SP-176117': { ledger: 0, onHand: 75 },
  'SP-176120': { ledger: 0, onHand: 75 },
  'CONS-001': { ledger: 60, onHand: 0 },
  'FLAT-STRIP-001': { ledger: -288, onHand: 0 },
  'RM-WIRE-001': { ledger: -4670, onHand: 0 },
  'RM-WIRE-002': { ledger: 2500, onHand: 0 },
  'RM-WIRE-003': { ledger: 1000, onHand: 0 },
  'RM-WIRE-004': { ledger: 600, onHand: 0 },
  'SLD-0001': { ledger: 220, onHand: 0 },
  'SLD-0002': { ledger: 50, onHand: 0 },
  'SLD-0003': { ledger: 500, onHand: 0 },
};

const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.0001;

function fail(msg) {
  throw new Error(`PRECONDITION FAILED: ${msg}. Nothing was changed.`);
}

const DRIFT_SQL = `
  WITH sw AS (SELECT DISTINCT company_id, warehouse_id FROM stores WHERE warehouse_id IS NOT NULL),
  l AS (SELECT sl.company_id, sl.item_id, sl.warehouse_id,
               SUM(CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END) AS net,
               (ARRAY_AGG(sl.uom_id ORDER BY sl.created_at DESC))[1] AS uom_id
          FROM stock_ledger sl JOIN sw ON sw.company_id = sl.company_id AND sw.warehouse_id = sl.warehouse_id
         WHERE sl.transaction_type NOT IN ('MATERIAL_RETURN_SCRAP', 'PRODUCTION_SCRAP')
         GROUP BY 1, 2, 3),
  b AS (SELECT ib.company_id, ib.item_id, ib.warehouse_id, SUM(ib.on_hand) AS on_hand,
               (ARRAY_AGG(ib.uom_id))[1] AS uom_id
          FROM inventory_balances ib JOIN sw ON sw.company_id = ib.company_id AND sw.warehouse_id = ib.warehouse_id
         GROUP BY 1, 2, 3)
  SELECT COALESCE(l.company_id, b.company_id) AS company_id,
         COALESCE(l.item_id, b.item_id) AS item_id,
         COALESCE(l.warehouse_id, b.warehouse_id) AS warehouse_id,
         i.item_code, w.name AS warehouse_name, i.base_uom_id,
         COALESCE(b.uom_id, l.uom_id) AS uom_id,
         COALESCE(l.net, 0)::float AS ledger, COALESCE(b.on_hand, 0)::float AS on_hand
    FROM l FULL JOIN b ON b.company_id = l.company_id AND b.item_id = l.item_id AND b.warehouse_id = l.warehouse_id
    LEFT JOIN items i ON i.id = COALESCE(l.item_id, b.item_id)
    LEFT JOIN warehouses w ON w.id = COALESCE(l.warehouse_id, b.warehouse_id)
   WHERE ABS(COALESCE(l.net, 0) - COALESCE(b.on_hand, 0)) > 0.0001
   ORDER BY i.item_code`;

(async () => {
  const c = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
    ssl: { rejectUnauthorized: false },
  });
  await c.connect();
  try {
    await c.query('BEGIN');

    const drift = (await c.query(DRIFT_SQL)).rows;
    if (drift.length === 0) fail('no drifted Store pairs found (already corrected?)');
    if (drift.length !== Object.keys(EXPECTED).length) {
      fail(`found ${drift.length} drifted pairs, expected ${Object.keys(EXPECTED).length}: ${drift.map((d) => d.item_code).join(', ')}`);
    }
    for (const d of drift) {
      const exp = EXPECTED[d.item_code];
      if (!exp) fail(`unexpected drifted item ${d.item_code} @ ${d.warehouse_name}`);
      if (d.warehouse_name !== 'Main Warehouse') fail(`${d.item_code} is in ${d.warehouse_name}, expected Main Warehouse`);
      if (!near(d.ledger, exp.ledger) || !near(d.on_hand, exp.onHand)) {
        fail(`${d.item_code}: ledger ${d.ledger} / on hand ${d.on_hand}, expected ${exp.ledger} / ${exp.onHand}`);
      }
      if (!(d.uom_id || d.base_uom_id)) fail(`${d.item_code}: no UOM found`);
    }

    // Lock the balance rows so no movement can slip in while we correct.
    await c.query(
      `SELECT id FROM inventory_balances WHERE (company_id, item_id, warehouse_id) IN (${drift
        .map((_, i) => `($${i * 3 + 1}::uuid, $${i * 3 + 2}::uuid, $${i * 3 + 3}::uuid)`)
        .join(', ')}) FOR UPDATE`,
      drift.flatMap((d) => [d.company_id, d.item_id, d.warehouse_id]),
    );

    console.log(`${APPLY ? 'APPLYING' : 'DRY RUN'} - ${drift.length} pairs:`);
    for (const d of drift) {
      const diff = Number((d.on_hand - d.ledger).toFixed(4));
      const direction = diff > 0 ? 'IN' : 'OUT';
      const qty = Math.abs(diff);
      console.log(
        `  ${d.item_code.padEnd(16)} ledger ${String(d.ledger).padStart(8)} -> on hand ${String(d.on_hand).padStart(6)} : ADJUSTMENT_${direction} ${qty}`,
      );

      const ins = await c.query(
        `INSERT INTO stock_ledger (id, company_id, transaction_type, transaction_date, item_id, warehouse_id,
                                  quantity, unit_cost, total_cost, uom_id, direction,
                                  reference_type, reference_id, reference_number, notes)
         VALUES (gen_random_uuid(), $1, $2, NOW(), $3, $4, $5, NULL, NULL, $6, $7,
                 'DATA_CORRECTION', NULL, $8, $9)
         RETURNING id`,
        [
          d.company_id,
          direction === 'IN' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
          d.item_id,
          d.warehouse_id,
          qty,
          d.uom_id || d.base_uom_id,
          direction,
          REFERENCE,
          `${REASON} Ledger ${d.ledger} -> ${d.on_hand}.`,
        ],
      );

      await c.query(
        `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details)
         VALUES (NULL, NULL, 'DATA_CORRECTION', 'STORE_STOCK_RECONCILIATION', $1, $2, $3)`,
        [
          ins.rows[0].id,
          `${d.item_code} @ ${d.warehouse_name}`,
          `[${REFERENCE}] Store Item Ledger net ${d.ledger} vs Store Stock Balance ${d.on_hand}; posted quantity-only ADJUSTMENT_${direction} ${qty} (no cost, no GL). ${REASON}`,
        ],
      );
    }

    const after = (await c.query(DRIFT_SQL)).rows;
    if (after.length !== 0) {
      throw new Error(`POST-CHECK FAILED: ${after.length} pairs still drift (${after.map((d) => d.item_code).join(', ')}). Rolled back.`);
    }
    console.log('Post-check: 0 drifted pairs in Store warehouses.');

    if (APPLY) {
      await c.query('COMMIT');
      console.log('COMMITTED.');
    } else {
      await c.query('ROLLBACK');
      console.log('Dry run only - rolled back. Re-run with --apply to commit.');
    }
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    await c.end();
  }
})();
