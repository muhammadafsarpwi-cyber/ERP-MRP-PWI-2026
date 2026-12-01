/**
 * Data correction: Straightening Outer consumption of PE-2026-04517 (27 Nov 2026).
 *
 * PE-2026-04517 (SPK-04) produced 17,662 PCS WIP-SPK-018 (DS 225*17 Outer Straight)
 * + 66 PCS rejected = 17,728 PCS. The routing consumes WIP-ST-016 1:1 per piece, but
 * the entry form sent a stale client-side consumption of 1,832 PCS (1,766 + 66, the
 * output with its last digit missing), and the server used it as an override. So only
 * 1,832 PCS of WIP-ST-016 were deducted and Straightening Outer kept 15,896 PCS ghost stock.
 * (Code fix: count-to-count consumption is now always computed on the server.)
 *
 * This script, in one transaction:
 *   - sets the entry's WIP-ST-016 INPUT line from 1,832 to 17,728 PCS;
 *   - sets the 27 Nov PRODUCTION_CONSUMPTION stock_ledger row from 1,832 to 17,728 PCS
 *     (same row, same date, so the entry's movement still matches its input line);
 *   - lowers the WIP-ST-016 inventory_balances row by 15,896 PCS;
 *   - writes one DATA_CORRECTION row to activity_logs with the old values.
 * WIP-ST-016 then closes 27 Nov at 0.3095 PCS (it held 17,728.3095 before; the
 * fraction comes from a 24 Oct consumption). No later movement goes negative.
 * Running it again fails its precondition (the line is no longer 1,832).
 *
 * Usage (from backend/; NODE_PATH lets the script use the backend's pg and dotenv):
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-01-pe-2026-04517-st-016-consumption.js           # dry run
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-01-pe-2026-04517-st-016-consumption.js --apply   # commit
 */
require('dotenv').config({ path: require('path').join(process.cwd(), '.env') });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const ENTRY_ID = '4ac2bab4-e1cf-4e35-93be-780edaf58bcf'; // PE-2026-04517
const INPUT_LINE_ID = '8980000b-bbea-46f5-8750-87fbb6018b81'; // production_entry_items, WIP-ST-016 INPUT
const LEDGER_ID = '8720a67d-8238-4fe6-a946-bd869b15b618'; // stock_ledger OUT PRODUCTION_CONSUMPTION 27 Nov
const BALANCE_ID = '44591419-08b3-43a5-a4ba-7869440d1695'; // inventory_balances WIP-ST-016
const WAREHOUSE_ID = '2ec20775-616c-4c6e-818e-1f76912d6dfa';
const OLD_QTY = 1832;
const NEW_QTY = 17728;
const DELTA = NEW_QTY - OLD_QTY; // 15,896

function fail(msg) {
  throw new Error(`PRECONDITION FAILED: ${msg}. Nothing was changed.`);
}

