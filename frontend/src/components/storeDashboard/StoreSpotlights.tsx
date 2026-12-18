import React from 'react';
import { Card, Col, Row, theme } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, DatabaseOutlined, SafetyOutlined } from '@ant-design/icons';
import { money, type Snapshot } from './snapshot';

export default function StoreSpotlights({ data }: { data?: Snapshot }) {
  const { token } = theme.useToken();
  const fmt = (n?: number) => n == null ? '—' : money(n);
  const metrics = [
    { label: 'Total Store Stock Valuation (PKR)', icon: <DatabaseOutlined />, value: fmt(data?.stock),
      detail: fmt(data?.skus) + ' active SKUs · Current on hand', background: token.colorPrimary, color: token.colorTextLightSolid },
    { label: 'Monthly Store Issues / Consumption (PKR)', icon: <ArrowUpOutlined />, value: fmt(data?.issues),
      detail: fmt(data?.issueCount) + ' posted issue notes', background: token.colorBgSpotlight, color: token.colorTextLightSolid },
    { label: 'Monthly Goods Received / GRN (PKR)', icon: <ArrowDownOutlined />, value: fmt(data?.receipts),
      detail: fmt(data?.receiptCount) + ' posted receipts · Before tax' },
    { label: 'Returns & Reorder Health', icon: <SafetyOutlined />, value: fmt(data?.low),
      detail: 'Low / Out of Stock', returns: true },
  ];
  return <Row gutter={[24, 24]}>
    {metrics.map(m => <Col key={m.label} xs={24} sm={12} xl={6}>
      <Card style={{ height: '100%', background: m.background || token.colorBgContainer,
        borderColor: m.background || token.colorBorderSecondary }}
        styles={{ body: { padding: token.paddingLG, color: m.color || token.colorText, fontVariantNumeric: 'tabular-nums' } }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: token.marginSM, minHeight: 40,
          color: m.color || token.colorTextSecondary, fontWeight: 600, fontSize: token.fontSizeSM,
          letterSpacing: '0.04em', textTransform: 'uppercase' }}>
          {m.label}<span style={{ fontSize: token.fontSizeLG }}>{m.icon}</span>
        </div>
        <div style={{ fontSize: 'clamp(20px, 1.75vw, 32px)', fontWeight: 700, marginTop: token.marginSM,
          overflowWrap: 'anywhere', lineHeight: token.lineHeightHeading2 }}>{m.value}</div>
        <div style={{ marginTop: token.marginXS, color: m.color || token.colorTextSecondary }}>{m.detail}</div>
        {m.returns && <div style={{ marginTop: token.marginXS, fontSize: token.fontSizeSM }}>
          Holding Reusable · PKR {fmt(data?.holding)}<br />Scrap · PKR {fmt(data?.scrap)}
        </div>}
      </Card>
    </Col>)}
  </Row>;
}
