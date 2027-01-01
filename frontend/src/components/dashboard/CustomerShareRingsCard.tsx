import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, theme } from 'antd';
import usePermission from '../../hooks/usePermission';
import apiService from '../../services/api';
import type { DashboardFilters } from '../../services/dashboardService';
import { normalizeQty } from '../../utils/quantityUnits';
import { dashboardPeriod, fmtFigure } from './dashboardHomeUi';
import { EmptyState, SectionCard, SkeletonChart } from './dashboardShared';

interface Delivery {
  id: string;
  deliveryDate: string;
  status: string;
  stockPostingPending?: boolean;
  customerId: string;
  customer?: { companyName?: string; customerCode?: string };
  lines: { quantity: number | string; uom?: { code?: string }; uomCode?: string }[];
}

interface CustomerVolume { id: string; name: string; volume: number }
interface UnitGroup { unit: string; total: number; customers: CustomerVolume[] }
const dispatched = new Set(['CONFIRMED', 'SHIPPED', 'DISPATCHED', 'DELIVERED']);

// The dashboard ranking only returns three customers. Read posted deliveries in
// descending date order and stop as soon as the selected period is exhausted.
async function loadShares({ dateFrom, dateTo, divisionId }: DashboardFilters, signal: AbortSignal): Promise<UnitGroup[]> {
  const byUnit = new Map<string, Map<string, CustomerVolume>>();
  const seen = new Set<string>();
  const limit = 200;
  for (let page = 1; ; page++) {
    const result = await apiService.get<{ success: boolean; data: Delivery[]; total: number }>(
      '/sales/deliveries', { divisionId, page, limit, sortField: 'deliveryDate', sortOrder: 'DESC' }, { signal },
    );
    if (!result.success || !Array.isArray(result.data)) throw new Error('Unable to load deliveries');
    for (const delivery of result.data) {
      const date = delivery.deliveryDate?.slice(0, 10);
      if (!date || (dateFrom && date < dateFrom) || (dateTo && date > dateTo) || seen.has(delivery.id)) continue;
      seen.add(delivery.id);
      if (delivery.stockPostingPending || !dispatched.has(delivery.status.trim().toUpperCase())) continue;
      const name = delivery.customer?.companyName?.trim() || delivery.customer?.customerCode || 'Unknown customer';
      if (/safety stock/i.test(name)) continue;
      const id = delivery.customerId || name;
      for (const line of delivery.lines) {
        const { unit, quantity } = normalizeQty(line.quantity, line.uom?.code || line.uomCode);
        if (!(quantity > 0)) continue;
        const customers = byUnit.get(unit) ?? new Map<string, CustomerVolume>();
        const customer = customers.get(id) ?? { id, name, volume: 0 };
        customer.volume += quantity;
        customers.set(id, customer);
        byUnit.set(unit, customers);
      }
    }
    const last = result.data[result.data.length - 1];
    if (!last || page * limit >= result.total || (dateFrom && last.deliveryDate < dateFrom)) break;
  }
  // A customer's share always uses the entire dispatch volume of that unit.
  return Array.from(byUnit, ([unit, values]) => {
    const customers = Array.from(values.values()).sort((a, b) => b.volume - a.volume || a.name.localeCompare(b.name));
    return { unit, customers, total: customers.reduce((sum, c) => sum + c.volume, 0) };
  });
}

interface Props {
  filters: DashboardFilters;
  period?: string;
  loading: boolean;
}

