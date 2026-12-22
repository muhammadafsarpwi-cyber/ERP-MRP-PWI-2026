import { useEffect, useMemo, useState } from 'react';
import dashboardService, { type FilterOption } from '../services/dashboardService';

/**
 * Standard Division rule for every screen with a Division filter:
 *
 *  1. Never open on "All Divisions".
 *  2. One allowed division → that division, locked.
 *  3. Several allowed divisions → ONE default division on load; the user may
 *     switch to another allowed division, but always one at a time.
 *
 * "Allowed" comes from GET /dashboard/divisions, which the backend narrows to
 * the caller's division scope (the generic /divisions list needs
 * `division.view`, which many shop-floor roles do not have).
 */

export interface AllowedDivision {
  id: string;
  name: string;
  divisionCode?: string | null;
}

/** Spoke Division — the same default the Main Dashboard uses. */
export const PRIMARY_DIVISION_CODES = ['DIV-001-SPI', 'DIV-SPD'];

let cached: AllowedDivision[] | null = null;
let inflight: Promise<AllowedDivision[] | null> | null = null;
/** Bumped on reset so a request started before the reset can never repopulate the cache. */
let generation = 0;

/** Forget the cached list (tests; also safe to call after a user switch). */
export function resetAllowedDivisionsCache(): void {
  cached = null;
  inflight = null;
  generation += 1;
}

async function fetchAllowedDivisions(): Promise<AllowedDivision[] | null> {
  if (cached) return cached;
  if (!inflight) {
    const gen = generation;
    const request: Promise<AllowedDivision[] | null> = dashboardService
      .getFilterDivisions()
      .then((res) => {
        const list = res?.success && Array.isArray(res.data) ? res.data : null;
        const mapped = list ? list.map((d: FilterOption) => ({ id: d.id, name: d.name, divisionCode: d.divisionCode ?? null })) : null;
        if (gen === generation && mapped && mapped.length > 0) cached = mapped;
        return mapped;
      })
      .catch(() => null)
      .finally(() => {
        if (inflight === request) inflight = null;
      });
    inflight = request;
  }
  return inflight;
}

/** The signed-in user's own default division (from the stored /auth/me profile), if any. */
export function readUserDefaultDivisionId(): string | undefined {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem('erp_user') : null;
    const id = raw ? JSON.parse(raw)?.defaultDivisionId : undefined;
    return typeof id === 'string' && id ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pick the one division a screen opens on:
 * only division → user's default division → Spoke Division → first allowed (by code, then name).
 */
export function resolveDefaultDivisionId(
  allowed: AllowedDivision[],
  userDefaultDivisionId?: string,
): string | undefined {
  if (allowed.length === 0) return undefined;
  if (allowed.length === 1) return allowed[0].id;
  if (userDefaultDivisionId && allowed.some((d) => d.id === userDefaultDivisionId)) return userDefaultDivisionId;
  const primary = allowed.find((d) => PRIMARY_DIVISION_CODES.includes((d.divisionCode || '').trim().toUpperCase()));
  if (primary) return primary.id;
  const sorted = [...allowed].sort((a, b) =>
    (a.divisionCode || '').localeCompare(b.divisionCode || '') || a.name.localeCompare(b.name));
  return sorted[0].id;
}

/** Keep a requested division only if it is allowed; otherwise fall back to the default. */
export function enforceAllowedDivision(
  requested: string | undefined,
  allowed: AllowedDivision[],
  defaultDivisionId: string | undefined,
): string | undefined {
  if (requested && allowed.some((d) => d.id === requested)) return requested;
  return defaultDivisionId;
}

export interface AllowedDivisionsState {
  /** Divisions the user may pick (never includes an "All" entry). */
  divisions: AllowedDivision[];
  /** True until the allowed list is known — screens wait before their first query. */
  loading: boolean;
  /** The division to open on. */
  defaultDivisionId: string | undefined;
  /** Only one division: the Division filter is fixed. */
  locked: boolean;
}

/**
 * @param fallback used only if /dashboard/divisions cannot be loaded (the
 *   backend still refuses any division outside the caller's scope).
 */
export function useAllowedDivisions(fallback: AllowedDivision[] = []): AllowedDivisionsState {
  const [list, setList] = useState<AllowedDivision[] | null>(cached);
  const [loading, setLoading] = useState<boolean>(!cached);

  useEffect(() => {
    if (cached) return;
    let alive = true;
    void fetchAllowedDivisions().then((res) => {
      if (!alive) return;
      setList(res);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  const divisions = useMemo(() => (list && list.length > 0 ? list : fallback), [list, fallback]);
  const defaultDivisionId = useMemo(
    () => resolveDefaultDivisionId(divisions, readUserDefaultDivisionId()),
    [divisions],
  );

  return { divisions, loading, defaultDivisionId, locked: divisions.length === 1 };
}

export default useAllowedDivisions;
