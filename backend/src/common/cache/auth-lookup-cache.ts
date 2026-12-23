/**
 * In-memory cache for hot RBAC and authentication lookups (`ErpUserService`,
 * `PermissionService`, `PermissionMatrixService`, `DivisionAccessService`).
 *
 * The guards need a user's profile, organization scopes and permissions on
 * every request. Downloading them again each minute was one of the largest
 * sources of database egress, although they change a few times a month.
 *
 * So an expired entry is not reloaded blindly. At most once per
 * `FINGERPRINT_TTL_MS` per user the database computes one short fingerprint of
 * every row those lookups read. While it is unchanged the cached value is still
 * exact; as soon as any of those rows is inserted, updated or deleted, by this
 * process or any other, everything held for the user is dropped.
 *
 * A deactivated user, a removed role or a changed division scope therefore
 * takes effect within 60 seconds at the latest (at once when changed through
 * this process), exactly as with the earlier plain 60-second cache.
 *
 * Automatically bypassed under Jest (`JEST_WORKER_ID`) so unit test mocks
 * always exercise underlying repositories deterministically.
 */
export interface SqlRunner {
  query(sql: string, parameters?: any[]): Promise<any>;
}

export type AuthLookupIdentity = { userId: string } | { authUserId: string };

interface UserFingerprint {
  userId: string;
  authUserId: string | null;
  value: string;
  /** Taken before the query is sent, so a slow answer never extends access. */
  checkedAt: number;
}

interface UserRecord {
  fingerprint: string;
  entries: Map<string, { value: unknown; loadedAt: number }>;
}

const FINGERPRINT_TTL_MS = 60_000;
/** Upper bound for any entry, even when its fingerprint never changes. */
const ENTRY_MAX_AGE_MS = 60 * 60_000;
const MAX_USERS = 500;
const MAX_ENTRIES_PER_USER = 1000;

/**
 * `xmin` is the transaction that wrote a row version, so `id:xmin` pairs change
 * on every insert, update and delete, and an edit that is later undone still
 * counts as a change. Only one user id and one md5 leave the database.
 */
const FINGERPRINT_SQL = (column: 'id' | 'auth_user_id') => `
  SELECT u.id::text AS "userId",
         u.auth_user_id::text AS "authUserId",
         md5(concat_ws('#',
           u.xmin::text,
           (SELECT string_agg(concat_ws(':', ur.id, ur.xmin, r.id, r.xmin), ',' ORDER BY ur.id)
              FROM public.user_roles ur
              LEFT JOIN public.roles r ON r.id = ur.role_id
             WHERE ur.user_id = u.id),
           '#scopes',
           (SELECT string_agg(concat_ws(':', s.id, s.xmin), ',' ORDER BY s.id)
              FROM public.user_organization_scopes s
             WHERE s.user_id = u.id),
           '#grants',
           (SELECT string_agg(concat_ws(':', rp.id, rp.xmin, p.xmin), ',' ORDER BY rp.id)
              FROM public.role_permissions rp
              LEFT JOIN public.permissions p ON p.id = rp.permission_id
             WHERE rp.role_id IN (SELECT role_id FROM public.user_roles WHERE user_id = u.id)),
           '#grant-scopes',
           (SELECT string_agg(concat_ws(':', rs.id, rs.xmin), ',' ORDER BY rs.id)
              FROM public.role_permission_division_scopes rs
             WHERE rs.role_id IN (SELECT role_id FROM public.user_roles WHERE user_id = u.id)),
           '#org',
           (SELECT string_agg(concat_ws(':', c.id, c.xmin), ',' ORDER BY c.id) FROM public.companies c),
           (SELECT string_agg(concat_ws(':', d.id, d.xmin), ',' ORDER BY d.id) FROM public.divisions d),
           (SELECT string_agg(concat_ws(':', se.id, se.xmin), ',' ORDER BY se.id) FROM public.sections se),
           (SELECT string_agg(concat_ws(':', de.id, de.xmin), ',' ORDER BY de.id) FROM public.departments de)
         )) AS "value"
    FROM public.erp_users u
   WHERE u.${column} = $1::uuid`;

class AuthLookupCacheStore {
  private readonly records = new Map<string, UserRecord>();
  private readonly fingerprints = new Map<string, UserFingerprint>();
  private readonly fingerprintFlights = new Map<string, Promise<UserFingerprint | null>>();
  private readonly loads = new Map<string, Promise<unknown>>();
  /** Bumped by every invalidation, so a read already under way is not kept. */
  private generation = 0;

