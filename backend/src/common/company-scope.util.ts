import { BadRequestException, ForbiddenException } from '@nestjs/common';

/**
 * H4 — company scope.
 *
 * A caller may only act on companies they hold an organization scope in
 * (`user_organization_scopes`). A user with no scope rows at all is limited to
 * their default company. A client-supplied `companyId` is never trusted on its
 * own.
 *
 * Expects `request.erpUser` / `request.orgScopes` to be populated (by
 * `CompanyScopeGuard` or `OrgScopeGuard`).
 */

const NON_VALUES = new Set(['', 'null', 'undefined', 'all', '__all__', 'none']);

export function normalizeCompanyId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  return NON_VALUES.has(value.toLowerCase()) ? undefined : value;
}

/** Companies this request may act on. */
export function allowedCompanyIds(request: any): Set<string> {
  const scopes: any[] = Array.isArray(request?.orgScopes) ? request.orgScopes : [];
  const fromScopes = scopes.map((s) => s?.companyId).filter((id): id is string => typeof id === 'string' && id !== '');
  if (fromScopes.length > 0) return new Set(fromScopes);
  const fallback = request?.erpUser?.defaultCompanyId;
  return new Set(typeof fallback === 'string' && fallback ? [fallback] : []);
}

/** Set by CompanyScopeGuard when the caller is an administrator (exempt). */
export const COMPANY_SCOPE_ADMIN_BYPASS = 'companyScopeAdminBypass';

export function isCompanyAllowed(request: any, companyId: string): boolean {
  if (request?.[COMPANY_SCOPE_ADMIN_BYPASS] === true) return true;
  return allowedCompanyIds(request).has(companyId);
}

export function assertCompanyInScope(request: any, companyId: string): void {
  if (!isCompanyAllowed(request, companyId)) {
    throw new ForbiddenException('Company ID is outside your organization scope');
  }
}

/**
 * The company a request acts on: the requested one if it is in scope,
 * otherwise the user's default company (or first scoped company).
 */
export function resolveScopedCompanyId(request: any, requested?: unknown): string {
  const explicit = normalizeCompanyId(requested);
  if (explicit) {
    assertCompanyInScope(request, explicit);
    return explicit;
  }
  const allowed = allowedCompanyIds(request);
  const preferred = request?.erpUser?.defaultCompanyId;
  if (typeof preferred === 'string' && allowed.has(preferred)) return preferred;
  const first = allowed.values().next().value;
  if (first) return first;
  throw new BadRequestException('No company scope found. Set a default company or assign an org scope.');
}
