import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import { authLookupCache } from './auth-lookup-cache';
import { cacheInvalidationBus } from './cache-invalidation-bus';
import type { DatabaseScope } from './database-version.service';

export interface CacheRule {
  id: string;
  pattern: RegExp;
  ttlMs: number;
  tags: string[];
  perUser?: boolean;
  excludePattern?: RegExp;
  /**
   * After `ttlMs` the entry is not thrown away: while no relevant row in the
   * database has changed since it was built, it is served for up to `maxAgeMs`.
   * Leave out for data that changes without a counted write (chat, unread counts).
   */
  revalidate?: { scope: DatabaseScope; maxAgeMs: number };
}

interface CacheEntry {
  key: string;
  value: unknown;
  etag: string;
  expiresAt: number;
  /** Past this moment the entry is never served, changed or not. */
  discardAt: number;
  /** `DatabaseVersionService` version read before the response was built. */
  version: string | null;
  tags: Set<string>;
  bytes: number;
}

const MINUTE_MS = 60_000;
/** Lists of master data only. */
const MASTERS = { scope: 'masters', maxAgeMs: 15 * MINUTE_MS } as const;
/** Lists and reports built from any business table. */
const BUSINESS = { scope: 'all', maxAgeMs: 10 * MINUTE_MS } as const;
/** Screens people watch during the day. */
const DASHBOARD = { scope: 'all', maxAgeMs: 5 * MINUTE_MS } as const;

/** How long an unchanged entry is served before the database is asked again. */
const RECHECK_MS = 20_000;

