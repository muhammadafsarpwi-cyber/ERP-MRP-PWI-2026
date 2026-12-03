import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { PermissionService } from '../../permission/services/permission.service';

/** Who is asking, and what the AI may show them. Resolved once per request. */
export interface AiCallerAccess {
  /** erp_users.id (activity-log actor). */
  erpUserId: string | null;
  /** Supabase auth user id. */
  authUserId: string | null;
  email: string | null;
  /** Tenant the caller works in — every company-scoped relation is filtered to it. */
  companyId: string;
  /** May see costs, prices, margins, ledgers and payroll (`ai.financial.view`). */
  canViewFinancials: boolean;
  /** May see generated SQL and raw database errors (`ai.sql.view`). */
  canViewSql: boolean;
}

export const AI_FINANCIAL_VIEW_PERMISSION = 'ai.financial.view';
export const AI_SQL_VIEW_PERMISSION = 'ai.sql.view';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves the caller's company and AI data permissions from the request
 * populated by SupabaseJwtGuard + OrgScopeGuard.
 *
 * Company resolution (fail-closed): the user's default company, else the
 * company of their organization scope rows. A caller with no company cannot
 * query anything.
 *
 * Admin / Super Admin roles pass every permission check in PermissionService,
 * so they always see financials and SQL. Finance and Management roles receive
 * `ai.financial.view` from migration 1827000000000.
 */
@Injectable()
export class AiAccessService {
  private readonly logger = new Logger(AiAccessService.name);

  constructor(private readonly permissions: PermissionService) {}

  async resolve(req: any): Promise<AiCallerAccess> {
    const erpUser = req?.erpUser ?? null;
    const scopes: Array<{ companyId?: string | null }> = Array.isArray(req?.orgScopes) ? req.orgScopes : [];
    const companyId =
      erpUser?.defaultCompanyId ?? scopes.find((s) => s?.companyId)?.companyId ?? null;

    if (!companyId || !UUID_RE.test(companyId)) {
      throw new ForbiddenException({
        success: false,
        error: {
          code: 'AI_NO_COMPANY',
          message: 'Your account is not assigned to a company, so the AI assistant cannot query ERP data.',
          details: 'Ask an administrator to set your default company in User Management.',
        },
      });
    }

    const [canViewFinancials, canViewSql] = erpUser?.id
      ? await Promise.all([
          this.check(erpUser.id, AI_FINANCIAL_VIEW_PERMISSION),
          this.check(erpUser.id, AI_SQL_VIEW_PERMISSION),
        ])
      : [false, false];

    return {
      erpUserId: erpUser?.id ?? null,
      authUserId: req?.user?.id ?? null,
      email: erpUser?.email ?? req?.user?.email ?? null,
      companyId,
      canViewFinancials,
      canViewSql,
    };
  }

  private async check(erpUserId: string, code: string): Promise<boolean> {
    try {
      return await this.permissions.checkUserPermission(erpUserId, code);
    } catch (err) {
      this.logger.warn(`Permission check ${code} failed (treated as denied): ${(err as Error).message}`);
      return false;
    }
  }
}
