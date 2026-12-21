import React from 'react';
import { Card, theme } from 'antd';

/** Numbered executive panel with the deep-blue header banner used across the 2027 dashboards. */
export function ChartPanel({ number, title, subtitle, context, extra, children }: React.PropsWithChildren<{
  number: string; title: string; subtitle: string; context?: React.ReactNode; extra?: React.ReactNode;
}>) {
  const { token: t } = theme.useToken();
  return (
    <Card className="md-surface md-panel" styles={{ body: { padding: 0, display: 'flex', flexDirection: 'column', height: '100%' } }}>
      <header style={{
        display: 'flex', alignItems: 'center', gap: 12, padding: '14px 20px',
        background: `linear-gradient(110deg, ${t.colorPrimaryActive}, ${t.colorPrimary})`, color: t.colorTextLightSolid,
      }}>
        <span style={{
          border: '1px solid currentColor', borderRadius: t.borderRadius, fontWeight: 700, padding: '3px 8px', letterSpacing: '0.05em',
        }}>{number}</span>
        <h2 style={{ color: 'inherit', lineHeight: 1.3, flex: 1, minWidth: 0 }}>{title}</h2>
        {extra}
      </header>
      <div className="md-between" style={{
        padding: '10px 20px', background: t.colorFillAlter, borderBottom: `1px solid ${t.colorBorderSecondary}`,
        gap: '4px 12px', fontSize: t.fontSizeSM,
      }}>
        <span style={{ color: t.colorTextSecondary }}>{subtitle}</span>
        {context && <strong aria-live="polite" style={{ color: t.colorPrimaryText }}>{context}</strong>}
      </div>
      <div style={{ padding: 20, display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>{children}</div>
    </Card>
  );
}

/** Multi-colour bar palette taken from the active theme. */
export function usePalette() {
  const { token: t } = theme.useToken();
  return [t.colorPrimary, t.cyan6, t.purple6, t.orange6, t.green6, t.magenta6, t.gold6, t.geekblue6, t.volcano6, t.lime6];
}
