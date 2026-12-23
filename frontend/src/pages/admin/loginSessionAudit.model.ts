import type { Cell, Mode, Sheet } from '../../components/maintenanceDashboard/report';
import { exportSheets } from '../../components/maintenanceDashboard/report';

// ─── Contract of GET /auth/admin/sessions-overview ──────────────────────────

export type AuthEventType = 'LOGIN' | 'LOGOUT' | 'SESSION_EXPIRED' | 'FORCE_LOGOUT';

interface SessionPerson {
  userId: string;
  displayName: string;
  username: string | null;
  roleName: string | null;
  divisionName: string | null;
}

export interface OnlineSession extends SessionPerson {
  sessionId: string;
  avatarUrl: string | null;
  loginMethod: 'PASSWORD' | 'FINGERPRINT' | 'EXISTING';
  loginAt: string;
  lastSeenAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  loginsToday: number;
  logoutsToday: number;
  isCurrent: boolean;
}

export interface AuthHistoryRow extends SessionPerson {
  id: string;
  eventType: AuthEventType;
  occurredAt: string;
  details: string | null;
  actorName: string | null;
  loginAt: string;
  logoutAt: string | null;
  lastSeenAt: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface DailyUserCount {
  day: string;
  userId: string;
  displayName: string;
  username: string | null;
  logins: number;
  logouts: number;
  expired: number;
  forced: number;
}

export interface SessionsOverview {
  checkedAt: string;
  onlineWindowMinutes: number;
  summary: {
    onlineUsers: number;
    onlineSessions: number;
    loginsToday: number;
    logoutsToday: number;
    expiredToday: number;
    forcedToday: number;
    uniqueUsersToday: number;
  };
  online: OnlineSession[];
  daily: DailyUserCount[];
  /** The range has more user-days than were returned; the oldest are left out. */
  dailyTruncated: boolean;
  history: { rows: AuthHistoryRow[]; total: number; page: number; limit: number };
  users: Array<{ id: string; displayName: string; username: string | null; email: string }>;
}

export const EVENT_LABELS: Record<AuthEventType, string> = {
  LOGIN: 'Login',
  LOGOUT: 'Logout',
  SESSION_EXPIRED: 'Session expired',
  FORCE_LOGOUT: 'Forced sign-out',
};

// ─── Pakistan time ──────────────────────────────────────────────────────────

const PKT = 'Asia/Karachi';
const DAY_MS = 86_400_000;

/** YYYY-MM-DD in Pakistan, whatever the computer's own time zone. */
export const todayPkt = (at: Date = new Date()): string => at.toLocaleDateString('sv-SE', { timeZone: PKT });

export const shiftDay = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export const timePkt = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-GB', { timeZone: PKT, hourCycle: 'h23' });

export const dateTimePkt = (iso: string | null): string =>
  iso
    ? new Date(iso)
        .toLocaleString('en-GB', {
          timeZone: PKT, day: '2-digit', month: 'short', year: 'numeric',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
        })
        .replace(',', '')
    : '—';

export const dayLabel = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
  });

