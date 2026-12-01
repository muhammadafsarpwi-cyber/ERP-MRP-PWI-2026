/**
 * Data correction: Straightening consumption of PE-2026-04738 (1 Dec 2026).
 *
 * PE-2026-04738 (SW-04) produced 5,770 PCS WIP-SW-001 + 12 PCS rejected = 5,782 PCS.
 * The routing (OP-STRAIGHT-020) consumes WIP-ST-001 1:1 per piece, but the entry form
 * sent a stale client-side consumption of 589 PCS (577 + 12, the output with its last
 * digit missing), the same bug as PE-2026-04517. Only 589 PCS of WIP-ST-001 were deducted.
 *
 * WIP-ST-001 held only 5,771.957 PCS before this entry, so the full 5,782 would make it
 * negative (-10.043). As decided, consumption is set to all of that stock (5,771.957),
 * so WIP-ST-001 closes at exactly 0; the 10.043 PCS shortfall stays an upstream counting
 * difference in Straightening.
 *
 * This script, in one transaction:
 *   - sets the entry's WIP-ST-001 INPUT line from 589 to 5,771.957 PCS;
 *   - sets the 1 Dec PRODUCTION_CONSUMPTION stock_ledger row from 589 to 5,771.957 PCS;
 *   - lowers the WIP-ST-001 inventory_balances row by 5,182.957 PCS (to 0);
 *   - writes one DATA_CORRECTION row to activity_logs with the old values.
 * It requires the balance to still be exactly 5,182.957 (no newer movement); running it
 * again fails its precondition (the line is no longer 589).
 *
 * Usage (from backend/; NODE_PATH lets the script use the backend's pg and dotenv):
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-01-pe-2026-04738-st-001-consumption.js           # dry run
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-01-pe-2026-04738-st-001-consumption.js --apply   # commit
 */
require('dotenv').config({ path: require('path').join(process.cwd(), '.env') });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const ENTRY_ID = '37152e23-9bc1-422a-a288-62744d2aa059'; // PE-2026-04738
const INPUT_LINE_ID = '654b7277-de5f-48b3-8be3-d6bef3372516'; // production_entry_items, WIP-ST-001 INPUT
const LEDGER_ID = '7c79af85-d21e-4774-a9b5-f1acc5c144ec'; // stock_ledger OUT PRODUCTION_CONSUMPTION 1 Dec
const BALANCE_ID = '5d4ccd6f-7870-4fae-9004-859e66c25425'; // inventory_balances WIP-ST-001
const WAREHOUSE_ID = '2ec20775-616c-4c6e-818e-1f76912d6dfa';
const OLD_QTY = 589;
const NEW_QTY = 5771.957;
const DELTA = 5182.957; // NEW_QTY - OLD_QTY: all remaining WIP-ST-001 stock

function fail(msg) {
  throw new Error(`PRECONDITION FAILED: ${msg}. Nothing was changed.`);
}

const near = (a, b) => Math.abs(a - b) < 0.0001;

const ledgerSumSql = `
  SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END), 0)::float AS bal
    FROM stock_ledger
   WHERE item_id = $1 AND warehouse_id = $2 AND transaction_type <> 'PRODUCTION_SCRAP'`;

