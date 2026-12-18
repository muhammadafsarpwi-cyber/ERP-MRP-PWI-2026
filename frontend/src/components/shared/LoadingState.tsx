import React from 'react';
import './largeLoadingBuffer.css';
import { IndustrialLoader, LiveQueryBadge } from './IndustrialLoader';

/** Industrial loader size for each LoadingState size: compact, module tab, executive dashboard. */
const LOADER_PX = { small: 56, default: 92, large: 128 } as const;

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

/**
 * Standard enterprise loading indicator for PakWiz ERP.
 * Features the signature orbital dual-ring animated loader with pulsing core
 * and clean typography matching Production Inventory Report standard.
 */
export const LoadingState: React.FC<LoadingStateProps> = ({
  tip,
  title,
  subtitle = 'Retrieving real-time records directly from database...',
  badgeText = 'LIVE DATABASE QUERY',
  minHeight,
  size = 'default',
  overlay = false,
  style,
  className = '',
}) => {
  const displayTitle = title || tip || 'Loading data...';
  const defaultHeight = size === 'small' ? 160 : size === 'large' ? 360 : 220;
  const isSmall = size === 'small';

  return (
    <div
      className={`erp-large-loading-buffer ${isSmall ? 'erp-large-loading-buffer--small' : ''} ${overlay ? 'erp-large-loading-buffer--overlay' : ''} ${className}`.trim()}
      style={{ minHeight: minHeight ?? defaultHeight, ...style }}
      data-testid="erp-loading-state"
    >
      <div className="erp-loading-ambient-glow" />

      {/* Multi-Ring Industrial Precision Loader */}
      <div
        className={`erp-loading-spinner-wrap ${isSmall ? 'erp-loading-spinner-wrap--small' : ''}`}
        style={{ width: LOADER_PX[size], height: LOADER_PX[size] }}
      >
        <IndustrialLoader size={LOADER_PX[size]} svgClassName="erp-loading-orbital-svg" />
      </div>

      <div className="erp-loading-title">{displayTitle}</div>
      {subtitle && <div className="erp-loading-subtitle">{subtitle}</div>}

      {badgeText && <LiveQueryBadge text={badgeText} style={{ marginTop: 12 }} />}
    </div>
  );
};

export interface OrbitalDualRingLoaderProps {
  size?: 'small' | 'default' | 'large';
  style?: React.CSSProperties;
  className?: string;
}

/**
 * Global Ant Design Spin indicator and standalone spinner.
 * Default and large sizes render the Multi-Ring Industrial Precision Loader
 * (88px over loading tabs and tables, 96px for large spinners). Small spins
 * (inline, buttons, selects) keep the compact orbital ring; the CSS in
 * largeLoadingBuffer.css picks the artwork from the Spin size.
 */
export const OrbitalDualRingLoader: React.FC<OrbitalDualRingLoaderProps> = ({
  size = 'default',
  style,
  className = '',
}) => {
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

/**
 * 2027 Enterprise Table Empty Loading State
 * Renders an enlarged neon orbital dual-ring spinner with ambient glow halo,
 * responsive typography, and live telemetry pill badge.
 */
export const TableEmptyLoadingState: React.FC<TableEmptyLoadingStateProps> = ({
  title = 'Loading Records...',
  subtitle = 'Retrieving real-time data directly from database...',
  badgeText = 'LIVE DATABASE QUERY',
  style,
  className = '',
}) => {
  return (
    <div className={`erp-table-empty-loader-container ${className}`.trim()} style={style}>
      <div className="erp-table-empty-loader-glow" />
      <div className="erp-table-empty-loader-spinner">
        <IndustrialLoader size={92} />
      </div>
      <div className="erp-table-empty-loader-title">{title}</div>
      <div className="erp-table-empty-loader-sub">{subtitle}</div>
      {badgeText && <LiveQueryBadge text={badgeText} style={{ marginTop: 10 }} />}
    </div>
  );
};

export default LoadingState;

