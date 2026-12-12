import React from 'react';
import { Card, Empty, Skeleton, Typography, theme } from 'antd';
import { ensureMinContrast, rgbaFromHex } from '../../theme/colorUtils';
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
