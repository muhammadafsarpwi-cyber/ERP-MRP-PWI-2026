import React, { useState } from 'react';
import { theme, Tooltip } from 'antd';
import {
  ShopOutlined, CarOutlined, ToolOutlined, WarningOutlined, ShoppingCartOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { DATE_RANGE_PRESET_OPTIONS, type DateRangePreset } from './dashboardShared';
import type { DashboardSummary, ExecutiveKpis, ExecutiveUnitTotals } from '../../services/dashboardService';

interface KpiStripProps {
  kpis: ExecutiveKpis | null;
  /** Fallback for Low Stock / Open POs when the executive endpoint is unavailable. */
  summary: DashboardSummary | null;
  loading: boolean;
  dateRangePreset: DateRangePreset;
  divisionLabel?: string;
  nav: (path: string) => void;
}

type Tone = 'success' | 'warning' | 'error' | 'info';
type Kind = ExecutiveKpis['divisionKind'];

interface UnitFigure { value: number; unit: string }

interface GaugeCardDef {
  key: string;
  label: string;
  icon: React.ReactNode;
  /** Ring fill, 0–100. */
  ringPct: number;
  /** Text in the ring centre. */
  ringText: string;
  ringCaption: string;
  tone: Tone;
  primaryLabel: string;
  primary: UnitFigure[];
  primaryTone: Tone;
  secondaryLabel: string;
  secondary: UnitFigure[];
  secondaryTone: Tone;
  secondaryUnitTone?: Tone;
  pills: Array<{ text: string; tone: Tone | 'neutral'; tooltip?: string }>;
  nav: string;
  navLabel: string;
}

// ── Formatting ───────────────────────────────────────────────────────────

const fmtQty = (n: number): string => {
  const v = Number(n) || 0;
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 2 })}M`;
  if (abs >= 100_000) return `${(v / 1_000).toLocaleString('en-US', { maximumFractionDigits: 1 })}K`;
  return v.toLocaleString('en-US', { maximumFractionDigits: abs < 100 && v % 1 !== 0 ? 1 : 0 });
};

const fmtPct = (n: number): string => `${(Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;

const clampPct = (n: number) => Math.max(0, Math.min(100, Number(n) || 0));

const achievementTone = (pct: number, hasData: boolean): Tone => {
  if (!hasData) return 'info';
  if (pct >= 90) return 'success';
  if (pct >= 70) return 'warning';
  return 'error';
};

/**
 * Division-smart units: Spoke → PCS / GRS (production) and GRS / CTN
 * (dispatch); Control Cable → MTR / COIL; All Divisions → every unit present.
 * Totals arrive folded to canonical units (GRS → PCS, KM → MTR).
 */
const unitFigures = (kind: Kind, totals: ExecutiveUnitTotals, mode: 'production' | 'dispatch'): UnitFigure[] => {
  const pcs = totals.PCS ?? 0;
  const spoke: UnitFigure[] = mode === 'production'
    ? [{ value: pcs, unit: 'PCS' }, { value: pcs / 144, unit: 'GRS' }]
    : [{ value: pcs / 144, unit: 'GRS' }, { value: pcs / 1440, unit: 'CTN' }];
  const cable: UnitFigure[] = [{ value: totals.MTR ?? 0, unit: 'MTR' }, { value: totals.COIL ?? 0, unit: 'COIL' }];
  if (kind === 'SPOKE') return spoke;
  if (kind === 'CABLE') return cable;

  const out: UnitFigure[] = [];
  if (pcs) out.push(mode === 'production' ? { value: pcs, unit: 'PCS' } : { value: pcs / 144, unit: 'GRS' });
  if (totals.MTR) out.push({ value: totals.MTR, unit: 'MTR' });
  if (totals.COIL) out.push({ value: totals.COIL, unit: 'COIL' });
  Object.entries(totals)
    .filter(([u, v]) => !['PCS', 'MTR', 'COIL'].includes(u) && v)
    .forEach(([u, v]) => out.push({ value: v, unit: u }));
  return out.length ? out.slice(0, 2) : [{ value: 0, unit: mode === 'production' ? 'PCS' : 'GRS' }];
};

const productionTotals = (k: ExecutiveKpis, field: 'actual' | 'target'): ExecutiveUnitTotals =>
  Object.fromEntries(Object.entries(k.production.units).map(([u, v]) => [u, v[field]]));

// ── Card definitions ─────────────────────────────────────────────────────

const buildCards = (k: ExecutiveKpis | null, summary: DashboardSummary | null): GaugeCardDef[] => {
  const kind: Kind = k?.divisionKind ?? 'ALL';

  // 1 — Production output
  const prod = k?.production;
  const prodHasData = Boolean(prod && (prod.target > 0 || prod.actual > 0));
  const prodPct = prod?.achievementPct ?? 0;

  // 2 — Dispatch & ready stock
  const disp = k?.dispatch;
  const dispatchedSum = disp ? Object.values(disp.dispatched).reduce((s, v) => s + v, 0) : 0;
  const readySum = disp ? Object.values(disp.readyStock).reduce((s, v) => s + v, 0) : 0;
  const dispPct = disp?.fulfillmentPct ?? 0;

  // 3 — Maintenance
  const mnt = k?.maintenance;
  const mntPct = mnt?.completionPct ?? 0;

  // 4 — Low stock
  const lowItems = k?.lowStock.items ?? summary?.inventory.lowStockItems ?? 0;
  const outOfStock = k?.lowStock.outOfStock ?? 0;
  const bufferPct = k?.lowStock.bufferPercent ?? 0;

  // 5 — Purchase orders
  const openPos = k?.purchaseOrders.open ?? summary?.purchaseOrders.active ?? 0;
  const overduePos = k?.purchaseOrders.overdue ?? 0;
  const onTimePct = k?.purchaseOrders.onTimePct ?? 100;

  return [
    {
      key: 'production',
      label: 'Production Output',
      icon: <ShopOutlined />,
      ringPct: clampPct(prodPct),
      ringText: prodHasData ? fmtPct(prodPct) : '—',
      ringCaption: 'Achievement',
      tone: achievementTone(prodPct, prodHasData),
      primaryLabel: 'Actual',
      primary: k ? unitFigures(kind, productionTotals(k, 'actual'), 'production') : [],
      primaryTone: 'success',
      secondaryLabel: 'Target',
      secondary: k ? unitFigures(kind, productionTotals(k, 'target'), 'production') : [],
      secondaryTone: 'error',
      secondaryUnitTone: 'warning',
      pills: [
        { text: `${prod?.itemsProduced ?? 0} items produced`, tone: 'neutral' },
        { text: `${prod?.entries ?? 0} entries`, tone: 'neutral' },
      ],
      nav: '/production/dashboard',
      navLabel: 'Production Dashboard',
    },
    {
      key: 'dispatch',
      label: 'Dispatch & Ready Stock',
      icon: <CarOutlined />,
      ringPct: clampPct(dispPct),
      ringText: dispatchedSum + readySum > 0 ? fmtPct(dispPct) : '—',
      ringCaption: 'Fulfillment',
      tone: dispatchedSum + readySum > 0 ? achievementTone(dispPct, true) : 'info',
      primaryLabel: 'Dispatched',
      primary: disp ? unitFigures(kind, disp.dispatched, 'dispatch') : [],
      primaryTone: 'success',
      secondaryLabel: 'Ready Stock',
      secondary: disp ? unitFigures(kind, disp.readyStock, 'dispatch') : [],
      secondaryTone: 'info',
      secondaryUnitTone: 'warning',
      pills: [
        { text: `${disp?.customers ?? 0} customers`, tone: 'info', tooltip: 'Customers dispatched to in the selected period' },
        { text: `${disp?.shipments ?? 0} shipments`, tone: 'neutral' },
      ],
      nav: '/sales/dashboard',
      navLabel: 'Sales & Dispatch Dashboard',
    },
    {
      key: 'maintenance',
      label: 'Maintenance Job Cards',
      icon: <ToolOutlined />,
      ringPct: clampPct(mntPct),
      ringText: (mnt?.created ?? 0) > 0 ? fmtPct(mntPct) : '—',
      ringCaption: 'Completion',
      tone: (mnt?.created ?? 0) > 0 ? achievementTone(mntPct, true) : 'info',
      primaryLabel: 'Created',
      primary: [{ value: mnt?.created ?? 0, unit: 'cards' }],
      primaryTone: 'error',
      secondaryLabel: 'Closed',
      secondary: [{ value: mnt?.closed ?? 0, unit: 'cards' }],
      secondaryTone: 'success',
      pills: [
        {
          text: `${mnt?.open ?? 0} open`,
          tone: (mnt?.open ?? 0) > 0 ? 'warning' : 'success',
          tooltip: 'Job cards currently open across all dates',
        },
      ],
      nav: '/maintenance',
      navLabel: 'Maintenance Dashboard',
    },
    {
      key: 'lowstock',
      label: 'Low Stock Alerts',
      icon: <WarningOutlined />,
      ringPct: lowItems > 0 ? 100 : 0,
      ringText: String(lowItems),
      ringCaption: lowItems === 1 ? 'Item' : 'Items',
      tone: lowItems > 0 ? 'error' : 'success',
      primaryLabel: 'Needs Replenishment',
      primary: [{ value: lowItems, unit: lowItems === 1 ? 'item' : 'items' }],
      primaryTone: 'warning',
      secondaryLabel: 'Out of Stock',
      secondary: [{ value: outOfStock, unit: outOfStock === 1 ? 'item' : 'items' }],
      secondaryTone: outOfStock > 0 ? 'error' : 'success',
      pills: [
        lowItems > 0
          ? { text: 'Action required', tone: 'error' }
          : { text: 'All levels healthy', tone: 'success' },
        ...(bufferPct > 0
          ? [{ text: `+${fmtPct(bufferPct)} buffer`, tone: 'neutral' as const, tooltip: 'Low-stock buffer above minimum level (Settings)' }]
          : []),
      ],
      nav: '/inventory',
      navLabel: 'Store & Inventory',
    },
    {
      key: 'po',
      label: 'Open Purchase Orders',
      icon: <ShoppingCartOutlined />,
      ringPct: openPos > 0 ? clampPct(onTimePct) : 0,
      ringText: openPos > 0 ? fmtPct(onTimePct) : '—',
      ringCaption: 'On Time',
      tone: overduePos > 0 ? (onTimePct >= 70 ? 'warning' : 'error') : openPos > 0 ? 'success' : 'info',
      primaryLabel: 'Open POs',
      primary: [{ value: openPos, unit: 'orders' }],
      primaryTone: 'error',
      secondaryLabel: 'On Time',
      secondary: [{ value: Math.max(0, openPos - overduePos), unit: 'orders' }],
      secondaryTone: 'success',
      pills: overduePos > 0
        ? [{ text: `${overduePos} overdue`, tone: 'error', tooltip: 'Past expected delivery date' }]
        : [{ text: 'No overdue POs', tone: 'success' }],
      nav: '/procurement/orders',
      navLabel: 'Purchase Orders',
    },
  ];
};

// ── Circular gauge ───────────────────────────────────────────────────────

const CircularGauge: React.FC<{ pct: number; text: string; caption: string; color: string; track: string; textColor: string; captionColor: string; size?: number }> = ({
  pct, text, caption, color, track, textColor, captionColor, size = 78,
}) => {
  const stroke = 7;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clampPct(pct) / 100);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${caption} ${text}`} style={{ flexShrink: 0 }}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
        style={{ transition: 'stroke-dashoffset 600ms ease' }}
      />
      <text x="50%" y="47%" textAnchor="middle" dominantBaseline="middle" fill={textColor} style={{ fontSize: text.length > 6 ? 13 : 15, fontWeight: 700 }}>
        {text}
      </text>
      <text x="50%" y="68%" textAnchor="middle" dominantBaseline="middle" fill={captionColor} style={{ fontSize: 9, fontWeight: 600, letterSpacing: 0.4, textTransform: 'uppercase' }}>
        {caption}
      </text>
    </svg>
  );
};

// ── Strip ────────────────────────────────────────────────────────────────

const KpiStrip: React.FC<KpiStripProps> = ({ kpis, summary, loading, dateRangePreset, divisionLabel, nav }) => {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState<string | null>(null);

  const toneColor = (t: Tone | 'neutral'): string => ({
    success: token.colorSuccess,
    warning: token.colorWarning,
    error: token.colorError,
    info: token.colorPrimary,
    neutral: token.colorTextSecondary,
  }[t]);
  const toneBg = (t: Tone | 'neutral'): string => ({
    success: token.colorSuccessBg,
    warning: token.colorWarningBg,
    error: token.colorErrorBg,
    info: token.colorPrimaryBg,
    neutral: token.colorFillTertiary,
  }[t]);
  const toneBorder = (t: Tone | 'neutral'): string => ({
    success: token.colorSuccessBorder,
    warning: token.colorWarningBorder,
    error: token.colorErrorBorder,
    info: token.colorPrimaryBorder,
    neutral: token.colorBorderSecondary,
  }[t]);

  const gridStyle: React.CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
    gap: token.marginSM,
    marginBottom: token.marginMD,
  };

  if (loading && !kpis) {
    return (
      <div style={gridStyle} aria-hidden="true">
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className="erp-sk"
            style={{ height: 172, borderRadius: token.borderRadiusLG, background: token.colorFillTertiary }}
          />
        ))}
      </div>
    );
  }

  const cards = buildCards(kpis, summary);
  const periodLabel = DATE_RANGE_PRESET_OPTIONS.find((o) => o.value === dateRangePreset)?.label
    ?? (kpis?.dateFrom && kpis?.dateTo ? `${kpis.dateFrom} – ${kpis.dateTo}` : 'Selected Period');
  const scopeLabel = `${divisionLabel ?? 'All Divisions'} · ${periodLabel}`;

  const figureLine = (figs: UnitFigure[], strong: boolean, valueColor: string, secondaryUnitColor?: string) => {
    if (!figs.length) return <span style={{ color: token.colorTextQuaternary }}>—</span>;
    const [first, ...rest] = figs;
    return (
      <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
        <span
          style={{
            fontSize: strong ? token.fontSizeHeading4 : token.fontSize,
            fontWeight: 700,
            color: valueColor,
            fontVariantNumeric: 'tabular-nums',
            lineHeight: 1.2,
          }}
        >
          {fmtQty(first.value)}
          <span style={{ fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary, marginLeft: 4 }}>{first.unit}</span>
        </span>
        {rest.map((f) => (
          <span
            key={f.unit}
            style={{
              fontSize: token.fontSizeSM,
              fontWeight: 600,
              color: secondaryUnitColor ?? token.colorWarning,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            · {fmtQty(f.value)} {f.unit}
          </span>
        ))}
      </span>
    );
  };

  return (
    <div style={gridStyle} role="list" aria-label={`Executive KPIs — ${scopeLabel}`}>
      {cards.map((card) => {
        const accent = toneColor(card.tone);
        const isHover = hovered === card.key;
        return (
          <div
            key={card.key}
            role="listitem"
            tabIndex={0}
            aria-label={`${card.label}: ${card.ringCaption} ${card.ringText}. Open ${card.navLabel}.`}
            onClick={() => nav(card.nav)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                nav(card.nav);
              }
            }}
            onMouseEnter={() => setHovered(card.key)}
            onMouseLeave={() => setHovered(null)}
            onFocus={() => setHovered(card.key)}
            onBlur={() => setHovered(null)}
            style={{
              position: 'relative',
              overflow: 'hidden',
              cursor: 'pointer',
              display: 'flex',
              flexDirection: 'column',
              gap: token.marginSM,
              padding: `${token.paddingSM}px ${token.padding}px`,
              background: token.colorBgContainer,
              border: `1px solid ${isHover ? toneBorder(card.tone) : token.colorBorderSecondary}`,
              borderRadius: token.borderRadiusLG,
              boxShadow: isHover ? token.boxShadowSecondary : token.boxShadowTertiary,
              transform: isHover ? 'translateY(-2px)' : 'none',
              transition: `transform ${token.motionDurationMid} ease, box-shadow ${token.motionDurationMid} ease, border-color ${token.motionDurationMid} ease`,
              backdropFilter: 'blur(6px)',
              outline: 'none',
            }}
          >
            {/* Accent rail */}
            <span aria-hidden="true" style={{ position: 'absolute', insetInline: 0, top: 0, height: 3, background: accent }} />

            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.marginXS }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: token.marginXS, minWidth: 0 }}>
                <span
                  aria-hidden="true"
                  style={{
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    width: 26, height: 26, borderRadius: token.borderRadius,
                    background: toneBg(card.tone), color: accent, fontSize: token.fontSize,
                  }}
                >
                  {card.icon}
                </span>
                <span
                  style={{
                    fontSize: token.fontSizeSM, fontWeight: 700, letterSpacing: 0.6,
                    textTransform: 'uppercase', color: token.colorTextSecondary,
                    whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                  }}
                >
                  {card.label}
                </span>
              </span>
              <Tooltip title={`Open ${card.navLabel}`}>
                <RightOutlined style={{ fontSize: 11, color: isHover ? accent : token.colorTextQuaternary }} />
              </Tooltip>
            </div>

            {/* Gauge + figures */}
            <div style={{ display: 'flex', alignItems: 'center', gap: token.marginSM }}>
              <CircularGauge
                pct={card.ringPct}
                text={card.ringText}
                caption={card.ringCaption}
                color={accent}
                track={token.colorFillSecondary}
                textColor={token.colorTextHeading}
                captionColor={token.colorTextTertiary}
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                <div>
                  <div style={{ fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary, lineHeight: 1.3 }}>{card.primaryLabel}</div>
                  {figureLine(
                    card.primary,
                    true,
                    toneColor(card.primaryTone),
                    card.secondaryUnitTone ? toneColor(card.secondaryUnitTone) : undefined,
                  )}
                </div>
                <div>
                  <div style={{ fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary, lineHeight: 1.3 }}>{card.secondaryLabel}</div>
                  {figureLine(
                    card.secondary,
                    false,
                    toneColor(card.secondaryTone),
                    card.secondaryUnitTone ? toneColor(card.secondaryUnitTone) : undefined,
                  )}
                </div>
              </div>
            </div>

            {/* Status pills */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginXXS + 2, marginTop: 'auto' }}>
              {card.pills.map((p) => {
                const pill = (
                  <span
                    key={p.text}
                    style={{
                      display: 'inline-flex', alignItems: 'center',
                      padding: `1px ${token.paddingXS}px`,
                      borderRadius: 999,
                      fontSize: token.fontSizeSM - 1,
                      fontWeight: 600,
                      color: toneColor(p.tone),
                      background: toneBg(p.tone),
                      border: `1px solid ${toneBorder(p.tone)}`,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {p.text}
                  </span>
                );
                return p.tooltip ? <Tooltip key={p.text} title={p.tooltip}>{pill}</Tooltip> : pill;
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
};

export default KpiStrip;
