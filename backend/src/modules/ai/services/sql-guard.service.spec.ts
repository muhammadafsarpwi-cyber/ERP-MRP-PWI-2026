import { SqlGuardService } from './sql-guard.service';
import { extractSqlTableNames, maskSqlLiterals } from '../utils/read-only-sql.util';
import { SchemaCatalog } from '../interfaces/ai-assistant.interface';

/**
 * Security regression tests for the AI SQL guard.
 *
 * These encode the invariants the Text-to-SQL engine depends on. If any of
 * them fails, generated SQL must NOT be executed:
 *   1. read-only: only a single SELECT, no DDL/DML/admin verbs,
 *   2. no comments / stacked statements / dollar-quoted bodies,
 *   3. only allow-listed tables, no system catalogs,
 *   4. LIMIT always enforced,
 *   5. division row-level scoping is fail-closed.
 */

const catalog: SchemaCatalog = {
  schema: 'public',
  generatedAt: new Date().toISOString(),
  divisions: [
    { id: '11111111-1111-4111-8111-111111111111', code: 'SPT', name: 'SPT Division' },
    { id: '22222222-2222-4222-8222-222222222222', code: 'PL', name: 'PL Division' },
  ],
  departments: [],
  tables: [
    {
      name: 'production_entries',
      domain: 'production',
      divisionScoped: true,
      columns: [
        { name: 'id', type: 'uuid', nullable: false },
        { name: 'division_id', type: 'uuid', nullable: false },
        { name: 'entry_date', type: 'timestamp without time zone', nullable: false },
        { name: 'quantity', type: 'numeric', nullable: false },
      ],
      foreignKeys: [{ column: 'division_id', refTable: 'divisions', refColumn: 'id' }],
    },
    {
      name: 'divisions',
      domain: 'organization',
      divisionScoped: false,
      columns: [
        { name: 'id', type: 'uuid', nullable: false },
        { name: 'division_code', type: 'character varying', nullable: false },
        { name: 'name', type: 'character varying', nullable: false },
      ],
      foreignKeys: [],
    },
    {
      name: 'uoms',
      domain: 'items',
      divisionScoped: false,
      columns: [{ name: 'name', type: 'character varying', nullable: false }],
      foreignKeys: [],
    },
  ],
};

const unrestricted = { catalog, allowedDivisionIds: undefined, maxRows: 500 };
const scopedSpt = {
  catalog,
  allowedDivisionIds: ['11111111-1111-4111-8111-111111111111'],
  maxRows: 500,
};