  private isEnabled(): boolean {
    return typeof process === 'undefined' || process.env.JEST_WORKER_ID === undefined;
  }

  /**
   * The value of `loader`, reused while nothing it depends on has changed.
   *
   * `key` must name the lookup and every argument except the user. The loader
   * may only read rows covered by the fingerprint, and must throw rather than
   * return a fallback when it fails. `null` and `undefined` are not kept.
   */
  async load<T>(db: SqlRunner, who: AuthLookupIdentity, key: string, loader: () => Promise<T>): Promise<T> {
    if (!this.isEnabled()) return loader();

    const fingerprint = await this.currentFingerprint(db, who);
    if (!fingerprint) return loader();

    let record = this.records.get(fingerprint.userId);
    if (!record || record.fingerprint !== fingerprint.value) {
      if (!record && this.records.size >= MAX_USERS) this.records.clear();
      record = { fingerprint: fingerprint.value, entries: new Map() };
      this.records.set(fingerprint.userId, record);
    }

    const hit = record.entries.get(key);
    if (hit && Date.now() - hit.loadedAt < ENTRY_MAX_AGE_MS) return hit.value as T;

    const generation = this.generation;
    const flightKey = `${generation}|${fingerprint.userId}|${fingerprint.value}|${key}`;
    const running = this.loads.get(flightKey);
    if (running) return running as Promise<T>;

    const target = record;
    const flight = (async () => {
      const loadedAt = Date.now();
      const value = await loader();
      if (value !== null && value !== undefined && this.generation === generation) {
        if (target.entries.size >= MAX_ENTRIES_PER_USER) target.entries.clear();
        target.entries.set(key, { value, loadedAt });
      }
      return value;
    })();
    this.loads.set(flightKey, flight);
    try {
      return await flight;
    } finally {
      this.loads.delete(flightKey);
    }
  }

  /** Null when the user does not exist or the check failed: nothing is cached then. */
  private async currentFingerprint(db: SqlRunner, who: AuthLookupIdentity): Promise<UserFingerprint | null> {
    const byAuthId = 'authUserId' in who;
    const id = byAuthId ? who.authUserId : who.userId;
    if (!id) return null;
    const lookupKey = `${byAuthId ? 'auth' : 'user'}:${id}`;

    const known = this.fingerprints.get(lookupKey);
    if (known && Date.now() - known.checkedAt < FINGERPRINT_TTL_MS) return known;

    const running = this.fingerprintFlights.get(lookupKey);
    if (running) return running;

    const generation = this.generation;
    const flight = (async () => {
      const checkedAt = Date.now();
      try {
        const rows = await db.query(FINGERPRINT_SQL(byAuthId ? 'auth_user_id' : 'id'), [id]);
        const row = rows?.[0];
        if (!row?.userId || !row?.value) return null;
        const fresh: UserFingerprint = { userId: row.userId, authUserId: row.authUserId, value: row.value, checkedAt };
        if (this.generation === generation) {
          if (this.fingerprints.size >= MAX_USERS * 2) this.fingerprints.clear();
          this.fingerprints.set(`user:${fresh.userId}`, fresh);
          if (fresh.authUserId) this.fingerprints.set(`auth:${fresh.authUserId}`, fresh);
        }
        return fresh;
      } catch {
        return null;
      }
    })();
    this.fingerprintFlights.set(lookupKey, flight);
    try {
      return await flight;
    } finally {
      if (this.fingerprintFlights.get(lookupKey) === flight) this.fingerprintFlights.delete(lookupKey);
    }
  }

  invalidateUser(userId?: string, authUserId?: string): void {
    if (!userId && !authUserId) return;
    this.generation += 1;
    this.fingerprintFlights.clear();
    for (const [key, known] of this.fingerprints) {
      if ((userId && known.userId === userId) || (authUserId && known.authUserId === authUserId)) {
        this.fingerprints.delete(key);
        this.records.delete(known.userId);
      }
    }
    if (userId) this.records.delete(userId);
  }

  invalidateAll(): void {
    this.generation += 1;
    this.fingerprintFlights.clear();
    this.fingerprints.clear();
    this.records.clear();
  }
}

export const authLookupCache = new AuthLookupCacheStore();
