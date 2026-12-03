/**
 * Data correction 2026-12-03: remove testing Maintenance Job Cards.
 *
 * Dry run (default) prints:
 *   - job cards and child rows by month (Sep / Oct / Nov / Dec 2026)
 *   - every table / column that references maintenance_job_cards
 *   - live Store Issue Notes (SIN) and GL journals linked to the cards
 *   - machines held in MAINTENANCE only by these cards
 *
 * --apply runs ONE transaction:
 *   1. refuses to continue if any live (non-reversed) Store SIN or GL journal
 *      is linked to a job card being removed (stock / ledger would be orphaned)
 *   2. clears nullable references (component runs, PM schedules) to the cards
 *   3. deletes child rows (parts, work logs, status history, technicians,
 *      attachments) and then the job cards
 *   4. resets machines left in MAINTENANCE only by those cards to ACTIVE
 *   5. writes a DATA_CORRECTION row in activity_logs with the exact counts
 *   6. verifies: 0 job cards remain in scope, 0 open breakdown cards
 *
 * Usage (from backend/):
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-03-maintenance-test-job-cards-cleanup.js           # dry run
 *   NODE_PATH=./node_modules node ../scripts/data-corrections/2026-12-03-maintenance-test-job-cards-cleanup.js --apply   # commit
 */
require('dotenv').config({ path: require('path').join(process.cwd(), '.env') });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
/** Scope: every job card created before this instant (all existing testing cards). */
const CUTOFF = '2026-12-04T00:00:00+05:00';

