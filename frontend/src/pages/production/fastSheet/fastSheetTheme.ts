import type { CSSProperties } from 'react';
import type { GlobalToken } from 'antd';

/**
 * A tone pulled towards the text color: darker on light themes, brighter on dark
 * ones. That keeps it readable both as text on the paper and under
 * `colorTextLightSolid`, which is white on light themes and ink on dark ones.
 */
const strong = (tone: string, token: GlobalToken) => `color-mix(in srgb, ${tone} 70%, ${token.colorText})`;

/** Theme colors for fastSheet.css. Set them on the sheet and on every popover it opens. */
export const fastSheetVars = (token: GlobalToken) => ({
  '--fx-text': token.colorText, '--fx-muted': token.colorTextSecondary, '--fx-white': token.colorTextLightSolid,
  '--fx-paper': token.colorBgContainer, '--fx-raised': token.colorBgElevated, '--fx-tint': token.colorFillAlter,
  '--fx-line': token.colorBorder, '--fx-hair': token.colorBorderSecondary,
  '--fx-shadow': token.boxShadowTertiary, '--fx-shadow-high': token.boxShadowSecondary,
  '--fx-small': `${token.fontSizeSM}px`,
  // Each tone: border, solid fill, resting text, soft background.
  '--fx-slate': token.colorTextSecondary, '--fx-slate-text': token.colorText,
  '--fx-slate-solid': `color-mix(in srgb, ${token.colorText} 78%, ${token.colorBgContainer})`,
  '--fx-primary': token.colorPrimary, '--fx-primary-solid': token.colorPrimary, '--fx-primary-text': token.colorLink,
  '--fx-primary-bg': token.colorPrimaryBg, '--fx-primary-hover': token.colorPrimaryHover,
  '--fx-success': token.colorSuccess, '--fx-success-solid': strong(token.colorSuccess, token), '--fx-success-text': strong(token.colorSuccess, token),
  '--fx-success-bg': token.colorSuccessBg,
  '--fx-warning': token.colorWarning, '--fx-warning-solid': strong(token.colorWarning, token), '--fx-warning-text': strong(token.colorWarning, token),
  '--fx-warning-bg': token.colorWarningBg,
  '--fx-error': token.colorError, '--fx-error-solid': strong(token.colorError, token), '--fx-error-text': strong(token.colorError, token),
  '--fx-error-bg': token.colorErrorBg,
}) as CSSProperties;
