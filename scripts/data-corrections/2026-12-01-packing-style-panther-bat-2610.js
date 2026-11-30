/**
 * Data correction: packing style of Panther Tyres opening batch BAT-2610.
 *
 * Panther Tyres Ltd, SOC-2026-05644, SPI-FG-SPK-010: opening-stock batch BAT-2610
 * (stock_ledger POS-20261020-1159, 75 CTN / 750 GRS) was saved without a "Style:", so
 * Sales Delivery listed it as "Not recorded: 75 CTN" next to "Customer Branded Printed
 * Bag: 75 CTN". It is set to "Customer Branded Printed Bag", like BAT-2611
 * (2026-12-01-packing-style-panther-crownfit.js), so the SOC shows one packing style.
 * The batch is already dispatched, so FGR Available does not change.
 *
 * Only the notes text changes. No quantity, stock movement, balance, SOC or delivery is
 * touched. A DATA_CORRECTION row in activity_logs keeps the old text. Running it again
 * fails its precondition (the style is already set).
 *
 * Usage (from backend/; NODE_PATH lets the script use the backend's pg and dotenv):
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-01-packing-style-panther-bat-2610.js           # dry run
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-01-packing-style-panther-bat-2610.js --apply   # commit
 */
require('dotenv').config({ path: require('path').join(process.cwd(), '.env') });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const STYLE = 'Customer Branded Printed Bag';
const LEDGER_ID = '40928633-e82d-4ca0-b291-969e9781a316'; // stock_ledger POS-20261020-1159, BAT-2610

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
    const row = (
      await c.query(
        `SELECT sl.reference_number, sl.reference_type, sl.direction, sl.quantity::float AS qty, sl.notes, i.item_code
           FROM stock_ledger sl JOIN items i ON i.id = sl.item_id
          WHERE sl.id = $1 FOR UPDATE OF sl`,
        [LEDGER_ID],
      )
    ).rows[0];
    if (!row) fail('stock_ledger row not found');
    if (row.item_code !== 'SPI-FG-SPK-010') fail(`item is ${row.item_code}`);
    if (row.reference_number !== 'POS-20261020-1159' || row.reference_type !== 'PRODUCTION_ITEM_OPEN_STOCK' || row.direction !== 'IN')
      fail('row is not opening stock POS-20261020-1159 (IN)');
    if (row.qty !== 108000) fail(`quantity is ${row.qty}, expected 108000 PCS (750 GRS)`);
    if (!/SOC:\s*SOC-2026-05644/i.test(row.notes) || !/Batch:\s*BAT-2610/i.test(row.notes) || !/Cartons:\s*75\b/.test(row.notes))
      fail('notes are not SOC-2026-05644 / BAT-2610 / 75 CTN');
    if (/Style:/i.test(row.notes)) fail('row already has a Style');
    const notes = row.notes.replace(/Cartons:\s*75\b/, `Style: ${STYLE} | Cartons: 75`);
    if (notes === row.notes) fail('could not place the Style in the notes');

    await c.query(`UPDATE stock_ledger SET notes = $2 WHERE id = $1`, [LEDGER_ID, notes]);
    await c.query(
      `INSERT INTO activity_logs (action, target_type, target_id, target_name, details, is_active, created_at, updated_at)
       VALUES ('DATA_CORRECTION', 'STOCK_LEDGER', $1, 'POS-20261020-1159 (BAT-2610)', $2, true, now(), now())`,
      [
        LEDGER_ID,
        `Data correction 2026-12-01: opening-stock packing BAT-2610 (Panther Tyres Ltd, SOC-2026-05644, SPI-FG-SPK-010, 75 CTN / 750 GRS) had no packing style; set Style: ${STYLE}. Notes text only; no quantity or stock movement change. Old notes: ${row.notes}`,
      ],
    );
    console.log('BAT-2610 notes ->', notes);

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
