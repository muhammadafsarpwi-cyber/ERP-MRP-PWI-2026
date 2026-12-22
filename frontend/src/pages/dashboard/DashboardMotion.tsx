import React, { useLayoutEffect, useRef, useState } from 'react';
import { useDashboardVars } from '../../components/dashboard/dashboardHomeUi';
import KpiStrip from '../../components/dashboard/KpiStrip';
import type { ExecutiveKpis, ExecutiveUnitTotals } from '../../services/dashboardService';

const COUNT_UP_MS = 700;
/** Long enough for the slowest chart entrance, including late department data. */
const CHART_ENTRANCE_MS = 1200;

const canAnimate = (): boolean =>
  typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && typeof window.requestAnimationFrame === 'function'
  && !window.matchMedia('(prefers-reduced-motion: reduce)')?.matches;

/**
 * One in-between value. A non-zero figure never passes through 0 on the way:
 * KpiStrip reads 0 as "no data" / "all healthy" and would flash the wrong
 * status. A target of 0 is shown immediately for the same reason.
 */
const tween = (to: number, from: number | undefined, t: number): number => {
  const target = Number(to) || 0;
  if (t >= 1 || target === 0) return to;
  const value = (Number(from) || 0) + (target - (Number(from) || 0)) * t;
  if (!Number.isInteger(target)) return value === 0 ? target : value;
  return Math.round(value) || Math.sign(target);
};

const tweenTotals = (
  to: ExecutiveUnitTotals,
  from: ExecutiveUnitTotals | undefined,
  t: number,
): ExecutiveUnitTotals =>
  Object.fromEntries(Object.entries(to).map(([unit, value]) => [unit, tween(value, from?.[unit], t)]));

/**
 * Interpolates the headline quantities only. Percentages (which pick the card's
 * red/amber/green tone), overdue counts and pill figures stay at their true
 * value throughout, so no card ever shows a misleading status mid-count.
 */
const tweenKpis = (to: ExecutiveKpis, from: ExecutiveKpis | null, t: number): ExecutiveKpis => ({
  ...to,
  production: {
    ...to.production,
    units: Object.fromEntries(
      Object.entries(to.production.units).map(([unit, v]) => {
        const prev = from?.production.units[unit];
        return [unit, { ...v, actual: tween(v.actual, prev?.actual, t), target: tween(v.target, prev?.target, t) }];
      }),
    ),
  },
  dispatch: {
    ...to.dispatch,
    dispatched: tweenTotals(to.dispatch.dispatched, from?.dispatch.dispatched, t),
    readyStock: tweenTotals(to.dispatch.readyStock, from?.dispatch.readyStock, t),
  },
  maintenance: {
    ...to.maintenance,
    created: tween(to.maintenance.created, from?.maintenance.created, t),
    closed: tween(to.maintenance.closed, from?.maintenance.closed, t),
  },
  lowStock: {
    ...to.lowStock,
    items: tween(to.lowStock.items, from?.lowStock.items, t),
    outOfStock: tween(to.lowStock.outOfStock, from?.lowStock.outOfStock, t),
  },
  purchaseOrders: {
    ...to.purchaseOrders,
    open: tween(to.purchaseOrders.open, from?.purchaseOrders.open, t),
  },
});

/**
 * KpiStrip with count-up numbers: from zero on first load, from the previous
 * figures on refresh / filter change. The frame state lives here, so only the
 * strip re-renders while counting — never the whole dashboard.
 */
export const AnimatedKpiStrip: React.FC<React.ComponentProps<typeof KpiStrip>> = ({ kpis, ...rest }) => {
  const [shown, setShown] = useState<ExecutiveKpis | null>(null);
  const [entering, setEntering] = useState(true);
  const shownRef = useRef<ExecutiveKpis | null>(null);

  useLayoutEffect(() => {
    const show = (next: ExecutiveKpis | null) => {
      shownRef.current = next;
      setShown(next);
    };
    if (!kpis || !canAnimate()) {
      show(kpis);
      return undefined;
    }

    const from = shownRef.current;
    let start: number | null = null;
    let frame = 0;
    const step = (now: number) => {
      if (start === null) start = now;
      const progress = Math.min(1, (now - start) / COUNT_UP_MS);
      if (progress >= 1) {
        show(kpis);
        setEntering(false);
        return;
      }
      show(tweenKpis(kpis, from, 1 - (1 - progress) ** 3));
      frame = window.requestAnimationFrame(step);
    };
    // Paint the first frame synchronously so the final value never flashes.
    show(tweenKpis(kpis, from, 0));
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [kpis]);

  return (
    <div className={`erp-kpi-motion${entering ? ' erp-kpi-motion--enter' : ''}`}>
      <KpiStrip {...rest} kpis={kpis ? shown ?? kpis : null} />
    </div>
  );
};

/**
 * Dashboard root. Adds `erp-dashboard--charts-enter` for a moment whenever a
 * load completes; dashboard.css hangs the chart entrances off that class. The
 * gate matters because CSS animations restart when a keep-alive tab returns
 * from `display: none` — without it every tab switch would replay the charts.
 */
export const DashboardMotion: React.FC<{ loading: boolean; children: React.ReactNode }> = ({ loading, children }) => {
  const [entering, setEntering] = useState(false);
  const vars = useDashboardVars();

  useLayoutEffect(() => {
    if (loading) {
      setEntering(false);
      return undefined;
    }
    setEntering(true);
    const timer = window.setTimeout(() => setEntering(false), CHART_ENTRANCE_MS);
    return () => window.clearTimeout(timer);
  }, [loading]);

  return (
    <div className={`erp-dashboard erp-dash-home${entering ? ' erp-dashboard--charts-enter' : ''}`} style={vars}>
      {children}
    </div>
  );
};
