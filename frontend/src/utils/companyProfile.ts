import { useEffect, useState } from 'react';
import apiService from '../services/api';

/**
 * Live company profile (name, address, phone, logo, NTN, STRN) saved in
 * Settings → Profile & Branding and stored in PostgreSQL (`companies`).
 *
 * Every Print / PDF / Excel / WhatsApp export reads it through the helpers
 * below. Reads are synchronous: the last server copy is kept in memory and in
 * `localStorage` (a cache only — the database is the source of truth) and is
 * refreshed from `GET /settings/company-profile` when the app starts, when the
 * window regains focus, and right after an Administrator saves.
 */

export const FALLBACK_COMPANY_NAME = 'Pakistan Wire Industries (Pvt.) LTD';
export const COMPANY_PROFILE_CACHE_KEY = 'erp_company_profile_cache_v2';
export const COMPANY_PROFILE_UPDATED_EVENT = 'pwi:company-profile-updated';

/** Browser-side upload limit for the company logo (the server enforces the same). */
export const COMPANY_LOGO_MAX_BYTES = 500 * 1024;
export const COMPANY_LOGO_ACCEPT = 'image/png,image/jpeg,image/webp,image/svg+xml';

export interface CompanyProfile {
  id: string | null;
  companyCode: string | null;
  companyName: string;
  tradeName: string | null;
  address: string | null;
  addressLine2: string | null;
  city: string | null;
  country: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  ntn: string | null;
  strn: string | null;
  taxRegistrationNumber: string | null;
  logoUrl: string | null;
  baseCurrency: string;
  fiscalYearStart: string;
  timezone: string;
  updatedAt: string | null;
}

export const EMPTY_COMPANY_PROFILE: CompanyProfile = {
  id: null,
  companyCode: null,
  companyName: FALLBACK_COMPANY_NAME,
  tradeName: null,
  address: null,
  addressLine2: null,
  city: null,
  country: null,
  phone: null,
  email: null,
  website: null,
  ntn: null,
  strn: null,
  taxRegistrationNumber: null,
  logoUrl: null,
  baseCurrency: 'PKR',
  fiscalYearStart: '07-01',
  timezone: 'Asia/Karachi',
  updatedAt: null,
};

let memo: CompanyProfile | null = null;

function normalize(raw: any): CompanyProfile {
  const p = { ...EMPTY_COMPANY_PROFILE, ...(raw && typeof raw === 'object' ? raw : {}) };
  p.companyName = String(p.companyName || '').trim() || FALLBACK_COMPANY_NAME;
  return p;
}

/** The current company profile (synchronous; never throws). */
export function getCompanyProfile(): CompanyProfile {
  if (memo) return memo;
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(COMPANY_PROFILE_CACHE_KEY) : null;
    memo = normalize(raw ? JSON.parse(raw) : null);
  } catch {
    memo = normalize(null);
  }
  return memo;
}

/** Stores a profile returned by the server and notifies every open screen. */
export function applyCompanyProfile(raw: any): CompanyProfile {
  memo = normalize(raw);
  try {
    window.localStorage.setItem(COMPANY_PROFILE_CACHE_KEY, JSON.stringify(memo));
  } catch {
    /* storage full or unavailable: the in-memory copy still applies */
  }
  logoDataUrlPromise = null;
  try {
    window.dispatchEvent(new CustomEvent(COMPANY_PROFILE_UPDATED_EVENT, { detail: memo }));
  } catch {
    /* CustomEvent unavailable */
  }
  return memo;
}

let profileRequest: Promise<CompanyProfile> | null = null;

/**
 * Fetches the live profile from PostgreSQL. Throws on failure. Callers that ask
 * at the same time (the app shell and Company Settings on a page refresh) share
 * one request, because the response can carry the whole logo.
 */
export function fetchCompanyProfile(): Promise<CompanyProfile> {
  if (!profileRequest) {
    profileRequest = (async () => {
      try {
        const res = await apiService.get<{ success: boolean; data: CompanyProfile }>('/settings/company-profile', undefined, {
          silent: true,
        });
        return applyCompanyProfile(res?.data);
      } finally {
        profileRequest = null;
      }
    })();
  }
  return profileRequest;
}

