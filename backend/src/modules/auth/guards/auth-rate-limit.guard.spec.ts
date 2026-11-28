import { Controller, HttpException, HttpStatus, INestApplication, Post, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import {
  AUTH_RATE_LIMITS,
  AUTH_RATE_LIMIT_PROFILE_KEY,
  AuthRateLimitGuard,
  AuthRateLimitProfileName,
} from './auth-rate-limit.guard';
import { resolveTrustProxy } from '../../../common/utils/trust-proxy.util';

function ctx(profile: 'credentials' | 'refresh' | undefined, req: any) {
  const handler = () => undefined;
  if (profile) Reflect.defineMetadata(AUTH_RATE_LIMIT_PROFILE_KEY, profile, handler);
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as any;
}

function hit(guard: AuthRateLimitGuard, profile: 'credentials' | 'refresh' | undefined, req: any): number {
  try {
    guard.canActivate(ctx(profile, req));
    return 200;
  } catch (e) {
    if (e instanceof HttpException) return e.getStatus();
    throw e;
  }
}

describe('AuthRateLimitGuard (H3)', () => {
  const OFFICE_IP = '203.0.113.7';
  let env: string | undefined;
  let guard: AuthRateLimitGuard;

  beforeEach(() => {
    env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    guard = new AuthRateLimitGuard(new Reflector());
  });
  afterEach(() => {
    process.env.NODE_ENV = env;
    jest.useRealTimers();
  });

  describe('refresh', () => {
    it('many users behind one IP can all refresh (no shared bucket)', () => {
      // The old guard keyed refresh by route+IP+"" → the 11th user got 429.
      for (let user = 0; user < 50; user++) {
        for (let n = 0; n < 4; n++) {
          expect(hit(guard, 'refresh', { ip: OFFICE_IP, body: { refreshToken: `rt-user-${user}` } })).toBe(200);
        }
      }
    });

    it('limits a single session to refreshPerSession per window', () => {
      const req = { ip: OFFICE_IP, body: { refreshToken: 'one-session' } };
      for (let i = 0; i < AUTH_RATE_LIMITS.refreshPerSession; i++) expect(hit(guard, 'refresh', req)).toBe(200);
      expect(hit(guard, 'refresh', req)).toBe(HttpStatus.TOO_MANY_REQUESTS);
      // another session on the same IP is unaffected
      expect(hit(guard, 'refresh', { ip: OFFICE_IP, body: { refreshToken: 'other-session' } })).toBe(200);
    });

    it('still caps a flood from one IP', () => {
      for (let i = 0; i < AUTH_RATE_LIMITS.refreshPerIp; i++) {
        expect(hit(guard, 'refresh', { ip: '198.51.100.9', body: { refreshToken: `flood-${i}` } })).toBe(200);
      }
      expect(hit(guard, 'refresh', { ip: '198.51.100.9', body: { refreshToken: 'flood-x' } })).toBe(429);
      expect(hit(guard, 'refresh', { ip: OFFICE_IP, body: { refreshToken: 'flood-x' } })).toBe(200);
    });
  });

  describe('credentials (login / password reset)', () => {
    it('limits repeated attempts for one email from one IP', () => {
      const req = { ip: OFFICE_IP, route: { path: '/api/v1/auth/login' }, body: { email: 'a@pwi.test' } };
      for (let i = 0; i < AUTH_RATE_LIMITS.credentialsPerIpAndEmail; i++) expect(hit(guard, undefined, req)).toBe(200);
      expect(hit(guard, undefined, req)).toBe(429);
      // a colleague on the same office IP can still sign in
      expect(hit(guard, undefined, { ...req, body: { email: 'b@pwi.test' } })).toBe(200);
      // email is case/space-insensitive
      expect(hit(guard, undefined, { ...req, body: { email: '  A@PWI.test ' } })).toBe(429);
    });

    it('caps password spraying across many emails from one IP', () => {
      const route = { path: '/api/v1/auth/login' };
      for (let i = 0; i < AUTH_RATE_LIMITS.credentialsPerIp; i++) {
        expect(hit(guard, undefined, { ip: '192.0.2.50', route, body: { email: `u${i}@x.test` } })).toBe(200);
      }
      expect(hit(guard, undefined, { ip: '192.0.2.50', route, body: { email: 'new@x.test' } })).toBe(429);
    });

    it('a rejected request does not use up the other limits', () => {
      const route = { path: '/api/v1/auth/login' };
      const blocked = { ip: OFFICE_IP, route, body: { email: 'blocked@pwi.test' } };
      for (let i = 0; i < AUTH_RATE_LIMITS.credentialsPerIpAndEmail; i++) hit(guard, undefined, blocked);
      for (let i = 0; i < 500; i++) expect(hit(guard, undefined, blocked)).toBe(429);
      // 10 used of the per-IP 100, not 510
      for (let i = 0; i < AUTH_RATE_LIMITS.credentialsPerIp - 10; i++) {
        expect(hit(guard, undefined, { ip: OFFICE_IP, route, body: { email: `ok${i}@pwi.test` } })).toBe(200);
      }
    });

    it('login and forgot-password have separate buckets', () => {
      const body = { email: 'a@pwi.test' };
      for (let i = 0; i < 10; i++) hit(guard, undefined, { ip: OFFICE_IP, route: { path: '/auth/login' }, body });
      expect(hit(guard, undefined, { ip: OFFICE_IP, route: { path: '/auth/login' }, body })).toBe(429);
      expect(hit(guard, undefined, { ip: OFFICE_IP, route: { path: '/auth/forgot-password' }, body })).toBe(200);
    });
  });

  it('windows expire and expired buckets are swept', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-28T10:00:00Z'));
    const req = { ip: OFFICE_IP, body: { refreshToken: 'expiring' } };
    for (let i = 0; i < AUTH_RATE_LIMITS.refreshPerSession; i++) hit(guard, 'refresh', req);
    expect(hit(guard, 'refresh', req)).toBe(429);

    jest.setSystemTime(new Date('2026-11-28T10:16:00Z'));
    expect(hit(guard, 'refresh', req)).toBe(200);
    expect((guard as any).buckets.size).toBe(2); // old buckets dropped, 2 fresh ones
  });

  it('is disabled in development', () => {
    process.env.NODE_ENV = 'development';
    const req = { ip: OFFICE_IP, body: { refreshToken: 'dev' } };
    for (let i = 0; i < 100; i++) expect(hit(guard, 'refresh', req)).toBe(200);
  });

  it('never stores raw refresh tokens', () => {
    hit(guard, 'refresh', { ip: OFFICE_IP, body: { refreshToken: 'super-secret-refresh-token' } });
    expect([...(guard as any).buckets.keys()].join(' ')).not.toContain('super-secret-refresh-token');
  });
});

