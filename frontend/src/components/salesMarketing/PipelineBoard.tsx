import React from 'react';
import { Empty, theme } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import { formatInt, formatPkr, type DashboardSummary } from './salesMarketingData';

const PipelineBoard: React.FC<{ summary: DashboardSummary }> = ({ summary }) => {
  const { token } = theme.useToken();
  const stageColors = [token.colorTextTertiary, token.colorInfo, token.colorWarning, token.colorPrimary, token.colorSuccess];
  return (
    <div
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        padding: token.paddingMD,
        boxShadow: token.boxShadowTertiary,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: token.marginSM }}>
        <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>Order Pipeline · Kanban View</div>
        <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
          {formatInt(summary.orderCount)} orders in period
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(180px, 1fr))', gap: token.marginSM, overflowX: 'auto' }}>
        {summary.pipeline.map((stage, idx) => (
          <div
            key={stage.key}
            style={{
              background: token.colorFillQuaternary,
              borderRadius: token.borderRadius,
              borderTop: `3px solid ${stageColors[idx]}`,
              padding: token.paddingSM,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              minHeight: 220,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontWeight: 700 }}>
                {stage.title}
                {idx < summary.pipeline.length - 1 && (
                  <RightOutlined style={{ fontSize: 10, marginLeft: 6, color: token.colorTextQuaternary }} />
                )}
              </span>
              <span
                style={{
                  background: stageColors[idx],
                  color: token.colorTextLightSolid,
                  borderRadius: 10,
                  padding: '0 8px',
                  fontSize: token.fontSizeSM,
                  fontWeight: 700,
                }}
              >
                {formatInt(stage.count)}
              </span>
            </div>
            <div style={{ fontSize: token.fontSizeLG, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{formatPkr(stage.value)}</div>
            {stage.customers.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No orders" style={{ margin: '8px 0' }} />
            ) : (
              stage.customers.map((c) => (
                <div
                  key={c.name}
                  style={{
                    background: token.colorBgContainer,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    borderRadius: token.borderRadiusSM,
                    padding: '6px 8px',
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: token.fontSizeSM, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={c.name}>
                    {c.name}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: token.colorTextSecondary }}>
                    <span>
                      {c.count} {c.count === 1 ? 'order' : 'orders'}
                    </span>
                    <span>{formatPkr(c.value, true)}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default PipelineBoard;
