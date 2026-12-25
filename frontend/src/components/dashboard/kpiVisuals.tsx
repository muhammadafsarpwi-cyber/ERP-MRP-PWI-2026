import React from 'react';

/** Meaning of a mark: the card's own accent, its light partner, or a status. */
export type MarkTone = 'accent' | 'soft' | 'success' | 'warning' | 'error';

const share = (value: number, total: number): number =>
  total > 0 ? Math.max(0, Math.min(100, (value / total) * 100)) : 0;

/** Parts of one whole on a rounded track. Give `total` when the parts do not fill it. */
export const SplitBar: React.FC<{ parts: Array<{ value: number; tone: MarkTone }>; total?: number }> = ({ parts, total }) => {
  const shown = parts.filter((p) => p.value > 0);
  const whole = Math.max(total ?? 0, shown.reduce((sum, p) => sum + p.value, 0));
  return (
    <span className="dh-split" aria-hidden="true">
      {shown.map((p) => <span key={p.tone} className={`dh-mark--${p.tone}`} style={{ width: `${share(p.value, whole)}%` }} />)}
    </span>
  );
};

const RING_RADIUS = 24;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/** Completion ring with its figure in the middle. The arc stops at a full turn; the figure does not. */
export const CompletionRing: React.FC<{ pct: number; text: string }> = ({ pct, text }) => (
  <span className="dh-ring">
    <svg width={60} height={60} viewBox="0 0 60 60" aria-hidden="true">
      <circle cx={30} cy={30} r={RING_RADIUS} className="dh-ring__track" />
      {pct > 0 && (
        <circle
          cx={30}
          cy={30}
          r={RING_RADIUS}
          className="dh-ring__arc"
          strokeDasharray={`${(share(pct, 100) / 100) * RING_LENGTH} ${RING_LENGTH}`}
          transform="rotate(-90 30 30)"
        />
      )}
    </svg>
    <strong>{text}</strong>
  </span>
);

/** Shape of a series, without axes. Needs two points to draw a line. */
export const Sparkline: React.FC<{ values: number[]; label: string }> = ({ values, label }) => {
  if (values.length < 2) return null;
  const max = Math.max(...values);
  if (max <= 0) return null;
  const points = values.map((v, i) => `${(i / (values.length - 1)) * 100} ${30 - (Math.max(0, v) / max) * 28}`);
  return (
    <svg className="dh-spark" viewBox="0 0 100 32" preserveAspectRatio="none" role="img" aria-label={label}>
      <path d={`M${points.join('L')}V32H0Z`} className="dh-spark__area" />
      <path d={`M${points.join('L')}`} className="dh-spark__line" vectorEffect="non-scaling-stroke" />
    </svg>
  );
};
