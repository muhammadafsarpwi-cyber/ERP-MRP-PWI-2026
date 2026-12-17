import React, { useEffect, useMemo, useState } from 'react';
import { theme } from 'antd';
import { TrophyOutlined } from '@ant-design/icons';
import { formatTickerQty, type DashboardSummary, type QtyByDivision } from './salesMarketingData';
import { usePaymentStatusColor } from './TopCustomersCard';

const DOCK_SELECTOR = 'section[aria-label="Minimized dialogs"]';

/**
 * Height taken by the minimized-dialogs dock (bottom-right of the window), so
 * the ticker can sit above it instead of hiding behind it.
 */
const useMinimizedDockHeight = (): number => {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const measure = () => {
      const dock = document.querySelector(DOCK_SELECTOR) as HTMLElement | null;
      setHeight(dock ? Math.ceil(dock.getBoundingClientRect().height) : 0);
    };
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(document.body, { childList: true, subtree: false });
    const dock = document.querySelector(DOCK_SELECTOR);
    if (dock) observer.observe(dock, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return height;
};

const rankQty = (qty: QtyByDivision, divisionKey: DashboardSummary['divisionKey']) =>
  divisionKey === 'SPI' ? qty.SPI : divisionKey === 'CCD' ? qty.CCD : 0;

/** Bottom-pinned, smooth-scrolling live ranking of customers by dispatched volume (this page only). */
const CustomerRankingTicker: React.FC<{ summary: DashboardSummary }> = ({ summary }) => {
  const { token } = theme.useToken();
  const statusColor = usePaymentStatusColor();
  const dockHeight = useMinimizedDockHeight();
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

  if (ranked.length === 0) return null;

  // Seconds per full loop scale with the number of entries so the speed stays even.
  const duration = Math.max(20, ranked.length * 5);
  const items = (copy: number) =>
    ranked.map((c, idx) => (
      <span
        key={`${copy}-${c.customerId}`}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginRight: token.marginXL, whiteSpace: 'nowrap' }}
      >
        <span style={{ color: idx < 3 ? token.gold : token.colorTextLightSolid, fontWeight: 800 }}>#{idx + 1}</span>
        <span style={{ width: 7, height: 7, borderRadius: '50%', background: statusColor(c.paymentStatus) }} />
        <span style={{ fontWeight: 600 }}>{c.name}</span>
        <span style={{ opacity: 0.75, fontVariantNumeric: 'tabular-nums' }}>{formatTickerQty(c.dispatchedQty, summary.divisionKey)}</span>
      </span>
    ));

  return (
    <div
      role="marquee"
      aria-label="Live Customer Ranking"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      style={{
        position: 'sticky',
        bottom: dockHeight > 0 ? dockHeight + token.marginMD * 2 : 0,
        zIndex: 5,
        marginTop: token.marginLG,
        display: 'flex',
        alignItems: 'center',
        gap: token.marginSM,
        background: token.colorBgSpotlight,
        color: token.colorTextLightSolid,
        borderRadius: token.borderRadiusLG,
        padding: `${token.paddingXS}px ${token.paddingSM}px`,
        boxShadow: token.boxShadowSecondary,
        overflow: 'hidden',
        fontSize: token.fontSizeSM,
      }}
    >
      <style>{`@keyframes smd-ticker-scroll { from { transform: translateX(0); } to { transform: translateX(-50%); } }
@media (prefers-reduced-motion: reduce) { .smd-ticker-track { animation: none !important; } }`}</style>
      <span
        style={{
          flex: 'none',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          fontWeight: 700,
          background: token.colorPrimary,
          borderRadius: token.borderRadiusSM,
          padding: '2px 8px',
        }}
      >
        <TrophyOutlined /> Live Customer Ranking
      </span>
      <div style={{ overflow: 'hidden', flex: 1, maskImage: 'linear-gradient(90deg, transparent, #000 4%, #000 96%, transparent)' }}>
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
  );
};

export default CustomerRankingTicker;
