import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ErpUserService } from '../../user/services/erp-user.service';
import { isAdministratorRequest } from '../../../common/utils/admin-override.util';
import { COMPANY_SCOPE_ADMIN_BYPASS, isCompanyAllowed, normalizeCompanyId } from '../../../common/company-scope.util';
import { READ_ONLY_ORG_SCOPE_KEY } from './org-scope.guard';

const COMPANY_KEYS = ['companyId', 'company_id'];

/**
 * H4 — global company-scope check (registered as APP_GUARD after the JWT guard).
 *
 * Any explicit company id in the query string, route params or request body
 * (top level, or each element of an array body) must be a company the caller
 * holds an organization scope in. Administrators are exempt so platform admins
 * can still manage other companies.
 *
 * Requests without an explicit company id cost nothing here: controllers then
 * fall back to the caller's own default company.
 */
@Injectable()
export class CompanyScopeGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly userService: ErpUserService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest();
    const authUserId = request.user?.id;
    if (!authUserId) return true; // the JWT guard decides about unauthenticated requests

    const requested = CompanyScopeGuard.explicitCompanyIds(request);
    if (requested.length === 0) return true;

    if (!request.erpUser || !request.orgScopes) {
      const user = await this.userService.findByAuthUserId(authUserId);
      if (!user || user.status !== 'ACTIVE') {
        throw new ForbiddenException('User account is inactive');
      }
      request.erpUser = user;
      const readOnly = this.reflector.getAllAndOverride<boolean>(READ_ONLY_ORG_SCOPE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      request.orgScopes = readOnly
        ? await this.userService.findActiveOrganizationScopes(user.id)
        : (await this.userService.getUserOrganizationScopes(user.id)) || [];
    }

    if (await isAdministratorRequest(request)) {
      request[COMPANY_SCOPE_ADMIN_BYPASS] = true;
      return true;
    }

    for (const companyId of requested) {
      if (!isCompanyAllowed(request, companyId)) {
        throw new ForbiddenException('Company ID is outside your organization scope');
      }
    }
    return true;
  }

  static explicitCompanyIds(request: any): string[] {
    const found = new Set<string>();
    const collect = (bucket: any) => {
      if (!bucket || typeof bucket !== 'object') return;
      for (const key of COMPANY_KEYS) {
        const value = normalizeCompanyId(bucket[key]);
        if (value) found.add(value);
      }
    };
    collect(request.query);
    collect(request.params);
    if (Array.isArray(request.body)) request.body.forEach(collect);
    else collect(request.body);
    return [...found];
  }
}