function ShareRing({ share, color }: { share: number; color: string }) {
  const { token } = theme.useToken();
  const arc = useRef<SVGCircleElement>(null);
  const label = useRef<HTMLElement>(null);
  const finalText = share < 0.1 ? '<0.1%' : `${share.toFixed(1)}%`;

  useLayoutEffect(() => {
    const circle = arc.current;
    const text = label.current;
    if (!token.motion || !circle?.animate || !text
      || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    const animation = circle.animate([
      { strokeDasharray: '0 100', opacity: 0 },
      { opacity: 1, offset: 0.01 },
      { strokeDasharray: `${share} 100`, opacity: 1 },
    ], { duration: 1800, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'backwards' });

    // Read the arc's eased timing, avoiding a second clock or dashboard re-renders.
    text.textContent = '0.0%';
    let frame = 0;
    const tick = () => {
      const progress = animation.effect?.getComputedTiming().progress;
      if (progress == null || animation.playState === 'finished') {
        text.textContent = finalText;
        return;
      }
      const value = `${(share * progress).toFixed(1)}%`;
      if (text.textContent !== value) text.textContent = value;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      animation.cancel();
      text.textContent = finalText;
    };
  }, [share, finalText, token.motion]);

  return (
    <div className="customer-share-ring" style={{ position: 'relative', display: 'grid', placeItems: 'center',
      width: 'min(100%, 98px)', aspectRatio: '1', margin: '0 auto', marginBottom: token.marginXS }}>
      <svg aria-hidden="true" viewBox="0 0 100 100" width="100%" height="100%"
        style={{ position: 'absolute', inset: 0 }} fill="none" strokeWidth={9}>
        <circle cx={50} cy={50} r={44} stroke={`color-mix(in srgb, ${color} 13%, transparent)`} />
        <circle ref={arc} cx={50} cy={50} r={44} stroke={color} pathLength={100}
          transform="rotate(-90 50 50)" strokeDasharray={`${share} 100`} strokeLinecap="round" />
      </svg>
      <strong ref={label} aria-label={finalText}
        style={{ fontSize: token.fontSizeLG, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
        {finalText}
      </strong>
    </div>
  );
}

export default function CustomerShareRingsCard({ filters, period, loading }: Props) {
  const { token } = theme.useToken();
  const { canInDivision, isLoaded, isAdmin } = usePermission();
  const { divisionId, dateFrom, dateTo } = filters;
  const allowed = isAdmin || canInDivision('sales.deliveries.view', divisionId);
  const [groups, setGroups] = useState<UnitGroup[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (loading || !isLoaded || !allowed) return;
    const controller = new AbortController();
    setFailed(false);
    setGroups(undefined);
    loadShares({ divisionId, dateFrom, dateTo }, controller.signal)
      .then(next => { if (!controller.signal.aborted) setGroups(next); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [divisionId, dateFrom, dateTo, loading, isLoaded, allowed, retry]);

  const colors = [
    `color-mix(in srgb, ${token.geekblue6} 80%, ${token.blue6})`,
    `color-mix(in srgb, ${token.green6} 60%, ${token.cyan6})`,
    `color-mix(in srgb, ${token.purple6} 60%, ${token.magenta5})`,
    `color-mix(in srgb, ${token.blue5} 55%, ${token.cyan5})`,
    `color-mix(in srgb, ${token.gold5} 60%, ${token.orange6})`,
  ];

  return (
    <SectionCard title={`Customer Share ${period || 'for Selected Period'}`}
      subtitle={['Dispatch volume', dashboardPeriod(dateFrom, dateTo)].filter(Boolean).join(' · ')}>
      {loading || !isLoaded ? <SkeletonChart height={320} /> : !allowed ? (
        <EmptyState title="Delivery access required" />
      ) : failed ? (
        <Button type="link" onClick={() => setRetry(n => n + 1)}>Retry loading customer shares</Button>
      ) : !groups ? <SkeletonChart height={320} /> : !groups.length ? (
        <EmptyState title="No customer dispatches in this period" />
      ) : (
        <div role="region" aria-label="Customer shares by dispatch volume" tabIndex={0}
          style={{ maxHeight: 404, overflowY: 'auto', fontVariantNumeric: 'tabular-nums' }}>
          <style>{`
            .customer-share-items > li:is(:hover, :focus-visible) .customer-share-ring {
              filter: drop-shadow(0 0 5px color-mix(in srgb, var(--ring-color) 36%, transparent));
            }
            .customer-share-items:has(> li:is(:hover, :focus-visible)) > li:not(:hover, :focus-visible) {
              opacity: 0.65;
            }
          `}</style>
          {token.motion && <style>{`
            @media (prefers-reduced-motion: no-preference) {
              .customer-share-items > li { transition: opacity 220ms ease-out; }
              .customer-share-ring { transition: transform 260ms ease-out, filter 220ms ease-out; }
              .customer-share-items > li:is(:hover, :focus-visible) .customer-share-ring {
                transform: scale(1.04);
              }
            }
          `}</style>}
          {groups.map(({ unit, customers, total }) => (
            <section key={unit} style={{ paddingBottom: token.paddingSM }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap',
                gap: token.marginXS, color: token.colorTextSecondary, marginBottom: token.marginMD }}>
                <span>{customers.length} {customers.length === 1 ? 'customer' : 'customers'}</span>
                <strong style={{ color: token.colorText }}>{fmtFigure(total, 2)} {unit}</strong>
              </div>
              <ul className="customer-share-items" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(112px, 100%), 1fr))',
                gap: `${token.marginLG}px ${token.marginSM}px`, listStyle: 'none', margin: 0, padding: 0 }}>
                {customers.map(({ id, name, volume }, index) => {
                  const share = volume / total * 100;
                  const color = colors[index % colors.length];
                  return (
                    <li key={id} tabIndex={0} style={{
                      '--ring-color': color, textAlign: 'center', minWidth: 0, color: token.colorText,
                    } as React.CSSProperties}>
                      <ShareRing share={share} color={color} />
                      <div style={{ fontWeight: 600, overflowWrap: 'anywhere', lineHeight: token.lineHeightSM }}>{name}</div>
                      <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, marginTop: token.marginXXS }}>
                        {fmtFigure(volume, 2)} {unit}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </SectionCard>
  );
}
