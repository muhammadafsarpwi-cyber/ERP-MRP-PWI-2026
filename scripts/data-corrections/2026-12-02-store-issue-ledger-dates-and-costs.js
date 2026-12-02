/**
 * Data correction: Store Issue Note ledger dates and valuation costs (H3 / H4, 2 Dec 2026).
 *
 * Before Phase 2, posting a Store Issue Note wrote its stock_ledger row with the
 * posting moment (now()) instead of the note's Issue Date, and left unit_cost
 * NULL when the store balance had no average cost even though the Item Master
 * has a cost price. Live data on 2 Dec 2026: 18 MATERIAL_ISSUE ledger rows,
 * all dated on the posting day (up to five months after the issue date); 11 of
 * them without cost.
 *
 * This script, in one guarded transaction:
 *   1. re-dates each original MATERIAL_ISSUE row to its note's Issue Date
 *      (12:00 Asia/Karachi, the same stamp the application now uses);
 *   2. values the rows with no cost at the Item Master cost_price
 *      (all affected rows are in the item's base unit) and fills the matching
 *      Store Issue Note line cost;
 *   3. writes one DATA_CORRECTION row per note to activity_logs.
 * Quantities and stock balances are not touched. No GL journal exists for these
 * notes (Store GL posting started in Phase 1), so the GL is unaffected.
 *
 * Guards: expected counts must match exactly; afterwards every MATERIAL_ISSUE
 * ledger row must carry its note's date and a cost wherever the item has one,
 * otherwise everything is rolled back. Re-running after --apply finds nothing.
 *
 * Usage (from backend/):
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-02-store-issue-ledger-dates-and-costs.js           # dry run
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-02-store-issue-ledger-dates-and-costs.js --apply   # commit
 */
require('dotenv').config({ path: require('path').join(process.cwd(), '.env') });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const REFERENCE = 'DC-20261202-SIN-DATES-COSTS';
const EXPECTED_WRONG_DATES = 18;
const EXPECTED_MISSING_COSTS = 11;
const TZ = 'Asia/Karachi';

const ROWS_SQL = `
  SELECT sl.id, sl.reference_id AS issue_id, mi.issue_number, mi.issue_date::text AS issue_date,
         sl.transaction_date, sl.quantity::float AS quantity, sl.unit_cost, sl.uom_id,
         i.item_code, i.base_uom_id, i.cost_price::float AS cost_price,
         (sl.transaction_date AT TIME ZONE '${TZ}')::date <> mi.issue_date AS wrong_date,
         sl.unit_cost IS NULL AND COALESCE(i.cost_price, 0) > 0 AS missing_cost
    FROM stock_ledger sl
    JOIN material_issues mi ON mi.id = sl.reference_id
    JOIN items i ON i.id = sl.item_id
   WHERE sl.reference_type = 'MATERIAL_ISSUE' AND sl.transaction_type = 'MATERIAL_ISSUE'
   ORDER BY mi.issue_number, i.item_code`;

function fail(msg) {
  throw new Error(`PRECONDITION FAILED: ${msg}. Nothing was changed.`);
}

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
    await c.query(`LOCK TABLE stock_ledger IN SHARE ROW EXCLUSIVE MODE`);

    const rows = (await c.query(ROWS_SQL)).rows;
    const wrongDates = rows.filter((r) => r.wrong_date);
    const missingCosts = rows.filter((r) => r.missing_cost);
    if (wrongDates.length === 0 && missingCosts.length === 0) fail('no Store Issue Note ledger rows need correcting (already corrected?)');
    if (wrongDates.length !== EXPECTED_WRONG_DATES) fail(`found ${wrongDates.length} mis-dated rows, expected ${EXPECTED_WRONG_DATES}`);
    if (missingCosts.length !== EXPECTED_MISSING_COSTS) fail(`found ${missingCosts.length} rows without cost, expected ${EXPECTED_MISSING_COSTS}`);
    const nonBase = missingCosts.filter((r) => r.uom_id !== r.base_uom_id);
    if (nonBase.length) fail(`${nonBase.length} rows without cost are not in the base unit`);

    console.log(`${APPLY ? 'APPLYING' : 'DRY RUN'} - ${rows.length} Store Issue Note ledger rows:`);
    const perIssue = new Map();
    for (const r of rows) {
      if (!r.wrong_date && !r.missing_cost) continue;
      const sets = [];
      const params = [r.id];
      if (r.wrong_date) {
        params.push(r.issue_date);
        sets.push(`transaction_date = ($${params.length}::date + TIME '12:00') AT TIME ZONE '${TZ}'`);
      }
      if (r.missing_cost) {
        params.push(r.cost_price);
        sets.push(`unit_cost = $${params.length}::numeric`, `total_cost = ROUND(quantity * $${params.length}::numeric, 4)`);
      }
      await c.query(`UPDATE stock_ledger SET ${sets.join(', ')} WHERE id = $1`, params);
      console.log(
        `  ${r.issue_number.padEnd(20)} ${r.item_code.padEnd(12)} ` +
          `${r.wrong_date ? `date ${new Date(r.transaction_date).toISOString().slice(0, 10)} -> ${r.issue_date}` : 'date ok'.padEnd(28)}  ` +
          `${r.missing_cost ? `cost NULL -> ${r.cost_price}` : 'cost ok'}`,
      );
      const agg = perIssue.get(r.issue_id) || { number: r.issue_number, date: r.issue_date, redated: 0, costed: 0 };
      if (r.wrong_date) agg.redated += 1;
      if (r.missing_cost) agg.costed += 1;
      perIssue.set(r.issue_id, agg);
    }

    // Store Issue Note lines without cost (base unit only) take the same Item Master cost.
    const lineUpd = await c.query(
      `UPDATE material_issue_lines l
          SET unit_cost = i.cost_price, total_cost = ROUND(l.quantity * i.cost_price, 4)
         FROM items i, material_issues mi
        WHERE i.id = l.item_id AND mi.id = l.issue_id AND mi.status = 'POSTED'
          AND l.unit_cost IS NULL AND l.uom_id = i.base_uom_id AND COALESCE(i.cost_price, 0) > 0
        RETURNING l.id`,
    );
    console.log(`  Store Issue Note lines valued at Item Master cost: ${lineUpd.rowCount}`);

    for (const [issueId, a] of perIssue) {
      await c.query(
        `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details)
         VALUES (NULL, NULL, 'DATA_CORRECTION', 'STORE_ISSUE_NOTE', $1, $2, $3)`,
        [
          issueId,
          a.number,
          `[${REFERENCE}] Store Issue Note ${a.number}: ${a.redated} ledger row(s) re-dated to the Issue Date ${a.date}` +
            `${a.costed ? `; ${a.costed} row(s) valued at the Item Master cost` : ''}. Quantities and stock balances unchanged; no GL journal exists for this note.`,
        ],
      );
    }

    const after = (await c.query(ROWS_SQL)).rows;
    const left = after.filter((r) => r.wrong_date || r.missing_cost);
    if (left.length) throw new Error(`POST-CHECK FAILED: ${left.length} rows still need correcting. Rolled back.`);
    console.log(`Post-check: all ${after.length} Store Issue Note ledger rows carry the Issue Date and a cost. Notes audited: ${perIssue.size}.`);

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
