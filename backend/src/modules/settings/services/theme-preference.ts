import { BadRequestException } from '@nestjs/common';

/**
 * A user's Appearance choice, saved in `erp_users.ui_preferences.theme` so
 * the theme follows the user to every browser and device. Mirrors
 * `ThemePrefs` in frontend/src/theme (the browser re-validates on load).
 */
export interface ThemePreference {
  mode: 'light' | 'dark' | 'system';
  paletteId: string;
  cornerStyle: string;
  /** "Crystal" glass surfaces. */
  glass: boolean;
  glassBlur: number;
  glassOpacity: number;
  customAccent: string | null;
}

const MODES = ['light', 'dark', 'system'];
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/i;
const HEX = /^#[0-9a-f]{6}$/i;

const bad = (m: string): never => {
  throw new BadRequestException(m);
};

export function normalizeThemePreference(raw: any): ThemePreference {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('Theme preference is missing.');
  if (!MODES.includes(raw.mode)) bad('Theme mode must be light, dark or system.');
  if (typeof raw.paletteId !== 'string' || !ID.test(raw.paletteId)) bad('Theme palette is invalid.');
  if (typeof raw.cornerStyle !== 'string' || !ID.test(raw.cornerStyle)) bad('Corner style is invalid.');
  if (typeof raw.glass !== 'boolean') bad('Crystal (glass) must be true or false.');
  const blur = Number(raw.glassBlur);
  const opacity = Number(raw.glassOpacity);
  if (!Number.isFinite(blur) || blur < 0 || blur > 100) bad('Glass blur is out of range.');
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) bad('Glass opacity is out of range.');
  const accent = raw.customAccent;
  if (accent !== null && accent !== undefined && (typeof accent !== 'string' || !HEX.test(accent))) {
    bad('Custom accent must be a colour such as #1677ff.');
  }
  return {
    mode: raw.mode,
    paletteId: raw.paletteId,
    cornerStyle: raw.cornerStyle,
    glass: raw.glass,
    glassBlur: blur,
    glassOpacity: opacity,
    customAccent: accent ? String(accent).toLowerCase() : null,
  };
}

/** Lenient read of a stored preference (never throws; invalid -> null). */
export function coerceThemePreference(raw: any): ThemePreference | null {
  try {
    return normalizeThemePreference(raw);
  } catch {
    return null;
  }
}