const DEFAULT_CACHE_RULES: CacheRule[] = [
  {
    id: 'team-chat:users',
    pattern: /^\/team-chat\/users$/,
    ttlMs: 15_000,
    tags: ['team-chat:users'],
    perUser: true,
  },
  {
    id: 'team-chat:conversations',
    pattern: /^\/team-chat\/conversations$/,
    ttlMs: 15_000,
    tags: ['team-chat:conversations'],
    perUser: true,
  },
  {
    id: 'team-chat:attachment',
    pattern: /^\/team-chat\/messages\/[^/]+\/attachment$/,
    ttlMs: 60_000,
    tags: ['team-chat:attachment'],
    perUser: true,
  },
  {
    id: 'items-lookup',
    pattern: /^\/(master-data\/)?items\/lookup$/,
    ttlMs: 120_000,
    revalidate: MASTERS,
    tags: ['items'],
  },
  {
    // The list depends only on the query and the caller's division scope, and
    // both are in the key, so colleagues can share one copy of it.
    id: 'items-list',
    pattern: /^\/(master-data\/)?items$/,
    ttlMs: 60_000,
    revalidate: MASTERS,
    tags: ['items'],
  },
  {
    id: 'items',
    perUser: true,
    pattern: /^\/(master-data\/)?items(\/.*)?$/,
    excludePattern: /\/(cleanup|delete-eligibility|stock-ledger|inventory|production-history|qr|convert)$/,
    ttlMs: 60_000,
    revalidate: BUSINESS,
    tags: ['items'],
  },
  {
    id: 'machines',
    perUser: true,
    pattern: /^\/(production\/)?machines(\/.*)?$/,
    excludePattern: /\/(?:qr$|lifecycle(?:\/|$))/,
    ttlMs: 30_000,
    revalidate: DASHBOARD,
    tags: ['machines'],
  },
  {
    id: 'departments',
    pattern: /^\/(organization\/)?departments(\/.*)?$/,
    ttlMs: 60_000,
    revalidate: MASTERS,
    tags: ['departments'],
  },
  {
    id: 'divisions',
    pattern: /^\/divisions(\/.*)?$/,
    ttlMs: 60_000,
    revalidate: MASTERS,
    tags: ['divisions'],
  },
  {
    id: 'warehouses',
    pattern: /^\/((organization\/)?warehouses|store\/stores)(\/[^/]+)?$/,
    ttlMs: 60_000,
    revalidate: BUSINESS,
    tags: ['warehouses'],
  },
  {
    id: 'uoms',
    pattern: /^\/(uoms|master-data\/uoms?|master-data\/uom-conversions)(\/.*)?$/,
    ttlMs: 60_000,
    revalidate: MASTERS,
    tags: ['uoms'],
  },
  {
    id: 'routings',
    pattern: /^\/production\/routings(\/.*)?$/,
    ttlMs: 60_000,
    revalidate: BUSINESS,
    tags: ['routings'],
  },
  {
    id: 'machine-tooling',
    pattern: /^\/machine-tooling\/components(\/[^/]+)?$/,
    ttlMs: 30_000,
    revalidate: BUSINESS,
    tags: ['machine-tooling'],
  },
  {
    id: 'sections-and-masters',
    pattern: /^\/(sections|master-data\/(operations|categories|item-types|route-types))(\/.*)?$/,
    ttlMs: 60_000,
    revalidate: MASTERS,
    tags: ['masters'],
  },
  {
    id: 'production-lookups',
    pattern: /^\/production\/(shifts|downtime-reasons)$/,
    ttlMs: 60_000,
    revalidate: MASTERS,
    tags: ['production-lookups', 'masters', 'machines', 'departments'],
  },
  {
    // The list only: balances and ledgers stay live.
    id: 'suppliers',
    pattern: /^\/procurement\/suppliers$/,
    ttlMs: 60_000,
    revalidate: MASTERS,
    tags: ['suppliers'],
    perUser: true,
  },
  {
    id: 'sales-analytics',
    pattern: /^\/sales\/analytics\/(dashboard|customer-analytics|customer-rankings|item-analytics|customer-item-matrix|order-fulfillment|finished-goods-availability|customer-outstanding|nipple-shipment-plan)$/,
    ttlMs: 60_000,
    revalidate: BUSINESS,
    tags: ['sales-analytics', 'nipple-alerts'],
    perUser: true,
  },
  {
    id: 'nipple-alerts',
    pattern: /^\/sales\/analytics\/nipple-import-alerts$/,
    ttlMs: 60_000,
    revalidate: BUSINESS,
    tags: ['nipple-alerts'],
    perUser: true,
  },
  {
    id: 'comm-summary',
    pattern: /^\/communication\/settings\/summary$/,
    ttlMs: 15_000,
    tags: ['comm-summary'],
    perUser: true,
  },
  {
    id: 'customers',
    pattern: /^\/(customer\/customers|sales\/orders\/meta\/customers)(\/.*)?$/,
    excludePattern: /\/analytics\//,
    ttlMs: 60_000,
    revalidate: BUSINESS,
    tags: ['customers'],
  },
  {
    id: 'dashboard-lookups',
    pattern: /^\/dashboard\/(divisions|sections|departments|shifts)$/,
    ttlMs: 60_000,
    revalidate: BUSINESS,
    tags: ['dashboard', 'masters'],
    perUser: true,
  },
  {
    id: 'dashboard-metrics',
    pattern: /^\/dashboard\/(summary|last-entry-date|production(\/trend)?|machines\/performance|items\/overview|inventory|procurement\/summary|sales\/summary|schedule(\/today)?|calendar-activity|alerts|activity|department-ledger)$/,
    ttlMs: 25_000,
    revalidate: DASHBOARD,
    tags: ['dashboard'],
    perUser: true,
  },
  {
    id: 'sales:order-command-overview',
    pattern: /^\/sales\/orders\/command-overview$/,
    ttlMs: 15_000,
    revalidate: DASHBOARD,
    tags: ['sales-command', 'sales-orders'],
    perUser: true,
  },
  {
    id: 'production:bulk-ledger',
    pattern: /^\/production\/inventory-report\/bulk-ledger$/,
    ttlMs: 60_000,
    revalidate: BUSINESS,
    tags: ['production:bulk-ledger'],
    perUser: false,
  },
  {
    id: 'finance:reports-and-coa',
    pattern: /^\/finance\/(accounts|accounts\/bank-cash|account-groups|reports\/(trial-balance|general-ledger|cash-bank-book|pl|balance-sheet|ar|ap))$/,
    ttlMs: 20_000,
    revalidate: BUSINESS,
    tags: ['finance'],
    perUser: true,
  },
  {
    id: 'sales-deliveries:list:v2',
    pattern: /^\/sales\/deliveries(\/next-gate-pass)?$/,
    ttlMs: 60_000,
    revalidate: DASHBOARD,
    tags: ['sales-deliveries', 'sales-analytics', 'sales-orders'],
    perUser: true,
  },
  {
    id: 'production:entries',
    pattern: /^\/production\/entries$/,
    ttlMs: 30_000,
    revalidate: BUSINESS,
    tags: ['production:entries', 'items', 'machines', 'departments', 'warehouses', 'masters'],
    perUser: true,
  },
  {
    id: 'sales-and-production:lists',
    pattern: /^\/(sales\/orders|production\/open-stock\/(history|matrix|items))$/,
    ttlMs: 30_000,
    revalidate: BUSINESS,
    tags: ['sales-analytics', 'sales-orders'],
    perUser: true,
  },
  {
    id: 'permissions-matrix',
    pattern: /^\/admin\/permissions-matrix$/,
    ttlMs: 120_000,
    revalidate: BUSINESS,
    tags: ['permissions-matrix'],
  },
  {
    id: 'store:issues-list',
    pattern: /^\/store\/(issues|material-issues(\/[^/]+)?)$/,
    ttlMs: 30_000,
    revalidate: BUSINESS,
    tags: ['store:issues', 'items', 'machines', 'departments'],
    perUser: true,
  },
  {
    id: 'store:store-items',
    pattern: /^\/store\/stores\/[^/]+\/items$/,
    ttlMs: 45_000,
    revalidate: DASHBOARD,
    tags: ['store:items', 'items'],
    perUser: true,
  },
  {
    id: 'store:personnel-suggestions',
    pattern: /^\/store\/issues\/personnel-suggestions$/,
    ttlMs: 60_000,
    revalidate: BUSINESS,
    tags: ['store:personnel', 'machines', 'departments'],
    perUser: false,
  },
  {
    id: 'store:part-machine-history',
    pattern: /^\/store\/(issues|issue-notes)\/part-machine-history$/,
    ttlMs: 30_000,
    revalidate: BUSINESS,
    tags: ['store:part-machine-history', 'store:issues', 'machines'],
    perUser: false,
  },
];