async function main() {
  const c = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  });
  await c.connect();
  const q = async (sql, params = []) => (await c.query(sql, params)).rows;

  console.log(`Mode: ${APPLY ? 'APPLY' : 'DRY RUN'}   Scope: job cards created before ${CUTOFF}`);

  // ---- references to maintenance_job_cards (discovered, not guessed)
  const refs = await q(`
    SELECT tc.table_name, kcu.column_name, c2.is_nullable
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
      JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      JOIN information_schema.columns c2
        ON c2.table_schema = tc.table_schema AND c2.table_name = tc.table_name AND c2.column_name = kcu.column_name
     WHERE tc.constraint_type = 'FOREIGN KEY' AND ccu.table_name = 'maintenance_job_cards'
       AND tc.table_schema = 'public'
     ORDER BY 1, 2`);
  // Columns that hold a job card id without a foreign key.
  const loose = await q(`
    SELECT table_name, column_name, is_nullable FROM information_schema.columns
     WHERE table_schema = 'public'
       AND column_name IN ('job_card_id', 'maintenance_job_card_id', 'pm_job_card_id', 'generated_job_card_id')
       AND table_name <> 'maintenance_job_cards'`);
  const allRefs = [...refs];
  for (const l of loose) if (!allRefs.some((r) => r.table_name === l.table_name && r.column_name === l.column_name)) allRefs.push(l);

  const scopeSql = `SELECT id FROM maintenance_job_cards WHERE created_at < $1::timestamptz`;

  // ---- breakdown by month
  const byMonth = await q(`
    SELECT TO_CHAR(created_at, 'YYYY-MM') AS month,
           COUNT(*)::int AS job_cards,
           COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS live,
           COUNT(*) FILTER (WHERE current_status NOT IN ('CLOSED','APPROVED','CANCELLED','REJECTED') AND deleted_at IS NULL)::int AS open,
           COUNT(*) FILTER (WHERE maintenance_type IN ('BREAKDOWN','EMERGENCY') AND current_status NOT IN ('CLOSED','APPROVED','CANCELLED','REJECTED') AND deleted_at IS NULL)::int AS open_breakdown
      FROM maintenance_job_cards WHERE created_at < $1::timestamptz
     GROUP BY 1 ORDER BY 1`, [CUTOFF]);
  console.log('\nJob cards by month:');
  console.table(byMonth);

  console.log('\nRows referencing these job cards:');
  const refCounts = [];
  for (const r of allRefs) {
    const [{ n }] = await q(`SELECT COUNT(*)::int AS n FROM "${r.table_name}" WHERE "${r.column_name}" IN (${scopeSql})`, [CUTOFF]);
    refCounts.push({ table: r.table_name, column: r.column_name, nullable: r.is_nullable, rows: n });
  }
  console.table(refCounts);

  // ---- live Store SINs / GL journals linked to the cards
  const sinRef = allRefs.find((r) => r.table_name === 'material_issues');
  let liveSins = [];
  if (sinRef) {
    liveSins = await q(`
      SELECT mi.id, mi.issue_number, mi.status
        FROM material_issues mi
       WHERE mi."${sinRef.column_name}" IN (${scopeSql})
         AND mi.deleted_at IS NULL
         AND UPPER(COALESCE(mi.status, '')) NOT IN ('CANCELLED', 'REVERSED', 'VOID', 'DRAFT', 'REJECTED')`, [CUTOFF]);
  }
  const partSinCols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_name = 'maintenance_job_card_parts' AND column_name IN ('material_issue_id', 'store_issue_id')`)).map((r) => r.column_name);
  for (const col of partSinCols) {
    const rows = await q(`
      SELECT DISTINCT mi.id, mi.issue_number, mi.status
        FROM maintenance_job_card_parts p
        JOIN material_issues mi ON mi.id = p."${col}"
       WHERE p.job_card_id IN (${scopeSql}) AND p.deleted_at IS NULL AND mi.deleted_at IS NULL
         AND UPPER(COALESCE(mi.status, '')) NOT IN ('CANCELLED', 'REVERSED', 'VOID', 'DRAFT', 'REJECTED')`, [CUTOFF]);
    for (const r of rows) if (!liveSins.some((x) => x.id === r.id)) liveSins.push(r);
  }
  const glRefTables = allRefs.filter((r) => /journal|gl_/i.test(r.table_name));
  let liveGl = 0;
  for (const r of glRefTables) {
    const [{ n }] = await q(`SELECT COUNT(*)::int AS n FROM "${r.table_name}" WHERE "${r.column_name}" IN (${scopeSql})`, [CUTOFF]);
    liveGl += n;
  }
  const glBySource = (await q(`SELECT to_regclass('public.journal_entries') AS t`))[0].t
    ? await q(`SELECT COUNT(*)::int AS n FROM journal_entries WHERE source_id::text IN (SELECT id::text FROM maintenance_job_cards WHERE created_at < $1::timestamptz)`, [CUTOFF]).catch(() => [{ n: 0 }])
    : [{ n: 0 }];
  liveGl += glBySource[0].n;
  console.log(`\nLive Store SINs linked: ${liveSins.length}${liveSins.length ? ' -> ' + liveSins.map((s) => `${s.issue_number} (${s.status})`).join(', ') : ''}`);
  console.log(`GL journal rows linked: ${liveGl}`);

  // ---- machines held in MAINTENANCE only by these cards
  const machines = await q(`
    SELECT m.id, m.machine_code
      FROM machines m
     WHERE m.status = 'MAINTENANCE'
       AND EXISTS (SELECT 1 FROM maintenance_job_cards jc WHERE jc.machine_id = m.id AND jc.created_at < $1::timestamptz)
       AND NOT EXISTS (SELECT 1 FROM maintenance_job_cards jc WHERE jc.machine_id = m.id AND jc.created_at >= $1::timestamptz
                         AND jc.deleted_at IS NULL AND jc.current_status NOT IN ('CLOSED','APPROVED','CANCELLED','REJECTED'))`, [CUTOFF]);
  console.log(`Machines in MAINTENANCE only because of these cards: ${machines.length}${machines.length ? ' -> ' + machines.map((m) => m.machine_code).join(', ') : ''}`);

  const [{ total }] = await q(`SELECT COUNT(*)::int AS total FROM maintenance_job_cards WHERE created_at < $1::timestamptz`, [CUTOFF]);
  console.log(`\nJob cards in scope: ${total}`);

  if (!APPLY) {
    console.log('\nDry run only. Nothing was changed. Re-run with --apply to commit.');
    await c.end();
    return;
  }
  if (liveSins.length || liveGl) {
    console.error('\nABORTED: live Store SINs or GL journals are linked to these job cards. Reverse them first; nothing was changed.');
    await c.end();
    process.exit(2);
  }

  await c.query('BEGIN');
  try {
    const ids = (await q(scopeSql, [CUTOFF])).map((r) => r.id);
    const deleted = {};
    // Nullable references are cleared; required ones (child rows) are deleted.
    const nullable = refCounts.filter((r) => r.nullable === 'YES' && r.rows > 0 && !/^maintenance_job_card_/.test(r.table));
    for (const r of nullable) {
      const res = await c.query(`UPDATE "${r.table}" SET "${r.column}" = NULL WHERE "${r.column}" = ANY($1::uuid[])`, [ids]);
      deleted[`${r.table}.${r.column} cleared`] = res.rowCount;
    }
    const children = refCounts.filter((r) => !(r.nullable === 'YES' && !/^maintenance_job_card_/.test(r.table)));
    for (const r of children) {
      const res = await c.query(`DELETE FROM "${r.table}" WHERE "${r.column}" = ANY($1::uuid[])`, [ids]);
      deleted[r.table] = (deleted[r.table] || 0) + res.rowCount;
    }
    const jc = await c.query(`DELETE FROM maintenance_job_cards WHERE id = ANY($1::uuid[])`, [ids]);
    deleted.maintenance_job_cards = jc.rowCount;

    const mres = await c.query(
      `UPDATE machines SET status = 'ACTIVE', updated_at = NOW() WHERE id = ANY($1::uuid[]) AND status = 'MAINTENANCE'`,
      [machines.map((m) => m.id)],
    );
    deleted.machines_reset_to_active = mres.rowCount;

    await c.query(
      `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details)
       VALUES (NULL, NULL, 'DATA_CORRECTION', 'maintenance_job_cards', 'bulk', 'Testing job card cleanup 2026-12-03', $1)`,
      [`Removed ${jc.rowCount} testing maintenance job card(s) created before ${CUTOFF}, with child rows: ${JSON.stringify(deleted)}. Machines reset to ACTIVE: ${machines.map((m) => m.machine_code).join(', ') || 'none'}. No live Store SIN or GL journal was linked.`],
    );

    const [{ left }] = await q(`SELECT COUNT(*)::int AS left FROM maintenance_job_cards WHERE created_at < $1::timestamptz`, [CUTOFF]);
    const [{ openBd }] = await q(`SELECT COUNT(*)::int AS "openBd" FROM maintenance_job_cards WHERE deleted_at IS NULL AND maintenance_type IN ('BREAKDOWN','EMERGENCY') AND current_status NOT IN ('CLOSED','APPROVED','CANCELLED','REJECTED')`);
    if (left !== 0 || openBd !== 0) throw new Error(`Verification failed: ${left} card(s) left in scope, ${openBd} open breakdown card(s).`);

    await c.query('COMMIT');
    console.log('\nCOMMITTED:');
    console.table(Object.entries(deleted).map(([k, v]) => ({ item: k, rows: v })));
  } catch (err) {
    await c.query('ROLLBACK');
    console.error('\nROLLED BACK - nothing was changed:', err.message);
    process.exitCode = 1;
  }

  const [{ inMaint }] = await q(`SELECT COUNT(*)::int AS "inMaint" FROM machines WHERE status = 'MAINTENANCE' AND is_active = true`);
  const [{ cards }] = await q(`SELECT COUNT(*)::int AS cards FROM maintenance_job_cards`);
  console.log(`\nAfter: job cards in table = ${cards}, active machines still in MAINTENANCE = ${inMaint}`);
  await c.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
