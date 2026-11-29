/**
 * Process-wide notification of response-cache invalidations.
 *
 * ResponseCacheService drops its cached HTTP responses by tag; services that keep
 * their own in-memory memo of an expensive computation (e.g. the sales analytics
 * dashboard) subscribe here so they are cleared at exactly the same moments:
 * after any mutation that touches their tags, on a manual "no-cache" refresh,
 * and on invalidateAll(). Plain module singleton — no DI wiring needed.
 */
export type CacheInvalidationListener = (tags: string[] | 'ALL') => void;

const listeners = new Set<CacheInvalidationListener>();

export const cacheInvalidationBus = {
  subscribe(listener: CacheInvalidationListener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  emit(tags: string[] | 'ALL'): void {
    for (const l of Array.from(listeners)) {
      try {
        l(tags);
      } catch {
        // a failing listener must never break the request that triggered it
      }
    }
  },
};
