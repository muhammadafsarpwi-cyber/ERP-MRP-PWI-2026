import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'crypto';

type RateLimitBucket = { count: number; resetAt: number };

/**
 * Which limits apply to a public auth endpoint.
 *
 *  - `credentials` (default): login / forgot-password / reset-password.
 *      10 attempts per IP + email, and 100 per IP across all emails
 *      (stops password spraying while a whole office behind one NAT IP
 *      can still sign in).
 *  - `refresh`: token refresh.
 *      Keyed by the (hashed) refresh token, i.e. per session — never shared
 *      between users. A generous per-IP ceiling only stops floods.
 *  - `preview`: the login-page name/avatar lookup.
 *      Per IP only: varying the identifier is exactly what an account
 *      enumeration attempt does, so it must not earn a fresh bucket.
 */
export type AuthRateLimitProfile = 'credentials' | 'refresh' | 'preview';

export const AUTH_RATE_LIMIT_PROFILE_KEY = 'auth_rate_limit_profile';
export const AuthRateLimitProfileName = (profile: AuthRateLimitProfile) =>
  SetMetadata(AUTH_RATE_LIMIT_PROFILE_KEY, profile);

interface LimitRule {
  /** Bucket key; `null` means the rule does not apply to this request. */
  key: string | null;
  max: number;
}

const WINDOW_MS = 15 * 60 * 1000;
const MAX_BUCKETS = 50_000;
const SWEEP_EVERY_MS = 60 * 1000;

export const AUTH_RATE_LIMITS = {
  credentialsPerIpAndEmail: 10,
  credentialsPerIp: 100,
  refreshPerSession: 30,
  refreshPerIp: 600,
  previewPerIp: 120,
} as const;

/**
 * Small, dependency-free protection for public auth endpoints.
 *
 * The client IP comes from `request.ip`, which is only the real client
 * address when Express `trust proxy` is configured for the hosting platform
 * (see TRUST_PROXY in main.ts). Without it, every user behind Render's proxy
 * shares one IP.
 *
 * Buckets live in this process only; use a shared store (e.g. Redis) before
 * running more than one backend instance.
 */
@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  private readonly buckets = new Map<string, RateLimitBucket>();
  private lastSweep = 0;

  constructor(private readonly reflector?: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (process.env.NODE_ENV === 'development') {
      return true;
    }
    const request = context.switchToHttp().getRequest();
    const profile =
      this.reflector?.getAllAndOverride<AuthRateLimitProfile>(AUTH_RATE_LIMIT_PROFILE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? 'credentials';

    const now = Date.now();
    this.sweep(now);

    const rules = this.rulesFor(profile, request);
    // Check every rule first so a rejected request does not consume quota.
    for (const rule of rules) {
      if (!rule.key) continue;
      const bucket = this.buckets.get(rule.key);
      if (bucket && bucket.resetAt > now && bucket.count >= rule.max) {
        throw new HttpException('Too many attempts. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
      }
    }
    for (const rule of rules) {
      if (!rule.key) continue;
      const bucket = this.buckets.get(rule.key);
      if (!bucket || bucket.resetAt <= now) {
        this.buckets.set(rule.key, { count: 1, resetAt: now + WINDOW_MS });
      } else {
        bucket.count += 1;
      }
    }
    return true;
  }

  private rulesFor(profile: AuthRateLimitProfile, request: any): LimitRule[] {
    const ip = String(request.ip || request.socket?.remoteAddress || 'unknown');
    const route = String(request.route?.path || request.path || 'auth');

    if (profile === 'refresh') {
      const token = typeof request.body?.refreshToken === 'string' ? request.body.refreshToken : '';
      return [
        { key: token ? `refresh:token:${sha256(token)}` : null, max: AUTH_RATE_LIMITS.refreshPerSession },
        { key: `refresh:ip:${ip}`, max: AUTH_RATE_LIMITS.refreshPerIp },
      ];
    }

    if (profile === 'preview') {
      return [{ key: `preview:ip:${ip}`, max: AUTH_RATE_LIMITS.previewPerIp }];
    }

    const email = typeof request.body?.email === 'string' ? request.body.email.trim().toLowerCase() : '';
    return [
      { key: email ? `${route}:ip-email:${ip}:${email}` : null, max: AUTH_RATE_LIMITS.credentialsPerIpAndEmail },
      { key: `${route}:ip:${ip}`, max: AUTH_RATE_LIMITS.credentialsPerIp },
    ];
  }

  /** Drop expired buckets so memory does not grow without bound. */
  private sweep(now: number): void {
    if (now - this.lastSweep < SWEEP_EVERY_MS && this.buckets.size < MAX_BUCKETS) return;
    this.lastSweep = now;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
    // Still over the cap (e.g. a flood of distinct keys): start fresh rather
    // than grow forever. Worst case this briefly relaxes limits.
    if (this.buckets.size >= MAX_BUCKETS) this.buckets.clear();
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
