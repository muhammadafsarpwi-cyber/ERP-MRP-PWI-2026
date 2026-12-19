import React from 'react';
import { theme } from 'antd';
import './industrialLoader.css';

export interface IndustrialLoaderProps {
  /** Rendered size in px. 128 on executive dashboards, 88–96 in module tabs. */
  size?: number;
  /** Fill the parent box instead of using `size` (used inside the global Spin indicator). */
  fill?: boolean;
  className?: string;
  /** Extra class for the <svg> element. */
  svgClassName?: string;
  style?: React.CSSProperties;
}

const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)');
function subscribeMotion(onChange: () => void) {
  if (!reducedMotion) return () => undefined;
  reducedMotion.addEventListener('change', onChange);
  return () => reducedMotion.removeEventListener('change', onChange);
}
const prefersStill = () => !!reducedMotion && reducedMotion.matches;

/** Shared orbital graphic for executive cards and full-size loading indicators. */
export const IndustrialLoader: React.FC<IndustrialLoaderProps> = ({ size = 92, fill = false, className = '', svgClassName = '', style }) => {
  const { token } = theme.useToken();
  const still = React.useSyncExternalStore(subscribeMotion, prefersStill, () => true);
  const id = React.useId().replace(/:/g, '');
  const sun = 'erp-sun-' + id;
  const glow = 'erp-glow-' + id;
  const orbit = 'erp-orbit-' + id;
  const sky = `color-mix(in srgb, ${token.blue} 40%, ${token.cyan})`;
  const silver = `color-mix(in srgb, ${token.colorText} 30%, ${token.colorWhite})`;
  const arcs = [
    { radius: 29, length: 42, start: 24, color: sky, duration: 1.8 },
    { radius: 41, length: 36, start: 155, color: token.orange, duration: 2.7 },
    { radius: 53, length: 32, start: 260, color: silver, duration: 3.8 },
  ];
  const dim = fill ? '100%' : size;
  return (
    <div
      className={`erp-industrial-loader ${className}`.trim()}
      style={{ width: dim, height: dim, position: 'relative', flex: 'none', ...style }}
      aria-hidden="true"
    >
      <svg
        className={svgClassName || undefined}
        viewBox="0 0 128 128"
        width="100%"
        height="100%"
        style={{ display: 'block', width: '100%', height: '100%', overflow: 'visible' }}
      >
        <defs>
          <radialGradient id={sun} cx="34%" cy="28%" r="74%">
            <stop offset="0%" stopColor={`color-mix(in srgb, ${token.gold} 70%, ${token.colorWhite})`} />
            <stop offset="58%" stopColor={token.orange} />
            <stop offset="100%" stopColor={`color-mix(in srgb, ${token.orange} 65%, ${token.volcano})`} />
          </radialGradient>
          <filter id={glow} x="-150%" y="-150%" width="400%" height="400%">
            <feGaussianBlur stdDeviation="5" />
          </filter>
        </defs>
        <circle cx="64" cy="64" r="19" fill={token.orange} opacity="0.52" filter={`url(#${glow})`} />
        <circle cx="64" cy="64" r="17" fill={`url(#${sun})`} />
        <g fill="none" strokeLinecap="round" strokeWidth="3">
          {arcs.map(({ radius, length, start, color, duration }, index) => (
            <g key={radius} transform={`rotate(${start} 64 64)`}>
              <circle
                className="erp-ind-ring"
                cx="64" cy="64" r={radius} pathLength="100"
                stroke={color} strokeDasharray={`${length} ${100 - length}`}
                style={{ animation: still ? 'none' : `erp-ind-cw ${duration}s linear infinite ${index === 1 ? 'reverse' : 'normal'}` }}
              />
            </g>
          ))}
        </g>
        <g transform="rotate(-18 64 64)">
          <path id={orbit} d="M124 64 a60 24 0 1 1 -120 0 a60 24 0 1 1 120 0 Z"
            fill="none" stroke={token.colorTextSecondary} strokeOpacity="0.42" strokeWidth="1.2" />
          <g transform={still ? 'translate(124 64)' : undefined}>
            {!still && (
              <animateMotion dur="4.8s" repeatCount="indefinite" calcMode="paced">
                <mpath href={`#${orbit}`} />
              </animateMotion>
            )}
            <circle r="5" fill={sky} filter={`url(#${glow})`} />
            <circle r="4" fill={token.colorWhite} stroke={sky} strokeWidth="1" />
          </g>
        </g>
      </svg>
    </div>
  );
};

/** The "LIVE DATABASE QUERY" pill shown under the loader. */
export const LiveQueryBadge: React.FC<{ text?: string; style?: React.CSSProperties; className?: string }> = ({
  text = 'LIVE DATABASE QUERY',
  style,
  className,
}) => {
  const { token } = theme.useToken();
  return (
    <span
      className={className}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '2px 10px',
        borderRadius: 12,
        fontSize: 11,
        fontWeight: 600,
        letterSpacing: 0.4,
        color: token.colorPrimary,
        background: token.colorPrimaryBg,
        border: `1px solid ${token.colorPrimaryBorder}`,
        ...style,
      }}
    >
      <span className="erp-ind-hub" style={{ width: 6, height: 6, borderRadius: '50%', background: token.colorPrimary }} />
      {text}
    </span>
  );
};

export default IndustrialLoader;
