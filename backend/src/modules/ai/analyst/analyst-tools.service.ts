import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DivisionAccess, intersectDivisionAccess, isUnrestricted } from '../../../common/division-scope.util';
import { DivisionAccessService } from '../../permission/services/division-access.service';
import { PermissionService } from '../../permission/services/permission.service';
import type { UserOrganizationScope } from '../../user/entities/user-organization-scope.entity';
import { Catalog, loadCatalog } from './analyst-entities';
import { divisionName, todayPkt } from './analyst-format';
import type { AnalystTool, Row, Slots, ToolContext, ToolName, ToolResult } from './analyst.types';
import { ANALYST_TOOLS } from './tools/operations.tools';
import { AccessDenied, emptyResult, scopeText } from './tools/tool-kit';

export interface AnalystCaller {
  erpUserId: string | null;
  companyId: string;
  canViewFinancials: boolean;
  /** Divisions of the `ai.query` grant itself; every tool's own permission narrows them further. */
  divisions: DivisionAccess;
  orgScopes?: UserOrganizationScope[];
}

const QUERY_TIMEOUT_MS = 20_000;
const CATALOG_TTL_MS = 5 * 60_000;
const LABELS: Record<ToolName, string> = {
  production_summary: 'production entries', downtime_reasons: 'production downtime', overtime_manhours: 'overtime', stock_levels: 'stock', low_stock: 'stock', dead_stock: 'stock',
  import_reorder: 'import planning', stock_movements: 'stock movements', store_issues: 'store issues', sales_orders: 'sales orders', top_customers: 'dispatches', dispatches: 'dispatches',
  dispatch_readiness: 'sales orders', customer_balances: 'customer balances', purchase_orders: 'purchase orders', requisitions_rfqs: 'requisitions and RFQs', suppliers: 'suppliers',
  payables: 'supplier payables', job_cards: 'maintenance job cards', hr_summary: 'HR data', finance_summary: 'financial reports', business_overview: 'the business overview',
};

/** A figure without a column, such as a value hidden from this account, must not travel with the answer. */
function withoutHidden(result: ToolResult): ToolResult {
  return {
    ...result,
    tables: result.tables.map((t) => {
      const shown = new Set(t.columns.map((c) => c.key));
      const strip = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([key]) => shown.has(key)));
      return { ...t, rows: t.rows.map(strip), ...(t.totals ? { totals: t.totals.map(strip) } : {}) };
    }),
  };
}

