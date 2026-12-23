import type { CSSProperties } from 'react';
import type { GlobalToken } from 'antd';

/**
 * A tone pulled towards the text color: darker on light themes, brighter on dark
 * ones. `share` is how much of the tone stays. The shares below keep at least
 * 4.5:1 on every palette, both as text on the paper and as the fill under
 * `colorTextLightSolid`, which is white on light themes and ink on dark ones.
 */
const strong = (tone: string, share: number, token: GlobalToken) => `color-mix(in srgb, ${tone} ${share}%, ${token.colorText})`;

/** Theme colors for fastSheet.css. Set them on the sheet and on every popover it opens. */
export const fastSheetVars = (token: GlobalToken) => {
  const primary = strong(token.colorLink, 82, token);
  const success = strong(token.colorSuccess, 54, token);
  const warning = strong(token.colorWarning, 48, token);
  const error = strong(token.colorError, 68, token);
  return {
    '--fx-text': token.colorText, '--fx-muted': token.colorTextSecondary, '--fx-white': token.colorTextLightSolid,
    '--fx-paper': token.colorBgContainer, '--fx-raised': token.colorBgElevated, '--fx-tint': token.colorFillAlter,
    '--fx-line': token.colorBorder, '--fx-hair': token.colorBorderSecondary,
    '--fx-shadow': token.boxShadowTertiary, '--fx-shadow-high': token.boxShadowSecondary,
    '--fx-small': `${token.fontSizeSM}px`,
    // Light caught on the edge of the glass. White in both modes, unlike colorTextLightSolid.
    '--fx-gleam': token.colorWhite,
    // Each tone: border and glow, solid fill, resting text, soft background, soft border.
    '--fx-slate': token.colorTextSecondary, '--fx-slate-text': token.colorText,
    '--fx-slate-solid': `color-mix(in srgb, ${token.colorText} 78%, ${token.colorBgContainer})`,
    '--fx-primary': token.colorPrimary, '--fx-primary-solid': primary, '--fx-primary-text': primary,
    '--fx-primary-bg': token.colorPrimaryBg, '--fx-primary-hover': token.colorPrimaryHover,
    '--fx-success': token.colorSuccess, '--fx-success-solid': success, '--fx-success-text': success,
    '--fx-success-bg': token.colorSuccessBg, '--fx-success-line': token.colorSuccessBorder,
    '--fx-warning': token.colorWarning, '--fx-warning-solid': warning, '--fx-warning-text': warning,
    '--fx-warning-bg': token.colorWarningBg,
    '--fx-error': token.colorError, '--fx-error-solid': error, '--fx-error-text': error,
    '--fx-error-bg': token.colorErrorBg, '--fx-error-line': token.colorErrorBorder,
  } as CSSProperties;
};
