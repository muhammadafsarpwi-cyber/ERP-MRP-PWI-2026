import { ConflictException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AVATAR_URL_SQL } from '../../user/avatar-url';
import { AuthEventType, OpenSessionStatus, SessionsOverviewQueryDto } from '../dto/session-audit.dto';
import { AuthSessionService } from './auth-session.service';

/** Seen by the auth check this recently, and not signed out, counts as online. */
const ONLINE_MINUTES = 15;
/** Sessions `s` whose tokens still work. */
const OPEN = `s.logout_at IS NULL AND s.expires_at > now()`;
/** The asking administrator ($1) is online by definition, even before "last seen" is saved. */
const IS_CURRENT = `COALESCE(s.id = $1::uuid, false)`;
const IS_ONLINE = `(${IS_CURRENT} OR s.last_seen_at >= now() - interval '${ONLINE_MINUTES} minutes')`;
const MAX_DAILY_ROWS = 5000;
/** Midnight in Pakistan at the start of today. */
const TODAY_START = `(date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')`;

export interface SessionPerson {
  userId: string;
  displayName: string;
  username: string | null;
  roleName: string | null;
  divisionName: string | null;
}

export interface OpenSession extends SessionPerson {
  sessionId: string;
  status: OpenSessionStatus;
  avatarUrl: string | null;
  loginMethod: string;
  loginAt: Date;
  lastSeenAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  loginsToday: number;
  logoutsToday: number;
  /** The session of the administrator who is asking. */
  isCurrent: boolean;
}

export interface AuthHistoryRow extends SessionPerson {
  id: string;
  eventType: AuthEventType;
  occurredAt: Date;
  details: string | null;
  actorName: string | null;
  loginAt: Date;
  logoutAt: Date | null;
  lastSeenAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface DailyUserCount extends Omit<SessionPerson, 'roleName' | 'divisionName'> {
  /** YYYY-MM-DD in Pakistan time. */
  day: string;
  logins: number;
  logouts: number;
  expired: number;
  forced: number;
}

export interface SessionsOverview {
  checkedAt: Date;
  onlineWindowMinutes: number;
  summary: {
    onlineUsers: number;
    onlineSessions: number;
    /** Open, but not used for longer than `onlineWindowMinutes`; not part of the online figures. */
    idleSessions: number;
    loginsToday: number;
    logoutsToday: number;
    expiredToday: number;
    forcedToday: number;
    uniqueUsersToday: number;
  };
  /** Online sessions first, then idle ones, most recently used first. */
  sessions: { rows: OpenSession[]; total: number; page: number; limit: number };
  daily: DailyUserCount[];
  /** The date range has more user-days than are returned; the oldest are left out. */
  dailyTruncated: boolean;
  history: { rows: AuthHistoryRow[]; total: number; page: number; limit: number };
  users: Array<{ id: string; displayName: string; username: string | null; email: string }>;
}

const countEvents = (type: AuthEventType) => `(count(*) FILTER (WHERE l.event_type = '${type}'))::int`;

@Injectable()
export class SessionAuditService {
  private readonly logger = new Logger(SessionAuditService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly sessions: AuthSessionService,
  ) {}

