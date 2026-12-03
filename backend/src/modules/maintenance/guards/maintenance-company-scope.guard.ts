import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { allowedCompanyIds, COMPANY_SCOPE_ADMIN_BYPASS } from '../../../common/company-scope.util';
import { isAdministratorRequest } from '../../../common/utils/admin-override.util';

/**
 * H5 - company scoping for Maintenance records addressed by id.
 *
 * The global CompanyScopeGuard checks every explicit company id a request
 * carries. A route such as `job-cards/:id` carries none, so this guard looks
 * up the company of the record the route addresses and refuses it when the
 * caller holds no organization scope in that company. Administrators are
 * exempt, matching the global guard.
 */
export type MaintenanceScopeKind = 'job_card' | 'pm' | 'machine';
export const MAINTENANCE_SCOPE_KEY = 'maintenanceScopeKind';
export const MaintenanceScope = (kind: MaintenanceScopeKind) => SetMetadata(MAINTENANCE_SCOPE_KEY, kind);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** SQL returning the owning company of the record, per route parameter. */
export function scopeLookups(kind: MaintenanceScopeKind, path: string, params: Record<string, string>): Array<{ sql: string; id: string }> {
  const out: Array<{ sql: string; id: string }> = [];
  const add = (sql: string, id?: string) => {
    if (id && UUID_RE.test(id)) out.push({ sql, id });
  };
  if (params.machineId) add('SELECT company_id FROM machines WHERE id = $1', params.machineId);
  if (!params.id) return out;
  if (kind === 'job_card') {
    add('SELECT company_id FROM maintenance_job_cards WHERE id = $1', params.id);
  } else if (kind === 'machine') {
    add('SELECT company_id FROM machines WHERE id = $1', params.id);
  } else if (kind === 'pm') {
    if (/\/schedules\//.test(path) || /^schedules/.test(path)) {
      add('SELECT p.company_id FROM maintenance_pm_schedules s JOIN maintenance_pm_plans p ON p.id = s.pm_plan_id WHERE s.id = $1', params.id);
    } else if (/component-life/.test(path)) {
      add('SELECT company_id FROM component_changes WHERE id = $1', params.id);
    } else {
      add('SELECT company_id FROM maintenance_pm_plans WHERE id = $1', params.id);
    }
  }
  return out;
}

@Injectable()
export class MaintenanceCompanyScopeGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly dataSource: DataSource,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const kind = this.reflector.getAllAndOverride<MaintenanceScopeKind>(MAINTENANCE_SCOPE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!kind) return true;
    const req = context.switchToHttp().getRequest();
    if (!req?.user?.id) return true;
    if (req[COMPANY_SCOPE_ADMIN_BYPASS] === true) return true;
    try {
      if (await isAdministratorRequest(req, this.dataSource.manager)) return true;
    } catch {
      // fall through to the scope check
    }
    const path = String(req.route?.path || req.path || '');
    const lookups = scopeLookups(kind, path, req.params || {});
    if (!lookups.length) return true;
    const allowed = allowedCompanyIds(req);
    for (const l of lookups) {
      const rows = await this.dataSource.query(l.sql, [l.id]);
      const companyId = rows?.[0]?.company_id;
      if (companyId && !allowed.has(companyId)) {
        throw new ForbiddenException('This record belongs to a company outside your organization scope.');
      }
    }
    return true;
  }
}
