import React from 'react';
import { Card, theme } from 'antd';

/** Calm porcelain card: title and subtitle on the card surface over a hairline, then content. No numbered banners. */
export function ChartPanel({ title, subtitle, context, extra, children }: React.PropsWithChildren<{
  title: string; subtitle?: string; context?: React.ReactNode; extra?: React.ReactNode;
}>) {
  const { token: t } = theme.useToken();
  return (
    <Card className="md-surface md-panel" styles={{ body: { padding: 0, display: 'flex', flexDirection: 'column', height: '100%' } }}>
      <header style={{
        display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px 16px',
        padding: '20px 24px 16px', borderBottom: `1px solid ${t.colorBorderSecondary}`,
      }}>
        <div style={{ minWidth: 0, display: 'grid', gap: 4 }}>
          <h2>{title}</h2>
          {subtitle && <small>{subtitle}</small>}
        </div>
        {(context || extra) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', fontSize: t.fontSizeSM }}>
            {context && <strong aria-live="polite">{context}</strong>}
            {extra}
          </div>
        )}
      </header>
      <div style={{ padding: 24, display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>{children}</div>
    </Card>
  );
}
