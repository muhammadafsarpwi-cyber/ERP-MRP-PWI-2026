import { Injectable, Logger, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import * as jwt from 'jsonwebtoken';
import { DataSource } from 'typeorm';
import { withTransaction } from '../../../common/transaction.util';
import { AUTH_SESSION_TABLES_SQL } from '../auth-session.schema';
import { SessionIdentity, sessionIdentityOf } from '../session-identity';

export type SessionLoginMethod = 'PASSWORD' | 'FINGERPRINT';
export type SessionEndReason = 'LOGOUT' | 'IDLE_TIMEOUT' | 'FORCED';

interface KnownSession {
  /** Ended by a person; its tokens never work again. */
  ended: boolean;
  checkedAt: number;
}

/** How long an instance trusts what it knows about a session before reading it again. */
const RECHECK_MS = 60_000;
const MAX_KNOWN_SESSIONS = 5_000;
const SCHEMA_RETRY_MS = 60_000;
/** A slow audit write stops delaying the sign-in after this; it still completes. */
const MAX_AUDIT_WAIT_MS = 3_000;
/** Supabase refresh tokens have no expiry of their own; this matches JWT_REFRESH_EXPIRATION. */
const SESSION_IDLE_DAYS = 7;

/** Name, role and division of a user as they are now. */
const PERSON_SQL = `
  SELECT u.id AS user_id, u.auth_user_id, u.display_name, u.username,
         (SELECT string_agg(r.name, ', ' ORDER BY ur.created_at)
            FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
           WHERE ur.user_id = u.id AND ur.status = 'ACTIVE' AND r.status = 'ACTIVE') AS role_name,
         COALESCE(
           (SELECT d.name FROM public.divisions d WHERE d.id = u.default_division_id),
           (SELECT CASE WHEN count(*) = 0 OR bool_or(s.scope_level = 'COMPANY') THEN 'All divisions'
                        ELSE string_agg(DISTINCT d.name, ', ') END
              FROM public.user_organization_scopes s
              LEFT JOIN public.divisions d ON d.id = s.division_id
             WHERE s.user_id = u.id AND s.status = 'ACTIVE')
         ) AS division_name
    FROM public.erp_users u
   WHERE u.auth_user_id = $2::uuid`;

const INSERT_SESSION_SQL = `
  INSERT INTO public.user_auth_sessions
         (id, user_id, auth_user_id, display_name, username, role_name, division_name,
          login_method, login_at, last_seen_at, expires_at, ip_address, user_agent)
  SELECT $1::uuid, p.user_id, p.auth_user_id, p.display_name, p.username, p.role_name, p.division_name,
         $3::varchar, $4::timestamptz, now(), $5::timestamptz, $6::varchar, $7::text
    FROM person p
  ON CONFLICT (id) DO NOTHING`;

/** Writes the audit row for sessions changed by a preceding CTE named `s`. */
const auditFrom = (columns: { event: string; at: string; details: string; actorId?: string; actorName?: string }) => `
  INSERT INTO public.user_auth_audit_logs
         (session_id, event_type, occurred_at, details, actor_user_id, actor_name,
          user_id, display_name, username, role_name, division_name,
          login_at, logout_at, last_seen_at, ip_address, user_agent)
  SELECT s.id, ${columns.event}, ${columns.at}, ${columns.details},
         ${columns.actorId ?? 'NULL::uuid'}, ${columns.actorName ?? 'NULL::text'},
         s.user_id, s.display_name, s.username, s.role_name, s.division_name,
         s.login_at, s.logout_at, s.last_seen_at, s.ip_address, s.user_agent
    FROM s
  RETURNING session_id`;

/**
 * Tracks ERP sign-ins. Nothing runs on a timer: sessions are recorded at login
 * and logout, "last seen" is updated by the auth check of ordinary requests, and
 * expired sessions are closed when an administrator opens the audit page.
 *
 * Tracking never blocks a sign-in or sign-out. If the database cannot answer,
 * the token's own validity decides, exactly as before sessions were tracked.
 */
@Injectable()
export class AuthSessionService implements OnModuleInit {
  private readonly logger = new Logger(AuthSessionService.name);
  private readonly known = new Map<string, KnownSession>();
  /** One lookup per session at a time, so a page's parallel requests share it. */
  private readonly lookups = new Map<string, Promise<boolean>>();
  private tables: Promise<boolean> | null = null;
  private tablesRetryAt = 0;

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /** Checked in the background, so a slow database never delays startup. */
  onModuleInit(): void {
    void this.ready();
  }

  /** True once the tables exist. Never rejects; a failure is retried after a minute. */
  ready(): Promise<boolean> {
    if (this.tables) return this.tables;
    if (Date.now() < this.tablesRetryAt) return Promise.resolve(false);
    this.tables = (async () => {
      const [{ found }] = await this.dataSource.query(
        `SELECT to_regclass('public.user_auth_sessions') IS NOT NULL
            AND to_regclass('public.user_auth_audit_logs') IS NOT NULL AS found`,
      );
      if (found) return true;
      await withTransaction(this.dataSource, async (manager) => {
        await manager.query(`SELECT pg_advisory_xact_lock(hashtext('user_auth_sessions_v1'))`);
        await manager.query(AUTH_SESSION_TABLES_SQL);
      });
      this.logger.log('Created the login session and audit tables');
      return true;
    })().catch((error: Error) => {
      this.tables = null;
      this.tablesRetryAt = Date.now() + SCHEMA_RETRY_MS;
      this.logger.error(`Login session tracking is not available: ${error.message}`);
      return false;
    });
    return this.tables;
  }

  // ------------------------------------------------------------------
  // Sign-in, refresh and the per-request check
  // ------------------------------------------------------------------

  /** Records a completed sign-in. Never throws. */
  async recordLogin(
    req: any,
    session: { token: string; refreshToken: string },
    method: SessionLoginMethod,
  ): Promise<void> {
    const identity = sessionIdentityOf(session.token);
    if (!identity) return;
    this.remember(identity.sessionId, false);
    const write = (async () => {
      if (!(await this.ready())) return;
      await this.dataSource.query(
        `WITH person AS (${PERSON_SQL}), s AS (${INSERT_SESSION_SQL} RETURNING *)
         ${auditFrom({
           event: `'LOGIN'`,
           at: 's.login_at',
           details: `CASE s.login_method WHEN 'FINGERPRINT' THEN 'Fingerprint' ELSE 'Password' END`,
         })}`,
        this.sessionParams(req, identity, method, new Date(), expiryOf(session.refreshToken)),
      );
    })().catch((error: Error) => this.logger.error(`Failed to record a login: ${error.message}`));
    await Promise.race([write, new Promise<void>((resolve) => setTimeout(resolve, MAX_AUDIT_WAIT_MS).unref())]);
  }

  /** Rejects a verified access token whose session was signed out. */
  async assertActive(req: any, verifiedToken: string): Promise<void> {
    const identity = sessionIdentityOf(verifiedToken);
    if (!identity) return;
    const known = this.known.get(identity.sessionId);
    const isFresh = known && (known.ended || Date.now() - known.checkedAt < RECHECK_MS);
    if (isFresh ? known.ended : await this.isEnded(req, identity)) throw sessionEnded();
  }

  /** Keeps the session of a refreshed token open; rejects it when it was signed out. */
  async continueSession(req: any, session: { token: string; refreshToken: string }): Promise<void> {
    const identity = sessionIdentityOf(session.token);
    if (!identity) return;
    if (this.known.get(identity.sessionId)?.ended || (await this.isEnded(req, identity))) throw sessionEnded();
    try {
      if (!(await this.ready())) return;
      await this.dataSource.query(
        `UPDATE public.user_auth_sessions SET expires_at = $2::timestamptz
          WHERE id = $1::uuid AND logout_at IS NULL`,
        [identity.sessionId, expiryOf(session.refreshToken)],
      );
    } catch (error) {
      this.logger.warn(`Failed to extend a session: ${(error as Error).message}`);
    }
  }

  private isEnded(req: any, identity: SessionIdentity): Promise<boolean> {
    const { sessionId } = identity;
    let lookup = this.lookups.get(sessionId);
    if (!lookup) {
      lookup = this.lookUp(req, identity).finally(() => this.lookups.delete(sessionId));
      this.lookups.set(sessionId, lookup);
    }
    return lookup;
  }

  private async lookUp(req: any, identity: SessionIdentity): Promise<boolean> {
    const { sessionId } = identity;
    try {
      if (!(await this.ready())) return false;
      const [row] = await this.dataSource.query(
        `SELECT end_reason, last_seen_at < now() - interval '5 minutes' AS stale
           FROM public.user_auth_sessions WHERE id = $1::uuid`,
        [sessionId],
      );
      if (!row) {
        // Signed in before sessions were tracked: follow it, but it is not a new login.
        await this.followExisting(req, identity);
      } else if (row.end_reason && row.end_reason !== 'EXPIRED') {
        this.remember(sessionId, true);
        return true;
      } else if (row.end_reason || row.stale) {
        void this.touch(sessionId);
      }
      this.remember(sessionId, false);
      // A sign-out may have finished while this was reading.
      return this.known.get(sessionId)?.ended ?? false;
    } catch (error) {
      this.logger.warn(`Session check skipped: ${(error as Error).message}`);
      return this.known.get(sessionId)?.ended ?? false;
    }
  }

  /** Adds a session that is not in the table yet; does nothing when it is. */
  private async followExisting(req: any, identity: SessionIdentity): Promise<void> {
    await this.dataSource.query(
      `WITH person AS (${PERSON_SQL}) ${INSERT_SESSION_SQL}`,
      this.sessionParams(req, identity, 'EXISTING', identity.signedInAt, expiryOf()),
    );
  }

  /**
   * Moves "last seen" forward, at most once per 5 minutes per session even with
   * several instances. A session closed as expired whose token still works is
   * simply still in use, so it is opened again.
   */
  private async touch(sessionId: string): Promise<void> {
    await this.dataSource
      .query(
        `UPDATE public.user_auth_sessions
            SET last_seen_at = now(),
                expires_at = CASE WHEN logout_at IS NULL THEN expires_at ELSE $2::timestamptz END,
                logout_at = NULL, end_reason = NULL
          WHERE id = $1::uuid
            AND (end_reason = 'EXPIRED' OR (logout_at IS NULL AND last_seen_at < now() - interval '5 minutes'))`,
        [sessionId, expiryOf()],
      )
      .catch((error: Error) => this.logger.warn(`Failed to update last seen: ${error.message}`));
  }

  // ------------------------------------------------------------------
  // Ending sessions
  // ------------------------------------------------------------------

  /** Records a sign-out by the user and stops the session's tokens. Never throws. */
  async recordLogout(req: any, verifiedToken: string, reason: 'LOGOUT' | 'IDLE_TIMEOUT'): Promise<void> {
    const identity = sessionIdentityOf(verifiedToken);
    if (!identity || this.known.get(identity.sessionId)?.ended) return;
    try {
      if (!(await this.ready())) return;
      // Not through lookUp(): signing out must not count as activity.
      // A session from before this feature is followed first, so its logout is recorded.
      await this.followExisting(req, identity);
      await this.endSession(identity.sessionId, reason);
    } catch (error) {
      this.logger.error(`Failed to record a logout: ${(error as Error).message}`);
    } finally {
      this.remember(identity.sessionId, true);
    }
  }

  /** Signs a session out on behalf of an administrator; false when it had already ended. */
  async forceSignOut(sessionId: string, actor: { id: string; name: string }): Promise<boolean> {
    const ended = await this.endSession(sessionId.toLowerCase(), 'FORCED', actor);
    if (ended) this.remember(sessionId.toLowerCase(), true);
    return ended;
  }

  /** Closes sessions whose refresh token has run out, dated when that happened. */
  async settleExpired(): Promise<void> {
    await this.dataSource.query(
      `WITH s AS (
         UPDATE public.user_auth_sessions SET logout_at = expires_at, end_reason = 'EXPIRED'
          WHERE logout_at IS NULL AND expires_at < now()
         RETURNING *
       )
       ${auditFrom({ event: `'SESSION_EXPIRED'`, at: 's.logout_at', details: `'Not used for ${SESSION_IDLE_DAYS} days'` })}`,
    );
  }

  /**
   * One statement, so the session and its audit row are saved together. A user
   * may still sign out of a session already closed as expired; its token would
   * otherwise open it again.
   */
  private async endSession(
    sessionId: string,
    reason: SessionEndReason,
    actor?: { id: string; name: string },
  ): Promise<boolean> {
    const rows = await this.dataSource.query(
      `WITH s AS (
         UPDATE public.user_auth_sessions
            SET logout_at = now(), end_reason = $2::varchar,
                last_seen_at = CASE WHEN $2::varchar = 'LOGOUT' THEN now() ELSE last_seen_at END
          WHERE id = $1::uuid
            AND (logout_at IS NULL OR (end_reason = 'EXPIRED' AND $2::varchar = 'LOGOUT'))
         RETURNING *
       )
       ${auditFrom({ event: '$3::varchar', at: 's.logout_at', details: '$4::text', actorId: '$5::uuid', actorName: '$6::text' })}`,
      [
        sessionId,
        reason,
        reason === 'LOGOUT' ? 'LOGOUT' : reason === 'FORCED' ? 'FORCE_LOGOUT' : 'SESSION_EXPIRED',
        reason === 'LOGOUT' ? 'Signed out' : reason === 'FORCED' ? 'Signed out by an administrator' : 'No activity on the device',
        actor?.id ?? null,
        actor?.name ?? null,
      ],
    );
    return rows.length > 0;
  }

  // ------------------------------------------------------------------

  private sessionParams(
    req: any,
    identity: SessionIdentity,
    method: SessionLoginMethod | 'EXISTING',
    loginAt: Date,
    expiresAt: Date,
  ): unknown[] {
    return [
      identity.sessionId,
      identity.authUserId,
      method,
      loginAt,
      expiresAt,
      // `req.ip` follows the configured proxy trust, unlike the raw X-Forwarded-For header.
      req?.ip ? String(req.ip).slice(0, 45) : null,
      String(req?.headers?.['user-agent'] ?? '').slice(0, 500) || null,
    ];
  }

  private remember(sessionId: string, ended: boolean): void {
    // A signed-out session never becomes active again.
    if (!ended && this.known.get(sessionId)?.ended) return;
    if (this.known.size >= MAX_KNOWN_SESSIONS) this.known.clear(); // read again from the database
    this.known.set(sessionId, { ended, checkedAt: Date.now() });
  }
}

function sessionEnded(): UnauthorizedException {
  return new UnauthorizedException('Your session has ended. Please sign in again.');
}

/** Local refresh tokens carry their expiry; Supabase ones are opaque. */
function expiryOf(refreshToken?: string): Date {
  const exp = Number((refreshToken && (jwt.decode(refreshToken) as { exp?: number } | null)?.exp) || 0);
  return exp ? new Date(exp * 1000) : new Date(Date.now() + SESSION_IDLE_DAYS * 86_400_000);
}
