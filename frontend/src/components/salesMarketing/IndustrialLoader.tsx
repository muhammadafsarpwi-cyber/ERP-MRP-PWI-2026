import React from 'react';
import { theme } from 'antd';

/**
 * 128px multi-ring industrial loader: an outer primary arc, two
 * counter-rotating middle arcs (emerald and gold), and a slowly turning
 * spoked-wheel core. Colors come from theme tokens.
 */
const IndustrialLoader: React.FC<{ size?: number }> = ({ size = 128 }) => {
  const { token } = theme.useToken();
  const spokes = Array.from({ length: 12 }, (_, i) => (i * 360) / 12);
  return (
    <div style={{ width: size, height: size, position: 'relative', flex: 'none' }} aria-hidden="true">
      <style>{`
@keyframes smd-ring-cw { to { transform: rotate(360deg); } }
@keyframes smd-ring-ccw { to { transform: rotate(-360deg); } }
@keyframes smd-core-pulse { 0%, 100% { opacity: .75; } 50% { opacity: 1; } }
.smd-ring { transform-origin: 64px 64px; transform-box: view-box; }
.smd-ring--outer { animation: smd-ring-cw 1.4s cubic-bezier(.55,.15,.45,.85) infinite; }
.smd-ring--emerald { animation: smd-ring-ccw 1.9s linear infinite; }
.smd-ring--gold { animation: smd-ring-ccw 1.9s linear infinite; animation-delay: -.95s; }
.smd-ring--core { animation: smd-ring-cw 6s linear infinite; }
.smd-core-hub { animation: smd-core-pulse 1.6s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) { .smd-ring, .smd-core-hub { animation-duration: 6s !important; } }
`}</style>
      <svg viewBox="0 0 128 128" width={size} height={size} style={{ display: 'block', overflow: 'visible' }}>
        {/* Soft glow */}
        <circle cx="64" cy="64" r="60" fill={token.colorPrimary} opacity={0.06} />
        {/* Tracks */}
        <circle cx="64" cy="64" r="56" fill="none" stroke={token.colorBorderSecondary} strokeWidth="4" />
        <circle cx="64" cy="64" r="44" fill="none" stroke={token.colorBorderSecondary} strokeWidth="3" opacity={0.7} />
        {/* Outer primary arc */}
        <circle
          className="smd-ring smd-ring--outer"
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
          className="smd-ring smd-ring--emerald"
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
          className="smd-ring smd-ring--gold"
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
        <g className="smd-ring smd-ring--core">
          <circle cx="64" cy="64" r="30" fill={token.colorBgContainer} stroke={token.colorTextTertiary} strokeWidth="2" />
          <circle cx="64" cy="64" r="25" fill="none" stroke={token.colorBorder} strokeWidth="1" strokeDasharray="2 3" />
          {spokes.map((deg) => (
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
        <circle className="smd-core-hub" cx="64" cy="64" r="8" fill={token.colorPrimary} />
        <circle cx="64" cy="64" r="3" fill={token.colorBgContainer} />
      </svg>
    </div>
  );
};

export default IndustrialLoader;
