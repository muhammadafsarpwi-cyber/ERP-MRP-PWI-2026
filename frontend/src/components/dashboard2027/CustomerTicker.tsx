import React, { useEffect, useRef, useState } from 'react';
import { Button, theme } from 'antd';
import { CaretRightOutlined, PauseOutlined } from '@ant-design/icons';
import { accentInk } from '../../theme/colorUtils';
import { formatShare } from './dashboard2027Data';
import type { CustomerShare } from './dashboard2027Data';

/** One half of the loop holds at least this many entries, so it always fills the bar. */
const MIN_ENTRIES = 12;
const SECONDS_PER_ENTRY = 5;
const EASE_MS = 350;

const monogram = (name: string): string => {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? words[0]?.[1] ?? '')).toUpperCase() || 'C';
};

interface CustomerTickerProps {
  ranking: CustomerShare[];
  /** Applied division and dates, named for screen readers. */
  scopeLabel: string;
  /** Identifies the applied filters: new figures restart the loop. */
  scopeKey: string;
}

/** Scrolling ranking of every customer supplied in the applied division and period. */
const CustomerTicker: React.FC<CustomerTickerProps> = ({ ranking, scopeLabel, scopeKey }) => {
  const { token } = theme.useToken();
  const trackRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [paused, setPaused] = useState(false);
  const stopped = hovered || paused;

  // Slows down and speeds up over a moment instead of stopping dead.
  useEffect(() => {
    const animation = trackRef.current?.getAnimations?.()[0];
    if (!animation) return undefined;
    const from = animation.playbackRate;
    const to = stopped ? 0 : 1;
    if (from === to) return undefined;
    const started = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - started) / EASE_MS));
      animation.playbackRate = from + (to - from) * progress;
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [stopped, scopeKey]);

  if (ranking.length === 0) return null;

  const copies = Math.ceil(MIN_ENTRIES / ranking.length);
  const entries = ranking.map((customer, index) => (
    <li key={customer.id} className="d27-ticker__entry">
      <span
        aria-hidden="true"
        className="d27-ticker__badge"
        style={index === 0
          ? { background: token.colorPrimary, color: accentInk(token.colorPrimary) }
          : { background: token.colorFillSecondary, color: token.colorText }}
      >
        {monogram(customer.name)}
      </span>
      {/* Goods in another unit cannot be ranked against the rest. */}
      {customer.value > 0 && (
        <span style={{ color: token.colorTextSecondary, fontWeight: 600 }}>{`#${index + 1}`}</span>
      )}
      <span style={{ color: token.colorText, fontWeight: 600 }}>{customer.name}</span>
      <span style={{ color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
        {`— ${customer.text}${customer.share === null ? '' : ` (${formatShare(customer.share)})`}`}
      </span>
      <span aria-hidden="true" style={{ color: token.colorTextTertiary, marginLeft: 14 }}>•</span>
    </li>
  ));

  return (
    <div
      role="region"
      className="d27-ticker-bar"
      aria-label={`Customer ranking, ${scopeLabel}`}
      style={{
        background: token.colorBgElevated,
        borderTop: `1px solid ${token.colorBorderSecondary}`,
        boxShadow: token.boxShadowSecondary,
      }}
    >
      <Button
        type="text"
        size="small"
        className="d27-ticker__toggle"
        icon={paused ? <CaretRightOutlined /> : <PauseOutlined />}
        aria-label={paused ? 'Resume customer ranking' : 'Pause customer ranking'}
        onClick={() => setPaused((p) => !p)}
      />
      <div className="d27-ticker" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        <div
          key={scopeKey}
          ref={trackRef}
          className="d27-ticker__track"
          style={{ animationDuration: `${ranking.length * copies * SECONDS_PER_ENTRY}s` }}
        >
          <ol>{entries}</ol>
          {/* Repeats that make the loop seamless: hidden from screen readers and when motion is off. */}
          {Array.from({ length: copies * 2 - 1 }, (_, i) => <ol key={i} aria-hidden="true">{entries}</ol>)}
        </div>
      </div>
    </div>
  );
};

export default CustomerTicker;
