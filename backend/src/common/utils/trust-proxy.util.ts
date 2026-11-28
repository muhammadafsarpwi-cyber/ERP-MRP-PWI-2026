/**
 * Resolve Express's `trust proxy` setting from the TRUST_PROXY env var.
 *
 * Behind a hosting proxy (Render, Nginx, Cloudflare…) the TCP peer is the
 * proxy, so without `trust proxy` every request appears to come from the same
 * IP and per-IP limits are shared by all users.
 *
 *   TRUST_PROXY unset   → 1 in production (one proxy hop, e.g. Render's load
 *                         balancer), false elsewhere
 *   TRUST_PROXY=false   → do not trust X-Forwarded-For
 *   TRUST_PROXY=true    → trust every hop (only safe if the app is never
 *                         reachable except through the proxy)
 *   TRUST_PROXY=2       → trust N hops (e.g. Cloudflare in front of Render)
 *   TRUST_PROXY=loopback,10.0.0.0/8 → trust these addresses/subnets
 *
 * Verify on the platform that `req.ip` is the real client IP; if it shows a
 * proxy address, increase the hop count.
 */
export function resolveTrustProxy(
  raw: string | undefined | null,
  nodeEnv: string | undefined,
): boolean | number | string {
  const value = (raw ?? '').trim();
  if (!value) return nodeEnv === 'production' ? 1 : false;
  const lower = value.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}
