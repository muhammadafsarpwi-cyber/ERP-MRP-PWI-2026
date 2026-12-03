import { Injectable, Logger } from '@nestjs/common';
import { CatalogTable, SchemaCatalog, SqlValidationResult } from '../interfaces/ai-assistant.interface';
import { validateReadOnlySql } from '../utils/read-only-sql.util';
import { findTableRefs } from '../utils/sql-table-refs.util';
import { isFinancialColumn } from '../ai-financial-mask';

/** Quote a column name for the masked projection (plain names stay bare). */
const quoteIdent = (name: string): string =>
  /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;

/**
 * SQL GUARD — application-side defense layer for AI-generated SQL.
 *
 * Delegates the read-only/keyword/allow-list validation to the pure utility
 * `utils/read-only-sql.util.ts` and adds the ERP-specific layer this engine
 * cannot live without: FAIL-CLOSED DIVISION ROW-LEVEL SCOPING.
 *
 * When a caller only has access to a subset of divisions (SPT / PL / City-CT …),
 * every division-scoped table the SQL reads is replaced by a derived table
 * pre-filtered to the caller's allow-list — no matter what WHERE or SELECT
 * list the LLM wrote (see applyDivisionScope).
 *
 * SECURITY ALERTS: every blocked statement is logged at `warn` level with a
 * `[SECURITY]` marker, the violation category, the caller context and the SQL
 * snippet — so blocked injection attempts are visible in log aggregation.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Plain lowercase identifiers only — anything else is never interpolated into SQL. */
const SAFE_IDENT_RE = /^[a-z_][a-z0-9_]*$/;

export interface SqlGuardContext {
  catalog: SchemaCatalog;
  /** `undefined` = unrestricted (admin). `[]` = deny-all. Otherwise: allowed division UUIDs. */
  allowedDivisionIds: string[] | undefined;
  maxRows: number;
  /** Optional caller context (user id / email) included in security alerts. */
  actor?: { userId?: string; email?: string };
  /**
   * Caller's company (tenant). When set, every company-scoped relation is
   * filtered to `company_id = '<companyId>'` at its source.
   */
  companyId?: string;
  /**
   * When true, every relation is projected without its financial columns
   * (see ai-financial-mask.ts), so masked values are unreachable.
   */
  maskFinancial?: boolean;
}

@Injectable()
export class SqlGuardService {
  private readonly logger = new Logger(SqlGuardService.name);

  /**
   * Validate + division-scope a piece of LLM-generated SQL.
   * Returns `ok: false` with a reason the orchestrator can feed back to the
   * LLM (self-repair), or `ok: true` with the FINAL executable SQL.
   */
  validate(sqlRaw: string, ctx: SqlGuardContext): SqlValidationResult {
    // ── Layer 3a: generic read-only validation (pure utility) ───────────────
    const allowedTables = new Set(ctx.catalog.tables.map((t) => t.name.toLowerCase()));
    const base = validateReadOnlySql(sqlRaw, {
      allowedTables,
      allowedSchema: ctx.catalog.schema,
      maxRows: ctx.maxRows,
    });

    if (!base.ok || !base.sql) {
      this.alert('READ_ONLY_VIOLATION', base.violation ?? 'unknown', base.reason ?? '', sqlRaw, ctx);
      return { ok: false, reason: base.reason };
    }

    // ── Layer 3b: ERP division row-level scoping (fail-closed) ──────────────
    const scoped = this.applyDivisionScope(base.sql, ctx);
    if (!scoped.ok) {
      this.alert('DIVISION_SCOPE_VIOLATION', 'scope', scoped.reason ?? '', sqlRaw, ctx);
      return scoped;
    }
    return scoped;
  }

