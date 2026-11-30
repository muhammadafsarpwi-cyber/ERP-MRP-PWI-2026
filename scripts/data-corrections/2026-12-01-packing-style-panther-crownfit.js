/**
 * Data correction: packing style of two historical batches (FGR Available / Sales Delivery / WhatsApp).
 *
 * 1. Panther Tyres Ltd, SOC-2026-05644, SPI-FG-SPK-010
 *    Opening-stock batch BAT-2611 (stock_ledger POS-20261102-1132, 67 CTN / 670 GRS,
 *    shifted from Safety Stock on 2026-10-31) was saved without a "Style:", so it shows
 *    as "Not recorded". It is set to "Customer Branded Printed Bag", which merges it with
 *    the 8 CTN already in that style: one row of 75 CTN / 750 GRS.
 *
 * 2. CROWN FIT PAKISTAN, SOC-2026-05831, SPI-FG-SPK-002
 *    Packing PE-2026-04447 (PKG-2026-1001, 22 CTN / 220 GRS, 2026-11-27) was recorded as
 *    "Plain White Poly Bag (Without Sticker)". It is set to "Customer Branded Printed Bag",
 *    which merges it with the 123 CTN already in that style: one row of 145 CTN / 1,450 GRS.
 *
 * Only the remarks / notes text changes. No quantity, stock movement, balance, SOC or
 * delivery is touched. Each change writes a DATA_CORRECTION row in activity_logs with
 * the old text, so it can be reversed.
 *
 * Applied 2026-12-01: both DATA_CORRECTION rows written, stock unchanged. Running it
 * again fails its preconditions (the styles are already set), so it cannot apply twice.
 *
 * Usage (from backend/; NODE_PATH lets the script use the backend's pg and dotenv):
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-01-packing-style-panther-crownfit.js           # dry run
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-01-packing-style-panther-crownfit.js --apply   # commit
 */
require('dotenv').config({ path: require('path').join(process.cwd(), '.env') });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const STYLE = 'Customer Branded Printed Bag';

const PANTHER_LEDGER_ID = '200c8fe4-acc0-4d49-aa6f-ee3c840eca66'; // stock_ledger POS-20261102-1132, BAT-2611
const CROWN_ENTRY_ID = '9910f681-d4e8-4e3b-8673-820500a36476'; // production_entries PE-2026-04447, PKG-2026-1001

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

    // ---------- 1. Panther Tyres: BAT-2611 opening stock ----------
    const pl = (
      await c.query(
        `SELECT sl.id, sl.reference_number, sl.reference_type, sl.direction, sl.quantity::float AS qty, sl.notes, i.item_code
           FROM stock_ledger sl JOIN items i ON i.id = sl.item_id
          WHERE sl.id = $1 FOR UPDATE OF sl`,
        [PANTHER_LEDGER_ID],
      )
    ).rows[0];
    if (!pl) fail('Panther stock_ledger row not found');
    if (pl.item_code !== 'SPI-FG-SPK-010') fail(`Panther row item is ${pl.item_code}`);
    if (pl.reference_number !== 'POS-20261102-1132' || pl.reference_type !== 'PRODUCTION_ITEM_OPEN_STOCK' || pl.direction !== 'IN')
      fail('Panther row is not opening stock POS-20261102-1132 (IN)');
    if (pl.qty !== 96480) fail(`Panther row quantity is ${pl.qty}, expected 96480 PCS (670 GRS)`);
    if (!/SOC:\s*SOC-2026-05644/i.test(pl.notes) || !/Batch:\s*BAT-2611/i.test(pl.notes) || !/Cartons:\s*67\b/.test(pl.notes))
      fail('Panther row notes are not SOC-2026-05644 / BAT-2611 / 67 CTN');
    if (/Style:/i.test(pl.notes)) fail('Panther row already has a Style');
    const pantherNotes = pl.notes.replace(/Cartons:\s*67\b/, `Style: ${STYLE} | Cartons: 67`);
    if (pantherNotes === pl.notes) fail('could not place the Style in the Panther notes');

    await c.query(`UPDATE stock_ledger SET notes = $2 WHERE id = $1`, [PANTHER_LEDGER_ID, pantherNotes]);
    await c.query(
      `INSERT INTO activity_logs (action, target_type, target_id, target_name, details, is_active, created_at, updated_at)
       VALUES ('DATA_CORRECTION', 'STOCK_LEDGER', $1, $2, $3, true, now(), now())`,
      [
        PANTHER_LEDGER_ID,
        'POS-20261102-1132 (BAT-2611)',
        `Data correction 2026-12-01: opening-stock packing BAT-2611 (Panther Tyres Ltd, SOC-2026-05644, SPI-FG-SPK-010, 67 CTN / 670 GRS) had no packing style; set Style: ${STYLE}. Notes text only; no quantity or stock movement change. Old notes: ${pl.notes}`,
      ],
    );

    // ---------- 2. Crown Fit: PE-2026-04447 / PKG-2026-1001 ----------
    const pe = (
      await c.query(
        `SELECT pe.id, pe.entry_number, pe.actual_quantity::float AS qty, pe.is_active, pe.remarks, i.item_code
           FROM production_entries pe JOIN items i ON i.id = pe.item_id
          WHERE pe.id = $1 FOR UPDATE OF pe`,
        [CROWN_ENTRY_ID],
      )
    ).rows[0];
    if (!pe) fail('Crown Fit production entry not found');
    if (pe.entry_number !== 'PE-2026-04447' || pe.item_code !== 'SPI-FG-SPK-002' || !pe.is_active)
      fail('Crown Fit entry is not active PE-2026-04447 / SPI-FG-SPK-002');
    if (pe.qty !== 31680) fail(`Crown Fit entry quantity is ${pe.qty}, expected 31680 PCS (220 GRS)`);
    const OLD_STYLE = 'Style: Plain White Poly Bag (Without Sticker)';
    if (!pe.remarks.includes('Batch: PKG-2026-1001') || !pe.remarks.includes('SOC: SOC-2026-05831') || !pe.remarks.includes(OLD_STYLE))
      fail('Crown Fit remarks are not PKG-2026-1001 / SOC-2026-05831 / Plain White Poly Bag');
    const crownRemarks = pe.remarks.replace(OLD_STYLE, `Style: ${STYLE}`);

    await c.query(`UPDATE production_entries SET remarks = $2, updated_at = now() WHERE id = $1`, [CROWN_ENTRY_ID, crownRemarks]);
    await c.query(
      `INSERT INTO activity_logs (action, target_type, target_id, target_name, details, is_active, created_at, updated_at)
       VALUES ('DATA_CORRECTION', 'PRODUCTION_ENTRY', $1, 'PE-2026-04447', $2, true, now(), now())`,
      [
        CROWN_ENTRY_ID,
        `Data correction 2026-12-01: packing PKG-2026-1001 (CROWN FIT PAKISTAN, SOC-2026-05831, SPI-FG-SPK-002, 22 CTN / 220 GRS) packing style Plain White Poly Bag (Without Sticker) -> ${STYLE}. Remarks text only; no quantity or stock movement change. Old remarks: ${pe.remarks}`,
      ],
    );

    console.log('Panther BAT-2611 notes ->', pantherNotes);
    console.log('Crown Fit PE-2026-04447 remarks ->', crownRemarks);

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
