import React from 'react';
import { theme } from 'antd';
import PillSwitch from '../../pages/store/components/reorder/PillSwitch';

/** Store priority class of an item, as stored in `items.priority_tier`. */
export type PriorityTier = 'HIGH_CRITICAL' | 'MEDIUM_CONSUMABLE' | 'GENERAL_STORE';

export const PRIORITY_TIER_OPTIONS: Array<{ value: PriorityTier; label: string }> = [
  { value: 'HIGH_CRITICAL', label: 'High-Priority Critical' },
  { value: 'MEDIUM_CONSUMABLE', label: 'Medium Consumables' },
  { value: 'GENERAL_STORE', label: 'General Store' },
];

/** Items default to General Store, so rows cached before the tier existed read the same way. */
export const toPriorityTier = (tier?: string | null): PriorityTier =>
  PRIORITY_TIER_OPTIONS.find((o) => o.value === tier)?.value ?? 'GENERAL_STORE';

export const priorityTierLabel = (tier?: string | null): string =>
  PRIORITY_TIER_OPTIONS.find((o) => o.value === toPriorityTier(tier))!.label;

export const PriorityTierBadge: React.FC<{ tier?: string | null; style?: React.CSSProperties }> = ({ tier, style }) => {
  const { token } = theme.useToken();
  const tones: Record<PriorityTier, { color: string; background: string; border: string }> = {
    HIGH_CRITICAL: { color: token.colorErrorText, background: token.colorErrorBg, border: token.colorErrorBorder },
    MEDIUM_CONSUMABLE: { color: token.colorWarningText, background: token.colorWarningBg, border: token.colorWarningBorder },
    GENERAL_STORE: { color: token.colorTextSecondary, background: token.colorFillAlter, border: token.colorBorder },
  };
  const value = toPriorityTier(tier);
  const tone = tones[value];
  return (
    <span
      style={{
        display: 'inline-block',
        padding: `0 ${token.paddingXS}px`,
        border: `1px solid ${tone.border}`,
        borderRadius: 999,
        background: tone.background,
        color: tone.color,
        fontSize: token.fontSizeSM,
        fontWeight: value === 'HIGH_CRITICAL' ? 700 : 600,
        lineHeight: '20px',
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {priorityTierLabel(value)}
    </span>
  );
};

/** `All Tiers` plus the three tiers as pills. `undefined` means all tiers. */
export const PriorityTierFilter: React.FC<{
  value?: PriorityTier;
  onChange: (tier: PriorityTier | undefined) => void;
}> = ({ value, onChange }) => (
  <PillSwitch<PriorityTier | 'ALL'>
    label="Priority Tier"
    value={value ?? 'ALL'}
    options={[{ value: 'ALL', label: 'All Tiers' }, ...PRIORITY_TIER_OPTIONS]}
    onChange={(tier) => onChange(tier === 'ALL' ? undefined : tier)}
  />
);