  /**
   * Fail-closed row + column scoping, applied AT THE SOURCE.
   *
   * Every relation the SQL reads is replaced by a pre-filtered derived table:
   *
   *   FROM production_entries pe
   *     →  FROM (SELECT * FROM public.production_entries
   *              WHERE company_id = '…' AND division_id IN ('…')) pe
   *
   *   • company scope  — relations with `company_id` (audit H1);
   *   • division scope — relations with `division_id`, and the `divisions`
   *     dictionary by `id` (audit C5: a projected `division_id` can be faked,
   *     a source filter cannot);
   *   • financial mask — `SELECT *` becomes an explicit list of permitted
   *     columns, so masked money columns do not exist for the query (H2).
   *
   * Sub-queries, CTE bodies and comma joins are all covered because the
   * tokenizer finds every FROM/JOIN reference.
   */
  private applyDivisionScope(sql: string, ctx: SqlGuardContext): SqlValidationResult {
    const divisionRestricted = ctx.allowedDivisionIds !== undefined;

    // Deny-all: the guard chain resolved an empty effective division set.
    if (divisionRestricted && ctx.allowedDivisionIds!.length === 0) {
      return {
        ok: false,
        reason: 'Blocked: your account has no division access, so no ERP data can be queried.',
      };
    }

    // Validate every id strictly before embedding it in SQL (fail-closed).
    const ids: string[] = [];
    for (const id of ctx.allowedDivisionIds ?? []) {
      if (!UUID_RE.test(id)) {
        return {
          ok: false,
          reason: 'Blocked: invalid division scope identifier resolved for your account.',
        };
      }
      ids.push(id.toLowerCase());
    }
    const inList = ids.map((id) => `'${id}'`).join(', ');

    if (ctx.companyId !== undefined && !UUID_RE.test(ctx.companyId)) {
      return { ok: false, reason: 'Blocked: invalid company scope identifier resolved for your account.' };
    }
    const companyId = ctx.companyId?.toLowerCase();

    const schema = (ctx.catalog.schema || 'public').toLowerCase();
    if (!SAFE_IDENT_RE.test(schema)) {
      return { ok: false, reason: 'Blocked: invalid catalog schema name.' };
    }

    const byName = new Map<string, CatalogTable>(ctx.catalog.tables.map((t) => [t.name.toLowerCase(), t]));
    const edits: Array<{ start: number; end: number; text: string }> = [];

    for (const ref of findTableRefs(sql)) {
      if (ref.isFunction) continue;
      const table = byName.get(ref.name);
      if (!table) continue; // validator already rejected unknown relations

      const conditions: string[] = [];
      if (companyId && table.companyScoped) conditions.push(`company_id = '${companyId}'`);
      if (divisionRestricted) {
        if (table.divisionScoped) conditions.push(`division_id IN (${inList})`);
        else if (ref.name === 'divisions') conditions.push(`id IN (${inList})`);
      }

      let projection = '*';
      if (ctx.maskFinancial && table.allColumns && table.allColumns.length > 0) {
        const permitted = table.allColumns.filter((c) => !isFinancialColumn(c));
        if (permitted.length < table.allColumns.length) {
          projection = permitted.map(quoteIdent).join(', ');
        }
      }

      if (conditions.length === 0 && projection === '*') continue;
      if (!SAFE_IDENT_RE.test(ref.name)) {
        return { ok: false, reason: `Blocked: unsupported table identifier "${ref.name}".` };
      }
      const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
      const source = `(SELECT ${projection} FROM ${schema}.${ref.name}${where})`;
      edits.push({
        start: ref.start,
        end: ref.end,
        // Keep the original name usable as a qualifier when the model wrote no alias.
        text: ref.hasAlias ? source : `${source} AS ${ref.name}`,
      });
    }

    let scopedSql = sql;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      scopedSql = scopedSql.slice(0, edit.start) + edit.text + scopedSql.slice(edit.end);
    }
    return { ok: true, sql: scopedSql };
  }

  /**
   * Security alert: a structured WARN log line per blocked statement.
   * Surfaced in log aggregation (and greppable via the `[SECURITY]` marker).
   */
  private alert(
    category: string,
    violation: string,
    reason: string,
    sql: string,
    ctx: SqlGuardContext,
  ): void {
    this.logger.warn(
      `[SECURITY] AI SQL blocked | category=${category} violation=${violation} ` +
        `actor=${ctx.actor?.userId ?? 'unknown'}${ctx.actor?.email ? ` (${ctx.actor.email})` : ''} ` +
        `| ${reason} | sql=${(sql ?? '').slice(0, 300)}`,
    );
  }
}
