import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { theme } from 'antd';
import { TrophyOutlined } from '@ant-design/icons';
import { DIVISION_OPTIONS, divisionsOf, unitOfDivision, type DashboardSummary } from './salesMarketingData';
import { usePaymentStatusColor } from './TopCustomersCard';

/** Height the page reserves under its content so the pinned ticker never covers it. */
export const TICKER_RESERVED_SPACE = 84;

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

const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** Rank each quantity bucket independently, including customers active in several divisions. */
function selectTickerGroups({ customers, divisionKey, dispatchedQty }: DashboardSummary) {
  const labels = new Map<string, string>(DIVISION_OPTIONS.map(({ value, label }) => [
    value, label.replace(/^DIV-\S+\s+/i, '').replace(/\s+Division$/i, ''),
  ]));
  const codes = divisionKey === 'ALL'
    ? new Set([...labels.keys(), ...Object.keys(dispatchedQty)])
    : new Set<string>([divisionKey]);
  codes.delete('ALL');
  const units = new Map<string, string>(divisionsOf('ALL').map(code => [code, unitOfDivision(code)]));

  return Array.from(codes, code => {
    const label = labels.get(code) || code;
    // Never infer a new division's unit from a neighbouring division.
    const unit = units.get(code) ?? '';
    const heading = [code === 'SPI' ? label + ' Division' : label, unit].filter(Boolean).join(' · ').toUpperCase();
    const ranked = customers
      .map(customer => ({ customer, qty: customer.dispatchedQty[code as keyof typeof customer.dispatchedQty] }))
      .filter(({ qty }) => Number.isFinite(qty) && qty > 0)
      .sort((a, b) => b.qty - a.qty || a.customer.name.localeCompare(b.customer.name)
        || a.customer.customerId.localeCompare(b.customer.customerId))
      .slice(0, 6);
    return { code, label, heading, unit, ranked };
  });
}

const CustomerRankingTicker: React.FC<{ summary: DashboardSummary }> = ({ summary }) => {
  const { token } = theme.useToken();
  const statusColor = usePaymentStatusColor();
  const anchor = useRef<HTMLDivElement>(null);
  const bounds = useContentBounds(anchor);
  const narrow = !!bounds && bounds.width < 760;
  const [selection, setSelection] = useState('ALL');
  const groups = useMemo(() => selectTickerGroups(summary), [summary]);
  const visible = groups.filter(group => group.ranked.length && (selection === 'ALL' || group.code === selection));
  const count = visible.reduce((sum, group) => sum + group.ranked.length, 0);
  const options = [{ code: 'ALL', label: 'All Divisions' }, ...groups];
  const pill: React.CSSProperties = {
    borderRadius: token.borderRadiusLG * 2,
    padding: '0 10px',
    lineHeight: '24px',
    fontWeight: 600,
    whiteSpace: 'nowrap',
  };

  const stream = visible.map(({ code, heading, unit, ranked }) => (
    <div key={code} style={{ display: 'flex', alignItems: 'center', gap: token.marginLG, paddingRight: token.paddingLG }}>
      <span style={{ ...pill, background: token.colorPrimary, color: token.colorTextLightSolid, fontWeight: 700 }}>
        {heading}
      </span>
      {ranked.map(({ customer, qty }, index) => (
        <span key={customer.customerId} style={{ display: 'inline-flex', gap: token.marginXS, alignItems: 'center' }}>
          <span style={{
            ...pill, lineHeight: '20px', fontWeight: 700,
            color: index < 3 ? token.gold8 : token.colorTextSecondary,
            background: index < 3 ? token.gold1 : token.colorFillSecondary,
          }}>
            #{index + 1}
          </span>
          <span title={customer.paymentStatus} style={{
            width: 7, height: 7, borderRadius: '50%', background: statusColor(customer.paymentStatus),
          }} />
          <span style={{ fontWeight: 600 }}>{customer.name}</span>
          <span style={{ fontWeight: 700, color: token.colorSuccessText }}>
            {quantity.format(qty)} {unit}
          </span>
        </span>
      ))}
    </div>
  ));

  return (
    <div ref={anchor}>
      <style>{`@keyframes smd-ticker-scroll { from { transform: translateX(0); } to { transform: translateX(-50%); } }
.smd-ticker-track { display: flex; width: max-content; min-width: 200%; white-space: nowrap; }
.smd-ticker-track > div { display: flex; flex: 1 0 auto; justify-content: space-around; }
.smd-ticker-track:hover { animation-play-state: paused !important; }
@media (prefers-reduced-motion: reduce) {
  .smd-ticker-track { animation: none !important; min-width: 100%; }
  .smd-ticker-track > [aria-hidden] { display: none; }
  .smd-ticker-window { overflow-x: auto !important; }
}
body:has(.smd-ticker-bar):not(:has([aria-hidden='true'] .smd-ticker-bar)) section[aria-label='Minimized dialogs'] { bottom: calc(${TICKER_RESERVED_SPACE}px + env(safe-area-inset-bottom, 0px)) !important; }
@media print { .smd-ticker-bar { display: none !important; } }`}</style>
      {groups.some(group => group.ranked.length > 0) && (
        <div className="smd-ticker-bar" role="region" aria-label="Live Customer Ranking by dispatched quantity"
          style={{
            position: 'fixed', bottom: 0, left: bounds?.left ?? 0, width: bounds?.width ?? '100%',
            zIndex: 90, boxSizing: 'border-box', display: 'flex', alignItems: 'center',
            flexWrap: narrow ? 'wrap' : 'nowrap', columnGap: token.marginSM, rowGap: token.marginXXS,
            background: token.colorBgElevated, color: token.colorText, borderTop: `1px solid ${token.colorBorderSecondary}`,
            padding: `${token.paddingXS}px ${token.paddingSM}px calc(${token.paddingXS}px + env(safe-area-inset-bottom, 0px))`,
            boxShadow: token.boxShadowSecondary, fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums',
          }}
        >
          <span title="Live Customer Ranking" style={{ display: 'inline-flex', alignItems: 'center', gap: token.marginXS, fontWeight: 700, whiteSpace: 'nowrap' }}>
            <TrophyOutlined style={{ color: token.colorPrimary }} />
            {!narrow && 'Live Customer Ranking'}
          </span>
          <div className="smd-ticker-window" style={{ overflow: 'hidden', flex: 1, minWidth: 0 }}>
            {count ? (
              <div key={selection} className="smd-ticker-track" style={{
                animation: `smd-ticker-scroll ${Math.max(20, (count + visible.length) * 5)}s linear infinite`,
              }}>
                <div>{stream}</div>
                <div aria-hidden="true">{stream}</div>
              </div>
            ) : 'No dispatches for this division'}
          </div>
          {groups.length > 1 && (
            <div role="group" aria-label="Filter ticker by division" style={{
              display: 'flex', gap: token.marginXXS, maxWidth: narrow ? '100%' : '45%',
              flexBasis: narrow ? '100%' : 'auto', overflowX: 'auto', marginLeft: 'auto',
            }}>
              {options.map(({ code, label }) => {
                const active = code === selection;
                return (
                  <button key={code} type="button" aria-pressed={active} onClick={() => setSelection(code)}
                    style={{
                      ...pill, cursor: 'pointer', fontFamily: 'inherit', fontSize: 'inherit',
                      border: `1px solid ${active ? token.colorPrimaryBorder : token.colorBorderSecondary}`,
                      color: active ? token.colorPrimaryText : token.colorTextSecondary,
                      background: active ? token.colorPrimaryBg : token.colorBgContainer,
                    }}>
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default CustomerRankingTicker;