const INVALIDATION_RULES: Array<{ pattern: RegExp; tags: string[] | 'ALL' }> = [
  // Small lists that several modules write: any business write clears them.
  { pattern: /^\/(?!(?:auth|notifications|team-chat|ai)(?:\/|$))/, tags: ['suppliers', 'production-lookups'] },
  { pattern: /^\/(master-data\/)?items(\/|$)/, tags: ['items', 'store:items', 'routings', 'nipple-alerts', 'masters', 'dashboard', 'production:bulk-ledger'] },
  { pattern: /^\/(production\/)?machines(\/|$)/, tags: ['machines', 'store:personnel', 'store:part-machine-history', 'routings', 'machine-tooling', 'dashboard'] },
  { pattern: /^\/(organization\/)?departments(\/|$)/, tags: ['departments', 'store:personnel', 'divisions', 'machines', 'routings', 'masters', 'dashboard'] },
  { pattern: /^\/divisions(\/|$)/, tags: ['divisions', 'departments', 'warehouses', 'store:issues', 'store:items', 'items', 'routings', 'masters', 'dashboard', 'finance', 'permissions-matrix'] },
  { pattern: /^\/((organization\/)?warehouses|store\/stores)(\/|$)/, tags: ['warehouses', 'store:items', 'store:issues', 'routings', 'dashboard'] },
  { pattern: /^\/(uoms|master-data\/uoms?|master-data\/uom-conversions)(\/|$)/, tags: ['uoms', 'store:items', 'store:part-machine-history', 'items', 'routings', 'masters', 'dashboard', 'production:bulk-ledger'] },
  { pattern: /^\/production\/routings(\/|$)/, tags: ['routings', 'dashboard'] },
  { pattern: /^\/machine-tooling(\/|$)/, tags: ['machine-tooling', 'store:part-machine-history', 'machines', 'dashboard'] },
  { pattern: /^\/team-chat(\/|$)/, tags: ['team-chat:users', 'team-chat:conversations'] },
  { pattern: /^\/(sections|master-data\/(operations|categories|item-types|route-types))(\/|$)/, tags: ['masters', 'items', 'routings', 'dashboard'] },
  { pattern: /^\/customer(\/|$)/, tags: ['customers', 'dashboard', 'finance'] },
  { pattern: /^\/(sales|procurement|inventory|production|store|bom|raw-material-receiving)(\/|$)/, tags: ['production:entries', 'sales-deliveries', 'sales-analytics', 'nipple-alerts', 'routings', 'dashboard', 'sales-command', 'sales-orders', 'production:bulk-ledger', 'finance', 'store:issues', 'store:items', 'store:part-machine-history', 'store:personnel'] },
  { pattern: /^\/finance(\/|$)/, tags: ['finance', 'dashboard'] },
  { pattern: /^\/(notifications|communication)(\/|$)/, tags: ['comm-summary'] },
  { pattern: /^\/admin\/(users|roles|permissions|permissions-matrix|recycle-bin)(\/|$)/, tags: 'ALL' },
];

@Injectable()
export class ResponseCacheService {
  private static readonly MAX_ENTRIES = 500;
  // Serialized payload budget, not an estimate of V8 heap usage.
  private static readonly MAX_BYTES = 32 * 1024 * 1024;
  private storedBytes = 0;
  private readonly store = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, {
    promise: Promise<{ value: unknown; etag: string }>;
    tags: string[];
  }>();

  normalizeApiPath(rawUrlOrPath: string): string {
    const pathOnly = String(rawUrlOrPath || '').split('?')[0];
    return pathOnly.replace(/\/+$/, '').replace(/^\/api\/v1(?=\/|$)/, '') || '/';
  }

  matchRule(rawPath: string): CacheRule | null {
    const normalized = this.normalizeApiPath(rawPath);
    for (const rule of DEFAULT_CACHE_RULES) {
      if (rule.pattern.test(normalized)) {
        if (rule.excludePattern && rule.excludePattern.test(normalized)) {
          return null;
        }
        return rule;
      }
    }
    return null;
  }

