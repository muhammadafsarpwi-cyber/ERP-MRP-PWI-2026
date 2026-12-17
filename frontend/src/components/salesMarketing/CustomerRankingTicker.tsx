import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { theme } from 'antd';
import { TrophyOutlined } from '@ant-design/icons';
import { formatTickerQty, type DashboardSummary, type QtyByDivision } from './salesMarketingData';
import { usePaymentStatusColor } from './TopCustomersCard';

/** Height the page reserves under its content so the pinned ticker never covers it. */
export const TICKER_RESERVED_SPACE = 64;

/**
 * Left edge and width of the main content area (beside the sidebar), kept in
 * step when the sidebar collapses or the window resizes.
 */
const useContentBounds = (anchor: React.RefObject<HTMLElement | null>) => {
  const [bounds, setBounds] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const content = anchor.current?.closest('.erp-app-content') ?? anchor.current?.parentElement;
    if (!content) return undefined;
    const measure = () => {
      const { left, width } = content.getBoundingClientRect();
      if (width > 0) setBounds((b) => (b?.left === left && b.width === width ? b : { left, width }));
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(content);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [anchor]);
  return bounds;
};

const rankQty = (qty: QtyByDivision, divisionKey: DashboardSummary['divisionKey']) =>
  divisionKey === 'SPI' ? qty.SPI : divisionKey === 'CCD' ? qty.CCD : 0;

/**
 * Live customer ranking pinned to the bottom of the window across the content
 * area (this page only). Minimized dialogs are lifted above it.
 */
const CustomerRankingTicker: React.FC<{ summary: DashboardSummary }> = ({ summary }) => {
  const { token } = theme.useToken();
  const statusColor = usePaymentStatusColor();
  const anchor = useRef<HTMLDivElement>(null);
  const bounds = useContentBounds(anchor);
  const [paused, setPaused] = useState(false);

  const ranked = useMemo(
    () =>
      summary.customers
        .filter((c) => c.dispatchedValue > 0 || c.dispatchedQty.SPI > 0 || c.dispatchedQty.CCD > 0)
        // One division: rank by its selling unit (GRS / M). All Divisions: by dispatched PKR, since GRS and M never add up.
        .sort((a, b) =>
          summary.divisionKey === 'ALL'
            ? b.dispatchedValue - a.dispatchedValue
            : rankQty(b.dispatchedQty, summary.divisionKey) - rankQty(a.dispatchedQty, summary.divisionKey),
        )
        .slice(0, 20),
    [summary],
  );

  // The bar is always dark (spotlight surface), so light text and bright accents read well in every theme.
  const nameColor = token.colorTextLightSolid;
  const qtyColor = token.green5;
  const qtyBg = `${token.green6}33`;
  const goldColor = token.gold5;

  // Seconds per full loop scale with the number of entries so the speed stays even.
  const duration = Math.max(20, ranked.length * 5);
  const items = (copy: number) =>
    ranked.map((c, idx) => (
      <span
        key={`${copy}-${c.customerId}`}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginRight: 36, whiteSpace: 'nowrap' }}
      >
        <span
          style={{
            minWidth: 30,
            textAlign: 'center',
            fontWeight: 800,
            fontSize: 11,
            lineHeight: '18px',
            padding: '0 6px',
            borderRadius: 9,
            color: idx < 3 ? token.colorBgSpotlight : nameColor,
            background: idx < 3 ? goldColor : 'rgba(255, 255, 255, 0.14)',
          }}
        >
          #{idx + 1}
        </span>
        <span
          title={c.paymentStatus}
          style={{ width: 7, height: 7, borderRadius: '50%', background: statusColor(c.paymentStatus), flex: 'none' }}
        />
        <span style={{ fontWeight: 700, color: nameColor, letterSpacing: 0.2 }}>{c.name}</span>
        <span
          style={{
            fontWeight: 700,
            color: qtyColor,
            background: qtyBg,
            border: `1px solid ${token.green6}66`,
            borderRadius: 9,
            padding: '0 8px',
            lineHeight: '18px',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {formatTickerQty(c.dispatchedQty, summary.divisionKey)}
        </span>
      </span>
    ));

  return (
    <div ref={anchor} aria-hidden={ranked.length === 0}>
      {/* Lift minimized dialogs above the pinned ticker while this page is the visible tab. */}
      <style>{`@keyframes smd-ticker-scroll { from { transform: translateX(0); } to { transform: translateX(-50%); } }
@media (prefers-reduced-motion: reduce) { .smd-ticker-track { animation: none !important; } }
body:has(.smd-ticker-bar):not(:has([aria-hidden='true'] .smd-ticker-bar)) section[aria-label='Minimized dialogs'] { bottom: calc(${TICKER_RESERVED_SPACE}px + env(safe-area-inset-bottom, 0px)) !important; }
@media print { .smd-ticker-bar { display: none !important; } }`}</style>
      {ranked.length > 0 && (
        <div
          className="smd-ticker-bar"
          role="marquee"
          aria-label="Live Customer Ranking"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          style={{
            position: 'fixed',
            bottom: 0,
            left: bounds?.left ?? 0,
            width: bounds?.width ?? '100%',
            // Below the app header, modals and drawers.
            zIndex: 90,
            boxSizing: 'border-box',
            display: 'flex',
            alignItems: 'center',
            gap: token.marginSM,
            background: token.colorBgSpotlight,
            color: nameColor,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            padding: `${token.paddingXS}px ${token.paddingSM}px calc(${token.paddingXS}px + env(safe-area-inset-bottom, 0px))`,
            boxShadow: token.boxShadowSecondary,
            overflow: 'hidden',
            fontSize: token.fontSizeSM,
          }}
        >
          <span
            style={{
              flex: 'none',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontWeight: 700,
              color: token.colorTextLightSolid,
              background: token.colorPrimary,
              borderRadius: token.borderRadiusSM,
              padding: '2px 8px',
            }}
          >
            <TrophyOutlined /> Live Customer Ranking
          </span>
          <div
            style={{
              overflow: 'hidden',
              flex: 1,
              minWidth: 0,
              maskImage: 'linear-gradient(90deg, transparent, #000 24px, #000 calc(100% - 24px), transparent)',
              WebkitMaskImage: 'linear-gradient(90deg, transparent, #000 24px, #000 calc(100% - 24px), transparent)',
            }}
          >
            <div
              className="smd-ticker-track"
              style={{
                display: 'inline-flex',
                whiteSpace: 'nowrap',
                animation: `smd-ticker-scroll ${duration}s linear infinite`,
                animationPlayState: paused ? 'paused' : 'running',
                willChange: 'transform',
              }}
            >
              {items(0)}
              {items(1)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CustomerRankingTicker;
