import React, { useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { theme } from 'antd';
import { ArrowRightOutlined } from '@ant-design/icons';
import { resolvePackConfig } from './orderCommandFilters.util';
import './SalesAnalytics.css';

/**
 * Shared visual primitives for the Sales Intelligence & Analytics page:
 * the surface palette (light/dark aware, driven by antd theme tokens) and the
 * compact executive KPI card used by every analytics tab.
 */

const isDarkColor = (color: string): boolean => {
  const c = String(color || '').trim();
  let r = 255;
  let g = 255;
  let b = 255;
  const hex = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map((x) => x + x).join('') : hex[1];
    r = parseInt(h.slice(0, 2), 16);
    g = parseInt(h.slice(2, 4), 16);
    b = parseInt(h.slice(4, 6), 16);
  } else {
    const rgb = c.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
    if (rgb) {
      r = Number(rgb[1]);
      g = Number(rgb[2]);
      b = Number(rgb[3]);
    }
  }
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
};

/** CSS custom properties consumed by SalesAnalytics.css (set once on the page root). */
export const useAnalyticsSurfaceVars = (): React.CSSProperties => {
  const { token } = theme.useToken();
  return useMemo(() => {
    const dark = isDarkColor(token.colorBgContainer);
    const vars: Record<string, string> = dark
      ? {
          '--sa-surface': token.colorBgContainer,
          '--sa-muted': 'rgba(148, 163, 184, 0.08)',
          '--sa-muted-hover': 'rgba(148, 163, 184, 0.16)',
          '--sa-baseline': token.colorBorder,
          '--sa-card-border': token.colorBorderSecondary,
          '--sa-text': token.colorText,
          '--sa-text-muted': token.colorTextSecondary,
          '--sa-text-subtle': token.colorTextTertiary,
          '--sa-shadow': '0 1px 2px rgba(0, 0, 0, 0.35)',
          '--sa-shadow-hover': '0 6px 16px rgba(0, 0, 0, 0.45)',
        }
      : {
          '--sa-surface': '#FFFFFF',
          '--sa-muted': '#F1F5F9',
          '--sa-muted-hover': '#E8EEF5',
          '--sa-baseline': '#E2E8F0',
          '--sa-card-border': '#E5E7EB',
          '--sa-text': '#0F172A',
          '--sa-text-muted': '#64748B',
          '--sa-text-subtle': '#94A3B8',
          '--sa-shadow': '0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 3px rgba(15, 23, 42, 0.06)',
          '--sa-shadow-hover': '0 6px 16px rgba(15, 23, 42, 0.10)',
        };
    vars['--sa-primary'] = '#2563EB';
    return vars as React.CSSProperties;
  }, [token.colorBgContainer, token.colorBorder, token.colorBorderSecondary, token.colorText, token.colorTextSecondary, token.colorTextTertiary]);
};

export interface ExecutiveKpiCardProps {
  label: string;
  value: React.ReactNode;
  icon: React.ReactNode;
  /** Semantic accent colour (accent bar, icon badge, action link). */
  accent: string;
  prefix?: string;
  suffix?: string;
  /** Small secondary line under the metric. */
  sub?: React.ReactNode;
  /** Optional step marker shown before the label (e.g. "1"). */
  step?: string;
  /** Call-to-action text; shown only when `onAction` is set. */
  actionText?: string;
  onAction?: () => void;
  title?: string;
}

export const ExecutiveKpiCard: React.FC<ExecutiveKpiCardProps> = ({
  label,
  value,
  icon,
  accent,
  prefix,
  suffix,
  sub,
  step,
  actionText,
  onAction,
  title,
}) => {
  const clickable = Boolean(onAction);
  return (
    <div
      className={`sa-kpi${clickable ? ' sa-kpi--clickable' : ''}`}
      style={{ '--sa-accent': accent } as React.CSSProperties}
      onClick={onAction}
      onKeyDown={(e) => {
        if (clickable && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onAction?.();
        }
      }}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      title={title}
    >
      <div className="sa-kpi-head">
        <span className="sa-kpi-label">
          {step && <span className="sa-kpi-step">{step}</span>}
          {label}
        </span>
        <span className="sa-kpi-icon" aria-hidden>
          {icon}
        </span>
      </div>
      <div className="sa-kpi-value">
        {prefix && <span className="sa-kpi-affix">{prefix}</span>}
        <span>{value}</span>
        {suffix && <span className="sa-kpi-affix">{suffix}</span>}
      </div>
      {sub && <div className="sa-kpi-sub">{sub}</div>}
      {clickable && actionText && (
        <div className="sa-kpi-action">
          {actionText}
          <ArrowRightOutlined />
        </div>
      )}
    </div>
  );
};

