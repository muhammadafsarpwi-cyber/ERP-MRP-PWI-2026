/**
 * Data correction: SOC-2026-05870 / DN-2026-00097 line 1 booked as the wrong item.
 *
 * Finding (2026-11-29 Sales audit):
 *   SOC-2026-05870 (AINEY CABLES) orders 2,500 M of CCD-FGR-001 (5 MM) and 2,500 M of
 *   CCD-FGR-002 (6 MM). DN-2026-00094 and DN-2026-00097 each shipped 2,500 M of 5 MM, so
 *   5 MM shows 5,000 M shipped and 6 MM shows 0, yet the order is marked Delivered.
 *   Neither delivery is invoiced, so the customer ledger and GL are not affected.
 *
 * This script re-books DN-2026-00097 line 1 from 5 MM to 6 MM, exactly as the
 * delivery-confirm service would have posted it:
 *   - stock_ledger: IN 2,500 M CCD-FGR-001 (RETURN_IN) and OUT 2,500 M CCD-FGR-002 (SALES_DELIVERY),
 *     referenced to DN-2026-00097, dated like the original posting (2026-11-12)
 *   - inventory_balances: +2,500 on the unbatched 5 MM row; -2,500 on the positive 6 MM batch row
 *     (the confirm service skips the 6 MM unbatched row because it is negative)
 *   - DN line 1: item -> CCD-FGR-002, description "6 MM ..."; unit price kept unless --price is given
 *   - SOC lines: 5 MM shipped 5,000 -> 2,500; 6 MM shipped 0 -> 2,500 (status Delivered)
 *   - activity_logs: DATA_CORRECTION entry
 *
 * ONLY run this if dispatch confirms 6 MM physically left on gate pass GP-14781.
 * If 5 MM really was shipped, do NOT run it: instead raise the SOC 5 MM line to 5,000 M
 * with an Admin Override Edit (the order then returns to Processing because 6 MM is unshipped).
 *
 * Usage (from backend/):
 *   node ../scripts/data-corrections/2026-11-29-soc-05870-dn-00097-item.js            # dry run, rolls back
 *   node ../scripts/data-corrections/2026-11-29-soc-05870-dn-00097-item.js --apply    # commit
 *   add --price=33.5 to also re-price the line (DN header totals are recalculated)
 */
require('dotenv').config({ path: require('path').join(process.cwd(), '.env') });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const priceArg = process.argv.find((a) => a.startsWith('--price='));
const NEW_PRICE = priceArg ? Number(priceArg.split('=')[1]) : null;

const IDS = {
  order: null, // resolved from order number
  delivery: 'c2d52725-7c45-424d-8a6e-550f351922d5', // DN-2026-00097
  dnLine: '6caf399b-04a6-4bd6-b50d-06e27e7749bb', // DN-2026-00097 line 1
  item5mm: '7e589213-a030-45f4-b1d4-b35de80b36fe', // CCD-FGR-001
  item6mm: 'c3315b65-eab0-43de-91ef-1a6af2c6e8f9', // CCD-FGR-002
  socLine5mm: 'fbe94a2c-7756-48b5-bdd0-ba63b12a6bef',
  socLine6mm: '232c38fa-f869-4277-a3bd-2c604e1af104',
  warehouse: 'c7735271-bc28-48ce-8f17-bf6241eb6b5a', // CCD FG Dispatch Warehouse
  bal5mmUnbatched: 'ea07f10a-ecd2-47ed-b22c-d8c51be7d526',
  bal6mmBatch: '4e2f4be3-c01f-43e4-af5b-d19251e9dfb4',
  uomM: 'af53fc03-7034-4cec-b5cd-463859d78a7e',
};
const QTY = 2500;
const TX_DATE = '2026-11-12';

function fail(msg) {
  throw new Error(`PRECONDITION FAILED: ${msg}. Nothing was changed.`);
}

