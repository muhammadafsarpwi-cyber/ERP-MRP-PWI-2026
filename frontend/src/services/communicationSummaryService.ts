import { apiService } from './api';
import { getEmailInboxState } from '../components/layout/headerInboxState';

export interface ChannelSummary {
  configured: boolean;
  provider: string;
  status: string;
  queued: number;
  sending: number;
  sent: number;
  failed: number;
  /** Failures since this user last marked the email panel read. */
  unseenFailed?: number;
  lastActivityAt?: string | null;
  lastDeliveryAt: string | null;
}

export interface CommunicationSummaryData {
  unreadCount?: number;
  email: ChannelSummary;
  whatsapp: ChannelSummary;
}

interface SummaryApiResponse {
  success: boolean;
  data: CommunicationSummaryData;
}

const CACHE_TTL_MS = 45_000;

let cachedSummary: CommunicationSummaryData | null = null;
let cachedAt = 0;
/** `emailSeenAt` the cached / running request was made with; a different one needs its own request. */
let requestSeenAt: string | undefined;
let inFlightPromise: Promise<CommunicationSummaryData | null> | null = null;

/**
 * Fetches `/communication/settings/summary` with ETag revalidation (`304 Not Modified`),
 * shared short-lived memory cache, and in-flight coalescing so multiple header icons
 * (`EmailCommunicationIcon` & `WhatsAppCommunicationIcon`) share a single network call.
 */
export async function fetchCommunicationSummary(force = false): Promise<CommunicationSummaryData | null> {
  const now = Date.now();
  const emailSeenAt = getEmailInboxState().readAt;
  const sameRequest = emailSeenAt === requestSeenAt;
  if (!force && sameRequest && cachedSummary && now - cachedAt < CACHE_TTL_MS) {
    return cachedSummary;
  }

  if (inFlightPromise && sameRequest) {
    return inFlightPromise;
  }

  requestSeenAt = emailSeenAt;
  const request = (async () => {
    try {
      const res = await apiService.get<SummaryApiResponse>(
        '/communication/settings/summary',
        emailSeenAt ? { emailSeenAt } : undefined,
        { silent: true, useEtag: true },
      );
      if (res?.data) {
        // A newer request with another `emailSeenAt` owns the cache now.
        if (emailSeenAt !== requestSeenAt) return res.data;
        cachedSummary = res.data;
        cachedAt = Date.now();
        return cachedSummary;
      }
      return cachedSummary;
    } catch {
      return cachedSummary;
    }
  })();
  inFlightPromise = request;
  void request.finally(() => {
    if (inFlightPromise === request) inFlightPromise = null;
  });

  return request;
}

export function invalidateCommunicationSummaryCache(): void {
  cachedAt = 0;
}