// ===================== PRINT MODE =====================

/**
 * True while the browser is printing (Print button or Ctrl+P). Tables use it
 * to drop pagination so every row prints, not just the visible page.
 * flushSync makes React re-render before the browser snapshots the page.
 */
export const usePrintMode = (): boolean => {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const onBefore = () => flushSync(() => setPrinting(true));
    const onAfter = () => setPrinting(false);
    window.addEventListener('beforeprint', onBefore);
    window.addEventListener('afterprint', onAfter);
    return () => {
      window.removeEventListener('beforeprint', onBefore);
      window.removeEventListener('afterprint', onAfter);
    };
  }, []);
  return printing;
};

// ===================== DIVISIONS & UNITS =====================

export interface AnalyticsDivision {
  id: string;
  divisionCode: string;
  name: string;
}

/**
 * Selling unit of a sales division: Spoke sells in gross (GRS), Control Cable
 * in metres (M), WRD in kilograms (KG). Returns null for a division that does
 * not sell finished goods (e.g. stores / maintenance divisions), which Sales
 * Analytics therefore does not list.
 */
export const sellingUnitOf = (division?: Partial<AnalyticsDivision> | null): string | null => {
  const s = `${division?.divisionCode || ''} ${division?.name || ''}`.toUpperCase();
  if (s.includes('CCD') || s.includes('CONTROL CABLE')) return 'M';
  if (s.includes('WRD') || s.includes('WIRE ROPE')) return 'KG';
  if (s.includes('SPI') || s.includes('SPD') || s.includes('SPOKE')) return 'GRS';
  return null;
};

/** Selling unit of a division already known to be a sales division. */
export const divisionUnit = (division?: Partial<AnalyticsDivision> | null): string =>
  sellingUnitOf(division) || 'GRS';

export const divisionLabel = (division: AnalyticsDivision): string =>
  division.divisionCode ? `${division.name} (${division.divisionCode})` : division.name;

export interface QtyPart {
  qty: number;
  unit: string;
}

/** Merge quantities per unit, keeping first-seen unit order. Never adds different units together. */
export const mergeQtyParts = (parts: QtyPart[]): QtyPart[] => {
  const order: string[] = [];
  const totals = new Map<string, number>();
  parts.forEach((p) => {
    const unit = p.unit || 'GRS';
    if (!totals.has(unit)) order.push(unit);
    totals.set(unit, (totals.get(unit) || 0) + (Number(p.qty) || 0));
  });
  return order.map((unit) => ({ unit, qty: totals.get(unit) || 0 }));
};

/** "881,750 M · 31,700 GRS" (zero units are dropped unless every unit is zero). */
export const formatQtyParts = (parts: QtyPart[], formatter: (n: number) => string): string => {
  const merged = mergeQtyParts(parts);
  if (merged.length === 0) return '—';
  const nonZero = merged.filter((p) => Math.round(p.qty) !== 0);
  const shown = nonZero.length > 0 ? nonZero : merged.slice(0, 1);
  return shown.map((p) => `${formatter(p.qty)} ${p.unit}`).join(' · ');
};

/** Sum a numeric field per row unit (`__unit`, else `uom`). */
export const sumByUnit = (rows: any[], field: string | ((r: any) => number), fallbackUnit = 'GRS'): QtyPart[] =>
  mergeQtyParts(
    rows.map((r) => ({
      unit: r?.__unit || r?.uom || fallbackUnit,
      qty: typeof field === 'function' ? field(r) : Number(r?.[field]) || 0,
    })),
  );