export const agoLabel = (iso: string, checkedAt: string): string => {
  const minutes = Math.floor((Date.parse(checkedAt) - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'Less than a minute ago';
  return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
};

/** "Chrome on Windows". Order matters: Edge, Opera and Samsung also say Chrome, and Chrome says Safari. */
export function deviceLabel(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const pick = (options: Array<[RegExp, string]>) => options.find(([pattern]) => pattern.test(userAgent))?.[1];
  const browser = pick([
    [/Edg(e|A|iOS)?\//, 'Edge'], [/OPR\//, 'Opera'], [/SamsungBrowser\//, 'Samsung Internet'],
    [/Firefox\/|FxiOS\//, 'Firefox'], [/Chrome\/|CriOS\//, 'Chrome'], [/Safari\//, 'Safari'],
  ]);
  const system = pick([
    [/Android/, 'Android'], [/iPhone|iPad/, 'iOS'], [/Windows/, 'Windows'],
    [/Mac OS X|Macintosh/, 'Mac'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux'],
  ]);
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? 'Unknown device';
}

// ─── Filters ────────────────────────────────────────────────────────────────

export interface AuditFilters {
  userId?: string;
  eventType?: AuthEventType;
  from: string;
  to: string;
}

export const defaultFilters = (): AuditFilters => ({ from: shiftDay(todayPkt(), -6), to: todayPkt() });

/** A range that ended "today" keeps ending today when the page stays open past midnight. */
export function rollForward(filters: AuditFilters, chosenOn: string): AuditFilters {
  const today = todayPkt();
  if (filters.to !== chosenOn || today === chosenOn) return filters;
  const days = Math.round((Date.parse(today) - Date.parse(chosenOn)) / DAY_MS);
  return { ...filters, from: shiftDay(filters.from, days), to: today };
}

export const sumDaily = (rows: readonly DailyUserCount[]) =>
  rows.reduce(
    (total, row) => ({
      logins: total.logins + row.logins,
      logouts: total.logouts + row.logouts,
      expired: total.expired + row.expired,
      forced: total.forced + row.forced,
    }),
    { logins: 0, logouts: 0, expired: 0, forced: 0 },
  );

// ─── Export Excel / Export PDF / Print View ─────────────────────────────────

export const EXPORT_LIMIT = 5000;

export function exportAudit(mode: Mode, data: SessionsOverview, filters: AuditFilters): Promise<void> {
  const text = (value: string | null): Cell => value || '—';
  const daily = sumDaily(data.daily);
  const { rows, total } = data.history;

  const sheets: Sheet[] = [
    {
      name: 'Online Users Now',
      columns: ['User', 'Username', 'Role', 'Division', 'Login Time (PKT)', 'Last Activity (PKT)', 'Logins Today', 'Logouts Today', 'IP Address', 'Device'],
      rows: data.online.map((s) => [
        s.displayName, text(s.username), text(s.roleName), text(s.divisionName), dateTimePkt(s.loginAt), dateTimePkt(s.lastSeenAt),
        s.loginsToday, s.logoutsToday, text(s.ipAddress), deviceLabel(s.userAgent),
      ]),
      totals: [[`Total: ${data.summary.onlineUsers} users, ${data.online.length} sessions`, '', '', '', '', '', '', '', '', '']],
    },
    {
      name: 'Login & Logout History',
      columns: ['Time (PKT)', 'Event', 'User', 'Username', 'Role', 'Division', 'Login Time (PKT)', 'Logout Time (PKT)', 'Last Seen (PKT)', 'Details', 'Signed Out By', 'IP Address', 'Device'],
      rows: rows.map((r) => [
        dateTimePkt(r.occurredAt), EVENT_LABELS[r.eventType], r.displayName, text(r.username), text(r.roleName), text(r.divisionName),
        dateTimePkt(r.loginAt), dateTimePkt(r.logoutAt), dateTimePkt(r.lastSeenAt), text(r.details), text(r.actorName),
        text(r.ipAddress), deviceLabel(r.userAgent),
      ]),
      totals: [[rows.length < total ? `Latest ${rows.length} of ${total} events` : `Total: ${total} events`, ...Array(12).fill('')]],
    },
    {
      name: 'Daily Totals by User',
      columns: ['Date', 'User', 'Username', 'Logins', 'Logouts', 'Expired', 'Forced'],
      rows: data.daily.map((d) => [dayLabel(d.day), d.displayName, text(d.username), d.logins, d.logouts, d.expired, d.forced]),
      totals: [[data.dailyTruncated ? 'Total of the rows shown (older days left out)' : 'Total', '', '', daily.logins, daily.logouts, daily.expired, daily.forced]],
    },
  ];

  const user = data.users.find((u) => u.id === filters.userId);
  const caption = [
    `History: ${dayLabel(filters.from)} to ${dayLabel(filters.to)}`,
    `User: ${user ? `${user.displayName} (${user.email})` : 'All users'}`,
    `Event: ${filters.eventType ? EVENT_LABELS[filters.eventType] : 'All events'}`,
    `Checked at ${dateTimePkt(data.checkedAt)} PKT`,
  ].join(', ');
  return exportSheets(mode, sheets, caption, 'Login & Session Audit', `Login-Session-Audit-${todayPkt()}`);
}
