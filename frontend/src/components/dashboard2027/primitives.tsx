import React from 'react';
import { Card, Empty, Skeleton, Typography, theme } from 'antd';
import { ensureMinContrast, hexToHsl, relativeLuminance, rgbaFromHex } from '../../theme/colorUtils';
import { useStudioRoles } from '../../theme/studioTheme';

/** Fixed ink for the dark tooltip and the spotlight cards. The hero background follows the theme. */
export const SIGNATURE = {
  charcoal: '#15171c',
  ink: '#ffffff',
  /** Sundays and holidays on the hero chart. */
  offDay: '#fbbf24',
  inkSoft: 'rgba(255, 255, 255, 0.78)',
  badge: 'rgba(255, 255, 255, 0.18)',
  edge: 'rgba(255, 255, 255, 0.14)',
} as const;

export interface HeroTone {
  background: string;
  ink: string;
  inkSoft: string;
  badge: string;
  edge: string;
  line: string;
  offDay: string;
}

/** Hero colours: those of a 3-Color Studio Palette, or a deep accent shade and fixed charcoal. */
export const useHeroTone = (tone: 'theme' | 'charcoal'): HeroTone => {
  const { token } = theme.useToken();
  const studio = useStudioRoles();
  if (studio) {
    const hero = tone === 'theme' ? studio.heroAccent : studio.heroContrast;
    return {
      ...hero,
      inkSoft: rgbaFromHex(hero.ink, 0.88),
      badge: rgbaFromHex(hero.ink, 0.12),
      edge: rgbaFromHex(hero.ink, 0.14),
    };
  }
  return {
    ...SIGNATURE,
    background: tone === 'theme' ? ensureMinContrast(token.colorPrimary, SIGNATURE.ink, 7) : SIGNATURE.charcoal,
    line: SIGNATURE.ink,
  };
};

const FOREST = '#064E3B';

/**
 * Tones that follow the accent, by accent family and mode. Each set was checked
 * for neighbours that stay distinct with and without colour-blind vision.
 */
const FOLLOWERS = {
  cool: {
    light: ['#F97316', '#3F3F46', '#F59E0B', FOREST],
    dark: ['#F97316', '#E7E5E4', '#F59E0B', '#34D399'],
  },
  green: {
    light: ['#F97316', '#3F3F46', '#F59E0B', '#7C3AED'],
    dark: ['#E7E5E4', '#F97316', '#A78BFA', '#FDE68A'],
  },
  warm: {
    light: [FOREST, '#A78BFA', '#3F3F46', '#22B8CF'],
    dark: ['#E7E5E4', '#34D399', '#A78BFA', '#22D3EE'],
  },
  neutral: {
    light: ['#F97316', FOREST, '#F59E0B', '#7C3AED'],
    dark: ['#F97316', '#34D399', '#F59E0B', '#A78BFA'],
  },
} as const;

/**
 * Five chart colours in fixed order: actual, target, then further categories.
 * Studio palettes bring their own; the others start with their accent. Light
 * green themes start with forest green, because brighter greens are hard to
 * tell from coral with red-weak colour vision.
 */
export const useChartTones = (): readonly string[] => {
  const { token } = theme.useToken();
  const studio = useStudioRoles();
  if (studio) return studio.chart;
  const mode = relativeLuminance(token.colorBgContainer) < 0.2 ? 'dark' : 'light';
  const { h, s } = hexToHsl(token.colorPrimary);
  if (s < 20) return [token.colorPrimary, ...FOLLOWERS.neutral[mode]];
  if (h < 70 || h > 335) return [token.colorPrimary, ...FOLLOWERS.warm[mode]];
  if (h <= 180) return [mode === 'light' ? FOREST : token.colorPrimary, ...FOLLOWERS.green[mode]];
  return [token.colorPrimary, ...FOLLOWERS.cool[mode]];
};

interface BentoCardProps {
  title: string;
  subtitle?: React.ReactNode;
  extra?: React.ReactNode;
  className?: string;
  loading?: boolean;
  /** Shown instead of the content when there is nothing to plot. */
  empty?: string | false;
  children: React.ReactNode;
}

export const BentoCard: React.FC<BentoCardProps> = ({ title, subtitle, extra, className, loading, empty, children }) => {
  const { token } = theme.useToken();
  return (
    <Card
      className={className}
      style={{ borderRadius: token.borderRadiusLG * 2, height: '100%' }}
      styles={{ body: { padding: 20, height: '100%', display: 'flex', flexDirection: 'column', gap: 16 } }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <Typography.Text strong style={{ fontSize: token.fontSizeLG }}>{title}</Typography.Text>
          {subtitle && (
            <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{subtitle}</div>
          )}
        </div>
        {extra}
      </div>
      {loading && <Skeleton active title={false} paragraph={{ rows: 4 }} />}
      {!loading && empty && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={empty} />}
      {!loading && !empty && children}
    </Card>
  );
};

interface DarkTooltipProps {
  title: React.ReactNode;
  rows: Array<{ label: string; value: string; color?: string }>;
}

export const DarkTooltip: React.FC<DarkTooltipProps> = ({ title, rows }) => {
  const { token } = theme.useToken();
  return (
    <div
      style={{
        background: SIGNATURE.charcoal,
        color: SIGNATURE.ink,
        border: `1px solid ${SIGNATURE.edge}`,
        borderRadius: token.borderRadiusLG,
        boxShadow: token.boxShadowSecondary,
        padding: '10px 12px',
        fontSize: token.fontSizeSM,
        minWidth: 130,
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: 4 }}>{title}</div>
      {rows.map((row) => (
        <div key={row.label} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {row.color && (
            <span
              aria-hidden="true"
              style={{ width: 8, height: 8, borderRadius: '50%', background: row.color, border: `1px solid ${SIGNATURE.inkSoft}` }}
            />
          )}
          <span style={{ color: SIGNATURE.inkSoft }}>{row.label}</span>
          <span style={{ marginLeft: 'auto', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{row.value}</span>
        </div>
      ))}
    </div>
  );
};