/** Best-effort background refresh (start-up / window focus). */
export async function refreshCompanyProfile(): Promise<void> {
  try {
    await fetchCompanyProfile();
  } catch {
    /* keep the cached copy; the next refresh will retry */
  }
}

export function getCompanyName(): string {
  return getCompanyProfile().companyName;
}

const escapeHtml = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Company name escaped for HTML print templates. */
export function getCompanyNameHtml(): string {
  return escapeHtml(getCompanyName());
}

/** Default logo shipped with the app, used only when no custom logo was uploaded. */
export function getDefaultLogoUrl(): string {
  if (typeof window !== 'undefined' && window.location?.origin) return `${window.location.origin}/logo.png`;
  return '/logo.png';
}

/** The uploaded company logo, or `/logo.png` when none was uploaded. */
export function getCompanyLogoUrl(): string {
  return getCompanyProfile().logoUrl || getDefaultLogoUrl();
}

/** `NTN: … | STRN: …` (only the numbers that are set), or an empty string. */
export function getCompanyTaxLine(separator = '  |  '): string {
  const p = getCompanyProfile();
  return [p.ntn ? `NTN: ${p.ntn}` : '', p.strn ? `STRN: ${p.strn}` : ''].filter(Boolean).join(separator);
}

export function getCompanyTaxLineHtml(): string {
  return escapeHtml(getCompanyTaxLine());
}

/** Address, city and country on one line. */
export function getCompanyAddressLine(p: CompanyProfile = getCompanyProfile()): string {
  return [p.address, p.addressLine2, p.city, p.country].filter((v) => v && String(v).trim()).join(', ');
}

/** Lines for document headers: address, phone, NTN/STRN (blank lines omitted). */
export function getCompanyHeaderLines(): string[] {
  const p = getCompanyProfile();
  return [getCompanyAddressLine(), p.phone ? `Phone: ${p.phone}` : '', getCompanyTaxLine()].filter(Boolean);
}

async function toDataUrl(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { cache: 'force-cache' });
    if (!response.ok) return null;
    const blob = await response.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

let logoDataUrlPromise: Promise<string | null> | null = null;

/**
 * Logo as a data URL for jsPDF / Excel embedding: the uploaded logo when there
 * is one, otherwise `/logo.png` (then `/logo-mark.png`).
 */
export function loadCompanyLogoDataUrl(): Promise<string | null> {
  if (!logoDataUrlPromise) {
    const custom = getCompanyProfile().logoUrl;
    logoDataUrlPromise = (async () => {
      if (custom && custom.startsWith('data:image/')) return custom;
      if (custom) {
        const fetched = await toDataUrl(custom);
        if (fetched) return fetched;
      }
      return (await toDataUrl('/logo.png')) || (await toDataUrl('/logo-mark.png'));
    })();
  }
  return logoDataUrlPromise;
}

/** React hook: the live profile, re-rendering when it changes. */
export function useCompanyProfile(): CompanyProfile {
  const [profile, setProfile] = useState<CompanyProfile>(getCompanyProfile);
  useEffect(() => {
    const onUpdate = () => setProfile(getCompanyProfile());
    window.addEventListener(COMPANY_PROFILE_UPDATED_EVENT, onUpdate);
    const onStorage = (e: StorageEvent) => {
      if (e.key === COMPANY_PROFILE_CACHE_KEY) {
        memo = null;
        onUpdate();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(COMPANY_PROFILE_UPDATED_EVENT, onUpdate);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return profile;
}

export function getCompanyAddressHtml(): string {
  return escapeHtml(getCompanyAddressLine());
}

/** `Tel: … | e-mail` (only the parts that are set). */
export function getCompanyContactLine(): string {
  const p = getCompanyProfile();
  return [p.phone ? `Tel: ${p.phone}` : '', p.email || ''].filter(Boolean).join(' | ');
}

export function getCompanyContactHtml(): string {
  return escapeHtml(getCompanyContactLine());
}

/** Address followed by NTN / STRN, for one-line document sub-headers. */
export function getCompanyAddressTaxLine(separator = ' · '): string {
  return [getCompanyAddressLine(), getCompanyTaxLine(' | ')].filter(Boolean).join(separator);
}

export function getCompanyAddressTaxHtml(): string {
  return escapeHtml(getCompanyAddressTaxLine());
}
