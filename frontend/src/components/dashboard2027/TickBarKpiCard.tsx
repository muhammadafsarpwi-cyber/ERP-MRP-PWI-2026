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
  facts: Array<{ label: string; value: string }>;
  loading: boolean;
}

/** KPI percentage with a strip of vertical ticks as its progress bar. */
const TickBarKpiCard: React.FC<TickBarKpiCardProps> = ({ title, subtitle, percent, emptyText, facts, loading }) => {
  const { token } = theme.useToken();
  const value = percent ?? 0;
  const clamped = Math.min(100, Math.max(0, value));
  // Any progress shows at least one tick, and only a true 100% fills the strip.
  const filled = clamped > 0 && clamped < 100
    ? Math.min(TICKS - 1, Math.max(1, Math.round((clamped / 100) * TICKS)))
    : Math.round((clamped / 100) * TICKS);

  return (
    <BentoCard title={title} subtitle={subtitle} loading={loading} empty={percent === null && emptyText}>
      <div style={{ fontSize: 40, fontWeight: 700, lineHeight: 1.1, color: token.colorTextHeading }}>
        {value.toFixed(1)}%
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
