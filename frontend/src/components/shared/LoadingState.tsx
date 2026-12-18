import React from 'react';
import { theme } from 'antd';
import './largeLoadingBuffer.css';
import '../../styles/largeLoadingBuffer.css';
import { IndustrialLoader, LiveQueryBadge } from './IndustrialLoader';

export interface LoadingStateProps {
  tip?: string;
  title?: string;
  subtitle?: string;
  badgeText?: string;
  minHeight?: number | string;
  size?: 'small' | 'default' | 'large';
  overlay?: boolean;
  style?: React.CSSProperties;
  className?: string;
}

/** Matches the Sales & Marketing dashboard card. Spin supplies its tip as a sibling. */
const ExecutiveLoaderCard = ({
  title = 'Loading Records...',
  subtitle = 'Fetching live ERP records from database...',
  badgeText = 'LIVE DATABASE QUERY',
  size = 'large',
}: LoadingStateProps) => {
  const { token } = theme.useToken();
  const compact = size === 'small';
  return (
    <div
      className="erp-executive-loader"
      style={{
        width: '100%',
        maxWidth: 460,
        boxSizing: 'border-box',
        justifyItems: 'center',
        rowGap: token.marginSM,
        textAlign: 'center',
        lineHeight: token.lineHeight,
        whiteSpace: 'normal',
        overflowWrap: 'anywhere',
        padding: compact ? token.paddingSM : `${token.paddingXL}px ${token.paddingLG}px`,
        background: token.colorBgElevated,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG * 1.5,
        boxShadow: token.boxShadowSecondary,
      }}
    >
      <IndustrialLoader size={compact ? 56 : 128} />
      <div className="erp-executive-heading" style={{
        fontSize: compact ? token.fontSize : token.fontSizeHeading4,
        fontWeight: 700, color: token.colorText, marginTop: token.marginXS,
      }}>{title}</div>
      {subtitle && <div style={{ gridRow: 3, fontSize: token.fontSize, fontWeight: 400, color: token.colorTextSecondary, maxWidth: 380 }}>{subtitle}</div>}
      {badgeText && <LiveQueryBadge text={badgeText} style={{ gridRow: 4, marginTop: token.marginXS }} />}
    </div>
  );
};

export const LoadingState: React.FC<LoadingStateProps> = ({
  tip, title, subtitle, badgeText, minHeight, size = 'default', overlay = false, style, className = '',
}) => (
  <div
    className={`erp-large-loading-buffer ${size === 'small' ? 'erp-large-loading-buffer--small' : ''} ${overlay ? 'erp-large-loading-buffer--overlay' : ''} ${className}`.trim()}
    style={{ minHeight: minHeight ?? (size === 'small' ? 160 : 360), ...style }}
    data-testid="erp-loading-state"
  >
    <ExecutiveLoaderCard title={title || tip || undefined} subtitle={subtitle} badgeText={badgeText} size={size} />
  </div>
);

export interface OrbitalDualRingLoaderProps {
  subtitle?: string;
  size?: 'small' | 'default' | 'large';
  style?: React.CSSProperties;
  className?: string;
}

export const OrbitalDualRingLoader: React.FC<OrbitalDualRingLoaderProps> = ({
  subtitle,
  size = 'default',
  style,
  className = '',
}) => {
  const isSpinIndicator = className.split(' ').includes('ant-spin-dot');
  const dim = size === 'small' ? 32 : size === 'large' ? 96 : 56;
  const stroke1 = size === 'small' ? 3.2 : size === 'large' ? 4.5 : 3.8;
  const stroke2 = size === 'small' ? 2.2 : size === 'large' ? 3 : 2.5;
  const dotR = size === 'small' ? 3 : size === 'large' ? 5 : 4;

  return (
    <div
      className={`erp-orbital-indicator erp-orbital-indicator--${size} ${className}`.trim()}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: dim,
        height: dim,
        lineHeight: 1,
        ...style,
      }}
      data-testid="orbital-dual-ring-loader"
    >
      {isSpinIndicator && <ExecutiveLoaderCard subtitle={subtitle} />}
      {size !== 'small' && <IndustrialLoader fill className="erp-orbital-indicator__industrial" />}
      <svg
        className="erp-loading-orbital-svg erp-orbital-indicator__compact"
        viewBox="0 0 84 84"
        style={{ width: '100%', height: '100%', overflow: 'visible' }}
      >
        <defs>
          <linearGradient id="erpLoadingGradOrbital1" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="var(--theme-primary, #2563eb)" />
            <stop offset="100%" stopColor="#38bdf8" />
          </linearGradient>
          <linearGradient id="erpLoadingGradOrbital2" x1="100%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#38bdf8" />
            <stop offset="100%" stopColor="#06b6d4" />
          </linearGradient>
        </defs>

        {/* Outer Track Ring */}
        <circle cx="42" cy="42" r="36" className="erp-loading-outer-track" />

        {/* Outer Spinning Arc (Clockwise) */}
        <circle
          cx="42"
          cy="42"
          r="36"
          stroke="url(#erpLoadingGradOrbital1)"
          className="erp-loading-spinning-arc"
          style={{ strokeWidth: stroke1 }}
        />

        {/* Counter-Spinning Inner Arc */}
        <circle
          cx="42"
          cy="42"
          r="28"
          stroke="url(#erpLoadingGradOrbital2)"
          className="erp-loading-spinning-arc-fast"
          style={{ strokeWidth: stroke2 }}
        />

        {/* Inner Calm Core Disc */}
        <circle cx="42" cy="42" r="18" className="erp-loading-inner-core" />

        {/* Central Pulsing Heartbeat Dot */}
        <circle cx="42" cy="42" r={dotR} className="erp-loading-inner-dot" />
      </svg>
    </div>
  );
};

export interface TableEmptyLoadingStateProps {
  title?: string;
  subtitle?: string;
  badgeText?: string;
  style?: React.CSSProperties;
  className?: string;
}

export const TableEmptyLoadingState: React.FC<TableEmptyLoadingStateProps> = (props) => (
  <LoadingState {...props} size="large" />
);

export default LoadingState;
