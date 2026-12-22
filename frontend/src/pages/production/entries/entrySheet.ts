import type { CSSProperties } from 'react';
import type { GlobalToken } from 'antd';
import './entrySheet.css';

/** Theme colors for entrySheet.css. Set them on any element that carries .entry-sheet. */
export const entrySheetVars = (token: GlobalToken) => ({
  '--sheet-text': token.colorText, '--sheet-muted': token.colorTextSecondary, '--sheet-solid': token.colorTextLightSolid,
  '--sheet-paper': token.colorBgContainer, '--sheet-tint': token.colorFillAlter, '--sheet-bezel': token.colorFillSecondary,
  '--sheet-border': token.colorBorderSecondary, '--sheet-line': token.colorBorder,
  '--sheet-shadow': token.boxShadow, '--sheet-shadow-soft': token.boxShadowTertiary,
  '--sheet-focus': token.colorWarning, '--sheet-warm': token.colorWarningBg,
  '--sheet-accent': token.colorPrimary, '--sheet-accent-bg': token.colorPrimaryBg,
  '--sheet-accent-hover': token.colorPrimaryHover, '--sheet-accent-text': token.colorPrimaryText,
  '--sheet-ok': token.colorSuccessText, '--sheet-ok-bg': token.colorSuccessBg, '--sheet-ok-line': token.colorSuccessBorder,
  '--sheet-bad': token.colorErrorText, '--sheet-bad-bg': token.colorErrorBg, '--sheet-bad-line': token.colorErrorBorder,
  '--sheet-warn': token.colorWarningText, '--sheet-warn-bg': token.colorWarningBg, '--sheet-warn-line': token.colorWarningBorder,
  '--sheet-info': token.colorInfoText, '--sheet-info-bg': token.colorInfoBg, '--sheet-info-line': token.colorInfoBorder,
}) as CSSProperties;

/** 42px fields with 8px corners and an amber focus ring. */
export const entrySheetTheme = (token: GlobalToken) => {
  const field = { controlHeight: 42, borderRadius: 8, activeBorderColor: token.colorWarning, activeShadow: '0 0 0 3px ' + token.colorWarningBg };
  return { components: { Input: field, InputNumber: field, DatePicker: field, Select: { controlHeight: 42, borderRadius: 8 } } };
};