async function snapshot(c, label) {
  const r = await c.query(
    `SELECT 'SOC '||it.item_code AS what, i.quantity::float AS qty, i.shipped_quantity::float AS shipped, i.status
       FROM erp_sales.sales_order_items i JOIN items it ON it.id=i.item_id WHERE i.id = ANY($1)
     UNION ALL
     SELECT 'DN-00097 L1 '||it.item_code, dl.quantity::float, dl.unit_price::float, dl.description
       FROM erp_sales.sales_delivery_lines dl JOIN items it ON it.id=dl.item_id WHERE dl.id=$2
     UNION ALL
     SELECT 'DN-00097 total', d.subtotal::float, d.total_amount::float, d.status FROM erp_sales.sales_deliveries d WHERE d.id=$3
     UNION ALL
     SELECT 'BAL '||it.item_code||' (on_hand / available)', b.on_hand::float, b.available::float, CASE WHEN b.batch_id IS NULL THEN 'unbatched' ELSE 'batch' END
       FROM inventory_balances b JOIN items it ON it.id=b.item_id WHERE b.id = ANY($4)`,
    [[IDS.socLine5mm, IDS.socLine6mm], IDS.dnLine, IDS.delivery, [IDS.bal5mmUnbatched, IDS.bal6mmBatch]],
  );
  console.log(`\n--- ${label} ---`);
  console.table(r.rows);
}

