import { UnauthorizedException } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { SupabaseAuthService } from './supabase-auth.service';

const LOCAL_SECRET = 'unit-test-local-secret';
const USER_ID = '11111111-2222-3333-4444-555555555555';

function makeService(env: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = {
    SUPABASE_URL: 'https://example.supabase.test',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    JWT_SECRET: LOCAL_SECRET,
    SUPABASE_JWT_SECRET: undefined,
    ...env,
  };
  const configService = {
    get: jest.fn((key: string, def?: any) => (values[key] !== undefined ? values[key] : def)),
  };
  const dataSource = {
    // If any test reaches the DB, the old unverified-token fallback is back.
    query: jest.fn(async () => [{ id: USER_ID, email: 'victim@test', role: 'authenticated' }]),
  };
  const service = new SupabaseAuthService(configService as any, dataSource as any);
  return { service, dataSource };
}

function mockFetch(status: number, body: any = {}) {
  (global as any).fetch = jest.fn(async () => ({
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  }));
}

describe('SupabaseAuthService token verification (C2 auth bypass)', () => {
  const realFetch = (global as any).fetch;
  afterEach(() => {
    (global as any).fetch = realFetch;
    jest.restoreAllMocks();
  });

  const forged = jwt.sign(
    { sub: USER_ID, email: 'victim@test', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 },
    'attacker-chosen-secret',
  );

  it.each([401, 402, 500, 503])(
    'rejects a forged token when Supabase answers %i (no unverified DB fallback)',
    async (status) => {
      mockFetch(status, { msg: 'nope' });
      const { service, dataSource } = makeService();
      await expect(service.verifyToken(forged)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(dataSource.query).not.toHaveBeenCalled();
    },
  );

  it('rejects a forged token when Supabase is unreachable', async () => {
    (global as any).fetch = jest.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const { service, dataSource } = makeService();
    await expect(service.verifyToken(forged)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('rejects an unsigned (alg=none) token', async () => {
    mockFetch(401);
    const { service } = makeService();
    const unsigned = jwt.sign({ sub: USER_ID, iss: 'pwi-local-auth' }, '', { algorithm: 'none' as any });
    await expect(service.verifyToken(unsigned)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('accepts a genuine locally-issued access token', async () => {
    const { service } = makeService();
    const token = jwt.sign({ sub: USER_ID, email: 'u@test', role: 'authenticated', iss: 'pwi-local-auth' }, LOCAL_SECRET, {
      expiresIn: '1h',
    });
    await expect(service.verifyToken(token)).resolves.toEqual({ sub: USER_ID, email: 'u@test', role: 'authenticated' });
  });

  it('does not accept a local refresh token as an access token', async () => {
    mockFetch(401);
    const { service } = makeService();
    const refresh = jwt.sign({ sub: USER_ID, type: 'refresh', iss: 'pwi-local-auth' }, LOCAL_SECRET, { expiresIn: '7d' });
    await expect(service.verifyToken(refresh)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('accepts a token Supabase confirms', async () => {
    mockFetch(200, { id: USER_ID, email: 'u@test', role: 'authenticated' });
    const { service } = makeService();
    await expect(service.verifyToken(forged)).resolves.toEqual({ sub: USER_ID, email: 'u@test', role: 'authenticated' });
  });

  it('verifies with SUPABASE_JWT_SECRET when configured and rejects a wrong signature', async () => {
    const { service } = makeService({ SUPABASE_JWT_SECRET: 'real-supabase-secret' });
    await expect(service.verifyToken(forged)).rejects.toBeInstanceOf(UnauthorizedException);
    const good = jwt.sign({ sub: USER_ID, role: 'authenticated' }, 'real-supabase-secret', { expiresIn: '1h' });
    await expect(service.verifyToken(good)).resolves.toMatchObject({ sub: USER_ID });
  });
});

describe('SupabaseAuthService.refreshSession (unverified refresh fallback)', () => {
  const realFetch = (global as any).fetch;
  afterEach(() => {
    (global as any).fetch = realFetch;
  });

  const forgedRefresh = jwt.sign({ sub: USER_ID }, 'attacker-chosen-secret');

  it.each([402, 500, 503])('does not mint a session from an unverified token when Supabase answers %i', async (status) => {
    mockFetch(status, {});
    const { service, dataSource } = makeService();
    await expect(service.refreshSession(forgedRefresh)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('does not mint a session when Supabase is unreachable', async () => {
    (global as any).fetch = jest.fn(async () => {
      throw new Error('ETIMEDOUT');
    });
    const { service, dataSource } = makeService();
    await expect(service.refreshSession(forgedRefresh)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('still refreshes a genuine local refresh token', async () => {
    const { service, dataSource } = makeService();
    const refresh = jwt.sign({ sub: USER_ID, type: 'refresh', iss: 'pwi-local-auth' }, LOCAL_SECRET, { expiresIn: '7d' });
    const result = await service.refreshSession(refresh);
    expect(dataSource.query).toHaveBeenCalled();
    expect(typeof result.accessToken).toBe('string');
    expect(typeof result.refreshToken).toBe('string');
  });
});
