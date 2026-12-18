import React, { useId, useState } from 'react';
import { Card, Col, Empty, Row, Segmented, Space, theme } from 'antd';
import { Area, Bar, CartesianGrid, ComposedChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import dayjs from 'dayjs';
import { money, type Snapshot } from './snapshot';

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

export default function StoreActivity({ data }: { data: Snapshot }) {
  const { token } = theme.useToken();
  const prefix = useId().replace(/:/g, '');
  const [bars, setBars] = useState(false);
  const [parts, setParts] = useState(false);
  const ranked = parts ? data.parts : data.departments;
  const peak = Math.max(1, ...ranked.map(r => Number.isFinite(r.value) ? r.value : 0));
  const series = [
    { key: 'receipts', title: 'Goods Received', color: token.colorPrimary },
    { key: 'issues', title: 'Store Issued', color: token.colorTextSecondary },
  ];
  const points = data.trend.map(p => ({ day: p.day, issues: Number.isFinite(p.issues) ? p.issues : null,
    receipts: Number.isFinite(p.receipts) ? p.receipts : null }));
  const heading: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap',
    alignItems: 'center', gap: token.marginSM, marginBottom: token.marginLG };
  return <Row gutter={[24, 24]}>
    <Col xs={24} xl={15}>
      <Card style={{ height: '100%' }}>
        <div style={heading}><strong style={{ fontSize: token.fontSizeLG }}>Goods Received vs. Store Issued (PKR)</strong>
          <Segmented options={['Area / Line', 'Bar']} value={bars ? 'Bar' : 'Area / Line'} onChange={v => setBars(v === 'Bar')} />
        </div>
        <Space size={token.marginLG} style={{ marginBottom: token.marginMD }}>
          {series.map(s => <span key={s.key}><span style={{ color: s.color }}>●</span> {s.title}</span>)}
        </Space>
        <ResponsiveContainer width="100%" height={265}>
          <ComposedChart data={points} margin={{ top: 8, right: 18, bottom: 4, left: 0 }}>
            <defs>{series.map(s => <linearGradient key={s.key} id={prefix + s.key} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity={0.22} />
              <stop offset="100%" stopColor={s.color} stopOpacity={0.01} />
            </linearGradient>)}</defs>
            <CartesianGrid vertical={false} stroke={token.colorBorderSecondary} />
            <XAxis dataKey="day" axisLine={false} tickLine={false} minTickGap={28}
              tick={{ fill: token.colorTextSecondary, fontSize: token.fontSizeSM }} tickFormatter={v => dayjs(v).format('DD MMM')} />
            <YAxis axisLine={false} tickLine={false} tickFormatter={n => compact.format(n)}
              tick={{ fill: token.colorTextSecondary, fontSize: token.fontSizeSM }} />
            <Tooltip contentStyle={{ background: token.colorBgElevated, borderColor: token.colorBorderSecondary,
              borderRadius: token.borderRadiusLG, boxShadow: token.boxShadowSecondary, fontVariantNumeric: 'tabular-nums' }}
              cursor={{ stroke: token.colorBorder, fill: token.colorFillAlter }} formatter={v => 'PKR ' + money(Number(v))} />
            {series.map(s => bars
              ? <Bar key={s.key} name={s.title} dataKey={s.key} fill={s.color} maxBarSize={32} radius={[4, 4, 0, 0]} />
              : <Area key={s.key} name={s.title} dataKey={s.key} stroke={s.color} strokeWidth={2.5}
                  dot={points.length === 1} fill={`url(#${prefix + s.key})`} type="linear" />)}
          </ComposedChart>
        </ResponsiveContainer>
      </Card>
    </Col>
    <Col xs={24} xl={9}>
      <Card style={{ height: '100%' }}>
        <div style={heading}><strong style={{ fontSize: token.fontSizeLG }}>Department & Chemical Consumption Ranking</strong>
          <Segmented value={parts ? 'Chemicals & Spares' : 'Departments'} options={['Departments', 'Chemicals & Spares']}
            onChange={value => setParts(value === 'Chemicals & Spares')} />
        </div>
        {!ranked.length && <Empty description="No posted issues in this period" />}
        <div style={{ display: 'grid', gap: token.marginLG, maxHeight: 296, overflowY: 'auto' }}>
          {ranked.map((r, i) => <div key={i}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: token.marginSM, marginBottom: token.marginXS }}>
              <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{i + 1}. {r.name}</span>
              <strong style={{ whiteSpace: 'nowrap' }}>PKR {money(r.value)}</strong>
            </div>
            <div style={{ borderRadius: 999, background: token.colorFillSecondary, height: 6 }}>
              <div style={{ height: '100%', width: Math.max(0, r.value / peak * 100 || 0) + '%',
                background: token.colorPrimary, borderRadius: 999 }} />
            </div>
          </div>)}
        </div>
      </Card>
    </Col>
  </Row>;
}
