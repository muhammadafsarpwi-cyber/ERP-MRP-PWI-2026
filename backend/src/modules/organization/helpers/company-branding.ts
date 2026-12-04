/**
 * Validation rules shared by every endpoint that writes company branding
 * (Settings → Profile & Branding and the Organization company master).
 */

/** Raw image limit enforced in the browser. */
export const COMPANY_LOGO_MAX_BYTES = 500 * 1024;

/**
 * Base64 inflates by 4/3, plus the `data:image/...;base64,` header. A 500 KB
 * image therefore fits within ~700,000 characters.
 */
export const COMPANY_LOGO_MAX_LENGTH = 700_000;

/** A PNG/JPEG/WebP/SVG data URI, an absolute http(s) URL or a site-relative path. */
export const COMPANY_LOGO_PATTERN =
  /^(?:data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=\s]+|https?:\/\/\S+|\/[^\s]*)$/i;

/** NTN / STRN: letters, digits, spaces and hyphens; empty clears the value. */
export const COMPANY_TAX_ID_PATTERN = /^[A-Za-z0-9 -]*$/;

/** Fields that only an Administrator may change (branding shown on every document). */
export const COMPANY_BRANDING_FIELDS = [
  'legalName',
  'tradeName',
  'logoUrl',
  'ntn',
  'strn',
  'taxRegistrationNumber',
] as const;
