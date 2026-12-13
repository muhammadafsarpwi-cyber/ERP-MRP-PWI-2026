import React from 'react';
import { ReferenceArea, useChartWidth } from 'recharts';

/** Factory off-days: the same gold on every chart, whatever the theme. */
const GOLD = '#F59E0B';
const BADGE_INK = '#18181B';
const BADGE_HEIGHT = 14;

/** Space the badges need above the plot. */
export const OFF_DAY_MARGIN = BADGE_HEIGHT + 4;

interface BandShapeProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  badge: string;
  crowded: boolean;
  gold: string;
  ink: string;
  tint: number;
}

/** Full-height band with its badge on top, or upright inside the band where neighbours leave no room. */
const BandShape: React.FC<BandShapeProps> = ({ x = 0, y = 0, width = 0, height = 0, badge, crowded, gold, ink, tint }) => {
  const chartWidth = useChartWidth() ?? x + width;
  const badgeWidth = badge.length * 6.2 + 8;
  const centre = x + width / 2;
  const upright = badgeWidth > (crowded ? width : width * 4);
  const left = Math.max(0, Math.min(chartWidth - badgeWidth, centre - badgeWidth / 2));
  const uprightSize = Math.max(7, Math.min(10, width - 1));
  return (
    <g pointerEvents="none">
      <rect
        x={x + 0.5}
        y={y}
        width={Math.max(0, width - 1)}
        height={height}
        fill={gold}
        fillOpacity={tint}
        stroke={gold}
        strokeWidth={1}
        strokeDasharray="3 3"
      />
      {upright ? (
        <text
          transform={`translate(${centre} ${y + 4}) rotate(-90)`}
          textAnchor="end"
          dominantBaseline="central"
          fontSize={uprightSize}
          fontWeight={700}
          fill={ink}
        >
          {badge}
        </text>
      ) : (
        <>
          <rect x={left} y={y - BADGE_HEIGHT - 2} width={badgeWidth} height={BADGE_HEIGHT} rx={4} fill={gold} />
          <text
            x={left + badgeWidth / 2}
            y={y - BADGE_HEIGHT / 2 - 2}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={9}
            fontWeight={700}
            fill={BADGE_INK}
          >
            {badge}
          </text>
        </>
      )}
    </g>
  );
};

interface BandOptions {
  /** Text colour for badges drawn inside the band. */
  ink: string;
  gold?: string;
  tint?: number;
}

/**
 * Gold bands behind the Sundays and holidays of a daily chart. The chart needs
 * a band-scaled category axis on `label` and `OFF_DAY_MARGIN` above the plot.
 */
export const offDayBands = (
  points: Array<{ label: string; offDay?: string }>,
  { ink, gold = GOLD, tint = 0.18 }: BandOptions,
): React.ReactNode => points.map((point, index) => {
  if (!point.offDay) return null;
  const crowded = points.some((p, i) => i !== index && Math.abs(i - index) <= 3 && p.offDay);
  return (
    <ReferenceArea
      key={point.label}
      x1={point.label}
      x2={point.label}
      zIndex={-60}
      shape={(
        <BandShape
          badge={point.offDay === 'Sunday' ? 'SUN' : 'HOLIDAY'}
          crowded={crowded}
          gold={gold}
          ink={ink}
          tint={tint}
        />
      )}
    />
  );
});