const ledgerSumSql = `
  SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END), 0)::float AS bal
    FROM stock_ledger
   WHERE item_id = $1 AND warehouse_id = $2 AND transaction_type <> 'PRODUCTION_SCRAP'`;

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
    if (!entry) fail('PE-2026-04517 not found or inactive');
    if (entry.entry_number !== 'PE-2026-04517' || entry.item_code !== 'WIP-SPK-018') fail('entry is not PE-2026-04517 / WIP-SPK-018');
    if (entry.actual !== 17662 || entry.scrap !== 66) fail(`entry output is ${entry.actual} + ${entry.scrap}, expected 17662 + 66`);

    const line = (
      await c.query(
        `SELECT pei.entry_kind, pei.actual_quantity::float AS qty, i.item_code, pei.remarks
           FROM production_entry_items pei JOIN items i ON i.id = pei.item_id
          WHERE pei.id = $1 AND pei.production_entry_id = $2 AND pei.deleted_at IS NULL FOR UPDATE OF pei`,
        [INPUT_LINE_ID, ENTRY_ID],
      )
    ).rows[0];
    if (!line) fail('INPUT line not found');
    if (line.entry_kind !== 'INPUT' || line.item_code !== 'WIP-ST-016') fail('line is not the WIP-ST-016 INPUT line');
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
    if (led.item_code !== 'WIP-ST-016' || led.direction !== 'OUT' || led.transaction_type !== 'PRODUCTION_CONSUMPTION')
      fail('ledger row is not the WIP-ST-016 OUT consumption');
    if (led.reference_id !== ENTRY_ID || led.warehouse_id !== WAREHOUSE_ID) fail('ledger row does not belong to PE-2026-04517 / ST warehouse');
    if (led.qty !== OLD_QTY) fail(`ledger row is ${led.qty}, expected ${OLD_QTY}`);

    const bal = (
      await c.query(
        `SELECT on_hand::float AS on_hand, available::float AS available, reserved::float AS reserved, item_id, warehouse_id
           FROM inventory_balances WHERE id = $1 FOR UPDATE`,
        [BALANCE_ID],
      )
    ).rows[0];
    if (!bal) fail('inventory_balances row not found');
    if (bal.item_id !== led.item_id || bal.warehouse_id !== WAREHOUSE_ID) fail('balance row is not WIP-ST-016 in the ST warehouse');
    const ledgerBefore = (await c.query(ledgerSumSql, [led.item_id, WAREHOUSE_ID])).rows[0].bal;
    if (Math.abs(ledgerBefore - bal.on_hand) > 0.0001) fail(`balance ${bal.on_hand} does not match stock_ledger ${ledgerBefore}`);
    if (bal.available < DELTA) fail(`available ${bal.available} is below ${DELTA}`);

    const note = ` | Data correction 2026-12-01: consumption ${OLD_QTY} -> ${NEW_QTY} PCS (17,662 good + 66 rejected; stale client consumption)`;
    await c.query(
      `UPDATE production_entry_items SET actual_quantity = $2, updated_at = now() WHERE id = $1`,
      [INPUT_LINE_ID, NEW_QTY],
    );
    await c.query(`UPDATE stock_ledger SET quantity = $2, notes = COALESCE(notes, '') || $3 WHERE id = $1`, [LEDGER_ID, NEW_QTY, note]);
    await c.query(
      `UPDATE inventory_balances SET on_hand = on_hand - $2, available = available - $2, updated_at = now() WHERE id = $1`,
      [BALANCE_ID, DELTA],
    );
    await c.query(
      `INSERT INTO activity_logs (action, target_type, target_id, target_name, details, is_active, created_at, updated_at)
       VALUES ('DATA_CORRECTION', 'PRODUCTION_ENTRY', $1, 'PE-2026-04517 (WIP-ST-016 consumption)', $2, true, now(), now())`,
      [
        ENTRY_ID,
        `Data correction 2026-12-01: PE-2026-04517 (27 Nov 2026, SPK-04) produced 17,662 PCS WIP-SPK-018 + 66 PCS rejected = 17,728 PCS; routing consumes WIP-ST-016 1:1, but only ${OLD_QTY} PCS were deducted (stale client consumption 1,766 + 66). Set INPUT line ${INPUT_LINE_ID} and stock_ledger ${LEDGER_ID} from ${OLD_QTY} to ${NEW_QTY} PCS; inventory_balances ${BALANCE_ID} on_hand/available ${bal.on_hand} -> ${bal.on_hand - DELTA} (-${DELTA}). Old ledger notes: ${led.notes}`,
      ],
    );

    // Post-checks
    const after = (await c.query(`SELECT on_hand::float AS on_hand FROM inventory_balances WHERE id = $1`, [BALANCE_ID])).rows[0];
    const ledgerAfter = (await c.query(ledgerSumSql, [led.item_id, WAREHOUSE_ID])).rows[0].bal;
    if (Math.abs(ledgerAfter - after.on_hand) > 0.0001) fail(`after: balance ${after.on_hand} != stock_ledger ${ledgerAfter}`);
    const run = (
      await c.query(
        `SELECT MIN(run)::float AS min_run,
                MAX(run) FILTER (WHERE d = DATE '2026-11-27')::float AS close_27
           FROM (SELECT (transaction_date AT TIME ZONE 'Asia/Karachi')::date AS d,
                        SUM(CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END)
                          OVER (ORDER BY transaction_date, created_at) AS run
                   FROM stock_ledger
                  WHERE item_id = $1 AND warehouse_id = $2 AND transaction_type <> 'PRODUCTION_SCRAP') t`,
        [led.item_id, WAREHOUSE_ID],
      )
    ).rows[0];
    if (run.min_run < -0.0001) fail(`running balance would go negative (${run.min_run})`);
    console.log(`WIP-ST-016 balance: ${bal.on_hand} -> ${after.on_hand} (stock_ledger ${ledgerAfter})`);
    console.log(`WIP-ST-016 closing on 27 Nov: ${run.close_27}; lowest running balance: ${run.min_run}`);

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
