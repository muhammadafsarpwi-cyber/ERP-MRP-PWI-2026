import React from 'react';
import { PaletteRoles, StudioRoles } from './palettes';
import { darkenHex, ensureMinContrast, lightenHex, mixHex, rgbaFromHex } from './colorUtils';

/** Studio colours of the active palette, or null for every other palette and for a custom accent. */
export const StudioRolesContext = React.createContext<StudioRoles | null>(null);
export const useStudioRoles = (): StudioRoles | null => React.useContext(StudioRolesContext);

export interface RowTints { hover: string; selected: string; selectedHover: string }

/** Row and option highlights: the palette's highlight colour, or a wash of its accent. */
export const studioTints = (dark: boolean, roles: PaletteRoles, studio: StudioRoles): RowTints => {
  const tint = (ratio: number) => mixHex(roles.surface, studio.highlight ?? roles.accent, ratio);
  if (dark) return { hover: tint(0.1), selected: tint(0.17), selectedHover: tint(0.21) };
  return studio.highlight
    ? { hover: tint(0.28), selected: tint(0.5), selectedHover: tint(0.6) }
    : { hover: tint(0.07), selected: tint(0.14), selectedHover: tint(0.18) };
};

/** Overrides for `buildCssVars`: the palette's own ink, cards and borders instead of white and slate. */
export const buildStudioCssVars = (dark: boolean, roles: PaletteRoles, studio: StudioRoles): Record<string, string> => {
  const { surface, accent } = roles;
  const { ink } = studio;
  const tints = studioTints(dark, roles, studio);
  const secondary = rgbaFromHex(ink, 0.8);
  const muted = rgbaFromHex(ink, 0.7);
  const border = mixHex(surface, ink, 0.14);
  const borderStrong = mixHex(surface, ink, 0.26);
  const elevated = dark ? lightenHex(surface, 0.06) : surface;
  const badge = studio.badge ?? accent;
  // Links also sit on highlighted rows, so they are checked against the strongest tint.
  const accentText = ensureMinContrast(accent, tints.selected, 4.5);
  return {
    '--theme-link': accentText,
    '--theme-accent-text': accentText,
    '--theme-accent-sider-text': ensureMinContrast(accent, mixHex(dark ? roles.primary : surface, accent, 0.16), 4.5),
    '--theme-sider-bg': dark ? roles.primary : surface,
    '--theme-sider-trigger-bg': dark ? darkenHex(roles.primary, 0.24) : surface,
    '--theme-surface-alt': mixHex(surface, ink, 0.04),
    '--theme-surface-elevated': elevated,
    '--theme-bg-card': surface,
    '--theme-card-bg': surface,
    '--theme-bg-subtle': mixHex(surface, ink, 0.05),
    '--theme-surface-subtle': mixHex(surface, ink, 0.035),
    '--theme-text': rgbaFromHex(ink, 0.94),
    '--theme-heading': ink,
    '--theme-text-secondary': secondary,
    '--theme-text-muted': muted,
    '--theme-border': border,
    '--theme-border-strong': borderStrong,
    '--theme-hover': tints.hover,
    '--theme-active': tints.selected,
    '--theme-info': badge,
    '--theme-info-soft': rgbaFromHex(badge, dark ? 0.16 : 0.1),
    '--theme-chart-grid': rgbaFromHex(ink, 0.1),
    '--theme-chart-axis': muted,
    '--erp-table-border': border,
    '--erp-table-row-bg': surface,
    '--erp-table-row-hover': tints.hover,
    '--erp-table-row-selected': tints.selected,
    '--theme-table-row-odd': surface,
    '--theme-table-row-even': surface,
    '--theme-table-row-hover': tints.hover,
    '--theme-table-row-selected': tints.selected,
    '--theme-table-text': rgbaFromHex(ink, 0.94),
    '--theme-table-text-secondary': secondary,
    '--theme-table-border': border,
    '--theme-table-border-strong': borderStrong,
    '--theme-table-sticky-bg': surface,
    '--theme-table-sticky-hover': tints.hover,
    '--theme-table-sticky-selected': tints.selected,
    '--theme-table-sticky-selected-hover': tints.selectedHover,
    '--settings-surface': surface,
    '--settings-surface-elevated': elevated,
    '--settings-border': border,
    '--settings-text-primary': rgbaFromHex(ink, 0.94),
    '--settings-text-secondary': secondary,
    '--settings-text-muted': muted,
  };
};

