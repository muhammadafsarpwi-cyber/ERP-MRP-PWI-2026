import { API_BASE_URL } from '../../services/api';
import { clearSessionStorage } from '../../services/sessionRefresh';
import { useUserStore } from '../../store/userStore';

export type SignOutReason = 'LOGOUT' | 'IDLE_TIMEOUT';

/**
 * Signs this browser out at once and tells the server in the background, so the
 * session's tokens stop working and the logout is recorded. A slow or offline
 * server never keeps the user signed in; `keepalive` lets the request finish
 * even if the page is closed straight away.
 */
export function signOutThisBrowser(reason: SignOutReason = 'LOGOUT'): void {
  const accessToken = localStorage.getItem('token') || localStorage.getItem('access_token');
  const refreshToken = localStorage.getItem('refresh_token') || undefined;

  useUserStore.getState().clearUser();
  clearSessionStorage();

  if (!accessToken && !refreshToken) return;
  void fetch(`${API_BASE_URL}/auth/logout`, {
    method: 'POST',
    keepalive: true,
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ refreshToken, reason }),
  }).catch(() => undefined);
}
