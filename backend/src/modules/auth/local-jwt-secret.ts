import * as crypto from 'crypto';

/**
 * Placeholder / previously-hardcoded values for JWT_SECRET. Anyone who has seen
 * this repository knows them, so a token signed with one of them proves nothing.
 */
export const KNOWN_WEAK_JWT_SECRETS: readonly string[] = [
  'dev-jwt-secret-not-for-production',
  'your-secret-key-here',
  'dev-secret-key-change-in-production',
  'change-me',
  'changeme',
  'secret',
];

export const MIN_JWT_SECRET_LENGTH = 32;

export interface LocalJwtSecretResult {
  secret: string;
  /** Messages the caller should log (warnings, never the secret itself). */
  warnings: string[];
}

/**
 * Decide which secret signs and verifies locally-issued (fallback) JWTs.
 *
 * - Missing or a known placeholder:
 *     production  → throw, so the server refuses to start;
 *     otherwise   → use a random per-process secret (local tokens stop working
 *                   on restart, which is harmless in development).
 * - Shorter than MIN_JWT_SECRET_LENGTH → used, with a warning.
 */
export function resolveLocalJwtSecret(
  rawSecret: string | undefined | null,
  nodeEnv: string | undefined,
): LocalJwtSecretResult {
  const secret = (rawSecret ?? '').trim();
  const isProduction = nodeEnv === 'production';
  const warnings: string[] = [];

  const missing = secret.length === 0;
  const placeholder = !missing && KNOWN_WEAK_JWT_SECRETS.includes(secret.toLowerCase());

  if (missing || placeholder) {
    const reason = missing ? 'JWT_SECRET is not set' : 'JWT_SECRET is a known placeholder value';
    if (isProduction) {
      throw new Error(
        `${reason}. Refusing to start in production: anyone could sign valid login tokens. ` +
          `Set JWT_SECRET to a random value of at least ${MIN_JWT_SECRET_LENGTH} characters ` +
          `(e.g. node -e "console.log(require('crypto').randomBytes(48).toString('hex'))").`,
      );
    }
    warnings.push(
      `${reason} — using a random per-process secret. Locally-issued tokens will be invalid after a restart. ` +
        `Set JWT_SECRET (at least ${MIN_JWT_SECRET_LENGTH} random characters) to keep sessions across restarts.`,
    );
    return { secret: crypto.randomBytes(48).toString('hex'), warnings };
  }

  if (secret.length < MIN_JWT_SECRET_LENGTH) {
    warnings.push(
      `JWT_SECRET is only ${secret.length} characters; use at least ${MIN_JWT_SECRET_LENGTH} random characters ` +
        `so tokens cannot be brute-forced.`,
    );
  }

  return { secret, warnings };
}