  computeEtag(value: unknown): string {
    return this.etagForJson(JSON.stringify(value) ?? '');
  }

  private etagForJson(json: string): string {
    const hash = crypto.createHash('sha1').update(json).digest('base64url').slice(0, 16);
    return `W/"rc-${hash}"`;
  }

  private evict(key: string): void {
    const entry = this.store.get(key);
    if (entry) this.storedBytes -= entry.bytes;
    this.store.delete(key);
  }

  bypass(key: string, tags: string[]): void {
    this.evict(key);
    this.inFlight.delete(key);
    cacheInvalidationBus.emit(tags);
  }

  get(key: string): CacheEntry | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    const now = Date.now();
    if (now >= entry.expiresAt) {
      if (now >= entry.discardAt) this.evict(key);
      return null;
    }
    // Refresh insertion order for lightweight LRU eviction
    this.store.delete(key);
    this.store.set(key, entry);
    return entry;
  }

  /**
   * An expired entry that may be served again if the database has not changed.
   * Null when there is none, so callers can skip the check.
   */
  getExpired(key: string): CacheEntry | null {
    const entry = this.store.get(key);
    return entry?.version && Date.now() < entry.discardAt ? entry : null;
  }

  /** Serves `entry` a little longer. False when a write removed it in the meantime. */
  renew(entry: CacheEntry): boolean {
    if (this.store.get(entry.key) !== entry) return false;
    entry.expiresAt = Math.min(Date.now() + RECHECK_MS, entry.discardAt);
    this.store.delete(entry.key);
    this.store.set(entry.key, entry);
    return true;
  }

  set(
    key: string,
    value: unknown,
    ttlMs: number,
    tags: string[],
    revalidation?: { version: string | null; maxAgeMs: number; builtAt: number },
  ): string {
    const json = JSON.stringify(value) ?? '';
    const etag = this.etagForJson(json);
    const bytes = Buffer.byteLength(json);
    this.evict(key);
    if (bytes > ResponseCacheService.MAX_BYTES) return etag;

    const now = Date.now();
    for (const [id, entry] of this.store) {
      if (entry.discardAt <= now) this.evict(id);
    }
    while (this.store.size >= ResponseCacheService.MAX_ENTRIES ||
           this.storedBytes + bytes > ResponseCacheService.MAX_BYTES) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.evict(oldest);
    }
    this.storedBytes += bytes;
    const version = revalidation?.version ?? null;
    const expiresAt = Date.now() + ttlMs;
    this.store.set(key, {
      bytes,
      key,
      value,
      etag,
      expiresAt,
      discardAt: version ? Math.max(expiresAt, revalidation!.builtAt + revalidation!.maxAgeMs) : expiresAt,
      version,
      tags: new Set(tags),
    });
    return etag;
  }

  getInFlight(key: string): Promise<{ value: unknown; etag: string }> | undefined {
    return this.inFlight.get(key)?.promise;
  }

  setInFlight(key: string, promise: Promise<{ value: unknown; etag: string }>, tags: string[]): void {
    this.inFlight.set(key, { promise, tags });
  }

  // A read started before a write can finish afterwards. Only the current
  // owner may populate the cache or remove a newer request for the same key.
  finishFlight(key: string, promise: Promise<unknown>): boolean {
    if (this.inFlight.get(key)?.promise !== promise) return false;
    return this.inFlight.delete(key);
  }

  invalidateTags(tags: string[]): void {
    if (!tags || tags.length === 0) return;
    const tagSet = new Set(tags);
    cacheInvalidationBus.emit(Array.from(tagSet));
    for (const [key, flight] of this.inFlight) {
      if (flight.tags.some(tag => tagSet.has(tag))) this.inFlight.delete(key);
    }
    for (const [key, entry] of this.store.entries()) {
      for (const t of entry.tags) {
        if (tagSet.has(t)) {
          this.evict(key);
          break;
        }
      }
    }
  }

  invalidateForMutation(rawPath: string): void {
    const normalized = this.normalizeApiPath(rawPath);
    const matchedTags = new Set<string>();
    for (const rule of INVALIDATION_RULES) {
      if (rule.pattern.test(normalized)) {
        if (rule.tags === 'ALL') {
          this.invalidateAll();
          return;
        }
        rule.tags.forEach((t) => matchedTags.add(t));
      }
    }
    if (matchedTags.size > 0) {
      this.invalidateTags(Array.from(matchedTags));
    }
  }

  invalidateAll(): void {
    this.store.clear();
    this.storedBytes = 0;
    this.inFlight.clear();
    cacheInvalidationBus.emit('ALL');
    authLookupCache.invalidateAll();
  }
}