(async () => {
  const c = new Client({
    host: process.env.DB_HOST,
    port: +process.env.DB_PORT,
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
    ssl: { rejectUnauthorized: false },
  });
  await c.connect();
  try {
    await c.query('BEGIN');

    // ---- Preconditions (row-locked) --------------------------------------
    const line = (await c.query(
      `SELECT dl.*, d.company_id, d.status AS dn_status, d.delivery_number
         FROM erp_sales.sales_delivery_lines dl JOIN erp_sales.sales_deliveries d ON d.id=dl.delivery_id
        WHERE dl.id=$1 FOR UPDATE OF dl, d`, [IDS.dnLine])).rows[0];
    if (!line) fail('DN-2026-00097 line 1 not found');
    if (line.item_id !== IDS.item5mm) fail('DN-2026-00097 line 1 is no longer CCD-FGR-001 (already corrected?)');
    if (Number(line.quantity) !== QTY) fail(`DN line quantity is ${line.quantity}, expected ${QTY}`);
    if (line.dn_status !== 'CONFIRMED') fail(`DN status is ${line.dn_status}`);

    const inv = await c.query(
      `SELECT invoice_no FROM erp_sales.sales_invoices WHERE sales_delivery_id=$1 AND deleted_at IS NULL AND status<>'Cancelled'`,
      [IDS.delivery]);
    if (inv.rows.length) fail(`DN-2026-00097 is now invoiced (${inv.rows.map((r) => r.invoice_no).join(', ')}); correct the invoice first`);

    const soc = (await c.query(
      `SELECT id, item_id, shipped_quantity::float AS shipped, sales_order_id FROM erp_sales.sales_order_items WHERE id = ANY($1) FOR UPDATE`,
      [[IDS.socLine5mm, IDS.socLine6mm]])).rows;
    const s5 = soc.find((r) => r.id === IDS.socLine5mm);
    const s6 = soc.find((r) => r.id === IDS.socLine6mm);
    if (!s5 || !s6) fail('SOC-2026-05870 lines not found');
    if (s5.shipped !== 5000 || s6.shipped !== 0) fail(`SOC shipped is 5MM=${s5.shipped}, 6MM=${s6.shipped}; expected 5000 / 0`);
    IDS.order = s5.sales_order_id;

    const bal = (await c.query(
      `SELECT id, on_hand::float, reserved::float FROM inventory_balances WHERE id = ANY($1) FOR UPDATE`,
      [[IDS.bal5mmUnbatched, IDS.bal6mmBatch]])).rows;
    const b6 = bal.find((r) => r.id === IDS.bal6mmBatch);
    if (!b6 || b6.on_hand < QTY) fail(`6 MM batch balance ${b6 ? b6.on_hand : 'missing'} < ${QTY}`);

    await snapshot(c, 'BEFORE');

    // ---- Stock ledger -----------------------------------------------------
    const note = 'Data correction 2026-11-29: DN-2026-00097 line 1 re-booked from CCD-FGR-001 (5 MM) to CCD-FGR-002 (6 MM)';
    await c.query(
      `INSERT INTO stock_ledger (company_id, transaction_type, transaction_date, item_id, warehouse_id, quantity, uom_id, direction,
                                 reference_type, reference_id, reference_number, notes)
       VALUES ($1,'RETURN_IN',$2,$3,$4,$5,$6,'IN','SALES_DELIVERY',$7,'DN-2026-00097',$8),
              ($1,'SALES_DELIVERY',$2,$9,$4,$5,$6,'OUT','SALES_DELIVERY',$7,'DN-2026-00097',$8)`,
      [line.company_id, TX_DATE, IDS.item5mm, IDS.warehouse, QTY, IDS.uomM, IDS.delivery, note, IDS.item6mm]);

    // ---- Balances ---------------------------------------------------------
    await c.query(
      `UPDATE inventory_balances SET on_hand = on_hand + $2, available = available + $2, updated_at = now() WHERE id=$1`,
      [IDS.bal5mmUnbatched, QTY]);
    await c.query(
      `UPDATE inventory_balances
          -- available is lowered by the same amount (not recomputed) so the existing
          -- netting of the negative unbatched 6 MM row (-3,171) is preserved
          SET on_hand = on_hand - $2,
              available = available - $2,
              updated_at = now()
        WHERE id=$1`,
      [IDS.bal6mmBatch, QTY]);

    // ---- Delivery line (+ header totals when re-priced) ------------------
    const newDesc = String(line.description).replace(/^5 MM PVC 2P Outer Casing/, '6 MM PVC 2P Outer Casing');
    if (NEW_PRICE != null) {
      const taxPct = Number(line.unit_price) * QTY > 0
        ? (Number(line.tax_amount || 0) / (Number(line.unit_price) * QTY))
        : 0.18;
      const sub = Math.round(NEW_PRICE * QTY * 100) / 100;
      const tax = Math.round(sub * taxPct * 100) / 100;
      await c.query(
        `UPDATE erp_sales.sales_delivery_lines SET item_id=$2, description=$3, unit_price=$4, tax_amount=$5, line_total=$6 WHERE id=$1`,
        [IDS.dnLine, IDS.item6mm, newDesc, NEW_PRICE, tax, Math.round((sub + tax) * 100) / 100]);
      await c.query(
        `UPDATE erp_sales.sales_deliveries d SET
            subtotal = x.sub, tax_amount = x.tax, total_amount = x.tot, updated_at = now()
           FROM (SELECT SUM(quantity*unit_price) sub, SUM(tax_amount) tax, SUM(line_total) tot
                   FROM erp_sales.sales_delivery_lines WHERE delivery_id=$1) x
          WHERE d.id=$1`, [IDS.delivery]);
    } else {
      await c.query(`UPDATE erp_sales.sales_delivery_lines SET item_id=$2, description=$3 WHERE id=$1`,
        [IDS.dnLine, IDS.item6mm, newDesc]);
    }

    // ---- SOC shipped quantities -------------------------------------------
    await c.query(`UPDATE erp_sales.sales_order_items SET shipped_quantity = shipped_quantity - $2, status='Delivered' WHERE id=$1`,
      [IDS.socLine5mm, QTY]);
    await c.query(`UPDATE erp_sales.sales_order_items SET shipped_quantity = shipped_quantity + $2, status='Delivered' WHERE id=$1`,
      [IDS.socLine6mm, QTY]);

    // ---- Audit ------------------------------------------------------------
    await c.query(
      `INSERT INTO activity_logs (action, target_type, target_id, target_name, details)
       VALUES ('DATA_CORRECTION','SALES_DELIVERY',$1,'DN-2026-00097',$2)`,
      [IDS.delivery, `${note}. Stock: +${QTY} M CCD-FGR-001, -${QTY} M CCD-FGR-002. SOC-2026-05870 shipped: 5 MM 5000->2500, 6 MM 0->2500.` +
        (NEW_PRICE != null ? ` Line re-priced ${line.unit_price} -> ${NEW_PRICE}.` : ' Unit price unchanged.')]);

    await snapshot(c, APPLY ? 'AFTER (committed)' : 'AFTER (dry run, will be rolled back)');

    if (APPLY) {
      await c.query('COMMIT');
      console.log('\nCOMMITTED.');
    } else {
      await c.query('ROLLBACK');
      console.log('\nDRY RUN: rolled back. Re-run with --apply to commit.');
    }
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    console.error(`\n${e.message}`);
    process.exitCode = 1;
  } finally {
    await c.end();
  }
})();