const minRunSql = `
  SELECT MIN(run)::float AS min_run
    FROM (SELECT SUM(CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END)
                   OVER (ORDER BY transaction_date, created_at) AS run
            FROM stock_ledger
           WHERE item_id = $1 AND warehouse_id = $2 AND transaction_type <> 'PRODUCTION_SCRAP') t`;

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

    const entry = (
      await c.query(
        `SELECT pe.entry_number, pe.actual_quantity::float AS actual, pe.scrap_quantity::float AS scrap, i.item_code
           FROM production_entries pe JOIN items i ON i.id = pe.item_id
          WHERE pe.id = $1 AND pe.is_active AND pe.deleted_at IS NULL FOR UPDATE OF pe`,
        [ENTRY_ID],
      )
    ).rows[0];
    if (!entry) fail('PE-2026-04738 not found or inactive');
    if (entry.entry_number !== 'PE-2026-04738' || entry.item_code !== 'WIP-SW-001') fail('entry is not PE-2026-04738 / WIP-SW-001');
    if (entry.actual !== 5770 || entry.scrap !== 12) fail(`entry output is ${entry.actual} + ${entry.scrap}, expected 5770 + 12`);

    const line = (
      await c.query(
        `SELECT pei.entry_kind, pei.actual_quantity::float AS qty, i.item_code
           FROM production_entry_items pei JOIN items i ON i.id = pei.item_id
          WHERE pei.id = $1 AND pei.production_entry_id = $2 AND pei.deleted_at IS NULL FOR UPDATE OF pei`,
        [INPUT_LINE_ID, ENTRY_ID],
      )
    ).rows[0];
    if (!line) fail('INPUT line not found');
    if (line.entry_kind !== 'INPUT' || line.item_code !== 'WIP-ST-001') fail('line is not the WIP-ST-001 INPUT line');
    if (line.qty !== OLD_QTY) fail(`INPUT line is ${line.qty}, expected ${OLD_QTY}`);

    const led = (
      await c.query(
        `SELECT sl.direction, sl.transaction_type, sl.quantity::float AS qty, sl.reference_id, sl.warehouse_id, sl.item_id, sl.notes, i.item_code
           FROM stock_ledger sl JOIN items i ON i.id = sl.item_id
          WHERE sl.id = $1 FOR UPDATE OF sl`,
        [LEDGER_ID],
      )
    ).rows[0];
    if (!led) fail('stock_ledger row not found');
    if (led.item_code !== 'WIP-ST-001' || led.direction !== 'OUT' || led.transaction_type !== 'PRODUCTION_CONSUMPTION')
      fail('ledger row is not the WIP-ST-001 OUT consumption');
    if (led.reference_id !== ENTRY_ID || led.warehouse_id !== WAREHOUSE_ID) fail('ledger row does not belong to PE-2026-04738 / ST warehouse');
    if (led.qty !== OLD_QTY) fail(`ledger row is ${led.qty}, expected ${OLD_QTY}`);

    const bal = (
      await c.query(
        `SELECT on_hand::float AS on_hand, available::float AS available, item_id, warehouse_id
           FROM inventory_balances WHERE id = $1 FOR UPDATE`,
        [BALANCE_ID],
      )
    ).rows[0];
    if (!bal) fail('inventory_balances row not found');
    if (bal.item_id !== led.item_id || bal.warehouse_id !== WAREHOUSE_ID) fail('balance row is not WIP-ST-001 in the ST warehouse');
    const ledgerBefore = (await c.query(ledgerSumSql, [led.item_id, WAREHOUSE_ID])).rows[0].bal;
    if (!near(ledgerBefore, bal.on_hand)) fail(`balance ${bal.on_hand} does not match stock_ledger ${ledgerBefore}`);
    if (!near(bal.on_hand, DELTA) || !near(bal.available, DELTA))
      fail(`balance is ${bal.on_hand} / available ${bal.available}, expected exactly ${DELTA} (a newer movement exists)`);

    // WIP-ST-001's history already dips below zero (back-dated entries on 5 Oct and 15 Nov);
    // the correction must not make the lowest running balance any lower than it already is.
    const minBefore = (await c.query(minRunSql, [led.item_id, WAREHOUSE_ID])).rows[0].min_run;

    const note = ` | Data correction 2026-12-01: consumption ${OLD_QTY} -> ${NEW_QTY} PCS (output 5,770 + 12 rejected; stale client consumption; capped at all WIP-ST-001 stock)`;
    await c.query(`UPDATE production_entry_items SET actual_quantity = $2, updated_at = now() WHERE id = $1`, [INPUT_LINE_ID, NEW_QTY]);
    await c.query(`UPDATE stock_ledger SET quantity = $2, notes = COALESCE(notes, '') || $3 WHERE id = $1`, [LEDGER_ID, NEW_QTY, note]);
    await c.query(
      `UPDATE inventory_balances SET on_hand = on_hand - $2, available = available - $2, updated_at = now() WHERE id = $1`,
      [BALANCE_ID, DELTA],
    );
    await c.query(
      `INSERT INTO activity_logs (action, target_type, target_id, target_name, details, is_active, created_at, updated_at)
       VALUES ('DATA_CORRECTION', 'PRODUCTION_ENTRY', $1, 'PE-2026-04738 (WIP-ST-001 consumption)', $2, true, now(), now())`,
      [
        ENTRY_ID,
        `Data correction 2026-12-01: PE-2026-04738 (1 Dec 2026, SW-04) produced 5,770 PCS WIP-SW-001 + 12 PCS rejected = 5,782 PCS; routing consumes WIP-ST-001 1:1, but only ${OLD_QTY} PCS were deducted (stale client consumption 577 + 12). WIP-ST-001 held only 5,771.957 PCS before the entry, so consumption is set to all of it (10.043 PCS shortfall left as an upstream Straightening difference). Set INPUT line ${INPUT_LINE_ID} and stock_ledger ${LEDGER_ID} from ${OLD_QTY} to ${NEW_QTY} PCS; inventory_balances ${BALANCE_ID} on_hand/available ${bal.on_hand} -> ${bal.on_hand - DELTA} (-${DELTA}). Old ledger notes: ${led.notes}`,
      ],
    );

    // Post-checks
    const after = (await c.query(`SELECT on_hand::float AS on_hand FROM inventory_balances WHERE id = $1`, [BALANCE_ID])).rows[0];
    const ledgerAfter = (await c.query(ledgerSumSql, [led.item_id, WAREHOUSE_ID])).rows[0].bal;
    if (!near(ledgerAfter, after.on_hand)) fail(`after: balance ${after.on_hand} != stock_ledger ${ledgerAfter}`);
    if (!near(after.on_hand, 0)) fail(`after: balance is ${after.on_hand}, expected 0`);
    const minAfter = (await c.query(minRunSql, [led.item_id, WAREHOUSE_ID])).rows[0].min_run;
    if (minAfter < Math.min(minBefore, 0) - 0.0001) fail(`lowest running balance would drop from ${minBefore} to ${minAfter}`);
    console.log(`WIP-ST-001 balance: ${bal.on_hand} -> ${after.on_hand} (stock_ledger ${ledgerAfter})`);
    console.log(`Lowest historical running balance: ${minBefore} before, ${minAfter} after (unchanged)`);

    if (APPLY) {
      await c.query('COMMIT');
      console.log('COMMITTED.');
    } else {
      await c.query('ROLLBACK');
      console.log('DRY RUN: rolled back. Re-run with --apply to commit.');
    }
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    await c.end();
  }
})();
