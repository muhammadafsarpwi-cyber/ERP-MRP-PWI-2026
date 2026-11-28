import * as jwt from 'jsonwebtoken';
import { KNOWN_WEAK_JWT_SECRETS, resolveLocalJwtSecret } from './local-jwt-secret';
import { SupabaseAuthService } from './services/supabase-auth.service';

const STRONG = 'a'.repeat(16) + 'B7#kq9Zt2LmX4pW1vR8s'; // 36 chars

describe('resolveLocalJwtSecret (C3 default JWT secret)', () => {
  it.each([undefined, null, '', '   '])('throws in production when JWT_SECRET is missing (%p)', (value) => {
    expect(() => resolveLocalJwtSecret(value as any, 'production')).toThrow(/JWT_SECRET is not set/);
  });

  it.each([...KNOWN_WEAK_JWT_SECRETS, 'Your-Secret-Key-Here'])('throws in production for placeholder %p', (value) => {
    expect(() => resolveLocalJwtSecret(value, 'production')).toThrow(/known placeholder/);
  });

  it('uses a random per-process secret outside production when missing or a placeholder', () => {
    const a = resolveLocalJwtSecret(undefined, 'development');
    const b = resolveLocalJwtSecret('dev-jwt-secret-not-for-production', undefined);
    expect(a.secret).toHaveLength(96);
    expect(b.secret).toHaveLength(96);
    expect(a.secret).not.toEqual(b.secret);
    expect(KNOWN_WEAK_JWT_SECRETS).not.toContain(b.secret);
    expect(a.warnings).toHaveLength(1);
  });

  it('keeps a real secret and warns when it is short', () => {
    expect(resolveLocalJwtSecret('short-but-real-secret', 'production')).toEqual({
      secret: 'short-but-real-secret',
      warnings: [expect.stringMatching(/only 21 characters/)],
    });
  });

  it('keeps a strong secret without warnings', () => {
    expect(resolveLocalJwtSecret(STRONG, 'production')).toEqual({ secret: STRONG, warnings: [] });
  });

  it('never puts the secret in warning text', () => {
    const { warnings } = resolveLocalJwtSecret('short-but-real-secret', 'production');
    expect(warnings.join(' ')).not.toContain('short-but-real-secret');
  });
});

describe('SupabaseAuthService with a missing/placeholder JWT_SECRET', () => {
  function build(env: Record<string, string | undefined>) {
    const configService = { get: jest.fn((key: string, def?: any) => (env[key] !== undefined ? env[key] : def)) };
    return new SupabaseAuthService(configService as any, { query: jest.fn() } as any);
  }

  it('refuses to construct in production without JWT_SECRET', () => {
    expect(() => build({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
  });

  it('rejects tokens signed with the old hardcoded default', async () => {
    const realFetch = (global as any).fetch;
    (global as any).fetch = jest.fn(async () => ({ status: 401, ok: false, json: async () => ({}) }));
    try {
      const service = build({
        NODE_ENV: 'development',
        SUPABASE_URL: 'https://example.supabase.test',
        SUPABASE_ANON_KEY: 'anon',
      });
      const forged = jwt.sign(
        { sub: '11111111-2222-3333-4444-555555555555', iss: 'pwi-local-auth', role: 'authenticated' },
        'dev-jwt-secret-not-for-production',
        { expiresIn: '1h' },
      );
      await expect(service.verifyToken(forged)).rejects.toThrow();
    } finally {
      (global as any).fetch = realFetch;
    }
  });
});
