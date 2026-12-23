import { refreshBusinessSettings } from './businessSettings';
import { refreshCompanyProfile } from './companyProfile';
import { pullThemeFromServer, startThemeSync } from './themeSync';
import { syncWhatsAppSettingsFromServer } from './whatsappSettingsSync';

/**
 * Keeps every browser in step with the company-wide settings stored in
 * PostgreSQL (company profile/logo/NTN/STRN, WhatsApp templates, document
 * numbering, tax & currency, payment terms and print templates): once on
 * start-up, then when the user returns to the window (at most every 5 minutes).
 * There is no background timer: a screen nobody touches sends no requests.
 */
const MIN_INTERVAL_MS = 5 * 60_000;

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
  return () => {
    started = false;
    window.removeEventListener('focus', syncIfDue);
  };
}