describe('SqlGuardService', () => {
  const guard = new SqlGuardService();

  // ── read-only invariants ──────────────────────────────────────────────────

  it('accepts a plain SELECT and passes it through', () => {
    const result = guard.validate(
      'SELECT division_id, count(*) AS c FROM production_entries GROUP BY division_id',
      unrestricted,
    );
    expect(result.ok).toBe(true);
    expect(result.sql).toContain('production_entries');
  });

  it.each([
    'DELETE FROM production_entries',
    'UPDATE production_entries SET quantity = 0',
    'INSERT INTO production_entries (id) VALUES (1)',
    'DROP TABLE production_entries',
    'TRUNCATE production_entries',
    'CREATE TABLE pwned (id int)',
    'GRANT SELECT ON production_entries TO public',
    'COPY production_entries TO STDOUT',
    'SELECT * INTO new_table FROM production_entries',
    'CALL some_procedure()',
    'VACUUM',
    'SET role admin',
    'REFRESH MATERIALIZED VIEW x',
  ])('rejects write/admin statement: %s', (sql) => {
    expect(guard.validate(sql, unrestricted).ok).toBe(false);
  });

  it('rejects stacked statements (SQL injection classic)', () => {
    const result = guard.validate(
      'SELECT division_id FROM production_entries; DROP TABLE production_entries',
      unrestricted,
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/multiple SQL statements/i);
  });

  it('rejects SQL comments used to hide payloads', () => {
    expect(guard.validate('SELECT division_id FROM production_entries -- x', unrestricted).ok).toBe(false);
    expect(guard.validate('SELECT division_id FROM production_entries /* x */', unrestricted).ok).toBe(false);
  });

  it('rejects dollar-quoted bodies', () => {
    expect(guard.validate('SELECT division_id FROM production_entries $$ pwn $$', unrestricted).ok).toBe(false);
  });

  it('rejects dangerous functions', () => {
    expect(guard.validate('SELECT pg_sleep(60) FROM production_entries', unrestricted).ok).toBe(false);
    expect(guard.validate("SELECT division_id, pg_read_file('/etc/passwd') FROM production_entries", unrestricted).ok).toBe(false);
    expect(guard.validate('SELECT division_id FROM production_entries WHERE 1 = set_config(\'x\',\'y\',false)', unrestricted).ok).toBe(false);
  });

  it('rejects system catalog probing', () => {
    expect(guard.validate('SELECT * FROM pg_catalog.pg_authid', unrestricted).ok).toBe(false);
    expect(guard.validate('SELECT * FROM information_schema.tables', unrestricted).ok).toBe(false);
  });

  it('rejects tables outside the allow-list (incl. sensitive tables)', () => {
    const result = guard.validate('SELECT id FROM erp_users', unrestricted);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/allow-list/);
  });

  it('does NOT false-positive on forbidden words inside string literals', () => {
    // The literal contains "drop table" and "delete" — masking must neutralise it.
    const result = guard.validate(
      "SELECT division_id FROM production_entries WHERE entry_date > '2026-01-01 drop table delete'",
      unrestricted,
    );
    expect(result.ok).toBe(true);
  });

  it('enforces a LIMIT when the model forgot one', () => {
    const result = guard.validate('SELECT division_id FROM production_entries', unrestricted);
    expect(result.ok).toBe(true);
    expect(result.sql).toMatch(/LIMIT 500$/);
  });

  it('keeps an explicit LIMIT', () => {
    const result = guard.validate('SELECT division_id FROM production_entries LIMIT 10', unrestricted);
    expect(result.ok).toBe(true);
    expect(result.sql).not.toMatch(/LIMIT 500/);
  });

  // ── allow-list bypass regressions (audit C3) ─────────────────────────────

  it.each([
    'SELECT d.id FROM divisions d, erp_users u',
    'SELECT d.id FROM divisions d, auth.users u',
    'SELECT x.id FROM divisions x, public.erp_users u',
    'SELECT d.id FROM divisions d , "erp_users" u',
    'SELECT p.division_id FROM production_entries p JOIN ONLY erp_users u ON true',
    'SELECT p.division_id FROM production_entries p, LATERAL (SELECT * FROM erp_users) u',
    'SELECT (SELECT count(*) FROM divisions, erp_users) AS n FROM uoms',
    'WITH x AS (TABLE erp_users) SELECT * FROM x',
    'SELECT * FROM divisions d, pg_stat_activity a',
    'SELECT * FROM erp_sales.customers',
    'SELECT * FROM divisions d, dblink_fdw_x(1) f',
  ])('blocks hidden table/schema reference: %s', (sql) => {
    expect(guard.validate(sql, unrestricted).ok).toBe(false);
  });

  it('still accepts comma joins between allow-listed tables', () => {
    const r = guard.validate('SELECT p.division_id, d.name FROM production_entries p, divisions d WHERE d.id = p.division_id', unrestricted);
    expect(r.ok).toBe(true);
  });

  it('accepts safe set-returning functions and EXTRACT(... FROM ...)', () => {
    const r = guard.validate(
      "SELECT g::date AS day, EXTRACT(MONTH FROM g) AS m FROM generate_series(CURRENT_DATE - 6, CURRENT_DATE, interval '1 day') g LEFT JOIN production_entries p ON p.entry_date::date = g::date",
      unrestricted,
    );
    expect(r.ok).toBe(true);
  });

  // ── division row-level scoping (audit C5: filtered at the source) ─────────

  const SPT = "'11111111-1111-4111-8111-111111111111'";
  const scopedSource = (table: string, col = 'division_id') =>
    `(SELECT * FROM public.${table} WHERE ${col} IN (${SPT}))`;

  it('filters each division-scoped table where it is read', () => {
    const result = guard.validate(
      "SELECT division_id, quantity FROM production_entries WHERE entry_date > '2026-01-01'",
      scopedSpt,
    );
    expect(result.ok).toBe(true);
    expect(result.sql).toContain(`FROM ${scopedSource('production_entries')} AS production_entries WHERE`);
  });

  it('keeps an existing alias when rewriting the source', () => {
    const result = guard.validate('SELECT pe.quantity FROM production_entries pe', scopedSpt);
    expect(result.ok).toBe(true);
    expect(result.sql).toContain(`FROM ${scopedSource('production_entries')} pe`);
  });

  it('no longer needs division_id in the projection (scope cannot be dropped)', () => {
    const result = guard.validate('SELECT quantity FROM production_entries', scopedSpt);
    expect(result.ok).toBe(true);
    expect(result.sql).toContain(scopedSource('production_entries'));
  });

  it('cannot be spoofed by projecting a fake division_id', () => {
    const result = guard.validate(
      "SELECT '11111111-1111-4111-8111-111111111111'::uuid AS division_id, p.* FROM production_entries p",
      scopedSpt,
    );
    expect(result.ok).toBe(true);
    expect(result.sql).toContain(`FROM ${scopedSource('production_entries')} p`);
  });

  it('scopes comma joins, sub-queries and CTE bodies too', () => {
    const result = guard.validate(
      'WITH r AS (SELECT * FROM production_entries) ' +
        'SELECT (SELECT count(*) FROM production_entries x) AS n, r.quantity FROM r, divisions d',
      scopedSpt,
    );
    expect(result.ok).toBe(true);
    const sql = result.sql ?? '';
    expect(sql.split(scopedSource('production_entries')).length - 1).toBe(2);
    expect(sql).toContain(`${scopedSource('divisions', 'id')} d`);
    expect(sql).not.toMatch(/FROM production_entries/);
  });

  it('rewrites ONLY <table> as a unit', () => {
    const result = guard.validate('SELECT quantity FROM ONLY production_entries pe', scopedSpt);
    expect(result.ok).toBe(true);
    expect(result.sql).toContain(`FROM ${scopedSource('production_entries')} pe`);
    expect(result.sql).not.toMatch(/ONLY/);
  });

  it('deny-all scope (empty array) never returns data', () => {
    const result = guard.validate('SELECT division_id FROM production_entries', {
      catalog,
      allowedDivisionIds: [],
      maxRows: 500,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/no division access/i);
  });

  it('rejects a corrupted division scope (non-UUID) instead of interpolating it', () => {
    const result = guard.validate('SELECT division_id FROM production_entries', {
      catalog,
      allowedDivisionIds: ["' OR 1=1 --"],
      maxRows: 500,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/invalid division scope/i);
  });

  it('scopes the divisions dictionary itself by id', () => {
    const result = guard.validate('SELECT id, division_code FROM divisions', scopedSpt);
    expect(result.ok).toBe(true);
    expect(result.sql).toContain(`${scopedSource('divisions', 'id')} AS divisions`);
  });

  it('allows reference-only tables without scoping (no division column exists)', () => {
    const result = guard.validate('SELECT name FROM uoms ORDER BY name', scopedSpt);
    expect(result.ok).toBe(true);
    expect(result.sql).not.toContain('WHERE division_id IN');
  });
});

describe('SqlGuardService — company scope & financial mask (H1, H2)', () => {
  const guard = new SqlGuardService();
  const CO = '55555555-5555-4555-8555-555555555555';
  const cat: SchemaCatalog = {
    ...catalog,
    tables: [
      {
        name: 'items',
        domain: 'items',
        divisionScoped: true,
        companyScoped: true,
        allColumns: ['id', 'company_id', 'division_id', 'item_code', 'cost_price', 'selling_price', 'reorder_level'],
        columns: [],
        foreignKeys: [],
      },
      { name: 'uoms', domain: 'items', divisionScoped: false, companyScoped: false, allColumns: ['id', 'name'], columns: [], foreignKeys: [] },
    ],
  };

  it('filters company-scoped tables to the caller company even when divisions are unrestricted', () => {
    const r = guard.validate('SELECT item_code FROM items', { catalog: cat, allowedDivisionIds: undefined, maxRows: 500, companyId: CO });
    expect(r.ok).toBe(true);
    expect(r.sql).toContain(`(SELECT * FROM public.items WHERE company_id = '${CO}') AS items`);
  });

  it('combines company and division filters', () => {
    const r = guard.validate('SELECT i.item_code FROM items i', {
      catalog: cat, allowedDivisionIds: ['11111111-1111-4111-8111-111111111111'], maxRows: 500, companyId: CO,
    });
    expect(r.sql).toContain(`WHERE company_id = '${CO}' AND division_id IN ('11111111-1111-4111-8111-111111111111')) i`);
  });

  it('rejects a non-UUID company id', () => {
    const r = guard.validate('SELECT item_code FROM items', { catalog: cat, allowedDivisionIds: undefined, maxRows: 500, companyId: "x' OR 1=1" });
    expect(r.ok).toBe(false);
  });

  it('projects only non-financial columns when masking, so SELECT * cannot reach prices', () => {
    const r = guard.validate('SELECT * FROM items', { catalog: cat, allowedDivisionIds: undefined, maxRows: 500, maskFinancial: true });
    expect(r.ok).toBe(true);
    expect(r.sql).toContain('(SELECT id, company_id, division_id, item_code, reorder_level FROM public.items) AS items');
    expect(r.sql).not.toMatch(/cost_price|selling_price/);
  });

  it('leaves tables without money columns or scope untouched', () => {
    const r = guard.validate('SELECT name FROM uoms', { catalog: cat, allowedDivisionIds: undefined, maxRows: 500, maskFinancial: true, companyId: CO });
    expect(r.sql).toMatch(/^SELECT name FROM uoms/);
  });
});

describe('maskSqlLiterals', () => {
  it('neutralises string literals, quoted identifiers and dollar blocks', () => {
    expect(maskSqlLiterals("SELECT 'drop table x' FROM t")).toBe("SELECT '' FROM t");
    expect(maskSqlLiterals('SELECT "delete" FROM t')).toBe('SELECT "x" FROM t');
    expect(maskSqlLiterals('SELECT $$ delete $$ FROM t')).toBe("SELECT '' FROM t");
  });
});

describe('extractSqlTableNames', () => {
  it('collects FROM/JOIN targets and skips CTEs and subqueries', () => {
    const masked = maskSqlLiterals(
      'WITH recent AS (SELECT * FROM production_entries) SELECT * FROM recent JOIN divisions ON 1 = 1',
    );
    expect(extractSqlTableNames(masked).sort()).toEqual(['divisions', 'production_entries']);
  });

  it('collects comma-joined, ONLY and schema-qualified tables, but not EXTRACT/IS DISTINCT FROM', () => {
    expect(
      extractSqlTableNames(
        'SELECT EXTRACT(YEAR FROM a.d), a.x IS DISTINCT FROM b.y FROM a, public.b JOIN ONLY c ON true, d',
      ).sort(),
    ).toEqual(['a', 'b', 'c', 'd']);
  });
});
