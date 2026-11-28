import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { CompanyScopeGuard } from './company-scope.guard';
import { SupabaseJwtGuard } from './supabase-jwt.guard';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AuthModule } from '../auth.module';
import {
  COMPANY_SCOPE_ADMIN_BYPASS,
  allowedCompanyIds,
  assertCompanyInScope,
  resolveScopedCompanyId,
} from '../../../common/company-scope.util';

const MINE = 'c0000000-0000-0000-0000-00000000000a';
const OTHER = 'c0000000-0000-0000-0000-00000000000b';
const SECOND = 'c0000000-0000-0000-0000-00000000000c';

describe('company-scope.util (H4)', () => {
  const scoped = { erpUser: { defaultCompanyId: MINE }, orgScopes: [{ companyId: MINE }, { companyId: SECOND }] };

  it('allows the companies the user holds scopes in', () => {
    expect([...allowedCompanyIds(scoped)].sort()).toEqual([MINE, SECOND].sort());
  });

  it('a user with no scope rows is limited to their default company', () => {
    expect([...allowedCompanyIds({ erpUser: { defaultCompanyId: MINE }, orgScopes: [] })]).toEqual([MINE]);
  });

  it('resolveScopedCompanyId: requested in scope → returned; out of scope → 403', () => {
    expect(resolveScopedCompanyId(scoped, SECOND)).toBe(SECOND);
    expect(() => resolveScopedCompanyId(scoped, OTHER)).toThrow(ForbiddenException);
  });

  it('resolveScopedCompanyId: nothing requested → default company, then first scope', () => {
    expect(resolveScopedCompanyId(scoped)).toBe(MINE);
    expect(resolveScopedCompanyId(scoped, '')).toBe(MINE);
    expect(resolveScopedCompanyId(scoped, 'all')).toBe(MINE);
    expect(resolveScopedCompanyId({ erpUser: { defaultCompanyId: OTHER }, orgScopes: [{ companyId: SECOND }] })).toBe(SECOND);
  });

  it('resolveScopedCompanyId: no scope at all → 400', () => {
    expect(() => resolveScopedCompanyId({ erpUser: {}, orgScopes: [] })).toThrow(BadRequestException);
  });

  it('a no-scope user cannot pick another company (old controllers trusted the query value)', () => {
    expect(() => assertCompanyInScope({ erpUser: { defaultCompanyId: MINE }, orgScopes: [] }, OTHER)).toThrow(ForbiddenException);
  });

  it('honours the administrator bypass set by the guard', () => {
    expect(resolveScopedCompanyId({ ...scoped, [COMPANY_SCOPE_ADMIN_BYPASS]: true }, OTHER)).toBe(OTHER);
  });
});

describe('CompanyScopeGuard (H4)', () => {
  const activeUser = (roles: string[] = ['Store Keeper']) => ({
    id: 'erp-1',
    status: 'ACTIVE',
    defaultCompanyId: MINE,
    userRoles: roles.map((name) => ({ role: { name, code: name.toUpperCase().replace(/ /g, '_') } })),
  });

  function setup(user: any = activeUser(), scopes: any[] = [{ companyId: MINE }]) {
    const userService = {
      findByAuthUserId: jest.fn().mockResolvedValue(user),
      getUserOrganizationScopes: jest.fn().mockResolvedValue(scopes),
    };
    const reflector = new Reflector();
    const guard = new CompanyScopeGuard(reflector, userService as any);
    return { guard, userService };
  }

  function ctx(req: any, isPublic = false) {
    const handler = () => undefined;
    if (isPublic) Reflect.defineMetadata(IS_PUBLIC_KEY, true, handler);
    return {
      getType: () => 'http',
      getHandler: () => handler,
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => req }),
    } as any;
  }

  const authed = (extra: any = {}) => ({ user: { id: 'auth-1' }, query: {}, params: {}, body: {}, ...extra });

  it('costs nothing when no company id is sent', async () => {
    const { guard, userService } = setup();
    await expect(guard.canActivate(ctx(authed()))).resolves.toBe(true);
    expect(userService.findByAuthUserId).not.toHaveBeenCalled();
  });

  it('skips public routes and unauthenticated requests', async () => {
    const { guard } = setup();
    await expect(guard.canActivate(ctx(authed({ query: { companyId: OTHER } }), true))).resolves.toBe(true);
    await expect(guard.canActivate(ctx({ query: { companyId: OTHER } }))).resolves.toBe(true);
  });

  it.each([
    ['query', { query: { companyId: OTHER } }],
    ['body', { body: { companyId: OTHER } }],
    ['snake_case body', { body: { company_id: OTHER } }],
    ['route param', { params: { companyId: OTHER } }],
    ['array body element', { body: [{ companyId: MINE }, { companyId: OTHER }] }],
  ])('rejects an out-of-scope company in the %s', async (_where, extra) => {
    const { guard } = setup();
    await expect(guard.canActivate(ctx(authed(extra)))).rejects.toThrow(ForbiddenException);
  });

  it('allows an in-scope company and populates erpUser/orgScopes for later guards', async () => {
    const { guard } = setup();
    const req = authed({ query: { companyId: MINE } });
    await expect(guard.canActivate(ctx(req))).resolves.toBe(true);
    expect(req.erpUser.id).toBe('erp-1');
    expect(req.orgScopes).toEqual([{ companyId: MINE }]);
  });

  it('reuses erpUser/orgScopes already on the request', async () => {
    const { guard, userService } = setup();
    const req = authed({ query: { companyId: MINE }, erpUser: activeUser(), orgScopes: [{ companyId: MINE }] });
    await guard.canActivate(ctx(req));
    expect(userService.findByAuthUserId).not.toHaveBeenCalled();
  });

  it('exempts administrators and marks the request for controller helpers', async () => {
    const { guard } = setup(activeUser(['Administrator']));
    const req = authed({ query: { companyId: OTHER } });
    await expect(guard.canActivate(ctx(req))).resolves.toBe(true);
    expect(req[COMPANY_SCOPE_ADMIN_BYPASS]).toBe(true);
  });

  it('rejects inactive users that send a company id', async () => {
    const { guard } = setup({ ...activeUser(), status: 'INACTIVE' });
    await expect(guard.canActivate(ctx(authed({ query: { companyId: MINE } })))).rejects.toThrow(ForbiddenException);
  });

  it('is registered as a global guard AFTER the JWT guard', () => {
    const providers: any[] = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AuthModule);
    const globals = providers.filter((p) => p && p.provide === APP_GUARD).map((p) => p.useClass);
    expect(globals.indexOf(SupabaseJwtGuard)).toBeGreaterThanOrEqual(0);
    expect(globals.indexOf(CompanyScopeGuard)).toBeGreaterThan(globals.indexOf(SupabaseJwtGuard));
  });
});
