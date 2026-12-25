import dayjs from 'dayjs';
import React, { useState } from 'react';
import { App, Button, Dropdown, theme } from 'antd';
import { DownloadOutlined, DownOutlined, FileExcelOutlined, FilePdfOutlined, PrinterOutlined } from '@ant-design/icons';
import type { SalesAnalyticsReport } from '../../pages/sales/salesAnalyticsExport';
import { achLevel } from './dashboardShared';

/** Ant Design tokens as CSS variables, so dashboardHome.css follows every palette. */
export const useDashboardVars = (): React.CSSProperties => {
  const { token } = theme.useToken();
  return {
    '--dh-bg': token.colorBgContainer,
    '--dh-page': token.colorBgLayout,
    '--dh-bg-elevated': token.colorBgElevated,
    '--dh-fill': token.colorFillAlter,
    '--dh-track': token.colorFillSecondary,
    '--dh-border': token.colorBorder,
    '--dh-hairline': token.colorBorderSecondary,
    '--dh-text': token.colorText,
    '--dh-text-2': token.colorTextSecondary,
    '--dh-text-3': token.colorTextTertiary,
    '--dh-primary': token.colorPrimary,
    '--dh-primary-bg': token.colorPrimaryBg,
    '--dh-primary-hover': token.colorPrimaryHover,
    '--dh-primary-text': token.colorPrimaryText,
    '--dh-on-primary': token.colorTextLightSolid,
    '--dh-error': token.colorErrorText,
    '--dh-warning': token.colorWarningText,
    '--dh-success': token.colorSuccessText,
    '--dh-radius': `${token.borderRadius}px`,
    '--dh-radius-lg': `${token.borderRadiusLG}px`,
    '--dh-gap': `${token.marginLG}px`,
    '--dh-xs': `${token.fontSizeSM}px`,
    '--dh-sm': `${token.fontSize}px`,
    '--dh-title': `${token.fontSizeLG}px`,
    '--dh-figure': `${token.fontSizeHeading3}px`,
    '--dh-shadow': token.boxShadowSecondary,
    '--dh-ease': 'cubic-bezier(0.22, 1, 0.36, 1)',
  } as React.CSSProperties;
};

export const fmtInt = (n: number): string => Math.round(Number(n) || 0).toLocaleString('en-US');

/** At most `digits` decimals, never abbreviated: "1.2M" would read as metres. */
export const fmtFigure = (n: number, digits = 1): string =>
  (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: digits });

export const dashboardPeriod = (from?: string, to?: string): string => {
  if (!from || !to) return '';
  const start = dayjs(from);
  const end = dayjs(to);
  if (from === to) return start.format('DD MMM YYYY');
  const first = start.format(start.isSame(end, 'month') ? 'DD' : 'DD MMM YYYY');
  return `${first}–${end.format('DD MMM YYYY')}`;
};

export const fmtPct = (n: number): string => `${fmtFigure(n, 1)}%`;

/** Colour only marks an exception; a figure on target keeps the text colour. */
export const toneClass = (pct: number, hasTarget = true): string => {
  if (!hasTarget) return '';
  const level = achLevel(pct);
  return level === 'low' ? 'dh-error' : level === 'medium' ? 'dh-warning' : '';
};

const pktFormat = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hourCycle: 'h23', ...options });
const PKT_DATE = pktFormat({ weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
const PKT_TIME = pktFormat({ hour: '2-digit', minute: '2-digit' });
const PKT_DAY = pktFormat({ day: '2-digit', month: 'short' });

export const pktClock = (d: Date): string => `${PKT_DATE.format(d)}, ${PKT_TIME.format(d)} PKT`;

export const pktShort = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${PKT_DAY.format(d)}, ${PKT_TIME.format(d)} PKT`;
};

/** Today's date in Pakistan as `YYYY-MM-DD`. */
export const pktToday = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

/** `PARTIALLY_RECEIVED` → `Partially Received` */
export const titleCase = (value?: string | null): string =>
  String(value ?? '').replace(/_/g, ' ').trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

export interface PillOption<T extends string> { value: T; label: React.ReactNode; count?: number }

/** Segmented control in the Store Issues style. */
export function PillTrack<T extends string>({ options, value, onChange, label }: {
  options: Array<PillOption<T>>;
  value: T;
  onChange: (value: T) => void;
  label: string;
}): React.ReactElement {
  return (
    <div role="group" aria-label={label} className="dh-pill-track">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
          {o.count !== undefined && <span className="dh-pill-count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Thin bar: actual in the accent colour, target as the full neutral track. */
export const ThinBar: React.FC<{ pct: number; second?: number }> = ({ pct, second = 0 }) => {
  const clamp = (n: number) => Math.max(0, Math.min(100, Number(n) || 0));
  return (
    <span className="dh-bar" aria-hidden="true">
      <span className="dh-bar__fill" style={{ width: `${clamp(pct)}%` }} />
      {second > 0 && <span className="dh-bar__fill dh-bar__fill--second" style={{ width: `${clamp(second)}%` }} />}
    </span>
  );
};

/** Division and period printed on every dashboard export. */
export interface ReportScope { division: string; period: string }

/** Export Excel, Export PDF and Print View for one dashboard report. */
export const ReportActions: React.FC<{
  build: () => Omit<SalesAnalyticsReport, 'division' | 'period' | 'reportGroup'>;
  scope: ReportScope;
  disabled?: boolean;
}> = ({ build, scope, disabled }) => {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);

  const run = async (key: string) => {
    setBusy(true);
    try {
      const report: SalesAnalyticsReport = { reportGroup: 'Production Dashboard', ...scope, ...build() };
      const io = await import('../../pages/sales/salesAnalyticsExport');
      const done = key === 'excel'
        ? io.exportSalesAnalyticsExcel(report)
        : key === 'pdf' ? io.exportSalesAnalyticsPdf(report) : io.printSalesAnalyticsReport(report);
      if (!done) message.info('There is nothing to export for this selection');
    } catch {
      message.error('The report could not be created. Try again');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dropdown
      trigger={['click']}
      disabled={disabled}
      menu={{
        items: [
          { key: 'excel', label: 'Export Excel', icon: <FileExcelOutlined /> },
          { key: 'pdf', label: 'Export PDF', icon: <FilePdfOutlined /> },
          { key: 'print', label: 'Print View', icon: <PrinterOutlined /> },
        ],
        onClick: ({ key }) => void run(key),
      }}
    >
      <Button icon={<DownloadOutlined />} loading={busy}>Export <DownOutlined /></Button>
    </Dropdown>
  );
};