// ===================== PACKAGING UNITS =====================

/**
 * Package unit for a selling unit / division, via the shared sales rule
 * (`resolvePackConfig`): Control Cable (M) packs in Coils, Spoke (GRS) in CTN.
 */
export const packUnitFor = (unit?: string | null, divisionHint?: string | null): string =>
  resolvePackConfig(unit || null, divisionHint || null).packUnitLabel || 'CTN';

/** Long form for labels: "Coils" stays "Coils", "CTN" becomes "Cartons". */
export const packUnitWord = (packUnit: string): string => (packUnit === 'CTN' ? 'Cartons' : packUnit);

// ===================== EXPANDABLE ROWS =====================

/** Bold two-way diagonal arrow: outward (↖↘) to expand, inward (↘↖) to collapse. */
export const DiagonalArrowsSvg: React.FC<{ expanded: boolean }> = ({ expanded }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
    {expanded ? (
      <>
        {/* Inward: arrows point to the centre */}
        <path d="M3 3l7 7" />
        <path d="M10 4.5V10H4.5" />
        <path d="M21 21l-7-7" />
        <path d="M14 19.5V14h5.5" />
      </>
    ) : (
      <>
        {/* Outward: arrows point to the corners */}
        <path d="M10 10L3.5 3.5" />
        <path d="M3.5 9V3.5H9" />
        <path d="M14 14l6.5 6.5" />
        <path d="M20.5 15v5.5H15" />
      </>
    )}
  </svg>
);

const DiagonalExpandButton: React.FC<{ expanded: boolean; onClick: (e: React.MouseEvent<HTMLElement>) => void }> = ({
  expanded,
  onClick,
}) => {
  const { token } = theme.useToken();
  return (
    <button
      type="button"
      className="sa-expand-btn sa-no-print"
      aria-label={expanded ? 'Collapse row' : 'Expand row'}
      aria-expanded={expanded}
      title={expanded ? 'Collapse' : 'Expand'}
      onClick={(e) => {
        e.stopPropagation();
        onClick(e);
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 24,
        height: 24,
        minWidth: 24,
        padding: 0,
        cursor: 'pointer',
        verticalAlign: 'middle',
        borderRadius: 999,
        border: `1px solid ${expanded ? token.colorPrimary : token.colorBorder}`,
        background: expanded ? token.colorPrimary : token.colorBgContainer,
        color: expanded ? token.colorTextLightSolid : token.colorPrimary,
        boxShadow: token.boxShadowTertiary,
        transition: `all ${token.motionDurationMid}`,
        lineHeight: 0,
      }}
    >
      <DiagonalArrowsSvg expanded={expanded} />
    </button>
  );
};

/**
 * Table `expandable.expandIcon`: a diagonal expand / collapse arrow (↖↘)
 * instead of antd's plain + / − square, so expandable rows stand out.
 */
export function diagonalExpandIcon<T>(props: {
  expanded: boolean;
  expandable: boolean;
  record: T;
  onExpand: (record: T, e: React.MouseEvent<HTMLElement>) => void;
}): React.ReactNode {
  if (!props.expandable) return <span style={{ display: 'inline-block', width: 24 }} />;
  return <DiagonalExpandButton expanded={props.expanded} onClick={(e) => props.onExpand(props.record, e)} />;
}

/**
 * `expandable` for every table on the page that has no row expansion of its
 * own: if rows ever carry `children` (tree data), they still get the diagonal
 * arrow, never antd's + / − square.
 */
export const SA_TABLE_EXPANDABLE: { expandIcon: (props: any) => React.ReactNode } = {
  expandIcon: (props) => diagonalExpandIcon(props),
};

/** Uppercase section caption used above KPI rows. */
export const SectionCaption: React.FC<{ children: React.ReactNode; extra?: React.ReactNode }> = ({ children, extra }) => (
  <div className="sa-section-caption">
    <span>{children}</span>
    {extra}
  </div>
);
