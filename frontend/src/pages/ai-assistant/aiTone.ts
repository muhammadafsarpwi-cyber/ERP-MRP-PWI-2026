import type React from 'react';
import type { GlobalToken } from 'antd/es/theme/interface';

/**
 * Semantic colour "tones" for the AI assistant.
 *
 * The legacy report engine builds rows and KPI cards outside React, so it
 * cannot call `theme.useToken()`. It uses these CSS variable references
 * instead; AiAssistantPage sets the variables on its root from the active Ant
 * Design theme tokens (Light, Dark, Crystal, System). No hex values live here.
 */
const TONE_TOKENS = {
  primary: (t: GlobalToken) => t.colorPrimary,
  primaryText: (t: GlobalToken) => t.colorPrimaryText,
  success: (t: GlobalToken) => t.colorSuccess,
  successText: (t: GlobalToken) => t.colorSuccessText,
  warning: (t: GlobalToken) => t.colorWarning,
  warningText: (t: GlobalToken) => t.colorWarningText,
  error: (t: GlobalToken) => t.colorError,
  infoText: (t: GlobalToken) => t.colorInfoText,
  text: (t: GlobalToken) => t.colorText,
  textSecondary: (t: GlobalToken) => t.colorTextSecondary,
  textTertiary: (t: GlobalToken) => t.colorTextTertiary,
  purple: (t: GlobalToken) => t.purple,
  geekblue: (t: GlobalToken) => t.geekblue,
  magenta: (t: GlobalToken) => t.magenta,
  cyan: (t: GlobalToken) => t.cyan,
  orange: (t: GlobalToken) => t.orange,
} as const;

export type AiToneKey = keyof typeof TONE_TOKENS;

const varName = (key: string) => `--ai-tone-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

export const AI_TONE = Object.fromEntries(
  Object.keys(TONE_TOKENS).map((k) => [k, `var(${varName(k)})`]),
) as Record<AiToneKey, string>;

/** CSS variables to spread onto the page root style. */
export function aiToneVars(token: GlobalToken): React.CSSProperties {
  const vars: Record<string, string> = {};
  (Object.keys(TONE_TOKENS) as AiToneKey[]).forEach((k) => {
    vars[varName(k)] = TONE_TOKENS[k](token);
  });
  return vars as React.CSSProperties;
}

/**
 * Resolve an AI_TONE reference to its concrete token value. Needed for SVG
 * attributes (Recharts `fill` / `stroke`), where CSS variables are unreliable.
 */
export function resolveTone(color: string | undefined, token: GlobalToken, fallback?: string): string {
  if (!color) return fallback ?? token.colorPrimary;
  const key = (Object.keys(AI_TONE) as AiToneKey[]).find((k) => AI_TONE[k] === color);
  return key ? TONE_TOKENS[key](token) : color;
}

/** `rgba()` of a token colour, for translucent overlays without hard-coded colours. */
export function withAlpha(color: string, alpha: number): string {
  const hex = color.trim();
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex);
  if (!m) return color;
  const full = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  const n = parseInt(full, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