describe('resolveTrustProxy', () => {
  it.each([
    [undefined, 'production', 1],
    ['', 'production', 1],
    [undefined, 'development', false],
    ['false', 'production', false],
    ['TRUE', 'development', true],
    ['2', 'production', 2],
    ['loopback,10.0.0.0/8', 'production', 'loopback,10.0.0.0/8'],
  ])('TRUST_PROXY=%p NODE_ENV=%p → %p', (raw, nodeEnv, expected) => {
    expect(resolveTrustProxy(raw as any, nodeEnv)).toBe(expected);
  });
});

// ── real HTTP: proxy header → req.ip → guard ────────────────────────────────
@Controller('auth')
class FakeAuthController {
  @Post('login')
  @UseGuards(AuthRateLimitGuard)
  login() {
    return { ok: true };
  }

  @Post('refresh')
  @AuthRateLimitProfileName('refresh')
  @UseGuards(AuthRateLimitGuard)
  refresh() {
    return { ok: true };
  }
}

describe('AuthRateLimitGuard over HTTP behind a proxy (H3)', () => {
  let app: INestApplication;
  let base: string;
  let env: string | undefined;

  async function start(trustProxy: boolean | number | string) {
    const moduleRef = await Test.createTestingModule({
      controllers: [FakeAuthController],
      providers: [AuthRateLimitGuard],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    (app as NestExpressApplication).set('trust proxy', trustProxy);
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  }

  const post = (path: string, body: any, clientIp: string) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': clientIp },
      body: JSON.stringify(body),
    }).then((r) => r.status);

  beforeEach(() => {
    env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
  });
  afterEach(async () => {
    process.env.NODE_ENV = env;
    await app?.close();
  });

  it('with trust proxy (production default) each client IP gets its own login budget', async () => {
    await start(resolveTrustProxy(undefined, 'production'));
    const body = { email: 'same@pwi.test' };
    for (let i = 0; i < 10; i++) expect(await post('/auth/login', body, '198.51.100.1')).toBe(201);
    expect(await post('/auth/login', body, '198.51.100.1')).toBe(429);
    expect(await post('/auth/login', body, '198.51.100.2')).toBe(201);
  });

  it('without trust proxy every client looks like the proxy (the old production bug)', async () => {
    await start(false);
    const body = { email: 'same@pwi.test' };
    for (let i = 0; i < 10; i++) expect(await post('/auth/login', body, '198.51.100.1')).toBe(201);
    expect(await post('/auth/login', body, '198.51.100.2')).toBe(429);
  });

  it('refresh works for many users even without trust proxy', async () => {
    await start(false);
    for (let user = 0; user < 25; user++) {
      expect(await post('/auth/refresh', { refreshToken: `rt-${user}` }, '198.51.100.1')).toBe(201);
    }
  });
});
