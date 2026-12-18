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

const SPOKES = Array.from({ length: 12 }, (_, i) => (i * 360) / 12);

/**
 * Multi-Ring Industrial Precision Loader: an outer primary arc, two
 * counter-rotating middle arcs (emerald and gold) and a slowly turning
 * spoked-wheel core with a pulsing hub. All colors come from theme tokens,
 * so it follows the Light, Dark, Crystal and 3-Color Studio palettes.
 */
export const IndustrialLoader: React.FC<IndustrialLoaderProps> = ({ size = 92, fill = false, className = '', svgClassName = '', style }) => {
  const { token } = theme.useToken();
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
        {/* Soft glow */}
        <circle cx="64" cy="64" r="60" fill={token.colorPrimary} opacity={0.06} />
        {/* Tracks */}
        <circle cx="64" cy="64" r="56" fill="none" stroke={token.colorBorderSecondary} strokeWidth="4" />
        <circle cx="64" cy="64" r="44" fill="none" stroke={token.colorBorderSecondary} strokeWidth="3" opacity={0.7} />
        {/* Outer primary arc */}
        <circle
          className="erp-ind-ring erp-ind-ring--outer"
          cx="64"
          cy="64"
          r="56"
          fill="none"
          stroke={token.colorPrimary}
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray="110 242"
        />
        {/* Middle counter-rotating emerald and gold arcs */}
        <circle
          className="erp-ind-ring erp-ind-ring--emerald"
          cx="64"
          cy="64"
          r="44"
          fill="none"
          stroke={token.green6}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray="58 218"
        />
        <circle
          className="erp-ind-ring erp-ind-ring--gold"
          cx="64"
          cy="64"
          r="44"
          fill="none"
          stroke={token.gold6}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray="34 242"
        />
        {/* Spoked-wheel core */}
        <g className="erp-ind-ring erp-ind-ring--core">
          <circle cx="64" cy="64" r="30" fill={token.colorBgContainer} stroke={token.colorTextTertiary} strokeWidth="2" />
          <circle cx="64" cy="64" r="25" fill="none" stroke={token.colorBorder} strokeWidth="1" strokeDasharray="2 3" />
          {SPOKES.map((deg) => (
            <line
              key={deg}
              x1="64"
              y1="64"
              x2="64"
              y2="37"
              stroke={token.colorTextSecondary}
              strokeWidth="1.4"
              strokeLinecap="round"
              transform={`rotate(${deg} 64 64)`}
            />
          ))}
        </g>
        <circle className="erp-ind-hub" cx="64" cy="64" r="8" fill={token.colorPrimary} />
        <circle cx="64" cy="64" r="3" fill={token.colorBgContainer} />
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
