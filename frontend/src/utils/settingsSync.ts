import { refreshBusinessSettings } from './businessSettings';
import { refreshCompanyProfile } from './companyProfile';
import { pullThemeFromServer, startThemeSync } from './themeSync';
import { syncWhatsAppSettingsFromServer } from './whatsappSettingsSync';

/**
 * Keeps every browser in step with the company-wide settings stored in
 * PostgreSQL (company profile/logo/NTN/STRN, WhatsApp templates, document
 * numbering, tax & currency, payment terms and print templates): once on
 * start-up, then whenever the window regains focus (at most once a minute)
 * and every 10 minutes while the app stays open.
 */
const MIN_INTERVAL_MS = 60_000;
const POLL_INTERVAL_MS = 10 * 60_000;

let started = false;
let lastRun = 0;

export async function syncCompanySettingsNow(): Promise<void> {
  lastRun = Date.now();
  await Promise.all([refreshCompanyProfile(), syncWhatsAppSettingsFromServer(), refreshBusinessSettings(), pullThemeFromServer()]);
}

export function startCompanySettingsSync(): () => void {
  if (started || typeof window === 'undefined') return () => undefined;
  started = true;
  // The user's own theme is also kept on their profile (follows them across devices).
  startThemeSync();
  void syncCompanySettingsNow();
  const syncIfDue = () => {
    if (Date.now() - lastRun >= MIN_INTERVAL_MS) void syncCompanySettingsNow();
  };
  window.addEventListener('focus', syncIfDue);
  const timer = window.setInterval(() => {
    // A focus refresh just before this tick already fetched all settings.
    if (document.visibilityState === 'visible') syncIfDue();
  }, POLL_INTERVAL_MS);
  return () => {
    started = false;
    window.removeEventListener('focus', syncIfDue);
    window.clearInterval(timer);
  };
}
