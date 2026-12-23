import { createHash } from 'crypto';
import * as jwt from 'jsonwebtoken';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const LOCAL_TOKEN_ISSUER = 'pwi-local-auth';

export interface SessionIdentity {
  /** The same for every access token of one sign-in, however often it is refreshed. */
  sessionId: string;
  authUserId: string;
  /** When the user signed in, as far as the token knows. */
  signedInAt: Date;
}

/**
 * Which sign-in a token belongs to. Supabase puts a `session_id` in its tokens
 * and local tokens carry the same claim. Local tokens issued before sessions
 * were tracked have none, so their ID is derived from the user and issue time,
 * which the access and refresh token of one pair share.
 *
 * Only decodes: call it with a token whose signature was already verified.
 */
export function sessionIdentityOf(verifiedToken: string): SessionIdentity | null {
  const claims = jwt.decode(verifiedToken) as Record<string, any> | null;
  if (!claims || typeof claims !== 'object' || !UUID_RE.test(String(claims.sub))) return null;

  const sessionId = sessionIdFromClaims(claims);
  if (!sessionId) return null;

  // Supabase renews `iat` on each refresh; `amr` keeps the time of the sign-in.
  const signedIn = Number(Array.isArray(claims.amr) ? claims.amr[0]?.timestamp : NaN) || Number(claims.iat);
  return {
    sessionId,
    authUserId: String(claims.sub),
    signedInAt: signedIn > 0 ? new Date(signedIn * 1000) : new Date(),
  };
}

export function sessionIdFromClaims(claims: Record<string, any>): string | null {
  if (UUID_RE.test(String(claims.session_id))) return String(claims.session_id).toLowerCase();
  if (claims.iss !== LOCAL_TOKEN_ISSUER || !claims.sub || !claims.iat) return null;
  const hash = createHash('sha256').update(`${LOCAL_TOKEN_ISSUER}:${claims.sub}:${claims.iat}`).digest('hex');
  return hash.slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
