import React from 'react';
import { ConfigProvider, theme, type ThemeConfig } from 'antd';
import { DEFAULT_PALETTE_ID } from './palettes';
import { useThemeStore } from './themeStore';
import { accentInk, relativeLuminance } from './colorUtils';

// Route-local palette seeds. An explicit custom accent or alternate palette
// continues to inherit the user's ThemeProvider rather than changing preferences.
const industrial = {
  colorPrimary: '#006878',
  colorBgLayout: '#eff3f5',
  colorText: '#132935',
  colorTextSecondary: '#4b626f',
  colorBorderSecondary: '#d5dfe4',
  colorSuccessText: '#08744f',
  colorWarningText: '#965400',
  colorErrorText: '#b52b3a',
};

export const dashboardShellStyle = {
  '--theme-sider-bg': industrial.colorText,
  '--dh-shell-accent': industrial.colorPrimary,
  '--dh-shell-ink': accentInk(industrial.colorPrimary),
} as React.CSSProperties;

export function DashboardTheme({ children }: React.PropsWithChildren) {
  const { token } = theme.useToken();
  const useIndustrial = useThemeStore(({ draft }) =>
    draft.paletteId === DEFAULT_PALETTE_ID && !draft.customAccent);
  const dark = relativeLuminance(token.colorBgContainer) < 0.18;
  const config = React.useMemo<ThemeConfig>(() => ({
    token: {
      ...(useIndustrial && (dark
        ? { colorPrimary: '#63cdd2', colorInfo: '#63cdd2', colorLink: '#63cdd2' }
        : { ...industrial, colorInfo: industrial.colorPrimary, colorLink: industrial.colorPrimary, colorTextLightSolid: accentInk(industrial.colorPrimary) })),
      marginLG: 20,
      borderRadiusLG: Math.min(token.borderRadius, token.borderRadiusSM + 2),
    },
  }), [useIndustrial, dark, token.borderRadius, token.borderRadiusSM]);

  return <ConfigProvider theme={config}>{children}</ConfigProvider>;
}
