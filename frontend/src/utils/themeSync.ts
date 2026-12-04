import apiService from '../services/api';
import { DEFAULT_THEME_PREFS, type ThemePrefs } from '../theme/palettes';
import { sanitizeThemePrefs, setThemePersistListener, useThemeStore } from '../theme/themeStore';

/**
 * Keeps each user's Appearance choice (Light, Dark, System, Crystal glass,
 * palette, corners) on their profile in PostgreSQL (`erp_users.ui_preferences`)
 * so the theme follows them to every browser and device.
 *
 *  - Saving a theme (Apply & Save, quick toggles, reset) pushes it to the server.
 *  - On start-up and when the window regains focus, the profile theme is pulled
 *    and applied. The first time a user has no profile theme yet, the theme
 *    already chosen in this browser is uploaded instead, so nobody loses it.
 */
const ENDPOINT = '/settings/my-appearance';
const PUSH_DELAY_MS = 800;

let pushTimer: number | null = null;
let pending: ThemePrefs | null = null;

const isSignedIn = (): boolean => {
  try {
    return Boolean(window.localStorage.getItem('token'));
  } catch {
    return false;
  }
};

async function pushNow(prefs: ThemePrefs): Promise<void> {
  if (!isSignedIn()) return;
  try {
    await apiService.put(ENDPOINT, prefs, { silent: true });
  } catch {
    /* best-effort: the next save or start-up retries */
  }
}

function schedulePush(prefs: ThemePrefs): void {
  pending = prefs;
  if (pushTimer !== null) window.clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => {
    pushTimer = null;
    const next = pending;
    pending = null;
    if (next) void pushNow(next);
  }, PUSH_DELAY_MS);
}

const sameTheme = (a: ThemePrefs, b: ThemePrefs): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Pulls the profile theme and applies it (or uploads the local one the first time). */
export async function pullThemeFromServer(): Promise<void> {
  if (!isSignedIn() || pending) return;
  try {
    const res = await apiService.get<{ success: boolean; data: { theme: unknown } }>(ENDPOINT, undefined, { silent: true });
    const serverTheme = sanitizeThemePrefs(res?.data?.theme);
    const local = useThemeStore.getState().saved;
    if (serverTheme) {
      useThemeStore.getState().applyServerPrefs(serverTheme);
    } else if (!sameTheme(local, DEFAULT_THEME_PREFS)) {
      await pushNow(local);
    }
  } catch {
    /* offline or older backend: keep the browser copy */
  }
}

let started = false;

/** Call once after sign-in (the app shell does this). */
export function startThemeSync(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  setThemePersistListener(schedulePush);
}