/**
 * Sidebar inks and fills that are fixed slate for every other palette. Those
 * live as fallbacks in the stylesheets, so an empty value (which removes the
 * property) restores them.
 */
export const buildStudioNavCssVars = (
  dark: boolean,
  roles: PaletteRoles,
  studio: StudioRoles | null,
): Record<string, string> => {
  const mix = (ratio: number) => (studio ? mixHex(roles.surface, studio.ink, ratio) : '');
  const badge = studio?.badge;
  return {
    '--nav-bg': mix(0),
    '--nav-ink': studio?.ink ?? '',
    '--nav-text': studio ? rgbaFromHex(studio.ink, 0.8) : '',
    '--nav-muted': studio ? rgbaFromHex(studio.ink, 0.7) : '',
    '--nav-fill-soft': mix(0.025),
    '--nav-fill': mix(0.05),
    '--nav-fill-hover': mix(0.1),
    '--nav-border': mix(0.14),
    '--nav-border-strong': mix(0.26),
    '--nav-active-bg': studio ? studioTints(dark, roles, studio).selected : '',
    '--nav-active-text': studio ? ensureMinContrast(roles.accent, studioTints(dark, roles, studio).selected, 4.5) : '',
    '--nav-badge-text': badge ?? '',
    '--nav-badge-border': badge ? rgbaFromHex(badge, 0.45) : '',
    '--nav-badge-bg': badge ? rgbaFromHex(badge, 0.14) : '',
  };
};

/** antd tokens for a studio palette, merged over the shared theme config. */
export const studioAntdTokens = (dark: boolean, roles: PaletteRoles, studio: StudioRoles) => {
  const tints = studioTints(dark, roles, studio);
  const accentText = ensureMinContrast(roles.accent, tints.selected, 4.5);
  const border = mixHex(roles.surface, studio.ink, 0.14);
  const badge = studio.badge ?? roles.accent;
  return {
    token: {
      colorTextBase: studio.ink,
      colorText: rgbaFromHex(studio.ink, 0.94),
      colorTextHeading: studio.ink,
      colorTextSecondary: rgbaFromHex(studio.ink, 0.8),
      colorTextTertiary: rgbaFromHex(studio.ink, 0.7),
      colorBgLayout: roles.background,
      colorBorder: mixHex(roles.surface, studio.ink, 0.26),
      colorBorderSecondary: border,
      colorInfo: badge,
      colorLink: accentText,
      controlItemBgHover: tints.hover,
      controlItemBgActive: tints.selected,
      controlItemBgActiveHover: tints.selectedHover,
    },
    table: {
      borderColor: border,
      rowHoverBg: tints.hover,
      rowSelectedBg: tints.selected,
      rowSelectedHoverBg: tints.selectedHover,
    },
    modal: { contentBg: roles.surface, headerBg: roles.surface, titleColor: studio.ink },
    menu: { itemSelectedColor: accentText, itemSelectedBg: tints.selected, popupBg: roles.surface },
    select: { optionSelectedBg: tints.selected },
    tag: studio.badge
      ? { defaultBg: rgbaFromHex(studio.badge, 0.14), defaultColor: studio.badge }
      : { defaultBg: mixHex(roles.surface, studio.highlight ?? studio.ink, studio.highlight ? 0.4 : 0.06), defaultColor: studio.ink },
  };
};
