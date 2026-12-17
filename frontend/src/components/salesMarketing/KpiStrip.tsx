import React from 'react';
import { Col, Row, Tooltip, theme } from 'antd';
import { Area, AreaChart, ResponsiveContainer } from 'recharts';
import { ArrowDownOutlined, ArrowUpOutlined } from '@ant-design/icons';
import {
  formatDivisionQty,
  formatInt,
  formatPct,
  formatPkr,
  type DashboardSummary,
  type DayPoint,
} from './salesMarketingData';

// ===================== SHARED CARD SHELL =====================

type CardTone = 'hero' | 'spotlight' | 'crisp';

const KpiShell: React.FC<{ tone: CardTone; title: string; children: React.ReactNode }> = ({ tone, title, children }) => {
  const { token } = theme.useToken();
  const tones: Record<CardTone, React.CSSProperties> = {
    hero: {
      background: `linear-gradient(135deg, ${token.colorPrimary} 0%, ${token.colorPrimaryActive} 100%)`,
      color: token.colorTextLightSolid,
      border: 'none',
    },
    spotlight: {
      background: token.colorBgSpotlight,
      color: token.colorTextLightSolid,
      border: 'none',
    },
    crisp: {
      background: token.colorBgContainer,
      color: token.colorText,
      border: `1px solid ${token.colorBorderSecondary}`,
    },
  };
  return (
    <div
      style={{
        ...tones[tone],
        height: '100%',
        minHeight: 178,
        borderRadius: token.borderRadiusLG,
        padding: token.paddingMD,
        boxShadow: tone === 'crisp' ? token.boxShadowTertiary : token.boxShadowSecondary,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        overflow: 'hidden',
      }}
    >
      <div style={{ fontSize: token.fontSizeSM, fontWeight: 600, letterSpacing: 0.4, textTransform: 'uppercase', opacity: 0.85 }}>
        {title}
      </div>
      {children}
    </div>
  );
};

const BigNumber: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { token } = theme.useToken();
  return (
    <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>
      {children}
    </div>
  );
};

// ===================== SPARKLINE =====================

const Sparkline: React.FC<{ data: DayPoint[]; color: string }> = ({ data, color }) => (
  <div style={{ height: 44, marginTop: 'auto' }}>
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="smd-spark" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.45} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <Area type="monotone" dataKey="dispatched" stroke={color} strokeWidth={2} fill="url(#smd-spark)" isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  </div>
);

// ===================== VERTICAL TICK-BAR STRIP =====================

const TickBarStrip: React.FC<{ days: DayPoint[]; field: 'fulfillmentPct' | 'collectionPct'; color: string }> = ({ days, field, color }) => {
  const { token } = theme.useToken();
  const gold = token.gold;
  // Very long ranges are thinned to roughly 62 ticks so each stays readable.
  const step = Math.max(1, Math.ceil(days.length / 62));
  const shown = days.filter((_, i) => i % step === 0);
  return (
    <div style={{ marginTop: 'auto' }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 40 }}>
        {shown.map((d) => {
          const value = d[field];
          const off = step === 1 ? d.offDay : null;
          const height = off ? 100 : value === null ? 8 : Math.max(6, value);
          const bg = off ? gold : value === null ? token.colorFillSecondary : color;
          return (
            <Tooltip
              key={d.date}
              title={`${d.label}${off ? ` · ${off === 'SUN' ? 'SUN' : `HOLIDAY: ${d.offDayName}`}` : ''} · ${formatPct(value)}`}
            >
              <div
                style={{
                  flex: 1,
                  minWidth: 2,
                  height: `${height}%`,
                  background: bg,
                  opacity: off ? 0.9 : value === null ? 1 : 0.35 + (value / 100) * 0.65,
                  borderRadius: 2,
                }}
              />
            </Tooltip>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: token.marginSM, marginTop: 4, fontSize: 10, color: token.colorTextTertiary }}>
        <span>
          <span style={{ display: 'inline-block', width: 8, height: 8, background: gold, borderRadius: 2, marginRight: 4 }} />
          SUN / HOLIDAY
        </span>
        <span>Daily running %</span>
      </div>
    </div>
  );
};

// ===================== STRIP =====================

const KpiStrip: React.FC<{ summary: DashboardSummary }> = ({ summary }) => {
  const { token } = theme.useToken();
  const growth = summary.orderGrowthPct;
  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} sm={12} xl={6}>
        <KpiShell tone="hero" title="Total Order Demand">
          <BigNumber>{formatPkr(summary.orderValue)}</BigNumber>
          <div style={{ fontSize: token.fontSize, fontWeight: 600 }}>{formatDivisionQty(summary.orderQty, summary.divisionKey)}</div>
          <div style={{ marginTop: 'auto', fontSize: token.fontSizeSM, opacity: 0.9 }}>
            {formatInt(summary.orderCount)} orders ·{' '}
            {growth === null ? (
              'no previous period orders'
            ) : (
              <span>
                {growth >= 0 ? <ArrowUpOutlined /> : <ArrowDownOutlined />} {formatPct(Math.abs(growth))} vs previous period
              </span>
            )}
          </div>
        </KpiShell>
      </Col>
      <Col xs={24} sm={12} xl={6}>
        <KpiShell tone="spotlight" title="Verified Dispatched">
          <BigNumber>{formatPkr(summary.dispatchedValue)}</BigNumber>
          <div style={{ fontSize: token.fontSize, fontWeight: 600, opacity: 0.9 }}>
            {formatDivisionQty(summary.dispatchedQty, summary.divisionKey)}
          </div>
          <div style={{ fontSize: token.fontSizeSM, opacity: 0.7 }}>{formatInt(summary.deliveryCount)} posted delivery notes</div>
          <Sparkline data={summary.days} color={token.colorPrimaryBorder} />
        </KpiShell>
      </Col>
      <Col xs={24} sm={12} xl={6}>
        <KpiShell tone="crisp" title="Order Fulfillment Rate %">
          <BigNumber>
            <span style={{ color: token.colorPrimary }}>{formatPct(summary.fulfillmentPct)}</span>
          </BigNumber>
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
            {formatPkr(summary.dispatchedValue, true)} dispatched of {formatPkr(summary.orderValue, true)} ordered
          </div>
          <TickBarStrip days={summary.days} field="fulfillmentPct" color={token.colorPrimary} />
        </KpiShell>
      </Col>
      <Col xs={24} sm={12} xl={6}>
        <KpiShell tone="crisp" title="Payment Collection %">
          <BigNumber>
            <span style={{ color: token.colorSuccess }}>{formatPct(summary.collectionPct)}</span>
          </BigNumber>
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
            Paid {formatPkr(summary.paidValue, true)} vs Invoiced {formatPkr(summary.invoicedValue, true)}
          </div>
          <div
            style={{
              fontSize: token.fontSizeSM,
              fontWeight: 600,
              color: summary.overdueBalance > 0 ? token.colorErrorText : token.colorSuccessText,
              background: summary.overdueBalance > 0 ? token.colorErrorBg : token.colorSuccessBg,
              borderRadius: token.borderRadiusSM,
              padding: '2px 8px',
              alignSelf: 'flex-start',
            }}
          >
            {summary.overdueBalance > 0
              ? `Overdue: ${formatPkr(summary.overdueBalance)} (${summary.overdueCount} invoices)`
              : 'No overdue balance'}
          </div>
          <TickBarStrip days={summary.days} field="collectionPct" color={token.colorSuccess} />
        </KpiShell>
      </Col>
    </Row>
  );
};

export default KpiStrip;
