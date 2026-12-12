import React from 'react';
import { theme } from 'antd';
import { BentoCard } from './primitives';

const TICKS = 44;

interface TickBarKpiCardProps {
  title: string;
  subtitle: string;
  /** null when the source has nothing to measure. */
  percent: number | null;
  emptyText: string;
  /** Second headline beside the percentage; shown even when there is no percentage. */
  highlight?: { label: string; value: string; detail?: string };
  facts: Array<{ label: string; value: string }>;
  loading: boolean;
}

/** KPI percentage with a strip of vertical ticks as its progress bar. */
const TickBarKpiCard: React.FC<TickBarKpiCardProps> = ({
  title, subtitle, percent, emptyText, highlight, facts, loading,
}) => {
  const { token } = theme.useToken();
  const value = percent ?? 0;
  const clamped = Math.min(100, Math.max(0, value));
  // Any progress shows at least one tick, and only a true 100% fills the strip.
  const filled = clamped > 0 && clamped < 100
    ? Math.min(TICKS - 1, Math.max(1, Math.round((clamped / 100) * TICKS)))
    : Math.round((clamped / 100) * TICKS);

  return (
    <BentoCard title={title} subtitle={subtitle} loading={loading} empty={percent === null && !highlight && emptyText}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: '8px 24px' }}>
        {percent === null ? (
          <div style={{ color: token.colorTextSecondary }}>{emptyText}</div>
        ) : (
          <div style={{ fontSize: 40, fontWeight: 700, lineHeight: 1.1, color: token.colorTextHeading }}>
            {value.toFixed(1)}%
          </div>
        )}
        {highlight && (
          <div>
            <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{highlight.label}</div>
            <div style={{ color: token.colorTextHeading, fontSize: token.fontSizeHeading4, fontWeight: 700, lineHeight: 1.25 }}>
              {highlight.value}
            </div>
            {highlight.detail && (
              <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{highlight.detail}</div>
            )}
          </div>
        )}
      </div>
      <div
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped)}
        style={{ display: 'flex', gap: 3, height: 36 }}
      >
        {Array.from({ length: TICKS }, (_, i) => (
          <span
            key={i}
            style={{
              flex: 1,
              borderRadius: 2,
              background: i < filled ? token.colorPrimary : token.colorFillSecondary,
            }}
          />
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 28px', marginTop: 'auto' }}>
        {facts.map((fact) => (
          <div key={fact.label}>
            <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{fact.label}</div>
            <div style={{ color: token.colorText, fontWeight: 600 }}>{fact.value}</div>
          </div>
        ))}
      </div>
    </BentoCard>
  );
};

export default TickBarKpiCard;
