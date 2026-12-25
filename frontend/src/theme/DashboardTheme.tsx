import React from 'react';
import { ConfigProvider, theme, type ThemeConfig } from 'antd';
import { DEFAULT_PALETTE_ID } from './palettes';
import { useThemeStore } from './themeStore';
import { accentInk, relativeLuminance } from './colorUtils';

// Dashboard content only. Local palette seeds. An explicit custom accent or alternate palette
// continues to inherit the user's ThemeProvider rather than changing preferences.
export const industrialSeries = ['#084C59', '#096D78', '#32929B', '#68B2B6', '#A2D4D4'];
export const industrial = {
  colorPrimary: '#006878',
  colorBgContainer: '#ffffff',
  colorBgLayout: '#eff3f5',
  colorText: '#132935',
  colorTextSecondary: '#4b626f',
  colorBorder: '#d5dfe4',
  colorBorderSecondary: '#d5dfe4',
  colorSuccessText: '#08744f',
  colorWarningText: '#965400',
  colorErrorText: '#b52b3a',
};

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
      borderRadiusLG: Math.min(6, token.borderRadius),
    },
  }), [useIndustrial, dark, token.borderRadius]);

  return <ConfigProvider theme={config}>{children}</ConfigProvider>;
}
