import { HttpException, HttpStatus, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { auditActorFromRequest, recordActivityLog } from '../../../common/utils/activity-log.util';

/** Failures inside the window that start the cooldown for one identifier on one IP. */
const MAX_USER_FAILURES = 3;
/** Same for a whole IP: higher, because the factory shares one internet connection. */
const MAX_IP_FAILURES = 20;
const FAILURE_WINDOW_MS = 60_000;
const COOLDOWN_MS = 5 * 60_000;
const MAX_TRACKED_KEYS = 50_000;

interface AttemptState {
  failures: number[];
  /** Attempts still being checked, so parallel guesses cannot slip past the limit. */
  pending: number;
  blockedUntil: number;
}

export type LoginMethod = 'password' | 'fingerprint';

/**
 * Failed-login limit for password and fingerprint sign-in. Within 60 seconds,
 * 3 failures block that identifier on that IP address, and 20 failures block
 * the whole IP address, for 5 minutes. A successful login clears both counters.
 *
 * Runs in every environment, unlike AuthRateLimitGuard, which limits request
 * volume. State lives in this process; use a shared store before running more
 * than one backend instance.
 */
@Injectable()
export class LoginAttemptService {
  private readonly logger = new Logger(LoginAttemptService.name);
  private readonly states = new Map<string, AttemptState>();

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /** Runs `attempt` unless blocked. Only a 401 counts as a failed login. */
  async run<T>(req: any, method: LoginMethod, rawIdentifier: unknown, attempt: () => Promise<T>): Promise<T> {
    const identifier = (String(rawIdentifier ?? '').trim().toLowerCase() || 'unknown').slice(0, 200);
    const ip = String(req?.ip || req?.socket?.remoteAddress || 'unknown');
    const ipKey = `ip:${ip}`;
    const userKey = `user:${ip}:${identifier}`;

    this.sweep();
    const blockedUntil = Math.max(this.stateOf(ipKey).blockedUntil, this.stateOf(userKey).blockedUntil);
    if (blockedUntil > Date.now()) {
      this.audit(req, 'LOGIN_BLOCKED', method, identifier, 'Blocked: cooldown after repeated failed logins');
      throw this.tooManyAttempts(req, blockedUntil);
    }

    const user = this.stateOf(userKey);
    if (recentFailures(user) + user.pending >= MAX_USER_FAILURES) {
      throw new HttpException(
        'A login for this account is already being checked. Please wait a moment and try again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    user.pending += 1;
    try {
      const result = await attempt();
      this.states.delete(ipKey);
      this.states.delete(userKey);
      return result;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        const userBlocked = this.recordFailure(userKey, MAX_USER_FAILURES);
        const ipBlocked = this.recordFailure(ipKey, MAX_IP_FAILURES);
        const blocked = ipBlocked ? 'this IP address' : userBlocked ? 'this login' : null;
        this.audit(
          req,
          'LOGIN_FAILED',
          method,
          identifier,
          `Failed ${method} login${blocked ? `; ${blocked} is blocked for 5 minutes` : ''}`,
        );
      }
      throw error;
    } finally {
      user.pending -= 1;
    }
  }

  private stateOf(key: string): AttemptState {
    let state = this.states.get(key);
    if (!state) {
      state = { failures: [], pending: 0, blockedUntil: 0 };
      this.states.set(key, state);
    }
    return state;
  }

  /** Returns true when this failure starts the cooldown. */
  private recordFailure(key: string, maxFailures: number): boolean {
    const now = Date.now();
    const state = this.stateOf(key);
    if (state.blockedUntil > now) return false;
    state.failures = state.failures.filter((at) => at > now - FAILURE_WINDOW_MS);
    state.failures.push(now);
    if (state.failures.length < maxFailures) return false;
    state.failures = [];
    state.blockedUntil = now + COOLDOWN_MS;
    return true;
  }

  private tooManyAttempts(req: any, blockedUntil: number): HttpException {
    const retryAfterSeconds = Math.max(1, Math.ceil((blockedUntil - Date.now()) / 1000));
    const minutes = Math.ceil(retryAfterSeconds / 60);
    req?.res?.setHeader?.('Retry-After', String(retryAfterSeconds));
    return new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'Too Many Requests',
        message: `Too many failed login attempts. Please wait ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} before trying again.`,
        retryAfterSeconds,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * Written in the background so it never delays or breaks the login response.
   * The identifier is what was typed, not a proven user, so it is stored as the
   * target and no actor is set.
   */
  private audit(req: any, action: string, method: LoginMethod, identifier: string, details: string): void {
    void recordActivityLog(this.dataSource.manager, {
      actor: { ipAddress: req?.ip ?? null, userAgent: auditActorFromRequest(req).userAgent },
      action,
      targetType: method === 'password' ? 'AUTH_PASSWORD' : 'AUTH_PASSKEY',
      targetId: identifier,
      targetName: identifier,
      details,
    }).catch((error: Error) => this.logger.error(`Failed to audit ${action}: ${error.message}`));
  }

  /** Drops idle entries once the map grows large; active cooldowns are kept. */
  private sweep(): void {
    if (this.states.size < MAX_TRACKED_KEYS) return;
    for (const [key, state] of this.states) {
      if (!state.pending && state.blockedUntil <= Date.now() && !recentFailures(state)) this.states.delete(key);
    }
  }
}

function recentFailures(state: AttemptState): number {
  const since = Date.now() - FAILURE_WINDOW_MS;
  return state.failures.filter((at) => at > since).length;
}
