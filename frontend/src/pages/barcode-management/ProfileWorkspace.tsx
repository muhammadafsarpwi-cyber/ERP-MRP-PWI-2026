import React, { useEffect, useState } from 'react';
import { Card, Tabs, theme, type TabsProps } from 'antd';
import { apiService } from '../../services/api';
import { formatNumber } from '../../utils/numberFormat';

type Metric = [string, React.ReactNode, React.ReactNode?];
export function Workspace({ metrics, tabs }: {
  metrics: [Metric, Metric, Metric, Metric]; tabs: NonNullable<TabsProps['items']>;
}) {
  const { token } = theme.useToken();
  return <div className="profile-workspace" style={{ display: 'grid', gap: 20, minWidth: 0,
    gridTemplateColumns: 'minmax(0,1fr)', fontVariantNumeric: 'tabular-nums' }}>
    <style>{`
      .profile-workspace .profile-strip { display:grid; gap:20px; grid-template-columns:repeat(4,minmax(0,1fr)) }
      .profile-workspace .ant-tabs-nav-list { gap:8px; padding-block:4px }
      .profile-workspace .ant-tabs-nav .ant-tabs-tab { margin:0; padding:8px 16px; border-radius:22px;
        background:${token.colorFillAlter}; border:1px solid ${token.colorBorder}; font-weight:600 }
      .profile-workspace .ant-tabs-nav .ant-tabs-tab-active { background:${token.colorPrimary}; border-color:${token.colorPrimary} }
      .profile-workspace .ant-tabs-nav .ant-tabs-tab-active .ant-tabs-tab-btn { color:${token.colorTextLightSolid} }
      .profile-workspace .ant-tabs-ink-bar { display:none }
      .profile-workspace .ant-table { font-variant-numeric:tabular-nums }
      @media(max-width:1024px){.profile-workspace .profile-strip {grid-template-columns:repeat(2,minmax(0,1fr))}}
      @media(max-width:520px){.profile-workspace .profile-strip {grid-template-columns:minmax(0,1fr)}
        .profile-workspace .ant-card-body {padding:14px}}
    `}</style>
    <div className="profile-strip">
      {metrics.map(([title, value, detail], i) => <Card key={title} className="profile-kpi"
        styles={{ body: { padding: 20, overflowWrap: 'anywhere' } }}
        style={{ borderRadius: 18, minWidth: 0, boxShadow: token.boxShadowTertiary,
          background: i ? token.colorBgContainer : token.colorPrimary,
          color: i ? token.colorText : token.colorTextLightSolid }}>
        <div style={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.06em', fontSize: token.fontSizeSM,
          color: i ? token.colorTextSecondary : token.colorTextLightSolid }}>{title}</div>
        <div style={{ fontSize: 24, fontWeight: 700, lineHeight: 1.24, marginBlock: 10 }}>{value ?? '—'}</div>
        {detail && <div style={{ fontSize: 13, color: i ? token.colorTextSecondary : token.colorTextLightSolid }}>{detail}</div>}
      </Card>)}
    </div>
    <Card className="scan-panel" style={{ minWidth: 0, borderRadius: 18 }}>
      <Tabs items={tabs} tabBarGutter={0} />
    </Card>
  </div>;
}

export function quantities(rows: { value?: number | string; unit?: string }[]) {
  const sums = new Map<string, number>();
  for (const { value, unit } of rows) {
    if (value == null || !Number.isFinite(Number(value)) || !unit) return '—';
    sums.set(unit, (sums.get(unit) || 0) + Number(value));
  }
  return Array.from(sums, ([unit, total]) => formatNumber(total, 2) + ' ' + unit).join(' · ') || '0';
}

export function useRows<T>(url?: string) {
  const [state, setState] = useState<{ url: string; rows?: T[] }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    async function load(path: string) {
      const rows: T[] = [];
      for (let page = 1; ; page++) {
        const { data } = await apiService.get<{ data: { total: number; rows: T[] } }>(
          path, { page, pageSize: 100 }, { silent: true, signal: controller.signal });
        if (controller.signal.aborted) return;
        rows.push(...data.rows);
        if (rows.length >= data.total) break;
        if (!data.rows.length || !Number.isFinite(Number(data.total))) throw Error('Incomplete history');
      }
      setState({ url: path, rows });
    }
    load(url).catch(() => { if (!controller.signal.aborted) setState({ url }); });
    return () => controller.abort();
  }, [url]);
  return url && state?.url === url ? state.rows ?? null : undefined;
}