/** Runs one ERP tool with the caller's own permissions, inside a transaction that cannot write. */
@Injectable()
export class AnalystToolsService {
  private readonly logger = new Logger(AnalystToolsService.name);
  private readonly tools = new Map<ToolName, AnalystTool>(ANALYST_TOOLS.map((t) => [t.name, t]));
  private readonly catalogs = new Map<string, { until: number; catalog: Promise<Catalog> }>();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly permissions: PermissionService,
    private readonly divisionAccess: DivisionAccessService,
  ) {}

  /** The tools this caller may use, for the LLM's tool list. */
  async available(caller: AnalystCaller): Promise<AnalystTool[]> {
    const can = this.checker(caller);
    const open = await Promise.all(ANALYST_TOOLS.map(async (t) => ((await this.allowed(t, caller, can)) ? t : null)));
    return open.filter((t): t is AnalystTool => Boolean(t));
  }

  /** Customer, supplier, item and machine names of the company, kept for a few minutes. */
  catalog(companyId: string): Promise<Catalog> {
    const held = this.catalogs.get(companyId);
    if (held && held.until > Date.now()) return held.catalog;
    const catalog = loadCatalog(this.dataSource, companyId);
    this.catalogs.set(companyId, { until: Date.now() + CATALOG_TTL_MS, catalog });
    catalog.catch(() => this.catalogs.delete(companyId));
    return catalog;
  }

  /** Never throws: a refusal, a slow query or a database fault comes back as an answer that says so. */
  async run(name: ToolName, slots: Slots, caller: AnalystCaller): Promise<ToolResult> {
    try {
      return await this.read(name, slots, caller);
    } catch (error) {
      this.logger.error(`Analyst tool ${name} could not start: ${(error as Error).message}`);
      return { ...emptyResult(LABELS[name].replace(/^\w/, (c) => c.toUpperCase()), '', 'Now', `The ${LABELS[name]} lookup failed, so there is no figure to show. Try again in a moment.`), failed: true };
    }
  }

  private async read(name: ToolName, slots: Slots, caller: AnalystCaller): Promise<ToolResult> {
    const tool = this.tools.get(name)!;
    const can = this.checker(caller);
    // Names were matched before permissions were checked, so a refusal must not repeat them.
    const { division, departments, machine } = slots;
    const failed = (summary: string) => ({ ...emptyResult(LABELS[name].replace(/^\w/, (c) => c.toUpperCase()), scopeText({ division, departments, machine }), 'Now', summary), failed: true });
    if (!(await this.allowed(tool, caller, can))) {
      return failed(tool.financialOnly && !caller.canViewFinancials
        ? `Your account cannot view ${LABELS[name]}, because it does not have financial access. An administrator can grant it.`
        : `Your account does not have access to ${LABELS[name]}. An administrator can grant it.`);
    }
    const runner = this.dataSource.createQueryRunner();
    // One query at a time, and none may slip out after the transaction has ended.
    let last: Promise<unknown> = Promise.resolve();
    let over = false;
    const query = <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
      const next = last.then(() => {
        if (over) throw new Error('The lookup has already ended.');
        return runner.query(sql, params as any[]) as Promise<T[]>;
      });
      last = next.catch(() => undefined);
      return next;
    };
    try {
      await runner.connect();
      await runner.query('BEGIN TRANSACTION READ ONLY');
      await runner.query("SELECT set_config('statement_timeout', $1, true)", [String(QUERY_TIMEOUT_MS)]);
      const memo = new Map<string, Promise<string[] | null>>();
      const ctx: ToolContext = {
        companyId: caller.companyId, today: todayPkt(), financials: caller.canViewFinancials, slots, can, query,
        divisions: (permission) => {
          if (!memo.has(permission)) memo.set(permission, this.divisions(permission, slots.division, caller, query));
          return memo.get(permission)!;
        },
      };
      return withoutHidden(await tool.run(ctx));
    } catch (error) {
      if (error instanceof AccessDenied) return failed(error.message);
      const code = String((error as any)?.driverError?.code ?? (error as any)?.code ?? '');
      this.logger.error(`Analyst tool ${name} failed (${code || 'no code'}): ${(error as Error).message}`);
      return failed(['57014', '55P03', 'ETIMEDOUT'].includes(code)
        ? `The ${LABELS[name]} lookup took too long and was stopped. Try a shorter period or one department.`
        : `The ${LABELS[name]} lookup failed, so there is no figure to show. Try again in a moment.`);
    } finally {
      over = true;
      await last;
      await runner.query('ROLLBACK').catch(() => undefined);
      await runner.release().catch(() => undefined);
    }
  }

  private checker(caller: AnalystCaller): (code: string) => Promise<boolean> {
    const memo = new Map<string, Promise<boolean>>();
    return (code) => {
      if (!caller.erpUserId) return Promise.resolve(false);
      if (!memo.has(code)) memo.set(code, this.permissions.checkUserPermission(caller.erpUserId, code).catch(() => false));
      return memo.get(code)!;
    };
  }

  private async allowed(tool: AnalystTool, caller: AnalystCaller, can: (code: string) => Promise<boolean>): Promise<boolean> {
    if (tool.financialOnly && !caller.canViewFinancials) return false;
    return (await Promise.all(tool.permissions.map(can))).some(Boolean);
  }

  private async divisions(permission: string, asked: string | undefined, caller: AnalystCaller, query: ToolContext['query']): Promise<string[] | null> {
    let access: DivisionAccess = 'ALL';
    if (this.divisionAccess.isEnforcementEnabled()) {
      if (!caller.erpUserId) throw new AccessDenied('Your account has no division to read.');
      access = intersectDivisionAccess(caller.divisions, await this.divisionAccess.getEffectiveDivisions(caller.erpUserId, permission, caller.orgScopes));
    }
    if (!isUnrestricted(access) && !(access as string[]).length) throw new AccessDenied('Your account has no division to read for this question. An administrator can assign one.');
    if (!asked) return isUnrestricted(access) ? null : (access as string[]);
    const ids = (await query<{ id: string }>('SELECT id FROM public.divisions WHERE company_id = $1 AND division_code = $2', [caller.companyId, asked])).map((d) => d.id);
    const open = isUnrestricted(access) ? ids : ids.filter((id) => (access as string[]).includes(id));
    if (!open.length) throw new AccessDenied(`Your account cannot view the ${divisionName(asked)} division for this question.`);
    return open;
  }
}