  async overview(query: SessionsOverviewQueryDto, currentSessionId: string | null): Promise<SessionsOverview> {
    await this.requireTables();
    // The only moment expiry matters is when someone looks, so no background job is needed.
    await this.sessions
      .settleExpired()
      .catch((error: Error) => this.logger.error(`Failed to close expired sessions: ${error.message}`));

    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const params = [query.userId ?? null, query.from ?? null, query.to ?? null];
    const inRange = `($1::uuid IS NULL OR l.user_id = $1::uuid)
       AND ($2::date IS NULL OR l.occurred_at >= $2::date::timestamp AT TIME ZONE 'Asia/Karachi')
       AND ($3::date IS NULL OR l.occurred_at < ($3::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi')`;
    const matching = `${inRange} AND ($4::varchar IS NULL OR l.event_type = $4::varchar)`;
    const eventType = query.eventType ?? null;

    const sessionPage = query.sessionPage ?? 1;
    const sessionLimit = query.sessionLimit ?? 25;
    const openParams = [currentSessionId, query.sessionUserId ?? null, query.sessionStatus ?? null];
    const openMatching = `($2::uuid IS NULL OR s.user_id = $2::uuid)
       AND ($3::varchar IS NULL OR ${IS_ONLINE} = ($3::varchar = 'ONLINE'))`;

    const [[today], [open], sessions, rows, [{ total }], daily, users] = await Promise.all([
      this.dataSource.query(
        `SELECT now() AS "checkedAt",
                ${countEvents('LOGIN')} AS "loginsToday", ${countEvents('LOGOUT')} AS "logoutsToday",
                ${countEvents('SESSION_EXPIRED')} AS "expiredToday", ${countEvents('FORCE_LOGOUT')} AS "forcedToday",
                (SELECT count(DISTINCT s.user_id)::int FROM public.user_auth_sessions s
                  WHERE s.last_seen_at >= ${TODAY_START}) AS "uniqueUsersToday"
           FROM public.user_auth_audit_logs l WHERE l.occurred_at >= ${TODAY_START}`,
      ),
      this.dataSource.query(
        `SELECT (count(DISTINCT s.user_id) FILTER (WHERE ${IS_ONLINE}))::int AS "onlineUsers",
                (count(*) FILTER (WHERE ${IS_ONLINE}))::int AS "onlineSessions",
                (count(*) FILTER (WHERE NOT ${IS_ONLINE}))::int AS "idleSessions",
                (count(*) FILTER (WHERE ${openMatching}))::int AS "matching"
           FROM public.user_auth_sessions s WHERE ${OPEN}`,
        openParams,
      ),
      this.dataSource.query(
        `SELECT s.id AS "sessionId", CASE WHEN ${IS_ONLINE} THEN 'ONLINE' ELSE 'IDLE' END AS status, s.user_id AS "userId", s.display_name AS "displayName", s.username,
                s.role_name AS "roleName", s.division_name AS "divisionName",
                ${AVATAR_URL_SQL('u')} AS "avatarUrl",
                s.login_method AS "loginMethod", s.login_at AS "loginAt",
                CASE WHEN ${IS_CURRENT} THEN now() ELSE s.last_seen_at END AS "lastSeenAt",
                s.ip_address AS "ipAddress", s.user_agent AS "userAgent",
                COALESCE(t.logins, 0) AS "loginsToday", COALESCE(t.logouts, 0) AS "logoutsToday",
                ${IS_CURRENT} AS "isCurrent"
           FROM public.user_auth_sessions s
           LEFT JOIN public.erp_users u ON u.id = s.user_id
           LEFT JOIN (SELECT l.user_id, ${countEvents('LOGIN')} AS logins, ${countEvents('LOGOUT')} AS logouts
                        FROM public.user_auth_audit_logs l WHERE l.occurred_at >= ${TODAY_START}
                       GROUP BY l.user_id) t ON t.user_id = s.user_id
          WHERE ${OPEN} AND ${openMatching}
          ORDER BY ${IS_ONLINE} DESC, s.last_seen_at DESC, s.id LIMIT $4::int OFFSET $5::int`,
        [...openParams, sessionLimit, (sessionPage - 1) * sessionLimit],
      ),
      this.dataSource.query(
        `SELECT l.id, l.event_type AS "eventType", l.occurred_at AS "occurredAt", l.details, l.actor_name AS "actorName",
                l.user_id AS "userId", l.display_name AS "displayName", l.username,
                l.role_name AS "roleName", l.division_name AS "divisionName",
                l.login_at AS "loginAt", l.logout_at AS "logoutAt", l.last_seen_at AS "lastSeenAt",
                l.ip_address AS "ipAddress", l.user_agent AS "userAgent"
           FROM public.user_auth_audit_logs l WHERE ${matching}
          ORDER BY l.occurred_at DESC, l.id LIMIT $5::int OFFSET $6::int`,
        [...params, eventType, limit, (page - 1) * limit],
      ),
      this.dataSource.query(`SELECT count(*)::int AS total FROM public.user_auth_audit_logs l WHERE ${matching}`, [
        ...params,
        eventType,
      ]),
      this.dataSource.query(
        `SELECT to_char(l.occurred_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS day, l.user_id AS "userId",
                (array_agg(l.display_name ORDER BY l.occurred_at DESC))[1] AS "displayName",
                (array_agg(l.username ORDER BY l.occurred_at DESC))[1] AS username,
                ${countEvents('LOGIN')} AS logins, ${countEvents('LOGOUT')} AS logouts,
                ${countEvents('SESSION_EXPIRED')} AS expired, ${countEvents('FORCE_LOGOUT')} AS forced
           FROM public.user_auth_audit_logs l WHERE ${inRange}
          GROUP BY 1, 2 ORDER BY 1 DESC, 3, 2 LIMIT ${MAX_DAILY_ROWS + 1}`,
        params,
      ),
      this.dataSource.query(
        `SELECT id, display_name AS "displayName", username, email FROM public.erp_users ORDER BY display_name, email`,
      ),
    ]);

    const { checkedAt, ...counts } = today;
    const { matching: matchingSessions, ...openCounts } = open;
    return {
      checkedAt,
      onlineWindowMinutes: ONLINE_MINUTES,
      summary: { ...openCounts, ...counts },
      sessions: { rows: sessions, total: matchingSessions, page: sessionPage, limit: sessionLimit },
      daily: daily.slice(0, MAX_DAILY_ROWS),
      dailyTruncated: daily.length > MAX_DAILY_ROWS,
      history: { rows, total, page, limit },
      users,
    };
  }

  async forceSignOut(sessionId: string, actor: { id: string; name: string }): Promise<void> {
    await this.requireTables();
    if (!(await this.sessions.forceSignOut(sessionId, actor))) {
      throw new ConflictException('This session has already ended. Click Refresh to see the open sessions.');
    }
  }

  private async requireTables(): Promise<void> {
    if (await this.sessions.ready()) return;
    throw new ServiceUnavailableException('Login tracking is not available right now. Please try again in a minute.');
  }
}
